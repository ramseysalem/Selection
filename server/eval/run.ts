/**
 * Offline evaluation: legacy matcher vs. Recommendation Engine v2.
 *
 *   npm run eval:recs                 → full run, writes eval/REPORT.md (headline numbers = holdout)
 *   npm run eval:recs -- --split=tune → tuning loop: prints tune-split ranking metrics only, writes nothing
 *
 * No network, no DB, no OpenAI.
 */
import fs from 'fs';
import path from 'path';
import { recommend } from '../src/services/recommendation/engine';
import { ENGINE_VERSION } from '../src/services/recommendation/config';
import { EngineAdapter, GeneratedOutfit, legacyAdapter, v2Adapter, v2Request } from './lib/adapters';
import { CheckOutfit, hardViolations, occasionFit, weatherAppropriate } from './lib/checks';
import { FixtureItem, GoldenPool, loadGolden, loadScenarios, loadWardrobes, Scenario, syntheticWardrobe, Wardrobe } from './lib/fixtures';
import { bootstrapDiffCI, intraListDiversity, mean, ndcgAtK, percentile, precisionAtK } from './lib/metrics';

const args = new Set(process.argv.slice(2));
const TUNE_ONLY = args.has('--split=tune');
const K = 3;
const SEEDED_RUNS = 100;

const wardrobes = loadWardrobes();
const scenarios = loadScenarios();
const golden = loadGolden();
const wById = new Map(wardrobes.map(w => [w.id, w]));
const sById = new Map(scenarios.map(s => [s.id, s]));
const engines: EngineAdapter[] = [legacyAdapter, v2Adapter];

const fmt = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : 'n/a');

// ── 1. Ranking quality on the golden pools ────────────────────────────────────────────────
interface PoolResult { pool: GoldenPool; ndcg: number; p3: number }

function rankingResults(engine: EngineAdapter, pools: GoldenPool[]): PoolResult[] {
  return pools.map(pool => {
    const w = wById.get(pool.wardrobe)!;
    const s = sById.get(pool.scenario)!;
    const order = engine.rankPool(pool.candidates, w, s);
    const ranked = order.map(i => pool.candidates[i].grade);
    const all = pool.candidates.map(c => c.grade);
    return { pool, ndcg: ndcgAtK(ranked, all, K), p3: precisionAtK(ranked, K) };
  });
}

function rankingSection(split: 'tune' | 'holdout') {
  const pools = golden.filter(p => p.split === split);
  const res = Object.fromEntries(engines.map(e => [e.name, rankingResults(e, pools)])) as Record<string, PoolResult[]>;
  const diffN = res.v2.map((r, i) => r.ndcg - res.legacy[i].ndcg);
  const diffP = res.v2.map((r, i) => r.p3 - res.legacy[i].p3);
  return {
    pools: pools.length,
    candidates: pools.reduce((s, p) => s + p.candidates.length, 0),
    legacy: { ndcg: mean(res.legacy.map(r => r.ndcg)), p3: mean(res.legacy.map(r => r.p3)) },
    v2: { ndcg: mean(res.v2.map(r => r.ndcg)), p3: mean(res.v2.map(r => r.p3)) },
    ciNdcg: bootstrapDiffCI(diffN),
    ciP3: bootstrapDiffCI(diffP),
    wins: diffN.filter(d => d > 1e-9).length,
    losses: diffN.filter(d => d < -1e-9).length,
    perPool: res,
  };
}

if (TUNE_ONLY) {
  const t = rankingSection('tune');
  console.log(`TUNE split (${t.pools} pools, ${t.candidates} candidates)`);
  console.log(`  legacy NDCG@3 ${fmt(t.legacy.ndcg)}  P@3 ${fmt(t.legacy.p3)}`);
  console.log(`  v2     NDCG@3 ${fmt(t.v2.ndcg)}  P@3 ${fmt(t.v2.p3)}   (wins ${t.wins} / losses ${t.losses})`);
  for (const r of t.perPool.v2) {
    const l = t.perPool.legacy.find(x => x.pool.pool_id === r.pool.pool_id)!;
    console.log(`  ${r.pool.pool_id.padEnd(8)} v2 ndcg ${fmt(r.ndcg)} p3 ${fmt(r.p3)} | legacy ndcg ${fmt(l.ndcg)} p3 ${fmt(l.p3)}`);
  }
  process.exit(0);
}

