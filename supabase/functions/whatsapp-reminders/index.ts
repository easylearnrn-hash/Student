/**
 * ARNOMA – whatsapp-reminders Edge Function
 *
 * Automated, personalised WhatsApp payment reminders through Green API (Business instance).
 * Everything that touches Green API runs here, on the server. The browser (whatsapp.html) only
 * talks to this function with the admin's Supabase session; the API token never reaches the client.
 *
 * Scope (what this function does NOT do):
 *   - never calls setSettings / changes the Green API webhook or its authorization header
 *   - never calls receiveNotification / deleteNotification (would steal events from the Cloudflare Worker)
 *   - never replies to incoming messages (incoming journal is only READ to honour STOP opt-outs)
 *   - never touches Cron-job.org schedules or the attendance-poll automation
 *
 * Environment secrets (Supabase Dashboard → Edge Functions → Secrets, or `supabase secrets set`):
 *   GREEN_API_URL          – https://7107.api.greenapi.com
 *   GREEN_API_INSTANCE_ID  – the instance id
 *   GREEN_API_TOKEN        – the instance API token
 *   WHATSAPP_CRON_SECRET   – random string; the pg_cron job sends it as the x-cron-secret header
 *   (SUPABASE_URL / SUPABASE_SECRET_KEYS are injected automatically; DB_URL / DB_SERVICE_ROLE_KEY
 *    are honoured as a fallback, like the other ARNOMA functions.)
 *
 * Deploy (auth is enforced inside the function: admin JWT or cron secret):
 *   supabase functions deploy whatsapp-reminders --no-verify-jwt --project-ref zlvnxvrzotamhpezqedr
 *
 * Actions (POST JSON { action, ... }):
 *   admin JWT : get_state, status, save_settings, set_mode, set_group, set_student,
 *               preview, send, test_message, history, refresh_delivery
 *   cron      : cron   (header x-cron-secret)
 */

// deno-lint-ignore-file no-explicit-any

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.1';
import { supabaseSecretKey } from '../_shared/secret-key.ts';
import {
  addDays,
  buildIndex,
  computeOutstanding,
  type Dataset,
  type Index,
  isFreeStudent,
  oneTimeDatesOf,
  parseScheduleString,
  parseTimeToMinutes,
  scheduleOnDate,
  statusBlock,
  WEEKDAY_NAMES,
  weekdayIndex,
} from '../_shared/unpaid.ts';

const SB_URL = Deno.env.get('SUPABASE_URL') ?? Deno.env.get('DB_URL') ?? '';
const SB_SERVICE_KEY = supabaseSecretKey();
const GA_URL = (Deno.env.get('GREEN_API_URL') ?? '').replace(/\/+$/, '');
const GA_ID = Deno.env.get('GREEN_API_INSTANCE_ID') ?? '';
const GA_TOKEN = Deno.env.get('GREEN_API_TOKEN') ?? '';
const CRON_SECRET = Deno.env.get('WHATSAPP_CRON_SECRET') ?? '';

const sb = createClient(SB_URL, SB_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info, x-cron-secret',
};

