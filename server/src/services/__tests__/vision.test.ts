import { aiVisionService, analysisToItemUpdate, CLOTHING_SCHEMA, normalizeAnalysis, toVisionError, VisionError } from '../aiVisionService';
import { normalizeWeather } from '../recommendationService';

describe('vision service (no network)', () => {
  it('refuses to run without an API key (tests never reach OpenAI)', async () => {
    expect(process.env.OPENAI_API_KEY).toBe('');
    await expect(aiVisionService.analyzeClothingImage(Buffer.from('x'), 'image/jpeg')).rejects.toBeInstanceOf(VisionError);
  });

  it('strict schema requires every property and forbids extras', () => {
    const s = CLOTHING_SCHEMA.schema;
    expect(s.additionalProperties).toBe(false);
    expect([...s.required].sort()).toEqual(Object.keys(s.properties).sort());
    expect(s.properties.category.enum).toContain('bottoms');
    expect(s.properties.pattern.enum).toEqual(['solid', 'striped', 'plaid', 'graphic', 'floral', 'other']);
  });

  it('normalizes a well-formed structured response', () => {
    const a = normalizeAnalysis({
      category: 'bottoms', subcategory: 'jeans', color_primary: '#1f2a44', color_secondary: null, color_palette: ['#1F2A44', '#FFFFFF'],
      material: 'Denim', formality: 'casual', formality_score: 4, season: ['fall', 'winter'], occasion: ['casual'],
      warmth: 3, pattern: 'solid', layering_role: 'base', material_properties: ['durable'], description: 'Dark jeans', confidence: 0.9,
    });
    expect(a.color_primary).toBe('#1F2A44');
    expect(a.color_palette).toEqual(['#1F2A44', '#FFFFFF']);
    expect(a.material).toBe('denim');
    expect(a.formality_score).toBe(4);
    expect(a.warmth).toBe(3);
  });

  it('fallback mapping layer repairs free-text / out-of-range values', () => {
    const a = normalizeAnalysis({
      category: 'TOPS', subcategory: 't-shirt', color_primary: 'navy', formality: 'business', formality_score: 42,
      season: ['Summer', 'monsoon'], occasion: ['work', 'gym', 'nope'], warmth: 9, pattern: 'polka', layering_role: 'x',
      material_properties: ['warm', 'magic'], confidence: 7,
    });
    expect(a.category).toBe('tops');
    expect(a.subcategory).toBe('tee_shirts');
    expect(a.color_primary).toBe('#1F2A44');
    expect(a.formality_score).toBe(10);
    expect(a.season).toEqual(['summer']);
    expect(a.occasion).toEqual(['business', 'athletic']);
    expect(a.warmth).toBe(5);
    expect(a.pattern).toBe('solid');
    expect(a.layering_role).toBe('base');
    expect(a.material_properties).toEqual(['warm']);
    expect(a.confidence).toBe(1);
  });

  it('maps analysis to DB columns; user category wins; numeric formality kept', () => {
    const a = normalizeAnalysis({ category: 'tops', subcategory: 'sweaters', formality: 'casual', formality_score: 5, warmth: 3 });
    const u = analysisToItemUpdate(a, 'outerwear');
    expect(u.category).toBe('outerwear');
    expect(u.ai_formality_score).toBe(5);
    expect(u.layering_role).toBe('mid');
    expect(u.ai_analyzed).toBe(true);
  });

  it('classifies OpenAI errors for retry', () => {
    expect(toVisionError({ status: 429, message: 'Rate limit reached', headers: { 'retry-after': '2' } })).toMatchObject({ retryable: true, retryAfterMs: 2000 });
    expect(toVisionError({ status: 429, message: 'You exceeded your current quota' }).retryable).toBe(false);
    expect(toVisionError({ status: 503 }).retryable).toBe(true);
    expect(toVisionError({ status: 400, message: 'bad image' }).retryable).toBe(false);
    expect(toVisionError(new Error('ECONNRESET')).retryable).toBe(true);
  });
});

describe('weather normalization (units)', () => {
  it('treats unit-less temperatures as °F and converts °C explicitly', () => {
    expect(normalizeWeather({ temperature: 45, description: 'rain' })).toMatchObject({ temperatureF: 45 });
    expect(normalizeWeather({ temperature: 10, feels_like: 5, unit: 'C' })).toMatchObject({ temperatureF: 50, feelsLikeF: 41 });
    expect(normalizeWeather({ temperature_f: 70, feelsLike: 68 })).toMatchObject({ temperatureF: 70, feelsLikeF: 68 });
    expect(normalizeWeather(null)).toBeUndefined();
    expect(normalizeWeather({ description: 'sunny' })).toBeUndefined();
  });
});
