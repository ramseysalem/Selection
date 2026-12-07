/**
 * Formality sub-score = cohesion × preference fit.
 *
 *   g(Δ)       = exp(−Δ² / 2σ²)                                                (σ = 1.5)
 *   cohesion   = (1 − ω)·weighted mean_pairs g(Δ) + ω·min_pairs g(Δ)           (ω configurable, default 0: an outfit is only as
 *                cohesive as its most mismatched pair; averaging alone dilutes one bad piece)
 *   preference = 1 − s·(1 − exp(−(f̄ − p)² / 2σp²))                           (only with formality_preference)
 *
 * The occasion's target formality interval is scored in the occasion sub-score, NOT here,
 * so the occasion is counted exactly once in the total.
 */
import { clamp } from '../color';
import { FORMALITY } from '../config';
import type { Outfit, ScorerResult } from '../types';
import { gaussian, outfitEntries, ScoringContext, SLOT_WEIGHT } from './context';

export function outfitMeanFormality(o: Outfit): number {
  let s = 0;
  let w = 0;
  for (const [slot, item] of outfitEntries(o)) {
    s += SLOT_WEIGHT[slot] * item.formality;
    w += SLOT_WEIGHT[slot];
  }
  return s / w;
}

export function scoreFormality(o: Outfit, ctx: ScoringContext): ScorerResult {
  const entries = outfitEntries(o);
  let total = 0;
  let wsum = 0;
  let maxGap = 0;
  let worst = 1;
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [sa, a] = entries[i];
      const [sb, b] = entries[j];
      const w = sa === 'footwear' || sb === 'footwear' ? FORMALITY.footwearPairWeight : 1;
      const gap = Math.abs(a.formality - b.formality);
      maxGap = Math.max(maxGap, gap);
      const g = gaussian(gap, FORMALITY.sigma);
      total += w * g;
      // Footwear pairs are softened in the worst-case term the same way they are in the mean.
      worst = Math.min(worst, w < 1 ? 1 - w * (1 - g) : g);
      wsum += w;
    }
  }
  const meanCohesion = wsum ? total / wsum : 1;
  const cohesion = (1 - FORMALITY.worstPairShare) * meanCohesion + FORMALITY.worstPairShare * worst;
  const mean = outfitMeanFormality(o);

  let preferenceFit = 1;
  const p = ctx.preferences?.formality;
  if (p != null && Number.isFinite(p)) {
    preferenceFit = 1 - FORMALITY.preferenceStrength * (1 - gaussian(mean - p, FORMALITY.preferenceSigma));
  }

  return {
    score: clamp(cohesion * preferenceFit),
    applicable: true,
    detail: { cohesion, maxGap, mean, preferenceFit },
  };
}
