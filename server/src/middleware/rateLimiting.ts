/**
 * Rate limiting v2.
 *
 * BEFORE: every bucket keyed by IP (+ a User-Agent hash), in-process memory store, no `trust proxy`
 *   ⇒ behind Render's proxy every user shared the proxy's IP; users on one Wi-Fi shared a bucket;
 *     limits reset on deploy and weren't shared across instances; uploadLimiter also throttled
 *     thumbnail GETs; repeat offenders were blocked per IP in a Map cleaned by setInterval.
 * AFTER:
 *   - `trust proxy` = TRUST_PROXY hops (Render: 1) so req.ip is the real client IP (see index.ts).
 *   - Authenticated routes are keyed by the JWT user id (attachUser runs before the limiters);
 *     /api/auth (login/register/forgot/reset) is keyed by real IP.
 *   - Redis store (rate-limit-redis) shared by all instances; in-memory fallback when REDIS_URL is unset.
 *   - Failure policy when Redis is down: FAIL OPEN for normal routes, FAIL CLOSED (503) for AI/upload routes.
 *   - Abuse blocking (repeated 429s ⇒ temporary block) keyed by the same key as the limiter, stored as Redis
 *     keys with TTLs (no setInterval). A single abusive user no longer blocks everyone behind their NAT.
 */
import { NextFunction, Request, Response, RequestHandler } from 'express';
import rateLimit, { ipKeyGenerator, Options } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { getRedis } from '../lib/redis';
import type { AuthRequest } from './auth';

type KeyMode = 'user' | 'ip';
type FailMode = 'open' | 'closed';

const WINDOW_15M = 15 * 60 * 1000;
const env = (name: string, dflt: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : dflt;
};

/** Real client IP, normalized; IPv6 addresses are bucketed by /56 subnet (express-rate-limit guidance). */
export function clientIp(req: Request): string {
  return ipKeyGenerator(req.ip || req.socket.remoteAddress || 'unknown');
}

export function rateLimitKey(req: Request, mode: KeyMode): string {
  const userId = (req as AuthRequest).user?.id;
  if (mode === 'user' && userId) return `u:${userId}`;
  return `ip:${clientIp(req)}`;
}

// ── Abuse blocking (progressive temporary blocks after repeated violations) ─────────────────────────────
const BLOCK_AFTER_VIOLATIONS = 5;
const VIOLATION_WINDOW_S = 60 * 60;
const memoryBlocks = new Map<string, { violations: number; firstAt: number; blockedUntil?: number }>();

async function recordViolation(key: string): Promise<void> {
  const r = getRedis();
  if (r) {
    try {
      const v = await r.incr(`abuse:viol:${key}`);
      if (v === 1) await r.expire(`abuse:viol:${key}`, VIOLATION_WINDOW_S);
      if (v >= BLOCK_AFTER_VIOLATIONS) {
        const minutes = Math.min(v * 5, 60);
        await r.set(`abuse:block:${key}`, '1', 'EX', minutes * 60);
        console.warn(`[rate-limit] blocking ${key} for ${minutes}m after ${v} violations`);
      }
      return;
    } catch {
      /* fall through to memory */
    }
  }
  const now = Date.now();
  const cur = memoryBlocks.get(key);
  const entry = cur && now - cur.firstAt < VIOLATION_WINDOW_S * 1000 ? cur : { violations: 0, firstAt: now };
  entry.violations++;
  if (entry.violations >= BLOCK_AFTER_VIOLATIONS) entry.blockedUntil = now + Math.min(entry.violations * 5, 60) * 60_000;
  memoryBlocks.set(key, entry);
}

/** Remaining block in ms, or 0. Lazily expires memory entries (no cleanup interval needed). */
async function blockedFor(key: string): Promise<number> {
  const r = getRedis();
  if (r) {
    try {
      const ttl = await r.pttl(`abuse:block:${key}`);
      return ttl > 0 ? ttl : 0;
    } catch {
      return 0; // fail open for the block check itself
    }
  }
  const e = memoryBlocks.get(key);
  if (!e?.blockedUntil) return 0;
  const left = e.blockedUntil - Date.now();
  if (left <= 0) {
    memoryBlocks.delete(key);
    return 0;
  }
  return left;
}

// ── Limiter factory ──────────────────────────────────────────────────────────────────────────────────────
interface LimiterSpec {
  name: string;
  windowMs: number;
  max: number;
  key: KeyMode;
  fail: FailMode;
  message: string;
}

function makeStore(name: string): Options['store'] | undefined {
  const r = getRedis();
  if (!r) return undefined; // express-rate-limit's MemoryStore
  return new RedisStore({
    prefix: `rl:${name}:`,
    // ioredis: forward raw commands
    sendCommand: (command: string, ...args: string[]) => r.call(command, ...args) as Promise<any>,
  });
}

