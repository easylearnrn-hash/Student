/**
 * Server-side port of the Calendar's unpaid-class logic (Calendar-NEW.html:
 * buildIndexes / hasPaymentCached / getUnpaidClassDates / buildPaymentReminderPayload).
 *
 * It reads the SAME tables the Calendar reads (students, groups, payments, payment_records,
 * credit_payments, student_absences, skipped_classes, student_visibility_history) and applies the
 * SAME rules, so a WhatsApp reminder always matches the red dots / email reminders.
 * There is no separate payment ledger: if Calendar-NEW.html's rules change, change them here too.
 */

// deno-lint-ignore-file no-explicit-any

export const PORTAL_FLOOR = '2026-05-01';
export const FREE_STUDENT_MARKER = '[ARNOMA_FREE_STUDENT]';

export interface Dataset {
  students: any[];
  groups: any[];
  visibility: any[];
  payments: any[];
  paymentRecords: any[];
  manualEnrollments: any[];
  absences: any[];
  skipped: any[];
  credits: any[];
  loadedAt: number;
}

export interface Outstanding {
  /** Unpaid classes of the student's main group (and admin-added one-time classes). */
  dates: string[];
  price: number;
  /** price × (main-group classes + second-group classes) */
  amount: number;
  /** Second group (students.secondary_group_name) and its own unpaid classes; empty when the student has none. */
  secondaryGroup: string | null;
  secondaryDates: string[];
}

export interface Index {
  ds: Dataset;
  paymentIndex: Map<string, Set<string>>;
  ignored: Set<string>;
  absent: Set<string>;
  skipped: Set<string>;
  manual: Set<string>;
  /** "<studentId>-<date>" -> class_group of the manual enrollment, for guest classes of another group. */
  manualTag: Map<string, string>;
  visibility: Map<string, { date: string; visible: boolean }[]>;
  groupsByName: Map<string, any>;
}

// ── date helpers (pure calendar-date arithmetic, no machine timezone involved) ──────────────

