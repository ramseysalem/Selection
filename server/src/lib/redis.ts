/**
 * Shared Redis access (ioredis — BullMQ requires it, so one client library serves everything).
 *
 * - getRedis(): the single app-wide command client (rate limits, caches, budgets). Configured to FAIL FAST
 *   (no offline queue, 1 retry) so callers can apply their failure policy instead of hanging when Redis is down.
 * - createBullConnection(): separate connections for BullMQ (it needs maxRetriesPerRequest = null and
 *   blocking commands, which must not share the command client).
 * - No REDIS_URL ⇒ everything returns null and callers use their in-memory / inline fallbacks (local dev).
 */
import IORedis, { RedisOptions } from 'ioredis';

let client: IORedis | null = null;
let warned = false;
const extraConnections = new Set<IORedis>();

export function redisConfigured(): boolean {
  return !!process.env.REDIS_URL;
}

function baseOptions(): RedisOptions {
  return {
    // Exponential-ish reconnect, capped at 5s. Never give up: Render Key Value restarts should self-heal.
    retryStrategy: times => Math.min(times * 200, 5000),
    connectTimeout: 5000,
    // Render Key Value / Upstash URLs may use rediss://; ioredis handles TLS from the URL scheme.
  };
}

export function getRedis(): IORedis | null {
  if (!redisConfigured()) return null;
  if (!client) {
    client = new IORedis(process.env.REDIS_URL!, {
      ...baseOptions(),
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    client.on('error', err => {
      if (!warned) {
        console.error(`[redis] ${err.message} — falling back per failure policy until it recovers`);
        warned = true;
      }
    });
    client.on('ready', () => {
      if (warned) console.log('[redis] connection restored');
      warned = false;
    });
  }
  return client;
}

/** True only when the command client is connected right now. */
export function redisReady(): boolean {
  return !!client && client.status === 'ready';
}

/** Connection for BullMQ Queue/Worker instances. */
export function createBullConnection(): IORedis | null {
  if (!redisConfigured()) return null;
  const conn = new IORedis(process.env.REDIS_URL!, { ...baseOptions(), maxRetriesPerRequest: null });
  conn.on('error', () => undefined); // surfaced via the queue/worker 'error' events
  extraConnections.add(conn);
  return conn;
}

export async function pingRedis(timeoutMs = 1000): Promise<boolean> {
  const r = getRedis();
  if (!r) return false;
  try {
    const res = await Promise.race([r.ping(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))]);
    return res === 'PONG';
  } catch {
    return false;
  }
}

export async function closeRedis(): Promise<void> {
  const all = [client, ...extraConnections].filter(Boolean) as IORedis[];
  await Promise.all(all.map(c => c.quit().catch(() => c.disconnect())));
  client = null;
  extraConnections.clear();
}
