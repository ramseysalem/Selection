/**
 * Weather sub-score (all temperatures °F).
 *
 *   target W*(T)  = piecewise-linear target total warmth for apparent temperature T
 *   outfit W      = warmth(top) + warmth(bottom) + warmth(outerwear) + 0.25·warmth(footwear)
 *   thermal       = exp(−(W − W*)² / 2σ²), σ_under = 1.3 when W < W*, σ_over = 2.5 otherwise
 *   precipitation = Π material penalties × (no water-resistant outer layer ? 0.82 : 1) × snow footwear factor
 *   score         = thermal × precipitation
 *
 * No weather ⇒ not applicable (weight redistributed).
 */
import { clamp } from '../color';
import { WEATHER } from '../config';
import type { ItemFeatures, Outfit, ScorerResult } from '../types';
import { gaussian, outfitEntries, ScoringContext } from './context';

export function targetWarmth(apparentF: number): number {
  const pts = WEATHER.targetWarmth; // sorted by temperature descending
  if (apparentF >= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [t1, w1] = pts[i - 1];
    const [t2, w2] = pts[i];
    if (apparentF >= t2) return w2 + ((apparentF - t2) / (t1 - t2)) * (w1 - w2);
  }
  return pts[pts.length - 1][1];
}

export function outfitWarmth(o: Outfit): number {
  return (
    o.top.warmth +
    o.bottom.warmth +
    (o.outerwear?.warmth ?? 0) +
    (o.footwear ? WEATHER.footwearWarmthShare * o.footwear.warmth : 0)
  );
}

export function isWaterResistant(item: ItemFeatures): boolean {
  return (
    item.properties.some(p => WEATHER.waterproofProps.includes(p)) ||
    WEATHER.waterproofMaterials.some(m => item.material.includes(m))
  );
}

export function scoreWeather(o: Outfit, ctx: ScoringContext): ScorerResult {
  if (ctx.apparentF == null) return { score: 0.5, applicable: false, detail: {} };

  const target = targetWarmth(ctx.apparentF);
  const warmth = outfitWarmth(o);
  const diff = warmth - target;
  const thermal = gaussian(diff, diff < 0 ? WEATHER.sigmaUnder : WEATHER.sigmaOver);

  let precip = 1;
  const wetItems: string[] = [];
  let waterproofOuter = false;
  if (ctx.precipitation !== 'none') {
    for (const [slot, item] of outfitEntries(o)) {
      if (slot === 'top' && o.outerwear) continue; // covered by the outer layer
      if (WEATHER.wetBadMaterials.some(m => item.material.includes(m))) {
        precip *= WEATHER.wetBadPenalty;
        wetItems.push(item.name);
      } else if (item.material.includes('leather') && slot !== 'outerwear') {
        precip *= WEATHER.wetLeatherPenalty;
      }
    }
    waterproofOuter = !!o.outerwear && isWaterResistant(o.outerwear);
    if (!waterproofOuter) precip *= WEATHER.noWaterproofOuterFactor;

    if (ctx.precipitation === 'snow') {
      const sub = o.footwear?.subcategory;
      if (sub === 'boots') precip *= WEATHER.snowBootBonus;
      else if (sub === 'sandals' || sub === 'heels' || sub === 'flats') precip *= WEATHER.snowOpenShoeFactor;
      else precip *= WEATHER.snowNoBootFactor;
    }
  }

  return {
    score: clamp(thermal * precip),
    applicable: true,
    detail: {
      apparentF: ctx.apparentF,
      precipitation: ctx.precipitation,
      targetWarmth: target,
      outfitWarmth: warmth,
      thermal,
      precipFactor: precip,
      waterproofOuter,
      wetItems,
    },
  };
}
