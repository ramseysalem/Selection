import {
  ciede2000,
  colorName,
  hexToLab,
  hueDistance,
  makeColor,
  neutralityFromLab,
  pairColorScore,
  parseHex,
  rybHue,
} from '../color';

describe('CIEDE2000 — Sharma, Wu & Dalal (2005) reference data', () => {
  // [L1, a1, b1, L2, a2, b2, ΔE00] — pairs from Table 1 of the paper
  const pairs: number[][] = [
    [50.0, 2.6772, -79.7751, 50.0, 0.0, -82.7485, 2.0425],
    [50.0, 3.1571, -77.2803, 50.0, 0.0, -82.7485, 2.8615],
    [50.0, 2.8361, -74.02, 50.0, 0.0, -82.7485, 3.4412],
    [50.0, -1.3802, -84.2814, 50.0, 0.0, -82.7485, 1.0],
    [50.0, 0.0, 0.0, 50.0, -1.0, 2.0, 2.3669],
    [50.0, 2.49, -0.001, 50.0, -2.49, 0.0009, 7.1792],
    [50.0, 2.49, -0.001, 50.0, -2.49, 0.0011, 7.2195],
    [50.0, -0.001, 2.49, 50.0, 0.0009, -2.49, 4.8045],
    [50.0, 2.5, 0.0, 50.0, 0.0, -2.5, 4.3065],
    [50.0, 2.5, 0.0, 73.0, 25.0, -18.0, 27.1492],
    [50.0, 2.5, 0.0, 61.0, -5.0, 29.0, 22.8977],
    [50.0, 2.5, 0.0, 56.0, -27.0, -3.0, 31.903],
    [50.0, 2.5, 0.0, 58.0, 24.0, 15.0, 19.4535],
    [50.0, 2.5, 0.0, 50.0, 3.1736, 0.5854, 1.0],
    [50.0, 2.5, 0.0, 50.0, 3.2972, 0.0, 1.0],
    [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
    [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.263],
    [61.2901, 3.7196, -5.3901, 61.4292, 2.248, -4.962, 1.8731],
    [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
    [22.7233, 20.0904, -46.694, 23.0331, 14.973, -42.5619, 2.0373],
  ];

  it.each(pairs)('pair (%f,%f,%f) vs (%f,%f,%f) = %f', (L1, a1, b1, L2, a2, b2, expected) => {
    expect(ciede2000({ L: L1, a: a1, b: b1 }, { L: L2, a: a2, b: b2 })).toBeCloseTo(expected, 4);
  });

  it('is symmetric and zero for identical colors', () => {
    const a = { L: 40, a: 10, b: -20 };
    const b = { L: 55, a: -5, b: 12 };
    expect(ciede2000(a, b)).toBeCloseTo(ciede2000(b, a), 10);
    expect(ciede2000(a, a)).toBe(0);
  });
});

describe('sRGB → CIELAB', () => {
  it('maps white, black and mid grey correctly (D65)', () => {
    const w = hexToLab('#FFFFFF');
    expect(w.L).toBeCloseTo(100, 2);
    expect(Math.abs(w.a)).toBeLessThan(0.01);
    expect(Math.abs(w.b)).toBeLessThan(0.01);
    expect(hexToLab('#000000').L).toBeCloseTo(0, 5);
    expect(hexToLab('#808080').L).toBeCloseTo(53.585, 2);
  });

  it('maps pure red to the published Lab value', () => {
    const r = hexToLab('#FF0000');
    expect(r.L).toBeCloseTo(53.24, 1);
    expect(r.a).toBeCloseTo(80.09, 1);
    expect(r.b).toBeCloseTo(67.2, 1);
  });

  it('parses hex forms and rejects junk', () => {
    expect(parseHex('fff')).toBe('#FFFFFF');
    expect(parseHex('#1f2a44')).toBe('#1F2A44');
    expect(parseHex('navy')).toBeNull();
    expect(parseHex(undefined)).toBeNull();
  });
});

describe('neutrality (computed, not a hex list)', () => {
  it.each(['#FFFFFF', '#000000', '#808080', '#1F2A44', '#000080', '#36454F', '#C3B091', '#C19A6B', '#F5F5DC', '#8B4513'])(
    '%s reads as neutral',
    hex => expect(neutralityFromLab(hexToLab(hex))).toBeGreaterThan(0.5),
  );
  it.each(['#FF0000', '#4169E1', '#008000', '#FFD700', '#800080', '#800020', '#FF1493'])('%s reads as chromatic', hex =>
    expect(neutralityFromLab(hexToLab(hex))).toBeLessThan(0.5),
  );
  it('treats denim as neutral via the material floor', () => {
    expect(makeColor('#3B5B8C', 1).neutrality).toBeLessThan(0.5);
    expect(makeColor('#3B5B8C', 1, 0.85).neutrality).toBe(0.85);
  });
});

describe('harmony', () => {
  const s = (a: string, b: string) => pairColorScore(makeColor(a, 1), makeColor(b, 1));

  it('uses an RYB wheel so classic complements sit ~180° apart', () => {
    expect(hueDistance(rybHue('#0000FF'), rybHue('#FF8000'))).toBeGreaterThan(170);
    expect(hueDistance(rybHue('#FF0000'), rybHue('#00FF00'))).toBeGreaterThan(170);
    expect(hueDistance(350, 10)).toBe(20);
  });

  it('neutrals pair with everything; contrast helps', () => {
    expect(s('#1F2A44', '#FFFFFF').score).toBeGreaterThan(0.9);
    expect(s('#FFFFFF', '#FF0000').score).toBeGreaterThan(0.8);
    expect(s('#000000', '#000000').score).toBeLessThan(s('#1F2A44', '#FFFFFF').score);
  });

  it('complementary beats near-miss clash', () => {
    const comp = s('#D0021B', '#008000').score;
    const clash = s('#FF0000', '#FFA500').score;
    expect(comp).toBeGreaterThan(0.7);
    expect(clash).toBeLessThan(0.4);
  });

  it('monochrome needs lightness contrast', () => {
    expect(s('#ADD8E6', '#4169E1').score).toBeGreaterThan(s('#4169E1', '#4169E1').score);
  });

  it('names colors for explanations', () => {
    expect(colorName('#1F2A44')).toBe('navy');
    expect(colorName('#FFFFFF')).toBe('white');
  });
});
