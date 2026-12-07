# Labeling Rules for Outfit Evaluation

These rules were written before looking at any engine output and are applied to every candidate in `golden.json`. They use only item attributes visible in the wardrobe files (name, category, subcategory, colors, material, formality, warmth, pattern, waterproofing, wear history) and the scenario (occasion, weather). The "true" formality, warmth and pattern of an item are used even when the item is marked `ai_analyzed: false` (a human labeler can see the garment).

## Grade scale

| Grade | Meaning |
|-------|---------|
| 3 | Great: no rule violated, nothing borderline. |
| 2 | Good / acceptable: wearable, with at most a minor soft violation. |
| 1 | Weak: a clear soft violation (clash, wrong layer, noticeably off formality). |
| 0 | Bad: any hard-rule violation (marked HARD below). |

Procedure: start at 3. Each soft rule that fires imposes a cap (the grade becomes the minimum of the current grade and the cap). Any HARD rule forces 0. Apply R13 (freshness) last. `rules` in `golden.json` lists the rules that fired or drove the grade, including positive ones (R1, R2, R6, R9, R10).

Definitions used below:
- Outfit items: top, bottom, footwear, and outerwear if present. "Top" may be a tops item or a mid-layer (sweater, hoodie, cardigan, sweatshirt). "Outerwear" is a coat, jacket or blazer. Accessories are not part of candidates.
- Temperature `t` means `feels_like_f` (falls back to `temperature_f`). If `weather` is null, all weather rules (R7-R10) are skipped.
- Formality is the 1-10 scale: athletic 1-2, casual 3-4, smart casual 5-6, business 7-8, formal 9-10. Outfit formality is the mean over the outfit items.
- Neutral colors: white, cream, oatmeal, stone, greys, charcoal, black, navy, indigo and denim blues, khaki, camel, tan, brown, olive, silver, gold.
- Neon colors: neon green, neon yellow, neon orange.
- Saturated color: HSL saturation >= 0.45 and lightness <= 0.8 (pastels do not count).

## Color

- R1 Neutrals pair with anything. A neutral never causes a color penalty. An outfit with one non-neutral color against neutrals is fine.
- R2 Two non-neutral colors are harmonious when their hues are within 40 degrees (analogous) or at least 150 degrees apart (complementary). Harmonious colorful outfits are good; no penalty.
- R3 Clash (soft, cap 1): two non-neutral pieces whose hues are 40-150 degrees apart and that are both saturated; or a neon piece next to any non-neutral piece that is not within 40 degrees. A lone neon piece against neutrals is cap 2 unless the occasion is athletic or party.
- R4 Monochrome needs contrast (soft, cap 2): top and bottom with lightness difference under 0.08 AND the same color, or non-neutrals within 15 degrees hue, or both near-achromatic (white, cream, greys, charcoal, black), look flat.

## Formality

- R5 Pieces within about 2 points of each other. Spread (max minus min formality among outfit items) of 3 is cap 2; spread of 4 is cap 1; spread of 5 or more is HARD (0).
- R6 Outfit formality must fit the occasion: athletic 1-2, casual 2-5, smart_casual 4-7, date 4-8, party 4-8, business 6-9, formal 8-10. Distance d is how far the mean falls outside the range.
  - d = 0: fits. For every occasion except athletic, a mean within 0.5 of either range boundary is only cap 2 ("at the edge"). Grade 3 needs the mean in the core of the range.
  - 0 < d <= 0.75: cap 2.
  - 0.75 < d <= 1.5: cap 1.
  - d > 1.5: HARD (0).

## Weather (skipped when weather is null)

- R7 Heat. At t >= 80: any heavy item (warmth >= 4, down or fleece material, or warmth-3 wool/cashmere) is HARD (0), and wearing any outer layer is cap 1. At 72 <= t < 80: any warmth >= 4 item is cap 2.
- R8 Cold exposure (HARD): below 60F, shorts, sandals and tank tops are inappropriate (0).
- R9 Outer layer. Below 50F a coat or jacket is expected (a blazer or a mid-layer alone does not count): missing is cap 1, and HARD (0) below 35F. Below 40F the coat or jacket should have warmth >= 4, otherwise cap 2.
- R10 Rain and snow. Suede or canvas pieces are cap 1. Below 70F an outer layer is expected: none is cap 2; one that is neither waterproof nor water resistant is cap 2; a waterproof or water-resistant outer layer is the positive case. In snow, non-boot footwear is cap 1 (boots preferred).

## Patterns

- R11 At most one bold pattern (striped, plaid, graphic, floral, other). Two different bold patterns clash (cap 1). Two pieces of the same bold pattern type is cap 2. Solid pieces are always fine.

## Occasion hard rules

- R12 For business and formal: no athletic pieces (items whose occasions are athletic-only, plus tank tops and leggings) and no shorts. HARD (0).

## Freshness

- R13 An item worn 0-1 days ago makes the outfit less desirable but not bad: after all other rules, a grade of 3 drops to 2 and a grade of 2 drops to 1. Grades 0 and 1 are unchanged.

## Tune / holdout split

For each wardrobe the six scenario ids are sorted ascending. The items at 0-based positions 1 and 4 (the second and fifth) are the `tune` pools; the other four are `holdout`. This position-based rule was fixed before any grading and does not depend on grades or engine output. Result: 10 tune pools and 20 holdout pools in total.

| Wardrobe | Scenarios (sorted) | Tune |
|----------|--------------------|------|
| w1 | s01 s06 s09 s13 s16 s19 | s06, s16 |
| w2 | s02 s07 s10 s11 s15 s20 | s07, s15 |
| w3 | s03 s06 s09 s14 s17 s18 | s06, s17 |
| w4 | s01 s04 s08 s12 s13 s16 | s04, s13 |
| w5 | s02 s06 s11 s14 s17 s20 | s06, s17 |

Do not tune weights or thresholds against holdout pools.
