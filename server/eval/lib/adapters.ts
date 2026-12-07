/**
 * Uniform adapters over the legacy matcher and engine v2 for the eval.
 */
import { hybridOutfitMatcher } from '../../src/services/recommendation/legacy/hybridOutfitMatcher';
import { rankOutfits, recommend, SlotItems } from '../../src/services/recommendation/engine';
import type { WardrobeItem } from '../../src/models/WardrobeItemPG';
import { EVAL_NOW, GoldenCandidate, Scenario, scenarioWeather, Wardrobe } from './fixtures';

export interface GeneratedOutfit {
  top: string;
  bottom: string;
  outerwear?: string;
  footwear?: string;
}

export interface EngineAdapter {
  name: string;
  /** Returns candidate indices, best first. */
  rankPool(candidates: GoldenCandidate[], wardrobe: Wardrobe, scenario: Scenario): number[];
  generate(items: WardrobeItem[], scenario: Scenario, seed: string): GeneratedOutfit[];
}

/** The legacy matcher logs every call; mute it during eval. */
function quiet<T>(fn: () => T): T {
  const log = console.log;
  console.log = () => undefined;
  try {
    return fn();
  } finally {
    console.log = log;
  }
}

function legacyContext(s: Scenario) {
  // Faithful to production: the route passed weatherService's °F straight into the matcher,
  // whose thresholds assume °C (the unit-mismatch bug v2 fixes).
  return {
    occasion: s.occasion,
    weather: s.weather ? { temperature: s.weather.temperature_f, description: s.weather.description } : undefined,
  };
}

export const legacyAdapter: EngineAdapter = {
  name: 'legacy',
  rankPool(candidates, wardrobe, scenario) {
    const byId = new Map(wardrobe.items.map(i => [i.id, i]));
    const ctx = legacyContext(scenario);
    const scores = quiet(() =>
      candidates.map(c => (hybridOutfitMatcher as any).evaluateOutfitCombination(byId.get(c.items.top), byId.get(c.items.bottom), ctx).confidence as number),
    );
    return scores.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.i);
  },
  generate(items, scenario) {
    const recs = quiet(() => hybridOutfitMatcher.generateRecommendations(items, legacyContext(scenario)));
    return recs.map(r => ({ top: r.top.id, bottom: r.bottom.id }));
  },
};

export function v2Request(scenario: Scenario, seed: string) {
  return { occasion: scenario.occasion, weather: scenarioWeather(scenario), seed, now: EVAL_NOW };
}

export const v2Adapter: EngineAdapter = {
  name: 'v2',
  rankPool(candidates, wardrobe, scenario) {
    const byId = new Map(wardrobe.items.map(i => [i.id, i]));
    const outfits: SlotItems[] = candidates.map(c => ({
      top: byId.get(c.items.top),
      bottom: byId.get(c.items.bottom),
      outerwear: c.items.outerwear ? byId.get(c.items.outerwear) : undefined,
      footwear: c.items.footwear ? byId.get(c.items.footwear) : undefined,
    }));
    return rankOutfits(outfits, wardrobe.items, v2Request(scenario, 'rank'));
  },
  generate(items, scenario, seed) {
    const r = recommend(items, v2Request(scenario, seed));
    return r.recommendations.map(rec => ({
      top: rec.items.top!.id,
      bottom: rec.items.bottom!.id,
      outerwear: rec.items.outerwear?.id,
      footwear: rec.items.footwear?.id,
    }));
  },
};
