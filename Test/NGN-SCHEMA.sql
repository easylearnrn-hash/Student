-- ============================================================================
-- NGN-SCHEMA.sql  -  Next Generation NCLEX (NGN) question support
-- Run once in the Supabase SQL Editor for project zlvnxvrzotamhpezqedr, BEFORE any INSERT-NGN-*.sql file.
--
-- ADDITIVE ONLY. It adds 7 nullable/defaulted columns to test_questions, 3 indexes and 1 read-only function.
-- It does not alter, rename or delete any existing column, row, policy, trigger or function.
-- Every existing question automatically becomes question_format = 'standard' (metadata-only default).
-- Safe to re-run (IF NOT EXISTS / CREATE OR REPLACE).
--
-- DATA MODEL
--   question_format   'standard' (every existing question) | 'ngn'
--   ngn_type          bowtie | trend | matrix_mc | matrix_mr | sata | select_n | grouping | dd_cloze | dd_rationale |
--                     dd_table | dnd_cloze | dnd_rationale | highlight_text | highlight_table
--   ngn_data          the complete question definition (renderer + answer key + rationales); see ngn/validate_ngn.py
--   ngn_key           stable unique key ('<topic slug>:<item key>') that makes the INSERT scripts safe to re-run
--   case_study_id     groups the six steps of an unfolding case study (NULL for standalone questions)
--   case_step         1..6 = Recognize Cues, Analyze Cues, Prioritize Hypotheses, Generate Solutions, Take Action, Evaluate Outcomes
--   scoring_method    zero_one | plus_minus | rationale
--
-- NGN rows are inserted with test_id = NULL on purpose: the practice-test page (test.html) selects by topic_id, while
-- the older pages that select by test_id (Student-Test.html, Tests-Library.html) never see them.
--
-- ROLLBACK (removes only NGN content and the new columns):
--   DELETE FROM test_questions WHERE question_format = 'ngn';
--   DROP FUNCTION IF EXISTS public.get_topic_question_counts_by_format();
--   ALTER TABLE test_questions DROP COLUMN IF EXISTS scoring_method, DROP COLUMN IF EXISTS case_step,
--     DROP COLUMN IF EXISTS case_study_id, DROP COLUMN IF EXISTS ngn_key, DROP COLUMN IF EXISTS ngn_data,
--     DROP COLUMN IF EXISTS ngn_type, DROP COLUMN IF EXISTS question_format;
-- ============================================================================

BEGIN;

ALTER TABLE public.test_questions
  ADD COLUMN IF NOT EXISTS question_format text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS ngn_type        text,
  ADD COLUMN IF NOT EXISTS ngn_data        jsonb,
  ADD COLUMN IF NOT EXISTS ngn_key         text,
  ADD COLUMN IF NOT EXISTS case_study_id   text,
  ADD COLUMN IF NOT EXISTS case_step       smallint,
  ADD COLUMN IF NOT EXISTS scoring_method  text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_test_questions_ngn') THEN
    ALTER TABLE public.test_questions ADD CONSTRAINT chk_test_questions_ngn CHECK (
      question_format IN ('standard', 'ngn')
      AND (question_format = 'standard' OR (ngn_type IS NOT NULL AND ngn_data IS NOT NULL))
      AND (case_step IS NULL OR case_step BETWEEN 1 AND 6)
      AND (scoring_method IS NULL OR scoring_method IN ('zero_one', 'plus_minus', 'rationale'))
      AND (ngn_type IS NULL OR ngn_type IN ('bowtie','trend','matrix_mc','matrix_mr','sata','select_n','grouping',
           'dd_cloze','dd_rationale','dd_table','dnd_cloze','dnd_rationale','highlight_text','highlight_table'))
    ) NOT VALID;  -- NOT VALID: existing rows are not scanned; every new/updated row is checked
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_test_questions_ngn_key
  ON public.test_questions (ngn_key) WHERE ngn_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_test_questions_topic_format
  ON public.test_questions (topic_id, question_format) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_test_questions_case
  ON public.test_questions (case_study_id, case_step) WHERE case_study_id IS NOT NULL;

-- Question count per topic and format (the test setup shows the exact number for NGN Only / No NGN / Mixed).
-- Read-only, runs with the caller's own permissions, so Row Level Security applies as for a normal select.
-- get_topic_question_counts() is left exactly as it was.
CREATE OR REPLACE FUNCTION public.get_topic_question_counts_by_format()
RETURNS TABLE (topic_id uuid, question_format text, question_count bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT q.topic_id, q.question_format, count(*)::bigint
  FROM public.test_questions q
  WHERE q.is_active = true AND q.topic_id IS NOT NULL
  GROUP BY q.topic_id, q.question_format;
$$;

GRANT EXECUTE ON FUNCTION public.get_topic_question_counts_by_format() TO anon, authenticated;

COMMIT;

-- VERIFY (expected: every pre-existing row is 'standard'; no existing row changed)
--   SELECT question_format, count(*) FROM test_questions GROUP BY 1;
