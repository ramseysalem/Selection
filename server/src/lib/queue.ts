/**
 * BullMQ queue for AI ingestion ("analyze-item" jobs). Producer side only — the consumer is src/worker.ts.
 */
import { Queue } from 'bullmq';
import type { AnalyzeJobData } from '../services/ingestion';
import { createBullConnection, redisConfigured } from './redis';

export const ANALYSIS_QUEUE = 'ai-analysis';
export const ANALYZE_JOB = 'analyze-item';

/** Retries with exponential backoff: 10s, 20s, 40s, 80s (+ jitter from BullMQ). */
export const ANALYSIS_JOB_OPTIONS = {
  attempts: Number(process.env.AI_JOB_ATTEMPTS || 5),
  backoff: { type: 'exponential' as const, delay: 10_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

let queue: Queue<AnalyzeJobData> | null = null;

export function getAnalysisQueue(): Queue<AnalyzeJobData> | null {
  if (!redisConfigured()) return null;
  if (!queue) {
    const connection = createBullConnection()!;
    queue = new Queue<AnalyzeJobData>(ANALYSIS_QUEUE, { connection, defaultJobOptions: ANALYSIS_JOB_OPTIONS });
    queue.on('error', err => console.error('[queue] error:', err.message));
  }
  return queue;
}

/** Add a job; resolves false (caller falls back to inline) if Redis can't accept it within `timeoutMs`. */
export async function addAnalysisJob(data: AnalyzeJobData, timeoutMs = 2000): Promise<boolean> {
  const q = getAnalysisQueue();
  if (!q) return false;
  try {
    await Promise.race([
      q.add(ANALYZE_JOB, data),
      new Promise((_, rej) => setTimeout(() => rej(new Error('queue add timeout')), timeoutMs)),
    ]);
    return true;
  } catch (err) {
    console.error('[queue] enqueue failed, falling back to inline:', (err as Error).message);
    return false;
  }
}

export async function closeQueue(): Promise<void> {
  if (queue) await queue.close();
  queue = null;
}
