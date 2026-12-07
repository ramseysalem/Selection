/**
 * Every tunable number in the engine lives here, with its reasoning.
 * Tuning is done ONLY against the "tune" split of server/eval/fixtures/golden.json.
 */
import type { EngineOccasion, ScorerName } from './types';

export const ENGINE_VERSION = 'v2.0.0';

/** Sub-score weights. Must sum to 1 (asserted in tests). Inapplicable scorers are dropped and the rest renormalized. */
export const WEIGHTS: Record<ScorerName, number> = {
  color: 0.24,
  formality: 0.16,
  weather: 0.22,
  occasion: 0.16,
  season: 0.04,
  pattern: 0.08,
  freshness: 0.10,
};

export const COLOR = {
  /** Lab chroma below which a color reads as neutral (grey/white/black/beige). */
  neutralChroma: 12,
  /** Softness (in chroma units) of the neutral threshold's logistic ramp. */
  neutralSoftness: 3,
  /**
   * Dark colors (navy, charcoal, chocolate) read as neutral when L* < darkL. The allowed chroma grows as the
   * color darkens: darkNeutralChroma at L* = darkL, up to veryDarkNeutralChroma at L* ≤ darkL − 12
   * (so pure #000080 navy counts, while a mid-dark burgundy does not).
   */
  darkL: 25,
  darkNeutralChroma: 30,
  veryDarkNeutralChroma: 90,
  /** Warm earth tones (beige/camel/khaki/tan/brown) read as neutral below a chroma limit in this hue band. */
  earthHueMin: 40,
  earthHueMax: 110,
  earthMinL: 22,
  /** Chroma limit for light earth tones (L* ≥ 60); darker browns are allowed up to earthDarkNeutralChroma. */
  earthNeutralChroma: 34,
  earthDarkNeutralChroma: 52,
  /** Pale tints (cream, ivory, blush, pale beige) read as neutral below this chroma when L* > paleL. */
  paleL: 85,
  paleNeutralChroma: 20,
  /** Denim behaves as a neutral in fashion regardless of its measured blue chroma. */
  denimNeutrality: 0.85,
  /** Hue-difference harmony bumps: center (deg), width sigma (deg), amplitude. */
  harmonies: [
    { name: 'monochrome', mu: 0, sigma: 18, amp: 0.92 },
    { name: 'analogous', mu: 30, sigma: 14, amp: 0.88 },
    { name: 'triadic', mu: 120, sigma: 14, amp: 0.74 },
    { name: 'complementary', mu: 180, sigma: 22, amp: 0.82 },
  ] as const,
  /** Score floor for chromatic pairs that sit in no harmony bump (the "near-miss" zone dips toward this). */
  chromaticFloor: 0.22,
  /** Two loud colors that don't harmonize are worse than two muted ones: extra penalty scale. */
  loudChroma: 55,
  loudClashPenalty: 0.6,
  /** Monochrome outfits need lightness contrast: ΔL* ramp from lowL (flat) to highL (good). */
  monoContrastLowL: 8,
  monoContrastHighL: 28,
  /** Neutral pairings: base score + bonus for lightness contrast (navy/white beats black/charcoal). */
  neutralBase: 0.8,
  neutralContrastBonus: 0.17,
  /** Pair weights inside an outfit (which garments are visually adjacent). Keys are the two slot names sorted alphabetically. */
  pairWeights: {
    'bottom|top': 1.0,
    'outerwear|top': 0.6,
    'bottom|outerwear': 0.6,
    'bottom|footwear': 0.35,
    'footwear|top': 0.15,
    'footwear|outerwear': 0.15,
  } as Record<string, number>,
  /** More than this many distinct accent hues in one outfit starts to look busy. */
  maxAccentHues: 2,
  accentHueClusterDeg: 25,
  extraAccentPenalty: 0.85,
  /** ΔE00 within which an item counts as a user's favorite / avoided color. */
  favoriteDeltaE: 12,
  avoidDeltaE: 10,
  favoriteBonus: 0.08,
};