export function createLimiter(spec: LimiterSpec): RequestHandler {
  const limiter = rateLimit({
    windowMs: spec.windowMs,
    limit: spec.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: makeStore(spec.name),
    passOnStoreError: spec.fail === 'open',
    keyGenerator: req => rateLimitKey(req, spec.key),
    // We already normalize IPv6 in clientIp(); silence the v8 validation that expects ipKeyGenerator inline.
    validate: { keyGeneratorIpFallback: false },
    handler: (req, res, _next, options) => {
      void recordViolation(rateLimitKey(req, spec.key));
      res.status(options.statusCode).json({
        error: 'Rate limit exceeded',
        type: spec.name,
        message: spec.message,
        retryAfter: Math.ceil(spec.windowMs / 1000),
      });
    },
  });

  return async (req: Request, res: Response, next: NextFunction) => {
    const key = rateLimitKey(req, spec.key);
    const blocked = await blockedFor(key);
    if (blocked > 0) {
      const minutes = Math.ceil(blocked / 60000);
      res.setHeader('Retry-After', String(Math.ceil(blocked / 1000)));
      return res.status(429).json({
        error: 'Temporarily blocked',
        message: `Too many rate-limit violations. Try again in ${minutes} minute(s).`,
      });
    }
    limiter(req, res, (err?: unknown) => {
      if (err) {
        // Only reachable when passOnStoreError = false (fail closed) and the store errored.
        console.error(`[rate-limit] ${spec.name} store unavailable — failing closed`);
        return res.status(503).json({ error: 'Service temporarily unavailable', message: 'Please try again shortly.' });
      }
      next();
    });
  };
}

// ── Limiters ─────────────────────────────────────────────────────────────────────────────────────────────
// Limits are env-overridable (RATE_LIMIT_<NAME>_MAX) for tuning in production and small values in tests.

/** Login / register / refresh — by real IP (no user yet). */
export const authLimiter = createLimiter({
  name: 'auth', windowMs: WINDOW_15M, max: env('RATE_LIMIT_AUTH_MAX', 10), key: 'ip', fail: 'open',
  message: 'Too many authentication attempts. Please wait 15 minutes.',
});

/** Forgot / reset password — by real IP, stricter. */
export const passwordResetLimiter = createLimiter({
  name: 'password_reset', windowMs: 60 * 60 * 1000, max: env('RATE_LIMIT_PASSWORD_RESET_MAX', 5), key: 'ip', fail: 'open',
  message: 'Too many password reset attempts. Please wait an hour.',
});

/** Photo uploads (each triggers a paid AI analysis) — per user; fail closed. */
export const uploadLimiter = createLimiter({
  name: 'upload', windowMs: WINDOW_15M, max: env('RATE_LIMIT_UPLOAD_MAX', 40), key: 'user', fail: 'closed',
  message: 'Upload limit reached. Please wait before uploading more photos.',
});

/** General API — per user. */
export const apiLimiter = createLimiter({
  name: 'api', windowMs: WINDOW_15M, max: env('RATE_LIMIT_API_MAX', 300), key: 'user', fail: 'open',
  message: 'Too many requests. Please slow down.',
});

/** Public image/thumbnail redirects (used as <img src>, no auth header) — by IP, generous. */
export const imageLimiter = createLimiter({
  name: 'images', windowMs: WINDOW_15M, max: env('RATE_LIMIT_IMAGES_MAX', 2000), key: 'ip', fail: 'open',
  message: 'Too many image requests.',
});

/** AI endpoints (re-analysis, batch, diagnostics) — per user; fail closed. */
export const aiLimiter = createLimiter({
  name: 'ai', windowMs: WINDOW_15M, max: env('RATE_LIMIT_AI_MAX', 30), key: 'user', fail: 'closed',
  message: 'AI features are rate limited. Please wait before trying again.',
});

/** Weather lookups (external API) — per user. */
export const weatherLimiter = createLimiter({
  name: 'weather', windowMs: 10 * 60 * 1000, max: env('RATE_LIMIT_WEATHER_MAX', 60), key: 'user', fail: 'open',
  message: 'Too many weather requests.',
});

// ── Debug helpers (development only; routes are not mounted in production) ──────────────────────────────
export async function getViolationsDebugInfo() {
  const r = getRedis();
  if (r) {
    const keys = await r.keys('abuse:*').catch(() => [] as string[]);
    return { store: 'redis', keys: keys.slice(0, 200) };
  }
  return {
    store: 'memory',
    entries: [...memoryBlocks.entries()].map(([key, v]) => ({ key, ...v })),
  };
}

export async function clearBlocks(key?: string): Promise<number> {
  const r = getRedis();
  if (r) {
    const keys = key ? [`abuse:viol:${key}`, `abuse:block:${key}`] : await r.keys('abuse:*');
    return keys.length ? r.del(...keys) : 0;
  }
  if (key) return memoryBlocks.delete(key) ? 1 : 0;
  const n = memoryBlocks.size;
  memoryBlocks.clear();
  return n;
}
