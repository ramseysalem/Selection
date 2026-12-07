/**
 * AI ingestion worker:  npm run worker   (Render background worker)
 *
 * Consumes "analyze-item" jobs from BullMQ, runs GPT-4o vision on the stored image and writes features.
 *   - concurrency: AI_WORKER_CONCURRENCY (default 2)
 *   - global throughput cap: AI_WORKER_RATE_MAX jobs per minute (default 30), shared by all worker instances
 *   - retries: exponential backoff (see ANALYSIS_JOB_OPTIONS); non-retryable errors fail immediately
 *   - OpenAI 429: pauses the whole queue for Retry-After (or 30s) without burning an attempt
 *   - status: pending → processing → done | failed (failed only after the final attempt)
 */
import './env';
import { RateLimitError, UnrecoverableError, Worker } from 'bullmq';
import pool from './db/connection';
import { ANALYSIS_QUEUE } from './lib/queue';
import { closeRedis, createBullConnection } from './lib/redis';
import { toVisionError } from './services/aiVisionService';
import { analyzeStoredItem, AnalyzeJobData, markFailed, setAnalysisStatus } from './services/ingestion';

const connection = createBullConnection();
if (!connection) {
  console.error('[worker] REDIS_URL is not set — the worker needs Redis. (Without Redis the API analyzes inline.)');
  process.exit(1);
}

const concurrency = Number(process.env.AI_WORKER_CONCURRENCY || 2);
const rateMax = Number(process.env.AI_WORKER_RATE_MAX || 30);

const worker: Worker<AnalyzeJobData> = new Worker<AnalyzeJobData>(
  ANALYSIS_QUEUE,
  async job => {
    try {
      const outcome = await analyzeStoredItem(job.data);
      return { outcome };
    } catch (raw) {
      const err = toVisionError(raw);
      if (!err.retryable) {
        await markFailed(job.data.itemId, err);
        throw new UnrecoverableError(err.message);
      }
      if (err.status === 429) {
        // Pause the queue for everyone and re-queue this job without counting an attempt.
        await worker.rateLimit(err.retryAfterMs ?? 30_000);
        await setAnalysisStatus(job.data.itemId, 'pending', 'Waiting for AI capacity');
        throw new RateLimitError();
      }
      await setAnalysisStatus(job.data.itemId, 'pending', `Retrying: ${err.message}`.slice(0, 500));
      throw err;
    }
  },
  { connection, concurrency, limiter: { max: rateMax, duration: 60_000 } },
);

worker.on('completed', job => console.log(`[worker] done ${job.data.itemId} (attempts: ${job.attemptsMade})`));
worker.on('failed', async (job, err) => {
  if (!job) return;
  const attempts = job.opts.attempts ?? 1;
  if (job.attemptsMade >= attempts) {
    console.error(`[worker] giving up on ${job.data.itemId} after ${job.attemptsMade} attempts: ${err.message}`);
    await markFailed(job.data.itemId, err);
  } else if (!(err instanceof RateLimitError)) {
    console.warn(`[worker] attempt ${job.attemptsMade}/${attempts} failed for ${job.data.itemId}: ${err.message}`);
  }
});
worker.on('error', err => console.error('[worker] error:', err.message));

console.log(`[worker] listening on "${ANALYSIS_QUEUE}" (concurrency ${concurrency}, ≤${rateMax}/min)`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`[worker] ${signal}: finishing active jobs…`);
  const force = setTimeout(() => process.exit(1), 60_000);
  force.unref();
  await worker.close(); // waits for in-flight jobs; unfinished ones return to the queue
  await closeRedis();
  await pool.end().catch(() => undefined);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
