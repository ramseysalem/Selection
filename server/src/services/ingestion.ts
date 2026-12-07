/**
 * AI ingestion: run vision analysis for one stored item and persist the features.
 * Shared by the BullMQ worker, the inline fallback (no Redis), the backfill script and the re-analyze route.
 *
 * Status machine on clothing_items.analysis_status:  pending → processing → done | failed
 */
import pool from '../db/connection';
import { wardrobeStore, WardrobeItem } from '../models/WardrobeItemPG';
import { aiVisionService, analysisToItemUpdate, VisionError } from './aiVisionService';
import { s3Service } from './s3Service';

export interface AnalyzeJobData {
  itemId: string;
  userId: string;
  /** Category the user chose at upload; wins over the model's guess. */
  userCategory?: string;
  /**
   * full          — overwrite category/colors/material/season/occasion and all AI fields (fresh upload)
   * features-only — only fill AI feature columns; never touch user-visible fields the user may have corrected (backfill)
   */
  mode?: 'full' | 'features-only';
}

export type AnalyzeOutcome = 'done' | 'skipped';

const FEATURE_ONLY_KEYS: Array<keyof WardrobeItem> = [
  'ai_analyzed', 'ai_confidence', 'ai_style_tags', 'ai_formality_score', 'ai_color_palette',
  'ai_material_properties', 'ai_description', 'ai_analyzed_at', 'warmth', 'pattern', 'layering_role',
];

export async function setAnalysisStatus(itemId: string, status: 'pending' | 'processing' | 'done' | 'failed', error?: string) {
  await pool.query(
    `UPDATE clothing_items
        SET analysis_status = $2,
            analysis_error = $3,
            analysis_attempts = COALESCE(analysis_attempts, 0) + CASE WHEN $2 = 'processing' THEN 1 ELSE 0 END,
            updated_at = NOW()
      WHERE id = $1`,
    [itemId, status, error ?? null],
  );
}

export async function loadImage(item: WardrobeItem): Promise<{ buffer: Buffer; mimeType: string }> {
  if (item.image_s3_key) {
    const { buffer, contentType } = await s3Service.downloadImage(item.image_s3_key);
    return { buffer, mimeType: contentType };
  }
  if (item.image_data && item.image_mime_type) return { buffer: item.image_data, mimeType: item.image_mime_type };
  throw new VisionError('Item has no stored image', false);
}

/**
 * Analyze one item. Throws VisionError (with `retryable`) so the queue can decide to retry.
 * Callers that don't retry should catch and call markFailed().
 */
export async function analyzeStoredItem(job: AnalyzeJobData, imageOverride?: { buffer: Buffer; mimeType: string }): Promise<AnalyzeOutcome> {
  const item = await wardrobeStore.findById(job.itemId);
  if (!item || item.user_id !== job.userId) return 'skipped'; // deleted meanwhile, or not theirs

  await setAnalysisStatus(job.itemId, 'processing');
  const image = imageOverride ?? (await loadImage(item));
  const analysis = await aiVisionService.analyzeClothingImage(image.buffer, image.mimeType);

  const update = analysisToItemUpdate(analysis, job.userCategory);
  const fields =
    job.mode === 'features-only'
      ? Object.fromEntries(FEATURE_ONLY_KEYS.filter(k => k in update).map(k => [k, update[k]]))
      : update;
  await wardrobeStore.updateAIAttributes(job.itemId, { ...fields, analysis_status: 'done', analysis_error: null } as Partial<WardrobeItem>);
  return 'done';
}

export async function markFailed(itemId: string, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  await setAnalysisStatus(itemId, 'failed', msg.slice(0, 500)).catch(() => undefined);
}
