/**
 * Personalization from explicit feedback — Beta–Bernoulli bandits with Thompson sampling.
 *
 * For every item and every (top, bottom) pair the user has given feedback on:
 *   α = α0 + Σ positive pseudo-counts (worn +2, liked +1)
 *   β = β0 + Σ negative pseudo-counts (skipped +0.5, disliked +2)
 *   θ ~ Beta(α, β)  sampled once per request with the seeded RNG
 *   factor = 1 + s·(2θ − 1)                       ∈ [1 − s, 1 + s]
 *
 * outfit factor = Π item factors × pair factor  (a product, not a mean: one strongly disliked item should
 *                 sink the outfit; with no feedback every factor is exactly 1).
 * Items/pairs with no feedback get factor 1 (prior mean), so a cold-start user is unaffected;
 * uncertainty (few observations) ⇒ wide Beta ⇒ more exploration, exactly as Thompson sampling intends.
 */
import { PERSONALIZE } from './config';
import type { Rng } from './rng';
import type { Outfit } from './types';

export type FeedbackAction = 'worn' | 'liked' | 'skipped' | 'disliked';
export const FEEDBACK_ACTIONS: FeedbackAction[] = ['worn', 'liked', 'skipped', 'disliked'];

export interface BetaCounts {
  alpha: number;
  beta: number;
}

export interface AffinityTable {
  items: Record<string, BetaCounts>;
  pairs: Record<string, BetaCounts>;
}

export interface FeedbackObservation {
  itemIds: string[];
  topId?: string | null;
  bottomId?: string | null;
  action: FeedbackAction;
}

export const pairKey = (topId: string, bottomId: string) => `${topId}|${bottomId}`;

export function emptyAffinity(): AffinityTable {
  return { items: {}, pairs: {} };
}

/** Pure aggregation of feedback into Beta pseudo-counts (prior not included). */
export function buildAffinity(observations: FeedbackObservation[]): AffinityTable {
  const table = emptyAffinity();
  const add = (bucket: Record<string, BetaCounts>, key: string, action: FeedbackAction) => {
    const u = PERSONALIZE.updates[action];
    if (!u) return;
    const cur = bucket[key] ?? { alpha: 0, beta: 0 };
    bucket[key] = { alpha: cur.alpha + u.alpha, beta: cur.beta + u.beta };
  };
  for (const o of observations) {
    for (const id of new Set(o.itemIds)) add(table.items, id, o.action);
    if (o.topId && o.bottomId) add(table.pairs, pairKey(o.topId, o.bottomId), o.action);
  }
  return table;
}

/** Posterior mean (for reporting). */
export function posteriorMean(c: BetaCounts | undefined): number {
  const a = PERSONALIZE.priorAlpha + (c?.alpha ?? 0);
  const b = PERSONALIZE.priorBeta + (c?.beta ?? 0);
  return a / (a + b);
}

export function createThompsonPersonalizer(table: AffinityTable, rng: Rng): (o: Outfit) => number {
  const hasData = Object.keys(table.items).length > 0 || Object.keys(table.pairs).length > 0;
  if (!hasData) return () => 1;

  const cache = new Map<string, number>();
  const sample = (key: string, counts: BetaCounts | undefined, strength: number): number => {
    if (!counts) return 1;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const theta = rng.beta(PERSONALIZE.priorAlpha + counts.alpha, PERSONALIZE.priorBeta + counts.beta);
    const f = 1 + strength * (2 * theta - 1);
    cache.set(key, f);
    return f;
  };

  return (o: Outfit) => {
    const items = [o.top, o.bottom, o.outerwear, o.footwear].filter(Boolean) as Array<{ id: string }>;
    let itemFactor = 1;
    for (const it of items) itemFactor *= sample(`i:${it.id}`, table.items[it.id], PERSONALIZE.itemStrength);
    const pk = pairKey(o.top.id, o.bottom.id);
    const pairFactor = sample(`p:${pk}`, table.pairs[pk], PERSONALIZE.pairStrength);
    return itemFactor * pairFactor;
  };
}