// ── 2. End-to-end generation quality (every wardrobe × every scenario) ────────────────────
function toCheck(o: GeneratedOutfit, raw: Map<string, FixtureItem>): CheckOutfit {
  return {
    top: raw.get(o.top)!,
    bottom: raw.get(o.bottom)!,
    outerwear: o.outerwear ? raw.get(o.outerwear) : undefined,
    footwear: o.footwear ? raw.get(o.footwear) : undefined,
  };
}

function generationSection(engine: EngineAdapter) {
  let outfits = 0;
  let violating = 0;
  let weatherN = 0;
  let weatherOk = 0;
  let occOk = 0;
  let occCoreOk = 0;
  let emptyRequests = 0;
  const byRule: Record<string, number> = {};
  for (const w of wardrobes) {
    const raw = new Map(w.raw.map(i => [i.id, i]));
    for (const s of scenarios) {
      const recs = engine.generate(w.items, s, 'eval');
      if (recs.length === 0) emptyRequests++;
      for (const r of recs) {
        const c = toCheck(r, raw);
        outfits++;
        const v = hardViolations(c, s);
        if (v.length) violating++;
        v.forEach(x => (byRule[x] = (byRule[x] ?? 0) + 1));
        const wa = weatherAppropriate(c, s);
        if (wa !== null) {
          weatherN++;
          if (wa) weatherOk++;
        }
        if (occasionFit(c, s)) occOk++;
        if (occasionFit({ top: c.top, bottom: c.bottom }, s)) occCoreOk++;
      }
    }
  }
  return {
    requests: wardrobes.length * scenarios.length,
    outfits,
    emptyRequests,
    violationRate: outfits ? violating / outfits : NaN,
    byRule,
    weatherRate: weatherN ? weatherOk / weatherN : NaN,
    occasionRate: outfits ? occOk / outfits : NaN,
    occasionCoreRate: outfits ? occCoreOk / outfits : NaN,
  };
}

// ── 3. Diversity / coverage / repetition over seeded runs ────────────────────────────────
const DIVERSITY_SCENARIOS = ['hot', 'mild', 'cold', 'rain'].map(bucket => {
  const pick = scenarios.find(s => {
    const t = s.weather?.feels_like_f ?? s.weather?.temperature_f;
    if (!s.weather || t == null) return false;
    if (bucket === 'rain') return s.weather.precipitation === 'rain';
    if (s.weather.precipitation !== 'none') return false;
    if (bucket === 'hot') return t >= 80;
    if (bucket === 'mild') return t >= 55 && t < 80;
    return t < 45;
  });
  return pick!;
}).filter(Boolean);

function diversitySection(engine: EngineAdapter) {
  const ild: number[] = [];
  const coverage: number[] = [];
  const repetition: number[] = [];
  for (const w of wardrobes) {
    const outfitItems = w.items.filter(i => i.category !== 'accessories').length;
    for (const s of DIVERSITY_SCENARIOS) {
      const seen = new Set<string>();
      let prev: Set<string> | null = null;
      for (let run = 0; run < SEEDED_RUNS; run++) {
        const recs = engine.generate(w.items, s, `div-${run}`);
        const lists = recs.map(r => [r.top, r.bottom, r.outerwear, r.footwear].filter(Boolean) as string[]);
        if (lists.length >= 2) ild.push(intraListDiversity(lists));
        const cur = new Set(lists.flat());
        cur.forEach(id => seen.add(id));
        if (prev && cur.size) repetition.push([...cur].filter(id => prev!.has(id)).length / cur.size);
        prev = cur;
      }
      coverage.push(seen.size / outfitItems);
    }
  }
  return { ild: mean(ild), coverage: mean(coverage), repetition: mean(repetition) };
}

