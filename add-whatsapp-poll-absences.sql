-- ============================================================
-- WhatsApp AUTOMATED POLLS — mark a student absent in the Calendar when they vote "I will be absent"
-- (run AFTER add-whatsapp-poll-responses.sql; safe to re-run)
--
-- When a student votes for the answer configured in `response_absent_option`, the Edge Function `whatsapp-polls`
-- (after all its usual poll / day / membership checks) adds a row
-- to the existing `student_absences` table — exactly the row Calendar-NEW.html creates with "Mark absent".
-- Admins reverse it the way they do today ("Remove absent status" deletes that row).
--
-- Adds: 1 column on whatsapp_poll_automations, 1 column on whatsapp_poll_response_events, 1 ledger table.
-- Does NOT change student_absences, its policies, or any Calendar code.
-- ============================================================

ALTER TABLE whatsapp_poll_automations
  ADD COLUMN IF NOT EXISTS response_absent_option TEXT;   -- NULL = never mark anyone absent

ALTER TABLE whatsapp_poll_response_events
  ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT 'message';  -- 'message' (private answer) | 'absence' (Calendar absence)

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_poll_response_events_action_chk') THEN
    ALTER TABLE whatsapp_poll_response_events ADD CONSTRAINT whatsapp_poll_response_events_action_chk CHECK (action IN ('message','absence'));
  END IF;
END $$;

-- ------------------------------------------------------------
-- Ledger: one row per (student, class date) the automation has handled.
-- This is what stops an absence that an ADMIN removed from being re-applied the next time
-- the student's vote webhook arrives (every new vote re-sends all earlier votes).
--   reverted_at IS NULL     → automation marked the student absent (an admin reversal leaves this NULL on purpose,
--                              so the student is not marked again)
--   reverted_at IS NOT NULL → the student changed their answer and the automation removed its own absence;
--                              voting "absent" again re-applies it
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_poll_auto_absences (
  id             BIGSERIAL    PRIMARY KEY,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  student_id     BIGINT       NOT NULL,
  class_date     DATE         NOT NULL,
  automation_id  UUID         REFERENCES whatsapp_poll_automations(id) ON DELETE SET NULL,
  chat_id        TEXT         NOT NULL,
  reverted_at    TIMESTAMPTZ,
  UNIQUE (student_id, class_date)
);

ALTER TABLE whatsapp_poll_auto_absences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read whatsapp poll auto absences" ON whatsapp_poll_auto_absences;
CREATE POLICY "Admins read whatsapp poll auto absences" ON whatsapp_poll_auto_absences FOR SELECT USING ((SELECT is_arnoma_admin()));

-- ------------------------------------------------------------
-- Turn it on for the three migrated polls: the "No, I will be absent ❌" answer marks the student absent.
-- (Switch it off per poll in WhatsApp → Automated Polls → Response message.)
-- ------------------------------------------------------------
UPDATE whatsapp_poll_automations
SET response_absent_option = 'No, I will be absent ❌'
WHERE legacy_cron_job LIKE 'cron-job.org · %'
  AND response_absent_option IS NULL
  AND options ? 'No, I will be absent ❌';
