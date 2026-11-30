-- ============================================================
-- GROUP ENROLLMENT BOUNDARIES + PERMANENT ENROLLMENT HISTORY
-- Every group enrollment starts fresh at its EXACT enrollment moment and leaving a group stops
-- FUTURE access only. Nothing already granted is revoked or deleted.
--
--  * students.group_enrolled_at / secondary_group_enrolled_at = exact moment (timestamptz) the student joined
--    their MAIN / SECOND group. students.group_since / secondary_group_since keep the same moment as an LA date
--    for the pages that count classes by day. All are stamped by trigger whenever a group changes
--    (any page, any code path).
--  * Group-wide notes / free-access grants only reach a student if they were PUBLISHED TO THE GROUP at or
--    after that exact moment (notes published earlier the same day never appear).
--  * When a student LEAVES a group (removed, replaced, or moved), the same trigger converts the
--    group notes they could see during that enrollment into permanent per-student grants, in the
--    same transaction as the group change. Those grants survive any later re-post/delete of the
--    group-wide rows, and notes published after the move never reach them.
--  * student_group_enrollments is an append-only record of EVERY enrollment period (open = still enrolled,
--    closed = removed), including repeated enrollment in the same group. Only the trigger writes to it.
-- Run in the Supabase SQL Editor (already applied through the CLI).
-- ============================================================

ALTER TABLE public.students ADD COLUMN IF NOT EXISTS group_since date;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS group_enrolled_at timestamptz;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS secondary_group_enrolled_at timestamptz;

UPDATE public.students
SET group_since = (COALESCE(created_at, now()) AT TIME ZONE 'America/Los_Angeles')::date
WHERE group_since IS NULL AND NULLIF(btrim(COALESCE(group_name, '')), '') IS NOT NULL;

UPDATE public.students
SET secondary_group_since = (COALESCE(created_at, now()) AT TIME ZONE 'America/Los_Angeles')::date
WHERE secondary_group_since IS NULL AND NULLIF(btrim(COALESCE(secondary_group_name, '')), '') IS NOT NULL;

-- Exact enrollment moments. Existing main groups started when the student record was created; an existing
-- second group (none yet) starts at the beginning of its recorded join day.
UPDATE public.students
SET group_enrolled_at = COALESCE(
      -- a recorded join day later than the creation day means the student moved into this group after being created
      CASE WHEN group_since > (COALESCE(created_at, now()) AT TIME ZONE 'America/Los_Angeles')::date
           THEN group_since::timestamp AT TIME ZONE 'America/Los_Angeles' END,
      created_at, group_since::timestamp AT TIME ZONE 'America/Los_Angeles', now())
WHERE group_enrolled_at IS NULL AND NULLIF(btrim(COALESCE(group_name, '')), '') IS NOT NULL;

UPDATE public.students
SET secondary_group_enrolled_at = COALESCE(secondary_group_since::timestamp AT TIME ZONE 'America/Los_Angeles', created_at, now())
WHERE secondary_group_enrolled_at IS NULL AND NULLIF(btrim(COALESCE(secondary_group_name, '')), '') IS NOT NULL;

