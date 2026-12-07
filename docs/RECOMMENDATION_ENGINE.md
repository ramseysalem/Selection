# Recommendation Engine v2

How Outfit Matcher turns a wardrobe into three outfit suggestions — with every formula, why it is shaped the
way it is, how it was evaluated, and where it is still weak.

Code: `server/src/services/recommendation/` · Tunables: `config.ts` · Eval: `server/eval/` (`npm run eval:recs`).

---

## 0. The one-paragraph version

GPT-4o is used **only at upload time** to turn a photo into structured features (category, colors, formality,
warmth, pattern, layering role, material, seasons, occasions). Everything after that is **deterministic math plus
seeded randomness**: each item becomes a numeric feature vector; hard constraints remove unwearable combinations;
a beam search composes top + bottom (+ outer layer + shoes); seven sub-scores in [0, 1] are combined with fixed
weights; a Beta–Bernoulli bandit (Thompson sampling) personalizes from feedback; and a softmax over Maximal
Marginal Relevance picks three outfits that are both good and different from each other. The same seed and inputs
always produce the same output. On a held-out golden set the engine improves NDCG@3 from 0.568 to 0.872 over the
previous rule-based matcher and cuts hard-rule violations from 41% to 0%.

**Why no LLM for matching?** Cost and latency per request, no reproducibility, no way to unit-test "taste", and
no principled exploration. A scoring function is cheap (≈5 ms at 100 items), testable, explainable from its own
terms, and improvable with offline metrics.

---

## 1. Pipeline

```
WardrobeItem[] (DB rows)
   │  features.ts        normalize → ItemFeatures (Lab colors, formality, warmth, pattern, slot, …)
   ▼
ItemFeatures[] ──► constraints.ts (item-level)  ── reject + count by rule
   │
   │  compose.ts         top × bottom → constraints (outfit-level) → score → beam K=40 (≤4 per item)
   │                     + outerwear (required when cold/wet) → beam
   │                     + footwear (when owned)              → beam
   ▼
ScoredOutfit[]  total = (Σ wₖ·sₖ over applicable scorers) × personalization (Thompson)
   │  select.ts          top-30 → softmax(MMR / T) with seeded RNG → 3 outfits
   ▼
explain.ts               top contributions → human-readable reasons + warnings
```

Entry point: `recommend(items, { occasion, weather, preferences, seed, now, affinity })` in `engine.ts`.
I/O (DB, weather, logging) lives outside the engine in `services/recommendationService.ts`.

---

## 2. Feature layer (`features.ts`)

| Feature | Source (first available) | Fallback |
|---|---|---|
| slot | category + layering role | sweaters/hoodies/cardigans (stored as `outerwear` in the DB enum) → **top** slot as a mid layer; coats/jackets/blazers → outerwear slot |
| formality 1–10 | `ai_formality_score` | subcategory table (tee 3, button-up 6, dress pants 8, …) ± name keywords |
| warmth 1–5 | `warmth` (vision) | subcategory table (tank 1, tee 2, jeans 3, coat 4) + material delta (down +1.5, wool/fleece +1, linen −0.5) |
| pattern | `pattern` (vision) | name keywords (plaid/flannel, stripe, floral, graphic) → else solid |
| colors | primary + `ai_color_palette` + secondary | weights 0.65 primary, remaining 0.35 with geometric decay |
| neutrality | computed from Lab (below) | denim/chambray gets a floor of 0.85 |
| properties | `ai_material_properties` | waterproof-ish materials (nylon, gore-tex, waxed) add `water_resistant` |

`derived[]` records which fields came from fallbacks, so explanations and debugging can tell AI facts from guesses.

---

## 3. Color science (`color.ts`)

**Conversion.** hex → sRGB → linear RGB (inverse sRGB companding) → CIE XYZ (D65 matrix) → CIELAB → LCh.

**Perceptual distance: CIEDE2000** (Sharma, Wu & Dalal 2005), validated in tests against 20 published reference
pairs to 4 decimals. Used for: favorite/avoid colors (ΔE00 < 12 / < 10), outfit similarity in MMR, and naming
colors in explanations.

**Neutrality** ∈ [0, 1] is the max of four computed routes (no hardcoded hex list):

