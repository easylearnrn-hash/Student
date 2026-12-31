-- Closes tables that visitors or students could read or change. Applied 2026-12-31.
-- Only access rules, two views, three functions and three triggers change. No rows are deleted.

-- ── helper: is the signed-in user one of our students? (anyone can create a login, so "authenticated" is not enough) ──
CREATE OR REPLACE FUNCTION public.is_arnoma_student() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM students WHERE auth_user_id::text = auth.uid()::text)
$$;

-- ── administrators only ──
DO $$
DECLARE t text; p record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'email_history','sent_emails','transcripts','applications','registrations','acnhs_students','student_grades',
    'student_grades_calculator','admin_users','email_configuration','email_forwarding_rules','user_activity_log',
    'user_tasks','auto_reminder_paused','note_purchases','ignored_fuchsia_payments'
  ] LOOP
    FOR p IN SELECT policyname FROM pg_policies
             WHERE schemaname = 'public' AND tablename = t AND roles <> '{service_role}' LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY "Administrators only" ON public.%I FOR ALL TO authenticated USING ((SELECT is_arnoma_admin())) WITH CHECK ((SELECT is_arnoma_admin()))', t);
  END LOOP;
END $$;

-- ── waiting list: visitors may sign up, only administrators may read or change ──
DROP POLICY IF EXISTS "Allow authenticated delete on student_waiting_list" ON public.student_waiting_list;
DROP POLICY IF EXISTS "Allow authenticated to delete" ON public.student_waiting_list;
DROP POLICY IF EXISTS "Allow authenticated read on student_waiting_list" ON public.student_waiting_list;
DROP POLICY IF EXISTS "Allow authenticated to read" ON public.student_waiting_list;
DROP POLICY IF EXISTS "Allow authenticated to update" ON public.student_waiting_list;
DROP POLICY IF EXISTS "Allow authenticated update on student_waiting_list" ON public.student_waiting_list;
CREATE POLICY "Administrators manage the waiting list" ON public.student_waiting_list FOR ALL TO authenticated
  USING ((SELECT is_arnoma_admin())) WITH CHECK ((SELECT is_arnoma_admin()));

-- Names and phone numbers typed into the public forms never need < or >
CREATE OR REPLACE FUNCTION public.strip_markup_from_signup() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE k text; v text; j jsonb := to_jsonb(NEW);
BEGIN
  FOR k, v IN SELECT key, value #>> '{}' FROM jsonb_each(j) WHERE jsonb_typeof(value) = 'string' LOOP
    IF v ~ '[<>]' THEN j := jsonb_set(j, ARRAY[k], to_jsonb(regexp_replace(v, '[<>]', '', 'g'))); END IF;
  END LOOP;
  RETURN jsonb_populate_record(NEW, j);
END $$;
DROP TRIGGER IF EXISTS trg_strip_markup ON public.student_waiting_list;
CREATE TRIGGER trg_strip_markup BEFORE INSERT OR UPDATE ON public.student_waiting_list FOR EACH ROW EXECUTE FUNCTION public.strip_markup_from_signup();
DROP TRIGGER IF EXISTS trg_strip_markup ON public.subscribers;
CREATE TRIGGER trg_strip_markup BEFORE INSERT OR UPDATE ON public.subscribers FOR EACH ROW EXECUTE FUNCTION public.strip_markup_from_signup();

-- ── payments, credit and student records ──
DROP POLICY IF EXISTS "Anon can insert payments" ON public.payments;
DROP POLICY IF EXISTS "Anon can update payments by gmail_id" ON public.payments;
DROP POLICY IF EXISTS "Students can insert own stripe payments" ON public.payment_records; -- recorded by stripe-webhook
DROP POLICY IF EXISTS "Students can update own record" ON public.students;
DROP POLICY IF EXISTS "read" ON public.credit_log;
DROP POLICY IF EXISTS "credit_payments_insert" ON public.credit_payments;
CREATE POLICY "credit_payments_insert" ON public.credit_payments FOR INSERT TO authenticated WITH CHECK ((SELECT is_arnoma_admin()));

