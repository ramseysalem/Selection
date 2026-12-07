/**
 * Enqueue AI analysis for an uploaded item.
 *
 *   Redis configured + reachable → BullMQ job (processed by `npm run worker`, retries with backoff)
 *   otherwise                     → inline: runs in this process in the background (bounded concurrency)
 *
 * Either way the upload request returns 202 immediately. Budget is consumed at enqueue time.
 */
import { consumeAnalysisBudget } from '../lib/budget';
import { addAnalysisJob } from '../lib/queue';
import { aiVisionService } from './aiVisionService';
import { analyzeStoredItem, AnalyzeJobData, markFailed, setAnalysisStatus } from './ingestion';

const INLINE_CONCURRENCY = Number(process.env.AI_WORKER_CONCURRENCY || 2);
let running = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= INLINE_CONCURRENCY) await new Promise<void>(resolve => waiting.push(resolve));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

export type EnqueueMode = 'queued' | 'inline' | 'unavailable';

/** Throws AnalysisBudgetError when the user's daily cap is reached (callers map it to HTTP 429). */
export async function checkBudget(userId: string, n = 1) {
  return consumeAnalysisBudget(userId, n);
}

export async function enqueueAnalysis(
  job: AnalyzeJobData,
  image?: { buffer: Buffer; mimeType: string },
  opts: { budgetAlreadyConsumed?: boolean } = {},
): Promise<EnqueueMode> {
  if (!aiVisionService.available) {
    await setAnalysisStatus(job.itemId, 'failed', 'AI analysis unavailable (no OpenAI key configured)');
    return 'unavailable';
  }
  if (!opts.budgetAlreadyConsumed) await consumeAnalysisBudget(job.userId);
  await setAnalysisStatus(job.itemId, 'pending');
  if (await addAnalysisJob(job)) return 'queued';
  runInline(job, image);
  return 'inline';
}

export function runInline(job: AnalyzeJobData, image?: { buffer: Buffer; mimeType: string }) {
  void withSlot(async () => {
    try {
      await analyzeStoredItem(job, image);
    } catch (err) {
      console.error(`[analysis] inline analysis failed for ${job.itemId}:`, (err as Error).message);
      await markFailed(job.itemId, err);
    }
  });
}
