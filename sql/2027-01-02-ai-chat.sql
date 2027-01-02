-- AI Chat tab (lib/aiChat.ts): a brand's conversations with the AI and what it presented. Shop totals, product and TikTok
-- account names only, never buyer data. Server access only (RLS on, no policy).
CREATE TABLE IF NOT EXISTS brand_ai_chats (
  id bigserial PRIMARY KEY,
  brand_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brand_ai_chats_brand ON brand_ai_chats (brand_user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS brand_ai_messages (
  id bigserial PRIMARY KEY,
  chat_id bigint NOT NULL REFERENCES brand_ai_chats(id) ON DELETE CASCADE,
  brand_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  text text NOT NULL DEFAULT '',
  deck jsonb,
  tools jsonb,
  proposals jsonb,
  cost numeric,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS brand_ai_messages_chat ON brand_ai_messages (chat_id, id);
CREATE INDEX IF NOT EXISTS brand_ai_messages_brand ON brand_ai_messages (brand_user_id, created_at DESC);
-- Pictures the AI drew on request; the file is in the private bucket "ai-images" under <brand>/<id>.
CREATE TABLE IF NOT EXISTS brand_ai_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prompt text NOT NULL,
  mime text NOT NULL,
  cost numeric,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brand_ai_images_brand ON brand_ai_images (brand_user_id, created_at DESC);
ALTER TABLE brand_ai_chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_ai_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_ai_images ENABLE ROW LEVEL SECURITY;
