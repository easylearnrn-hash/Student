-- Applied 2026-12-31 (Los Angeles).
-- Earlier weekly schedules of a group, so changing a schedule never changes which past days had a class.
-- Format: [{ "schedule": "Monday 8:00 PM, Wednesday 8:00 PM", "until": "2027-01-01" }]
-- Each entry was valid before its "until" date. Written by Group-Manager.html; read through scheduleOnDate() in
-- Calendar-NEW, student-portal, Student-Manager, Student-Portal-Admin, Earning-Forecast and
-- supabase/functions/_shared/unpaid.ts.
alter table public.groups
  add column if not exists schedule_history jsonb not null default '[]'::jsonb;
