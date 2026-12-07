/**
 * Fixture loading for the offline evaluation. No network, no DB, no OpenAI.
 */
import fs from 'fs';
import path from 'path';
import type { WardrobeItem } from '../../src/models/WardrobeItemPG';
import type { WeatherInput } from '../../src/services/recommendation/types';

const FIX = path.join(__dirname, '..', 'fixtures');

/** Fixed reference time so freshness (days since worn) is reproducible. */
export const EVAL_NOW = new Date('2026-01-15T12:00:00Z');

export interface FixtureItem {
  id: string;
  name: string;
  category: string;
  subcategory: string;
  color_primary: string;
  color_secondary: string | null;
  material: string;
  season: string[];
  occasion: string[];
  ai_analyzed: boolean;
  ai_formality_score: number | null;
  ai_color_palette: string[];
  ai_material_properties: string[];
  warmth: number | null;
  pattern: string | null;
  layering_role: string | null;
  wear_count: number;
  last_worn_days_ago: number | null;
}

export interface Wardrobe {
  id: string;
  description: string;
  items: WardrobeItem[];
  raw: FixtureItem[];
}

export interface Scenario {
  id: string;
  occasion: string;
  weather: null | {
    temperature_f: number;
    feels_like_f?: number;
    description: string;
    precipitation: 'none' | 'rain' | 'snow';
    wind_mph?: number;
  };
}

export interface GoldenCandidate {
  items: { top: string; bottom: string; outerwear?: string; footwear?: string };
  grade: number;
  rules: string[];
  note: string;
}

export interface GoldenPool {
  pool_id: string;
  wardrobe: string;
  scenario: string;
  split: 'tune' | 'holdout';
  candidates: GoldenCandidate[];
}

const DAY = 86400000;

export function toWardrobeItem(f: FixtureItem, userId = 'eval-user'): WardrobeItem {
  return {
    id: f.id,
    user_id: userId,
    name: f.name,
    category: f.category as WardrobeItem['category'],
    subcategory: f.subcategory,
    color_primary: f.color_primary,
    color_secondary: f.color_secondary ?? undefined,
    material: f.material,
    season: f.season as WardrobeItem['season'],
    occasion: f.occasion as WardrobeItem['occasion'],
    tags: [],
    is_favorite: false,
    ai_analyzed: f.ai_analyzed,
    ai_formality_score: f.ai_formality_score ?? undefined,
    ai_color_palette: f.ai_color_palette,
    ai_material_properties: f.ai_material_properties,
    warmth: f.warmth,
    pattern: f.pattern,
    layering_role: f.layering_role,
    wear_count: f.wear_count,
    last_worn_date: f.last_worn_days_ago == null ? null : new Date(EVAL_NOW.getTime() - f.last_worn_days_ago * DAY),
    created_at: EVAL_NOW,
    updated_at: EVAL_NOW,
  };
}

export function loadWardrobes(): Wardrobe[] {
  const dir = path.join(FIX, 'wardrobes');
  return fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .sort()
    .map(f => {
      const w = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      return { id: w.id, description: w.description, raw: w.items, items: w.items.map((i: FixtureItem) => toWardrobeItem(i)) };
    });
}

export function loadScenarios(): Scenario[] {
  return JSON.parse(fs.readFileSync(path.join(FIX, 'scenarios.json'), 'utf8'));
}

export function loadGolden(): GoldenPool[] {
  return JSON.parse(fs.readFileSync(path.join(FIX, 'golden.json'), 'utf8')).pools;
}

export function scenarioWeather(s: Scenario): WeatherInput | undefined {
  if (!s.weather) return undefined;
  return {
    temperatureF: s.weather.temperature_f,
    feelsLikeF: s.weather.feels_like_f,
    description: s.weather.description,
    precipitation: s.weather.precipitation,
    windMph: s.weather.wind_mph,
  };
}

/** Bigger synthetic wardrobes for latency tests: union of all fixture wardrobes, cloned with new ids. */
export function syntheticWardrobe(size: number, wardrobes: Wardrobe[]): WardrobeItem[] {
  const all = wardrobes.flatMap(w => w.items);
  const out: WardrobeItem[] = [];
  for (let i = 0; out.length < size; i++) {
    const src = all[i % all.length];
    out.push({ ...src, id: `${src.id}#${Math.floor(i / all.length)}` });
  }
  return out;
}
