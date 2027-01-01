/**
 * Server-side check of a card-payment request against what the student really owes.
 *
 * Before this existed, create-payment-intent trusted the class dates and amount sent by the browser,
 * so a stale page or an edited link could charge a wrong amount for a date that was never owed.
 *
 * It uses the same unpaid-class rules as the Calendar and the WhatsApp reminders (_shared/unpaid.ts).
 * Rules (all must hold):
 *   1. every class date is really owed (or, for the "pay an absent class" flow, really absent and unpaid);
 *   2. the subtotal equals the price of those classes (minus any partial credit already applied);
 *   3. paying only SOME of the owed classes needs "Allow partial payment" on the student's profile;
 *   4. a student over the $300 limit (or manually blocked) must pay everything.
 *
 * Requests without class dates (old email links, credit top-ups) are not checked here.
 */

// deno-lint-ignore-file no-explicit-any

import {
  addedGroupsOn,
  PORTAL_FLOOR,
  buildIndex,
  computeOutstanding,
  type Dataset,
  getStudentClassPrice,
  normalizeDateString,
  secondaryGroupOf,
} from './unpaid.ts';

export interface PaymentRequest {
  studentId: string | number;
  subtotal: number;
  dates: string[];
  groups: string[];
  invoiceRef: string;
}

export type Verdict = { ok: true } | { ok: false; code: string; message: string };

const reject = (code: string, message: string): Verdict => ({ ok: false, code, message });
const cents = (n: number) => Math.round((Number(n) || 0) * 100);
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;
const fmtDate = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
};

