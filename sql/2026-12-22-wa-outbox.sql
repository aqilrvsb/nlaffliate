-- 2026-12-22 — Account WhatsApp outbox (PeningBot), lib/waOutbox.ts + app/api/cron/wa-outbox.
-- Run once BEFORE deploying the code that uses it (without these tables every account message is
-- logged as "gagal dihantar" and nothing is sent). Idempotent: safe to run twice.
-- RLS on, no policies: the app connects as a role that bypasses RLS, like every other table here;
-- the public anon / authenticated keys see nothing.

-- Every account-message attempt: one row per message, its outcome, the gateway's message id.
CREATE TABLE IF NOT EXISTS wa_outbox (
  id          bigserial PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  kind        text        NOT NULL,              -- signup, admin_alert, approved, account_created, ...
  phone       text        NOT NULL,              -- 60XXXXXXXXX (digits, country code)
  message     text        NOT NULL,
  ref_user_id int         NULL,                  -- the account the message is about / for
  immediate   boolean     NOT NULL DEFAULT false, -- the person just acted (no hours, no spacing)
  due_at      timestamptz NOT NULL DEFAULT now(),
  status      text        NOT NULL DEFAULT 'queued'
              CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'skipped')),
  detail      text        NULL,                  -- plain-words reason · gateway words (masked)
  msg_id      text        NULL,                  -- the gateway's message id on success
  attempts    int         NOT NULL DEFAULT 0,
  sent_at     timestamptz NULL,
  claimed_at  timestamptz NULL                   -- when it went to 'sending' (stuck > 10 min → failed)
);

-- The drain: due queued rows, and the stuck-'sending' sweep.
CREATE INDEX IF NOT EXISTS wa_outbox_status_due_idx ON wa_outbox (status, due_at);
-- The approvals tab: the latest notice per registrant.
CREATE INDEX IF NOT EXISTS wa_outbox_ref_user_idx ON wa_outbox (ref_user_id);

-- Numbers the PeningBot admin device has messaged (first successful send = no longer "new"),
-- and numbers WhatsApp refused with 403 (never messaged again).
CREATE TABLE IF NOT EXISTS wa_contacts (
  phone          text PRIMARY KEY,
  first_sent_at  timestamptz NULL,
  last_sent_at   timestamptz NULL,
  blocked_at     timestamptz NULL,
  blocked_reason text NULL
);

-- The daily new-number cap counts first sends since MYT midnight.
CREATE INDEX IF NOT EXISTS wa_contacts_first_sent_idx ON wa_contacts (first_sent_at);

ALTER TABLE wa_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_contacts ENABLE ROW LEVEL SECURITY;

-- Settings used (rows in the existing `settings` table; created on first use, nothing to insert):
--   wa_new_number_cap   new numbers per MYT day (default 20 when absent)
--   wa_outbox_new_gate  epoch ms of the earliest next new-number send (written by the outbox)