export const FORMALITY = {
  /** Gaussian width on pairwise formality gaps (points on the 1..10 scale). */
  sigma: 1.5,
  /** Share of cohesion taken from the single worst pair (vs. the mean over pairs). 0.5 was tried on the tune split: no gain (0.847 vs 0.851 NDCG@3), so off. */
  worstPairShare: 0,
  /** Footwear matters less for cohesion than garments. */
  footwearPairWeight: 0.5,
  /** Width of the Gaussian pulling outfit formality toward the user's formality_preference. */
  preferenceSigma: 2.0,
  /** How much the preference term can pull the score down (0 = ignored, 1 = full multiplier). */
  preferenceStrength: 0.3,
};

/** Target formality interval per occasion (inclusive), on the 1..10 scale. */
export const OCCASION_FORMALITY: Record<EngineOccasion, [number, number]> = {
  athletic: [1, 2],
  loungewear: [1, 3.5],
  casual: [2, 5],
  travel: [2.5, 5.5],
  smart_casual: [4, 7],
  date: [4, 8],
  party: [4, 8],
  business: [6, 9],
  formal: [8, 10],
};

/** Which item occasion tags satisfy a requested occasion (for tag overlap). Full credit for the first, partial for the rest. */
export const OCCASION_TAG_MATCH: Record<EngineOccasion, { full: string[]; partial: string[] }> = {
  athletic: { full: ['athletic'], partial: ['loungewear', 'casual'] },
  loungewear: { full: ['loungewear'], partial: ['casual', 'athletic'] },
  casual: { full: ['casual'], partial: ['travel', 'date', 'loungewear'] },
  travel: { full: ['travel'], partial: ['casual'] },
  smart_casual: { full: ['date', 'business'], partial: ['casual', 'party'] },
  date: { full: ['date'], partial: ['party', 'casual', 'business'] },
  party: { full: ['party'], partial: ['date', 'formal', 'casual'] },
  business: { full: ['business'], partial: ['formal', 'date'] },
  formal: { full: ['formal'], partial: ['business', 'party'] },
};

export const OCCASION = {
  /** Gaussian width (formality points) for distance outside the occasion's interval. */
  intervalSigma: 1.0,
  /** Blend of formality-interval fit vs. item tag overlap inside the occasion sub-score. */
  intervalWeight: 0.7,
  tagWeight: 0.3,
  partialTagCredit: 0.5,
  untaggedCredit: 0.5,
};

export const WEATHER = {
  /** Target total outfit warmth (sum of top+bottom+outerwear warmth) vs apparent temperature °F. Piecewise linear. */
  targetWarmth: [
    [100, 3],
    [88, 3.5],
    [78, 4.5],
    [70, 5.2],
    [62, 6],
    [55, 7.2],
    [48, 8.5],
    [40, 9.5],
    [32, 10.3],
    [20, 11.2],
    [0, 12],
  ] as Array<[number, number]>,
  /** Gaussian width on (outfit warmth − target). Under-dressing is penalized harder than over-dressing (you can take a layer off; tuned on the tune split). */
  sigmaUnder: 1.3,
  sigmaOver: 2.5,
  /** Footwear contributes a fraction of its warmth to the sum. */
  footwearWarmthShare: 0.25,
  /** Rough wind-chill when only air temperature is known: °F lost per mph above 5 mph (capped). */
  windChillPerMph: 0.35,
  windChillCap: 12,
  /** Precipitation: materials that suffer in rain/snow, and multiplicative penalties. */
  wetBadMaterials: ['suede', 'canvas', 'linen', 'silk'],
  wetLeatherPenalty: 0.9,
  wetBadPenalty: 0.55,
  waterproofProps: ['waterproof', 'water_resistant', 'windproof'],
  waterproofMaterials: ['gore-tex', 'goretex', 'nylon', 'polyester', 'rubber', 'pvc'],
  /** Score multiplier when it's wet and there is no water-resistant outer layer. */
  noWaterproofOuterFactor: 0.82,
  snowBootBonus: 1.0,
  snowNoBootFactor: 0.85,
  snowOpenShoeFactor: 0.6,
};

