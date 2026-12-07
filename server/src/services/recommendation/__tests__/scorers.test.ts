import { COLOR, WEIGHTS } from '../config';
import { extractFeatures } from '../features';
import { combine, computeSubScores } from '../scorers';
import { scoreColor } from '../scorers/color';
import { apparentTemperatureF, inferPrecipitation } from '../scorers/context';
import { scoreFormality } from '../scorers/formality';
import { itemFreshness, scoreFreshness } from '../scorers/freshness';
import { scoreOccasion } from '../scorers/occasion';
import { scorePattern } from '../scorers/pattern';
import { seasonCredit } from '../scorers/season';
import { scoreWeather, targetWarmth } from '../scorers/weather';
import { ctx, f, item, NOW } from './fixtures';

const tee = () => f({ category: 'tops', subcategory: 'tee_shirts', color_primary: '#FFFFFF', ai_formality_score: 3, warmth: 2 });
const jeans = () => f({ category: 'bottoms', subcategory: 'jeans', color_primary: '#1F2A44', ai_formality_score: 4, warmth: 3, material: 'denim' });
const shorts = () => f({ category: 'bottoms', subcategory: 'shorts', color_primary: '#C3B091', ai_formality_score: 3, warmth: 1 });
const coat = () => f({ category: 'outerwear', subcategory: 'coats', color_primary: '#1F2A44', ai_formality_score: 7, warmth: 4, material: 'wool' });

describe('config', () => {
  it('weights sum to 1', () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  });
  it('color pair-weight keys are sorted slot pairs (regression: top|bottom was never matched)', () => {
    for (const k of Object.keys(COLOR.pairWeights)) expect(k).toBe(k.split('|').sort().join('|'));
  });
});

describe('features', () => {
  it('derives missing warmth/formality/pattern from subcategory + material', () => {
    const x = f({ category: 'outerwear', subcategory: 'coats', name: 'Grey wool overcoat', material: 'wool', ai_formality_score: undefined, warmth: null, pattern: null });
    expect(x.slot).toBe('outerwear');
    expect(x.warmth).toBe(5); // coat 4 + wool 1
    expect(x.formality).toBe(7);
    expect(x.pattern).toBe('solid');
    expect(x.derived).toEqual(expect.arrayContaining(['warmth', 'formality', 'pattern']));
  });
  it('treats sweaters/hoodies/cardigans filed under outerwear as mid-layer tops', () => {
    expect(f({ category: 'outerwear', subcategory: 'sweaters' }).slot).toBe('top');
    expect(f({ category: 'outerwear', subcategory: 'blazers' }).slot).toBe('outerwear');
  });
  it('weights the AI palette (primary 0.65) and sums to 1', () => {
    const x = f({ category: 'tops', color_primary: '#FFFFFF', ai_color_palette: ['#FFFFFF', '#FF0000', '#0000FF'] });
    expect(x.colors.map(c => c.hex)).toEqual(['#FFFFFF', '#FF0000', '#0000FF']);
    expect(x.colors[0].weight).toBeCloseTo(0.65);
    expect(x.colors.reduce((s, c) => s + c.weight, 0)).toBeCloseTo(1);
  });
  it('infers pattern from the name when AI pattern is missing', () => {
    expect(f({ category: 'tops', name: 'Red plaid flannel' }).pattern).toBe('plaid');
  });
});

describe('weather (°F everywhere)', () => {
  it('target warmth is monotone decreasing in temperature', () => {
    let prev = Infinity;
    for (let t = -10; t <= 110; t += 5) {
      const w = targetWarmth(t);
      expect(w).toBeLessThanOrEqual(prev === Infinity ? Infinity : prev + 1e-9);
      prev = w;
    }
    expect(targetWarmth(95)).toBeLessThan(4);
    expect(targetWarmth(30)).toBeGreaterThan(10);
  });

  it('regression: 77°F is warm, not "cold" (legacy treated °F as °C)', () => {
    const c = ctx({ weather: { temperatureF: 77 } });
    expect(scoreWeather({ top: tee(), bottom: shorts() }, c).score).toBeGreaterThan(
      scoreWeather({ top: tee(), bottom: jeans(), outerwear: coat() }, c).score,
    );
  });

  it('cold: coat layering beats tee + jeans', () => {
    const c = ctx({ weather: { temperatureF: 35 } });
    expect(scoreWeather({ top: tee(), bottom: jeans(), outerwear: coat() }, c).score).toBeGreaterThan(
      scoreWeather({ top: tee(), bottom: jeans() }, c).score + 0.3,
    );
  });

  it('uses feels-like, else applies wind chill', () => {
    expect(apparentTemperatureF({ temperatureF: 40, feelsLikeF: 33 })).toBe(33);
    expect(apparentTemperatureF({ temperatureF: 40, windMph: 20 })).toBeLessThan(40);
    expect(apparentTemperatureF({ temperatureF: 70, windMph: 20 })).toBe(70);
  });

  it('rain: penalizes suede and rewards a waterproof shell', () => {
    const c = ctx({ weather: { temperatureF: 55, description: 'moderate rain' } });
    expect(inferPrecipitation({ temperatureF: 55, description: 'moderate rain' })).toBe('rain');
    const shell = f({ category: 'outerwear', subcategory: 'jackets', warmth: 3, material: 'nylon', ai_material_properties: ['waterproof'] });
    const suede = f({ category: 'outerwear', subcategory: 'jackets', warmth: 3, material: 'suede' });
    expect(scoreWeather({ top: tee(), bottom: jeans(), outerwear: shell }, c).score).toBeGreaterThan(
      scoreWeather({ top: tee(), bottom: jeans(), outerwear: suede }, c).score,
    );
  });

  it('is not applicable without weather', () => {
    expect(scoreWeather({ top: tee(), bottom: jeans() }, ctx()).applicable).toBe(false);
  });
});

