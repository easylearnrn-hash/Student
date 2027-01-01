-- A student added to ONE class of another group ("Add a student" in the Calendar) may read whether that class was
-- canceled, so the portal does not show a canceled class as unpaid. Nothing else of that group becomes readable.
DROP POLICY IF EXISTS "Students can view skipped classes they were added to" ON public.skipped_classes;
CREATE POLICY "Students can view skipped classes they were added to"
ON public.skipped_classes
FOR SELECT
TO authenticated
USING (
  (group_name, class_date) IN (
    SELECT pr.notes, pr.date
    FROM public.payment_records pr
    JOIN public.students s ON s.id = pr.student_id
    WHERE s.auth_user_id = (SELECT auth.uid())
      AND pr.payment_method = 'manual_enrollment'
      AND pr.notes IS NOT NULL
  )
);
