/**
 * Candidate generation.
 *
 *  1. Item pre-filter by item-level hard constraints.
 *  2. Enumerate top × bottom, reject by outfit-level constraints, score, keep a beam of width K
 *     (with a per-item cap so one great top cannot fill the whole beam).
 *  3. Extend with outerwear (required when cold or wet; otherwise "none" competes with each coat).
 *  4. Extend with footwear when the user owns any.
 *
 * Cost: O(T·B) pair scorings + O(K·(O + F)) extensions — ~10ms at 300 items.
 */
import { COMPOSE, SELECT } from './config';
import { itemViolations, outfitViolations, avoidColorLabs } from './constraints';
import { partition } from './features';
import { combine, computeSubScores, ScoringContext } from './scorers';
import type { ItemFeatures, Outfit, ScoredOutfit } from './types';

export interface ComposeStats {
  itemsConsidered: number;
  itemsRejected: number;
  pairsConsidered: number;
  outfitsScored: number;
  rejectedByRule: Record<string, number>;
  outerwearRequired: boolean;
}

export type PersonalizationFn = (o: Outfit) => number;

export function outfitKey(o: Outfit): string {
  return [o.top.id, o.bottom.id, o.outerwear?.id ?? '-', o.footwear?.id ?? '-'].join('|');
}

export function isOuterwearRequired(ctx: ScoringContext): boolean {
  return (ctx.apparentF != null && ctx.apparentF < COMPOSE.outerRequiredBelowF) || ctx.precipitation !== 'none';
}

const MAX_PER_ITEM_IN_BEAM = 4;

function cappedBeam(sorted: ScoredOutfit[], width: number): ScoredOutfit[] {
  const counts = new Map<string, number>();
  const out: ScoredOutfit[] = [];
  const overflow: ScoredOutfit[] = [];
  for (const c of sorted) {
    const ids = [c.outfit.top.id, c.outfit.bottom.id];
    if (ids.some(id => (counts.get(id) ?? 0) >= MAX_PER_ITEM_IN_BEAM)) {
      overflow.push(c);
      continue;
    }
    ids.forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1));
    out.push(c);
    if (out.length >= width) return out;
  }
  // Small wardrobes: fill remaining slots without the cap.
  for (const c of overflow) {
    if (out.length >= width) break;
    out.push(c);
  }
  return out;
}

/** Deterministic ordering: score desc, then key asc. */
export function byScoreThenKey(a: ScoredOutfit, b: ScoredOutfit): number {
  return b.total - a.total || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export function scoreOutfit(outfit: Outfit, ctx: ScoringContext, personalize?: PersonalizationFn): ScoredOutfit {
  const subScores = computeSubScores(outfit, ctx);
  const base = combine(subScores);
  const personalization = personalize ? personalize(outfit) : 1;
  return { key: outfitKey(outfit), outfit, subScores, base, personalization, total: base * personalization };
}

export function composeCandidates(
  features: ItemFeatures[],
  ctx: ScoringContext,
  personalize?: PersonalizationFn,
  beamWidth = COMPOSE.beamWidth,
): { candidates: ScoredOutfit[]; stats: ComposeStats } {
  const stats: ComposeStats = {
    itemsConsidered: features.length,
    itemsRejected: 0,
    pairsConsidered: 0,
    outfitsScored: 0,
    rejectedByRule: {},
    outerwearRequired: isOuterwearRequired(ctx),
  };
  const bump = (rule: string) => (stats.rejectedByRule[rule] = (stats.rejectedByRule[rule] ?? 0) + 1);

  const avoid = avoidColorLabs(ctx);
  const allowed = features.filter(f => {
    const v = itemViolations(f, ctx, avoid);
    if (v.length) {
      stats.itemsRejected++;
      v.forEach(x => bump(x.rule));
      return false;
    }
    return true;
  });
  const pools = partition(allowed);
  if (pools.tops.length === 0 || pools.bottoms.length === 0) return { candidates: [], stats };

  // Stage 1: pairs. When an outer layer will be added, judge pairs without weather (the coat fixes warmth).
  const outerLikely = pools.outerwear.length > 0 && (stats.outerwearRequired || (ctx.apparentF != null && ctx.apparentF < 65));
  const pairCtx: ScoringContext = outerLikely ? { ...ctx, weather: undefined, apparentF: null, precipitation: 'none' } : ctx;
  const pairs: ScoredOutfit[] = [];
  for (const top of pools.tops) {
    for (const bottom of pools.bottoms) {
      stats.pairsConsidered++;
      const outfit: Outfit = { top, bottom };
      const v = outfitViolations(outfit, ctx, { partial: true });
      if (v.length) {
        v.forEach(x => bump(x.rule));
        continue;
      }
      pairs.push(scoreOutfit(outfit, pairCtx, personalize));
      stats.outfitsScored++;
    }
  }
  pairs.sort(byScoreThenKey);
  let beam = cappedBeam(pairs, beamWidth);

  const width = Math.max(beamWidth, SELECT.poolSize);
  const coatAvailable = pools.outerwear.some(o => o.subcategory !== 'blazers');
  const extend = (stage: ScoredOutfit[], options: Array<ItemFeatures | undefined>, slot: 'outerwear' | 'footwear') => {
    const next: ScoredOutfit[] = [];
    for (const c of stage) {
      for (const opt of options) {
        const outfit: Outfit = { ...c.outfit, [slot]: opt };
        const v = outfitViolations(outfit, ctx, { coatAvailable });
        if (v.length) {
          v.forEach(x => bump(x.rule));
          continue;
        }
        next.push(scoreOutfit(outfit, ctx, personalize));
        stats.outfitsScored++;
      }
    }
    next.sort(byScoreThenKey);
    return cappedBeam(next, width);
  };

  // Stage 2: outerwear.
  const outerOptions: Array<ItemFeatures | undefined> =
    pools.outerwear.length === 0 ? [undefined] : stats.outerwearRequired ? pools.outerwear : [undefined, ...pools.outerwear];
  beam = extend(beam, outerOptions, 'outerwear');

  // Stage 3: footwear (always included when the user owns any).
  if (pools.footwear.length > 0) beam = extend(beam, pools.footwear, 'footwear');

  return { candidates: beam.sort(byScoreThenKey), stats };
}
