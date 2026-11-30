-- ============================================================
-- SECOND GROUP FOR STUDENTS
-- A student can now belong to two groups at once. students.group_name stays the
-- PRIMARY group; students.secondary_group_name is the second one.
--   secondary_group_since = day the student joined the second group, so notes posted
--   before that day are not retroactively visible (same rule students.created_at gives
--   the primary group).
-- Run in the Supabase SQL Editor (already applied through the CLI).
-- ============================================================

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS secondary_group_name text,
  ADD COLUMN IF NOT EXISTS secondary_group_since date;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'students_secondary_group_differs'
  ) THEN
    ALTER TABLE public.students
      ADD CONSTRAINT students_secondary_group_differs CHECK (
        secondary_group_name IS NULL
        OR upper(regexp_replace(secondary_group_name, '^[Gg]roup\s*', ''))
           <> upper(regexp_replace(COALESCE(group_name, ''), '^[Gg]roup\s*', ''))
      );
  END IF;
END $$;

-- Timestamp the student joined p_group (NULL = not a member of it).
-- Primary group: students.created_at. Secondary group: secondary_group_since (else created_at).
CREATE OR REPLACE FUNCTION public.arnoma_student_group_since(
  p_group text,
  p_primary text,
  p_secondary text,
  p_secondary_since date,
  p_created timestamptz
) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN p_group IS NULL THEN NULL
    WHEN upper(regexp_replace(COALESCE(p_primary, ''), '^[Gg]roup\s*', ''))
       = upper(regexp_replace(p_group, '^[Gg]roup\s*', '')) THEN p_created
    WHEN p_secondary IS NOT NULL
     AND upper(regexp_replace(p_secondary, '^[Gg]roup\s*', ''))
       = upper(regexp_replace(p_group, '^[Gg]roup\s*', '')) THEN COALESCE(p_secondary_since::timestamptz, p_created)
    ELSE NULL
  END
$$;

-- ---------- class_tags ----------
ALTER POLICY "Students can view their group tags" ON public.class_tags
USING (
  group_name IN (
    SELECT g FROM public.students s CROSS JOIN LATERAL unnest(ARRAY[s.group_name, s.secondary_group_name]) AS g
    WHERE s.auth_user_id = auth.uid()
  )
);

-- ---------- group_notes ----------
ALTER POLICY "Students can view group notes" ON public.group_notes
USING (
  (deleted_at IS NULL) AND (group_id IN (
    SELECT g FROM public.students s CROSS JOIN LATERAL unnest(ARRAY[s.group_name, s.secondary_group_name]) AS g
    WHERE (s.email = (auth.jwt() ->> 'email'::text)) AND (group_notes.deleted_at IS NULL)
  ))
);

-- ---------- groups ----------
ALTER POLICY "Students can view groups" ON public.groups
USING (
  (group_name IN (
    SELECT g FROM public.students s CROSS JOIN LATERAL unnest(ARRAY[s.group_name, s.secondary_group_name]) AS g
    WHERE s.auth_user_id = auth.uid()
  )) OR is_arnoma_admin()
);

-- ---------- skipped_classes ----------
ALTER POLICY "Students can view their group skipped classes" ON public.skipped_classes
USING (
  (group_name IN (
    SELECT g FROM public.students s CROSS JOIN LATERAL unnest(ARRAY[s.group_name, s.secondary_group_name]) AS g
    WHERE s.auth_user_id = auth.uid()
  )) OR is_arnoma_admin()
);

-- ---------- note_assignments ----------
ALTER POLICY "Students can view assigned notes" ON public.note_assignments
USING (
  (deleted_at IS NULL) AND (EXISTS (
    SELECT 1 FROM public.students
    WHERE (students.email = (auth.jwt() ->> 'email'::text))
      AND (students.show_in_grid IS TRUE)
      AND (
        upper(regexp_replace(COALESCE(students.group_name, ''::text), '^group\\s*'::text, ''::text))
          = upper(regexp_replace(COALESCE(note_assignments.group_id, ''::text), '^group\\s*'::text, ''::text))
        OR public.arnoma_student_group_since(
             note_assignments.group_id, students.group_name, students.secondary_group_name,
             students.secondary_group_since, students.created_at) IS NOT NULL
      )
  ))
);

-- ---------- note_free_access ----------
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
        AND public.arnoma_student_group_since(
              note_free_access.group_letter, s.group_name, s.secondary_group_name,
              s.secondary_group_since, s.created_at) <= note_free_access.created_at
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

-- ---------- student_note_permissions ----------
ALTER POLICY "Students can read own permissions" ON public.student_note_permissions
USING (
  (student_id IN (
    SELECT students.id FROM public.students
    WHERE (students.auth_user_id = auth.uid())
       OR (lower(TRIM(BOTH FROM students.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text))))
  ))
  OR (
    (student_id IS NULL) AND (
      (group_name IN (
        SELECT g FROM public.students s CROSS JOIN LATERAL unnest(ARRAY[s.group_name, s.secondary_group_name]) AS g
        WHERE (s.auth_user_id = auth.uid()) OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text))))
      ))
      OR (group_name IN (
        SELECT replace(g, 'Group '::text, ''::text) FROM public.students s CROSS JOIN LATERAL unnest(ARRAY[s.group_name, s.secondary_group_name]) AS g
        WHERE (s.auth_user_id = auth.uid()) OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text))))
      ))
      OR (group_name IN (
        SELECT ('Group '::text || replace(g, 'Group '::text, ''::text)) FROM public.students s CROSS JOIN LATERAL unnest(ARRAY[s.group_name, s.secondary_group_name]) AS g
        WHERE (s.auth_user_id = auth.uid()) OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text))))
      ))
    )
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

-- ---------- student_notes ----------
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
    -- group free access (primary OR secondary group, only notes created after joining that group)
    OR (id IN (
      SELECT nfa.note_id
      FROM (public.note_free_access nfa
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (nfa.access_type = 'group'::text)
        AND public.arnoma_student_group_since(
              nfa.group_letter, s.group_name, s.secondary_group_name,
              s.secondary_group_since, s.created_at) <= nfa.created_at
    ))
    -- per-student permission rows
    OR (id IN (
      SELECT snp.note_id
      FROM (public.student_note_permissions snp
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (snp.is_accessible = true) AND (snp.student_id = s.id)
    ))
    -- group-level permission rows (primary OR secondary group)
    OR (EXISTS (
      SELECT 1
      FROM (public.student_note_permissions snp
        JOIN public.students s ON (((s.auth_user_id = auth.uid())
          OR (lower(TRIM(BOTH FROM s.email)) = lower(TRIM(BOTH FROM (auth.jwt() ->> 'email'::text)))))))
      WHERE (snp.note_id = student_notes.id)
        AND (snp.is_accessible = true)
        AND (snp.student_id IS NULL)
        AND public.arnoma_student_group_since(
              snp.group_name, s.group_name, s.secondary_group_name,
              s.secondary_group_since, s.created_at) <= student_notes.created_at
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