-- ---------- helpers ----------
CREATE OR REPLACE FUNCTION public.arnoma_group_code(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(upper(regexp_replace(btrim(COALESCE(p, '')), '^[Gg]roup\s*', '')), '')
$$;

CREATE OR REPLACE FUNCTION public.arnoma_la_day_start(p date) RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$
  SELECT p::timestamp AT TIME ZONE 'America/Los_Angeles'
$$;

-- When the student joined p_group, to the exact moment (NULL = not a current member of it).
CREATE OR REPLACE FUNCTION public.arnoma_student_group_joined(
  p_group text,
  p_primary text, p_primary_enrolled_at timestamptz,
  p_secondary text, p_secondary_enrolled_at timestamptz,
  p_created timestamptz
) RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN public.arnoma_group_code(p_group) IS NULL THEN NULL
    WHEN public.arnoma_group_code(p_primary) = public.arnoma_group_code(p_group)
      THEN COALESCE(p_primary_enrolled_at, p_created)
    WHEN public.arnoma_group_code(p_secondary) = public.arnoma_group_code(p_group)
      THEN COALESCE(p_secondary_enrolled_at, p_created)
    ELSE NULL
  END
$$;

-- ---------- stamp the exact enrollment moment whenever a group changes ----------
CREATE OR REPLACE FUNCTION public.arnoma_students_enrollment_dates() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  la_zone constant text := 'America/Los_Angeles';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF public.arnoma_group_code(NEW.group_name) IS NOT NULL THEN
      NEW.group_enrolled_at := COALESCE(NEW.group_enrolled_at, NEW.created_at, now());
    END IF;
    IF public.arnoma_group_code(NEW.secondary_group_name) IS NOT NULL THEN
      NEW.secondary_group_enrolled_at := COALESCE(NEW.secondary_group_enrolled_at, now());
    END IF;
  ELSE
    -- A group the student already had in the OTHER slot (swap, or second group promoted to main) keeps its
    -- original enrollment moment; now() is only used for a group that is new to the student.
    IF public.arnoma_group_code(NEW.group_name) IS DISTINCT FROM public.arnoma_group_code(OLD.group_name) THEN
      NEW.group_enrolled_at := CASE
        WHEN public.arnoma_group_code(NEW.group_name) IS NULL THEN NULL
        WHEN public.arnoma_group_code(NEW.group_name) = public.arnoma_group_code(OLD.secondary_group_name)
          THEN COALESCE(OLD.secondary_group_enrolled_at, OLD.created_at, now())
        ELSE now()
      END;
    END IF;

    IF public.arnoma_group_code(NEW.secondary_group_name) IS DISTINCT FROM public.arnoma_group_code(OLD.secondary_group_name) THEN
      NEW.secondary_group_enrolled_at := CASE
        WHEN public.arnoma_group_code(NEW.secondary_group_name) IS NULL THEN NULL
        WHEN public.arnoma_group_code(NEW.secondary_group_name) = public.arnoma_group_code(OLD.group_name)
          THEN COALESCE(OLD.group_enrolled_at, OLD.created_at, now())
        ELSE now()
      END;
    END IF;
  END IF;

  -- The LA calendar day of each moment, for pages that count classes by day
  IF NEW.group_enrolled_at IS NOT NULL THEN
    NEW.group_since := (NEW.group_enrolled_at AT TIME ZONE la_zone)::date;
  ELSIF public.arnoma_group_code(NEW.group_name) IS NULL THEN
    NEW.group_since := NULL;
  END IF;
  IF NEW.secondary_group_enrolled_at IS NOT NULL THEN
    NEW.secondary_group_since := (NEW.secondary_group_enrolled_at AT TIME ZONE la_zone)::date;
  ELSIF public.arnoma_group_code(NEW.secondary_group_name) IS NULL THEN
    NEW.secondary_group_since := NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_students_enrollment_dates ON public.students;
CREATE TRIGGER trg_students_enrollment_dates
  BEFORE INSERT OR UPDATE ON public.students
  FOR EACH ROW EXECUTE FUNCTION public.arnoma_students_enrollment_dates();

-- ---------- leaving a group keeps what was already granted ----------
CREATE OR REPLACE FUNCTION public.arnoma_snapshot_group_access_on_leave() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  leaving record;
BEGIN
  FOR leaving IN
    SELECT g.grp, g.since
    FROM (VALUES
      (OLD.group_name,           COALESCE(OLD.group_enrolled_at, OLD.created_at)),
      (OLD.secondary_group_name, COALESCE(OLD.secondary_group_enrolled_at, OLD.created_at))
    ) AS g(grp, since)
    WHERE public.arnoma_group_code(g.grp) IS NOT NULL
      AND public.arnoma_group_code(g.grp) IS DISTINCT FROM public.arnoma_group_code(NEW.group_name)
      AND public.arnoma_group_code(g.grp) IS DISTINCT FROM public.arnoma_group_code(NEW.secondary_group_name)
  LOOP
    -- Notes published to the group during THIS enrollment become permanent per-student grants.
    -- An explicit admin block for this student (is_accessible = false, whatever group spelling it was stored with)
    -- is never overridden.
    INSERT INTO public.student_note_permissions (note_id, student_id, group_name, is_accessible, class_date, granted_by)
    SELECT DISTINCT ON (p.note_id)
           p.note_id, OLD.id, public.arnoma_group_code(leaving.grp), true, p.class_date, p.granted_by
    FROM public.student_note_permissions p
    WHERE p.student_id IS NULL
      AND p.is_accessible = true
      AND public.arnoma_group_code(p.group_name) = public.arnoma_group_code(leaving.grp)
      AND p.created_at >= leaving.since
      AND NOT EXISTS (
        SELECT 1 FROM public.student_note_permissions r
        WHERE r.student_id = OLD.id AND r.note_id = p.note_id AND r.is_accessible = false
      )
    ORDER BY p.note_id, p.created_at
    ON CONFLICT (note_id, student_id, group_name) DO NOTHING;

    -- Same for group-wide free-access grants.
    INSERT INTO public.note_free_access (note_id, access_type, student_id, created_by, class_date)
    SELECT n.note_id, 'individual', OLD.id, n.created_by, n.class_date
    FROM public.note_free_access n
    WHERE n.access_type = 'group'
      AND public.arnoma_group_code(n.group_letter) = public.arnoma_group_code(leaving.grp)
      AND n.created_at >= leaving.since
    ON CONFLICT (note_id, student_id) DO NOTHING;
  END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_students_snapshot_access_on_leave ON public.students;
CREATE TRIGGER trg_students_snapshot_access_on_leave
  AFTER UPDATE OF group_name, secondary_group_name ON public.students
  FOR EACH ROW
  WHEN (OLD.group_name IS DISTINCT FROM NEW.group_name OR OLD.secondary_group_name IS DISTINCT FROM NEW.secondary_group_name)
  EXECUTE FUNCTION public.arnoma_snapshot_group_access_on_leave();

-- ---------- permanent enrollment history ----------
-- One row per enrollment PERIOD of a student in a group. ended_at NULL = still enrolled. A student can have many
-- periods for the same group (left and re-enrolled). Rows are never deleted or edited by the app: the trigger
-- below is the only writer (admins can read, nobody can write through the API).
CREATE TABLE IF NOT EXISTS public.student_group_enrollments (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id  bigint NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  group_code  text   NOT NULL,
  slot        text   NOT NULL CHECK (slot IN ('primary', 'secondary')),
  enrolled_at timestamptz NOT NULL,
  ended_at    timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at >= enrolled_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_student_group_enrollments_open
  ON public.student_group_enrollments (student_id, group_code) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_student_group_enrollments_student
  ON public.student_group_enrollments (student_id, enrolled_at);

ALTER TABLE public.student_group_enrollments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins read enrollment history" ON public.student_group_enrollments;
CREATE POLICY "Admins read enrollment history" ON public.student_group_enrollments
  FOR SELECT USING ( (SELECT is_arnoma_admin()) );
DROP POLICY IF EXISTS "Students read own enrollment history" ON public.student_group_enrollments;
CREATE POLICY "Students read own enrollment history" ON public.student_group_enrollments
  FOR SELECT USING (student_id IN (
    SELECT s.id FROM public.students s
    WHERE s.auth_user_id = auth.uid()
       OR lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))
  ));

