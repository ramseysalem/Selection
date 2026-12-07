/**
 * Recommendation Engine v2 — single public entry point.
 *
 *   WardrobeItem[] ──features──▶ ItemFeatures[] ──constraints+compose──▶ scored candidates
 *        ──personalize (Thompson)──▶ totals ──select (softmax + MMR, seeded)──▶ top-N + explanations
 *
 * Pure and deterministic: same items + same request (incl. seed and `now`) ⇒ identical output.
 * No I/O, no LLM. The route layer handles DB, weather fetching and event logging.
 */
import type { WardrobeItem } from '../../models/WardrobeItemPG';
import { byScoreThenKey, composeCandidates, ComposeStats, outfitKey, scoreOutfit } from './compose';
import { DEFAULT_RECOMMENDATION_COUNT, ENGINE_VERSION } from './config';
import { outfitViolations } from './constraints';
import { explain } from './explain';
import { extractFeatures } from './features';
import { AffinityTable, createThompsonPersonalizer, emptyAffinity } from './personalize';
import { createRng, generateSeed } from './rng';
import { buildScoringContext, ScoringContext } from './scorers';
import { selectDiverse } from './select';
import type {
  ConstraintViolation,
  EngineOccasion,
  ItemFeatures,
  Outfit,
  OutfitSlot,
  ScoredOutfit,
  ScorerName,
  UserPreferences,
  WeatherInput,
} from './types';
import { SCORER_NAMES } from './types';

export { ENGINE_VERSION };

const OCCASION_ALIASES: Record<string, EngineOccasion> = {
  casual: 'casual',
  school: 'casual',
  everyday: 'casual',
  smart_casual: 'smart_casual',
  'smart-casual': 'smart_casual',
  'smart casual': 'smart_casual',
  'semi-formal': 'smart_casual',
  semi_formal: 'smart_casual',
  semiformal: 'smart_casual',
  business: 'business',
  work: 'business',
  office: 'business',
  formal: 'formal',
  athletic: 'athletic',
  active: 'athletic',
  sports: 'athletic',
  gym: 'athletic',
  date: 'date',
  party: 'party',
  travel: 'travel',
  loungewear: 'loungewear',
  lounge: 'loungewear',
};

export function normalizeOccasion(input: unknown): EngineOccasion | undefined {
  if (typeof input !== 'string') return undefined;
  return OCCASION_ALIASES[input.toLowerCase().trim()];
}

export interface RecommendRequest {
  occasion?: string;
  weather?: WeatherInput | null;
  preferences?: UserPreferences;
  seed?: string | number;
  count?: number;
  /** Reference time for freshness; defaults to the current time. */
  now?: Date;
  affinity?: AffinityTable;
  /** Selection overrides (eval/tuning only). */
  selection?: { lambda?: number; temperature?: number; poolSize?: number };
}

export type SlotItems = Partial<Record<OutfitSlot, WardrobeItem>>;

export interface EngineRecommendation {
  rank: number;
  key: string;
  items: SlotItems;
  item_ids: string[];
  score: number;
  base_score: number;
  personalization: number;
  sub_scores: Record<ScorerName, number | null>;
  contributions: Record<ScorerName, number>;
  explanations: string[];
  warnings: string[];
}

export interface EngineResult {
  engine_version: string;
  seed: string;
  recommendations: EngineRecommendation[];
  context: {
    occasion: EngineOccasion | null;
    apparent_temperature_f: number | null;
    precipitation: string;
    season: string;
    outerwear_required: boolean;
  };
  stats: ComposeStats & { candidates: number; latency_ms: number };
}

function toSlotItems(o: Outfit, byId: Map<string, WardrobeItem>): SlotItems {
  const out: SlotItems = {};
  for (const s of ['top', 'bottom', 'outerwear', 'footwear'] as OutfitSlot[]) {
    const f = o[s];
    if (f) out[s] = byId.get(f.id);
  }
  return out;
}

function subScoreValues(s: ScoredOutfit): Record<ScorerName, number | null> {
  const out = {} as Record<ScorerName, number | null>;
  for (const n of SCORER_NAMES) out[n] = s.subScores[n].applicable ? round(s.subScores[n].score) : null;
  return out;
}

const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

