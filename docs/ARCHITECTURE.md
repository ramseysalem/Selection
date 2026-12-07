# Architecture

## System diagram

```
                ┌──────────────────────────┐
  Browser ────► │  Web (Vite/React SPA)    │  Vercel  (VITE_API_URL → API origin)
                └────────────┬─────────────┘
                             │ HTTPS  /api/*   (JWT bearer)
                ┌────────────▼─────────────┐
                │ Render load balancer     │  ← the one trusted proxy hop (TRUST_PROXY=1)
                └────────────┬─────────────┘
               ┌─────────────┼─────────────┐
        ┌──────▼─────┐ ┌─────▼──────┐ ┌────▼───────┐
        │ API inst 1 │ │ API inst 2 │ │ API inst N │   Express (server/src/index.ts → app.ts)
        └──┬───┬───┬─┘ └──┬───┬───┬─┘ └──┬───┬───┬─┘   stateless; all shared state in PG/Redis
           │   │   │      │   │   │      │   │   │
     ┌─────▼┐ ┌▼───────────────────────────▼┐ ┌▼──────────┐
     │  S3  │ │ Render Key Value (Redis)    │ │ Postgres  │
     │images│ │ rate limits · abuse blocks  │ │ users,    │
     └──▲───┘ │ AI budget · weather cache   │ │ items,    │
        │     │ BullMQ "ai-analysis" queue  │ │ rec events│
        │     └──────────────┬──────────────┘ └─────▲─────┘
        │                    │ jobs                  │
        │            ┌───────▼────────┐              │
        └────────────┤ AI worker(s)   ├──────────────┘  server/src/worker.ts (Render background worker)
          download   │ BullMQ consumer│ ──► OpenAI GPT-4o vision (Structured Outputs)
                     └────────────────┘
```

**Division of labor.** The API never waits on OpenAI. GPT-4o only extracts features from photos in the worker;
outfit recommendation is deterministic math inside the API process (`services/recommendation/`, ≈5 ms at 100 items).

## Request flows

### Upload a photo (async ingestion)
1. `POST /api/wardrobe/items` (multipart) → upload limiter (per user, fail-closed) → `verifyToken`.
2. Reserve one unit of the user's **daily AI budget** in Redis (`budget:ai:<user>:<date>`); over the cap ⇒ **429**,
   nothing stored.
3. Optimize + store image and thumbnail in S3 (refund the budget if this fails).
4. Insert `clothing_items` row with placeholder attributes and `analysis_status = 'pending'`.
5. Enqueue `analyze-item {itemId, userId, userCategory}` on BullMQ → respond **202** with the item.
   If Redis is unreachable (or unset in dev) the job runs **inline** in the API process instead (bounded concurrency).
6. Worker: `processing` → download image from S3 → resize ≤1024px → GPT-4o with a strict JSON schema →
   normalize → write category/colors/material/season/occasion + AI features (formality, warmth, pattern,
   layering role, palette, properties) → `done`.
   Retryable errors (5xx, network) back off exponentially (10s, 20s, 40s, 80s); OpenAI 429 pauses the whole queue
   for Retry-After without burning an attempt; non-retryable errors (bad image, quota) ⇒ `failed` immediately.
7. The Wardrobe page polls `GET /api/wardrobe/items/status?ids=…` every 3 s and shows "Analyzing…" until done.

### Recommend
1. `POST /api/wardrobe/recommendations { occasion, weather?|location?, userPreferences?, seed? }` → api limiter
   (per user) → `verifyToken`.
2. Load the user's items (excluding ones still being analyzed); resolve weather (client-sent °F, else Open-Meteo
   via `weatherService` with a 15-min Redis cache keyed by rounded lat/lon or city); load feedback-derived Beta
   pseudo-counts (180 days).
3. `recommend()` — features → constraints → beam composition → scoring → Thompson personalization → seeded
   softmax+MMR selection → explanations. See `docs/RECOMMENDATION_ENGINE.md`.
4. Insert one `recommendation_events` row per shown outfit (sub-scores, context, seed, engine version, rank).
5. Respond with outfits by slot, scores, sub-scores, explanations, `recommendation_id`s, `seed`, weather context.
6. Feedback: `POST /api/recommendations/:id/feedback {worn|liked|skipped|disliked}`;
   "Wore it" goes through `POST /api/usage/wear-confirmation {itemIds, recommendationId}` (also updates
   `wear_count` / `last_worn_date`). `GET /api/metrics/recommendations` reports online metrics.

