/**
 * Color sub-score: palette-weighted CIELAB harmony across visually adjacent garments,
 * a busyness penalty for too many accent hues, and a favorite-color bonus.
 */
import { ciede2000, clamp, hexToLab, hueDistance, paletteScore, parseHex } from '../color';
import { COLOR } from '../config';
import type { Outfit, ScorerResult } from '../types';
import { outfitEntries, ScoringContext } from './context';

export function scoreColor(o: Outfit, ctx: ScoringContext): ScorerResult {
  const entries = outfitEntries(o);
  let total = 0;
  let wsum = 0;
  let primaryPair: { kind: string; a: string; b: string; score: number } | null = null;

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [sa, ia] = entries[i];
      const [sb, ib] = entries[j];
      const key = [sa, sb].sort().join('|');
      const w = COLOR.pairWeights[key] ?? 0;
      if (w === 0) continue;
      const r = paletteScore(ia.colors, ib.colors);
      total += w * r.score;
      wsum += w;
      if (key === 'bottom|top') primaryPair = { kind: r.kind, a: ia.colors[0].hex, b: ib.colors[0].hex, score: r.score };
    }
  }
  let score = wsum ? total / wsum : 0.5;

  // Busyness: count distinct accent hues (chromatic dominant colors) across garments.
  const accentHues: number[] = [];
  for (const [, item] of entries) {
    const c = item.colors[0];
    if (c.neutrality >= 0.5) continue;
    if (!accentHues.some(h => hueDistance(h, c.rybHue) < COLOR.accentHueClusterDeg)) accentHues.push(c.rybHue);
  }
  const extra = Math.max(0, accentHues.length - COLOR.maxAccentHues);
  if (extra > 0) score *= Math.pow(COLOR.extraAccentPenalty, extra);

  // Favorite colors: bonus when any garment's dominant color is close to a favorite.
  let favoriteHit: string | null = null;
  const favs = (ctx.preferences?.favoriteColors || []).map(parseHex).filter((h): h is string => !!h);
  if (favs.length) {
    const favLabs = favs.map(h => ({ h, lab: hexToLab(h) }));
    outer: for (const [, item] of entries) {
      for (const f of favLabs) {
        if (ciede2000(item.colors[0].lab, f.lab) < COLOR.favoriteDeltaE) {
          favoriteHit = f.h;
          break outer;
        }
      }
    }
    if (favoriteHit) score += COLOR.favoriteBonus;
  }

  return {
    score: clamp(score),
    applicable: true,
    detail: { primaryPair, accentHueCount: accentHues.length, favoriteHit },
  };
}
