-- ============================================================
-- WhatsApp AUTOMATED POLLS (Green API sendPoll)
--
-- Used by:  whatsapp.html  → "Automated Polls" tab (admin dashboard)
--           supabase/functions/whatsapp-polls (server-side sender + scheduler)
--
-- Replaces the three cron-job.org attendance-poll jobs. The migrated automations are
-- seeded DISABLED so that nothing is ever delivered twice while cron-job.org is still
-- running.
--
-- CUT-OVER CHECKLIST (do in this order):
--   1. Deploy the function and run this whole script once (steps in section 6).
--   2. whatsapp.html → Automated Polls: use "Test" on each migrated poll (goes to your own number only)
--      and confirm the dashboard shows "Scheduler running".
--   3. For each poll: disable its job in cron-job.org, THEN switch the automation on here
--      (the dashboard asks you to confirm the cron-job.org job is disabled). Only one scheduler
--      may own each poll.
--   4. Private answers and absences: see add-whatsapp-poll-webhook.sql — one button in the dashboard
--      ("Switch to this website") makes Green API send poll votes to the Edge Function instead of the Worker.
--
-- No Green API credentials live in the database or in this file. They are Edge Function
-- secrets (GREEN_API_URL / GREEN_API_INSTANCE_ID / GREEN_API_TOKEN — already set for
-- the whatsapp-reminders function and shared by whatsapp-polls).
--
-- All tables are admin-read-only through RLS (is_arnoma_admin()). Every write goes through
-- the Edge Function (service role). This script only ADDS new tables and one new pg_cron
-- job; it does not touch any existing table, policy, cron job, webhook or Worker.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Automations
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_poll_automations (
  id                        UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  name                      TEXT         NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  status                    TEXT         NOT NULL DEFAULT 'disabled' CHECK (status IN ('active','paused','disabled')),
  chats                     JSONB        NOT NULL DEFAULT '[]'::JSONB,     -- [{"chat_id":"1203…@g.us","label":"NCLEX GROUP F"}]
  question                  TEXT         NOT NULL CHECK (char_length(question) BETWEEN 1 AND 255),
  options                   JSONB        NOT NULL DEFAULT '[]'::JSONB,     -- ["Yes, I will attend ✅", …] (order = display order)
  multiple_answers          BOOLEAN      NOT NULL DEFAULT FALSE,
  days_of_week              INT[]        NOT NULL DEFAULT ARRAY[]::INT[],  -- 0 = Sunday … 6 = Saturday
  send_time                 TEXT         NOT NULL DEFAULT '12:00' CHECK (send_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  timezone                  TEXT         NOT NULL DEFAULT 'America/Los_Angeles',
  expires_on                DATE,                                           -- inclusive, local to timezone; NULL = never
  replies_enabled           BOOLEAN      NOT NULL DEFAULT FALSE,
  reply_rules               JSONB        NOT NULL DEFAULT '[]'::JSONB,     -- [{"option":"No, I will be absent ❌","message":"…"}]
  activated_at              TIMESTAMPTZ,                                    -- slots earlier than this are never sent (no catch-up after enable/resume/edit)
  legacy_cron_job           TEXT,                                           -- e.g. 'cron-job.org · NCLEX GROUP F · 0 12 * * 4,6'
  legacy_handoff_confirmed  BOOLEAN      NOT NULL DEFAULT FALSE,            -- admin confirmed the cron-job.org job is disabled
  last_run_at               TIMESTAMPTZ,
  last_run_status           TEXT         CHECK (last_run_status IS NULL OR last_run_status IN ('sent','partial','failed')),
  last_run_summary          TEXT,
  created_at                TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  created_by                UUID,
  updated_by                UUID
);

-- ------------------------------------------------------------
-- 2. Execution history (also the persistent duplicate-protection ledger)
--    kind 'poll'  : a poll sent to a WhatsApp group (scheduled / manual / test)
--    kind 'reply' : a private automatic reply to a poll answer (reply / reply_test)
--    Private phone numbers are stored masked (last 4 digits only).
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_poll_runs (
  id                   BIGSERIAL    PRIMARY KEY,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  automation_id        UUID         REFERENCES whatsapp_poll_automations(id) ON DELETE SET NULL,
  automation_name      TEXT         NOT NULL,
  kind                 TEXT         NOT NULL DEFAULT 'poll' CHECK (kind IN ('poll','reply')),
  trigger_type         TEXT         NOT NULL CHECK (trigger_type IN ('scheduled','manual','test','reply','reply_test')),
  chat_id              TEXT         NOT NULL,
  chat_label           TEXT,
  scheduled_for        TIMESTAMPTZ,
  status               TEXT         NOT NULL CHECK (status IN ('pending','sent','failed','skipped')),
  attempts             INT          NOT NULL DEFAULT 0,
  http_status          INT,
  provider_message_id  TEXT,
  payload              JSONB,
  response             JSONB,
  error                TEXT,
  dedupe_key           TEXT         UNIQUE,       -- atomic claim: a second attempt with the same key is rejected
  sent_by              UUID
);

CREATE INDEX IF NOT EXISTS idx_wa_poll_runs_created    ON whatsapp_poll_runs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_poll_runs_automation ON whatsapp_poll_runs (automation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_poll_runs_message    ON whatsapp_poll_runs (provider_message_id) WHERE provider_message_id IS NOT NULL;

-- ------------------------------------------------------------
-- 3. Scheduler heartbeat (single row) — lets the dashboard show that pg_cron is alive
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_poll_scheduler (
  id                 SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_tick_at       TIMESTAMPTZ,
  last_tick_summary  JSONB
);
INSERT INTO whatsapp_poll_scheduler (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ------------------------------------------------------------
-- 4. RLS: admins can read; only the Edge Function (service role) writes
-- ------------------------------------------------------------
ALTER TABLE whatsapp_poll_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_poll_runs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_poll_scheduler   ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read whatsapp poll automations" ON whatsapp_poll_automations;
DROP POLICY IF EXISTS "Admins read whatsapp poll runs"        ON whatsapp_poll_runs;
DROP POLICY IF EXISTS "Admins read whatsapp poll scheduler"   ON whatsapp_poll_scheduler;

CREATE POLICY "Admins read whatsapp poll automations" ON whatsapp_poll_automations FOR SELECT USING ((SELECT is_arnoma_admin()));
CREATE POLICY "Admins read whatsapp poll runs"        ON whatsapp_poll_runs        FOR SELECT USING ((SELECT is_arnoma_admin()));
CREATE POLICY "Admins read whatsapp poll scheduler"   ON whatsapp_poll_scheduler   FOR SELECT USING ((SELECT is_arnoma_admin()));

-- ------------------------------------------------------------
-- 5. Migration of the three cron-job.org attendance polls
--    Seeded DISABLED (see header). Re-running this script never duplicates them.
--    Cron expressions → days:  0 12 * * 1,3 → Mon, Wed   |  0 12 * * 4,6 → Thu, Sat  |  0 12 * * */5 → Sun, Fri
--    All run at 12:00 America/Los_Angeles (DST handled automatically by the scheduler).
-- ------------------------------------------------------------
INSERT INTO whatsapp_poll_automations
  (name, status, chats, question, options, multiple_answers, days_of_week, send_time, timezone, legacy_cron_job)
SELECT v.name, 'disabled',
       jsonb_build_array(jsonb_build_object('chat_id', v.chat_id, 'label', v.name)),
       'Will you be attending today''s class?',
       jsonb_build_array('Yes, I will attend ✅', 'No, I will be absent ❌'),
       FALSE, v.days, '12:00', 'America/Los_Angeles', v.legacy
FROM (VALUES
  ('NCLEX RN PREP',  '120363428924808527@g.us', ARRAY[1,3], 'cron-job.org · NCLEX RN PREP · 0 12 * * 1,3 · America/Los_Angeles'),
  ('NCLEX GROUP F',  '120363405549891077@g.us', ARRAY[4,6], 'cron-job.org · NCLEX GROUP F · 0 12 * * 4,6 · America/Los_Angeles'),
  ('NCLEX GROUP G',  '120363428854042170@g.us', ARRAY[5,0], 'cron-job.org · NCLEX GROUP G · 0 12 * * */5 · America/Los_Angeles')
) AS v(name, chat_id, days, legacy)
WHERE NOT EXISTS (SELECT 1 FROM whatsapp_poll_automations a WHERE a.legacy_cron_job = v.legacy);

-- ============================================================
-- 6. Server-side scheduler (Supabase pg_cron + pg_net — no extra paid service)
--
-- A NEW, separate job. It does not touch cron-job.org, the 'arnoma-whatsapp-reminders'
-- job, the Cloudflare Worker or the Green API webhook.
--
-- BEFORE running this section:
--   a) Deploy the function:
--        supabase functions deploy whatsapp-polls --no-verify-jwt --project-ref zlvnxvrzotamhpezqedr
--   b) It reuses the existing WHATSAPP_CRON_SECRET (Edge secret) and the existing
--      Vault secret 'whatsapp_cron_secret' created for the payment-reminder scheduler.
--      If you never created them, follow section 5 of create-whatsapp-automation.sql.
--
-- The job fires every minute; the function returns immediately unless an ACTIVE
-- automation has a slot due (slots are matched in each automation's own time zone).
-- ============================================================
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

DO $$
BEGIN
  PERFORM cron.unschedule('arnoma-whatsapp-polls')
  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'arnoma-whatsapp-polls');
END $$;

SELECT cron.schedule(
  'arnoma-whatsapp-polls',
  '* * * * *',
  $job$
  SELECT net.http_post(
    url     := 'https://zlvnxvrzotamhpezqedr.supabase.co/functions/v1/whatsapp-polls',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'whatsapp_cron_secret' LIMIT 1)
    ),
    body    := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 55000
  );
  $job$
);
