import { composeCandidates } from '../compose';
import { itemViolations, outfitViolations, RULES } from '../constraints';
import { normalizeOccasion, recommend } from '../engine';
import { extractFeatures } from '../features';
import { buildAffinity, createThompsonPersonalizer, emptyAffinity, posteriorMean } from '../personalize';
import { createRng, hashSeed } from '../rng';
import { outfitSimilarity, selectDiverse } from '../select';
import type { ScoredOutfit } from '../types';
import { ctx, f, item, NOW, sampleWardrobe } from './fixtures';

describe('seeded RNG', () => {
  it('is deterministic per seed and different across seeds', () => {
    const a = createRng('abc');
    const b = createRng('abc');
    const c = createRng('abd');
    const xs = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(xs);
    expect(hashSeed('x')).toBe(hashSeed('x'));
  });

  it('produces uniform-ish values in [0,1) and Beta samples with the right mean', () => {
    const r = createRng(42);
    const u = Array.from({ length: 20000 }, () => r.next());
    expect(Math.min(...u)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...u)).toBeLessThan(1);
    expect(u.reduce((s, x) => s + x, 0) / u.length).toBeCloseTo(0.5, 1);
    const betas = Array.from({ length: 20000 }, () => r.beta(3, 7));
    expect(betas.reduce((s, x) => s + x, 0) / betas.length).toBeCloseTo(0.3, 2);
    const small = Array.from({ length: 5000 }, () => r.gamma(0.5));
    expect(small.reduce((s, x) => s + x, 0) / small.length).toBeCloseTo(0.5, 1);
  });

  it('weightedIndex respects weights', () => {
    const r = createRng(7);
    const counts = [0, 0, 0];
    for (let i = 0; i < 9000; i++) counts[r.weightedIndex([1, 2, 0])]++;
    expect(counts[2]).toBe(0);
    expect(counts[1] / counts[0]).toBeGreaterThan(1.7);
    expect(counts[1] / counts[0]).toBeLessThan(2.3);
  });
});

describe('hard constraints', () => {
  const shorts = f({ category: 'bottoms', subcategory: 'shorts', ai_formality_score: 3 });
  const tee = f({ category: 'tops', subcategory: 'tee_shirts', ai_formality_score: 3 });
  const trousers = f({ category: 'bottoms', subcategory: 'dress_pants', ai_formality_score: 8 });
  const tank = f({ category: 'tops', subcategory: 'tank_tops', ai_formality_score: 1 });

  it('no shorts below 60°F, fine at 75°F', () => {
    expect(itemViolations(shorts, ctx({ weather: { temperatureF: 50 } })).map(v => v.rule)).toContain(RULES.COLD_EXPOSED);
    expect(itemViolations(shorts, ctx({ weather: { temperatureF: 75 } }))).toHaveLength(0);
  });

  it('no athletic pieces or shorts for business/formal', () => {
    const c = ctx({ occasion: 'business' });
    expect(itemViolations(tank, c).map(v => v.rule)).toContain(RULES.ATHLETIC_AT_DRESSY);
    expect(itemViolations(shorts, c).map(v => v.rule)).toContain(RULES.SHORTS_AT_DRESSY);
  });

  it('no heavy items at ≥ 80°F', () => {
    const parka = f({ category: 'outerwear', subcategory: 'coats', warmth: 5, material: 'down' });
    expect(itemViolations(parka, ctx({ weather: { temperatureF: 88 } })).map(v => v.rule)).toContain(RULES.HEAVY_IN_HEAT);
  });

  it('rejects outer layers as tops and formality spread ≥ 5', () => {
    const coat = f({ category: 'outerwear', subcategory: 'coats', ai_formality_score: 7 });
    expect(outfitViolations({ top: coat, bottom: trousers }, ctx()).map(v => v.rule)).toContain(RULES.OUTER_AS_TOP);
    const gym = f({ category: 'bottoms', subcategory: 'pants', ai_formality_score: 1 });
    const blazer = f({ category: 'outerwear', subcategory: 'blazers', ai_formality_score: 8 });
    expect(outfitViolations({ top: tee, bottom: gym, outerwear: blazer }, ctx()).map(v => v.rule)).toContain(RULES.FORMALITY_GAP);
  });

  it('requires a coat below 35°F (only when one is owned)', () => {
    const c = ctx({ weather: { temperatureF: 20 } });
    const jeans = f({ category: 'bottoms', subcategory: 'jeans', ai_formality_score: 4 });
    expect(outfitViolations({ top: tee, bottom: jeans }, c).map(v => v.rule)).toContain(RULES.NO_COAT_IN_COLD);
    expect(outfitViolations({ top: tee, bottom: jeans }, c, { coatAvailable: false })).toHaveLength(0);
  });

  it('avoid colors are excluded by ΔE00, not exact string match', () => {
    const red = f({ category: 'tops', color_primary: '#E00000' });
    expect(itemViolations(red, ctx({ preferences: { avoidColors: ['#FF0000'] } })).map(v => v.rule)).toContain(RULES.AVOID_COLOR);
  });
});

