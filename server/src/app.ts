/**
 * Express app factory (no listen, no startup side effects) — used by index.ts and by supertest.
 */
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pool from './db/connection';
import { attachUser } from './middleware/auth';
import {
  aiLimiter,
  apiLimiter,
  authLimiter,
  clearBlocks,
  getViolationsDebugInfo,
  imageLimiter,
  passwordResetLimiter,
  uploadLimiter,
  weatherLimiter,
} from './middleware/rateLimiting';
import { sanitizeQueryParams, sanitizeRequestBody } from './utils/inputSanitization';
import { pingRedis, redisConfigured } from './lib/redis';
import authRoutes from './routes/auth';
import wardrobeRoutes from './routes/wardrobe';
import outfitRoutes from './routes/outfits';
import weatherRoutes from './routes/weather';
import aiTestRoutes from './routes/ai-test';
import batchRoutes from './routes/batch';
import aiCorrectionRoutes from './routes/ai-correction';
import usageRoutes from './routes/usage';
import { metricsRouter, recommendationsRouter } from './routes/recommendations';

/** CORS origins: comma-separated CORS_ORIGINS (or FRONTEND_URL) in production; localhost in dev. */
export function corsOrigins(): string[] {
  const configured = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || '')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (process.env.NODE_ENV === 'production') return configured;
  return [...configured, 'http://localhost:5173', 'http://localhost:3000', 'http://localhost:3002'];
}

export function createApp() {
  const app = express();

  // How many reverse-proxy hops to trust for X-Forwarded-For. Render = 1. Never set higher than the real
  // number of proxies in front of the app: each extra hop lets a client spoof its IP via X-Forwarded-For.
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 0));
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          mediaSrc: ["'self'"],
          frameSrc: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' }, // API is called from the Vercel origin
    }),
  );
  app.use(
    cors({
      origin: corsOrigins(),
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    }),
  );

  // ── Health (before limiters/auth; used by Render health checks) ────────────────────────────────────────
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/ready', async (_req, res) => {
    const checks: Record<string, 'ok' | 'fail' | 'skipped'> = {};
    try {
      await Promise.race([pool.query('SELECT 1'), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000))]);
      checks.database = 'ok';
    } catch {
      checks.database = 'fail';
    }
    checks.redis = redisConfigured() ? ((await pingRedis()) ? 'ok' : 'fail') : 'skipped';
    const ok = Object.values(checks).every(v => v !== 'fail');
    res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'not_ready', checks });
  });

  app.use('/api/auth', express.json({ limit: '1mb' }));
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));
  app.use(sanitizeQueryParams);
  app.use(sanitizeRequestBody);

  // Decode the JWT (if any) before limiters so they can key by user id.
  app.use(attachUser);

  // ── Auth: credential endpoints limited by real IP ──────────────────────────────────────────────────────
  app.use(['/api/auth/login', '/api/auth/register', '/api/auth/verify-email', '/api/auth/resend-verification'], authLimiter);
  app.use(['/api/auth/forgot-password', '/api/auth/reset-password'], passwordResetLimiter);
  app.use('/api/auth', apiLimiter, authRoutes);

  // ── Wardrobe: uploads have their own (per-user, fail-closed) limiter; public image redirects are IP-limited
  app.post('/api/wardrobe/items', uploadLimiter);
  app.get(['/api/wardrobe/:id/image', '/api/wardrobe/:id/thumbnail'], imageLimiter);
  app.use('/api/wardrobe', (req, res, next) => {
    const isImage = req.method === 'GET' && /^\/[^/]+\/(image|thumbnail)$/.test(req.path);
    const isUpload = req.method === 'POST' && req.path === '/items';
    if (isImage || isUpload) return next(); // already limited above
    return apiLimiter(req, res, next);
  });
  app.use('/api/wardrobe', wardrobeRoutes);

  app.use('/api/outfits', apiLimiter, outfitRoutes);
  app.use('/api/weather', weatherLimiter, weatherRoutes);
  app.use('/api/batch', aiLimiter, batchRoutes);
  app.use('/api/ai-correction', aiLimiter, aiCorrectionRoutes);
  app.use('/api/usage', apiLimiter, usageRoutes);
  app.use('/api/recommendations', apiLimiter, recommendationsRouter);
  app.use('/api/metrics', apiLimiter, metricsRouter);

  // ── Development-only diagnostics ───────────────────────────────────────────────────────────────────────
  if (process.env.NODE_ENV !== 'production') {
    app.use('/api/ai-test', aiLimiter, aiTestRoutes);
    app.get('/api/debug/rate-limits', async (_req, res) => res.json(await getViolationsDebugInfo()));
    app.post('/api/debug/clear-rate-limits', async (req, res) => {
      const key = typeof req.body?.key === 'string' ? req.body.key : undefined;
      res.json({ success: true, cleared: await clearBlocks(key) });
    });
    app.get('/api/debug/storage', async (_req, res) => {
      try {
        const { imageStorageService } = await import('./services/imageStorageService');
        res.json({ storage: { type: process.env.STORAGE_TYPE || 'database', migration: await imageStorageService.getMigrationStatus() } });
      } catch {
        res.status(500).json({ error: 'Failed to get storage status' });
      }
    });
  }

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err.message === 'Only image files are allowed') return res.status(400).json({ error: err.message });
    if ((err as any).code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Image too large (max 10MB)' });
    console.error(err.stack);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
