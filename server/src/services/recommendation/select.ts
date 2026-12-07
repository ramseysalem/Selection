/**
 * Selection: seeded softmax sampling over Maximal Marginal Relevance.
 *
 *   mmr_i  = λ·total_i − (1 − λ)·max_{j ∈ picked} sim(i, j)
 *
 * Totals are used raw (0..1), not min-max normalized: normalizing inside a tight top-N pool turns a 0.05
 * score gap into ~0.8 and drowns the diversity term.
 *   P(i)   ∝ exp(mmr_i / T)          (sampled with the request's seeded RNG)
 *
 *   sim(i, j) = 0.75·(slot-weighted shared items) + 0.25·mean_{top,bottom} exp(−ΔE00 / 20)
 *
 * λ controls relevance vs. diversity; T controls exploration (T → 0 ⇒ greedy MMR).
 */
import { ciede2000 } from './color';
import { SELECT } from './config';
import type { Rng } from './rng';
import type { Outfit, OutfitSlot, ScoredOutfit } from './types';

const SLOTS: OutfitSlot[] = ['top', 'bottom', 'outerwear', 'footwear'];

export function outfitSimilarity(a: Outfit, b: Outfit): number {
  let shared = 0;
  let union = 0;
  for (const s of SLOTS) {
    const ia = a[s];
    const ib = b[s];
    if (!ia && !ib) continue;
    const w = SELECT.slotWeights[s] ?? 0;
    union += w;
    if (ia && ib && ia.id === ib.id) shared += w;
  }
  const itemSim = union ? shared / union : 0;
  const colorSim =
    (Math.exp(-ciede2000(a.top.colors[0].lab, b.top.colors[0].lab) / SELECT.colorSimilarityScale) +
      Math.exp(-ciede2000(a.bottom.colors[0].lab, b.bottom.colors[0].lab) / SELECT.colorSimilarityScale)) /
    2;
  return SELECT.itemSimilarityShare * itemSim + SELECT.colorSimilarityShare * colorSim;
}

export interface SelectOptions {
  count: number;
  poolSize?: number;
  lambda?: number;
  temperature?: number;
}

/** `candidates` must already be sorted best-first (deterministically). */
export function selectDiverse(candidates: ScoredOutfit[], rng: Rng, opts: SelectOptions): ScoredOutfit[] {
  const poolSize = opts.poolSize ?? SELECT.poolSize;
  const lambda = opts.lambda ?? SELECT.lambda;
  const T = opts.temperature ?? SELECT.temperature;
  const pool = candidates.slice(0, poolSize);
  if (pool.length === 0) return [];

  const rel = pool.map(c => c.total);

  const picked: number[] = [];
  const remaining = pool.map((_, i) => i);
  const maxSim = new Array(pool.length).fill(0);

  while (picked.length < opts.count && remaining.length > 0) {
    const mmr = remaining.map(i => lambda * rel[i] - (1 - lambda) * maxSim[i]);
    let choice: number;
    if (T <= 0) {
      choice = mmr.indexOf(Math.max(...mmr));
    } else {
      const top = Math.max(...mmr);
      choice = rng.weightedIndex(mmr.map(m => Math.exp((m - top) / T)));
    }
    const idx = remaining.splice(choice, 1)[0];
    picked.push(idx);
    for (const i of remaining) maxSim[i] = Math.max(maxSim[i], outfitSimilarity(pool[i].outfit, pool[idx].outfit));
  }
  return picked.map(i => pool[i]);
}
