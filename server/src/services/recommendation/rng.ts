/**
 * Seeded pseudo-random numbers. The engine never calls Math.random:
 * same seed + same inputs ⇒ identical output.
 */

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Standard normal via Box–Muller. */
  normal(): number;
  /** Gamma(shape, 1) via Marsaglia–Tsang. */
  gamma(shape: number): number;
  /** Beta(α, β) via two gammas. */
  beta(alpha: number, beta: number): number;
  /** Index sampled proportionally to non-negative weights. */
  weightedIndex(weights: number[]): number;
}

/** cyrb53-style 32-bit string hash, used to turn any seed into a PRNG state. */
export function hashSeed(input: string | number): number {
  const str = String(input);
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h1 ^ h2) >>> 0;
}

/** mulberry32: tiny, fast, good-enough 32-bit PRNG with full 2^32 period. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed: string | number): Rng {
  const next = mulberry32(hashSeed(seed));
  let spareNormal: number | null = null;

  const normal = (): number => {
    if (spareNormal !== null) {
      const v = spareNormal;
      spareNormal = null;
      return v;
    }
    let u = 0;
    while (u === 0) u = next();
    const v = next();
    const r = Math.sqrt(-2 * Math.log(u));
    spareNormal = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };

  const gamma = (shape: number): number => {
    if (shape <= 0) throw new Error('gamma shape must be > 0');
    if (shape < 1) {
      // Boost: Gamma(a) = Gamma(a+1) · U^(1/a)
      let u = 0;
      while (u === 0) u = next();
      return gamma(shape + 1) * Math.pow(u, 1 / shape);
    }
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x: number;
      let v: number;
      do {
        x = normal();
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      const u = next();
      if (u < 1 - 0.0331 * x * x * x * x) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  };

  const beta = (alpha: number, b: number): number => {
    const x = gamma(alpha);
    const y = gamma(b);
    return x / (x + y);
  };

  const weightedIndex = (weights: number[]): number => {
    const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
    if (!(total > 0)) return 0;
    let r = next() * total;
    for (let i = 0; i < weights.length; i++) {
      r -= Math.max(0, weights[i]);
      if (r < 0) return i;
    }
    return weights.length - 1;
  };

  return { next, normal, gamma, beta, weightedIndex };
}

/** Fresh random seed for requests that don't supply one (the one place randomness enters from outside). */
export function generateSeed(): string {
  // crypto is available in Node ≥ 15; only used at the API boundary, never inside scoring.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { randomInt } = require('crypto') as typeof import('crypto');
  return String(randomInt(0, 2 ** 31 - 1));
}
