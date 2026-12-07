/**
 * Explanations generated from score contributions — never from an LLM.
 * Reasons = the top contributing sub-scores (effective weight × score, above a floor);
 * warnings = sub-scores that pulled the outfit down.
 */
import { colorName } from './color';
import { effectiveWeights } from './scorers';
import type { ScoredOutfit, ScorerName } from './types';
import { SCORER_NAMES } from './types';

const OCCASION_LABEL: Record<string, string> = {
  smart_casual: 'smart casual',
  business: 'work',
};

function fmtOccasion(o: string): string {
  return OCCASION_LABEL[o] ?? o.replace('_', ' ');
}

function reasonFor(name: ScorerName, s: ScoredOutfit): string | null {
  const d = s.subScores[name].detail as Record<string, any>;
  const o = s.outfit;
  switch (name) {
    case 'color': {
      const p = d.primaryPair;
      if (!p) return null;
      const a = colorName(p.a);
      const b = colorName(p.b);
      const fav = d.favoriteHit ? ` (features your favorite ${colorName(d.favoriteHit)})` : '';
      const pair = a === b ? `tonal ${a}` : `${a} and ${b}`;
      switch (p.kind) {
        case 'neutral':
          return `${pair}: ${p.score > 0.9 ? 'high-contrast' : 'easy'} neutral pairing${fav}`;
        case 'complementary':
          return `${pair}: complementary colors that balance each other${fav}`;
        case 'analogous':
          return `${pair}: neighboring hues for a cohesive look${fav}`;
        case 'triadic':
          return `${pair}: a bold but balanced triadic combination${fav}`;
        case 'monochrome':
          return `${pair}: monochrome with enough light/dark contrast${fav}`;
        default:
          return null;
      }
    }
    case 'formality':
      return `pieces sit at a consistent formality level (≈${Number(d.mean).toFixed(1)}/10)`;
    case 'weather': {
      const t = Math.round(d.apparentF);
      const wet = d.precipitation !== 'none' ? ` with ${d.precipitation}` : '';
      const layers = [o.outerwear?.name, d.waterproofOuter ? 'water-resistant layer' : null].filter(Boolean).join(' — ');
      return `warmth matches ${t}°F${wet}${layers ? `: ${layers}` : ''}`;
    }
    case 'occasion': {
      const [lo, hi] = d.interval as [number, number];
      return `formality ${Number(d.meanFormality).toFixed(1)} fits ${fmtOccasion(d.occasion)} (${lo}–${hi})`;
    }
    case 'season':
      return `season-appropriate for ${d.season}`;
    case 'pattern':
      if (d.kind === 'pattern_with_neutral_solids') {
        const patterned = [o.top, o.bottom, o.outerwear].find(i => i && i.pattern !== 'solid');
        return `${patterned?.name ?? 'the patterned piece'} anchored by solid neutrals`;
      }
      if (d.kind === 'all_solid') return null; // true but uninteresting
      return null;
    case 'freshness':
      return 'nothing here was worn recently';
  }
}

function warningFor(name: ScorerName, s: ScoredOutfit): string | null {
  const d = s.subScores[name].detail as Record<string, any>;
  switch (name) {
    case 'freshness':
      return d.recentlyWorn?.length ? `${d.recentlyWorn.join(', ')} worn in the last two days` : null;
    case 'weather':
      if (d.thermal != null && d.thermal < 0.5) {
        return d.outfitWarmth < d.targetWarmth ? 'may be on the cool side for today' : 'may be warm for today';
      }
      if (d.precipitation && d.precipitation !== 'none' && !d.waterproofOuter) return `no water-resistant layer for the ${d.precipitation}`;
      return null;
    case 'pattern':
      return d.kind === 'pattern_clash' || d.kind === 'bold_plus_stripe' ? 'busy mix of patterns' : null;
    default:
      return null;
  }
}

export interface Explanation {
  reasons: string[];
  warnings: string[];
  /** Effective weight × score per scorer (sums to `base`). */
  contributions: Record<ScorerName, number>;
}

export function explain(s: ScoredOutfit, maxReasons = 3): Explanation {
  const w = effectiveWeights(s.subScores);
  const contributions = {} as Record<ScorerName, number>;
  for (const n of SCORER_NAMES) contributions[n] = w[n] * s.subScores[n].score;

  const ranked = SCORER_NAMES.filter(n => s.subScores[n].applicable && s.subScores[n].score >= 0.7).sort(
    (a, b) => contributions[b] - contributions[a],
  );
  const reasons: string[] = [];
  for (const n of ranked) {
    const r = reasonFor(n, s);
    if (r) reasons.push(r);
    if (reasons.length >= maxReasons) break;
  }
  const warnings = SCORER_NAMES.map(n => (s.subScores[n].applicable ? warningFor(n, s) : null)).filter((x): x is string => !!x);
  if (reasons.length === 0) reasons.push('best available combination from your wardrobe');
  return { reasons, warnings, contributions };
}
