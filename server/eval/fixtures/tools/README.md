# Label provenance

These scripts were written by the separate labeling agent (which never read the engine code) to produce
`../wardrobes/*.json` and `../golden.json`:

- `wardrobes.js` — wardrobe definitions, including each item's *true* formality/warmth/pattern even for items
  exported as unanalyzed (a human labeler can see the garment; the engine cannot).
- `gen.js` — samples candidate outfits per pool and grades them by applying `../LABELING_RULES.md`.
- `validate.js` — structural checks (ids exist, slot roles, ≥2 good / ≥2 bad per pool, 10/20 split).

Kept for auditability. Regenerating will overwrite the fixtures; do not regenerate after tuning.