-- "Pay from credit": price and balance come from the database, never from the browser
CREATE OR REPLACE FUNCTION public.pay_classes_from_credit(p_student_id bigint, p_classes jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s students%ROWTYPE; item jsonb; v_date date; v_group text; v_second text;
  v_price numeric; v_balance numeric; v_amount numeric; v_count int := 0; v_total numeric := 0;
BEGIN
  SELECT * INTO s FROM students WHERE id = p_student_id FOR UPDATE;
  IF NOT FOUND OR NOT (is_arnoma_admin() OR s.auth_user_id::text IS NOT DISTINCT FROM auth.uid()::text) OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_classes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_classes) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Choose at least one class' USING ERRCODE = '22023';
  END IF;
  v_price := COALESCE(s.price_per_class::numeric, 50);
  v_balance := COALESCE(s.balance::numeric, 0);
  IF v_price <= 0 THEN RAISE EXCEPTION 'Invalid class price. Please contact admin.' USING ERRCODE = '22023'; END IF;
  IF v_balance <= 0 THEN RAISE EXCEPTION 'You have no credit available to apply.' USING ERRCODE = '22023'; END IF;
  v_second := NULLIF(upper(regexp_replace(trim(COALESCE(s.secondary_group_name, '')), '^group\s*', '', 'i')), '');

  FOR item IN SELECT * FROM jsonb_array_elements(p_classes) LOOP
    v_date := (item->>'date')::date;
    v_group := NULLIF(upper(trim(COALESCE(item->>'group', ''))), '');
    IF v_group IS NOT NULL AND v_group IS DISTINCT FROM v_second THEN
      RAISE EXCEPTION 'That class is not in your groups' USING ERRCODE = '22023';
    END IF;
    CONTINUE WHEN EXISTS (SELECT 1 FROM credit_payments WHERE student_id = s.id AND class_date = v_date AND class_group IS NOT DISTINCT FROM v_group);
    v_amount := LEAST(v_price, v_balance);
    EXIT WHEN v_amount <= 0 OR (v_amount < v_price AND v_count > 0); -- only a balance below one class is applied partially
    v_balance := round(v_balance - v_amount, 2);
    INSERT INTO credit_payments (student_id, class_date, applied_class_date, amount, balance_after, class_group)
    VALUES (s.id, v_date, v_date, v_amount, v_balance, v_group);
    v_count := v_count + 1;
    v_total := v_total + v_amount;
  END LOOP;
  IF v_count = 0 THEN RAISE EXCEPTION 'already_covered' USING ERRCODE = '23505'; END IF;
  UPDATE students SET balance = v_balance WHERE id = s.id;
  RETURN jsonb_build_object('count', v_count, 'total', v_total, 'balance', v_balance);
