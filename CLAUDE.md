# Claude Code Context — Outfit Matcher

## What it is
Upload photos of clothes → GPT-4o vision extracts structured features → a deterministic, math-based engine
recommends outfits for the weather and occasion, learning from feedback.

**Hard rule: the LLM never judges outfits.** GPT-4o is only used at upload time for feature extraction
(`services/aiVisionService.ts`). All matching/scoring/ranking/selection is math + seeded randomness
(`services/recommendation/`). Don't add LLM calls to the recommendation path.

## Architecture
- **web/** React + TypeScript + Vite + Tailwind (pnpm). All API calls go through `apiUrl()` (`src/config.ts`, `VITE_API_URL`).
- **server/** Express + TypeScript + PostgreSQL (pnpm). `src/app.ts` (app factory), `src/index.ts` (API entry),
  `src/worker.ts` (BullMQ AI worker).
- **Redis** (ioredis): rate limits, abuse blocks, AI budget, weather cache, BullMQ queue. Optional locally —
  everything falls back to memory / inline analysis when `REDIS_URL` is unset.
- **S3** for images; **OpenAI** `OPENAI_VISION_MODEL` (default gpt-4o) with Structured Outputs.
- Deploy: Render (API, worker, Key Value, Postgres via `render.yaml`) + Vercel (`web/vercel.json`).

Docs: `docs/RECOMMENDATION_ENGINE.md` (every formula + eval), `docs/ARCHITECTURE.md` (flows, rate limiting,
failure policies), `docs/DEPLOY.md` (manual deploy steps), `DECISIONS.md` (why things are the way they are).

## Commands
```bash
# server/
pnpm install
npm run dev               # API on :3000 (ts-node-dev)
npm run worker:dev        # AI worker (needs REDIS_URL)
npm run migrate:dev       # apply server/migrations/*.sql (idempotent)
npm test                  # jest (no network, no OpenAI; OPENAI_API_KEY is blanked in jest.setup.js)
TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test   # also run real-Redis integration tests
npm run eval:recs         # legacy vs v2 offline eval → eval/REPORT.md
npm run eval:recs -- --split=tune   # tuning loop: TUNE split only. Never tune on holdout.
npm run backfill:features # DRY RUN; add --apply to call OpenAI (costs money)
npx tsc --noEmit && npx tsc --noEmit -p tsconfig.eval.json

# web/
pnpm install && npm run dev   # :3002, proxies /api → :3000
npx tsc --noEmit && npm run build
```
Build must stay green: `server: tsc --noEmit && npm test`, `web: tsc --noEmit && npm run build`.

## Recommendation engine (server/src/services/recommendation/)
`features.ts` → `constraints.ts` → `compose.ts` (beam search) → `scorers/*` (color CIEDE2000/RYB harmony,
formality, weather °F, occasion, season, pattern, freshness) → `personalize.ts` (Beta/Thompson) →
`select.ts` (softmax + MMR, seeded) → `explain.ts`. Entry: `engine.ts` `recommend()`. All tunables in `config.ts`.
`legacy/` is the frozen v1 matcher used only as the eval baseline.

Eval: `server/eval/` — fixtures (5 wardrobes, 20 scenarios), golden set (30 pools, tune/holdout split,
`fixtures/LABELING_RULES.md`), independent rule checker `lib/checks.ts`. Holdout NDCG@3 0.568 → 0.872.

## Key API routes
- `POST /api/wardrobe/items` — upload; returns **202**, analysis async (`analysis_status`: pending → processing → done | failed)
- `GET  /api/wardrobe/items/status?ids=…` — poll analysis status
- `POST /api/wardrobe/recommendations` — engine v2 (`occasion`, `weather`|`location`, `userPreferences`, `seed`)
- `POST /api/recommendations/:id/feedback` — `worn|liked|skipped|disliked`
- `POST /api/usage/wear-confirmation` — `{itemIds, recommendationId?}`
- `GET  /api/metrics/recommendations` — online metrics per engine version
- `POST /api/batch/process-wardrobe` — enqueue unanalyzed items · `POST /api/ai-correction/reanalyze-item/:id`
- `GET /health` (liveness), `GET /ready` (DB + Redis)

## Conventions / gotchas
- Units: temperatures are °F end to end (weatherService requests Fahrenheit). Client weather without `unit` = °F.
- Rate limits are keyed by JWT user id (`attachUser` runs before limiters) except credential endpoints (by IP).
  `TRUST_PROXY` must equal the real proxy hop count (Render 1, local 0).
- Sweaters/hoodies/cardigans are stored as category `outerwear` but are treated as the **top** slot (mid layer).
- Schema changes go in `server/migrations/NNN_name.sql` (idempotent SQL). Some legacy tables are still created
  ad hoc at startup (`initializeTables`).
- Each of `server/` and `web/` is a standalone pnpm project; the root npm workspace is stale.
- Tests must never call OpenAI; don't run the backfill with `--apply` casually.
