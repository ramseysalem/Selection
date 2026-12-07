/**
 * Per-user daily OpenAI analysis budget.
 *   key: budget:ai:<userId>:<YYYY-MM-DD UTC>  (INCRBY, expires after 48h)
 *   cap: AI_DAILY_ANALYSIS_LIMIT (default 60; 0 disables the cap)
 * Redis down ⇒ in-memory counter (per instance) rather than unlimited spend.
 */
import { getRedis } from './redis';

export class AnalysisBudgetError extends Error {
  constructor(public readonly limit: number, public readonly used: number) {
    super(`Daily AI analysis limit reached (${limit} photos/day). Your items are saved; analysis resumes tomorrow, or add details manually.`);
    this.name = 'AnalysisBudgetError';
  }
}

const memory = new Map<string, number>();

export function dailyLimit(): number {
  const v = Number(process.env.AI_DAILY_ANALYSIS_LIMIT ?? 60);
  return Number.isFinite(v) && v >= 0 ? v : 60;
}

function key(userId: string, now = new Date()): string {
  return `budget:ai:${userId}:${now.toISOString().slice(0, 10)}`;
}

/** Atomically consume `n` analyses; throws AnalysisBudgetError (and refunds) if that would exceed the cap. */
export async function consumeAnalysisBudget(userId: string, n = 1): Promise<{ used: number; limit: number }> {
  const limit = dailyLimit();
  if (limit === 0) return { used: 0, limit };
  const k = key(userId);
  const r = getRedis();
  let used: number;
  if (r) {
    try {
      used = await r.incrby(k, n);
      if (used === n) await r.expire(k, 48 * 3600);
      if (used > limit) {
        await r.decrby(k, n);
        throw new AnalysisBudgetError(limit, used - n);
      }
      return { used, limit };
    } catch (err) {
      if (err instanceof AnalysisBudgetError) throw err;
      // Redis unavailable: fall through to the per-instance counter.
    }
  }
  used = (memory.get(k) ?? 0) + n;
  if (used > limit) throw new AnalysisBudgetError(limit, used - n);
  memory.set(k, used);
  return { used, limit };
}

export async function refundAnalysisBudget(userId: string, n = 1): Promise<void> {
  const k = key(userId);
  const r = getRedis();
  if (r) {
    try {
      await r.decrby(k, n);
      return;
    } catch {
      /* fall through */
    }
  }
  memory.set(k, Math.max(0, (memory.get(k) ?? 0) - n));
}
