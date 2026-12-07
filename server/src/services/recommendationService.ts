/**
 * I/O around the pure engine: loads the wardrobe, resolves weather, loads feedback-derived affinity,
 * runs the engine, logs every shown outfit to recommendation_events, and serves feedback + online metrics.
 */
import { randomUUID } from 'crypto';
import { z } from 'zod';
import pool from '../db/connection';
import { wardrobeStore, WardrobeItem } from '../models/WardrobeItemPG';
import { recommend, EngineResult } from './recommendation/engine';
import { buildAffinity, FEEDBACK_ACTIONS, FeedbackAction, FeedbackObservation } from './recommendation/personalize';
import type { WeatherInput } from './recommendation/types';

const hex = z.string().regex(/^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/);

export const recommendationRequestSchema = z.object({
  occasion: z.string().max(40).optional(),
  weather: z
    .object({
      temperature: z.number().optional(),       // °F unless unit = 'C'
      temperature_f: z.number().optional(),
      feels_like: z.number().optional(),
      feelsLike: z.number().optional(),
      description: z.string().max(100).optional(),
      precipitation: z.enum(['none', 'rain', 'snow']).optional(),
      wind_mph: z.number().optional(),
      windSpeed: z.number().optional(),
      unit: z.enum(['F', 'C']).optional(),
    })
    .nullish(),
  location: z
    .object({ lat: z.number().min(-90).max(90).optional(), lon: z.number().min(-180).max(180).optional(), city: z.string().max(100).optional() })
    .nullish(),
  userPreferences: z
    .object({
      formality_preference: z.number().min(1).max(10).optional(),
      favoriteColors: z.array(hex).max(20).optional(),
      avoidColors: z.array(hex).max(20).optional(),
    })
    .nullish(),
  seed: z.union([z.string().max(64), z.number()]).optional(),
  count: z.number().int().min(1).max(10).optional(),
});
export type RecommendationRequestBody = z.infer<typeof recommendationRequestSchema>;

export const feedbackSchema = z.object({ action: z.enum(FEEDBACK_ACTIONS as [FeedbackAction, ...FeedbackAction[]]) });

const cToF = (c: number) => (c * 9) / 5 + 32;

/** Normalize client weather to °F engine input. Absent unit ⇒ °F (what weatherService and the web app use). */
export function normalizeWeather(w: RecommendationRequestBody['weather']): WeatherInput | undefined {
  if (!w) return undefined;
  const conv = (x?: number) => (x == null ? undefined : w.unit === 'C' ? cToF(x) : x);
  const t = conv(w.temperature_f ?? w.temperature);
  if (t == null) return undefined;
  return {
    temperatureF: t,
    feelsLikeF: conv(w.feels_like ?? w.feelsLike),
    description: w.description,
    precipitation: w.precipitation,
    windMph: w.wind_mph ?? w.windSpeed,
  };
}

async function resolveWeather(body: RecommendationRequestBody): Promise<WeatherInput | undefined> {
  const given = normalizeWeather(body.weather);
  if (given || !body.location) return given;
  try {
    const { weatherService } = await import('./weatherService');
    const loc = body.location;
    const w =
      loc.lat != null && loc.lon != null
        ? await weatherService.getWeatherByCoordinates(loc.lat, loc.lon)
        : loc.city
          ? await weatherService.getWeatherByCity(loc.city)
          : null;
    if (!w) return undefined;
    return { temperatureF: w.temperature, feelsLikeF: w.feelsLike, description: w.description, windMph: w.windSpeed };
  } catch (err) {
    console.warn('[recs] weather lookup failed, continuing without weather:', (err as Error).message);
    return undefined;
  }
}

export async function loadFeedbackObservations(userId: string, days = 180): Promise<FeedbackObservation[]> {
  const { rows } = await pool.query(
    `SELECT e.item_ids, e.top_item_id, e.bottom_item_id, f.action
       FROM recommendation_feedback f
       JOIN recommendation_events e ON e.id = f.event_id
      WHERE f.user_id = $1 AND f.created_at > now() - ($2 || ' days')::interval`,
    [userId, String(days)],
  );
  return rows.map(r => ({ itemIds: r.item_ids, topId: r.top_item_id, bottomId: r.bottom_item_id, action: r.action }));
}

function publicItem(i?: WardrobeItem) {
  if (!i) return undefined;
  const { image_data, ...rest } = i;
  return rest;
}

