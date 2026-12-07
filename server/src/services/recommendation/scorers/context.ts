/**
 * Derived, per-request quantities shared by scorers and constraints.
 * Computed once per request so individual scorers stay pure and cheap.
 */
import { WEATHER } from '../config';
import type { ItemFeatures, Outfit, OutfitSlot, Precipitation, RecommendationContext, WeatherInput } from '../types';

export interface ScoringContext extends RecommendationContext {
  /** Apparent temperature in °F, or null when no weather is known. */
  apparentF: number | null;
  precipitation: Precipitation;
  /** Season used for season-tag matching. */
  season: 'spring' | 'summer' | 'fall' | 'winter';
  /** Median wear count across the user's wardrobe (for overuse penalty). */
  medianWearCount: number;
}

export function inferPrecipitation(weather?: WeatherInput): Precipitation {
  if (!weather) return 'none';
  if (weather.precipitation) return weather.precipitation;
  const d = (weather.description || '').toLowerCase();
  if (/snow|sleet|blizzard|flurr/.test(d)) return 'snow';
  if (/rain|drizzle|shower|thunder|storm/.test(d)) return 'rain';
  return 'none';
}

/** Feels-like °F: prefer the provider's apparent temperature, else apply a simple wind-chill correction. */
export function apparentTemperatureF(weather?: WeatherInput): number | null {
  if (!weather || !Number.isFinite(weather.temperatureF)) return null;
  if (weather.feelsLikeF != null && Number.isFinite(weather.feelsLikeF)) return weather.feelsLikeF;
  const t = weather.temperatureF;
  const wind = weather.windMph ?? 0;
  if (t < 50 && wind > 5) return t - Math.min(WEATHER.windChillCap, (wind - 5) * WEATHER.windChillPerMph);
  return t;
}

export function seasonFor(apparentF: number | null, now: Date): ScoringContext['season'] {
  if (apparentF != null) {
    if (apparentF >= 75) return 'summer';
    if (apparentF < 45) return 'winter';
    // Shoulder temperatures: disambiguate spring vs fall by month (northern hemisphere).
    const m = now.getUTCMonth();
    return m >= 1 && m <= 6 ? 'spring' : 'fall';
  }
  const m = now.getUTCMonth();
  if (m === 11 || m <= 1) return 'winter';
  if (m <= 4) return 'spring';
  if (m <= 7) return 'summer';
  return 'fall';
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function buildScoringContext(ctx: RecommendationContext, wardrobe: ItemFeatures[]): ScoringContext {
  const apparentF = apparentTemperatureF(ctx.weather);
  return {
    ...ctx,
    apparentF,
    precipitation: inferPrecipitation(ctx.weather),
    season: seasonFor(apparentF, ctx.now),
    medianWearCount: median(wardrobe.map(f => f.wearCount)),
  };
}

/** Items of an outfit in slot order, with their slot names. */
export function outfitEntries(o: Outfit): Array<[OutfitSlot, ItemFeatures]> {
  const out: Array<[OutfitSlot, ItemFeatures]> = [
    ['top', o.top],
    ['bottom', o.bottom],
  ];
  if (o.outerwear) out.push(['outerwear', o.outerwear]);
  if (o.footwear) out.push(['footwear', o.footwear]);
  return out;
}

/** Visual weight of each slot when averaging per-item scores. */
export const SLOT_WEIGHT: Record<OutfitSlot, number> = { top: 1, bottom: 1, outerwear: 0.8, footwear: 0.4 };

export function weightedItemMean(o: Outfit, f: (item: ItemFeatures, slot: OutfitSlot) => number): number {
  let s = 0;
  let w = 0;
  for (const [slot, item] of outfitEntries(o)) {
    s += SLOT_WEIGHT[slot] * f(item, slot);
    w += SLOT_WEIGHT[slot];
  }
  return w ? s / w : 0;
}

export function gaussian(x: number, sigma: number): number {
  return Math.exp(-(x * x) / (2 * sigma * sigma));
}
