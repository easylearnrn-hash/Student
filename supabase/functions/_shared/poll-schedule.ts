/**
 * Pure scheduling helpers for the automated WhatsApp polls (no network, no database).
 *
 * A schedule is "these weekdays at HH:MM in an IANA time zone". Everything is computed from the
 * wall-clock time of that zone, so daylight-saving changes are handled automatically
 * (12:00 America/Los_Angeles stays 12:00 local in both PST and PDT).
 */

export interface PollSchedule {
  days_of_week: number[]; // 0 = Sunday … 6 = Saturday
  send_time: string; // 'HH:MM' (24h, local to timezone)
  timezone: string; // IANA zone, e.g. 'America/Los_Angeles'
  expires_on?: string | null; // 'YYYY-MM-DD' (inclusive, local to timezone) or empty = never
}

const DAY_MS = 86_400_000;

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseHHMM(v: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return { h: Number(m[1]), m: Number(m[2]) };
}

export function isValidDateISO(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// Building an Intl.DateTimeFormat is slow; one per time zone is reused (next-run lists and the scheduler call this a lot).
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    formatters.set(tz, f);
  }
  return f;
}

function wallClock(tz: string, at: Date) {
  const parts = formatterFor(tz).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { y: get('year'), mo: get('month'), d: get('day'), h: get('hour'), mi: get('minute'), s: get('second') };
}

/** Offset of `tz` from UTC, in ms, at the instant `at` (positive = ahead of UTC). */
function zoneOffsetMs(tz: string, at: Date): number {
  const w = wallClock(tz, at);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(at.getTime() / 1000) * 1000;
}

/** Local calendar date (YYYY-MM-DD) in `tz` at the instant `at`. */
export function localDateISO(tz: string, at: Date): string {
  const w = wallClock(tz, at);
  return `${String(w.y).padStart(4, '0')}-${String(w.mo).padStart(2, '0')}-${String(w.d).padStart(2, '0')}`;
}

export function weekdayOf(dateISO: string): number {
  return new Date(dateISO + 'T00:00:00Z').getUTCDay();
}

export function addDaysISO(dateISO: string, n: number): string {
  return new Date(new Date(dateISO + 'T00:00:00Z').getTime() + n * DAY_MS).toISOString().slice(0, 10);
}

/** The UTC instant at which the wall clock in `tz` reads `dateISO` + `hhmm` (DST-aware). */
export function zonedToUtc(dateISO: string, hhmm: string, tz: string): Date {
  const t = parseHHMM(hhmm);
  if (!t) throw new Error('Invalid time');
  const [y, mo, d] = dateISO.split('-').map(Number);
  const naive = Date.UTC(y, mo - 1, d, t.h, t.m, 0);
  let utc = naive - zoneOffsetMs(tz, new Date(naive));
  const second = naive - zoneOffsetMs(tz, new Date(utc));
  if (second !== utc) utc = second; // crossed a DST boundary: use the offset in force at the result
  return new Date(utc);
}

function expiryInstant(s: PollSchedule): Date | null {
  return s.expires_on ? zonedToUtc(s.expires_on, '23:59', s.timezone) : null;
}

/** Next `count` execution instants strictly after `from`, honouring weekdays, DST and expiry. */
export function nextRuns(s: PollSchedule, from: Date, count = 5): Date[] {
  const days = new Set(s.days_of_week);
  if (!days.size || !parseHHMM(s.send_time) || !isValidTimeZone(s.timezone)) return [];
  const limit = expiryInstant(s);
  const out: Date[] = [];
  let date = addDaysISO(localDateISO(s.timezone, from), -1);
  for (let i = 0; i < 800 && out.length < count; i++, date = addDaysISO(date, 1)) {
    if (!days.has(weekdayOf(date))) continue;
    const at = zonedToUtc(date, s.send_time, s.timezone);
    if (at.getTime() <= from.getTime()) continue;
    if (limit && at.getTime() > limit.getTime()) break;
    out.push(at);
  }
  return out;
}

/**
 * The scheduled instant that is due right now, if any: the latest slot that is already past,
 * not older than `graceMinutes`, not before `notBefore` (activation time) and not after expiry.
 */
export function dueSlot(s: PollSchedule, now: Date, graceMinutes: number, notBefore?: Date | null): Date | null {
  const days = new Set(s.days_of_week);
  if (!days.size || !parseHHMM(s.send_time) || !isValidTimeZone(s.timezone)) return null;
  const limit = expiryInstant(s);
  const today = localDateISO(s.timezone, now);
  for (const date of [today, addDaysISO(today, -1)]) {
    if (!days.has(weekdayOf(date))) continue;
    const at = zonedToUtc(date, s.send_time, s.timezone);
    const age = now.getTime() - at.getTime();
    if (age < 0 || age > graceMinutes * 60_000) continue;
    if (notBefore && at.getTime() < notBefore.getTime()) continue;
    if (limit && at.getTime() > limit.getTime()) continue;
    return at;
  }
  return null;
}

/** Human summary such as "Mon, Wed at 12:00 (America/Los_Angeles)". */
export function describeSchedule(s: PollSchedule): string {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const days = [...new Set(s.days_of_week)].sort((a, b) => a - b).map((d) => names[d]).join(', ');
  return `${days} at ${s.send_time} (${s.timezone})`;
}