export function laTodayISO(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The pure rules. `ds` must hold this one student's data (see loadStudentDataset). */
export function evaluatePayment(ds: Dataset, req: PaymentRequest, todayISO: string): Verdict {
  const student = ds.students.find((s) => String(s.id) === String(req.studentId));
  if (!student) return reject('student_not_found', 'This student account could not be found.');

  const seen = new Set<string>();
  const units: { date: string; group: string }[] = [];
  req.dates.forEach((raw, i) => {
    const date = normalizeDateString(raw);
    const group = String(req.groups[i] ?? '').trim();
    const key = `${date}::${group}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || seen.has(key)) return;
    seen.add(key);
    units.push({ date, group });
  });
  if (units.length === 0) return { ok: true };

  const base = buildIndex(ds, todayISO);
  const price = getStudentClassPrice(base, student);
  if (price <= 0) return reject('no_price', 'No class price is set for this account. Please contact your administrator.');
  const priceCents = cents(price);

  // Like the portal: a credit row that covers the whole class pays it; a smaller one is a partial credit.
  // Partial credits are kept per (date, group): a second-group credit only reduces the second-group class.
  const secondaryCode = secondaryGroupOf(student);
  const homeCode = String(student.group_name ?? '').trim();
  const isGuest = (date: string, group: string) => !!group && group !== homeCode && group !== secondaryCode && addedGroupsOn(base, student, date).includes(group);
  const creditBucket = (date: string, group: unknown) => {
    const code = String(group ?? '').trim();
    return (secondaryCode && code === secondaryCode) || isGuest(date, code) ? code : '';
  };
  const partialKey = (date: string, group: string) => `${date}::${group}`;
  const partialCents = new Map<string, number>();
  const fullCredits: any[] = [];
  for (const cp of ds.credits) {
    const date = normalizeDateString(String(cp.applied_class_date || cp.class_date || '').split('T')[0]);
    const amt = cp.amount === null || cp.amount === undefined ? priceCents : cents(parseFloat(cp.amount) || 0);
    if (amt >= priceCents) fullCredits.push(cp);
    else if (amt > 0 && date) {
      const key = partialKey(date, creditBucket(date, cp.class_group));
      partialCents.set(key, (partialCents.get(key) || 0) + amt);
    }
  }
  const ix = buildIndex({ ...ds, credits: fullCredits }, todayISO);

  const outstanding = computeOutstanding(ix, student, todayISO);
  const owed = new Set(outstanding.mainDates);
  // The second group is billed separately: its classes arrive as units tagged with that group.
  const secondaryGroup = outstanding.secondaryGroup;
  const owedSecondaryDates = outstanding.secondaryDates;
  const owedSecondary = new Set(owedSecondaryDates);
  const isSecondaryUnit = (u: { group: string }) => !!secondaryGroup && u.group === secondaryGroup;
  // A class of another group the student was added to. A unit sent without its group still finds it when the main group
  // is not owed that day.
  const unitKey = (date: string, group: string) => `${date}::${group}`;
  const owedGuest = new Set(outstanding.guestClasses.map((c) => unitKey(c.date, c.group)));
  for (const u of units) {
    if (isSecondaryUnit(u) || isGuest(u.date, u.group) || owed.has(u.date)) continue;
    const guest = outstanding.guestClasses.find((c) => c.date === u.date);
    if (guest) u.group = guest.group;
  }
  const isAbsentFlow = String(req.invoiceRef || '').startsWith('absent-');
  const absent = new Set(ds.absences.map((a) => String(a.class_date || '').split('T')[0]));

  for (const u of units) {
    const isOwed = isSecondaryUnit(u) ? owedSecondary.has(u.date)
      : isGuest(u.date, u.group) ? owedGuest.has(unitKey(u.date, u.group))
      : owed.has(u.date);
    if (isAbsentFlow) {
      if (!absent.has(u.date) || isOwed) {
        return reject('not_payable', `${fmtDate(u.date)} is not an absent class that can be paid. Please refresh your portal.`);
      }
    } else if (!isOwed) {
      return reject('not_owed', `${fmtDate(u.date)} is not currently owed on this account. Please refresh your portal and try again.`);
    }
  }

  const expectedCents = units.reduce(
    (sum, u) => sum + Math.max(0, priceCents - (partialCents.get(partialKey(u.date, creditBucket(u.date, u.group))) || 0)),
    0,
  );
  if (Math.abs(cents(req.subtotal) - expectedCents) > 1) {
    return reject('amount_mismatch', `The amount must be ${fmt(expectedCents)} for the selected class${units.length === 1 ? '' : 'es'}. Please refresh your portal and try again.`);
  }

  if (!isAbsentFlow) {
    const selected = new Set(units.filter((u) => !isSecondaryUnit(u) && !isGuest(u.date, u.group)).map((u) => u.date));
    const selectedSecondary = new Set(units.filter((u) => isSecondaryUnit(u)).map((u) => u.date));
    const selectedGuest = new Set(units.map((u) => unitKey(u.date, u.group)));
    const missing = [
      ...outstanding.mainDates.filter((d) => !selected.has(d)),
      ...[...owedGuest].filter((key) => !selectedGuest.has(key)),
    ];
    const missingSecondary = owedSecondaryDates.filter((d) => !selectedSecondary.has(d));
    if (missing.length > 0 || missingSecondary.length > 0) {
      if (student.allow_partial_payment !== true) {
        return reject('partial_not_allowed', 'Partial payment is not enabled for this account. Please pay the full balance or contact your administrator.');
      }
    }
  }

  return { ok: true };
}

/** Loads only what the rules need for one student. */
export async function loadStudentDataset(sb: any, studentId: string | number): Promise<Dataset> {
  const id = Number(studentId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('invalid student id');

  const one = async (q: any) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data || [];
  };
  const all = async (make: () => any) => {
    const rows: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await make().range(from, from + 999);
      if (error) throw new Error(error.message);
      rows.push(...(data || []));
      if (!data || data.length < 1000) return rows;
    }
  };

  const students = await one(sb.from('students').select('*').eq('id', id));
  if (!students.length) return { students: [], groups: [], visibility: [], payments: [], paymentRecords: [], manualEnrollments: [], absences: [], skipped: [], credits: [], loadedAt: Date.now() };
  const [groups, visibility, payments, paymentRecords, manualEnrollments, absences, skipped, credits] = await Promise.all([
    one(sb.from('groups').select('*').eq('active', true)),
    one(sb.from('student_visibility_history').select('id, student_id, visible, effective_date').eq('student_id', id).order('effective_date').order('id')),
    all(() => sb.from('payments').select('*').order('id', { ascending: false })),
    all(() => sb.from('payment_records').select('*').eq('student_id', id).in('status', ['paid', 'excused', 'ignored']).order('id', { ascending: false })),
    one(sb.from('payment_records').select('student_id, date, notes, class_group').eq('student_id', id).eq('payment_method', 'manual_enrollment')),
    one(sb.from('student_absences').select('*').eq('student_id', id)),
    all(() => sb.from('skipped_classes').select('*').gte('class_date', PORTAL_FLOOR).order('id')),
    one(sb.from('credit_payments').select('*').eq('student_id', id)),
  ]);
  return { students, groups, visibility, payments, paymentRecords, manualEnrollments, absences, skipped, credits, loadedAt: Date.now() };
}