-- Keeps the history in step with students.group_name / secondary_group_name (any page, any code path).
CREATE OR REPLACE FUNCTION public.arnoma_record_group_enrollments() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  now_ts timestamptz := now();
  cur record;
BEGIN
  -- Close periods whose group (or slot) changed
  IF TG_OP = 'UPDATE' THEN
    UPDATE public.student_group_enrollments e
    SET ended_at = GREATEST(now_ts, e.enrolled_at)
    WHERE e.student_id = NEW.id AND e.ended_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM (VALUES ('primary', NEW.group_name), ('secondary', NEW.secondary_group_name)) AS c(slot, grp)
        WHERE c.slot = e.slot AND public.arnoma_group_code(c.grp) = e.group_code
      );
  END IF;

  -- Open a period for every current group that has none. A group that just moved between slots (swap / promotion)
  -- starts its new period now, so periods never overlap; otherwise it starts at the student's enrollment moment.
  FOR cur IN
    SELECT c.slot, public.arnoma_group_code(c.grp) AS code, c.enrolled_at
    FROM (VALUES
      ('primary',   NEW.group_name,           COALESCE(NEW.group_enrolled_at, NEW.created_at, now_ts)),
      ('secondary', NEW.secondary_group_name, COALESCE(NEW.secondary_group_enrolled_at, now_ts))
    ) AS c(slot, grp, enrolled_at)
    WHERE public.arnoma_group_code(c.grp) IS NOT NULL
  LOOP
    INSERT INTO public.student_group_enrollments (student_id, group_code, slot, enrolled_at)
    VALUES (
      NEW.id, cur.code, cur.slot,
      CASE WHEN EXISTS (
             SELECT 1 FROM public.student_group_enrollments x
             WHERE x.student_id = NEW.id AND x.group_code = cur.code AND x.ended_at = now_ts
           ) THEN now_ts ELSE cur.enrolled_at END
    )
    ON CONFLICT (student_id, group_code) WHERE ended_at IS NULL DO NOTHING;
  END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_students_record_group_enrollments ON public.students;