const MAX_IDS_PER_CALL = 25;
const RUN_BUDGET_MS = 110_000;
const SUCCESS_STATUSES = ['pending', 'sent', 'delivered', 'read'];

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Provider failures that must stop the whole run (rate limit / auth / quota). */
class AbortRun extends Error {}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function scrub(text: unknown): string {
  let s = String(text ?? '');
  if (GA_TOKEN) s = s.split(GA_TOKEN).join('***');
  return s.slice(0, 300);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Green API (the only place the token is used) ───────────────────────────────────────────

async function ga(method: string, opts: { body?: unknown; query?: string; timeoutMs?: number } = {}): Promise<any> {
  if (!GA_URL || !GA_ID || !GA_TOKEN) throw new HttpError(503, 'Green API is not configured on the server');
  const url = `${GA_URL}/waInstance${GA_ID}/${method}/${GA_TOKEN}${opts.query ? `?${opts.query}` : ''}`;
  const res = await fetch(url, {
    method: opts.body === undefined ? 'GET' : 'POST',
    headers: opts.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const err: any = new Error(`Green API ${method} HTTP ${res.status}: ${scrub(typeof data === 'string' ? data : JSON.stringify(data))}`);
    err.httpStatus = res.status;
    throw err;
  }
  return data;
}

// ── helpers: time, phones, templates ───────────────────────────────────────────────────────

function localParts(tz: string, at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return { dateISO: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

const hhmmToMinutes = (v: string): number | null => {
  const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
};

export function normalizePhone(raw: unknown, defaultCc: string): { ok: boolean; digits?: string; reason?: string } {
  const first = String(raw ?? '').split(/[\/;,]|\sor\s/i)[0].trim();
  let d = first.replace(/\D/g, '');
  if (!d) return { ok: false, reason: 'no_phone' };
  const international = first.startsWith('+');
  if (d.startsWith('00')) d = d.slice(2);
  const cc = String(defaultCc || '1').replace(/\D/g, '') || '1';
  if (!international && d.length === 10) d = cc + d;
  if (d.length < 8 || d.length > 15 || (!international && d.length < 11)) return { ok: false, reason: 'invalid_phone' };
  if (d.startsWith('0')) return { ok: false, reason: 'invalid_phone' };
  return { ok: true, digits: d };
}

const maskPhone = (digits?: string) => (digits ? `••••${digits.slice(-4)}` : null);

const fmtDate = (d: string) =>
  new Intl.DateTimeFormat('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${d}T12:00:00Z`));

const fmtMoney = (n: number) => `$${n.toFixed(2)}`;

export function renderTemplate(tpl: string, student: any, groupName: string, o: { dates: string[]; amount: number }, portalUrl: string) {
  const full = String(student.name || 'Student').trim();
  const MAX_LISTED = 30;
  const listed = o.dates.slice(0, MAX_LISTED).map((d) => `• ${fmtDate(d)}`);
  if (o.dates.length > MAX_LISTED) listed.push(`…and ${o.dates.length - MAX_LISTED} more`);
  const vars: Record<string, string> = {
    student_first_name: full.split(/\s+/)[0] || 'Student',
    student_full_name: full,
    group_name: groupName,
    outstanding_balance: fmtMoney(o.amount),
    unpaid_class_dates: listed.join('\n'),
    portal_url: portalUrl,
  };
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m)).slice(0, 4000);
}

function hashStr(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}

// ── data access ────────────────────────────────────────────────────────────────────────────

async function fetchAll(make: () => any): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make().range(from, from + 999);
    if (error) throw new Error(`data load failed: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < 1000) return rows;
  }
}

async function loadDataset(): Promise<Dataset> {
  const one = async (q: any) => {
    const { data, error } = await q;
    if (error) throw new Error(`data load failed: ${error.message}`);
    return data || [];
  };
  const [students, visibility, groups, payments, paymentRecords, manualEnrollments, absences, skipped, credits] = await Promise.all([
    fetchAll(() => sb.from('students').select('*').order('id')),
    fetchAll(() => sb.from('student_visibility_history').select('id, student_id, visible, effective_date').order('effective_date').order('id')),
    one(sb.from('groups').select('*').eq('active', true).order('group_name')),
    fetchAll(() => sb.from('payments').select('*').order('id', { ascending: false })),
    fetchAll(() => sb.from('payment_records').select('*').in('status', ['paid', 'excused', 'ignored']).order('id', { ascending: false })),
    one(sb.from('payment_records').select('student_id, date, notes, class_group').eq('payment_method', 'manual_enrollment')),
    fetchAll(() => sb.from('student_absences').select('*').order('id')),
    fetchAll(() => sb.from('skipped_classes').select('*').order('id')),
    fetchAll(() => sb.from('credit_payments').select('*').order('id')),
  ]);
  return { students, groups, visibility, payments, paymentRecords, manualEnrollments, absences, skipped, credits, loadedAt: Date.now() };
}

interface Ctx {
  settings: any;
  groupEnabled: Map<string, boolean>;
  groupChat: Map<string, string>;
  studentPrefs: Map<string, any>;
  today: string;
  ds?: Dataset;
  ix?: Index;
  journal?: { at: number; items: any[] | null };
  ownIds?: Set<string>;
  startedAt: number;
}

async function loadSettings(): Promise<any> {
  const { data, error } = await sb.from('whatsapp_automation_settings').select('*').eq('id', 1).maybeSingle();
  if (error || !data) throw new Error('WhatsApp automation settings are missing — run create-whatsapp-automation.sql');
  return data;
}

async function makeCtx(): Promise<Ctx> {
  const settings = await loadSettings();
  const [g, s] = await Promise.all([
    sb.from('whatsapp_group_settings').select('*'),
    sb.from('whatsapp_student_settings').select('*'),
  ]);
  return {
    settings,
    groupEnabled: new Map((g.data || []).map((r: any) => [String(r.group_name), r.enabled !== false])),
    groupChat: new Map((g.data || []).filter((r: any) => r.chat_id).map((r: any) => [String(r.group_name), String(r.chat_id)])),
    studentPrefs: new Map((s.data || []).map((r: any) => [String(r.student_id), r])),
    today: localParts(settings.timezone).dateISO,
    startedAt: Date.now(),
  };
}

/** Payment data is shared between requests handled by the same warm instance; sends always demand a fresh copy (see sendReminder). */
let sharedData: { ds: Dataset; ix: Index; today: string } | null = null;

/** Reloads the payment data when it is older than maxAgeMs (immediate re-check before every send). */
async function fresh(ctx: Ctx, maxAgeMs = 10_000): Promise<Index> {
  if (ctx.ds && ctx.ix && Date.now() - ctx.ds.loadedAt <= maxAgeMs) return ctx.ix;
  const today = localParts(ctx.settings.timezone).dateISO;
  if (sharedData && sharedData.today === today && Date.now() - sharedData.ds.loadedAt <= maxAgeMs) {
    ctx.today = today; ctx.ds = sharedData.ds; ctx.ix = sharedData.ix;
    return ctx.ix;
  }
  ctx.today = today;
  ctx.ds = await loadDataset();
  ctx.ix = buildIndex(ctx.ds, ctx.today);
  sharedData = { ds: ctx.ds, ix: ctx.ix, today };
  return ctx.ix;
}

/** Green API's message journal is slow, so it is cached between requests and never allowed to stall a page load. */
let sharedJournal: { at: number; items: any[] | null } | null = null;

async function journal(ctx: Ctx): Promise<any[] | null> {
  if (ctx.journal && Date.now() - ctx.journal.at < 60_000) return ctx.journal.items;
  if (sharedJournal && Date.now() - sharedJournal.at < (sharedJournal.items ? 90_000 : 30_000)) {
    ctx.journal = sharedJournal;
    return sharedJournal.items;
  }
  let items: any[] | null = null;
  try {
    const r = await ga('lastOutgoingMessages', { query: 'minutes=1440', timeoutMs: 6_000 });
    items = Array.isArray(r) ? r : null;
  } catch (e) {
    console.error('journal unavailable:', scrub((e as Error).message));
  }
  ctx.journal = sharedJournal = { at: Date.now(), items };
  return items;
}

const PAYMENT_WORDS = /payment|balance|outstanding|unpaid|owe\b/i;

async function ownMessageIds(ctx: Ctx, hours: number): Promise<Set<string>> {
  if (!ctx.ownIds) {
    const since = new Date(Date.now() - Math.max(hours, 1) * 3600_000).toISOString();
    const { data } = await sb.from('whatsapp_reminder_log').select('provider_message_id').not('provider_message_id', 'is', null).gte('created_at', since);
    ctx.ownIds = new Set((data || []).map((r: any) => String(r.provider_message_id)));
  }
  return ctx.ownIds;
}

/** True when a payment-style message from the attendance-poll automation went to this chat recently (our own sends are ignored). */
async function recentAttendanceReminder(ctx: Ctx, digits: string): Promise<boolean> {
  const hours = Number(ctx.settings.coordination_hours) || 0;
  if (hours <= 0) return false;
  const items = await journal(ctx);
  if (!items) return false;
  const own = await ownMessageIds(ctx, hours);
  const cutoff = Date.now() / 1000 - hours * 3600;
  const chat = `${digits}@c.us`;
  return items.some((m) => m?.chatId === chat && Number(m?.timestamp) >= cutoff && !own.has(String(m?.idMessage)) && PAYMENT_WORDS.test(String(m?.textMessage || m?.caption || '')));
}

async function recentlySent(studentId: number, hours: number): Promise<boolean> {
  if (hours <= 0) return false;
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  const { data } = await sb.from('whatsapp_reminder_log').select('id')
    .eq('student_id', studentId).in('status', SUCCESS_STATUSES).neq('trigger_type', 'test')
    .gte('created_at', since).limit(1);
  return !!(data && data.length);
}

// ── evaluation ─────────────────────────────────────────────────────────────────────────────

interface Evaluation {
  student: any;
  group: string;
  dates: string[];
  amount: number;
  price: number;
  phone: { ok: boolean; digits?: string; reason?: string };
  outstanding: boolean;
  blocks: string[];
}

function evaluate(ctx: Ctx, ix: Index, student: any): Evaluation {
  const blocks: string[] = [];
  const sb0 = statusBlock(ix, student, ctx.today);
  const o = computeOutstanding(ix, student, ctx.today);
  // A student in two groups is reminded about the unpaid classes of both
  const unpaidDates = o.secondaryDates.length ? [...o.dates, ...o.secondaryDates].sort() : o.dates;
  const phone = normalizePhone(student.phone, ctx.settings.default_country_code);
  const prefs = ctx.studentPrefs.get(String(student.id));
  let outstanding = false;

  // Anyone who owes money is reminded whatever their status (paused / graduated / hidden); only free students are exempt.
  // Checked first: statusBlock reports 'paused' before 'free', so a paused free student would otherwise slip through.
  if (isFreeStudent(student)) {
    blocks.push('free');
  } else if (sb0 && sb0 !== 'paused') {
    blocks.push(sb0);
  } else if (unpaidDates.length === 0) {
    blocks.push('no_unpaid');
  } else if (o.price <= 0) {
    blocks.push('no_price');
  } else {
    outstanding = true;
  }
  if (ctx.groupEnabled.get(String(student.group_name)) === false) blocks.push('group_disabled');
  if (prefs?.enabled === false) blocks.push('student_disabled');
  if (prefs?.opted_out) blocks.push('opted_out');
  if (!phone.ok) blocks.push(phone.reason!);

  return { student, group: String(student.group_name || ''), dates: unpaidDates, amount: o.amount, price: o.price, phone, outstanding, blocks };
}

// ── sending one reminder ───────────────────────────────────────────────────────────────────

interface SendOpts {
  trigger: 'auto' | 'manual' | 'bulk';
  slotKey?: string;
  force?: boolean;
  sentBy?: string | null;
  templateOverride?: string;
}

interface SendResult {
  student_id: number;
  name: string;
  status: 'sent' | 'dry_run' | 'skipped' | 'failed';
  reason?: string;
  amount?: number;
  dates?: string[];
  log_id?: number;
}

async function sendReminder(ctx: Ctx, studentId: number, opts: SendOpts): Promise<SendResult> {
  const live = !!ctx.settings.live_mode;

  // Recheck against the freshest payment data immediately before sending.
  const ix = await fresh(ctx);
  const student = ctx.ds!.students.find((s) => Number(s.id) === Number(studentId));
  if (!student) return { student_id: studentId, name: '?', status: 'skipped', reason: 'student_not_found' };
  const ev = evaluate(ctx, ix, student);
  const base = { student_id: studentId, name: student.name, amount: ev.amount, dates: ev.dates };
  if (ev.blocks.length) return { ...base, status: 'skipped', reason: ev.blocks[0] };

  if (live && !opts.force) {
    // The "after class" reminder is meant to follow the "before class" one on the same day, so only a very recent send blocks it.
    const spacing = opts.slotKey?.startsWith('after|') ? Math.min(1, Number(ctx.settings.min_hours_between)) : Number(ctx.settings.min_hours_between);
    if (await recentlySent(studentId, spacing)) return { ...base, status: 'skipped', reason: 'recently_sent' };
    if (await recentAttendanceReminder(ctx, ev.phone.digits!)) return { ...base, status: 'skipped', reason: 'attendance_reminder_recent' };
  }

  const fingerprint = hashStr(`${ev.dates.join(',')}|${ev.amount}`);
  let key: string;
  if (opts.trigger === 'auto') key = `auto:${studentId}:${opts.slotKey}`;
  else key = `manual:${studentId}:${fingerprint}:${ctx.today}${opts.force ? `:f${Date.now()}` : ''}`;
  if (!live) key = `dry:${key}${opts.trigger === 'auto' ? '' : `:${Date.now()}`}`;

  const row = {
    student_id: studentId,
    group_name: ev.group,
    phone_last4: ev.phone.digits!.slice(-4),
    trigger_type: opts.trigger,
    status: live ? 'pending' : 'dry_run',
    amount: ev.amount,
    unpaid_dates: ev.dates,
    dedupe_key: key,
    attempts: live ? 1 : 0,
    sent_by: opts.sentBy ?? null,
  };

  // Persistent duplicate protection: the unique dedupe_key is claimed atomically before anything is sent.
  const ins = await sb.from('whatsapp_reminder_log').upsert(row, { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('id');
  if (ins.error) throw new Error(`log insert failed: ${ins.error.message}`);
  let logId: number | undefined = ins.data?.[0]?.id;

  if (logId === undefined) {
    if (!live) return { ...base, status: 'skipped', reason: 'already_recorded' };
    const retry = await sb.from('whatsapp_reminder_log')
      .update({ status: 'pending', attempts: 2, error: null, updated_at: new Date().toISOString() })
      .eq('dedupe_key', key).eq('status', 'failed').lt('attempts', 3).select('id, attempts');
    if (!retry.data?.length) return { ...base, status: 'skipped', reason: 'duplicate' };
    logId = retry.data[0].id;
  }

  if (!live) return { ...base, status: 'dry_run', log_id: logId };

  const message = renderTemplate(opts.templateOverride ?? ctx.settings.message_template, student, ev.group, ev, ctx.settings.portal_url);
  const finish = async (patch: Record<string, unknown>) => {
    await sb.from('whatsapp_reminder_log').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', logId!);
  };

  try {
    try {
      const chk = await ga('checkWhatsapp', { body: { phoneNumber: Number(ev.phone.digits) } });
      if (chk && chk.existsWhatsapp === false) {
        await finish({ status: 'failed', error: 'number_not_on_whatsapp', attempts: 3 });
        return { ...base, status: 'failed', reason: 'number_not_on_whatsapp', log_id: logId };
      }
    } catch (e) {
      if (isFatal(e)) throw e;
      // checkWhatsapp is a best-effort pre-check only
    }
    const res = await ga('sendMessage', { body: { chatId: `${ev.phone.digits}@c.us`, message } });
    await finish({ status: 'sent', provider_message_id: res?.idMessage ?? null, error: null });
    return { ...base, status: 'sent', log_id: logId };
  } catch (e) {
    const msg = scrub((e as Error).message);
    await finish({ status: 'failed', error: msg });
    if (isFatal(e)) throw new AbortRun(msg);
    return { ...base, status: 'failed', reason: msg, log_id: logId };
  }
}

const isFatal = (e: any) => [401, 403, 429, 466].includes(Number(e?.httpStatus));

async function sendBatch(ctx: Ctx, ids: number[], opts: SendOpts, cap = Infinity) {
  const results: SendResult[] = [];
  let acted = 0;
  let lastLiveSend = 0;
  let aborted: string | null = null;

  for (const id of ids) {
    if (acted >= cap) break;
    if (Date.now() - ctx.startedAt > RUN_BUDGET_MS) { aborted = 'time_budget'; break; }
    try {
      const wait = lastLiveSend + Number(ctx.settings.delay_between_ms) - Date.now();
      if (ctx.settings.live_mode && wait > 0) await sleep(wait);
      const r = await sendReminder(ctx, id, opts);
      results.push(r);
      if (r.status === 'sent' || r.status === 'failed') lastLiveSend = Date.now();
      if (r.status === 'sent' || r.status === 'failed' || r.status === 'dry_run') acted++;
    } catch (e) {
      if (e instanceof AbortRun) { aborted = e.message; break; }
      console.error('send error:', scrub((e as Error).message));
      results.push({ student_id: id, name: '?', status: 'failed', reason: 'internal_error' });
    }
  }
  return { results, aborted };
}

// ── scheduling ─────────────────────────────────────────────────────────────────────────────

interface Slot {
  key: string;
  group: string | null; // null = every group
}

export function dueSlots(settings: any, groups: any[], skipped: Set<string>, now = new Date()): Slot[] {
  const tz = settings.timezone;
  const { dateISO: today, minutes: nowMin } = localParts(tz, now);
  const grace = Number(settings.grace_minutes) || 30;
  const slots: Slot[] = [];
  const mode = settings.schedule_mode;
  if (mode === 'manual') return slots;

  const isDue = (dayOffset: number, slotMin: number) => {
    // dayOffset: candidate date relative to today; slotMin relative to that date's midnight
    const elapsed = nowMin - (slotMin + dayOffset * 1440);
    return elapsed >= 0 && elapsed < grace;
  };
  const times: number[] = (settings.send_times || []).map(hhmmToMinutes).filter((m: number | null) => m !== null);

  for (const offset of [-1, 0, 1]) {
    const date = addDays(today, offset);
    const dow = weekdayIndex(date);

    if (mode === 'daily') {
      for (const t of times) if (isDue(offset, t)) slots.push({ key: `daily|${date}|${t}`, group: null });
    } else if (mode === 'weekly') {
      if ((settings.days_of_week || []).includes(dow)) for (const t of times) if (isDue(offset, t)) slots.push({ key: `weekly|${date}|${t}`, group: null });
    } else if (mode === 'custom') {
      for (const cs of settings.custom_slots || []) {
        const t = hhmmToMinutes(cs?.time);
        if (Number(cs?.day) === dow && t !== null && isDue(offset, t)) slots.push({ key: `custom|${date}|${t}`, group: null });
      }
    } else if (mode === 'class_day' || mode === 'before_class' || mode === 'after_class') {
      for (const g of groups) {
        if (skipped.has(`${date}-${g.group_name}`)) continue;
        const sessions: number[] = [];
        for (const sess of parseScheduleString(scheduleOnDate(g, date))) {
          if (sess.day !== WEEKDAY_NAMES[dow]) continue;
          const m = parseTimeToMinutes(sess.time);
          if (m !== null) sessions.push(m);
        }
        if (Array.isArray(g.one_time_schedules)) {
          for (const ot of g.one_time_schedules) {
            if (String(ot?.date || '').split('T')[0] === date) {
              const m = parseTimeToMinutes(ot?.time);
              if (m !== null) sessions.push(m);
            }
          }
        }
        if (!sessions.length && oneTimeDatesOf(g).has(date)) continue;
        for (const classMin of sessions) {
          if (mode === 'before_class') {
            const t = classMin - (Number(settings.minutes_before_class) || 0);
            if (isDue(offset, t)) slots.push({ key: `before|${g.group_name}|${date}|${classMin}`, group: String(g.group_name) });
          } else if (mode === 'class_day') {
            for (const t of times) if (isDue(offset, t)) slots.push({ key: `class|${g.group_name}|${date}|${t}`, group: String(g.group_name) });
          }
          // Groups store start times only, so the end of class is start + the configured class length.
          if (mode === 'after_class' || settings.also_after_class) {
            const t = classMin + (Number(settings.class_duration_minutes) || 90);
            if (isDue(offset, t)) slots.push({ key: `after|${g.group_name}|${date}|${classMin}`, group: String(g.group_name) });
          }
        }
      }
    }
  }
  return slots;
}

async function loadGroupsAndSkipped() {
  const [g, s] = await Promise.all([
    sb.from('groups').select('*').eq('active', true),
    fetchAll(() => sb.from('skipped_classes').select('group_name, class_date').order('id')),
  ]);
  const skipped = new Set<string>(s.map((r: any) => `${String(r.class_date || '').split('T')[0]}-${r.group_name}`));
  return { groups: g.data || [], skipped };
}

// ── journal-based housekeeping (read-only) ─────────────────────────────────────────────────

async function refreshDelivery(ctx: Ctx): Promise<number> {
  const items = await journal(ctx);
  if (!items) return 0;
  const byId = new Map(items.map((m) => [String(m.idMessage), m]));
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data } = await sb.from('whatsapp_reminder_log').select('id, status, provider_message_id')
    .in('status', ['sent', 'delivered']).not('provider_message_id', 'is', null).gte('created_at', since).limit(200);
  let changed = 0;
  for (const row of data || []) {
    const st = String(byId.get(String(row.provider_message_id))?.statusMessage || '').toLowerCase();
    let patch: Record<string, unknown> | null = null;
    if ((st === 'delivered' && row.status === 'sent') || st === 'read') patch = { status: st };
    else if (st === 'failed' || st === 'noaccount') patch = { status: 'failed', error: `delivery_${st}`, attempts: 3 };
    if (patch) {
      await sb.from('whatsapp_reminder_log').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', row.id);
      changed++;
    }
  }
  return changed;
}

const STOP_RE = /^\s*(stop|unsubscribe|opt[\s-]?out|stop reminders?|cancel reminders?)\s*[.!]*\s*$/i;

/** Reads (never answers) recent private messages and records STOP-style opt-outs. */
async function scanOptOuts(ctx: Ctx): Promise<number> {
  let incoming: any;
  try {
    incoming = await ga('lastIncomingMessages', { query: 'minutes=120' });
  } catch (e) {
    console.error('incoming journal unavailable:', scrub((e as Error).message));
    return 0;
  }
  const chats = new Set<string>();
  for (const m of Array.isArray(incoming) ? incoming : []) {
    if (typeof m?.chatId === 'string' && m.chatId.endsWith('@c.us') && STOP_RE.test(String(m?.textMessage || ''))) chats.add(m.chatId.replace('@c.us', ''));
  }
  if (!chats.size) return 0;

  const { data: students } = await sb.from('students').select('id, phone');
  let n = 0;
  for (const s of students || []) {
    const p = normalizePhone(s.phone, ctx.settings.default_country_code);
    if (p.ok && chats.has(p.digits!) && !ctx.studentPrefs.get(String(s.id))?.opted_out) {
      await sb.from('whatsapp_student_settings').upsert(
        { student_id: s.id, opted_out: true, opt_out_source: 'whatsapp_stop', opted_out_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        { onConflict: 'student_id' },
      );
      ctx.studentPrefs.set(String(s.id), { ...(ctx.studentPrefs.get(String(s.id)) || {}), opted_out: true });
      n++;
    }
  }
  return n;
}

async function failStalePending() {
  const cutoff = new Date(Date.now() - 10 * 60_000).toISOString();
  await sb.from('whatsapp_reminder_log')
    .update({ status: 'failed', error: 'interrupted (delivery unknown)', attempts: 99, updated_at: new Date().toISOString() })
    .eq('status', 'pending').lt('updated_at', cutoff);
}

// ── actions ────────────────────────────────────────────────────────────────────────────────

async function actionCron() {
  const ctx = await makeCtx();
  const s = ctx.settings;
  if (!s.master_enabled) return { skipped: 'master_off' };

  await failStalePending();
  const summary: any = { at: new Date().toISOString(), mode: s.live_mode ? 'live' : 'test', due_slots: 0, sent: 0, dry_run: 0, failed: 0, skipped: 0 };

  summary.opt_outs = await scanOptOuts(ctx);
  summary.delivery_updates = await refreshDelivery(ctx);

  const { groups, skipped } = await loadGroupsAndSkipped();
  const slots = dueSlots(s, groups, skipped);
  summary.due_slots = slots.length;

  if (slots.length) {
    const ix = await fresh(ctx, 0);
    const jobs: { id: number; slot: Slot }[] = [];
    const seen = new Set<string>();
    for (const slot of slots) {
      for (const st of ctx.ds!.students) {
        if (slot.group && String(st.group_name) !== slot.group && String(st.secondary_group_name || '') !== slot.group) continue;
        const k = `${st.id}|${slot.key}`;
        if (seen.has(k)) continue;
        seen.add(k);
        if (evaluate(ctx, ix, st).blocks.length === 0) jobs.push({ id: st.id, slot });
      }
    }
    let acted = 0;
    let lastLiveSend = 0;
    for (const job of jobs) {
      if (acted >= Number(s.max_per_run) || Date.now() - ctx.startedAt > RUN_BUDGET_MS) break;
      try {
        const wait = lastLiveSend + Number(s.delay_between_ms) - Date.now();
        if (s.live_mode && wait > 0) await sleep(wait);
        const r = await sendReminder(ctx, job.id, { trigger: 'auto', slotKey: job.slot.key });
        if (r.status === 'sent' || r.status === 'failed') lastLiveSend = Date.now();
        if (r.status === 'sent') { summary.sent++; acted++; }
        else if (r.status === 'dry_run') { summary.dry_run++; acted++; }
        else if (r.status === 'failed') { summary.failed++; acted++; }
        else summary.skipped++;
      } catch (e) {
        if (e instanceof AbortRun) { summary.aborted = e.message; break; }
        console.error('cron send error:', scrub((e as Error).message));
        summary.failed++;
      }
    }
  }

  await sb.from('whatsapp_automation_settings').update({ last_run_at: summary.at, last_run_summary: summary }).eq('id', 1);
  return summary;
}

async function actionGetState() {
  const ctx = await makeCtx();
  const [groups, students, sent, failed, dry, last30] = await Promise.all([
    sb.from('groups').select('group_name').eq('active', true).order('group_name'),
    sb.from('whatsapp_student_settings').select('*'),
    sb.from('whatsapp_reminder_log').select('id', { count: 'exact', head: true }).in('status', ['sent', 'delivered', 'read']).neq('trigger_type', 'test'),
    sb.from('whatsapp_reminder_log').select('id', { count: 'exact', head: true }).eq('status', 'failed'),
    sb.from('whatsapp_reminder_log').select('id', { count: 'exact', head: true }).eq('status', 'dry_run'),
    sb.from('whatsapp_reminder_log').select('id', { count: 'exact', head: true }).in('status', ['sent', 'delivered', 'read']).neq('trigger_type', 'test')
      .gte('created_at', new Date(Date.now() - 30 * 86400_000).toISOString()),
  ]);
  return {
    settings: ctx.settings,
    groups: (groups.data || []).map((g: any) => ({ group_name: g.group_name, enabled: ctx.groupEnabled.get(String(g.group_name)) !== false, chat_id: ctx.groupChat.get(String(g.group_name)) ?? '' })),
    student_prefs: students.data || [],
    stats: { sent_total: sent.count || 0, sent_30d: last30.count || 0, failed_total: failed.count || 0, dry_run_total: dry.count || 0 },
    configured: !!(GA_URL && GA_ID && GA_TOKEN),
    cron_secret_set: !!CRON_SECRET,
    today: ctx.today,
  };
}

async function actionStatus() {
  try {
    const r = await ga('getStateInstance');
    return { configured: true, state: r?.stateInstance ?? 'unknown' };
  } catch (e) {
    return { configured: !!(GA_URL && GA_ID && GA_TOKEN), state: 'unreachable', error: scrub((e as Error).message) };
  }
}

const num = (v: any, min: number, max: number, field: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${field} must be between ${min} and ${max}`);
  return Math.round(n);
};

function validateTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new HttpError(400, 'Invalid timezone');
  }
}

