-- Allow-partial-payment flag (set by an admin in Student Manager → student profile).
--
-- When TRUE the student portal lets this student choose WHICH unpaid classes to pay for in the
-- normal "Pay Now" flow. Default FALSE: the student pays the full balance. Students over the
-- $300 limit and manually blocked students still go through the strict payment gate.
--
-- The students table lets a student UPDATE their own row, so a trigger keeps this one column
-- admin-only: a change made by a signed-in non-admin is silently reverted. Changes made with no
-- signed-in user (SQL editor, service role) and by admins are allowed.

ALTER TABLE students ADD COLUMN IF NOT EXISTS allow_partial_payment BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION protect_allow_partial_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT is_arnoma_admin() THEN
    IF TG_OP = 'INSERT' THEN
      NEW.allow_partial_payment := FALSE;
    ELSE
      NEW.allow_partial_payment := OLD.allow_partial_payment;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_allow_partial_payment ON students;
CREATE TRIGGER trg_protect_allow_partial_payment
  BEFORE INSERT OR UPDATE ON students
  FOR EACH ROW EXECUTE FUNCTION protect_allow_partial_payment();
