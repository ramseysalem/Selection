-- Logged recommendations and explicit feedback (personalization + online metrics). Idempotent.
CREATE TABLE IF NOT EXISTS recommendation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id UUID NOT NULL,                 -- groups the N outfits shown together
  item_ids UUID[] NOT NULL,
  top_item_id UUID,
  bottom_item_id UUID,
  outerwear_item_id UUID,
  footwear_item_id UUID,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,   -- occasion, weather, season, ...
  sub_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_score DOUBLE PRECISION NOT NULL,
  rank_shown SMALLINT NOT NULL,
  seed TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rec_events_user_created ON recommendation_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rec_events_request ON recommendation_events(request_id);

CREATE TABLE IF NOT EXISTS recommendation_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES recommendation_events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action VARCHAR(16) NOT NULL CHECK (action IN ('worn', 'liked', 'skipped', 'disliked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rec_feedback_user ON recommendation_feedback(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rec_feedback_event ON recommendation_feedback(event_id);