async function actionSaveSettings(body: any, userId: string) {
  const i = body.settings || {};
  const patch: Record<string, unknown> = {};
  if ('master_enabled' in i) patch.master_enabled = !!i.master_enabled;
  if ('schedule_mode' in i) {
    if (!['manual', 'class_day', 'before_class', 'after_class', 'daily', 'weekly', 'custom'].includes(i.schedule_mode)) throw new HttpError(400, 'Invalid schedule mode');
    patch.schedule_mode = i.schedule_mode;
  }
  if ('timezone' in i) { validateTimezone(String(i.timezone)); patch.timezone = String(i.timezone); }
  if ('send_times' in i) {
    const t = (Array.isArray(i.send_times) ? i.send_times : []).map(String);
    if (t.some((x: string) => hhmmToMinutes(x) === null) || t.length > 12) throw new HttpError(400, 'Send times must be HH:MM');
    patch.send_times = t;
  }
  if ('days_of_week' in i) {
    const d = (Array.isArray(i.days_of_week) ? i.days_of_week : []).map(Number);
    if (d.some((x: number) => !Number.isInteger(x) || x < 0 || x > 6)) throw new HttpError(400, 'Invalid weekday');
    patch.days_of_week = [...new Set(d)];
  }
  if ('custom_slots' in i) {
    const c = Array.isArray(i.custom_slots) ? i.custom_slots : [];
    if (c.length > 50 || c.some((x: any) => !(Number.isInteger(Number(x?.day)) && Number(x.day) >= 0 && Number(x.day) <= 6) || hhmmToMinutes(x?.time) === null)) {
      throw new HttpError(400, 'Invalid custom schedule');
    }
    patch.custom_slots = c.map((x: any) => ({ day: Number(x.day), time: String(x.time) }));
  }
  if ('minutes_before_class' in i) patch.minutes_before_class = num(i.minutes_before_class, 0, 10080, 'minutes_before_class');
  if ('also_after_class' in i) patch.also_after_class = !!i.also_after_class;
  if ('class_duration_minutes' in i) patch.class_duration_minutes = num(i.class_duration_minutes, 15, 480, 'class_duration_minutes');
  if ('grace_minutes' in i) patch.grace_minutes = num(i.grace_minutes, 5, 180, 'grace_minutes');
  if ('min_hours_between' in i) patch.min_hours_between = num(i.min_hours_between, 0, 720, 'min_hours_between');
  if ('coordination_hours' in i) patch.coordination_hours = num(i.coordination_hours, 0, 24, 'coordination_hours');
  if ('delay_between_ms' in i) patch.delay_between_ms = num(i.delay_between_ms, 1000, 30000, 'delay_between_ms');
  if ('max_per_run' in i) patch.max_per_run = num(i.max_per_run, 1, 100, 'max_per_run');
  if ('default_country_code' in i) {
    const cc = String(i.default_country_code).replace(/\D/g, '');
    if (!cc || cc.length > 4) throw new HttpError(400, 'Invalid country code');
    patch.default_country_code = cc;
  }
  if ('portal_url' in i) {
    if (!/^https:\/\/[^\s]+$/.test(String(i.portal_url))) throw new HttpError(400, 'Portal URL must start with https://');
    patch.portal_url = String(i.portal_url);
  }
  if ('test_phone' in i) {
    const raw = String(i.test_phone || '').trim();
    patch.test_phone = raw || null;
  }
  if ('message_template' in i) {
    const tpl = String(i.message_template || '');
    if (!tpl.trim() || tpl.length > 3500) throw new HttpError(400, 'Template must be 1–3500 characters');
    patch.message_template = tpl;
  }
  if ('cancel_notify_enabled' in i) patch.cancel_notify_enabled = !!i.cancel_notify_enabled;
  if ('class_start_notify_enabled' in i) patch.class_start_notify_enabled = !!i.class_start_notify_enabled;
  if ('class_start_message_template' in i) {
    const tpl = String(i.class_start_message_template || '');
    if (!tpl.includes('{{meet_link}}') || tpl.length > 2000) throw new HttpError(400, 'Class-start message must include {{meet_link}} and be under 2000 characters');
    patch.class_start_message_template = tpl;
  }
  if ('cancel_message_template' in i) {
    const tpl = String(i.cancel_message_template || '');
    if (!tpl.trim() || tpl.length > 2000) throw new HttpError(400, 'Cancellation message must be 1–2000 characters');
    patch.cancel_message_template = tpl;
  }
  patch.updated_at = new Date().toISOString();
  patch.updated_by = userId;
  const { error } = await sb.from('whatsapp_automation_settings').update(patch).eq('id', 1);
  if (error) throw new Error(error.message);
  return { ok: true };
}

