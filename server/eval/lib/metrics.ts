/**
 * Offline ranking and list-quality metrics. All pure.
 */

/** DCG with graded gains (2^g − 1) and log2 discount. */
export function dcg(grades: number[], k: number): number {
  let s = 0;
  for (let i = 0; i < Math.min(k, grades.length); i++) s += (Math.pow(2, grades[i]) - 1) / Math.log2(i + 2);
  return s;
}

/** NDCG@k of a ranked list of grades, normalized by the ideal ordering of `allGrades` (the whole judged pool). */
export function ndcgAtK(rankedGrades: number[], allGrades: number[], k: number): number {
  const ideal = dcg([...allGrades].sort((a, b) => b - a), k);
  return ideal === 0 ? 0 : dcg(rankedGrades, k) / ideal;
}

/** Fraction of the top-k with grade ≥ threshold. */
export function precisionAtK(rankedGrades: number[], k: number, threshold = 2): number {
  const top = rankedGrades.slice(0, k);
  return top.length === 0 ? 0 : top.filter(g => g >= threshold).length / k;
}

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

export function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

/** Intra-list diversity: mean pairwise (1 − Jaccard) between the item sets of the recommended outfits. */
export function intraListDiversity(lists: string[][]): number {
  if (lists.length < 2) return 0;
  let s = 0;
  let n = 0;
  for (let i = 0; i < lists.length; i++) {
    for (let j = i + 1; j < lists.length; j++) {
      const a = new Set(lists[i]);
      const b = new Set(lists[j]);
      const inter = [...a].filter(x => b.has(x)).length;
      const union = new Set([...a, ...b]).size;
      s += union ? 1 - inter / union : 0;
      n++;
    }
  }
  return s / n;
}

/** Bootstrap 95% CI of the mean of paired differences (seeded, deterministic). */
export function bootstrapDiffCI(diffs: number[], iterations = 2000, seed = 12345): [number, number] {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const means: number[] = [];
  for (let it = 0; it < iterations; it++) {
    let s = 0;
    for (let i = 0; i < diffs.length; i++) s += diffs[Math.floor(rand() * diffs.length)];
    means.push(s / diffs.length);
  }
  return [percentile(means, 2.5), percentile(means, 97.5)];
}
