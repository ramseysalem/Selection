import type { WardrobeItem } from '../../../models/WardrobeItemPG';
import { extractFeatures } from '../features';
import { buildScoringContext, ScoringContext } from '../scorers/context';
import type { ItemFeatures, RecommendationContext } from '../types';

export const NOW = new Date('2026-01-15T12:00:00Z');
let n = 0;

type ItemInput = Omit<Partial<WardrobeItem>, 'category' | 'season' | 'occasion'> & {
  category: string;
  season?: string[];
  occasion?: string[];
};

export function item(p: ItemInput): WardrobeItem {
  n++;
  return {
    id: p.id ?? `item-${n}`,
    user_id: 'u1',
    name: p.name ?? `${p.subcategory ?? p.category} ${n}`,
    color_primary: '#808080',
    season: ['all_seasons'],
    occasion: [],
    tags: [],
    is_favorite: false,
    ai_analyzed: true,
    created_at: NOW,
    updated_at: NOW,
    ...p,
  } as WardrobeItem;
}

export const f = (p: ItemInput): ItemFeatures => extractFeatures(item(p));

export function ctx(p: Partial<RecommendationContext> = {}, wardrobe: ItemFeatures[] = []): ScoringContext {
  return buildScoringContext({ now: NOW, ...p }, wardrobe);
}

/** A small, realistic wardrobe. */
export function sampleWardrobe(): WardrobeItem[] {
  return [
    item({ id: 'tee-white', name: 'White tee', category: 'tops', subcategory: 'tee_shirts', color_primary: '#FFFFFF', ai_formality_score: 3, warmth: 2, material: 'cotton', occasion: ['casual'] }),
    item({ id: 'oxford-blue', name: 'Light blue oxford', category: 'tops', subcategory: 'button_ups', color_primary: '#ADD8E6', ai_formality_score: 6, warmth: 2, material: 'cotton', occasion: ['business', 'casual'] }),
    item({ id: 'polo-green', name: 'Green polo', category: 'tops', subcategory: 'polo_shirts', color_primary: '#2E8B57', ai_formality_score: 5, warmth: 2, material: 'cotton', occasion: ['casual'] }),
    item({ id: 'tank-gym', name: 'Gym tank', category: 'tops', subcategory: 'tank_tops', color_primary: '#000000', ai_formality_score: 1, warmth: 1, material: 'polyester', occasion: ['athletic'] }),
    item({ id: 'sweater-grey', name: 'Grey wool sweater', category: 'outerwear', subcategory: 'sweaters', color_primary: '#808080', ai_formality_score: 5, warmth: 3, material: 'wool', occasion: ['casual', 'business'] }),
    item({ id: 'jeans', name: 'Dark jeans', category: 'bottoms', subcategory: 'jeans', color_primary: '#1F2A44', ai_formality_score: 4, warmth: 3, material: 'denim', occasion: ['casual'] }),
    item({ id: 'chinos', name: 'Khaki chinos', category: 'bottoms', subcategory: 'pants', color_primary: '#C3B091', ai_formality_score: 5, warmth: 2, material: 'cotton', occasion: ['casual', 'business'] }),
    item({ id: 'trousers', name: 'Charcoal trousers', category: 'bottoms', subcategory: 'dress_pants', color_primary: '#36454F', ai_formality_score: 8, warmth: 2.5, material: 'wool', occasion: ['business', 'formal'] }),
    item({ id: 'shorts', name: 'Athletic shorts', category: 'bottoms', subcategory: 'shorts', color_primary: '#000000', ai_formality_score: 1, warmth: 1, material: 'polyester', occasion: ['athletic'] }),
    item({ id: 'coat-navy', name: 'Navy wool coat', category: 'outerwear', subcategory: 'coats', color_primary: '#1F2A44', ai_formality_score: 7, warmth: 4, material: 'wool', occasion: ['business', 'casual'] }),
    item({ id: 'rain-shell', name: 'Rain shell', category: 'outerwear', subcategory: 'jackets', color_primary: '#000000', ai_formality_score: 4, warmth: 2, material: 'nylon', ai_material_properties: ['waterproof'], occasion: ['casual'] }),
    item({ id: 'sneakers', name: 'White sneakers', category: 'footwear', subcategory: 'sneakers', color_primary: '#FFFFFF', ai_formality_score: 3, warmth: 2, material: 'leather', occasion: ['casual'] }),
    item({ id: 'derbies', name: 'Brown derbies', category: 'footwear', subcategory: 'dress_shoes', color_primary: '#6F4E37', ai_formality_score: 7, warmth: 2, material: 'leather', occasion: ['business'] }),
    item({ id: 'boots', name: 'Leather boots', category: 'footwear', subcategory: 'boots', color_primary: '#3B2F2F', ai_formality_score: 5, warmth: 4, material: 'leather', occasion: ['casual'] }),
  ];
}
