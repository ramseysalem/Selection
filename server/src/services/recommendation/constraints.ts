/**
 * Hard constraints: filters, not scores. Every rejection records the rule that fired so
 * the eval can report rejection counts per rule and violation rates.
 */
import { ciede2000, hexToLab, parseHex } from './color';
import { COLOR, CONSTRAINTS, OCCASION_FORMALITY } from './config';
import type { ScoringContext } from './scorers/context';
import { outfitEntries } from './scorers/context';
import type { ConstraintViolation, ItemFeatures, Outfit } from './types';

export const RULES = {
  COLD_EXPOSED: 'C1_cold_exposed',
  HEAVY_IN_HEAT: 'C2_heavy_item_in_heat',
  ATHLETIC_AT_DRESSY: 'C3_athletic_at_business_or_formal',
  DRESSY_AT_GYM: 'C4_dressy_at_athletic',
  AVOID_COLOR: 'C5_avoid_color',
  OUTER_AS_TOP: 'C6_outer_layer_as_top',
  FORMALITY_GAP: 'C7_formality_gap',
  SHORTS_AT_DRESSY: 'C8_shorts_at_business_or_formal',
  OCCASION_FORMALITY: 'C9_formality_far_from_occasion',
  NO_COAT_IN_COLD: 'C10_no_coat_in_cold',
} as const;

const EXPOSED_SUBCATEGORIES = new Set(['shorts', 'sandals', 'tank_tops']);
const DRESSY_OCCASIONS = new Set(['business', 'formal']);

export function isAthleticItem(item: ItemFeatures): boolean {
  return (
    item.formality <= CONSTRAINTS.athleticMaxFormality ||
    item.subcategory === 'tank_tops' ||
    item.subcategory === 'leggings' ||
    (item.occasions.length > 0 && item.occasions.every(o => o === 'athletic'))
  );
}

export function isHeavyItem(item: ItemFeatures): boolean {
  return (
    item.warmth >= 4 ||
    /down|fleece/.test(item.material) ||
    (item.warmth >= 3 && /wool|cashmere/.test(item.material))
  );
}

export function plainMeanFormality(o: Outfit): number {
  const items = outfitEntries(o).map(([, i]) => i.formality);
  return items.reduce((a, b) => a + b, 0) / items.length;
}

/** Item-level rules; applied once per item before enumeration (cheap pruning). */
export function itemViolations(item: ItemFeatures, ctx: ScoringContext, avoidLabs = avoidColorLabs(ctx)): ConstraintViolation[] {
  const v: ConstraintViolation[] = [];
  const t = ctx.apparentF;
  if (t != null && t < CONSTRAINTS.minTempForShorts && item.subcategory && EXPOSED_SUBCATEGORIES.has(item.subcategory)) {
    v.push({ rule: RULES.COLD_EXPOSED, message: `${item.name} is too exposed for ${Math.round(t)}°F` });
  }
  if (t != null && t >= CONSTRAINTS.maxTempForHeavy && isHeavyItem(item)) {
    v.push({ rule: RULES.HEAVY_IN_HEAT, message: `${item.name} is too heavy for ${Math.round(t)}°F` });
  }
  if (ctx.occasion && DRESSY_OCCASIONS.has(ctx.occasion) && isAthleticItem(item)) {
    v.push({ rule: RULES.ATHLETIC_AT_DRESSY, message: `${item.name} is athletic wear` });
  }
  if (ctx.occasion && DRESSY_OCCASIONS.has(ctx.occasion) && item.subcategory === 'shorts') {
    v.push({ rule: RULES.SHORTS_AT_DRESSY, message: `shorts are not ${ctx.occasion} wear` });
  }
  if (ctx.occasion === 'athletic' && item.slot !== 'outerwear' && item.formality >= CONSTRAINTS.athleticOccasionMaxItemFormality) {
    v.push({ rule: RULES.DRESSY_AT_GYM, message: `${item.name} is too dressy for athletic` });
  }
  for (const a of avoidLabs) {
    if (ciede2000(item.colors[0].lab, a.lab) < COLOR.avoidDeltaE) {
      v.push({ rule: RULES.AVOID_COLOR, message: `${item.name} is close to avoided color ${a.hex}` });
      break;
    }
  }
  return v;
}

/**
 * Outfit-level rules (combinations). Item-level rules are re-checked so this alone is a complete validator.
 * `partial` = the outfit may still gain an outer layer (skip the "no coat" rule).
 */
export function outfitViolations(o: Outfit, ctx: ScoringContext, opts: { partial?: boolean; coatAvailable?: boolean } = {}): ConstraintViolation[] {
  const avoid = avoidColorLabs(ctx);
  const v: ConstraintViolation[] = [];
  for (const [, item] of outfitEntries(o)) v.push(...itemViolations(item, ctx, avoid));
  if (o.top.layeringRole === 'outer' || o.top.slot === 'outerwear') {
    v.push({ rule: RULES.OUTER_AS_TOP, message: `${o.top.name} is an outer layer, not a top` });
  }
  const f = outfitEntries(o).map(([, i]) => i.formality);
  const spread = Math.max(...f) - Math.min(...f);
  if (spread >= CONSTRAINTS.maxFormalitySpread) {
    v.push({ rule: RULES.FORMALITY_GAP, message: `formality spread of ${spread} points` });
  }
  if (ctx.occasion) {
    const [lo, hi] = OCCASION_FORMALITY[ctx.occasion];
    const mean = plainMeanFormality(o);
    const d = mean < lo ? lo - mean : mean > hi ? mean - hi : 0;
    if (d > CONSTRAINTS.maxOccasionDistance) {
      v.push({ rule: RULES.OCCASION_FORMALITY, message: `formality ${mean.toFixed(1)} is far from ${ctx.occasion}` });
    }
  }
  if (
    !opts.partial &&
    opts.coatAvailable !== false &&
    ctx.apparentF != null &&
    ctx.apparentF < CONSTRAINTS.coatRequiredBelowF &&
    !(o.outerwear && o.outerwear.subcategory !== 'blazers')
  ) {
    v.push({ rule: RULES.NO_COAT_IN_COLD, message: `a coat or jacket is needed at ${Math.round(ctx.apparentF)}°F` });
  }
  return v;
}

export function avoidColorLabs(ctx: ScoringContext) {
  return (ctx.preferences?.avoidColors || [])
    .map(parseHex)
    .filter((h): h is string => !!h)
    .map(hex => ({ hex, lab: hexToLab(hex) }));
}