async function actionSetMode(body: any, userId: string) {
  if (!body.live) {
    await sb.from('whatsapp_automation_settings').update({ live_mode: false, updated_at: new Date().toISOString(), updated_by: userId }).eq('id', 1);
    return { ok: true, live_mode: false };
  }
  if (body.confirm !== 'GO LIVE') throw new HttpError(400, 'Live activation requires typing GO LIVE');
  const st = await actionStatus();
  if (st.state !== 'authorized') throw new HttpError(409, `WhatsApp instance is not authorized (state: ${st.state})`);
  await sb.from('whatsapp_automation_settings').update({ live_mode: true, updated_at: new Date().toISOString(), updated_by: userId }).eq('id', 1);
  return { ok: true, live_mode: true };
}

async function actionSetGroup(body: any) {
  const name = String(body.group_name || '').trim();
  if (!name) throw new HttpError(400, 'group_name required');
  // Only the fields that were sent are changed, so saving a chat id never flips the reminder switch.
  const patch: Record<string, unknown> = { group_name: name, updated_at: new Date().toISOString() };
  if ('enabled' in body) patch.enabled = !!body.enabled;
  if ('chat_id' in body) {
    const chat = String(body.chat_id ?? '').trim();
    if (chat && !/^[0-9]+(-[0-9]+)?@g\.us$/.test(chat)) throw new HttpError(400, 'WhatsApp group ID must look like 1203630000000000@g.us');
    patch.chat_id = chat || null;
  }
  const { error } = await sb.from('whatsapp_group_settings').upsert(patch, { onConflict: 'group_name' });
  if (error) throw new Error(error.message);
  return { ok: true };
}