export function normalizeDateString(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'number' && Number.isFinite(value)) {
    const millis = value > 1e12 ? value : value * 1000;
    return new Date(millis).toISOString().split('T')[0];
  }
  const raw = String(value).trim();
  if (!raw) return '';
  if (/^\d{10,}$/.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return new Date(raw.length >= 13 ? n : n * 1000).toISOString().split('T')[0];
    }
  }
  const datePart = raw.split('T')[0];
  const sep = datePart.includes('/') ? '/' : '-';
  const parts = datePart.split(sep).map((p) => p.trim());
  if (parts.length !== 3) return datePart;
  if (parts[0].length === 4) return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  if (parts[2].length === 4) return `${parts[2]}-${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
  return datePart;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function dayNumber(dateStr: string): number {
  return Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86400000);
}

export function addDays(dateStr: string, n: number): string {
  return new Date((dayNumber(dateStr) + n) * 86400000).toISOString().split('T')[0];
}

export function weekdayIndex(dateStr: string): number {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay();
}

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function normalizeName(value: unknown): string {
  return String(value || '').toLowerCase().replace(/[.,'"()]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function extractForClassDates(record: any, fallbackDate?: unknown): string[] {
  if (!record) return [];
  let rawDates: any = record.for_class_dates ?? record.for_class ?? [];
  if (typeof rawDates === 'string') {
    const trimmed = rawDates.trim();
    if (!trimmed || trimmed === '[]' || trimmed === '{}' || trimmed === 'null') {
      rawDates = [];
    } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      rawDates = trimmed.slice(1, -1).split(',').map((d) => d.trim()).filter((d) => d && d !== 'null');
    } else {
      try {
        rawDates = JSON.parse(trimmed);
      } catch {
        rawDates = trimmed.split(',').map((d) => d.trim());
      }
    }
  }
  if (rawDates && !Array.isArray(rawDates) && typeof rawDates === 'object') rawDates = Object.values(rawDates);
  if (!Array.isArray(rawDates)) rawDates = rawDates ? [rawDates] : [];

  const normalized = rawDates
    .map((entry: any) => {
      if (!entry || entry === 'null' || entry === 'NULL') return '';
      if (typeof entry === 'object') return entry.class_date || entry.date || entry.for_class || entry.classDate || entry.value || '';
      return String(entry).trim();
    })
    .map((e: any) => normalizeDateString(e))
    .filter(Boolean);

  if (normalized.length === 0 && fallbackDate) {
    const fb = normalizeDateString(fallbackDate);
    return fb ? [fb] : [];
  }
  return normalized;
}

// ── schedule parsing (same rules as Calendar's parseScheduleString) ─────────────────────────

const DAY_MAP: Record<string, string> = {
  sun: 'Sunday', sunday: 'Sunday', mon: 'Monday', monday: 'Monday',
  tue: 'Tuesday', tues: 'Tuesday', tuesday: 'Tuesday',
  wed: 'Wednesday', weds: 'Wednesday', wednesday: 'Wednesday',
  thu: 'Thursday', thur: 'Thursday', thurs: 'Thursday', thursday: 'Thursday',
  fri: 'Friday', friday: 'Friday', sat: 'Saturday', saturday: 'Saturday',
};

export function parseScheduleString(scheduleStr: unknown): { day: string; time: string }[] {
  if (!scheduleStr || typeof scheduleStr !== 'string') return [];
  const raw = scheduleStr.trim();
  if (!raw || /^[-–—]+$/.test(raw) || /^(?:n[\/\.\s]?a|none|null|tbd|tba)$/i.test(raw)) return [];

  const sessions: { day: string; time: string }[] = [];
  const parts = raw.replace(/\s*;\s*/g, ',').replace(/\s+/g, ' ').split(',').map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const m = part.match(/^([A-Za-z/]+)\s+(.+)$/);
    if (!m) continue;
    for (const day of m[1].split('/')) {
      const full = DAY_MAP[day.trim().toLowerCase().replace(/[^a-z]/g, '')] || '';
      if (full) sessions.push({ day: full, time: m[2] });
    }
  }
  return sessions;
}

/** "8:00 PM" / "8 PM" / "20:00" → minutes after midnight, or null. */
export function parseTimeToMinutes(value: unknown): number | null {
  const m = String(value ?? '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([AaPp])?\.?[Mm]?\.?/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  const mer = (m[3] || '').toLowerCase();
  if (mer === 'p' && h < 12) h += 12;
  if (mer === 'a' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * The group's weekly schedule as it was on dateStr. groups.schedule_history lists its earlier schedules as
 * [{ schedule, until }], each valid before its `until` date. Same rule as scheduleOnDate() in the web pages.
 */
export function scheduleOnDate(group: any, dateStr: string): string {
  const past = (Array.isArray(group?.schedule_history) ? group.schedule_history : [])
    .filter((h: any) => h && h.until && dateStr < h.until)
    .sort((a: any, b: any) => (a.until < b.until ? -1 : 1))[0];
  return String((past ? past.schedule : group?.schedule) || '');
}

export function isScheduledClassDate(dateStr: string, group: any): boolean {
  const sessions = parseScheduleString(scheduleOnDate(group, dateStr));
  if (!sessions.length) return false;
  const dayName = WEEKDAY_NAMES[weekdayIndex(dateStr)];
  return sessions.some((s) => s.day === dayName);
}

export function oneTimeDatesOf(group: any): Set<string> {
  return new Set(
    Array.isArray(group?.one_time_schedules)
      ? group.one_time_schedules.map((ot: any) => String(ot?.date || '').split('T')[0]).filter(Boolean)
      : [],
  );
}

// ── index building (Calendar's buildIndexes) ────────────────────────────────────────────────

function parseAliases(student: any): string[] {
  if (Array.isArray(student.aliases)) return student.aliases;
  if (typeof student.aliases === 'string' && student.aliases.trim()) {
    try {
      const parsed = JSON.parse(student.aliases);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return student.aliases.split(',').map((a: string) => a.trim()).filter(Boolean);
    }
  }
  return [];
}

export function buildIndex(ds: Dataset, todayISO: string): Index {
  const nameToStudentIds = new Map<string, Set<string>>();
  const addName = (name: unknown, id: string) => {
    const n = normalizeName(name);
    if (!n) return;
    if (!nameToStudentIds.has(n)) nameToStudentIds.set(n, new Set());
    nameToStudentIds.get(n)!.add(id);
  };
  for (const s of ds.students) {
    addName(s.name, String(s.id));
    for (const a of parseAliases(s)) addName(a, String(s.id));
  }

  const absent = new Set<string>();
  for (const a of ds.absences) absent.add(`${String(a.class_date || '').split('T')[0]}-${a.student_id}`);

  const skipped = new Set<string>();
  for (const s of ds.skipped) skipped.add(`${String(s.class_date || '').split('T')[0]}-${s.group_name}`);

  const paymentIndex = new Map<string, Set<string>>();
  const bucket = (date: string) => {
    if (!paymentIndex.has(date)) paymentIndex.set(date, new Set());
    return paymentIndex.get(date)!;
  };

  for (const p of ds.payments) {
    for (const d of extractForClassDates(p, p.date)) {
      const date = normalizeDateString(d);
      const ids = bucket(date);
      const sid = p.student_id || p.linked_student_id || p.derived_student_id || p.resolved_student_id || p.studentid || null;
      if (sid) ids.add(String(sid));
      const names = [
        p.payer_name, p.resolved_student_name, p.student_name, p.student_full_name, p.studentname,
        p.studentNameFromMessage, p.studentNameHint, p.student_name_hint, p.studentName, p.student_display_name, p.student,
      ].filter(Boolean);
      for (const n of names) {
        const hit = nameToStudentIds.get(normalizeName(n));
        if (hit) hit.forEach((id) => ids.add(id));
      }
    }
  }

  const ignored = new Set<string>();
  // A payment tagged with the student's SECOND group must not mark their main-group class on the same date as paid.
  const secondaryByStudent = new Map<string, string>();
  for (const s of ds.students) {
    const sg = secondaryGroupOf(s);
    if (sg) secondaryByStudent.set(String(s.id), sg);
  }
  for (const pr of ds.paymentRecords) {
    const isIgnored = String(pr.status || '').toLowerCase() === 'ignored' || String(pr.payment_method || '').toLowerCase() === 'ignored';
    for (const d of extractForClassDates(pr, pr.date)) {
      const date = normalizeDateString(d);
      const sidStr = pr.student_id ? String(pr.student_id) : '';
      if (isIgnored && sidStr) {
        ignored.add(`${date}-${sidStr}`);
        continue;
      }
      const ids = bucket(date);
      const isSecondaryTagged = !!(sidStr && pr.class_group && secondaryByStudent.get(sidStr) === String(pr.class_group));
      if (sidStr) {
        if (!isSecondaryTagged) ids.add(sidStr);
        if (pr.class_group) ids.add(`${sidStr}::${pr.class_group}`);
      }
      if (isSecondaryTagged) continue;
      for (const n of [pr.student_name, pr.student_full_name, pr.student].filter(Boolean)) {
        const hit = nameToStudentIds.get(normalizeName(n));
        if (hit) hit.forEach((id) => ids.add(id));
      }
    }
  }

  for (const cp of ds.credits) {
    const date = normalizeDateString(String(cp.applied_class_date || cp.class_date || '').split('T')[0]);
    if (!date || !cp.student_id) continue;
    const ids = bucket(date);
    if (!(cp.class_group && secondaryByStudent.get(String(cp.student_id)) === String(cp.class_group))) ids.add(String(cp.student_id));
    if (cp.class_group) ids.add(`${cp.student_id}::${cp.class_group}`);
  }

  // Orphan payments (recorded on a non-class day) count for the nearest class date within ±7 days.
  const scheduled = new Set<string>();
  for (const g of ds.groups) {
    for (let i = 0; i <= 120; i++) {
      const d = addDays(todayISO, -i);
      if (isScheduledClassDate(d, g)) scheduled.add(d);
    }
  }
  const scheduledNums = [...scheduled].map((d) => ({ d, n: dayNumber(d) }));
  for (const [payDate, ids] of [...paymentIndex.entries()]) {
    if (scheduled.has(payDate) || !ISO_RE.test(payDate)) continue;
    // A payment for a real class day (an upcoming class or a one-time class) belongs to that day only, as in the Calendar.
    if (ds.groups.some((g) => isScheduledClassDate(payDate, g) || oneTimeDatesOf(g).has(payDate))) continue;
    const pn = dayNumber(payDate);
    let best: string | null = null;
    let bestDiff = Infinity;
    for (const { d, n } of scheduledNums) {
      const diff = Math.abs(n - pn);
      if (diff < bestDiff && diff <= 7) { bestDiff = diff; best = d; }
    }
    if (best) ids.forEach((id) => bucket(best!).add(id));
  }

  const manual = new Set<string>();
  const manualTag = new Map<string, string>();
  for (const me of ds.manualEnrollments) {
    if (!me.student_id || !me.date) continue;
    const key = `${me.student_id}-${String(me.date).split('T')[0]}`;
    manual.add(key);
    if (me.class_group) manualTag.set(key, String(me.class_group));
  }

  const visibility = new Map<string, { date: string; visible: boolean }[]>();
  for (const r of ds.visibility) {
    const key = String(r.student_id);
    if (!visibility.has(key)) visibility.set(key, []);
    visibility.get(key)!.push({ date: normalizeDateString(r.effective_date), visible: r.visible });
  }

  return {
    ds, paymentIndex, ignored, absent, skipped, manual, manualTag, visibility,
    groupsByName: new Map(ds.groups.map((g) => [String(g.group_name), g])),
  };
}

// ── student rules ───────────────────────────────────────────────────────────────────────────

export function isStudentActiveOnDate(ix: Index, student: any, dateStr: string): boolean {
  if (ix.manual.has(`${student.id}-${dateStr}`)) return true;
  const history = ix.visibility.get(String(student.id));
  if (history && history.length > 0) {
    let last: { date: string; visible: boolean } | null = null;
    for (const ev of history) {
      if (ev.date <= dateStr) last = ev;
      else break;
    }
    if (last !== null) return last.visible;
    return student.status !== 'graduated';
  }
  const off = student.status === 'paused' || student.status === 'graduated' ||
    student.show_in_grid === false || student.show_in_grid === 'false';
  return !off;
}

export function isFreeStudent(student: any): boolean {
  return typeof student?.notes === 'string' && student.notes.includes(FREE_STUDENT_MARKER);
}

/** The student's second group code (students.secondary_group_name), or '' when they have none. */
export function secondaryGroupOf(student: any): string {
  const code = String(student?.secondary_group_name ?? '').trim();
  return code && code !== String(student?.group_name ?? '').trim() ? code : '';
}

export function getStudentClassPrice(ix: Index, student: any): number {
  const direct = Number(student.price_per_class ?? student.pricePerClass ?? student.pay_per_class);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const group = student.group_name ? ix.groupsByName.get(String(student.group_name)) : null;
  const gp = Number(group?.price_per_class);
  return Number.isFinite(gp) && gp > 0 ? gp : 0;
}

/**
 * `guestGroup` is the class_group of a guest-class enrollment (a class of another group on a day the home group has no
 * class). A payment tagged with that group pays it, even after the group became the student's second group.
 */
function hasPayment(ix: Index, studentId: unknown, dateStr: string, guestGroup = ''): boolean {
  const date = normalizeDateString(dateStr);
  if (ix.ignored.has(`${date}-${studentId}`)) return false;
  const ids = ix.paymentIndex.get(date);
  return !!ids && (ids.has(String(studentId)) || (!!guestGroup && ids.has(`${studentId}::${guestGroup}`)));
}

function guestGroupOn(ix: Index, student: any, group: any, d: string): string {
  const homeMeets = !!group && (isScheduledClassDate(d, group) || oneTimeDatesOf(group).has(d));
  return homeMeets ? '' : ix.manualTag.get(`${student.id}-${d}`) || '';
}

/** Calendar's getUnpaidClassDates(student). */
export function getUnpaidClassDates(ix: Index, student: any, todayISO: string): string[] {
  const group = ix.groupsByName.get(String(student.group_name));
  if (!group) return [];

  const startStr = student.start_date ? String(student.start_date).split('T')[0] : null;
  const oneTime = oneTimeDatesOf(group);
  const out: string[] = [];

  for (let d = PORTAL_FLOOR; d <= todayISO; d = addDays(d, 1)) {
    const enrolled = ix.manual.has(`${student.id}-${d}`);
    if (startStr && d < startStr && !enrolled) continue;
    if (!isScheduledClassDate(d, group) && !oneTime.has(d) && !enrolled) continue;
    if (ix.skipped.has(`${d}-${group.group_name}`)) continue;
    if (!isStudentActiveOnDate(ix, student, d)) continue;
    const paid = hasPayment(ix, student.id, d, guestGroupOn(ix, student, group, d));
    const absent = ix.absent.has(`${d}-${student.id}`);
    if (!paid && !absent && !ix.ignored.has(`${d}-${student.id}`)) out.push(d);
  }
  return out;
}

/**
 * Unpaid classes of the student's SECOND group. Billed separately from the main group, like a cross-group class:
 * paid by a payment tagged with that group, or by an untagged one for a day the main group has no class.
 * Counts from secondary_group_since (else start_date); cancelled days are the second group's own.
 */
export function getSecondaryUnpaidClassDates(ix: Index, student: any, todayISO: string): string[] {
  const code = secondaryGroupOf(student);
  if (!code) return [];
  const group = ix.groupsByName.get(code);
  if (!group) return [];
  const primaryGroup = ix.groupsByName.get(String(student.group_name));

  const startRaw = student.secondary_group_since || student.start_date;
  const startStr = startRaw ? String(startRaw).split('T')[0] : null;
  const oneTime = oneTimeDatesOf(group);
  const primaryOneTime = primaryGroup ? oneTimeDatesOf(primaryGroup) : new Set<string>();
  const out: string[] = [];

  for (let d = PORTAL_FLOOR; d <= todayISO; d = addDays(d, 1)) {
    if (startStr && d < startStr) continue;
    if (!isScheduledClassDate(d, group) && !oneTime.has(d)) continue;
    if (ix.skipped.has(`${d}-${code}`)) continue;
    if (!isStudentActiveOnDate(ix, student, d)) continue;
    if (ix.absent.has(`${d}-${student.id}`) || ix.ignored.has(`${d}-${student.id}`)) continue;

    const ids = ix.paymentIndex.get(d);
    const primaryMeets = !!primaryGroup && (isScheduledClassDate(d, primaryGroup) || primaryOneTime.has(d));
    const paid = !!ids && (ids.has(`${student.id}::${code}`) || (!primaryMeets && ids.has(String(student.id))));
    if (!paid) out.push(d);
  }
  return out;
}

/**
 * Same amount the Calendar's payment-reminder email uses: unpaid class dates × price per class,
 * with the per-student debt cutoff (start_date, never earlier than the portal floor).
 */
export function computeOutstanding(ix: Index, student: any, todayISO: string): Outstanding {
  const price = getStudentClassPrice(ix, student);
  let cutoff = student.start_date ? String(student.start_date).split('T')[0] : null;
  if (!cutoff || cutoff < PORTAL_FLOOR) cutoff = PORTAL_FLOOR;

  const dates = getUnpaidClassDates(ix, student, todayISO).filter((d) => d >= cutoff! || ix.manual.has(`${student.id}-${d}`));

  // Manually enrolled dates older than the floor are never reached by the scan above.
  const group = ix.groupsByName.get(String(student.group_name));
  for (const key of ix.manual) {
    const dash = key.indexOf('-');
    if (key.substring(0, dash) !== String(student.id)) continue;
    const d = key.substring(dash + 1);
    if (d > todayISO || dates.includes(d)) continue;
    if (group && ix.skipped.has(`${d}-${group.group_name}`)) continue;
    if (!hasPayment(ix, student.id, d, guestGroupOn(ix, student, group, d)) && !ix.absent.has(`${d}-${student.id}`)) dates.push(d);
  }
  dates.sort();
  const secondaryGroup = secondaryGroupOf(student);
  const secondaryDates = secondaryGroup ? getSecondaryUnpaidClassDates(ix, student, todayISO) : [];
  return {
    dates,
    price,
    amount: Math.round((dates.length + secondaryDates.length) * price * 100) / 100,
    secondaryGroup: secondaryGroup || null,
    secondaryDates,
  };
}

/** Students the Calendar's group reminders would consider (not paused / graduated / hidden / free). */
export function statusBlock(ix: Index, student: any, todayISO: string): string | null {
  if (!student.group_name) return 'no_group';
  const status = String(student.status || '').toLowerCase();
  if (status === 'paused' || status === 'graduated') return 'paused';
  if (!student.show_in_grid || student.show_in_grid === 'false') return 'paused';
  if (!isStudentActiveOnDate(ix, student, todayISO)) return 'paused';
  if (isFreeStudent(student)) return 'free';
  return null;
}

// ── data loading (same tables and filters the WhatsApp payment reminders use) ────────────────

async function fetchAllRows(make: () => any): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make().range(from, from + 999);
    if (error) throw new Error(`data load failed: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