END $$;
REVOKE ALL ON FUNCTION public.pay_classes_from_credit(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_classes_from_credit(bigint, jsonb) TO authenticated;

-- ── questions and groups: everyone may read, only administrators may change ──
DROP POLICY IF EXISTS "allow question deletes anon" ON public.test_questions;
DROP POLICY IF EXISTS "allow question inserts anon" ON public.test_questions;
DROP POLICY IF EXISTS "allow question updates anon" ON public.test_questions;
DROP POLICY IF EXISTS "auth_only_groups" ON public.groups;

-- A student's flag (question_flags) keeps marking the question for the question editor
CREATE OR REPLACE FUNCTION public.sync_question_flag() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE q bigint := COALESCE(NEW.question_id, OLD.question_id);
BEGIN
  UPDATE test_questions SET is_flagged = EXISTS (SELECT 1 FROM question_flags WHERE question_id = q)
  WHERE id = q AND is_flagged IS DISTINCT FROM EXISTS (SELECT 1 FROM question_flags WHERE question_id = q);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_sync_question_flag ON public.question_flags;
CREATE TRIGGER trg_sync_question_flag AFTER INSERT OR DELETE ON public.question_flags FOR EACH ROW EXECUTE FUNCTION public.sync_question_flag();

-- ── chat and forum: our students and administrators only, and only under their own name ──
DROP POLICY IF EXISTS "Anyone can insert messages" ON public.chat_messages;
DROP POLICY IF EXISTS "Everyone can view group messages" ON public.chat_messages;
DROP POLICY IF EXISTS "Update own messages" ON public.chat_messages;
CREATE POLICY "Students read group messages" ON public.chat_messages FOR SELECT TO authenticated
  USING (is_private IS NOT TRUE AND ((SELECT is_arnoma_student()) OR (SELECT is_arnoma_admin())));
CREATE POLICY "Send as yourself" ON public.chat_messages FOR INSERT TO authenticated
  WITH CHECK ((SELECT is_arnoma_admin()) OR (sender_type = 'student' AND student_id IN (SELECT id FROM students WHERE auth_user_id::text = auth.uid()::text)));
CREATE POLICY "Administrators edit messages" ON public.chat_messages FOR UPDATE TO authenticated
  USING ((SELECT is_arnoma_admin())) WITH CHECK ((SELECT is_arnoma_admin()));

DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('forum_messages','forum_replies')
           AND policyname NOT IN ('forum_messages_update_delete','forum_messages_insert_self_or_admin','forum_replies_update_delete','forum_replies_insert_self_or_admin') LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END $$;
CREATE POLICY "Students read the forum" ON public.forum_messages FOR SELECT TO authenticated
  USING ((SELECT is_arnoma_admin()) OR ((SELECT is_arnoma_student()) AND (is_private IS NOT TRUE OR student_id IN (SELECT id FROM students WHERE auth_user_id::text = auth.uid()::text))));
CREATE POLICY "Students read replies" ON public.forum_replies FOR SELECT TO authenticated
  USING (message_id IN (SELECT id FROM forum_messages)); -- same visibility as the message itself

-- ── views used to skip the rules of the tables behind them ──
ALTER VIEW public.payment_coverage SET (security_invoker = true);
ALTER VIEW public.student_session_stats SET (security_invoker = true);
ALTER VIEW public.store_notes_with_status SET (security_invoker = true);

-- ── files: existing links keep working; listing, deleting and anonymous uploads stop ──
DROP POLICY IF EXISTS "Users can delete their own files" ON storage.objects;
DROP POLICY IF EXISTS "Users can update their own files" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload files" ON storage.objects;
DROP POLICY IF EXISTS "Public Access" ON storage.objects;
DROP POLICY IF EXISTS "Public read email attachments" ON storage.objects;
DROP POLICY IF EXISTS "Allow all uploads for testing" ON storage.objects;
CREATE POLICY "Students upload chat attachments" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'student-notes' AND (storage.foldername(name))[1] = 'chat-attachments' AND (public.is_arnoma_student() OR public.is_arnoma_admin()));
CREATE POLICY "Administrators manage files" ON storage.objects FOR ALL TO authenticated
  USING (public.is_arnoma_admin()) WITH CHECK (public.is_arnoma_admin());

-- ── linking a login to a student record now requires the same email address ──
CREATE OR REPLACE FUNCTION public.link_student_auth_account(p_student_id bigint, p_auth_user_id uuid)
RETURNS TABLE(id bigint, name text, email text, auth_user_id uuid, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE updated_record students%ROWTYPE; login_email text;
BEGIN
  IF p_student_id IS NULL OR p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'Student ID and auth user ID are both required.' USING ERRCODE = '23502';
  END IF;
  SELECT lower(trim(u.email)) INTO login_email FROM auth.users u WHERE u.id = p_auth_user_id;
  IF login_email IS NULL OR NOT EXISTS (
    SELECT 1 FROM students s, regexp_split_to_table(regexp_replace(COALESCE(s.email::text, ''), '[\[\]"]', '', 'g'), ',') AS e
    WHERE s.id = p_student_id AND lower(trim(e)) = login_email
  ) THEN
    RAISE EXCEPTION 'This login does not match the student record.' USING ERRCODE = '42501';
  END IF;
  UPDATE students s SET auth_user_id = p_auth_user_id, role = COALESCE(s.role, 'student')
  WHERE s.id = p_student_id AND (s.auth_user_id IS NULL OR s.auth_user_id = p_auth_user_id)
  RETURNING * INTO updated_record;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This student record is already linked to a different account.' USING ERRCODE = '23505';
  END IF;
  RETURN QUERY SELECT updated_record.id, updated_record.name, updated_record.email, updated_record.auth_user_id, updated_record.role;
END $function$;
