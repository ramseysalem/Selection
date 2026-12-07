/**
 * Color science for outfit matching.
 *
 *   hex → sRGB → linear RGB → CIE XYZ (D65) → CIELAB → LCh
 *
 * - CIEDE2000 (Sharma, Wu & Dalal 2005) for perceptual distance.
 * - Neutrality is computed from Lab coordinates (no hardcoded hex list).
 * - Harmony angles are measured on an RYB "artist's" wheel: CIELAB hue does not put
 *   the classic complementary pairs (blue/orange, red/green, yellow/purple) 180° apart,
 *   and fashion color theory is built on that wheel.
 */
import { COLOR } from './config';
import type { Lab, LCh, WeightedColor } from './types';

const DEG = Math.PI / 180;

export function clamp(x: number, lo = 0, hi = 1): number {
  return Math.min(hi, Math.max(lo, x));
}

export function smoothstep(x: number, edge0: number, edge1: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function logistic(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** Parse #RGB / #RRGGBB (with or without #). Returns null for anything else. */
export function parseHex(input: string | null | undefined): string | null {
  if (!input || typeof input !== 'string') return null;
  const hex = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return '#' + hex.toUpperCase();
  if (/^[0-9a-fA-F]{3}$/.test(hex)) return '#' + hex.split('').map(c => c + c).join('').toUpperCase();
  return null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = (parseHex(hex) ?? '#000000').slice(1);
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

/** sRGB companding inverse (IEC 61966-2-1). */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function rgbToXyz([r, g, b]: [number, number, number]): [number, number, number] {
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  return [
    0.4124564 * R + 0.3575761 * G + 0.1804375 * B,
    0.2126729 * R + 0.7151522 * G + 0.072175 * B,
    0.0193339 * R + 0.119192 * G + 0.9503041 * B,
  ];
}

const D65 = { X: 0.95047, Y: 1.0, Z: 1.08883 };
const EPS = Math.pow(6 / 29, 3);

function labF(t: number): number {
  return t > EPS ? Math.cbrt(t) : t / (3 * Math.pow(6 / 29, 2)) + 4 / 29;
}

export function xyzToLab([X, Y, Z]: [number, number, number]): Lab {
  const fx = labF(X / D65.X);
  const fy = labF(Y / D65.Y);
  const fz = labF(Z / D65.Z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

export function hexToLab(hex: string): Lab {
  return xyzToLab(rgbToXyz(hexToRgb(hex)));
}

export function labToLch({ L, a, b }: Lab): LCh {
  const C = Math.sqrt(a * a + b * b);
  let h = Math.atan2(b, a) / DEG;
  if (h < 0) h += 360;
  return { L, C, h };
}

/** HSV hue (degrees) of an sRGB color; 0 for greys. */
export function hsvHue(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

/** Piecewise-linear RGB-hue → RYB-hue map (Itten wheel anchors). */
const RGB_TO_RYB: Array<[number, number]> = [
  [0, 0],     // red
  [30, 60],   // orange
  [60, 120],  // yellow
  [120, 180], // green
  [240, 240], // blue
  [280, 300], // violet
  [360, 360],
];

export function rybHue(hex: string): number {
  const h = hsvHue(hex);
  for (let i = 1; i < RGB_TO_RYB.length; i++) {
    const [x0, y0] = RGB_TO_RYB[i - 1];
    const [x1, y1] = RGB_TO_RYB[i];
    if (h <= x1) return y0 + ((h - x0) / (x1 - x0)) * (y1 - y0);
  }
  return h;
}

/** Smallest absolute angle between two hues, in [0, 180]. */
export function hueDistance(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * CIEDE2000 color difference (kL = kC = kH = 1).
 * Implementation follows Sharma, Wu & Dalal (2005), "The CIEDE2000 Color-Difference Formula:
 * Implementation Notes, Supplementary Test Data, and Mathematical Observations".
 */
export function ciede2000(lab1: Lab, lab2: Lab): number {
  const { L: L1, a: a1, b: b1 } = lab1;
  const { L: L2, a: a2, b: b2 } = lab2;

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);

  const hp = (b: number, ap: number) => {
    if (b === 0 && ap === 0) return 0;
    const h = Math.atan2(b, ap) / DEG;
    return h < 0 ? h + 360 : h;
  };
  const h1p = hp(b1, a1p);
  const h2p = hp(b2, a2p);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  let dhp: number;
  if (C1p * C2p === 0) dhp = 0;
  else if (Math.abs(h2p - h1p) <= 180) dhp = h2p - h1p;
  else if (h2p - h1p > 180) dhp = h2p - h1p - 360;
  else dhp = h2p - h1p + 360;

  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * DEG);

  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;

  let hbarp: number;
  if (C1p * C2p === 0) hbarp = h1p + h2p;
  else if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
  else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2;
  else hbarp = (h1p + h2p - 360) / 2;

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * DEG) +
    0.24 * Math.cos(2 * hbarp * DEG) +
    0.32 * Math.cos((3 * hbarp + 6) * DEG) -
    0.2 * Math.cos((4 * hbarp - 63) * DEG);

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + Math.pow(25, 7)));
  const SL = 1 + (0.015 * Math.pow(Lbarp - 50, 2)) / Math.sqrt(20 + Math.pow(Lbarp - 50, 2));
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * DEG) * RC;

  const tL = dLp / SL;
  const tC = dCp / SC;
  const tH = dHp / SH;
  return Math.sqrt(tL * tL + tC * tC + tH * tH + RT * tC * tH);
}

/**
 * How neutral a color reads, 0..1. Four computed (not listed) routes to neutrality:
 *  1. low chroma (greys, white, black, off-whites)
 *  2. dark, with chroma allowance growing as L* falls (navy, charcoal, chocolate)
 *  3. warm earth tones (beige, camel, khaki, tan, brown)
 *  4. pale tints (cream, ivory, blush)
 */
export function neutralityFromLab(lab: Lab): number {
  const { L, C, h } = labToLch(lab);
  const s = COLOR.neutralSoftness;
  // 1. low chroma
  const low = logistic((COLOR.neutralChroma - C) / s);
  // 2. dark: allowed chroma rises as L* falls below darkL
  const darkness = L < COLOR.darkL ? smoothstep(COLOR.darkL - L, 0, 12) : 0;
  const darkLimit = COLOR.darkNeutralChroma + (COLOR.veryDarkNeutralChroma - COLOR.darkNeutralChroma) * darkness;
  const dark = L < COLOR.darkL ? logistic((darkLimit - C) / s) : 0;
  // 3. warm earth tones: darker browns tolerate more chroma than light tans
  const inEarthBand = h >= COLOR.earthHueMin && h <= COLOR.earthHueMax && L >= COLOR.earthMinL;
  const earthLimit =
    COLOR.earthNeutralChroma + (COLOR.earthDarkNeutralChroma - COLOR.earthNeutralChroma) * smoothstep(60 - L, 0, 15);
  const earth = inEarthBand ? logistic((earthLimit - C) / s) : 0;
  // 4. pale tints
  const pale = L > COLOR.paleL ? logistic((COLOR.paleNeutralChroma - C) / s) : 0;
  return clamp(Math.max(low, dark, earth, pale));
}

export function makeColor(hex: string, weight: number, neutralityFloor = 0): WeightedColor {
  const lab = hexToLab(hex);
  return {
    hex,
    lab,
    lch: labToLch(lab),
    weight,
    neutrality: Math.max(neutralityFloor, neutralityFromLab(lab)),
    rybHue: rybHue(hex),
  };
}

export type ColorWithHue = WeightedColor;

export interface PairColorResult {
  score: number;
  kind: string; // neutral | monochrome | analogous | triadic | complementary | clash
  deltaE: number;
}

/** Harmony of two single colors, 0..1. */
export function pairColorScore(c1: ColorWithHue, c2: ColorWithHue): PairColorResult {
  const dE = ciede2000(c1.lab, c2.lab);
  const dL = Math.abs(c1.lab.L - c2.lab.L);
  const n = Math.max(c1.neutrality, c2.neutrality);

  const neutralScore = COLOR.neutralBase + COLOR.neutralContrastBonus * smoothstep(dL, 5, 45);

  const dh = hueDistance(c1.rybHue, c2.rybHue);

  let bestBump = 0;
  let bestName = 'clash';
  for (const hm of COLOR.harmonies) {
    let bump = hm.amp * Math.exp(-Math.pow(dh - hm.mu, 2) / (2 * hm.sigma * hm.sigma));
    if (hm.name === 'monochrome') {
      // Same hue only works with lightness contrast (light blue + navy, not navy + navy).
      bump *= 0.45 + 0.55 * smoothstep(dL, COLOR.monoContrastLowL, COLOR.monoContrastHighL);
    }
    if (bump > bestBump) {
      bestBump = bump;
      bestName = hm.name;
    }
  }
  let chromatic = COLOR.chromaticFloor + (1 - COLOR.chromaticFloor) * bestBump;
  const minC = Math.min(c1.lch.C, c2.lch.C);
  if (minC > COLOR.loudChroma && bestBump < 0.5) {
    // Two loud, non-harmonious colors compete; scale the penalty by how far from harmony they are.
    chromatic *= Math.pow(COLOR.loudClashPenalty, (0.5 - bestBump) / 0.5);
  }
  if (bestBump < 0.25) bestName = 'clash';

  const score = clamp(n * neutralScore + (1 - n) * chromatic);
  return { score, kind: n >= 0.5 ? 'neutral' : bestName, deltaE: dE };
}

/** Palette-weighted harmony between two garments. */
export function paletteScore(p1: ColorWithHue[], p2: ColorWithHue[]): PairColorResult {
  let total = 0;
  let wsum = 0;
  let dominant: PairColorResult | null = null;
  let dominantW = -1;
  for (const a of p1) {
    for (const b of p2) {
      const r = pairColorScore(a, b);
      const w = a.weight * b.weight;
      total += w * r.score;
      wsum += w;
      if (w > dominantW) {
        dominantW = w;
        dominant = r;
      }
    }
  }
  if (wsum === 0 || !dominant) return { score: 0.5, kind: 'unknown', deltaE: 0 };
  return { score: total / wsum, kind: dominant.kind, deltaE: dominant.deltaE };
}

const NAMED_COLORS: Array<[string, string]> = [
  ['black', '#000000'], ['white', '#FFFFFF'], ['off-white', '#F5F5F0'], ['cream', '#F5F0DC'],
  ['light grey', '#D3D3D3'], ['grey', '#808080'], ['charcoal', '#36454F'], ['navy', '#1F2A44'],
  ['royal blue', '#4169E1'], ['light blue', '#ADD8E6'], ['denim blue', '#3B5B8C'], ['teal', '#008080'],
  ['green', '#2E8B57'], ['olive', '#556B2F'], ['forest green', '#228B22'], ['mint', '#98FF98'],
  ['yellow', '#FFD700'], ['mustard', '#D4A017'], ['orange', '#FF8C00'], ['rust', '#B7410E'],
  ['red', '#D0021B'], ['burgundy', '#800020'], ['pink', '#FFB6C1'], ['hot pink', '#FF1493'],
  ['purple', '#6A0DAD'], ['lavender', '#C8A2C8'], ['brown', '#6F4E37'], ['tan', '#D2B48C'],
  ['camel', '#C19A6B'], ['beige', '#E8DCC4'], ['khaki', '#C3B091'],
];
const NAMED_LABS = NAMED_COLORS.map(([name, hex]) => ({ name, lab: hexToLab(hex) }));

/** Nearest human color name by ΔE00 (for explanations only). */
export function colorName(hexOrLab: string | Lab): string {
  const lab = typeof hexOrLab === 'string' ? hexToLab(hexOrLab) : hexOrLab;
  let best = NAMED_LABS[0];
  let bestD = Infinity;
  for (const c of NAMED_LABS) {
    const d = ciede2000(lab, c.lab);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best.name;
}