export const SEASON = {
  matchCredit: 1,
  adjacentCredit: 0.6,
  mismatchCredit: 0.2,
  untaggedCredit: 0.7,
};

export const PATTERN = {
  /** How "loud" each pattern is; stripes are medium. */
  boldness: { solid: 0, striped: 0.5, plaid: 1, graphic: 1, floral: 1, other: 0.8 } as Record<string, number>,
  allSolid: 0.85,
  oneBoldWithNeutralSolids: 1.0,
  oneBold: 0.9,
  boldPlusStripe: 0.55,
  twoBold: 0.2,
};

export const FRESHNESS = {
  /** Days for the "recently worn" penalty to recover by ~63% (1 − e^-1). */
  tauDays: 4,
  /** Max multiplicative penalty for heavy rotation relative to the wardrobe median wear count. */
  overuseMaxPenalty: 0.2,
  overuseScale: 20,
};

export const CONSTRAINTS = {
  /** Apparent temperature (°F) below which shorts / sandals / tank tops are rejected. */
  minTempForShorts: 60,
  /** Apparent temperature (°F) at/above which heavy items (warmth ≥ 4, down/fleece, wool/cashmere ≥ 3) are rejected. */
  maxTempForHeavy: 80,
  /** Reject outfits whose formality spread (max − min) reaches this. */
  maxFormalitySpread: 5,
  /** Reject outfits whose mean formality is further than this outside the occasion interval. */
  maxOccasionDistance: 1.5,
  /** Below this apparent temperature (°F) an outfit without a coat/jacket is rejected (when the user owns one). */
  coatRequiredBelowF: 35,
  /** Items with formality ≤ this are "athletic". */
  athleticMaxFormality: 2,
  /** Items with formality ≥ this are rejected for athletic occasions. */
  athleticOccasionMaxItemFormality: 7,
};

export const COMPOSE = {
  /** Beam width when extending top×bottom pairs with optional slots. */
  beamWidth: 40,
  /** Outerwear becomes required below this apparent temperature (°F) or when it rains/snows. */
  outerRequiredBelowF: 50,
};

export const SELECT = {
  /** How many top candidates enter selection. */
  poolSize: 30,
  /** Softmax temperature over MMR scores; lower = greedier. */
  temperature: 0.04,
  /** MMR trade-off: λ·relevance − (1−λ)·max similarity to already-picked. 0.7/0.8/0.85 compared on e2e metrics; 0.8 balances fit vs diversity. */
  lambda: 0.8,
  /** Slot weights for item-overlap similarity between outfits. */
  slotWeights: { top: 1, bottom: 1, outerwear: 0.7, footwear: 0.3 } as Record<string, number>,
  itemSimilarityShare: 0.75,
  colorSimilarityShare: 0.25,
  /** ΔE00 scale for color similarity exp(−ΔE/scale). */
  colorSimilarityScale: 20,
};

export const PERSONALIZE = {
  /** Beta prior for items/pairs with feedback. */
  priorAlpha: 1,
  priorBeta: 1,
  /** Pseudo-count updates per feedback action. */
  updates: {
    worn: { alpha: 2, beta: 0 },
    liked: { alpha: 1, beta: 0 },
    skipped: { alpha: 0, beta: 0.5 },
    disliked: { alpha: 0, beta: 2 },
  } as Record<string, { alpha: number; beta: number }>,
  /** factor = 1 + strength·(2θ − 1), θ ~ Beta(α, β). strength 0.2 ⇒ factor ∈ [0.8, 1.2] per item / pair. */
  itemStrength: 0.2,
  pairStrength: 0.2,
};

export const DEFAULT_RECOMMENDATION_COUNT = 3;