function weatherSuggestion(w: WeatherInput | undefined, apparentF: number | null, precipitation: string): string | null {
  if (!w || apparentF == null) return null;
  const t = apparentF;
  const base =
    t >= 86 ? 'Very hot — lightweight, breathable fabrics'
      : t >= 75 ? 'Warm — light layers'
        : t >= 62 ? 'Pleasant — most outfits work'
          : t >= 50 ? 'Cool — add a layer'
            : t >= 35 ? 'Cold — warm layers and a coat'
              : 'Very cold — heavy coat and warm accessories';
  if (precipitation === 'snow') return `${base}; snow — boots and a waterproof layer`;
  if (precipitation === 'rain') return `${base}; rain — water-resistant outer layer`;
  return base;
}

/** Items still being analyzed have placeholder attributes; keep them out of recommendations. */
const usable = (i: WardrobeItem) => i.analysis_status !== 'pending' && i.analysis_status !== 'processing';

export async function getRecommendations(userId: string, body: RecommendationRequestBody) {
  const all = await wardrobeStore.findByUserId(userId);
  const items = all.filter(usable);
  const weather = await resolveWeather(body);
  const affinity = buildAffinity(await loadFeedbackObservations(userId));

  const result: EngineResult = recommend(items, {
    occasion: body.occasion,
    weather: weather ?? null,
    preferences: body.userPreferences
      ? {
          formality: body.userPreferences.formality_preference,
          favoriteColors: body.userPreferences.favoriteColors,
          avoidColors: body.userPreferences.avoidColors,
        }
      : undefined,
    seed: body.seed,
    count: body.count,
    affinity,
  });

  const requestId = randomUUID();
  const eventIds = await logEvents(userId, requestId, result, weather);

  const recommendations = result.recommendations.map((r, i) => ({
    recommendation_id: eventIds[i],
    rank: r.rank,
    items: {
      top: publicItem(r.items.top),
      bottom: publicItem(r.items.bottom),
      outerwear: publicItem(r.items.outerwear),
      footwear: publicItem(r.items.footwear),
    },
    // Backward-compatible fields (v1 clients)
    top: publicItem(r.items.top),
    bottom: publicItem(r.items.bottom),
    confidence: r.score,
    reasoning: r.explanations.join('; '),
    score: r.score,
    base_score: r.base_score,
    personalization: r.personalization,
    sub_scores: r.sub_scores,
    contributions: r.contributions,
    explanations: r.explanations,
    warnings: r.warnings,
  }));

  const counts = {
    tops: items.filter(i => i.category === 'tops' || (i.category === 'outerwear' && ['sweaters', 'hoodies', 'cardigans'].includes(i.subcategory || ''))).length,
    bottoms: items.filter(i => i.category === 'bottoms').length,
  };
  let message: string | undefined;
  if (recommendations.length === 0) {
    if (counts.tops === 0 || counts.bottoms === 0) {
      message = `Need at least one top and one bottom (you have ${counts.tops} tops and ${counts.bottoms} bottoms${all.length > items.length ? `; ${all.length - items.length} item(s) still being analyzed` : ''}).`;
    } else {
      const top = Object.entries(result.stats.rejectedByRule).sort((a, b) => b[1] - a[1])[0];
      message = `Nothing in your wardrobe fits ${result.context.occasion ?? 'this request'} in these conditions${top ? ` (most rejections: ${top[0]})` : ''}.`;
    }
  }

  return {
    recommendations,
    request_id: requestId,
    engine_version: result.engine_version,
    seed: result.seed,
    weather_context: weather
      ? {
          temperature: weather.temperatureF,
          feels_like: result.context.apparent_temperature_f,
          unit: 'F',
          description: weather.description ?? null,
          precipitation: result.context.precipitation,
          suggestion: weatherSuggestion(weather, result.context.apparent_temperature_f, result.context.precipitation),
        }
      : null,
    context: result.context,
    total_items: all.length,
    pending_items: all.length - items.length,
    stats: { candidates: result.stats.candidates, rejected_by_rule: result.stats.rejectedByRule, latency_ms: Math.round(result.stats.latency_ms * 10) / 10 },
    message,
    missing_categories: recommendations.length === 0 ? [...(counts.tops ? [] : ['tops']), ...(counts.bottoms ? [] : ['bottoms'])] : undefined,
    ai_powered: false, // matching is deterministic math; AI is only used for photo feature extraction
  };
}

