-- Baseline schema for a FRESH database (e.g. a new Render Postgres). Idempotent: on an existing DB every
-- statement is a no-op. Mirrors the live pre-v2 schema of users + clothing_items (v2 columns come in 001).
-- Other legacy tables (saved_outfits, account security, email tokens) are still created by the app at startup.
-- Uses gen_random_uuid() (built into Postgres 13+) so no extensions are required.

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(255),
  style_preferences JSONB,
  email_verified BOOLEAN DEFAULT false,
  email_verified_at TIMESTAMP,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS clothing_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  category VARCHAR(50) NOT NULL,
  subcategory VARCHAR(50),
  color_primary VARCHAR(7) NOT NULL,
  color_secondary VARCHAR(7),
  brand VARCHAR(100),
  size VARCHAR(20),
  material VARCHAR(100),
  season VARCHAR[] DEFAULT '{}',
  occasion VARCHAR[] DEFAULT '{}',
  tags VARCHAR[] DEFAULT '{}',
  image_data BYTEA,
  image_mime_type VARCHAR(50),
  image_filename VARCHAR(255),
  image_url VARCHAR(500),
  image_s3_key VARCHAR(200),
  thumbnail_url VARCHAR(500),
  image_optimized_size INTEGER,
  storage_type VARCHAR(20) DEFAULT 'database',
  is_favorite BOOLEAN DEFAULT false,
  purchase_date DATE,
  purchase_price NUMERIC(10,2),
  cost NUMERIC(10,2),
  condition VARCHAR(20) DEFAULT 'good',
  care_instructions TEXT,
  notes TEXT,
  ai_analyzed BOOLEAN DEFAULT false,
  ai_confidence NUMERIC(3,2),
  ai_style_tags TEXT[],
  ai_formality_score INTEGER,
  ai_color_palette TEXT[],
  ai_material_properties TEXT[],
  ai_description TEXT,
  ai_analyzed_at TIMESTAMP,
  wear_count INTEGER DEFAULT 0,
  last_worn_date TIMESTAMP,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_clothing_items_user_id ON clothing_items(user_id);
CREATE INDEX IF NOT EXISTS idx_clothing_items_user_category ON clothing_items(user_id, category);
CREATE INDEX IF NOT EXISTS idx_clothing_items_ai_analyzed ON clothing_items(ai_analyzed);
CREATE INDEX IF NOT EXISTS idx_clothing_items_s3_key ON clothing_items(image_s3_key);
CREATE INDEX IF NOT EXISTS idx_clothing_items_last_worn ON clothing_items(user_id, last_worn_date DESC);
