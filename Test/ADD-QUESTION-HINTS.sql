BEGIN;
CREATE TABLE IF NOT EXISTS question_hints (
  question_id    BIGINT PRIMARY KEY,
  hint_hard      TEXT NOT NULL,
  hint_moderate  TEXT NOT NULL,
  hint_easy      TEXT NOT NULL,
  source_note    TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE question_hints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON question_hints FROM anon, authenticated, PUBLIC;
-- No policies: the table cannot be read or written through the API. Students get ONE hint level at a time through the function below.

CREATE OR REPLACE FUNCTION get_question_hint(p_question_id BIGINT, p_level INT)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE p_level WHEN 1 THEN h.hint_hard WHEN 2 THEN h.hint_moderate WHEN 3 THEN h.hint_easy END
  FROM question_hints h WHERE h.question_id = p_question_id;
$$;
REVOKE ALL ON FUNCTION get_question_hint(BIGINT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_question_hint(BIGINT, INT) TO anon, authenticated;

-- Which of these questions have hints (so the page can tell the student when none exist)
CREATE OR REPLACE FUNCTION questions_with_hints(p_ids BIGINT[])
RETURNS BIGINT[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(array_agg(question_id), ARRAY[]::BIGINT[]) FROM question_hints WHERE question_id = ANY (p_ids);
$$;
REVOKE ALL ON FUNCTION questions_with_hints(BIGINT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION questions_with_hints(BIGINT[]) TO anon, authenticated;
COMMIT;