describe('composition', () => {
  it('adds outerwear when cold/rainy and footwear when owned; never violates constraints', () => {
    const items = sampleWardrobe().map(extractFeatures);
    const c = ctx({ weather: { temperatureF: 40, description: 'light rain' }, occasion: 'business' }, items);
    const { candidates, stats } = composeCandidates(items, c);
    expect(stats.outerwearRequired).toBe(true);
    expect(candidates.length).toBeGreaterThan(0);
    for (const cand of candidates) {
      expect(cand.outfit.outerwear).toBeDefined();
      expect(cand.outfit.footwear).toBeDefined();
      expect(outfitViolations(cand.outfit, c)).toHaveLength(0);
    }
    expect(stats.rejectedByRule[RULES.ATHLETIC_AT_DRESSY]).toBeGreaterThan(0);
  });
});

describe('selection (softmax + MMR)', () => {
  const mk = (top: string, bottom: string, total: number): ScoredOutfit => ({
    key: `${top}|${bottom}`,
    outfit: {
      top: f({ id: top, category: 'tops', color_primary: '#FFFFFF' }),
      bottom: f({ id: bottom, category: 'bottoms', color_primary: '#1F2A44' }),
    },
    subScores: {} as any,
    base: total,
    personalization: 1,
    total,
  });

  it('similarity is 1 for identical outfits and lower when items differ', () => {
    const a = mk('t1', 'b1', 1).outfit;
    expect(outfitSimilarity(a, a)).toBeCloseTo(1, 5);
    expect(outfitSimilarity(a, mk('t2', 'b2', 1).outfit)).toBeLessThan(0.5);
  });

  it('greedy MMR (T=0) avoids picking the same top three times', () => {
    const cands = [mk('t1', 'b1', 0.95), mk('t1', 'b2', 0.94), mk('t1', 'b3', 0.93), mk('t2', 'b4', 0.9), mk('t3', 'b5', 0.89)];
    const picked = selectDiverse(cands, createRng(1), { count: 3, temperature: 0, lambda: 0.7 });
    expect(new Set(picked.map(p => p.outfit.top.id)).size).toBeGreaterThanOrEqual(2);
    expect(picked[0].key).toBe('t1|b1');
  });

  it('λ = 1 is pure relevance', () => {
    const cands = [mk('t1', 'b1', 0.95), mk('t1', 'b2', 0.94), mk('t2', 'b3', 0.5)];
    const picked = selectDiverse(cands, createRng(1), { count: 2, temperature: 0, lambda: 1 });
    expect(picked.map(p => p.key)).toEqual(['t1|b1', 't1|b2']);
  });
});