DROP TRIGGER IF EXISTS trg_students_record_group_enrollments_ins ON public.students;
DROP TRIGGER IF EXISTS trg_students_record_group_enrollments_upd ON public.students;
CREATE TRIGGER trg_students_record_group_enrollments_ins
  AFTER INSERT ON public.students
  FOR EACH ROW EXECUTE FUNCTION public.arnoma_record_group_enrollments();
CREATE TRIGGER trg_students_record_group_enrollments_upd
  AFTER UPDATE OF group_name, secondary_group_name ON public.students
  FOR EACH ROW
  WHEN (OLD.group_name IS DISTINCT FROM NEW.group_name OR OLD.secondary_group_name IS DISTINCT FROM NEW.secondary_group_name)
  EXECUTE FUNCTION public.arnoma_record_group_enrollments();

-- One-time backfill: everyone currently enrolled gets an open period (history before this table is unknown).
INSERT INTO public.student_group_enrollments (student_id, group_code, slot, enrolled_at)
SELECT s.id, public.arnoma_group_code(s.group_name), 'primary', COALESCE(s.group_enrolled_at, s.created_at, now())
FROM public.students s
WHERE public.arnoma_group_code(s.group_name) IS NOT NULL
ON CONFLICT (student_id, group_code) WHERE ended_at IS NULL DO NOTHING;

INSERT INTO public.student_group_enrollments (student_id, group_code, slot, enrolled_at)
SELECT s.id, public.arnoma_group_code(s.secondary_group_name), 'secondary', COALESCE(s.secondary_group_enrolled_at, now())
FROM public.students s
WHERE public.arnoma_group_code(s.secondary_group_name) IS NOT NULL
ON CONFLICT (student_id, group_code) WHERE ended_at IS NULL DO NOTHING;

-- ---------- access rules: group notes only from the join day onward ----------
-- note_assignments
ALTER POLICY "Students can view assigned notes" ON public.note_assignments
USING (
  (deleted_at IS NULL) AND (EXISTS (
    SELECT 1 FROM public.students
    WHERE (students.email = (auth.jwt() ->> 'email'::text))
      AND (students.show_in_grid IS TRUE)
      AND public.arnoma_student_group_joined(
            note_assignments.group_id, students.group_name, students.group_enrolled_at,
            students.secondary_group_name, students.secondary_group_enrolled_at, students.created_at) IS NOT NULL
      AND (note_assignments.assigned_at IS NULL
           OR public.arnoma_student_group_joined(
                note_assignments.group_id, students.group_name, students.group_enrolled_at,
                students.secondary_group_name, students.secondary_group_enrolled_at, students.created_at) <= note_assignments.assigned_at)
  ))
);

-- note_free_access
ALTER POLICY "Students can view free access" ON public.note_free_access
USING (
  (
    (access_type = 'individual'::text) AND (student_id IN (
      SELECT students.id FROM public.students
      WHERE (students.auth_user_id = auth.uid())
         OR (lower(TRIM(BOTH FROM students.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text))))
    ))
  )
  OR (
    (access_type = 'group'::text) AND (EXISTS (
      SELECT 1 FROM public.students s
      WHERE ((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))
        AND public.arnoma_student_group_joined(
              note_free_access.group_letter, s.group_name, s.group_enrolled_at,
              s.secondary_group_name, s.secondary_group_enrolled_at, s.created_at) <= note_free_access.created_at
    ))
  )
  OR (
    (access_type = 'group'::text) AND (class_date IS NOT NULL) AND (EXISTS (
      SELECT 1
      FROM (public.payment_records pr
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (pr.student_id = s.id)
        AND (lower(TRIM(BOTH FROM pr.payment_method)) = 'manual_enrollment'::text)
        AND (pr.notes IS NOT NULL)
        AND (upper(regexp_replace(TRIM(BOTH FROM pr.notes), '^[Gg]roup\s*'::text, ''::text))
             = upper(regexp_replace(TRIM(BOTH FROM note_free_access.group_letter), '^[Gg]roup\s*'::text, ''::text)))
        AND (pr.date = note_free_access.class_date)
    ))
  )
  OR ( SELECT is_arnoma_admin() AS is_arnoma_admin)
);