async function actionSetStudent(body: any) {
  const id = Number(body.student_id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'student_id required');
  const patch: Record<string, unknown> = { student_id: id, updated_at: new Date().toISOString() };
  if ('enabled' in body) patch.enabled = !!body.enabled;
  if ('opted_out' in body) {
    patch.opted_out = !!body.opted_out;
    patch.opt_out_source = body.opted_out ? 'admin' : null;
    patch.opted_out_at = body.opted_out ? new Date().toISOString() : null;
  }
  const { error } = await sb.from('whatsapp_student_settings').upsert(patch, { onConflict: 'student_id' });
  if (error) throw new Error(error.message);
  return { ok: true };
}

async function actionPreview(body: any) {
  const t0 = Date.now();
  const ctx = await makeCtx();
  const t1 = Date.now();
  const hoursCoord = Number(ctx.settings.coordination_hours) || 0;
  // Payment data, the WhatsApp journal and our own message ids are independent, so they load together.
  const [ix] = await Promise.all([
    fresh(ctx, body.refresh ? 0 : 30_000),
    hoursCoord > 0 ? journal(ctx) : Promise.resolve(null),
    hoursCoord > 0 ? ownMessageIds(ctx, hoursCoord) : Promise.resolve(null),
  ]);
  const t2 = Date.now();
  const wanted = Array.isArray(body.studentIds) ? new Set(body.studentIds.map(Number)) : null;
  if (wanted && wanted.size > 200) throw new HttpError(400, 'Too many students');
  const template = typeof body.template === 'string' && body.template.trim() ? body.template.slice(0, 3500) : ctx.settings.message_template;

  const hours = Number(ctx.settings.min_hours_between) || 0;
  const recent = new Set<number>();
  if (hours > 0) {
    const { data } = await sb.from('whatsapp_reminder_log').select('student_id').in('status', SUCCESS_STATUSES).neq('trigger_type', 'test')
      .gte('created_at', new Date(Date.now() - hours * 3600_000).toISOString());
    (data || []).forEach((r: any) => recent.add(Number(r.student_id)));
  }

  let outstandingStudents = 0, outstandingTotal = 0, remindable = 0, remindableTotal = 0, unpriced = 0;
  const rows: any[] = [];
  for (const st of ctx.ds!.students) {
    const ev = evaluate(ctx, ix, st);
    if (ev.amount > 0) { outstandingStudents++; outstandingTotal += ev.amount; }
    else if (ev.dates.length > 0) unpriced++;
    const notes: string[] = [];
    if (ev.blocks.length === 0) {
      remindable++; remindableTotal += ev.amount;
      if (recent.has(Number(st.id))) notes.push('recently_sent');
      if (await recentAttendanceReminder(ctx, ev.phone.digits!)) notes.push('attendance_reminder_recent');
    }
    const relevant = ev.amount > 0 || (wanted && wanted.has(Number(st.id)));
    if (!relevant) continue;
    if (wanted && !wanted.has(Number(st.id))) continue;
    rows.push({
      student_id: st.id,
      name: st.name,
      group: ev.group,
      phone_masked: maskPhone(ev.phone.digits),
      unpaid_dates: ev.dates,
      amount: ev.amount,
      price: ev.price,
      blocks: ev.blocks,
      notes,
      eligible: ev.blocks.length === 0,
      message: body.includeMessages && ev.dates.length && ev.blocks.every((b) => b !== 'no_unpaid')
        ? renderTemplate(template, st, ev.group, ev, ctx.settings.portal_url) : undefined,
    });
  }
  rows.sort((a, b) => b.amount - a.amount || String(a.name).localeCompare(String(b.name)));
  return {
    today: ctx.today,
    live_mode: !!ctx.settings.live_mode,
    summary: {
      outstanding_students: outstandingStudents,
      unpriced_students: unpriced,
      outstanding_total: Math.round(outstandingTotal * 100) / 100,
      remindable_students: remindable,
      remindable_total: Math.round(remindableTotal * 100) / 100,
    },
    rows,
    timings_ms: { settings: t1 - t0, data_and_journal: t2 - t1, compute: Date.now() - t2 },
  };
}

