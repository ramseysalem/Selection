/**
 * Pattern sub-score: at most one bold pattern per outfit.
 *   boldness: solid 0, striped 0.5, plaid/graphic/floral 1, other 0.8 (footwear ignored)
 *   all solid → 0.85 · one bold + neutral solids → 1.0 · one bold → 0.9
 *   bold + stripe → 0.55 · two+ bold → 0.2
 */
import { PATTERN } from '../config';
import type { Outfit, ScorerResult } from '../types';
import { outfitEntries } from './context';

export function scorePattern(o: Outfit): ScorerResult {
  const garments = outfitEntries(o).filter(([slot]) => slot !== 'footwear').map(([, i]) => i);
  const bold = garments.filter(i => (PATTERN.boldness[i.pattern] ?? 0) >= 0.8);
  const striped = garments.filter(i => i.pattern === 'striped');
  const loudness = garments.reduce((s, i) => s + (PATTERN.boldness[i.pattern] ?? 0), 0);

  let score: number;
  let kind: string;
  if (loudness === 0) {
    score = PATTERN.allSolid;
    kind = 'all_solid';
  } else if (bold.length >= 2 || striped.length >= 2) {
    score = PATTERN.twoBold;
    kind = 'pattern_clash';
  } else if (bold.length === 1 && striped.length >= 1) {
    score = PATTERN.boldPlusStripe;
    kind = 'bold_plus_stripe';
  } else {
    // exactly one patterned piece (bold or stripe)
    const others = garments.filter(i => i.pattern === 'solid');
    const othersNeutral = others.length > 0 && others.every(i => i.isNeutral);
    score = othersNeutral ? PATTERN.oneBoldWithNeutralSolids : PATTERN.oneBold;
    kind = othersNeutral ? 'pattern_with_neutral_solids' : 'single_pattern';
  }
  return { score, applicable: true, detail: { kind, loudness } };
}
