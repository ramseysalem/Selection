# Decisions Log — Outfit Matcher v2

Each entry: **decision** · alternatives considered · why. Newest phases at the bottom.

## Process

- **Pre-existing uncommitted work committed first** (`chore: commit pre-existing work in progress`) so v2 changes stay separable. Reviewed: thumbnail field mapping, public thumbnail redirect endpoint, debug rate-limit clear endpoint, optimistic favorite toggle, wardrobe fetch error handling. Risks found are listed in the final report (unauthenticated `/thumbnail` and `/image` redirects by item id; `/api/ai-test/analyze-image` unauthenticated and spends OpenAI credits).
- **Legacy matcher frozen** at `server/src/services/recommendation/legacy/hybridOutfitMatcher.ts`, unchanged except its import path, as the eval baseline.

## Phase 1 — Recommendation Engine v2

### Golden set
- **Fixtures and labels were produced by a separate agent that never read the engine code**, before any engine output existed. Alternatives: label by hand myself (I'd be grading my own rules), or label after seeing output (leakage).
- **The labeler graded with a deterministic script implementing `LABELING_RULES.md`**, not by hand, for consistency across 367 candidates. Consequence: labels = one written rulebook. It tightened R5/R6 and swapped two scenarios after looking at grade *distributions* (to guarantee grade-0 candidates per pool), never after seeing system output. The tune/holdout split is positional (2 of 6 scenarios per wardrobe) and was fixed before grading.
- **Engine hard constraints and occasion formality intervals were aligned to the written rulebook** after reading it but before any eval run (shorts/sandals/tanks below 60°F instead of the prompt's "~45°F"; heavy items rejected at ≥80°F; formality spread ≥5 rejected; mean formality >1.5 outside the occasion range rejected; coat required below 35°F). Alternative: keep my own thresholds. Why: the rulebook *is* the spec of what "good" means here; using different hard limits would just encode disagreement. This makes ranking metrics partly a test of faithful rule implementation — stated in the report's caveats.
- **Ranking eval = pool re-ranking** (each engine orders each judged pool; NDCG@3 / P@3 over grades). Alternative: judge each engine's free top-3 — impossible without labeling every possible outfit (unjudged items). End-to-end quality is measured separately with an independent rule checker (`eval/lib/checks.ts`) that does not import engine code.
- **Legacy evaluated as production called it**: °F passed into its °C thresholds, top + bottom only.

### Engine design
- **Occasion counted once.** The prompt's formality scorer included an occasion-fit term *and* listed "occasion double-counted" as a bug. I put the occasion interval fit and tag overlap in the occasion sub-score only; formality = pairwise cohesion × formality_preference fit.
- **Inapplicable scorers drop out and weights renormalize** (no weather ⇒ weather weight redistributed) instead of returning an arbitrary neutral 0.8 that inflates/deflates totals.
- **Harmony angles on an RYB (artist's) wheel**, derived from HSV hue by a piecewise-linear map. CIELAB hue puts blue/orange ~110° apart, so Lab-angle "complementary" bumps would reward the wrong pairs. Lab is still used for ΔE00, lightness contrast, chroma and neutrality.
- **Neutrality computed from Lab with four routes** (low chroma; dark with chroma allowance growing as L* drops; warm earth-tone band; pale tints) rather than one chroma threshold. A single C*<12 threshold made navy `#000080` and brown `#8B4513` — the exact hexes the vision prompt emits — "chromatic". Denim gets a material-based neutrality floor (0.85).
- **Sweaters/hoodies/cardigans** are stored under category `outerwear` in the DB enum; features map them to the *top* slot (mid layer). Coats/jackets/blazers are the outerwear slot and can never be the top.
- **Outerwear required below 50°F or when wet** (if owned); between 50–65°F the pair stage ignores weather (a coat will fix warmth) and "no coat" competes with each coat in the beam. Prompt suggested <~60°F; the Gaussian weather score already handles 50–60°F.
- **Beam has a per-item cap (4)** so one great top can't fill the whole beam and starve MMR of alternatives.
- **MMR uses raw totals**, not min-max-normalized ones: normalization inside a tight top-30 pool turned a 0.05 score gap into ~0.8 and drowned diversity (found by a unit test). λ chosen as 0.8 after comparing 0.7/0.8/0.85 on end-to-end metrics (occasion fit vs. diversity).
- **Personalization = product of per-item Beta–Thompson factors × pair factor**, not a geometric mean (found by a test: 30 dislikes only moved the score ~5% under the mean). Items with no feedback get exactly factor 1, so cold-start users are unaffected and the offline eval is unaffected. Optional online logistic weight nudges were **not implemented** (timebox) — follow-up.
- **Independent RNG streams** (`seed:thompson`, `seed:select`) so changing one stage's randomness never shifts the other.
- **No outfit rather than a bad outfit**: if hard constraints leave nothing (e.g. streetwear-only wardrobe asked for "formal"), the engine returns zero results with per-rule rejection counts; the API turns that into a helpful message.

### Tuning (tune split only, 10 pools)
Untuned v2 already beat legacy on tune (NDCG@3 0.864 vs 0.691). Changes made, each justified by inspecting tune pools:
1. `sigmaOver` 1.7 → 2.5 (overdressing in mild weather is easy to fix; a puffer at 56°F scored ~0.03).
2. `wetBadPenalty` 0.72 → 0.55 (suede/canvas in rain).
3. Occasion fit uses the **unweighted** mean item formality (shoes count as much as a shirt for a dress code; matches the rulebook's definition).
4. Worst-pair formality cohesion (ω = 0.5) — **tried, no gain, left at 0**.
Bug fix during tuning: color pair-weight keys weren't sorted, so the top|bottom color pair was silently ignored. Fixing it *lowered* tune NDCG (0.904 → 0.851); kept the fix (correctness over a metric), stopped tuning to avoid overfitting 10 pools.

### Known disagreements with the rulebook (left alone)
- Triadic hue pairs (~120°) score as harmonious in v2; the rulebook calls 40–150° saturated pairs a clash.
- End-to-end "occasion fit" for the *full* outfit is lower than legacy's, because v2 adds shoes and a coat (more chances to fall outside a narrow range such as athletic [1, 2]); like-for-like (top + bottom) v2 is higher. Both are reported.

### API / data
- **Every shown outfit is logged** to `recommendation_events` (one row per outfit, grouped by `request_id`) so feedback, personalization and online metrics share one source of truth. Logging failures never fail the request.
- **Items still being analyzed are excluded** from recommendations (their attributes are placeholders).
- **Display score is capped at 1**; ranking uses the uncapped total (personalization can exceed 1).
- **Vision**: kept `detail: 'auto'` rather than `low` (cheaper but unvalidated accuracy change); images downscaled to 1024px first. The numeric `formality_score` from the model is now stored (v1 collapsed it to 1/3/7/9).
- **Backfill defaults to features-only** (never overwrites user-corrected category/colors). `--fix-categories` exists because v1's upload route ignored the AI category and defaulted to `tops` — the local DB has pants/shorts stored as tops.
- **Migrations**: plain SQL + a ~60-line runner with an advisory lock, instead of a migration framework; `000_baseline.sql` reproduces the live users/clothing_items schema for fresh databases (no PostGIS — the `location` column is unused).

## Phase 2 — Infrastructure
- **ioredis everywhere** (not the existing `redis` package): BullMQ requires ioredis; one client library is simpler. The command client fails fast (no offline queue) so each caller can apply its failure policy; BullMQ gets its own connections (`maxRetriesPerRequest: null`).
- **Limiters key by JWT user via `attachUser`** (an app-level middleware that verifies the token if present but never rejects) rather than moving every limiter inside every router after `verifyToken`. Same security (signature-verified), far smaller diff. Credential endpoints (login/register/verify/forgot/reset) are keyed by real IP.
- **`authLimiter` scoped to credential endpoints only**: applying it to all of `/api/auth` meant `/me` and `/refresh` (called on every page load) burned the 10/15min login budget.
- **Abuse blocks keyed by the limiter key** (user id or IP), not always IP: one abusive user no longer blocks everyone behind the same NAT/Wi-Fi.
- **Failure policy**: Redis down ⇒ fail open (normal routes), fail closed with 503 (upload + AI routes, which cost money). Implemented with express-rate-limit v8's `passOnStoreError`.
- **express-rate-limit upgraded 6 → 8** (required by current rate-limit-redis; v8 also brings `ipKeyGenerator` IPv6 /56 bucketing).
- **Public image/thumbnail redirects get their own generous IP-keyed limiter** (they're `<img src>` requests without an Authorization header).
- **Upload counts against the AI budget before the S3 upload** and refunds on storage failure; over budget ⇒ 429 with a clear message, nothing stored.
- **Inline fallback when Redis is unreachable**: enqueue has a 2s timeout and then runs the analysis in-process. Edge case: if the enqueue actually succeeded after the timeout, the item is analyzed twice (idempotent overwrite, costs one extra call).
- **OpenAI 429 ⇒ `worker.rateLimit()` + `RateLimitError`**: pauses the whole queue for Retry-After without burning a retry attempt; quota/billing 429s are non-retryable.
- **Default demo user (`demo@example.com` / `password123`) is no longer created in production** — the old server created it on every boot in every environment.
- **`uuid` (ESM-only v13) replaced with `crypto.randomUUID`** — broke Jest and requires `require(esm)` support.
- **pnpm per package** (`server/`, `web/` each have their own lockfile); the root npm workspace is stale (`ai/` uses `workspace:*`, which npm can't install). Dockerfiles rewritten as standalone pnpm/Node 22 builds; Render build uses `corepack enable && pnpm install --frozen-lockfile`.
- **Render migrations via `preDeployCommand`**; `RUN_MIGRATIONS_ON_START=true` is the fallback for plans without pre-deploy hooks (advisory lock makes concurrent runs safe).
- **Not done (timebox)**: structured logging with pino + request ids (stretch); online logistic weight nudges; Docker images were not built locally (Docker daemon not running).
