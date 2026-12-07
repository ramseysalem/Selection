/**
 * Independent outfit checker implementing the HARD rules and weather/occasion rules of
 * eval/fixtures/LABELING_RULES.md. Deliberately does NOT import engine code, so legacy and v2 are
 * judged by the same yardstick. Missing AI attributes are estimated from subcategory with a small
 * table of its own (independent of the engine's fallbacks).
 */
import type { FixtureItem, Scenario } from './fixtures';

const FORMALITY_EST: Record<string, number> = {
  tee_shirts: 3, button_ups: 6, polo_shirts: 5, tank_tops: 2, sweatshirts: 3, blouses: 6,
  jeans: 4, pants: 5, shorts: 3, skirts: 5, leggings: 2, dress_pants: 8,
  coats: 7, jackets: 5, blazers: 8, hoodies: 3, sweaters: 5, cardigans: 5,
  sneakers: 3, dress_shoes: 8, boots: 5, sandals: 2, heels: 8, flats: 6,
};
const WARMTH_EST: Record<string, number> = {
  tank_tops: 1, tee_shirts: 2, polo_shirts: 2, button_ups: 2, blouses: 2, sweatshirts: 3,
  shorts: 1, skirts: 2, leggings: 2, pants: 2, dress_pants: 2, jeans: 3,
  sweaters: 3, cardigans: 3, hoodies: 3, blazers: 3, jackets: 3, coats: 4,
  sandals: 1, sneakers: 2, flats: 2, heels: 2, dress_shoes: 2, boots: 4,
};

export const OCCASION_RANGE: Record<string, [number, number]> = {
  athletic: [1, 2], casual: [2, 5], smart_casual: [4, 7], date: [4, 8], party: [4, 8], business: [6, 9], formal: [8, 10],
};

export const formalityOf = (i: FixtureItem) => i.ai_formality_score ?? FORMALITY_EST[i.subcategory] ?? 5;
export const warmthOf = (i: FixtureItem) => i.warmth ?? WARMTH_EST[i.subcategory] ?? 2;

export interface CheckOutfit {
  top: FixtureItem;
  bottom: FixtureItem;
  outerwear?: FixtureItem;
  footwear?: FixtureItem;
}

const items = (o: CheckOutfit) => [o.top, o.bottom, o.outerwear, o.footwear].filter(Boolean) as FixtureItem[];
const tempOf = (s: Scenario) => (s.weather ? s.weather.feels_like_f ?? s.weather.temperature_f : null);
const isCoat = (i?: FixtureItem) => !!i && (i.subcategory === 'coats' || i.subcategory === 'jackets');
const isWaterproof = (i?: FixtureItem) =>
  !!i && (i.ai_material_properties.some(p => p === 'waterproof' || p === 'water_resistant') || /gore-?tex|nylon|waxed|rubber/.test(i.material));
const isHeavy = (i: FixtureItem) => warmthOf(i) >= 4 || /down|fleece/.test(i.material) || (warmthOf(i) >= 3 && /wool|cashmere/.test(i.material));
const isAthletic = (i: FixtureItem) =>
  i.subcategory === 'tank_tops' || i.subcategory === 'leggings' || (i.occasion.length > 0 && i.occasion.every(o => o === 'athletic'));

export function meanFormality(o: CheckOutfit): number {
  const f = items(o).map(formalityOf);
  return f.reduce((a, b) => a + b, 0) / f.length;
}

/** HARD-rule violations (any ⇒ grade 0 in the rulebook). */
export function hardViolations(o: CheckOutfit, s: Scenario): string[] {
  const v: string[] = [];
  const f = items(o).map(formalityOf);
  if (Math.max(...f) - Math.min(...f) >= 5) v.push('R5_spread');
  const range = OCCASION_RANGE[s.occasion];
  if (range) {
    const m = meanFormality(o);
    const d = m < range[0] ? range[0] - m : m > range[1] ? m - range[1] : 0;
    if (d > 1.5) v.push('R6_occasion_formality');
  }
  const t = tempOf(s);
  if (t != null) {
    if (t >= 80 && items(o).some(isHeavy)) v.push('R7_heavy_in_heat');
    if (t < 60 && items(o).some(i => ['shorts', 'sandals', 'tank_tops'].includes(i.subcategory))) v.push('R8_cold_exposed');
    if (t < 35 && !isCoat(o.outerwear)) v.push('R9_no_coat');
  }
  if ((s.occasion === 'business' || s.occasion === 'formal') && items(o).some(i => isAthletic(i) || i.subcategory === 'shorts')) {
    v.push('R12_athletic_or_shorts');
  }
  return v;
}

/** Weather-appropriate = none of R7–R10 fire (hard or soft). null when the scenario has no weather. */
export function weatherAppropriate(o: CheckOutfit, s: Scenario): boolean | null {
  const t = tempOf(s);
  if (t == null || !s.weather) return null;
  const all = items(o);
  if (t >= 80 && (all.some(isHeavy) || o.outerwear)) return false;
  if (t >= 72 && t < 80 && all.some(i => warmthOf(i) >= 4)) return false;
  if (t < 60 && all.some(i => ['shorts', 'sandals', 'tank_tops'].includes(i.subcategory))) return false;
  if (t < 50 && !isCoat(o.outerwear)) return false;
  if (t < 40 && o.outerwear && warmthOf(o.outerwear) < 4) return false;
  const wet = s.weather.precipitation !== 'none';
  if (wet) {
    if (all.some(i => /suede|canvas/.test(i.material))) return false;
    if (t < 70 && (!o.outerwear || !isWaterproof(o.outerwear))) return false;
    if (s.weather.precipitation === 'snow' && o.footwear?.subcategory !== 'boots') return false;
  }
  return true;
}

/** Occasion/formality fit = mean formality inside the occasion range, spread ≤ 3, no athletic/shorts at business/formal. */
export function occasionFit(o: CheckOutfit, s: Scenario): boolean {
  const range = OCCASION_RANGE[s.occasion];
  const f = items(o).map(formalityOf);
  if (Math.max(...f) - Math.min(...f) > 3) return false;
  if (range) {
    const m = meanFormality(o);
    if (m < range[0] || m > range[1]) return false;
  }
  if ((s.occasion === 'business' || s.occasion === 'formal') && items(o).some(i => isAthletic(i) || i.subcategory === 'shorts')) return false;
  return true;
}
