/**
 * Backfill v2 vision features (warmth, pattern, layering_role, numeric formality, color palette, material properties)
 * for items analyzed before v2.
 *
 *   npm run backfill:features                       # DRY RUN (default): lists what would be analyzed, no OpenAI calls
 *   npm run backfill:features -- --apply            # actually call OpenAI (costs money!)
 *   npm run backfill:features -- --apply --limit 50 --rate 20 --user <uuid>
 *   npm run backfill:features -- --apply --fix-categories   # also let the AI overwrite category/colors/etc.
 *
 * Default mode "features-only": never overwrites category/colors/material/season/occasion the user may have corrected.
 * --fix-categories uses mode "full": v1's upload route ignored the AI category (defaulting to "tops"), so items like
 * "KhakiPants" may be stored as tops; this re-derives category, subcategory, colors, material, season and occasion too.
 * It also re-selects items that already have v2 features but were never AI-analyzed.
 * Rate-limited sequentially (--rate = analyses per minute, default 20). Safe to re-run: only selects items
 * still missing features. Ctrl-C stops after the current item.
 */
import { config } from 'dotenv';

config();

interface Args {
  apply: boolean;
  fixCategories: boolean;
  limit: number;
  rate: number;
  user?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, fixCategories: false, limit: 500, rate: 20 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--fix-categories') args.fixCategories = true;
    else if (a === '--limit') args.limit = Math.max(1, Number(argv[++i]));
    else if (a === '--rate') args.rate = Math.max(1, Number(argv[++i]));
    else if (a === '--user') args.user = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('usage: backfill-features [--apply] [--fix-categories] [--limit N] [--rate PER_MINUTE] [--user UUID]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { default: pool } = await import('../src/db/connection');
  const { analyzeStoredItem, markFailed } = await import('../src/services/ingestion');
  const { aiVisionService, VisionError } = await import('../src/services/aiVisionService');

  const params: unknown[] = [args.limit];
  let userFilter = '';
  if (args.user) {
    params.push(args.user);
    userFilter = `AND user_id = $2`;
  }
  const { rows } = await pool.query(
    `SELECT id, user_id, name, category
       FROM clothing_items
      WHERE (warmth IS NULL OR pattern IS NULL OR layering_role IS NULL ${args.fixCategories ? 'OR ai_analyzed IS NOT TRUE' : ''})
        AND (image_s3_key IS NOT NULL OR image_data IS NOT NULL)
        AND COALESCE(analysis_status, 'done') NOT IN ('pending', 'processing')
        ${userFilter}
      ORDER BY created_at ASC
      LIMIT $1`,
    params,
  );

  const minutes = rows.length / args.rate;
  console.log(`[backfill] mode: ${args.fixCategories ? 'full (overwrites category/colors)' : 'features-only'}`);
  console.log(`[backfill] ${rows.length} item(s) to analyze (limit ${args.limit}).`);
  console.log(`[backfill] at ${args.rate}/min this takes ~${minutes.toFixed(1)} min and ${rows.length} vision call(s).`);
  if (!args.apply) {
    for (const r of rows.slice(0, 20)) console.log(`  would analyze ${r.id}  ${r.category}  ${r.name}`);
    if (rows.length > 20) console.log(`  … and ${rows.length - 20} more`);
    console.log('[backfill] DRY RUN — nothing changed. Re-run with --apply to call OpenAI.');
    await pool.end();
    return;
  }
  if (!aiVisionService.available) throw new Error('OPENAI_API_KEY is not set');

  let stop = false;
  process.on('SIGINT', () => {
    console.log('\n[backfill] stopping after current item…');
    stop = true;
  });

  const delayMs = 60_000 / args.rate;
  let ok = 0;
  let failed = 0;
  for (const [i, r] of rows.entries()) {
    if (stop) break;
    const t0 = Date.now();
    try {
      await analyzeStoredItem({ itemId: r.id, userId: r.user_id, mode: args.fixCategories ? 'full' : 'features-only' });
      ok++;
      console.log(`[backfill] ${i + 1}/${rows.length} ok   ${r.name}`);
    } catch (err) {
      if (err instanceof VisionError && err.status === 429 && err.retryable) {
        const wait = err.retryAfterMs ?? 30_000;
        console.warn(`[backfill] rate limited; sleeping ${Math.round(wait / 1000)}s and stopping this item`);
        await new Promise(r2 => setTimeout(r2, wait));
      }
      failed++;
      await markFailed(r.id, err);
      console.warn(`[backfill] ${i + 1}/${rows.length} FAIL ${r.name}: ${(err as Error).message}`);
    }
    const elapsed = Date.now() - t0;
    if (elapsed < delayMs) await new Promise(r2 => setTimeout(r2, delayMs - elapsed));
  }
  console.log(`[backfill] done: ${ok} ok, ${failed} failed.`);
  await pool.end();
}

main().catch(err => {
  console.error('[backfill] fatal:', err.message);
  process.exit(1);
});