// ── 4. Determinism ───────────────────────────────────────────────────────────────────────
function determinismSection() {
  let identical = 0;
  let total = 0;
  let seedSensitive = 0;
  for (const w of wardrobes) {
    for (const s of scenarios) {
      const a = recommend(w.items, v2Request(s, 'det-1'));
      const b = recommend(w.items, v2Request(s, 'det-1'));
      const c = recommend(w.items, v2Request(s, 'det-2'));
      const sig = (r: typeof a) => JSON.stringify(r.recommendations.map(x => [x.key, x.score, x.sub_scores, x.explanations]));
      total++;
      if (sig(a) === sig(b)) identical++;
      if (sig(a) !== sig(c)) seedSensitive++;
    }
  }
  return { total, identical, seedSensitive };
}

// ── 5. Latency ───────────────────────────────────────────────────────────────────────────
function latencySection() {
  const s = scenarios.find(x => x.weather?.precipitation === 'rain') ?? scenarios[0];
  const out: Array<{ size: number; engine: string; p50: number; p95: number }> = [];
  for (const size of [20, 100, 300]) {
    const items = syntheticWardrobe(size, wardrobes);
    for (const e of engines) {
      const times: number[] = [];
      for (let i = 0; i < 3; i++) e.generate(items, s, `warm-${i}`); // warm-up (JIT)
      for (let i = 0; i < 40; i++) {
        const t0 = process.hrtime.bigint();
        e.generate(items, s, `lat-${i}`);
        times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
      out.push({ size, engine: e.name, p50: percentile(times, 50), p95: percentile(times, 95) });
    }
  }
  return out;
}

// ── Run + report ─────────────────────────────────────────────────────────────────────────
const t0 = Date.now();
const holdout = rankingSection('holdout');
const tune = rankingSection('tune');
const gen = Object.fromEntries(engines.map(e => [e.name, generationSection(e)]));
const div = Object.fromEntries(engines.map(e => [e.name, diversitySection(e)]));
const det = determinismSection();
const lat = latencySection();

const ruleList = (r: Record<string, number>) =>
  Object.keys(r).length ? Object.entries(r).sort().map(([k, v]) => `${k}: ${v}`).join(', ') : '—';

const report = `# Recommendation Engine Evaluation

_Generated by \`npm run eval:recs\` — engine ${ENGINE_VERSION}. Offline: no network, DB or OpenAI. Do not edit by hand._

Fixtures: ${wardrobes.length} synthetic wardrobes (${wardrobes.map(w => w.items.length).join(' / ')} items), ${scenarios.length} scenarios,
${golden.length} judged pools (${golden.reduce((s, p) => s + p.candidates.length, 0)} graded outfits, rules in \`fixtures/LABELING_RULES.md\`).

## 1. Ranking quality vs golden labels — **holdout** (${holdout.pools} pools, ${holdout.candidates} outfits)

Each engine re-ranks every judged pool; graded relevance 0–3, "relevant" = grade ≥ 2.

| Metric | Legacy | v2 | Δ (95% bootstrap CI) |
|---|---:|---:|---|
| NDCG@3 | ${fmt(holdout.legacy.ndcg)} | **${fmt(holdout.v2.ndcg)}** | ${fmt(holdout.v2.ndcg - holdout.legacy.ndcg)} [${fmt(holdout.ciNdcg[0])}, ${fmt(holdout.ciNdcg[1])}] |
| Precision@3 | ${fmt(holdout.legacy.p3)} | **${fmt(holdout.v2.p3)}** | ${fmt(holdout.v2.p3 - holdout.legacy.p3)} [${fmt(holdout.ciP3[0])}, ${fmt(holdout.ciP3[1])}] |

Per-pool NDCG@3: v2 better on ${holdout.wins}, worse on ${holdout.losses}, tied on ${holdout.pools - holdout.wins - holdout.losses}.

Tune split (${tune.pools} pools, used for tuning — not a performance claim): legacy NDCG@3 ${fmt(tune.legacy.ndcg)} / P@3 ${fmt(tune.legacy.p3)}; v2 NDCG@3 ${fmt(tune.v2.ndcg)} / P@3 ${fmt(tune.v2.p3)}.

## 2. End-to-end recommendations (${gen.v2.requests} requests = every wardrobe × scenario, top-3 each)

Checked by an independent implementation of the rulebook (\`eval/lib/checks.ts\`), not by the engine's own constraints.

| Metric | Legacy | v2 |
|---|---:|---:|
| Outfits returned | ${gen.legacy.outfits} | ${gen.v2.outfits} |
| Requests with no outfit | ${gen.legacy.emptyRequests} | ${gen.v2.emptyRequests} |
| Hard-constraint violation rate | ${pct(gen.legacy.violationRate)} | **${pct(gen.v2.violationRate)}** |
| Weather-appropriateness rate | ${pct(gen.legacy.weatherRate)} | **${pct(gen.v2.weatherRate)}** |
| Occasion/formality-fit rate (full outfit as returned) | ${pct(gen.legacy.occasionRate)} | ${pct(gen.v2.occasionRate)} |
| Occasion/formality-fit rate (top + bottom only, like-for-like) | ${pct(gen.legacy.occasionCoreRate)} | ${pct(gen.v2.occasionCoreRate)} |

Legacy returns only a top and a bottom; v2 also adds footwear and outerwear, and each extra piece is another chance to
miss the occasion's formality range (e.g. a 7/10 wool coat over a formal outfit, or 3/10 sneakers for athletic). v2's empty
requests are all the streetwear wardrobe (w3) asked for business/formal: nothing it owns qualifies, so v2 says so
instead of returning a rule-violating outfit (legacy's violations in those cells are counted above).

Violations by rule — legacy: ${ruleList(gen.legacy.byRule)}; v2: ${ruleList(gen.v2.byRule)}.

## 3. Diversity over ${SEEDED_RUNS} seeded runs (${wardrobes.length} wardrobes × ${DIVERSITY_SCENARIOS.length} scenarios: ${DIVERSITY_SCENARIOS.map(s => s.id).join(', ')})

| Metric | Legacy | v2 |
|---|---:|---:|
| Intra-list diversity (mean pairwise 1 − Jaccard of item sets) | ${fmt(div.legacy.ild)} | ${fmt(div.v2.ild)} |
| Catalog coverage (share of wardrobe ever recommended) | ${pct(div.legacy.coverage)} | ${pct(div.v2.coverage)} |
| Item repetition rate (share of items repeated from previous run) | ${pct(div.legacy.repetition)} | ${pct(div.v2.repetition)} |

## 4. Determinism (v2)

- Same seed ⇒ identical output: **${det.identical}/${det.total}** requests.
- Different seed ⇒ different output: ${det.seedSensitive}/${det.total} requests (the rest have one clearly dominant set of outfits or tiny pools).

## 5. Latency (single request, in-process, ms)

| Wardrobe size | Legacy p50 | Legacy p95 | v2 p50 | v2 p95 |
|---:|---:|---:|---:|---:|
${[20, 100, 300]
  .map(size => {
    const l = lat.find(x => x.size === size && x.engine === 'legacy')!;
    const v = lat.find(x => x.size === size && x.engine === 'v2')!;
    return `| ${size} | ${fmt(l.p50, 2)} | ${fmt(l.p95, 2)} | ${fmt(v.p50, 2)} | ${fmt(v.p95, 2)} |`;
  })
  .join('\n')}

## Caveats

- Golden grades were produced by a deterministic script applying the written rulebook (consistent, but one labeler's
  rules); engine v2's hard constraints and occasion ranges were aligned to the same written rulebook before any eval run.
  Ranking metrics therefore measure agreement with that rulebook, not with real users — online metrics
  (\`GET /api/metrics/recommendations\`) are the real test.
- Legacy is evaluated exactly as production called it: °F temperatures passed into °C thresholds, top+bottom only.
- Legacy can only score top+bottom, so pool candidates that differ only in outerwear/footwear tie for it.

_Run time: ${((Date.now() - t0) / 1000).toFixed(1)}s_
`;

fs.writeFileSync(path.join(__dirname, 'REPORT.md'), report);
console.log(report);
