/**
 * Bulk (re-)analysis of a user's unanalyzed items. Routed through the same analysis queue as uploads
 * (BullMQ when Redis is available, in-process otherwise) instead of analyzing inside the HTTP request.
 */
import pool from '../db/connection';
import { wardrobeStore } from '../models/WardrobeItemPG';
import { enqueueAnalysis } from './analysisQueue';
import { AnalysisBudgetError } from '../lib/budget';

export interface BatchStatus {
  pending: number;
  processing: number;
  done: number;
  failed: number;
}

class WardrobeBatchProcessor {
  /** Enqueue every unanalyzed (or previously failed) item. Returns how many were enqueued. */
  async enqueueUnanalyzedItems(userId: string): Promise<{ enqueued: number; mode: string; budget_exhausted: boolean; remaining: number }> {
    const items = await wardrobeStore.findUnanalyzedByUserId(userId);
    let mode = 'none';
    let enqueued = 0;
    let budgetExhausted = false;
    const eligible = items.filter(i => i.analysis_status !== 'pending' && i.analysis_status !== 'processing');
    for (const item of eligible) {
      try {
        mode = await enqueueAnalysis({ itemId: item.id, userId, userCategory: item.category, mode: 'full' });
      } catch (err) {
        if (err instanceof AnalysisBudgetError) {
          budgetExhausted = true;
          break;
        }
        throw err;
      }
      if (mode === 'unavailable') break;
      enqueued++;
    }
    return { enqueued, mode, budget_exhausted: budgetExhausted, remaining: eligible.length - enqueued };
  }

  async getStatus(userId: string): Promise<BatchStatus> {
    const { rows } = await pool.query(
      `SELECT COALESCE(analysis_status, 'done') AS status, count(*)::int AS n
         FROM clothing_items WHERE user_id = $1 GROUP BY 1`,
      [userId],
    );
    const out: BatchStatus = { pending: 0, processing: 0, done: 0, failed: 0 };
    for (const r of rows) if (r.status in out) out[r.status as keyof BatchStatus] = r.n;
    return out;
  }
}

export const wardrobeBatchProcessor = new WardrobeBatchProcessor();