describe('formality', () => {
  it('Gaussian on gaps: matched pieces beat a 5-point gap', () => {
    const blazer = f({ category: 'outerwear', subcategory: 'blazers', ai_formality_score: 8 });
    const trousers = f({ category: 'bottoms', subcategory: 'dress_pants', ai_formality_score: 8 });
    const sweats = f({ category: 'bottoms', subcategory: 'pants', ai_formality_score: 2 });
    const shirt = f({ category: 'tops', subcategory: 'button_ups', ai_formality_score: 7 });
    expect(scoreFormality({ top: shirt, bottom: trousers, outerwear: blazer }, ctx()).score).toBeGreaterThan(0.85);
    expect(scoreFormality({ top: shirt, bottom: sweats }, ctx()).score).toBeLessThan(0.15);
  });

  it('honors formality_preference', () => {
    const o = { top: tee(), bottom: jeans() };
    expect(scoreFormality(o, ctx({ preferences: { formality: 3.5 } })).score).toBeGreaterThan(
      scoreFormality(o, ctx({ preferences: { formality: 9 } })).score,
    );
  });
});

describe('occasion (counted once)', () => {
  it('scores formality interval + tags; neutral when no occasion', () => {
    const shirt = f({ category: 'tops', subcategory: 'button_ups', ai_formality_score: 7, occasion: ['business'] });
    const trousers = f({ category: 'bottoms', subcategory: 'dress_pants', ai_formality_score: 8, occasion: ['business'] });
    expect(scoreOccasion({ top: shirt, bottom: trousers }, ctx({ occasion: 'business' })).score).toBeCloseTo(1, 5);
    expect(scoreOccasion({ top: tee(), bottom: shorts() }, ctx({ occasion: 'business' })).score).toBeLessThan(0.3);
    expect(scoreOccasion({ top: tee(), bottom: jeans() }, ctx()).applicable).toBe(false);
  });

  it('formality sub-score does not depend on the occasion', () => {
    const o = { top: tee(), bottom: jeans() };
    expect(scoreFormality(o, ctx({ occasion: 'formal' })).score).toBe(scoreFormality(o, ctx({ occasion: 'casual' })).score);
  });
});

describe('season', () => {
  it('credits exact, adjacent, opposite', () => {
    const summer = f({ category: 'tops', season: ['summer'] });
    expect(seasonCredit(summer, 'summer')).toBe(1);
    expect(seasonCredit(summer, 'spring')).toBe(0.6);
    expect(seasonCredit(summer, 'winter')).toBe(0.2);
    expect(seasonCredit(f({ category: 'tops', season: ['all_seasons'] }), 'winter')).toBe(1);
  });
});

describe('color', () => {
  it('neutral pairing beats a loud clash; honors favorite colors', () => {
    const red = f({ category: 'tops', color_primary: '#FF0000' });
    const orange = f({ category: 'bottoms', color_primary: '#FFA500' });
    expect(scoreColor({ top: tee(), bottom: jeans() }, ctx()).score).toBeGreaterThan(scoreColor({ top: red, bottom: orange }, ctx()).score + 0.4);
    const o = { top: red, bottom: jeans() };
    expect(scoreColor(o, ctx({ preferences: { favoriteColors: ['#EE1111'] } })).score).toBeGreaterThan(scoreColor(o, ctx()).score);
  });
});

describe('pattern', () => {
  const plaid = () => f({ category: 'tops', pattern: 'plaid', color_primary: '#AA0000' });
  const floral = () => f({ category: 'bottoms', pattern: 'floral', color_primary: '#FF88AA' });
  it('one bold pattern + neutral solids is best; two bold clash', () => {
    expect(scorePattern({ top: plaid(), bottom: jeans() }).score).toBe(1);
    expect(scorePattern({ top: plaid(), bottom: floral() }).score).toBeLessThan(0.3);
    expect(scorePattern({ top: tee(), bottom: jeans() }).score).toBe(0.85);
  });
});

describe('freshness (soft, replaces 3-day hard filter)', () => {
  it('recovers smoothly with days since worn', () => {
    const c = ctx();
    const worn = (days: number) => extractFeatures(item({ category: 'tops', last_worn_date: new Date(NOW.getTime() - days * 864e5) }));
    expect(itemFreshness(worn(0), c)).toBeCloseTo(0, 5);
    expect(itemFreshness(worn(4), c)).toBeCloseTo(1 - Math.exp(-1), 5);
    expect(itemFreshness(worn(30), c)).toBeGreaterThan(0.99);
    expect(itemFreshness(tee(), c)).toBe(1); // never worn
  });
  it('mildly penalizes overuse relative to the wardrobe median', () => {
    const heavy = f({ category: 'tops', wear_count: 80 });
    const light = f({ category: 'tops', wear_count: 2 });
    const c = ctx({}, [heavy, light, tee(), jeans()]);
    expect(itemFreshness(heavy, c)).toBeLessThan(itemFreshness(light, c));
    expect(itemFreshness(heavy, c)).toBeGreaterThan(0.75);
    expect(scoreFreshness({ top: heavy, bottom: jeans() }, c).score).toBeGreaterThan(0.85);
  });
});

describe('combine', () => {
  it('renormalizes over applicable scorers and stays in [0, 1]', () => {
    const sub = computeSubScores({ top: tee(), bottom: jeans() }, ctx());
    const total = combine(sub);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(1);
    expect(sub.weather.applicable).toBe(false);
    expect(sub.occasion.applicable).toBe(false);
  });
});