async function actionSend(body: any, userId: string) {
  const ids: number[] = [...new Set<number>((Array.isArray(body.studentIds) ? body.studentIds : []).map(Number))]
    .filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) throw new HttpError(400, 'studentIds required');
  if (ids.length > MAX_IDS_PER_CALL) throw new HttpError(400, `Send at most ${MAX_IDS_PER_CALL} students per request`);
  const ctx = await makeCtx();
  await failStalePending();
  const { results, aborted } = await sendBatch(ctx, ids, {
    trigger: ids.length > 1 ? 'bulk' : 'manual',
    force: !!body.force,
    sentBy: userId,
  });
  return { live_mode: !!ctx.settings.live_mode, results, aborted };
}

async function actionTestMessage(body: any, userId: string) {
  const ctx = await makeCtx();
  const raw = String(body.phone || ctx.settings.test_phone || '');
  const phone = normalizePhone(raw, ctx.settings.default_country_code);
  if (!phone.ok) throw new HttpError(400, 'Enter a valid test WhatsApp number');

  const { data: recent } = await sb.from('whatsapp_reminder_log').select('id').eq('trigger_type', 'test')
    .gte('created_at', new Date(Date.now() - 10_000).toISOString()).limit(1);
  if (recent?.length) throw new HttpError(429, 'Please wait a few seconds between test messages');

  const sample = { name: 'Alex Sample' };
  const today = ctx.today;
  const message = '🧪 *TEST MESSAGE — sample data only*\n\n' + renderTemplate(
    typeof body.template === 'string' && body.template.trim() ? body.template.slice(0, 3500) : ctx.settings.message_template,
    sample, 'A', { dates: [addDays(today, -14), addDays(today, -7)], amount: 60 }, ctx.settings.portal_url,
  );
  const { data: row } = await sb.from('whatsapp_reminder_log').insert({
    student_id: 0, phone_last4: phone.digits!.slice(-4), trigger_type: 'test', status: 'pending', amount: 60,
    dedupe_key: `test:${Date.now()}`, attempts: 1, sent_by: userId,
  }).select('id').single();
  try {
    const res = await ga('sendMessage', { body: { chatId: `${phone.digits}@c.us`, message } });
    await sb.from('whatsapp_reminder_log').update({ status: 'sent', provider_message_id: res?.idMessage ?? null, updated_at: new Date().toISOString() }).eq('id', row?.id);
    return { ok: true, sent_to: maskPhone(phone.digits) };
  } catch (e) {
    const msg = scrub((e as Error).message);
    await sb.from('whatsapp_reminder_log').update({ status: 'failed', error: msg, updated_at: new Date().toISOString() }).eq('id', row?.id);
    throw new HttpError(502, `Test message failed: ${msg}`);
  }
}