| route | rule (logistic ramps, softness 3 chroma units) | catches |
|---|---|---|
| low chroma | C\* < 12 | white, greys, black |
| dark | L\* < 25 and C\* below a limit that rises from 30 to 90 as L\* → 13 | navy (#1F2A44 *and* #000080), charcoal, chocolate |
| earth | hue 40–110°, L\* ≥ 22, C\* < 34 (light) … 52 (dark) | beige, camel, khaki, tan, brown (#8B4513) |
| pale | L\* > 85, C\* < 20 | cream, ivory, blush |

A single "C\* < 12" threshold would call navy #000080 (C\* ≈ 80) and brown #8B4513 — exactly the hexes the vision
prompt emits — "chromatic", which is wrong for clothing.

**Harmony angles on an RYB wheel.** CIELAB hue puts blue/orange ≈110° apart, so "complementary = 180°" would
reward the wrong pairs. Hue for harmony is the HSV hue mapped piecewise-linearly onto the Itten (RYB) wheel
(red 0°, orange 60°, yellow 120°, green 180°, blue 240°, violet 300°), where the classic complements are 180° apart.

**Pair score** for colors c₁, c₂ with neutrality n = max(n₁, n₂), lightness gap ΔL, hue gap Δh:

```
neutral   = 0.80 + 0.17 · smoothstep(ΔL, 5, 45)                      # neutrals go with anything; contrast helps
bump      = maxₖ Aₖ · exp(−(Δh − μₖ)² / 2σₖ²)
            monochrome  μ=0°   σ=18°  A=0.92   (× 0.45 + 0.55·smoothstep(ΔL, 8, 28): same hue needs light/dark contrast)
            analogous   μ=30°  σ=14°  A=0.88
            triadic     μ=120° σ=14°  A=0.74
            complement  μ=180° σ=22°  A=0.82
chromatic = 0.22 + 0.78 · bump                                        # the "near-miss" zone between bumps falls to the floor
            × 0.6^((0.5 − bump)/0.5)   if both C* > 55 and bump < 0.5  # two loud, non-harmonious colors compete
pair      = n · neutral + (1 − n) · chromatic
```

Gaussian bumps instead of if/else buckets make the score smooth: a 25° pair isn't scored as "not analogous"
because it missed a 30° bucket edge.

**Garment pair** = palette-weighted mean over all color pairs (Σᵢⱼ wᵢwⱼ·pair(cᵢ, cⱼ)).
**Outfit color score** = weighted mean over visually adjacent garments — top|bottom 1.0, outer|top 0.6,
outer|bottom 0.6, bottom|shoes 0.35, top|shoes 0.15, outer|shoes 0.15 — × 0.85 per accent hue beyond two
(busyness), + 0.08 if any garment's dominant color is within ΔE00 12 of a favorite color.

---

## 4. Sub-scores (`scorers/`, each pure, each in [0, 1])

Total = Σ wₖ·sₖ over **applicable** scorers, with weights renormalized to sum to 1 (no weather ⇒ the weather
weight is redistributed rather than scoring every outfit a fake 0.8).

| scorer | weight | formula |
|---|---:|---|
| color | 0.24 | §3 |
| weather | 0.22 | thermal Gaussian × precipitation factor |
| formality | 0.16 | pairwise cohesion × preference fit |
| occasion | 0.16 | 0.7·interval fit + 0.3·tag overlap |
| freshness | 0.10 | recency × overuse |
| pattern | 0.08 | at most one bold pattern |
| season | 0.04 | season-tag credit |

### Weather (°F everywhere)
The previous matcher compared °F from the weather API against °C thresholds (`< 10` cold, `> 25` warm), so
almost every day was "warm". v2 is °F end to end (client weather without a unit is treated as °F; `unit: 'C'` is
converted) with a regression test.

```
T   = feels-like °F (else air temp − min(12, 0.35·(wind − 5)) when T < 50 and wind > 5)
W*  = piecewise-linear target warmth: 100°F→3, 88→3.5, 78→4.5, 70→5.2, 62→6, 55→7.2, 48→8.5, 40→9.5, 32→10.3, 20→11.2, 0→12
W   = warmth(top) + warmth(bottom) + warmth(outer) + 0.25·warmth(shoes)          # layering adds up
thermal = exp(−(W − W*)² / 2σ²),  σ = 1.3 when under-dressed, 2.5 when over-dressed
precip  = Π(0.55 per suede/canvas/linen/silk piece exposed) × (0.9 leather shoes)
          × (0.82 if no water-resistant outer layer) × snow footwear (boots 1.0, sneakers 0.85, open shoes 0.6)
weather = thermal × precip
```
Asymmetric σ: being cold is worse than being slightly warm (you can take a layer off).

### Formality (cohesion only — the occasion is scored once, below)
```
g(Δ)      = exp(−Δ² / 2·1.5²)            for every garment pair (shoes pairs weighted 0.5)
cohesion  = weighted mean of g            (a worst-pair term exists in config, ω = 0 — it didn't help on tune)
pref      = 1 − 0.3·(1 − exp(−(f̄ − p)² / 2·2²))   only when the user set formality_preference p
formality = cohesion × pref
```

### Occasion (the **only** place the requested occasion enters the total)
The old matcher counted the occasion twice (a ×1.2/×0.6 formality multiplier *and* an occasion score).
```
interval fit = exp(−d² / 2·1²), d = distance from the unweighted mean item formality to [lo, hi]
               athletic [1,2] · casual [2,5] · smart_casual [4,7] · date/party [4,8] · business [6,9] · formal [8,10]
tag overlap  = slot-weighted mean of per-item credit: 1 full match, 0.5 partial (e.g. "date" for smart_casual), 0.5 untagged
occasion     = 0.7·interval fit + 0.3·tag overlap
```
Front-end labels are normalized: work → business, school → casual, semi-formal → smart_casual, active → athletic.

### Pattern
Boldness: solid 0, striped 0.5, plaid/graphic/floral 1, other 0.8 (shoes ignored).
All solid 0.85 · one patterned piece with neutral solids 1.0 · one patterned piece 0.9 · bold + stripe 0.55 ·
two bold (or two striped) 0.2.

### Freshness (soft; replaces the hard "not worn in 3 days" filter)
```
recency(item) = 1 − exp(−days_since_worn / 4)          (never worn ⇒ 1; worn today ⇒ 0; 4 days ⇒ 0.63)
overuse(item) = 1 − 0.2·(1 − exp(−max(0, wear_count − median) / 20))
freshness     = slot-weighted mean of recency × overuse
```
A hard filter makes small wardrobes return nothing; a soft penalty just prefers rested items.

### Season
Per item: 1 if tagged with the current season or `all_seasons`, 0.6 adjacent season, 0.2 opposite, 0.7
untagged; slot-weighted mean. Season comes from feels-like temperature (≥75 summer, <45 winter, else
spring/fall by month), or from the month when there is no weather.

---

## 5. Hard constraints (`constraints.ts`)

Filters, not scores — an outfit that breaks one is never generated, and every rejection is counted by rule
(returned in `stats.rejected_by_rule`, and used to explain empty results).

| rule | rejects |
|---|---|
| C1 cold exposed | shorts, sandals, tank tops below 60°F feels-like |
| C2 heavy in heat | any item with warmth ≥ 4, down/fleece, or wool/cashmere ≥ 3 at ≥ 80°F |
| C3 athletic at business/formal | formality ≤ 2, tank tops, leggings, athletic-only items |
| C4 dressy at athletic | non-outer items with formality ≥ 7 |
| C5 avoid color | dominant color within ΔE00 10 of a user's avoided color |
| C6 outer layer as top | coats/jackets/blazers in the top slot |
| C7 formality spread | max − min formality ≥ 5 |
| C8 shorts at business/formal | shorts |
| C9 far from occasion | mean formality > 1.5 outside the occasion interval |
| C10 no coat in the cold | below 35°F without a coat/jacket (only if the user owns one) |

Thresholds mirror the written rulebook used for the golden labels (`server/eval/fixtures/LABELING_RULES.md`).
If constraints leave nothing (e.g. a streetwear-only wardrobe asked for "formal"), the API returns **no outfit
plus the reason** rather than a rule-violating outfit.

---

## 6. Composition (`compose.ts`)

1. Item-level constraints prune items once (cheap).
2. Enumerate top × bottom, apply outfit-level constraints, score, keep a **beam of K = 40** with at most 4 entries
   per top or bottom (so one great top can't fill the beam). When a coat will be added (cold, wet, or < 65°F with
   outerwear owned), pairs are scored *without* the weather term — the coat fixes warmth, and judging a tee by
   whether it alone is warm enough would wrongly prune it.
3. **Outerwear**: required below 50°F or when raining/snowing (if owned); otherwise "no layer" competes with each
   coat. 4. **Footwear**: added whenever the user owns shoes.

Cost: O(T·B) pair scorings + O(K·(O + F)) extensions — ≈22 ms at 300 items (p50).

---

## 7. Selection: softmax + MMR (`select.ts`)

Picking the top 3 by score gives "the same shirt with three different pants". Instead, over the top-30 pool:

```
mmrᵢ  = λ·totalᵢ − (1 − λ)·max_{j ∈ picked} sim(i, j)          λ = 0.8
P(i)  ∝ exp(mmrᵢ / T)                                          T = 0.04, sampled with the seeded RNG
sim   = 0.75·(slot-weighted shared items: top 1, bottom 1, outer 0.7, shoes 0.3)
      + 0.25·mean over top/bottom of exp(−ΔE00(dominant colors) / 20)
```

- MMR (Carbonell & Goldstein 1998) trades relevance against redundancy; λ was picked by comparing 0.7/0.8/0.85
  on end-to-end occasion fit vs. diversity.
- Softmax sampling adds controlled variety: T → 0 is greedy MMR; higher T explores more.
- Raw totals, **not** min-max normalized: normalizing inside a tight pool turned a 0.05 score gap into ≈0.8 and
  drowned the diversity term (caught by a unit test).
- **Determinism**: `mulberry32` seeded by a string hash; separate streams for Thompson sampling and selection
  (`seed:thompson`, `seed:select`), so changing one stage's randomness never shifts the other. Requests may pass
  `seed`; otherwise the server generates one and returns it. Shuffle in the UI = a new seed.

---

## 8. Personalization (`personalize.ts`)

Feedback actions on shown outfits update Beta pseudo-counts per **item** and per **(top, bottom) pair**:

| action | α (positive) | β (negative) |
|---|---:|---:|
| worn | +2 | |
| liked | +1 | |
| skipped | | +0.5 |
| disliked | | +2 |

Per request, θ ~ Beta(1 + α, 1 + β) is sampled once per item/pair with the seeded RNG (Thompson sampling) and
mapped to a multiplicative factor `1 + s·(2θ − 1)` (s = 0.2): an item worn often has θ near 1 (factor ≈ 1.2); a
disliked one near 0 (≈ 0.8). Outfit factor = Π item factors × pair factor.

- **Why Thompson sampling**: uncertainty-aware exploration for free — an item with one "like" has a wide Beta and
  sometimes samples high, sometimes low; an item with 30 likes is consistently boosted.
- **Cold start**: items/pairs without feedback get exactly 1, so new users (and the offline eval) are unaffected.
- **Product, not mean**: a geometric mean over items diluted a strongly disliked piece to a ~5% effect (caught by
  a test); with a product it can sink the outfit.
- Feedback older than 180 days is ignored.

Not implemented (follow-up): per-user weight nudges via clamped online logistic regression on sub-scores.

---

## 9. Explanations (`explain.ts`)

Contribution of scorer k = effective weight × sub-score (these sum to the base score). Reasons are generated from
the top contributing scorers with score ≥ 0.7, using the scorer's own detail (e.g. "navy and white: high-contrast
neutral pairing", "warmth matches 41°F with rain: Rain shell — water-resistant layer", "formality 7.3 fits work
(6–9)"). Warnings come from weak terms ("Grey sweater worn in the last two days", "no water-resistant layer for the
rain"). Color names are the nearest of ~30 named colors by ΔE00. No LLM is involved.

---

## 10. Evaluation

### Offline (`npm run eval:recs` → `server/eval/REPORT.md`)
- **Fixtures**: 5 synthetic wardrobes (23/36/40/51/64 items, ~15% "unanalyzed" to exercise fallbacks), 20
  scenarios (7 occasions × hot/mild/cold/rain/snow/no-weather).
- **Golden set**: 30 pools × 12–14 candidate outfits (367 total), graded 0–3 from a written rulebook by a separate
  agent that never saw the engine code. **Split before labeling**: 10 tune / 20 holdout pools (positional rule).
  All tuning used the tune split only.
- **Ranking** (each engine re-ranks each judged pool):
  - DCG@k = Σᵢ₌₁ᵏ (2^gradeᵢ − 1) / log₂(i + 1); NDCG@3 = DCG@3 / ideal DCG@3 of the pool.
  - P@3 = share of the top 3 with grade ≥ 2.
  - Paired bootstrap (2000 resamples, seeded) 95% CI of the per-pool difference.
- **End-to-end** (every wardrobe × scenario, top-3 returned), checked by an **independent** implementation of the
  rulebook (`eval/lib/checks.ts`, no engine imports): hard-violation rate, weather-appropriateness, occasion fit.
- **Diversity** over 100 seeded runs: intra-list diversity (mean pairwise 1 − Jaccard of item sets), catalog
  coverage (share of the wardrobe ever recommended), item repetition rate (share of items repeated from the
  previous run).
- **Determinism**: same seed ⇒ identical output (including scores and explanations).
- **Latency**: p50/p95 of in-process `recommend()` at 20/100/300 items.

### Latest results (holdout)

| Metric | Legacy | v2 |
|---|---:|---:|
| NDCG@3 | 0.568 | **0.872** (Δ 0.305, 95% CI [0.213, 0.402]) |
| Precision@3 | 0.567 | **0.867** (Δ 0.300, CI [0.200, 0.400]) |
| Pools where v2 is better / worse / tied | | 19 / 0 / 1 |
| Hard-constraint violation rate | 41.3% | **0.0%** |
| Weather-appropriateness rate | 48.5% | **82.7%** |
| Occasion fit (top + bottom, like-for-like) | 76.0% | **79.4%** |
| Occasion fit (full outfit as returned) | 76.0% | 72.0% |
| Intra-list diversity | 0.728 | **0.877** |
| Catalog coverage (100 runs) | 11.7% | **48.8%** |
| Item repetition between runs | 100% | **61.2%** |
| Determinism (same seed ⇒ same output) | — | 100/100 |
| Latency p50 / p95 @ 300 items | 7.0 / 7.3 ms | 21.6 / 23.9 ms |

Full-outfit occasion fit is lower because v2 adds shoes and coats — each extra piece is another chance to fall
outside a narrow interval (athletic is [1, 2]; most sneakers are 3). Legacy only ever returns two pieces.

### Online (`GET /api/metrics/recommendations`)
From `recommendation_events` (every shown outfit) ⨝ `recommendation_feedback`, per engine version:
**acceptance rate** = outfits with `worn` or `liked` / outfits shown; **worn rate**; **skip rate**
(`skipped` or `disliked`); **mean rank of accepted outfits** (does the user take #1 or dig to #3?).
These are the real test — the offline golden set measures agreement with one written rulebook.

---

## 11. Known limits

- The golden labels encode one rulebook; v2's hard constraints were aligned to it, so offline ranking metrics
  partly measure faithful rule implementation. Online acceptance is the real signal.
- Color harmony disagrees with the rulebook on triadic (~120°) pairs: v2 rewards them, the rulebook calls
  saturated 40–150° pairs a clash.
- Quality is bounded by vision accuracy; items analyzed before v2 need the backfill for warmth/pattern/role.
- No body-type, fit, or silhouette modeling; no accessories in outfits; one season heuristic for both hemispheres.
- Personalization doesn't yet learn *weights* (e.g. a user who cares less about color rules).
- Formality is one scalar; "smart sneakers" vs "running sneakers" share a subcategory.

---

## 12. Where to change things

| want to… | edit |
|---|---|
| change a weight, σ, threshold | `config.ts` (then `npm run eval:recs -- --split=tune`) |
| add a scorer | `scorers/<name>.ts`, register in `scorers/index.ts`, add to `ScorerName`, `WEIGHTS`, `explain.ts` |
| add a hard rule | `constraints.ts` (`RULES` + `itemViolations`/`outfitViolations`) |
| change exploration/diversity | `SELECT.temperature`, `SELECT.lambda` |
| change feedback strength | `PERSONALIZE` |
