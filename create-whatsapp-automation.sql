-- ============================================================
-- WhatsApp payment-reminder automation (Green API)
--
-- Used by:  whatsapp.html (admin dashboard)
--           supabase/functions/whatsapp-reminders (server-side sender + scheduler)
--
-- Safe defaults: master switch OFF and TEST MODE ON (nothing is ever sent
-- until an admin explicitly activates live mode in the dashboard).
--
-- No Green API credentials live in the database or in this file.
-- They are Edge Function secrets (see header of the Edge Function).
--
-- All tables are admin-only through RLS (is_arnoma_admin()). The Edge Function
-- uses the service role, so students/anon can never read phones, history or settings.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Global settings (single row, id = 1)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_automation_settings (
  id                        SMALLINT     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  master_enabled            BOOLEAN      NOT NULL DEFAULT FALSE,   -- master ON/OFF for automatic reminders
  live_mode                 BOOLEAN      NOT NULL DEFAULT FALSE,   -- FALSE = test mode (preview only, nothing is sent)
  schedule_mode             TEXT         NOT NULL DEFAULT 'manual'
                            CHECK (schedule_mode IN ('manual','class_day','before_class','after_class','daily','weekly','custom')),
  also_after_class          BOOLEAN      NOT NULL DEFAULT FALSE,   -- before_class / class_day: ALSO send when the class ends
  cancel_notify_enabled     BOOLEAN      NOT NULL DEFAULT TRUE,    -- send a WhatsApp notice to the group when a class is cancelled in the Calendar
  class_start_notify_enabled BOOLEAN     NOT NULL DEFAULT TRUE,    -- post the Google Meet link to the group's WhatsApp chat when a class is started
  class_start_message_template TEXT      NOT NULL DEFAULT E'🎥 *Your class is starting now!*\n\nHello Group {{group_name}}!\n\nJoin here:\n{{meet_link}}\n\nSee you in class! 😊',
  cancel_message_template   TEXT         NOT NULL DEFAULT E'🚫 *Class Cancelled*\n\nHello Group {{group_name}}!\n\nYour class on *{{class_date}}*{{class_time}} has been cancelled.\n\nWe will let you know about the next class. Thank you for your understanding! 🙏',
  class_duration_minutes    INT          NOT NULL DEFAULT 90 CHECK (class_duration_minutes BETWEEN 15 AND 480),  -- groups store start times only
  timezone                  TEXT         NOT NULL DEFAULT 'America/Los_Angeles',
  send_times                TEXT[]       NOT NULL DEFAULT ARRAY['10:00'],  -- 'HH:MM' local time (class_day / daily / weekly)
  days_of_week              INT[]        NOT NULL DEFAULT ARRAY[]::INT[],  -- 0=Sun..6=Sat (weekly)
  custom_slots              JSONB        NOT NULL DEFAULT '[]'::JSONB,     -- [{"day":1,"time":"09:30"}] (custom)
  minutes_before_class      INT          NOT NULL DEFAULT 120 CHECK (minutes_before_class BETWEEN 0 AND 10080),
  grace_minutes             INT          NOT NULL DEFAULT 30  CHECK (grace_minutes BETWEEN 5 AND 180),
  min_hours_between         INT          NOT NULL DEFAULT 20  CHECK (min_hours_between BETWEEN 0 AND 720),
  coordination_hours        INT          NOT NULL DEFAULT 6   CHECK (coordination_hours BETWEEN 0 AND 24),
  delay_between_ms          INT          NOT NULL DEFAULT 3000 CHECK (delay_between_ms BETWEEN 1000 AND 30000),
  max_per_run               INT          NOT NULL DEFAULT 25  CHECK (max_per_run BETWEEN 1 AND 100),
  default_country_code      TEXT         NOT NULL DEFAULT '1',
  portal_url                TEXT         NOT NULL DEFAULT 'https://student.richyfesta.com',
  test_phone                TEXT,
  message_template          TEXT         NOT NULL DEFAULT
$tpl$💳 *Payment Reminder*

Hi {{student_first_name}}!

This is a friendly reminder that you currently have an outstanding balance on your student account.

*Outstanding Balance:* {{outstanding_balance}}

*Unpaid Class Dates:*
{{unpaid_class_dates}}

Please complete your outstanding payment through your student portal.

Please note that incomplete payments may result in restricted access to your upcoming classes.

🔗 *Student Portal:*
{{portal_url}}

Thank you for your cooperation! 😊$tpl$,
  last_run_at               TIMESTAMPTZ,
  last_run_summary          JSONB,
  updated_at                TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_by                UUID
);