-- student_note_permissions
ALTER POLICY "Students can read own permissions" ON public.student_note_permissions
USING (
  (student_id IN (
    SELECT students.id FROM public.students
    WHERE (students.auth_user_id = auth.uid())
       OR (lower(TRIM(BOTH FROM students.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text))))
  ))
  OR (
    (student_id IS NULL) AND (EXISTS (
      SELECT 1 FROM public.students s
      WHERE ((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))
        AND public.arnoma_student_group_joined(
              student_note_permissions.group_name, s.group_name, s.group_enrolled_at,
              s.secondary_group_name, s.secondary_group_enrolled_at, s.created_at) <= student_note_permissions.created_at
    ))
  )
  OR (
    (student_id IS NULL) AND (class_date IS NOT NULL) AND (EXISTS (
      SELECT 1
      FROM (public.payment_records pr
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (pr.student_id = s.id)
        AND (lower(TRIM(BOTH FROM pr.payment_method)) = 'manual_enrollment'::text)
        AND (pr.notes IS NOT NULL)
        AND (upper(regexp_replace(TRIM(BOTH FROM pr.notes), '^[Gg]roup\s*'::text, ''::text))
             = upper(regexp_replace(TRIM(BOTH FROM student_note_permissions.group_name), '^[Gg]roup\s*'::text, ''::text)))
        AND (pr.date = student_note_permissions.class_date)
    ))
  )
  OR ( SELECT is_arnoma_admin() AS is_arnoma_admin)
);

-- student_notes
ALTER POLICY "Students can view accessible notes" ON public.student_notes
USING (
  (deleted = false) AND (
    -- individual free access
    (id IN (
      SELECT nfa.note_id
      FROM (public.note_free_access nfa
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (nfa.access_type = 'individual'::text) AND (nfa.student_id = s.id)
    ))
    -- group free access, only grants published after the student joined that group
    OR (id IN (
      SELECT nfa.note_id
      FROM (public.note_free_access nfa
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (nfa.access_type = 'group'::text)
        AND public.arnoma_student_group_joined(
              nfa.group_letter, s.group_name, s.group_enrolled_at,
              s.secondary_group_name, s.secondary_group_enrolled_at, s.created_at) <= nfa.created_at
    ))
    -- per-student permission rows (permanent grants)
    OR (id IN (
      SELECT snp.note_id
      FROM (public.student_note_permissions snp
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (snp.is_accessible = true) AND (snp.student_id = s.id)
    ))
    -- group-wide permission rows: current groups only, published on/after the join day
    OR (EXISTS (
      SELECT 1
      FROM (public.student_note_permissions snp
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (snp.note_id = student_notes.id)
        AND (snp.is_accessible = true)
        AND (snp.student_id IS NULL)
        AND public.arnoma_student_group_joined(
              snp.group_name, s.group_name, s.group_enrolled_at,
              s.secondary_group_name, s.secondary_group_enrolled_at, s.created_at) <= snp.created_at
    ))
    -- manual enrollment (one-time cross-group add)
    OR (EXISTS (
      SELECT 1
      FROM ((public.student_note_permissions snp
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
        JOIN public.payment_records pr ON (((pr.student_id = s.id)
          AND (lower(TRIM(BOTH FROM pr.payment_method)) = 'manual_enrollment'::text)
          AND (pr.notes IS NOT NULL)
          AND (upper(regexp_replace(TRIM(BOTH FROM pr.notes), '^[Gg]roup\s*'::text, ''::text))
               = upper(regexp_replace(COALESCE(snp.group_name, ''::text), '^[Gg]roup\s*'::text, ''::text)))
          AND (pr.date = snp.class_date))))
      WHERE (snp.note_id = student_notes.id) AND (snp.is_accessible = true) AND (snp.student_id IS NULL)
    ))
    OR ( SELECT is_arnoma_admin() AS is_arnoma_admin)
  )
);

-- superseded: the join moment is now a timestamp (see arnoma_student_group_joined above)
DROP FUNCTION IF EXISTS public.arnoma_student_group_joined(text, text, date, text, date, timestamptz);
DROP FUNCTION IF EXISTS public.arnoma_student_group_since(text, text, text, date, timestamptz);

-- ---------- speed: let the leave-snapshot find a group's published rows without scanning every permission ----------
CREATE INDEX IF NOT EXISTS idx_snp_group_code_published
  ON public.student_note_permissions (public.arnoma_group_code(group_name), created_at)
  WHERE student_id IS NULL AND is_accessible = true;
CREATE INDEX IF NOT EXISTS idx_nfa_group_code_published
  ON public.note_free_access (public.arnoma_group_code(group_letter), created_at)
  WHERE access_type = 'group';
ANALYZE public.student_note_permissions;
ANALYZE public.note_free_access;
