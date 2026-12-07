/**
 * Freshness sub-score (replaces the old hard "not worn in 3 days" filter).
 *   recency(item) = 1 − exp(−days_since_worn / τ)   (never worn ⇒ 1, τ = 4 days)
 *   overuse(item) = 1 − p·(1 − exp(−max(0, wear_count − median) / s))
 *   score         = slot-weighted mean of recency × overuse
 */
import { FRESHNESS } from '../config';
import type { ItemFeatures, Outfit, ScorerResult } from '../types';
import { ScoringContext, weightedItemMean } from './context';

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysSinceWorn(item: ItemFeatures, now: Date): number | null {
  if (!item.lastWornAt) return null;
  return Math.max(0, (now.getTime() - item.lastWornAt.getTime()) / DAY_MS);
}

export function itemFreshness(item: ItemFeatures, ctx: ScoringContext): number {
  const days = daysSinceWorn(item, ctx.now);
  const recency = days == null ? 1 : 1 - Math.exp(-days / FRESHNESS.tauDays);
  const excess = Math.max(0, item.wearCount - ctx.medianWearCount);
  const overuse = 1 - FRESHNESS.overuseMaxPenalty * (1 - Math.exp(-excess / FRESHNESS.overuseScale));
  return recency * overuse;
}

export function scoreFreshness(o: Outfit, ctx: ScoringContext): ScorerResult {
  const recentlyWorn: string[] = [];
  const score = weightedItemMean(o, item => {
    const d = daysSinceWorn(item, ctx.now);
    if (d != null && d < 2) recentlyWorn.push(item.name);
    return itemFreshness(item, ctx);
  });
  return { score, applicable: true, detail: { recentlyWorn } };
}
