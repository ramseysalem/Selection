/**
 * Feature layer: WardrobeItem (DB row) → ItemFeatures (normalized numbers the scorers use).
 * Every field degrades gracefully when AI analysis is missing; `derived` records which fields were filled by fallbacks.
 */
import type { WardrobeItem } from '../../models/WardrobeItemPG';
import { clamp, makeColor, parseHex } from './color';
import { COLOR } from './config';
import type { ItemFeatures, LayeringRole, Pattern, Slot, WeightedColor } from './types';

const MID_LAYER_SUBCATEGORIES = new Set(['sweaters', 'hoodies', 'cardigans']);
const OUTER_SUBCATEGORIES = new Set(['coats', 'jackets', 'blazers']);
const PATTERNS: Pattern[] = ['solid', 'striped', 'plaid', 'graphic', 'floral', 'other'];
const ROLES: LayeringRole[] = ['base', 'mid', 'outer'];

/** Fallback formality (1..10) by subcategory. */
const SUBCATEGORY_FORMALITY: Record<string, number> = {
  tee_shirts: 3, button_ups: 6, polo_shirts: 5, tank_tops: 2, sweatshirts: 3, blouses: 6,
  jeans: 4, pants: 5, shorts: 3, skirts: 5, leggings: 2, dress_pants: 8,
  coats: 7, jackets: 5, blazers: 8, hoodies: 3, sweaters: 5, cardigans: 5,
  sneakers: 3, dress_shoes: 8, boots: 5, sandals: 2, heels: 8, flats: 6,
  belts: 5, hats: 3, bags: 5, jewelry: 6, scarves: 5, watches: 6,
};
const CATEGORY_FORMALITY: Record<string, number> = { outerwear: 6, tops: 4, bottoms: 5, footwear: 5, accessories: 4 };

/** Fallback warmth (1..5) by subcategory. */
const SUBCATEGORY_WARMTH: Record<string, number> = {
  tank_tops: 1, tee_shirts: 2, polo_shirts: 2, button_ups: 2, blouses: 2, sweatshirts: 3,
  shorts: 1, skirts: 2, leggings: 2, pants: 2.5, dress_pants: 2.5, jeans: 3,
  sweaters: 3, cardigans: 3, hoodies: 3, blazers: 3, jackets: 3, coats: 4,
  sandals: 1, sneakers: 2, flats: 2, heels: 2, dress_shoes: 2, boots: 4,
};
const CATEGORY_WARMTH: Record<string, number> = { outerwear: 3.5, tops: 2, bottoms: 2.5, footwear: 2, accessories: 1 };

/** Material adjustments to warmth. */
const MATERIAL_WARMTH_DELTA: Array<[RegExp, number]> = [
  [/down|puffer/, 1.5],
  [/wool|cashmere|fleece|shearling|sherpa|tweed/, 1],
  [/flannel|corduroy|leather/, 0.5],
  [/linen|silk|mesh|chiffon|seersucker/, -0.5],
];

const WATERPROOF_MATERIAL = /gore-?tex|nylon|rubber|pvc|waxed|polyester/;

export function normalizePattern(p: unknown): Pattern | null {
  if (typeof p !== 'string') return null;
  const v = p.toLowerCase().trim();
  if ((PATTERNS as string[]).includes(v)) return v as Pattern;
  if (/stripe/.test(v)) return 'striped';
  if (/plaid|check|tartan|gingham|houndstooth/.test(v)) return 'plaid';
  if (/graphic|logo|print/.test(v)) return 'graphic';
  if (/floral|flower/.test(v)) return 'floral';
  return null;
}

function inferPatternFromName(name: string): Pattern | null {
  const n = name.toLowerCase();
  if (/stripe|breton/.test(n)) return 'striped';
  if (/plaid|flannel|check|tartan|gingham|houndstooth/.test(n)) return 'plaid';
  if (/graphic|logo|band tee|printed/.test(n)) return 'graphic';
  if (/floral|flower/.test(n)) return 'floral';
  return null;
}

function inferRole(item: WardrobeItem): { role: LayeringRole; derived: boolean } {
  const explicit = typeof item.layering_role === 'string' ? item.layering_role.toLowerCase() : null;
  if (explicit && (ROLES as string[]).includes(explicit)) return { role: explicit as LayeringRole, derived: false };
  const sub = (item.subcategory || '').toLowerCase();
  if (MID_LAYER_SUBCATEGORIES.has(sub)) return { role: 'mid', derived: true };
  if (OUTER_SUBCATEGORIES.has(sub)) return { role: 'outer', derived: true };
  const name = (item.name || '').toLowerCase();
  if (item.category === 'outerwear') {
    if (/sweater|hoodie|cardigan|jumper|pullover|fleece/.test(name)) return { role: 'mid', derived: true };
    return { role: 'outer', derived: true };
  }
  return { role: 'base', derived: true };
}

function slotFor(item: WardrobeItem, role: LayeringRole): Slot {
  switch (item.category) {
    case 'tops':
      return 'top';
    case 'bottoms':
      return 'bottom';
    case 'footwear':
      return 'footwear';
    case 'accessories':
      return 'accessory';
    case 'outerwear':
      // In this DB sweaters/hoodies/cardigans live under "outerwear" but are worn as the top layer.
      return role === 'outer' ? 'outerwear' : 'top';
    default:
      return 'accessory';
  }
}

