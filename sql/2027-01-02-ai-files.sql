-- Files a brand shows the AI (AI Chat tab, lib/aiFiles.ts): screenshots and PDFs. The file is in the private bucket
-- "ai-images" under <brand>/up/<id>; content = what the AI read in it. Server access only (RLS on, no policy).
CREATE TABLE IF NOT EXISTS brand_ai_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id bigint REFERENCES brand_ai_messages(id) ON DELETE CASCADE,
  name text NOT NULL,
  mime text NOT NULL,
  content text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brand_ai_files_message ON brand_ai_files (message_id);
CREATE INDEX IF NOT EXISTS brand_ai_files_brand ON brand_ai_files (brand_user_id, created_at DESC);
ALTER TABLE brand_ai_files ENABLE ROW LEVEL SECURITY;
