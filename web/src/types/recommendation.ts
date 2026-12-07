import type { WardrobeItem } from './wardrobe';

export type OutfitSlot = 'top' | 'bottom' | 'outerwear' | 'footwear';
export type ScorerName = 'color' | 'formality' | 'weather' | 'occasion' | 'season' | 'pattern' | 'freshness';
export type FeedbackAction = 'worn' | 'liked' | 'skipped' | 'disliked';

export interface Recommendation {
  recommendation_id: string | null;
  rank: number;
  items: Partial<Record<OutfitSlot, WardrobeItem>>;
  score: number;
  base_score: number;
  personalization: number;
  sub_scores: Record<ScorerName, number | null>;
  contributions: Record<ScorerName, number>;
  explanations: string[];
  warnings: string[];
}

export interface RecommendationResponse {
  recommendations: Recommendation[];
  request_id: string;
  engine_version: string;
  seed: string;
  weather_context: {
    temperature: number;
    feels_like: number | null;
    unit: 'F';
    description: string | null;
    precipitation: 'none' | 'rain' | 'snow';
    suggestion: string | null;
  } | null;
  total_items: number;
  pending_items: number;
  message?: string;
}
