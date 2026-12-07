-- v2 vision features + async ingestion status on clothing_items. Idempotent.
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS warmth SMALLINT;
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS pattern VARCHAR(20);
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS layering_role VARCHAR(10);
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS wear_count INTEGER DEFAULT 0;
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS last_worn_date TIMESTAMP;

-- Existing rows were analyzed synchronously (or not at all); treat them as done.
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS analysis_status VARCHAR(20) DEFAULT 'done';
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS analysis_error TEXT;
ALTER TABLE clothing_items ADD COLUMN IF NOT EXISTS analysis_attempts INTEGER DEFAULT 0;

DO $$ BEGIN
  ALTER TABLE clothing_items ADD CONSTRAINT clothing_items_warmth_range CHECK (warmth IS NULL OR warmth BETWEEN 1 AND 5);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_clothing_items_analysis_status ON clothing_items(analysis_status)
  WHERE analysis_status IN ('pending', 'processing', 'failed');
