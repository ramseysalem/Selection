# Local testing checklist

Run the stack exactly like production does it (API, AI worker and Redis queue), then click through each feature.

## Start everything (4 terminals)

```bash
# prerequisites: Postgres + Redis running (brew services start postgresql redis)
cd server && npm run migrate:dev                              # once; idempotent
cd server && REDIS_URL=redis://127.0.0.1:6379 npm run dev        # API      → :3000
cd server && REDIS_URL=redis://127.0.0.1:6379 npm run worker:dev # worker   (AI analysis)
cd web && npm run dev                                            # web      → http://localhost:3002
```

Sanity check: `curl localhost:3000/ready` → `{"status":"ready","checks":{"database":"ok","redis":"ok"}}`.
(Without `REDIS_URL` the app still works: analysis runs inline in the API, and limits live in memory.)

## Automated checks (free, no OpenAI)

```bash
cd server && npx tsc --noEmit && npm test          # 106 tests
cd server && TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test   # + real-Redis tests
cd server && npm run eval:recs                     # legacy vs v2 → eval/REPORT.md
cd web && npx tsc --noEmit && npm run build
```

## Manual checklist (in the browser)

Each photo upload makes one real GPT-4o call (~$0.003–0.01) and one real S3 upload.

| # | Feature | Do | Expect |
|---|---|---|---|
| 1 | Auth | Sign up / log in with your own account | Lands on Home; refresh keeps you logged in |
| 2 | Async upload | Wardrobe → add 6–10 photos (shirts, pants, shoes, a jacket) | Cards appear immediately with **"Analyzing…"**; flip to real category/colors in ~10–20 s. Worker terminal prints `[worker] done <id>` |
| 3 | AI quality | Open each item | Category, colors, material and formality look right. Fix anything wrong with the edit form |
| 4 | Recommendations | Home → pick an occasion → **Select My Outfit** | 3 outfits with top/bottom (+ shoes/coat when owned), a score, sub-score bars and a short "why" |
| 5 | Weather | Allow location, or try different occasions | Cold → coat and warm items; hot → no coat, lighter items |
| 6 | Variety | **Shuffle** a few times | Different outfits each time; none repeats a hard-rule violation (e.g. shorts for business) |
| 7 | Honest "no" | Ask for *formal* with only casual clothes | Clear message saying what is missing, instead of a bad outfit |
| 8 | Feedback | **Wore it / Like / Skip** on outfits | Buttons confirm. Disliked/skipped items appear less over time; "Wore it" items are rested for a few days |
| 9 | Metrics | `curl -H "Authorization: Bearer <token>" localhost:3000/api/metrics/recommendations` | Counts of shown / worn / liked |
| 10 | Favorites, delete, edit | Use them on the Wardrobe page | Persist after refresh |

Get a token for step 9: DevTools → Application → Local Storage (or copy the `Authorization` header from any `/api` request in the Network tab).

## Infra behaviors worth seeing once

- **Analysis failure:** stop the worker, upload a photo, and it stays "Analyzing…". Start the worker again and it finishes. Nothing is lost.
- **Per-user rate limits:** log in as two different users in two browsers (one in incognito). Lower a limit to see it, e.g. `RATE_LIMIT_API_MAX=5` on the API (see `server/.env.example` for the names). One user hitting 429 does not affect the other.
- **Daily AI budget:** start the API with `AI_DAILY_ANALYSIS_LIMIT=2`. The third upload that day returns 429 with a clear message, and nothing is stored.
- **Redis down:** run `brew services stop redis`.
  - `/ready` reports `redis: fail`.
  - Browsing and recommendations still work.
  - Uploads return 503, because limiters on paid AI routes fail closed.
  - Restart with `brew services start redis`.

## Where to look when something's off

- API / worker terminals (every analysis and error is logged)
- `psql -d outfit_matcher -c "select id, category, analysis_status, analysis_error from clothing_items order by created_at desc limit 20"`
- Queue: `redis-cli LLEN bull:ai-analysis:wait`
- Browser DevTools → Network: recommendation responses include `stats.rejected_by_rule` (why candidates were dropped) and `seed`.
