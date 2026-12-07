/**
 * Enqueue AI analysis for an uploaded item.
 *
 * Inline mode (no Redis / local dev): the job runs in this process in the background, with a small
 * concurrency limit, so the upload request can still return 202 immediately.
 * Queue mode (BullMQ) is wired in Phase 2 — see lib/queue.ts.
 */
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

export async function enqueueAnalysis(job: AnalyzeJobData, image?: { buffer: Buffer; mimeType: string }): Promise<EnqueueMode> {
  if (!aiVisionService.available) {
    await setAnalysisStatus(job.itemId, 'failed', 'AI analysis unavailable (no OpenAI key configured)');
    return 'unavailable';
  }
  await setAnalysisStatus(job.itemId, 'pending');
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