## Rate limiting: before → after

| | Before | After |
|---|---|---|
| Client IP | `req.ip` without `trust proxy` ⇒ behind Render every request had the **proxy's** IP | `trust proxy = TRUST_PROXY` (Render: 1) ⇒ real client IP |
| Key | IP + User-Agent hash for everything | **JWT user id** for authenticated routes; **real IP** for login/register/verify/forgot/reset |
| Order | limiters ran before auth | `attachUser` verifies the JWT (never rejects) **before** limiters; routes still enforce `verifyToken` |
| Store | in-process memory: reset on deploy, not shared across instances | **Redis** (`rate-limit-redis`), shared by all instances; memory fallback when `REDIS_URL` is unset |
| Upload limiter | covered every `/api/wardrobe` route incl. thumbnails | only `POST /api/wardrobe/items`; images have their own generous IP limiter |
| Abuse blocking | per-IP `Map` + `setInterval` cleanup; one abuser blocked a whole Wi-Fi | per-limiter-key TTL'd Redis keys (`abuse:viol:*`, `abuse:block:*`), lazy expiry |
| Redis down | n/a | **fail open** for normal routes; **fail closed (503)** for upload + AI routes (they cost money) |

Two people on the same Wi-Fi now have separate limits (different user ids); a single client can't spoof
`X-Forwarded-For` because only one proxy hop is trusted. **Spoofing risk**: setting `TRUST_PROXY` higher than the
real number of proxies lets clients inject arbitrary IPs via `X-Forwarded-For` and evade IP-keyed limits — keep it
exactly at the hop count (Render 1; local dev 0; docker-compose with nginx 1).

Limits (per 15 min unless noted, env-overridable): auth 10/IP, password reset 5/h/IP, upload 40/user,
API 300/user, AI 30/user, weather 60/10 min/user, images 2000/IP.

## Failure policies

| Dependency down | Behavior |
|---|---|
| Redis | API keeps serving. Rate limits fail open (normal) / 503 (upload, AI). Uploads analyze inline. Budget falls back to a per-instance counter. Caches miss. `/ready` reports `redis: fail`. Worker reconnects forever. |
| Postgres | `/ready` 503 (Render stops routing to an instance only if `/health` fails; `/health` is liveness-only by design so a DB blip doesn't restart every instance). Requests 500. |
| OpenAI | Items stay `pending` while the worker retries; after the last attempt they become `failed` ("Needs details" badge), and recommendations still work using fallback features. |
| Weather API | Recommendations proceed without weather (weather weight redistributed). |
| Worker down | Jobs accumulate in Redis (Key Value uses `noeviction`); processed when it returns. |

Shutdown: SIGTERM ⇒ stop accepting, drain in-flight requests (idle keep-alives closed), close queue/Redis/PG,
exit (25 s hard cap). The worker finishes active jobs; unfinished ones return to the queue.

## Data model (additions)

- `clothing_items` + `warmth`, `pattern`, `layering_role`, `analysis_status`, `analysis_error`, `analysis_attempts`.
- `recommendation_events(id, user_id, request_id, item_ids[], top/bottom/outerwear/footwear ids, context jsonb,
  sub_scores jsonb, total_score, rank_shown, seed, engine_version, created_at)`.
- `recommendation_feedback(id, event_id → events, user_id, action, created_at)`.
- Migrations: `server/migrations/*.sql`, applied by `npm run migrate` (advisory-locked, recorded in
  `schema_migrations`); `000_baseline.sql` creates the core tables on a fresh database.

## Code map

```
server/src/
  index.ts            entry: startup tasks, listen, graceful shutdown
  app.ts              Express app factory: middleware order, limiters, routes, /health, /ready
  worker.ts           BullMQ consumer for AI ingestion
  env.ts              loads .env before anything reads process.env
  lib/                redis (client), queue (producer), budget, cache
  middleware/         auth (verifyToken, attachUser), rateLimiting
  services/
    recommendation/   engine v2 (pure) + legacy baseline
    recommendationService.ts   I/O around the engine (weather, feedback, event logging, metrics)
    aiVisionService.ts         GPT-4o vision with Structured Outputs
    ingestion.ts / analysisQueue.ts   analyze one item / enqueue (queue or inline)
  db/                 pool (DATABASE_URL or DB_*), migrate runner
server/eval/          offline evaluation harness, fixtures, golden set, REPORT.md
server/migrations/    SQL migrations
server/scripts/       backfill-features.ts (dry-run by default)
```