/** Loads everything the Calendar's red dots (unpaid classes) are computed from. */
export async function loadCalendarDataset(sb: any): Promise<Dataset> {
  const one = async (q: any) => {
    const { data, error } = await q;
    if (error) throw new Error(`data load failed: ${error.message}`);
    return data || [];
  };
  const [students, visibility, groups, payments, paymentRecords, manualEnrollments, absences, skipped, credits] = await Promise.all([
    fetchAllRows(() => sb.from('students').select('*').order('id')),
    fetchAllRows(() => sb.from('student_visibility_history').select('id, student_id, visible, effective_date').order('effective_date').order('id')),
    one(sb.from('groups').select('*').eq('active', true).order('group_name')),
    fetchAllRows(() => sb.from('payments').select('*').order('id', { ascending: false })),
    fetchAllRows(() => sb.from('payment_records').select('*').in('status', ['paid', 'excused', 'ignored']).order('id', { ascending: false })),
    one(sb.from('payment_records').select('student_id, date, notes, class_group').eq('payment_method', 'manual_enrollment')),
    fetchAllRows(() => sb.from('student_absences').select('*').order('id')),
    fetchAllRows(() => sb.from('skipped_classes').select('*').order('id')),
    fetchAllRows(() => sb.from('credit_payments').select('*').order('id')),
  ]);
  return { students, groups, visibility, payments, paymentRecords, manualEnrollments, absences, skipped, credits, loadedAt: Date.now() };
}
