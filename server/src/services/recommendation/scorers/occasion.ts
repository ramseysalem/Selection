/**
 * Occasion sub-score — the ONLY place the requested occasion enters the total.
 *
 *   intervalFit = exp(−d² / 2σ²), d = distance from the outfit's (unweighted) mean item formality to the
 *                 occasion's [lo, hi] (0 inside). Unweighted on purpose: shoes count as much as a shirt for dress codes.
 *   tagFit      = slot-weighted mean of per-item tag credit (1 full match, 0.5 partial, 0.5 untagged, 0 otherwise)
 *   score       = 0.7·intervalFit + 0.3·tagFit
 *
 * No occasion ⇒ not applicable.
 */
import { clamp } from '../color';
import { OCCASION, OCCASION_FORMALITY, OCCASION_TAG_MATCH } from '../config';
import type { EngineOccasion, ItemFeatures, Outfit, ScorerResult } from '../types';
import { gaussian, outfitEntries, ScoringContext, weightedItemMean } from './context';

export function intervalDistance(x: number, [lo, hi]: [number, number]): number {
  if (x < lo) return lo - x;
  if (x > hi) return x - hi;
  return 0;
}

export function tagCredit(item: ItemFeatures, occasion: EngineOccasion): number {
  if (item.occasions.length === 0) return OCCASION.untaggedCredit;
  const m = OCCASION_TAG_MATCH[occasion];
  if (item.occasions.some(t => m.full.includes(t))) return 1;
  if (item.occasions.some(t => m.partial.includes(t))) return OCCASION.partialTagCredit;
  return 0;
}

export function scoreOccasion(o: Outfit, ctx: ScoringContext): ScorerResult {
  const occ = ctx.occasion;
  if (!occ) return { score: 0.5, applicable: false, detail: {} };
  const interval = OCCASION_FORMALITY[occ];
  const items = outfitEntries(o).map(([, i]) => i.formality);
  const mean = items.reduce((a, b) => a + b, 0) / items.length;
  const distance = intervalDistance(mean, interval);
  const intervalFit = gaussian(distance, OCCASION.intervalSigma);
  const tagFit = weightedItemMean(o, item => tagCredit(item, occ));
  return {
    score: clamp(OCCASION.intervalWeight * intervalFit + OCCASION.tagWeight * tagFit),
    applicable: true,
    detail: { occasion: occ, interval, meanFormality: mean, distance, intervalFit, tagFit },
  };
}
