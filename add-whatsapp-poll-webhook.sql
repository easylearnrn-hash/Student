-- ============================================================
-- WhatsApp AUTOMATED POLLS — poll votes are processed by this website (Supabase), no Cloudflare Worker
-- (run AFTER add-whatsapp-poll-absences.sql; safe to re-run)
--
-- The Edge Function `whatsapp-polls` now receives the Green API webhook itself and does everything the Worker did:
-- webhook token + instance check, group / original-poll / schedule / membership validation, owner exclusion,
-- recipient limit, atomic duplicate claims and batches of 5. The only data that lived outside Supabase was the Worker's
-- Cloudflare D1 ledger `poll_reminders`; its job is taken over by `whatsapp_poll_response_ledger` below.
--
-- Adds only 2 new tables. Nothing else is touched.
-- ============================================================

-- ------------------------------------------------------------
-- Duplicate ledger — same shape and meaning as the Worker's D1 table `poll_reminders`:
--   group_key  = group chat id for rules migrated from the Worker (so the primary key is identical),
--                'group chat id#rule id' for rules created in the admin panel
--   one row per (group_key, student, class date); the primary key makes a second claim fail atomically.
-- Students already reminded by the old Worker on the day of the switch are recognised through Green API's
-- outgoing-message journal, so nobody is messaged twice.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_poll_response_ledger (
  group_key   TEXT         NOT NULL,
  student_id  TEXT         NOT NULL,   -- WhatsApp id (digits@c.us); never shown in the admin panel
  class_date  TEXT         NOT NULL,
  status      TEXT         NOT NULL,   -- pending | queued | review
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_key, student_id, class_date)
);

ALTER TABLE whatsapp_poll_response_ledger ENABLE ROW LEVEL SECURITY;   -- no policies: only the Edge Function (service role) can read/write

-- ------------------------------------------------------------
-- Remembers the webhook that was configured in Green API before the switch, for the "Switch back" button.
-- Holds the previous webhook token, so there is deliberately NO policy: only the Edge Function can read it.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_poll_webhook_state (
  id              SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  previous_url    TEXT,
  previous_token  TEXT,
  switched_at     TIMESTAMPTZ,
  switched_by     UUID,
  restored_at     TIMESTAMPTZ,
  forward_enabled BOOLEAN      NOT NULL DEFAULT TRUE   -- pass events that are not ours on to previous_url (keeps other automations working)
);

ALTER TABLE whatsapp_poll_webhook_state ADD COLUMN IF NOT EXISTS forward_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE whatsapp_poll_webhook_state ENABLE ROW LEVEL SECURITY;
