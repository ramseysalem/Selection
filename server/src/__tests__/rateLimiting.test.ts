/**
 * Rate limiting behavior through the real Express app (supertest). No DB, no Redis, no OpenAI:
 * requests are chosen so handlers reject before touching the database, and the wardrobe store is mocked.
 */
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';

jest.mock('../models/WardrobeItemPG', () => {
  const actual = jest.requireActual('../models/WardrobeItemPG');
  return { ...actual, wardrobeStore: { findById: jest.fn().mockResolvedValue(null) } };
});

const token = (id: string) => jwt.sign({ id, email: `${id}@test.local` }, process.env.JWT_SECRET!, { expiresIn: '5m' });
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const FAKE_ID = '33333333-3333-4333-8333-333333333333';

const redisModules: Array<{ closeRedis: () => Promise<void> }> = [];

/** Build a fresh app (limiters read env at import time). */
function freshApp(env: Record<string, string | undefined>): Express {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  let app!: Express;
  jest.isolateModules(() => {
    app = require('../app').createApp();
    redisModules.push(require('../lib/redis'));
  });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return app;
}

/** An apiLimiter-protected route that rejects (400) before any DB access. */
const apiCall = (app: Express, user: string, ip = '203.0.113.7') =>
  request(app).post('/api/recommendations/not-a-uuid/feedback').set('Authorization', `Bearer ${token(user)}`).set('X-Forwarded-For', ip).send({});

describe('rate limiting', () => {
  afterAll(async () => {
    await Promise.all(redisModules.map(m => m.closeRedis()));
  });

  it('keys authenticated routes by JWT user: two users behind one IP get separate buckets', async () => {
    const app = freshApp({ RATE_LIMIT_API_MAX: '3', TRUST_PROXY: '1' });
    for (let i = 0; i < 3; i++) expect((await apiCall(app, USER_A)).status).toBe(400);
    expect((await apiCall(app, USER_A)).status).toBe(429);
    // Same IP, different user: unaffected
    expect((await apiCall(app, USER_B)).status).toBe(400);
  });

  it('respects X-Forwarded-For only when trust proxy is set', async () => {
    const login = (app: Express, ip: string) => request(app).post('/api/auth/login').set('X-Forwarded-For', ip).send({});

    // TRUST_PROXY=0: X-Forwarded-For is ignored, so spoofed IPs all land in the socket IP's bucket.
    const untrusted = freshApp({ RATE_LIMIT_AUTH_MAX: '2', TRUST_PROXY: '0' });
    expect((await login(untrusted, '198.51.100.1')).status).toBe(400);
    expect((await login(untrusted, '198.51.100.2')).status).toBe(400);
    expect((await login(untrusted, '198.51.100.3')).status).toBe(429);

    // TRUST_PROXY=1 (Render): the proxy-supplied client IP is used, so different clients get different buckets.
    const trusted = freshApp({ RATE_LIMIT_AUTH_MAX: '2', TRUST_PROXY: '1' });
    expect((await login(trusted, '198.51.100.1')).status).toBe(400);
    expect((await login(trusted, '198.51.100.1')).status).toBe(400);
    expect((await login(trusted, '198.51.100.1')).status).toBe(429);
    expect((await login(trusted, '198.51.100.2')).status).toBe(400);
  });

  it('keeps auth routes IP-limited even when callers present different user tokens', async () => {
    const app = freshApp({ RATE_LIMIT_AUTH_MAX: '2', TRUST_PROXY: '1' });
    const login = (user: string) =>
      request(app).post('/api/auth/login').set('Authorization', `Bearer ${token(user)}`).set('X-Forwarded-For', '192.0.2.10').send({});
    expect((await login(USER_A)).status).toBe(400);
    expect((await login(USER_B)).status).toBe(400);
    expect((await login(USER_A)).status).toBe(429);
  });

  it('does not count thumbnail/image GETs against the upload quota', async () => {
    const app = freshApp({ RATE_LIMIT_UPLOAD_MAX: '2', TRUST_PROXY: '1' });
    for (let i = 0; i < 10; i++) {
      const r = await request(app).get(`/api/wardrobe/${FAKE_ID}/thumbnail`).set('X-Forwarded-For', '203.0.113.9');
      expect(r.status).toBe(404); // mocked store: not found — but never 429
    }
    const upload = () => request(app).post('/api/wardrobe/items').set('Authorization', `Bearer ${token(USER_A)}`);
    expect((await upload()).status).toBe(400); // no file
    expect((await upload()).status).toBe(400);
    expect((await upload()).status).toBe(429);
  });

  it('temporarily blocks a key after repeated violations', async () => {
    const app = freshApp({ RATE_LIMIT_API_MAX: '1', TRUST_PROXY: '1' });
    await apiCall(app, USER_A);
    for (let i = 0; i < 5; i++) expect((await apiCall(app, USER_A)).status).toBe(429);
    const blocked = await apiCall(app, USER_A);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Temporarily blocked');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('Redis down: fails OPEN for normal routes and CLOSED (503) for upload/AI routes', async () => {
    // Nothing listens on this port; the fail-fast client errors immediately.
    const app = freshApp({ REDIS_URL: 'redis://127.0.0.1:6/0', TRUST_PROXY: '1' });
    expect((await apiCall(app, USER_A)).status).toBe(400); // passed through the limiter
    const upload = await request(app).post('/api/wardrobe/items').set('Authorization', `Bearer ${token(USER_A)}`);
    expect(upload.status).toBe(503);
    const ai = await request(app).post('/api/batch/process-wardrobe').set('Authorization', `Bearer ${token(USER_A)}`);
    expect(ai.status).toBe(503);
  });

  it('serves /health without auth or limits', async () => {
    const app = freshApp({});
    const r = await request(app).get('/health');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('ok');
  });
});

