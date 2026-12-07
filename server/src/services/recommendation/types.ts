/**
 * Shared types for Recommendation Engine v2.
 * Everything in this folder is pure (no I/O) except where noted in engine.ts.
 */

export type Slot = 'top' | 'bottom' | 'outerwear' | 'footwear' | 'accessory';
export type OutfitSlot = 'top' | 'bottom' | 'outerwear' | 'footwear';
export const OUTFIT_SLOTS: OutfitSlot[] = ['top', 'bottom', 'outerwear', 'footwear'];

export type Pattern = 'solid' | 'striped' | 'plaid' | 'graphic' | 'floral' | 'other';
export type LayeringRole = 'base' | 'mid' | 'outer';
export type Precipitation = 'none' | 'rain' | 'snow';

export type EngineOccasion =
  | 'casual'
  | 'smart_casual'
  | 'business'
  | 'formal'
  | 'athletic'
  | 'date'
  | 'party'
  | 'travel'
  | 'loungewear';

export interface Lab { L: number; a: number; b: number }
export interface LCh { L: number; C: number; h: number }

export interface WeightedColor {
  hex: string;
  lab: Lab;
  lch: LCh;
  /** Share of the garment this color covers; weights of an item sum to 1. */
  weight: number;
  /** 0 = fully chromatic, 1 = fully neutral (computed from Lab, see color.ts). */
  neutrality: number;
  /** Hue on the RYB artist's wheel (degrees), used for harmony angles. */
  rybHue: number;
}

export interface ItemFeatures {
  id: string;
  name: string;
  slot: Slot;
  category: string;
  subcategory?: string;
  layeringRole: LayeringRole;
  formality: number;          // 1..10
  colors: WeightedColor[];    // primary first, weights sum to 1
  /** Weighted neutrality of the whole garment (0..1). */
  neutrality: number;
  isNeutral: boolean;
  warmth: number;             // 1..5 (fractional allowed when derived)
  pattern: Pattern;
  material: string;           // lowercased, may be ''
  properties: string[];       // waterproof, breathable, ...
  occasions: string[];
  seasons: string[];
  lastWornAt: Date | null;
  wearCount: number;
  /** Which fields were filled by fallbacks rather than AI/user data. */
  derived: string[];
}

export interface WeatherInput {
  /** Air temperature in °F. */
  temperatureF: number;
  /** Apparent ("feels like") temperature in °F, if known. */
  feelsLikeF?: number;
  description?: string;
  precipitation?: Precipitation;
  windMph?: number;
}

export interface UserPreferences {
  /** Preferred formality on the 1..10 scale. */
  formality?: number;
  favoriteColors?: string[];  // hex
  avoidColors?: string[];     // hex
}

export interface RecommendationContext {
  occasion?: EngineOccasion;
  weather?: WeatherInput;
  preferences?: UserPreferences;
  /** Reference "now" for freshness; injectable for determinism in tests/eval. */
  now: Date;
}

export interface Outfit {
  top: ItemFeatures;
  bottom: ItemFeatures;
  outerwear?: ItemFeatures;
  footwear?: ItemFeatures;
}

export type ScorerName = 'color' | 'formality' | 'weather' | 'occasion' | 'season' | 'pattern' | 'freshness';
export const SCORER_NAMES: ScorerName[] = ['color', 'formality', 'weather', 'occasion', 'season', 'pattern', 'freshness'];

export interface ScorerResult {
  /** 0..1 */
  score: number;
  /** false when the scorer has no signal (e.g. no weather) — its weight is redistributed. */
  applicable: boolean;
  /** Machine-readable facts used by explain.ts. */
  detail: Record<string, unknown>;
}

export type SubScores = Record<ScorerName, ScorerResult>;

export interface ScoredOutfit {
  key: string;
  outfit: Outfit;
  subScores: SubScores;
  /** Weighted sum of applicable sub-scores, 0..1. */
  base: number;
  /** Multiplicative personalization factor (1 = neutral). */
  personalization: number;
  total: number;
}

export interface ConstraintViolation {
  rule: string;
  message: string;
}
