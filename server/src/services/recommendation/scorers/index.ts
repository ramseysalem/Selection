import { WEIGHTS } from '../config';
import type { Outfit, ScorerName, SubScores } from '../types';
import { SCORER_NAMES } from '../types';
import { scoreColor } from './color';
import type { ScoringContext } from './context';
import { scoreFormality } from './formality';
import { scoreFreshness } from './freshness';
import { scoreOccasion } from './occasion';
import { scorePattern } from './pattern';
import { scoreSeason } from './season';
import { scoreWeather } from './weather';

export * from './context';

export function computeSubScores(o: Outfit, ctx: ScoringContext): SubScores {
  return {
    color: scoreColor(o, ctx),
    formality: scoreFormality(o, ctx),
    weather: scoreWeather(o, ctx),
    occasion: scoreOccasion(o, ctx),
    season: scoreSeason(o, ctx),
    pattern: scorePattern(o),
    freshness: scoreFreshness(o, ctx),
  };
}

/** Weighted sum over applicable scorers, weights renormalized to sum to 1. */
export function combine(sub: SubScores, weights: Record<ScorerName, number> = WEIGHTS): number {
  let s = 0;
  let w = 0;
  for (const name of SCORER_NAMES) {
    if (!sub[name].applicable) continue;
    s += weights[name] * sub[name].score;
    w += weights[name];
  }
  return w > 0 ? s / w : 0;
}

/** Effective (renormalized) weight of each scorer for this request — used by explanations. */
export function effectiveWeights(sub: SubScores, weights: Record<ScorerName, number> = WEIGHTS): Record<ScorerName, number> {
  const total = SCORER_NAMES.reduce((acc, n) => acc + (sub[n].applicable ? weights[n] : 0), 0);
  const out = {} as Record<ScorerName, number>;
  for (const n of SCORER_NAMES) out[n] = sub[n].applicable && total > 0 ? weights[n] / total : 0;
  return out;
}