export function estimateFormality(item: WardrobeItem): number {
  const sub = (item.subcategory || '').toLowerCase();
  let f = SUBCATEGORY_FORMALITY[sub] ?? CATEGORY_FORMALITY[item.category] ?? 5;
  const name = (item.name || '').toLowerCase();
  if (/\bsuit\b|tuxedo|formal/.test(name)) f += 2;
  if (/athletic|gym|running|workout|jogger|sweatpant|track/.test(name)) f = Math.min(f, 2);
  if (/oxford|dress shirt|chino|loafer/.test(name)) f += 1;
  if (/distressed|ripped|graphic/.test(name)) f -= 1;
  return clamp(Math.round(f), 1, 10);
}

export function estimateWarmth(item: WardrobeItem, material: string, properties: string[]): number {
  const sub = (item.subcategory || '').toLowerCase();
  let w = SUBCATEGORY_WARMTH[sub] ?? CATEGORY_WARMTH[item.category] ?? 2;
  const name = (item.name || '').toLowerCase();
  if (/parka|puffer|down/.test(name)) w = Math.max(w, 5);
  if (/heavy|chunky|thermal/.test(name)) w += 0.5;
  if (/light|linen|summer/.test(name)) w -= 0.5;
  const text = `${material} ${name}`;
  for (const [re, delta] of MATERIAL_WARMTH_DELTA) {
    if (re.test(text)) {
      w += delta;
      break;
    }
  }
  if (properties.includes('insulated') || properties.includes('warm')) w += 0.5;
  return clamp(w, 1, 5);
}

/** Palette weights: primary 0.65, the rest share 0.35 with geometric decay. */
export function buildPalette(item: WardrobeItem, material: string): WeightedColor[] {
  const raw: string[] = [];
  const push = (h: unknown) => {
    const p = parseHex(typeof h === 'string' ? h : null);
    if (p && !raw.includes(p)) raw.push(p);
  };
  push(item.color_primary);
  for (const h of item.ai_color_palette || []) push(h);
  push(item.color_secondary);
  if (raw.length === 0) raw.push('#808080');

  const rest = raw.length - 1;
  let weights: number[];
  if (rest === 0) weights = [1];
  else {
    const decay = Array.from({ length: rest }, (_, i) => Math.pow(0.5, i));
    const s = decay.reduce((a, b) => a + b, 0);
    weights = [0.65, ...decay.map(d => (0.35 * d) / s)];
  }
  const denimFloor = /denim|chambray/.test(material) || item.subcategory === 'jeans' ? COLOR.denimNeutrality : 0;
  return raw.map((hex, i) => makeColor(hex, weights[i], denimFloor));
}

function toDate(v: unknown): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function extractFeatures(item: WardrobeItem): ItemFeatures {
  const derived: string[] = [];
  const material = (item.material || '').toLowerCase().trim();

  const properties = Array.from(
    new Set((item.ai_material_properties || []).map(p => String(p).toLowerCase().trim()).filter(Boolean)),
  );
  if (WATERPROOF_MATERIAL.test(material) && !properties.includes('water_resistant') && !properties.includes('waterproof')) {
    properties.push('water_resistant');
  }

  const { role, derived: roleDerived } = inferRole(item);
  if (roleDerived) derived.push('layering_role');
  const slot = slotFor(item, role);

  let formality: number;
  const ai = Number(item.ai_formality_score);
  if (Number.isFinite(ai) && ai >= 1 && ai <= 10) formality = ai;
  else {
    formality = estimateFormality(item);
    derived.push('formality');
  }

  let warmth: number;
  const w = Number(item.warmth);
  if (item.warmth != null && Number.isFinite(w) && w >= 1 && w <= 5) warmth = w;
  else {
    warmth = estimateWarmth(item, material, properties);
    derived.push('warmth');
  }

  let pattern = normalizePattern(item.pattern);
  if (!pattern) {
    pattern = inferPatternFromName(item.name || '') ?? 'solid';
    derived.push('pattern');
  }

  const colors = buildPalette(item, material);
  if (!item.ai_color_palette || item.ai_color_palette.length === 0) derived.push('color_palette');
  const neutrality = colors.reduce((s, c) => s + c.weight * c.neutrality, 0);

  return {
    id: item.id,
    name: item.name,
    slot,
    category: item.category,
    subcategory: item.subcategory,
    layeringRole: role,
    formality,
    colors,
    neutrality,
    isNeutral: neutrality >= 0.5,
    warmth,
    pattern,
    material,
    properties,
    occasions: (item.occasion || []).map(o => String(o).toLowerCase()),
    seasons: (item.season || []).map(s => String(s).toLowerCase()),
    lastWornAt: toDate(item.last_worn_date),
    wearCount: Number(item.wear_count) || 0,
    derived,
  };
}

/** Partition features into outfit pools. */
export function partition(features: ItemFeatures[]) {
  return {
    tops: features.filter(f => f.slot === 'top'),
    bottoms: features.filter(f => f.slot === 'bottom'),
    outerwear: features.filter(f => f.slot === 'outerwear'),
    footwear: features.filter(f => f.slot === 'footwear'),
  };
}
