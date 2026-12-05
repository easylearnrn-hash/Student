-- ============================================================
-- WhatsApp AUTOMATED POLLS — private responses to poll answers
-- (run AFTER create-whatsapp-automated-polls.sql; safe to re-run)
--
-- The vote-processing logic of the former Cloudflare Worker (webhook authorization, Green API instance
-- check, group / original-poll / schedule / membership validation, owner exclusion, duplicate ledger,
-- atomic claims, recipient limit, batching) now runs inside the Edge Function `whatsapp-polls`
-- (see add-whatsapp-poll-webhook.sql). This script stores what that logic is configured with:
-- Preview/Live, recipient limit, excluded numbers, earlier-day polls and the answer messages.
--
-- Adds only: 4 columns on whatsapp_poll_automations, 1 new table (+ admin-read RLS).
-- Nothing in cron-job.org, webhooks or other tables is touched.
-- ============================================================

ALTER TABLE whatsapp_poll_automations
  ADD COLUMN IF NOT EXISTS response_mode                TEXT    NOT NULL DEFAULT 'preview',   -- 'preview' = verify only, nothing is sent
  ADD COLUMN IF NOT EXISTS response_max_recipients      INT     NOT NULL DEFAULT 35,           -- larger voter lists are rejected (as in the Worker)
  ADD COLUMN IF NOT EXISTS response_excluded_numbers    TEXT[]  NOT NULL DEFAULT ARRAY[]::TEXT[], -- digits only, never messaged
  ADD COLUMN IF NOT EXISTS response_allow_previous_days BOOLEAN NOT NULL DEFAULT FALSE;        -- also answer votes on an earlier scheduled day's poll

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_poll_automations_response_mode_chk') THEN
    ALTER TABLE whatsapp_poll_automations ADD CONSTRAINT whatsapp_poll_automations_response_mode_chk CHECK (response_mode IN ('preview','live'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_poll_automations_response_max_chk') THEN
    ALTER TABLE whatsapp_poll_automations ADD CONSTRAINT whatsapp_poll_automations_response_max_chk CHECK (response_max_recipients BETWEEN 1 AND 500);
  END IF;
END $$;

-- reply_rules shape (jsonb array, one entry per answer that triggers a private message):
--   {"id":"yes","option":"Yes, I will attend ✅","message":"…","groups":{"1203…@g.us":"group-specific text"},"legacy_key":true}
--   legacy_key = true → the Worker keeps using the plain group id as its D1 duplicate key, so students
--                       already reminded by the old hard-coded Worker are never reminded twice.

-- ------------------------------------------------------------
-- Response events: one row per processed vote webhook (per answer rule)
-- Numbers are stored masked (last 4 digits only), never message text.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_poll_response_events (
  id                 BIGSERIAL    PRIMARY KEY,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  automation_id      UUID         REFERENCES whatsapp_poll_automations(id) ON DELETE SET NULL,
  automation_name    TEXT         NOT NULL,
  rule_id            TEXT,
  option_name        TEXT,
  chat_id            TEXT         NOT NULL,
  chat_label         TEXT,
  class_date         DATE,
  mode               TEXT         NOT NULL CHECK (mode IN ('preview','live')),
  outcome            TEXT         NOT NULL CHECK (outcome IN ('processed','validation_failed','limit_exceeded','no_recipients','error')),
  reason             TEXT,
  eligible           INT          NOT NULL DEFAULT 0,
  queued             INT          NOT NULL DEFAULT 0,
  duplicates_skipped INT          NOT NULL DEFAULT 0,
  requires_review    INT          NOT NULL DEFAULT 0,
  recipients         JSONB        NOT NULL DEFAULT '[]'::JSONB     -- [{"last4":"1234","status":"queued|review|delivered|read|failed","message_id":"…","error":"…"}]
);

CREATE INDEX IF NOT EXISTS idx_wa_poll_resp_created    ON whatsapp_poll_response_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_poll_resp_automation ON whatsapp_poll_response_events (automation_id, created_at DESC);

ALTER TABLE whatsapp_poll_response_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read whatsapp poll response events" ON whatsapp_poll_response_events;
CREATE POLICY "Admins read whatsapp poll response events" ON whatsapp_poll_response_events FOR SELECT USING ((SELECT is_arnoma_admin()));

-- ------------------------------------------------------------
-- Migrate the Worker's hard-coded behaviour into the three migrated automations
-- (same answer, same message, same limit, LIVE like the Worker's LIVE_MODE = true,
--  same duplicate key via legacy_key). Skipped if you already configured replies there.
-- ------------------------------------------------------------
UPDATE whatsapp_poll_automations
SET replies_enabled = TRUE,
    response_mode = 'live',
    response_max_recipients = 35,
    response_excluded_numbers = ARRAY[]::TEXT[],
    response_allow_previous_days = FALSE,
    reply_rules = jsonb_build_array(jsonb_build_object(
      'id', 'yes',
      'option', 'Yes, I will attend ✅',
      'legacy_key', TRUE,
      'groups', '{}'::JSONB,
      'message', E'✅ *Attendance Confirmed*\n\nThank you for confirming your attendance for today''s class!\n\nAs a friendly reminder, please ensure that your class payment is completed before the session begins.\n\n*Please note that incomplete payments may result in restricted access to today''s class.*\n\nIf you have already completed your payment, kindly disregard this reminder.\n\n🔗 *Student Portal:*\nhttps://student.richyfesta.com\n\nLooking forward to seeing you in class! 😊'
    ))
WHERE legacy_cron_job LIKE 'cron-job.org · %'
  AND reply_rules = '[]'::JSONB
  AND replies_enabled = FALSE;

-- The webhook secret is the Edge secret POLL_WEBHOOK_TOKEN (see add-whatsapp-poll-webhook.sql).