async function logEvents(userId: string, requestId: string, result: EngineResult, weather?: WeatherInput): Promise<Array<string | null>> {
  if (result.recommendations.length === 0) return [];
  const context = { ...result.context, weather: weather ?? null };
  try {
    const values: unknown[] = [];
    const rows = result.recommendations.map((r, i) => {
      const base = i * 13;
      values.push(
        userId, requestId, r.item_ids, r.items.top?.id ?? null, r.items.bottom?.id ?? null, r.items.outerwear?.id ?? null,
        r.items.footwear?.id ?? null, JSON.stringify(context), JSON.stringify(r.sub_scores), r.score, r.rank, result.seed, result.engine_version,
      );
      return `(${Array.from({ length: 13 }, (_, k) => `$${base + k + 1}`).join(', ')})`;
    });
    const { rows: inserted } = await pool.query(
      `INSERT INTO recommendation_events
         (user_id, request_id, item_ids, top_item_id, bottom_item_id, outerwear_item_id, footwear_item_id,
          context, sub_scores, total_score, rank_shown, seed, engine_version)
       VALUES ${rows.join(', ')}
       RETURNING id, rank_shown`,
      values,
    );
    const byRank = new Map(inserted.map(r => [Number(r.rank_shown), r.id as string]));
    return result.recommendations.map(r => byRank.get(r.rank) ?? null);
  } catch (err) {
    // Logging must never break recommendations (e.g. migrations not yet applied).
    console.error('[recs] failed to log recommendation events:', (err as Error).message);
    return result.recommendations.map(() => null);
  }
}

export class NotFoundError extends Error {}

/**
 * Record feedback on a shown outfit. `worn` also updates wear tracking unless `skipWearUpdate`
 * (the wear-confirmation endpoint already did it).
 */
export async function recordFeedback(userId: string, eventId: string, action: FeedbackAction, opts: { skipWearUpdate?: boolean } = {}) {
  const { rows } = await pool.query('SELECT id, item_ids FROM recommendation_events WHERE id = $1 AND user_id = $2', [eventId, userId]);
  if (rows.length === 0) throw new NotFoundError('Recommendation not found');
  const { rows: fb } = await pool.query(
    'INSERT INTO recommendation_feedback (event_id, user_id, action) VALUES ($1, $2, $3) RETURNING id, created_at',
    [eventId, userId, action],
  );
  if (action === 'worn' && !opts.skipWearUpdate) await markItemsWorn(userId, rows[0].item_ids);
  return { feedback_id: fb[0].id, event_id: eventId, action, created_at: fb[0].created_at };
}

export async function markItemsWorn(userId: string, itemIds: string[]) {
  await pool.query(
    `UPDATE clothing_items
        SET last_worn_date = CURRENT_TIMESTAMP, wear_count = COALESCE(wear_count, 0) + 1
      WHERE user_id = $1 AND id = ANY($2::uuid[])`,
    [userId, itemIds],
  );
}

/**
 * Online metrics, per engine version:
 *   acceptance rate = outfits with worn|liked / outfits shown
 *   worn rate, skip rate (skipped|disliked), mean rank of accepted outfits
 */
export async function getOnlineMetrics(userId: string, days = 90) {
  const { rows } = await pool.query(
    `WITH ev AS (
        SELECT e.id, e.engine_version, e.rank_shown, e.request_id,
               bool_or(f.action IN ('worn','liked')) AS accepted,
               bool_or(f.action = 'worn')            AS worn,
               bool_or(f.action IN ('skipped','disliked')) AS skipped
          FROM recommendation_events e
          LEFT JOIN recommendation_feedback f ON f.event_id = e.id
         WHERE e.user_id = $1 AND e.created_at > now() - ($2 || ' days')::interval
         GROUP BY e.id)
     SELECT engine_version,
            count(*)::int                                   AS shown,
            count(DISTINCT request_id)::int                 AS requests,
            count(*) FILTER (WHERE accepted)::int           AS accepted,
            count(*) FILTER (WHERE worn)::int               AS worn,
            count(*) FILTER (WHERE skipped)::int            AS skipped,
            avg(rank_shown) FILTER (WHERE accepted)::float  AS mean_accepted_rank
       FROM ev GROUP BY engine_version ORDER BY engine_version`,
    [userId, String(days)],
  );
  const byVersion = rows.map(r => ({
    engine_version: r.engine_version,
    shown: r.shown,
    requests: r.requests,
    acceptance_rate: r.shown ? r.accepted / r.shown : 0,
    worn_rate: r.shown ? r.worn / r.shown : 0,
    skip_rate: r.shown ? r.skipped / r.shown : 0,
    mean_accepted_rank: r.mean_accepted_rank,
  }));
  const tot = rows.reduce((a, r) => ({ shown: a.shown + r.shown, accepted: a.accepted + r.accepted, worn: a.worn + r.worn, skipped: a.skipped + r.skipped }), { shown: 0, accepted: 0, worn: 0, skipped: 0 });
  return {
    window_days: days,
    overall: {
      shown: tot.shown,
      acceptance_rate: tot.shown ? tot.accepted / tot.shown : 0,
      worn_rate: tot.shown ? tot.worn / tot.shown : 0,
      skip_rate: tot.shown ? tot.skipped / tot.shown : 0,
    },
    by_engine_version: byVersion,
  };
}