async function actionNotifyClassCancelled(body: any, userId: string) {
  const group = String(body.group_name || '').trim();
  const date = String(body.class_date || '').trim();
  if (!group || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'group_name and class_date (YYYY-MM-DD) required');

  const ctx = await makeCtx();
  if (!ctx.settings.cancel_notify_enabled) return { status: 'skipped', reason: 'disabled' };
  if (date < ctx.today) return { status: 'skipped', reason: 'past_class' };
  const chat = ctx.groupChat.get(group);
  if (!chat) return { status: 'skipped', reason: 'no_chat' };

  // Only announce a cancellation that is actually recorded in the Calendar.
  const [cancelled, grp] = await Promise.all([
    sb.from('skipped_classes').select('id').eq('group_name', group).eq('class_date', date).eq('skip_type', 'class-canceled').limit(1),
    sb.from('groups').select('schedule, schedule_history, one_time_schedules').eq('group_name', group).maybeSingle(),
  ]);
  if (!cancelled.data?.length) return { status: 'skipped', reason: 'not_cancelled' };

  const times: string[] = [];
  for (const s of parseScheduleString(scheduleOnDate(grp.data, date))) if (s.day === WEEKDAY_NAMES[weekdayIndex(date)]) times.push(s.time);
  for (const ot of Array.isArray(grp.data?.one_time_schedules) ? grp.data!.one_time_schedules : []) {
    if (String(ot?.date || '').split('T')[0] === date && ot?.time) times.push(String(ot.time));
  }
  const vars: Record<string, string> = {
    group_name: group,
    class_date: fmtDate(date),
    class_time: times.length ? ` at ${[...new Set(times)].join(' & ')}` : '',
  };
  const message = String(ctx.settings.cancel_message_template).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m)).slice(0, 2000);

  const live = !!ctx.settings.live_mode;
  const key = live ? `cancel:${group}:${date}` : `dry:cancel:${group}:${date}:${Date.now()}`;
  const ins = await sb.from('whatsapp_reminder_log').upsert({
    student_id: 0, group_name: group, trigger_type: 'cancel', status: live ? 'pending' : 'dry_run', unpaid_dates: [date],
    dedupe_key: key, attempts: live ? 1 : 0, sent_by: userId,
  }, { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('id');
  if (ins.error) throw new Error(`log insert failed: ${ins.error.message}`);
  let logId: number | undefined = ins.data?.[0]?.id;

  if (logId === undefined) {
    // Same cancellation already announced: only a previous failure may be retried.
    const retry = await sb.from('whatsapp_reminder_log')
      .update({ status: 'pending', attempts: 2, error: null, updated_at: new Date().toISOString() })
      .eq('dedupe_key', key).eq('status', 'failed').lt('attempts', 3).select('id');
    if (!retry.data?.length) return { status: 'skipped', reason: 'already_sent' };
    logId = retry.data[0].id;
  }
  if (!live) return { status: 'dry_run', group, class_date: date };

  const finish = (patch: Record<string, unknown>) =>
    sb.from('whatsapp_reminder_log').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', logId!);
  try {
    const res = await ga('sendMessage', { body: { chatId: chat, message } });
    await finish({ status: 'sent', provider_message_id: res?.idMessage ?? null, error: null });
    return { status: 'sent', group, class_date: date };
  } catch (e) {
    const msg = scrub((e as Error).message);
    await finish({ status: 'failed', error: msg });
    return { status: 'failed', reason: msg };
  }
}

async function actionNotifyClassStarted(body: any, userId: string) {
  const group = String(body.group_name || '').trim();
  const link = String(body.meet_link || '').trim();
  if (!group) throw new HttpError(400, 'group_name required');
  if (link.length > 300 || !/^https:\/\/[^\s]+$/.test(link)) throw new HttpError(400, 'meet_link must be an https link');

  const ctx = await makeCtx();
  if (!ctx.settings.class_start_notify_enabled) return { status: 'skipped', reason: 'disabled' };
  const chat = ctx.groupChat.get(group);
  if (!chat) return { status: 'skipped', reason: 'no_chat' };

  const message = String(ctx.settings.class_start_message_template)
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k === 'group_name' ? group : k === 'meet_link' ? link : m)).slice(0, 2000);

  // The same link posted twice on the same day for the same group is a duplicate; a different link is a new class.
  const live = !!ctx.settings.live_mode;
  const base = `start:${group}:${ctx.today}:${hashStr(link)}`;
  const key = live ? base : `dry:${base}:${Date.now()}`;
  const ins = await sb.from('whatsapp_reminder_log').upsert({
    student_id: 0, group_name: group, trigger_type: 'start', status: live ? 'pending' : 'dry_run', unpaid_dates: [ctx.today],
    dedupe_key: key, attempts: live ? 1 : 0, sent_by: userId,
  }, { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('id');
  if (ins.error) throw new Error(`log insert failed: ${ins.error.message}`);
  let logId: number | undefined = ins.data?.[0]?.id;

  if (logId === undefined) {
    const retry = await sb.from('whatsapp_reminder_log')
      .update({ status: 'pending', attempts: 2, error: null, updated_at: new Date().toISOString() })
      .eq('dedupe_key', key).eq('status', 'failed').lt('attempts', 3).select('id');
    if (!retry.data?.length) return { status: 'skipped', reason: 'already_sent' };
    logId = retry.data[0].id;
  }
  if (!live) return { status: 'dry_run', group };

  const finish = (patch: Record<string, unknown>) =>
    sb.from('whatsapp_reminder_log').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', logId!);
  try {
    const res = await ga('sendMessage', { body: { chatId: chat, message } });
    await finish({ status: 'sent', provider_message_id: res?.idMessage ?? null, error: null });
    return { status: 'sent', group };
  } catch (e) {
    const msg = scrub((e as Error).message);
    await finish({ status: 'failed', error: msg });
    return { status: 'failed', reason: msg };
  }
}

async function actionHistory(body: any) {
  const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 200);
  const offset = Math.max(Number(body.offset) || 0, 0);
  let q = sb.from('whatsapp_reminder_log')
    .select('id, created_at, student_id, group_name, phone_last4, trigger_type, status, amount, unpaid_dates, error, attempts', { count: 'exact' })
    .order('id', { ascending: false }).range(offset, offset + limit - 1);
  if (body.status === 'failed') q = q.eq('status', 'failed');
  else if (body.status === 'sent') q = q.in('status', ['sent', 'delivered', 'read']);
  else if (body.status === 'dry_run') q = q.eq('status', 'dry_run');
  const { data, count, error } = await q;
  if (error) throw new Error(error.message);
  const ids = [...new Set((data || []).map((r: any) => r.student_id).filter((n: number) => n > 0))];
  const names = new Map<number, string>();
  if (ids.length) {
    const { data: st } = await sb.from('students').select('id, name').in('id', ids);
    (st || []).forEach((s: any) => names.set(Number(s.id), s.name));
  }
  return {
    total: count || 0,
    rows: (data || []).map((r: any) => ({ ...r, name: r.student_id > 0 ? names.get(Number(r.student_id)) ?? '—' : r.trigger_type === 'cancel' ? 'Class cancellation' : r.trigger_type === 'start' ? 'Class link posted' : 'Test message', phone_last4: r.phone_last4 ? `••••${r.phone_last4}` : null })),
  };
}

