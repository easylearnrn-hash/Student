-- Waiting list: live updates, a notification for every registration, and stricter sign-ups.

-- 1. Student Manager shows new registrations at once (only administrators can read the table, live updates included)
ALTER PUBLICATION supabase_realtime ADD TABLE public.student_waiting_list;

-- 2. One notification per registration. A problem here must never stop somebody from signing up.
CREATE OR REPLACE FUNCTION public.notify_waiting_list_registration()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  INSERT INTO public.notifications (type, category, title, description, student_name, metadata, read, is_read, "timestamp", created_at)
  VALUES ('student_registration', 'waiting_list', 'New Registration',
          trim(NEW.first_name || ' ' || NEW.last_name) || ' joined the waiting list.',
          left(trim(NEW.first_name || ' ' || NEW.last_name), 200),
          jsonb_build_object('waiting_list_id', NEW.id), false, false, now(), now());
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'waiting list notification failed: %', SQLERRM;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.notify_waiting_list_registration() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_waiting_list ON public.student_waiting_list;
CREATE TRIGGER trg_notify_waiting_list AFTER INSERT ON public.student_waiting_list
FOR EACH ROW EXECUTE FUNCTION public.notify_waiting_list_registration();

-- 3. Visitors can only send a plain new registration, of a sensible size
DROP POLICY IF EXISTS "Allow anyone to insert" ON public.student_waiting_list;
DROP POLICY IF EXISTS "Enable insert for anon users" ON public.student_waiting_list;
DROP POLICY IF EXISTS "Visitors can join the waiting list" ON public.student_waiting_list;
CREATE POLICY "Visitors can join the waiting list" ON public.student_waiting_list
FOR INSERT TO anon, authenticated
WITH CHECK (
  status = 'pending' AND notes IS NULL AND contacted_at IS NULL AND contacted_by IS NULL
  AND length(trim(first_name)) BETWEEN 1 AND 80
  AND length(trim(last_name)) BETWEEN 1 AND 80
  AND length(email) <= 200 AND email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
  AND length(phone) BETWEEN 7 AND 40
);
