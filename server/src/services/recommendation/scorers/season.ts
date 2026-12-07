/**
 * Season sub-score: slot-weighted mean of per-item season-tag credit
 * (1 exact / all_seasons, 0.6 adjacent season, 0.2 opposite, 0.7 untagged).
 */
import { SEASON } from '../config';
import type { ItemFeatures, Outfit, ScorerResult } from '../types';
import { ScoringContext, weightedItemMean } from './context';

const ORDER = ['winter', 'spring', 'summer', 'fall'];

export function seasonCredit(item: ItemFeatures, season: string): number {
  if (item.seasons.length === 0) return SEASON.untaggedCredit;
  if (item.seasons.includes('all_seasons') || item.seasons.includes(season)) return SEASON.matchCredit;
  const i = ORDER.indexOf(season);
  const adjacent = [ORDER[(i + 1) % 4], ORDER[(i + 3) % 4]];
  if (item.seasons.some(s => adjacent.includes(s))) return SEASON.adjacentCredit;
  return SEASON.mismatchCredit;
}

export function scoreSeason(o: Outfit, ctx: ScoringContext): ScorerResult {
  const score = weightedItemMean(o, item => seasonCredit(item, ctx.season));
  return { score, applicable: true, detail: { season: ctx.season } };
}