INSERT INTO whatsapp_automation_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ------------------------------------------------------------
-- 2. Per-group / per-student preferences
--    No row = reminders enabled. Opt-outs are honoured everywhere.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_group_settings (
  group_name  TEXT         PRIMARY KEY,
  enabled     BOOLEAN      NOT NULL DEFAULT TRUE,
  chat_id     TEXT         CHECK (chat_id IS NULL OR chat_id ~ '^[0-9]+(-[0-9]+)?@g\.us$'),  -- WhatsApp group chat for class-cancellation notices (set in the dashboard)
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS whatsapp_student_settings (
  student_id    BIGINT       PRIMARY KEY,
  enabled       BOOLEAN      NOT NULL DEFAULT TRUE,
  opted_out     BOOLEAN      NOT NULL DEFAULT FALSE,
  opt_out_source TEXT,                       -- 'admin' | 'whatsapp_stop'
  opted_out_at  TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------
-- 3. Delivery history (also the persistent duplicate-protection ledger)
--    Stores NO message body and only the last 4 phone digits.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_reminder_log (
  id                   BIGSERIAL    PRIMARY KEY,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  student_id           BIGINT       NOT NULL,
  group_name           TEXT,
  phone_last4          TEXT,
  trigger_type         TEXT         NOT NULL CHECK (trigger_type IN ('auto','manual','bulk','test','cancel','start')),
  status               TEXT         NOT NULL CHECK (status IN ('pending','sent','delivered','read','failed','dry_run','skipped')),
  amount               NUMERIC(10,2),
  unpaid_dates         DATE[],
  dedupe_key           TEXT         UNIQUE,           -- atomic claim: a second attempt with the same key is rejected
  provider_message_id  TEXT,
  error                TEXT,
  attempts             INT          NOT NULL DEFAULT 0,
  sent_by              UUID
);

CREATE INDEX IF NOT EXISTS idx_wa_log_student_created ON whatsapp_reminder_log (student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_log_status_created  ON whatsapp_reminder_log (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_log_created         ON whatsapp_reminder_log (created_at DESC);

-- ------------------------------------------------------------
-- 4. RLS: admins only
-- ------------------------------------------------------------
ALTER TABLE whatsapp_automation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_group_settings      ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_student_settings    ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_reminder_log        ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage whatsapp settings"       ON whatsapp_automation_settings;
DROP POLICY IF EXISTS "Admins manage whatsapp group settings" ON whatsapp_group_settings;
DROP POLICY IF EXISTS "Admins manage whatsapp student settings" ON whatsapp_student_settings;
DROP POLICY IF EXISTS "Admins read whatsapp log"              ON whatsapp_reminder_log;

CREATE POLICY "Admins manage whatsapp settings"         ON whatsapp_automation_settings FOR ALL USING ((SELECT is_arnoma_admin())) WITH CHECK ((SELECT is_arnoma_admin()));
CREATE POLICY "Admins manage whatsapp group settings"   ON whatsapp_group_settings      FOR ALL USING ((SELECT is_arnoma_admin())) WITH CHECK ((SELECT is_arnoma_admin()));
CREATE POLICY "Admins manage whatsapp student settings" ON whatsapp_student_settings    FOR ALL USING ((SELECT is_arnoma_admin())) WITH CHECK ((SELECT is_arnoma_admin()));
-- The log is read-only for admins; only the Edge Function (service role) writes it.
CREATE POLICY "Admins read whatsapp log"                ON whatsapp_reminder_log        FOR SELECT USING ((SELECT is_arnoma_admin()));

-- ============================================================
-- 5. Server-side scheduler (Supabase pg_cron + pg_net — no extra paid service)
--
-- This is a NEW, separate job. It does not touch Cron-job.org, the Cloudflare
-- Worker or the Green API webhook used by the attendance-poll automation.
--
-- BEFORE running this section:
--   a) Deploy the function:
--        supabase functions deploy whatsapp-reminders --no-verify-jwt --project-ref zlvnxvrzotamhpezqedr
--   b) Set a random scheduler secret (same value in both places):
--        supabase secrets set WHATSAPP_CRON_SECRET=<long-random-value> --project-ref zlvnxvrzotamhpezqedr
--        SELECT vault.create_secret('<same-long-random-value>', 'whatsapp_cron_secret');
--
-- The job fires every 5 minutes; the function itself returns immediately unless
-- the master switch is ON and a configured reminder slot is due.
-- ============================================================
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

DO $$
BEGIN
  PERFORM cron.unschedule('arnoma-whatsapp-reminders')
  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'arnoma-whatsapp-reminders');
END $$;

SELECT cron.schedule(
  'arnoma-whatsapp-reminders',
  '*/5 * * * *',
  $job$
  SELECT net.http_post(
    url     := 'https://zlvnxvrzotamhpezqedr.supabase.co/functions/v1/whatsapp-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'whatsapp_cron_secret' LIMIT 1)
    ),
    body    := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 120000
  );
  $job$
);