export function buildContext(items: ItemFeatures[], req: RecommendRequest): ScoringContext {
  return buildScoringContext(
    {
      occasion: normalizeOccasion(req.occasion),
      weather: req.weather ?? undefined,
      preferences: req.preferences,
      now: req.now ?? new Date(),
    },
    items,
  );
}

export function recommend(items: WardrobeItem[], req: RecommendRequest = {}): EngineResult {
  const started = process.hrtime.bigint();
  const seed = req.seed != null && String(req.seed).length > 0 ? String(req.seed) : generateSeed();
  const count = Math.max(1, Math.min(10, req.count ?? DEFAULT_RECOMMENDATION_COUNT));

  const features = items.map(extractFeatures);
  const byId = new Map(items.map(i => [i.id, i]));
  const ctx = buildContext(features, req);

  // Independent RNG streams so exploration in one stage never shifts another.
  const thompson = createThompsonPersonalizer(req.affinity ?? emptyAffinity(), createRng(`${seed}:thompson`));
  const { candidates, stats } = composeCandidates(features, ctx, thompson);
  const picked = selectDiverse(candidates, createRng(`${seed}:select`), { count, ...req.selection });

  const recommendations = picked.map((s, i) => {
    const ex = explain(s);
    return {
      rank: i + 1,
      key: s.key,
      items: toSlotItems(s.outfit, byId),
      item_ids: s.key.split('|').filter(id => id !== '-'),
      // Display score is capped at 1; ranking used the raw total (personalization can push it above 1).
      score: round(Math.min(1, s.total)),
      base_score: round(s.base),
      personalization: round(s.personalization),
      sub_scores: subScoreValues(s),
      contributions: Object.fromEntries(Object.entries(ex.contributions).map(([k, v]) => [k, round(v)])) as Record<ScorerName, number>,
      explanations: ex.reasons,
      warnings: ex.warnings,
    };
  });

  return {
    engine_version: ENGINE_VERSION,
    seed,
    recommendations,
    context: {
      occasion: ctx.occasion ?? null,
      apparent_temperature_f: ctx.apparentF,
      precipitation: ctx.precipitation,
      season: ctx.season,
      outerwear_required: stats.outerwearRequired,
    },
    stats: { ...stats, candidates: candidates.length, latency_ms: Number(process.hrtime.bigint() - started) / 1e6 },
  };
}

/**
 * Score a specific, user- or judge-supplied outfit (used by the eval's pool re-ranking and by tests).
 * Returns the score plus any hard-constraint violations (a violating outfit would never be generated).
 */
export function scoreSpecificOutfit(
  slotItems: SlotItems,
  wardrobe: WardrobeItem[],
  req: RecommendRequest = {},
): { scored: ScoredOutfit; violations: ConstraintViolation[] } {
  const features = wardrobe.map(extractFeatures);
  const byId = new Map(features.map(f => [f.id, f]));
  const pick = (s: OutfitSlot) => (slotItems[s] ? byId.get(slotItems[s]!.id) : undefined);
  const top = pick('top');
  const bottom = pick('bottom');
  if (!top || !bottom) throw new Error('outfit needs a top and a bottom from the wardrobe');
  const outfit: Outfit = { top, bottom, outerwear: pick('outerwear'), footwear: pick('footwear') };
  const ctx = buildContext(features, req);
  return { scored: scoreOutfit(outfit, ctx), violations: outfitViolations(outfit, ctx) };
}

/** Rank a fixed list of outfits (eval helper). Violating outfits rank last. */
export function rankOutfits(outfits: SlotItems[], wardrobe: WardrobeItem[], req: RecommendRequest = {}): number[] {
  const features = wardrobe.map(extractFeatures);
  const byId = new Map(features.map(f => [f.id, f]));
  const ctx = buildContext(features, req);
  const scored = outfits.map((si, idx) => {
    const g = (s: OutfitSlot) => (si[s] ? byId.get(si[s]!.id) : undefined);
    const outfit: Outfit = { top: g('top')!, bottom: g('bottom')!, outerwear: g('outerwear'), footwear: g('footwear') };
    const s = scoreOutfit(outfit, ctx);
    const violated = outfitViolations(outfit, ctx).length > 0;
    return { idx, total: violated ? -1 + s.total : s.total, key: outfitKey(outfit) };
  });
  scored.sort((a, b) => byScoreThenKey(a as unknown as ScoredOutfit, b as unknown as ScoredOutfit));
  return scored.map(s => s.idx);
}