describe('engine', () => {
  const wardrobe = sampleWardrobe();
  const req = { occasion: 'work', weather: { temperatureF: 45, description: 'overcast' }, now: NOW };

  it('same seed ⇒ identical output; new seed ⇒ may differ', () => {
    const a = recommend(wardrobe, { ...req, seed: 's1' });
    const b = recommend(wardrobe, { ...req, seed: 's1' });
    const strip = (r: typeof a) => r.recommendations.map(x => ({ ...x }));
    expect(strip(a)).toEqual(strip(b));
    expect(a.seed).toBe('s1');
    expect(a.engine_version).toMatch(/^v2/);
  });

  it('returns sub-scores, explanations and slot items; maps "work" → business', () => {
    const r = recommend(wardrobe, { ...req, seed: 'x' });
    expect(r.context.occasion).toBe('business');
    expect(r.recommendations.length).toBeGreaterThan(0);
    const top = r.recommendations[0];
    expect(top.items.top).toBeDefined();
    expect(top.items.bottom).toBeDefined();
    expect(top.items.outerwear).toBeDefined(); // 45°F ⇒ outer layer required
    expect(top.sub_scores.weather).not.toBeNull();
    expect(top.explanations.length).toBeGreaterThan(0);
    for (const rec of r.recommendations) expect(rec.items.bottom!.id).not.toBe('shorts');
  });

  it('generates a seed when none is given', () => {
    expect(recommend(wardrobe, req).seed).toMatch(/^\d+$/);
  });

  it('returns nothing (not a bad outfit) when no bottoms exist', () => {
    const r = recommend(wardrobe.filter(i => i.category !== 'bottoms'), { ...req, seed: 'x' });
    expect(r.recommendations).toHaveLength(0);
  });

  it('normalizes frontend occasion labels', () => {
    expect(normalizeOccasion('semi-formal')).toBe('smart_casual');
    expect(normalizeOccasion('active')).toBe('athletic');
    expect(normalizeOccasion('nonsense')).toBeUndefined();
  });

  it('stays fast at 300 items', () => {
    const big = Array.from({ length: 300 }, (_, i) => ({ ...wardrobe[i % wardrobe.length], id: `x${i}` }));
    const t0 = Date.now();
    recommend(big, { ...req, seed: 'perf' });
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('personalization (Beta + Thompson)', () => {
  it('aggregates feedback into pseudo-counts', () => {
    const t = buildAffinity([
      { itemIds: ['a', 'b'], topId: 'a', bottomId: 'b', action: 'worn' },
      { itemIds: ['a', 'c'], topId: 'a', bottomId: 'c', action: 'disliked' },
    ]);
    expect(t.items.a).toEqual({ alpha: 2, beta: 2 });
    expect(t.pairs['a|b']).toEqual({ alpha: 2, beta: 0 });
    expect(posteriorMean(t.pairs['a|b'])).toBeCloseTo(0.75);
  });

  it('is neutral with no data and favors liked items on average', () => {
    const o = { top: f({ id: 'liked', category: 'tops' }), bottom: f({ id: 'meh', category: 'bottoms' }) };
    expect(createThompsonPersonalizer(emptyAffinity(), createRng(1))(o)).toBe(1);
    const t = buildAffinity(Array.from({ length: 10 }, () => ({ itemIds: ['liked'], topId: null, bottomId: null, action: 'liked' as const })));
    let s = 0;
    for (let i = 0; i < 200; i++) s += createThompsonPersonalizer(t, createRng(i))(o);
    expect(s / 200).toBeGreaterThan(1.03);
  });

  it('feedback changes rankings through the engine', () => {
    const wardrobe = sampleWardrobe();
    const base = recommend(wardrobe, { occasion: 'casual', weather: { temperatureF: 70 }, now: NOW, seed: 'p' });
    const firstTop = base.recommendations[0].items.top!.id;
    const affinity = buildAffinity(
      Array.from({ length: 30 }, () => ({ itemIds: [firstTop], topId: null, bottomId: null, action: 'disliked' as const })),
    );
    const after = recommend(wardrobe, { occasion: 'casual', weather: { temperatureF: 70 }, now: NOW, seed: 'p', affinity });
    const rec = after.recommendations.find(r => r.items.top!.id === firstTop);
    if (rec) expect(rec.personalization).toBeLessThan(1);
    expect(after.recommendations[0].items.top!.id).not.toBe(firstTop);
  });
});

describe('item() helper sanity', () => {
  it('builds items', () => {
    expect(item({ category: 'tops' }).category).toBe('tops');
  });
});