/**
 * Against a real Redis (opt-in): TEST_REDIS_URL=redis://127.0.0.1:6379/15 npx jest rateLimiting
 * Proves the bucket is shared across app instances (as on Render with N web instances) and the
 * daily AI budget is enforced atomically.
 */
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
(TEST_REDIS_URL ? describe : describe.skip)('with a real Redis store', () => {
  const prefixUser = `44444444-4444-4444-8444-${String(Date.now()).slice(-12).padStart(12, '0')}`;

  afterAll(async () => {
    const IORedis = require('ioredis');
    const r = new IORedis(TEST_REDIS_URL);
    const keys: string[] = [...(await r.keys(`rl:*${prefixUser}*`)), ...(await r.keys(`*:${prefixUser}*`))];
    if (keys.length) await r.del(...keys);
    await r.quit();
    await Promise.all(redisModules.map(m => m.closeRedis()));
  });

  it('two app instances share one bucket per user', async () => {
    const env = { REDIS_URL: TEST_REDIS_URL, RATE_LIMIT_API_MAX: '3', TRUST_PROXY: '1' };
    const instance1 = freshApp(env);
    const instance2 = freshApp(env);
    await new Promise(r => setTimeout(r, 300)); // let both clients connect
    expect((await apiCall(instance1, prefixUser)).status).toBe(400);
    expect((await apiCall(instance2, prefixUser)).status).toBe(400);
    expect((await apiCall(instance1, prefixUser)).status).toBe(400);
    expect((await apiCall(instance2, prefixUser)).status).toBe(429);
  });

  it('enforces the daily AI analysis budget', async () => {
    const saved = { REDIS_URL: process.env.REDIS_URL, AI_DAILY_ANALYSIS_LIMIT: process.env.AI_DAILY_ANALYSIS_LIMIT };
    process.env.REDIS_URL = TEST_REDIS_URL;
    process.env.AI_DAILY_ANALYSIS_LIMIT = '2';
    let budget: any;
    jest.isolateModules(() => {
      budget = require('../lib/budget');
      redisModules.push(require('../lib/redis'));
    });
    await new Promise(r => setTimeout(r, 300));
    await budget.consumeAnalysisBudget(prefixUser);
    await budget.consumeAnalysisBudget(prefixUser);
    await expect(budget.consumeAnalysisBudget(prefixUser)).rejects.toBeInstanceOf(budget.AnalysisBudgetError);
    await budget.refundAnalysisBudget(prefixUser);
    await expect(budget.consumeAnalysisBudget(prefixUser)).resolves.toMatchObject({ used: 2, limit: 2 });
    Object.assign(process.env, saved);
    if (saved.REDIS_URL === undefined) delete process.env.REDIS_URL;
    if (saved.AI_DAILY_ANALYSIS_LIMIT === undefined) delete process.env.AI_DAILY_ANALYSIS_LIMIT;
  });
});