// ── auth + routing ─────────────────────────────────────────────────────────────────────────

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

async function requireAdmin(req: Request): Promise<string> {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!jwt) throw new HttpError(401, 'Sign in required');
  const { data, error } = await sb.auth.getUser(jwt);
  if (error || !data?.user) throw new HttpError(401, 'Invalid session');
  const { data: admin } = await sb.from('admin_accounts').select('*').eq('auth_user_id', data.user.id).maybeSingle();
  if (!admin || admin.is_active === false) throw new HttpError(403, 'Administrators only');
  return data.user.id;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    let body: any;
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, 'Invalid JSON');
    }
    const action = String(body?.action || '');

    if (action === 'cron') {
      const provided = req.headers.get('x-cron-secret') || '';
      if (!CRON_SECRET || !timingSafeEqual(provided, CRON_SECRET)) throw new HttpError(401, 'Unauthorized');
      return json(await actionCron());
    }

    const userId = await requireAdmin(req);
    switch (action) {
      case 'get_state': return json(await actionGetState());
      case 'status': return json(await actionStatus());
      case 'save_settings': return json(await actionSaveSettings(body, userId));
      case 'set_mode': return json(await actionSetMode(body, userId));
      case 'set_group': return json(await actionSetGroup(body));
      case 'set_student': return json(await actionSetStudent(body));
      case 'preview': return json(await actionPreview(body));
      case 'send': return json(await actionSend(body, userId));
      case 'test_message': return json(await actionTestMessage(body, userId));
      case 'notify_class_cancelled': return json(await actionNotifyClassCancelled(body, userId));
      case 'notify_class_started': return json(await actionNotifyClassStarted(body, userId));
      case 'history': return json(await actionHistory(body));
      case 'refresh_delivery': {
        const ctx = await makeCtx();
        return json({ updated: await refreshDelivery(ctx) });
      }
      default: throw new HttpError(400, 'Unknown action');
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('whatsapp-reminders error:', scrub((e as Error)?.message));
    return json({ error: 'Internal error' }, 500);
  }
});
