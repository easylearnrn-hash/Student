/**
 * ARNOMA – whatsapp-polls Edge Function
 *
 * Automated WhatsApp polls (attendance polls etc.) through Green API `sendPoll`, scheduled and managed
 * from whatsapp.html → "Automated Polls". It replaces the cron-job.org jobs: pg_cron calls this function
 * every minute (header x-cron-secret) and it sends whatever is due, whether or not anyone is logged in.
 *
 * It also receives the Green API webhook (poll votes) — replacing the old Cloudflare Worker — to send private answers
 * and to mark "I will be absent" students absent in the Calendar (see handlePollWebhook).
 *
 * Scope (what this function does NOT do):
 *   - never calls receiveNotification / deleteNotification (that would steal events from other consumers)
 *   - never touches the payment-reminder tables, the whatsapp-reminders function or its pg_cron job
 *   - never talks to cron-job.org (the admin disables those jobs there; see legacy_handoff_confirmed)
 *   - changes the Green API webhook ONLY when an admin presses "Switch to this website" / "Switch back" (webhook_switch / webhook_restore)
 *
 * Environment secrets (the first four are already used by whatsapp-reminders):
 *   GREEN_API_URL, GREEN_API_INSTANCE_ID, GREEN_API_TOKEN, WHATSAPP_CRON_SECRET
 *   POLL_WEBHOOK_TOKEN – random value Green API sends as `Authorization: Bearer <token>` with every webhook
 *   (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected automatically; DB_URL / DB_SERVICE_ROLE_KEY are
 *    honoured as a fallback, like the other ARNOMA functions.)
 *
 * Deploy (auth is enforced inside the function: admin JWT, cron secret or webhook token):
 *   supabase functions deploy whatsapp-polls --no-verify-jwt --project-ref zlvnxvrzotamhpezqedr
 *
 * Requests (POST JSON):
 *   Green API webhook : { typeWebhook, instanceData, senderData, messageData … }  + Authorization: Bearer POLL_WEBHOOK_TOKEN
 *   admin JWT         : { action: get_state | discover_groups | save | duplicate | set_status | set_responses | delete | send_now | test |
 *                         test_reply | history | preview_schedule | response_history | response_stats | refresh_response_delivery |
 *                         webhook_status | webhook_switch | webhook_restore | webhook_forward }
 *   cron secret       : { action: 'cron' }  (header x-cron-secret, sent by pg_cron)
 */

// deno-lint-ignore-file no-explicit-any

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.1';
import { buildIndex, computeOutstanding, getStudentClassPrice, isFreeStudent, loadCalendarDataset, parseScheduleString, secondaryGroupOf, WEEKDAY_NAMES } from '../_shared/unpaid.ts';
import { addDaysISO, describeSchedule, dueSlot, isValidDateISO, isValidTimeZone, localDateISO, nextRuns, parseHHMM, type PollSchedule } from '../_shared/poll-schedule.ts';

const SB_URL = Deno.env.get('SUPABASE_URL') ?? Deno.env.get('DB_URL') ?? '';
const SB_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('DB_SERVICE_ROLE_KEY') ?? '';
const GA_URL = (Deno.env.get('GREEN_API_URL') ?? '').replace(/\/+$/, '');
const GA_ID = Deno.env.get('GREEN_API_INSTANCE_ID') ?? '';
const GA_TOKEN = Deno.env.get('GREEN_API_TOKEN') ?? '';
const CRON_SECRET = Deno.env.get('WHATSAPP_CRON_SECRET') ?? '';
const WEBHOOK_TOKEN = Deno.env.get('POLL_WEBHOOK_TOKEN') ?? '';

const sb = createClient(SB_URL, SB_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info, x-cron-secret',
};

const AUTOMATIONS = 'whatsapp_poll_automations';
const RUNS = 'whatsapp_poll_runs';
const GRACE_MINUTES = 20; // a due slot may still be sent this long after its time (covers a missed cron tick)
const RUN_BUDGET_MS = 50_000;
const DELAY_BETWEEN_SENDS_MS = 1_500;
const MAX_ATTEMPTS = 3;
const GROUP_CHAT_RE = /^[0-9]+(-[0-9]+)?@g\.us$/;

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** Green API answered with a non-2xx status: nothing was queued, so retrying is safe. */
class GaHttpError extends Error {
  constructor(public httpStatus: number, message: string, public body: unknown) {
    super(message);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function scrub(text: unknown): string {
  let s = String(text ?? '');
  if (GA_TOKEN) s = s.split(GA_TOKEN).join('***');
  return s.slice(0, 500);
}

/** JSON safe to store: token removed, size capped. */
function scrubJson(value: unknown): unknown {
  let s = JSON.stringify(value ?? null) ?? 'null';
  if (GA_TOKEN) s = s.split(GA_TOKEN).join('***');
  if (s.length > 2000) return { truncated: s.slice(0, 2000) };
  return JSON.parse(s);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowISO = () => new Date().toISOString();

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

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
  if (!res.ok) throw new GaHttpError(res.status, `Green API ${method} HTTP ${res.status}: ${scrub(typeof data === 'string' ? data : JSON.stringify(data))}`, data);
  return data;
}

// ── validation ─────────────────────────────────────────────────────────────────────────────

interface Chat { chat_id: string; label: string }
interface ReplyRule { id: string; option: string; message: string; groups: Record<string, string>; legacy_key?: boolean }
interface Automation {
  id: string; name: string; status: 'active' | 'paused' | 'disabled'; chats: Chat[]; question: string; options: string[];
  multiple_answers: boolean; days_of_week: number[]; send_time: string; timezone: string; expires_on: string | null;
  replies_enabled: boolean; reply_rules: ReplyRule[]; activated_at: string | null; legacy_cron_job: string | null;
  legacy_handoff_confirmed: boolean; last_run_at: string | null; last_run_status: string | null; last_run_summary: string | null;
  response_mode: 'preview' | 'live'; response_max_recipients: number; response_excluded_numbers: string[]; response_allow_previous_days: boolean;
  response_absent_option: string | null;
  created_at: string; updated_at: string;
}

type Draft = Pick<Automation, 'name' | 'chats' | 'question' | 'options' | 'multiple_answers' | 'days_of_week' | 'send_time' | 'timezone' | 'expires_on' | 'replies_enabled' | 'reply_rules'
  | 'response_mode' | 'response_max_recipients' | 'response_excluded_numbers' | 'response_allow_previous_days' | 'response_absent_option'>;

const MAX_REPLY_CHARS = 1500;
const RULE_ID_RE = /^[a-z0-9_-]{1,24}$/i;

function validateDraft(input: any): Draft {
  const bad = (m: string) => new HttpError(400, m);
  const name = String(input?.name ?? '').trim();
  if (!name || name.length > 80) throw bad('Give the automation a name (up to 80 characters)');

  const rawChats = Array.isArray(input?.chats) ? input.chats : [];
  const chats: Chat[] = [];
  for (const c of rawChats) {
    const chat_id = String(c?.chat_id ?? '').trim();
    if (!GROUP_CHAT_RE.test(chat_id)) throw bad(`"${chat_id || 'empty'}" is not a WhatsApp group ID (it must look like 1203630000000000@g.us)`);
    if (chats.some((x) => x.chat_id === chat_id)) continue;
    chats.push({ chat_id, label: String(c?.label ?? '').trim().slice(0, 80) || chat_id });
  }
  if (!chats.length) throw bad('Select at least one WhatsApp group');
  if (chats.length > 25) throw bad('At most 25 groups per automation');

  const question = String(input?.question ?? '').trim();
  if (!question) throw bad('Enter the poll question');
  if (question.length > 255) throw bad('The poll question can be at most 255 characters (WhatsApp limit)');

  const options: string[] = (Array.isArray(input?.options) ? input.options : []).map((o: unknown) => String(o ?? '').trim()).filter(Boolean);
  if (options.length < 2) throw bad('A poll needs at least 2 answer options');
  if (options.length > 12) throw bad('A poll can have at most 12 answer options');
  if (options.some((o) => o.length > 100)) throw bad('Each answer option can be at most 100 characters');
  if (new Set(options).size !== options.length) throw bad('Answer options must all be different');

  const days: number[] = [...new Set<number>((Array.isArray(input?.days_of_week) ? input.days_of_week : []).map(Number))]
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((x, y) => x - y);
  if (!days.length) throw bad('Select at least one day of the week');

  const t = parseHHMM(String(input?.send_time ?? ''));
  if (!t) throw bad('Enter a valid send time');
  const send_time = `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}`;

  const timezone = String(input?.timezone ?? '').trim();
  if (!isValidTimeZone(timezone)) throw bad('Choose a valid time zone');

  const expires_on = String(input?.expires_on ?? '').trim() || null;
  if (expires_on && !isValidDateISO(expires_on)) throw bad('The expiration date is not valid');

  const replies_enabled = !!input?.replies_enabled;
  const reply_rules: ReplyRule[] = [];
  const usedIds = new Set<string>();
  for (const r of Array.isArray(input?.reply_rules) ? input.reply_rules : []) {
    const option = String(r?.option ?? '').trim();
    const message = String(r?.message ?? '').trim();
    const groups: Record<string, string> = {};
    for (const [chatId, text] of Object.entries(r?.groups && typeof r.groups === 'object' ? r.groups : {})) {
      const t = String(text ?? '').trim();
      if (!t) continue; // empty = this group uses the default message
      if (!chats.some((c) => c.chat_id === chatId)) continue; // a group that was removed from the automation
      if (t.length > MAX_REPLY_CHARS) throw bad(`A group-specific message can be at most ${MAX_REPLY_CHARS} characters`);
      groups[chatId] = t;
    }
    if (!message && !Object.keys(groups).length) continue; // an answer without any message simply has no auto-reply
    if (!options.includes(option)) throw bad(`The auto-reply for "${option || '—'}" does not match any answer option`);
    if (message.length > MAX_REPLY_CHARS) throw bad(`An auto-reply can be at most ${MAX_REPLY_CHARS} characters`);
    if (!message) throw bad(`Write the default message for "${option}" (groups without their own message use it)`);
    if (reply_rules.some((x) => x.option === option)) throw bad(`Only one auto-reply per answer ("${option}")`);
    let id = String(r?.id ?? '');
    if (!RULE_ID_RE.test(id) || usedIds.has(id)) id = crypto.randomUUID().slice(0, 8);
    usedIds.add(id);
    reply_rules.push({ id, option, message, groups, ...(r?.legacy_key === true ? { legacy_key: true } : {}) });
  }

  const response_mode = input?.response_mode === 'live' ? 'live' : 'preview';
  const response_max_recipients = Math.trunc(Number(input?.response_max_recipients ?? 35));
  if (!Number.isFinite(response_max_recipients) || response_max_recipients < 1 || response_max_recipients > 500) throw bad('The recipient limit must be between 1 and 500');
  const rawExcluded: unknown[] = Array.isArray(input?.response_excluded_numbers)
    ? input.response_excluded_numbers
    : String(input?.response_excluded_numbers ?? '').split(/[\n,;]+/);
  const response_excluded_numbers: string[] = [];
  for (const raw of rawExcluded) {
    if (!String(raw ?? '').trim()) continue;
    const p = normalizePhone(raw, '1');
    if (!p.ok) throw bad(`"${String(raw).trim()}" is not a valid WhatsApp number (use the international format, e.g. +1 909 555 1234)`);
    if (!response_excluded_numbers.includes(p.digits!)) response_excluded_numbers.push(p.digits!);
  }
  if (response_excluded_numbers.length > 200) throw bad('At most 200 excluded numbers');

  const response_absent_option = String(input?.response_absent_option ?? '').trim() || null;
  if (response_absent_option && !options.includes(response_absent_option)) throw bad(`The answer that marks students absent ("${response_absent_option}") does not match any answer option`);

  return {
    name, chats, question, options, multiple_answers: !!input?.multiple_answers, days_of_week: days, send_time, timezone, expires_on, replies_enabled, reply_rules,
    response_mode, response_max_recipients, response_excluded_numbers, response_allow_previous_days: !!input?.response_allow_previous_days, response_absent_option,
  };
}

const scheduleOf = (a: Pick<Automation, 'days_of_week' | 'send_time' | 'timezone' | 'expires_on'>): PollSchedule => ({
  days_of_week: a.days_of_week, send_time: a.send_time, timezone: a.timezone, expires_on: a.expires_on,
});

const pollPayload = (chatId: string, question: string, options: string[], multiple: boolean) => ({
  chatId, message: question, options: options.map((optionName) => ({ optionName })), multipleAnswers: multiple,
});

function normalizePhone(raw: unknown, defaultCc: string): { ok: boolean; digits?: string } {
  const first = String(raw ?? '').split(/[\/;,]|\sor\s/i)[0].trim();
  let d = first.replace(/\D/g, '');
  if (!d) return { ok: false };
  const international = first.startsWith('+');
  if (d.startsWith('00')) d = d.slice(2);
  const cc = String(defaultCc || '1').replace(/\D/g, '') || '1';
  if (!international && d.length === 10) d = cc + d;
  if (d.length < 8 || d.length > 15 || (!international && d.length < 11) || d.startsWith('0')) return { ok: false };
  return { ok: true, digits: d };
}

const maskPhone = (digits: string) => `••••${digits.slice(-4)}`;

function renderReply(tpl: string, vars: Record<string, string>) {
  return tpl.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

// ── sending + run ledger ───────────────────────────────────────────────────────────────────

interface SendResult { chat_id: string; label: string; status: 'sent' | 'failed' | 'skipped'; message_id?: string | null; error?: string; run_id?: number }

/**
 * Claims the dedupe key, sends one poll, records the outcome. Never throws for delivery problems.
 * A delivery whose outcome is unknown (timeout / network) is recorded as failed with attempts=99 and is never
 * retried, so a poll can never be delivered twice.
 */
async function deliverPoll(
  a: { id: string | null; name: string; question: string; options: string[]; multiple_answers: boolean },
  chat: Chat,
  o: { trigger: 'scheduled' | 'manual' | 'test'; dedupe: string | null; slot?: Date | null; userId?: string | null; masked?: boolean; testSnapshot?: unknown },
): Promise<SendResult> {
  const payload = pollPayload(chat.chat_id, a.question, a.options, a.multiple_answers);
  const storedPayload = { ...payload, chatId: o.masked ? chat.label : payload.chatId, ...(o.testSnapshot ? { test: o.testSnapshot } : {}) };
  const base = { chat_id: chat.chat_id, label: chat.label };

  let runId: number;
  const { data: claimed, error: claimErr } = await sb.from(RUNS).insert({
    automation_id: a.id, automation_name: a.name, kind: 'poll', trigger_type: o.trigger, chat_id: o.masked ? chat.label : chat.chat_id, chat_label: chat.label,
    scheduled_for: o.slot ? o.slot.toISOString() : null, status: 'pending', attempts: 1, payload: storedPayload, dedupe_key: o.dedupe, sent_by: o.userId ?? null,
  }).select('id').single();

  if (claimErr) {
    if ((claimErr as any).code !== '23505') return { ...base, status: 'failed', error: `Could not record the run: ${scrub(claimErr.message)}` };
    // Already claimed. Re-claim only a retryable failure (the API refused it earlier), a few minutes later, up to MAX_ATTEMPTS.
    const { data: ex } = await sb.from(RUNS).select('id, status, attempts, updated_at').eq('dedupe_key', o.dedupe!).maybeSingle();
    if (!ex || ex.status !== 'failed' || ex.attempts >= MAX_ATTEMPTS || Date.now() - Date.parse(ex.updated_at) < 3 * 60_000) return { ...base, status: 'skipped', error: 'Already handled' };
    const { data: re } = await sb.from(RUNS).update({ status: 'pending', attempts: ex.attempts + 1, error: null, updated_at: nowISO() })
      .eq('id', ex.id).eq('status', 'failed').eq('attempts', ex.attempts).select('id');
    if (!re?.length) return { ...base, status: 'skipped', error: 'Already handled' };
    runId = ex.id;
  } else {
    runId = claimed!.id;
  }

  const finish = (patch: Record<string, unknown>) => sb.from(RUNS).update({ ...patch, updated_at: nowISO() }).eq('id', runId);
  try {
    const res = await ga('sendPoll', { body: payload });
    if (!res?.idMessage) {
      await finish({ status: 'failed', attempts: 99, http_status: 200, response: scrubJson(res), error: 'Green API accepted the request but returned no message id (delivery unknown)' });
      return { ...base, status: 'failed', run_id: runId, error: 'No message id returned by Green API' };
    }
    await finish({ status: 'sent', http_status: 200, provider_message_id: res.idMessage, response: scrubJson(res), error: null });
    return { ...base, status: 'sent', message_id: res.idMessage, run_id: runId };
  } catch (e) {
    const msg = scrub((e as Error).message);
    if (e instanceof GaHttpError) {
      await finish({ status: 'failed', http_status: e.httpStatus, response: scrubJson(e.body), error: msg });
    } else {
      await finish({ status: 'failed', attempts: 99, error: `${msg} (delivery unknown — not retried to avoid a duplicate poll)` });
    }
    return { ...base, status: 'failed', error: msg, run_id: runId };
  }
}

async function recordAutomationRun(id: string, results: SendResult[]) {
  const attempted = results.filter((r) => r.status !== 'skipped');
  if (!attempted.length) return;
  const ok = attempted.filter((r) => r.status === 'sent').length;
  const status = ok === attempted.length ? 'sent' : ok === 0 ? 'failed' : 'partial';
  const firstError = attempted.find((r) => r.error)?.error;
  await sb.from(AUTOMATIONS).update({
    last_run_at: nowISO(), last_run_status: status,
    last_run_summary: `${ok}/${attempted.length} group(s) delivered${firstError && ok < attempted.length ? ` — ${firstError}`.slice(0, 200) : ''}`,
  }).eq('id', id);
}

// ── cron ───────────────────────────────────────────────────────────────────────────────────

async function actionCron() {
  const started = Date.now();
  const summary = { checked: 0, due: 0, sent: 0, failed: 0, skipped: 0 };

  // A claim that never completed means the delivery outcome is unknown: never retry it.
  await sb.from(RUNS).update({ status: 'failed', attempts: 99, error: 'interrupted (delivery unknown)', updated_at: nowISO() })
    .eq('status', 'pending').lt('updated_at', new Date(Date.now() - 10 * 60_000).toISOString());

  const { data: rows, error } = await sb.from(AUTOMATIONS).select('*').eq('status', 'active');
  if (error) throw new Error(error.message);
  const now = new Date();

  outer:
  for (const a of (rows || []) as Automation[]) {
    summary.checked++;
    const slot = dueSlot(scheduleOf(a), now, GRACE_MINUTES, a.activated_at ? new Date(a.activated_at) : null);
    if (!slot) continue;
    summary.due++;
    const results: SendResult[] = [];
    for (const chat of a.chats) {
      if (Date.now() - started > RUN_BUDGET_MS) break outer; // remaining chats are picked up by the next tick (dedupe keeps it safe)
      const r = await deliverPoll(a, chat, { trigger: 'scheduled', slot, dedupe: `poll|${a.id}|${slot.toISOString()}|${chat.chat_id}` });
      results.push(r);
      summary[r.status === 'sent' ? 'sent' : r.status === 'failed' ? 'failed' : 'skipped']++;
      if (r.status !== 'skipped') await sleep(DELAY_BETWEEN_SENDS_MS);
    }
    await recordAutomationRun(a.id, results);
  }

  await sb.from('whatsapp_poll_scheduler').upsert({ id: 1, last_tick_at: nowISO(), last_tick_summary: summary }, { onConflict: 'id' });
  return summary;
}

// ── admin actions ──────────────────────────────────────────────────────────────────────────

function decorate(a: Automation) {
  const sched = scheduleOf(a);
  const upcoming = nextRuns(sched, new Date(), 5);
  return {
    ...a,
    expired: !!a.expires_on && upcoming.length === 0,
    schedule_text: describeSchedule(sched),
    next_runs: upcoming.map((d) => d.toISOString()),
  };
}

async function getAutomation(id: unknown): Promise<Automation> {
  const { data, error } = await sb.from(AUTOMATIONS).select('*').eq('id', String(id ?? '')).maybeSingle();
  if (error && /invalid input syntax/i.test(error.message)) throw new HttpError(404, 'Automation not found');
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, 'Automation not found');
  return data as Automation;
}

async function actionGetState() {
  const [auto, sched, chatRows, groupRows, settings] = await Promise.all([
    sb.from(AUTOMATIONS).select('*').order('created_at', { ascending: true }),
    sb.from('whatsapp_poll_scheduler').select('last_tick_at, last_tick_summary').eq('id', 1).maybeSingle(),
    sb.from('whatsapp_group_settings').select('group_name, chat_id').not('chat_id', 'is', null),
    sb.from('groups').select('group_name, active, schedule').eq('active', true).order('group_name'),
    sb.from('whatsapp_automation_settings').select('test_phone').eq('id', 1).maybeSingle(),
  ]);
  if (auto.error) throw new Error(auto.error.message);
  // Groups come from Group Manager (active groups only); a group can be picked once its WhatsApp chat is linked
  // (WhatsApp Automation → Message → group chats).
  const chatByGroup = new Map<string, string>((chatRows.data || []).map((r: any) => [String(r.group_name), String(r.chat_id)]));
  const activeGroups = (groupRows.data || []).map((g: any) => String(g.group_name));
  // Class days from Group Manager's schedule text ("Thursday 6:00 PM, Saturday 6:00 PM") → 0 = Sunday … 6 = Saturday.
  const scheduleOf_ = new Map<string, string>((groupRows.data || []).map((g: any) => [String(g.group_name), String(g.schedule ?? '')]));
  const daysOf = (g: string) => [...new Set(parseScheduleString(scheduleOf_.get(g) ?? '').map((x) => WEEKDAY_NAMES.indexOf(x.day)).filter((d) => d >= 0))].sort();
  return {
    configured: !!(GA_URL && GA_ID && GA_TOKEN),
    cron_secret_set: !!CRON_SECRET,
    scheduler: sched.data ?? null,
    test_phone: settings.data?.test_phone ?? '',
    known_chats: activeGroups.filter((g) => chatByGroup.has(g)).map((g) => ({ chat_id: chatByGroup.get(g), label: `Group ${g}`, schedule: scheduleOf_.get(g) ?? '', days: daysOf(g) })),
    unlinked_groups: activeGroups.filter((g) => !chatByGroup.has(g)).map((g) => `Group ${g}`),
    automations: ((auto.data || []) as Automation[]).map(decorate),
    server_time: nowISO(),
  };
}

async function actionDiscoverGroups() {
  let list: any;
  try {
    list = await ga('getContacts', { timeoutMs: 25_000 });
  } catch (e) {
    throw new HttpError(502, `Could not load WhatsApp groups: ${scrub((e as Error).message)}`);
  }
  const chats = (Array.isArray(list) ? list : [])
    .filter((c: any) => typeof c?.id === 'string' && GROUP_CHAT_RE.test(c.id))
    .map((c: any) => ({ chat_id: c.id, label: String(c.name || c.id).slice(0, 80) }))
    .sort((x: Chat, y: Chat) => x.label.localeCompare(y.label));
  return { chats };
}

const sameSchedule = (a: Automation, d: Draft) =>
  JSON.stringify([[...a.days_of_week].sort(), a.send_time, a.timezone, a.expires_on ?? null]) ===
  JSON.stringify([[...d.days_of_week].sort(), d.send_time, d.timezone, d.expires_on ?? null]);

async function actionSave(body: any, userId: string) {
  const d = validateDraft(body.automation);
  const id = body.automation?.id ? String(body.automation.id) : null;
  if (!id) {
    const { data, error } = await sb.from(AUTOMATIONS).insert({ ...d, status: 'disabled', created_by: userId, updated_by: userId }).select('*').single();
    if (error) throw new Error(error.message);
    return { automation: decorate(data as Automation) };
  }
  const cur = await getAutomation(id);
  const patch: Record<string, unknown> = { ...d, updated_at: nowISO(), updated_by: userId };
  if (!sameSchedule(cur, d)) patch.activated_at = nowISO(); // an edited schedule never fires a slot that has already passed
  const { data, error } = await sb.from(AUTOMATIONS).update(patch).eq('id', id).select('*').single();
  if (error) throw new Error(error.message);
  return { automation: decorate(data as Automation) };
}

async function actionDuplicate(body: any, userId: string) {
  const a = await getAutomation(body.id);
  // Copies get fresh rule ids and no legacy key, so their duplicate-protection keys never collide with the original's.
  const rules = a.reply_rules.map((r) => ({ id: crypto.randomUUID().slice(0, 8), option: r.option, message: r.message, groups: r.groups ?? {} }));
  const { data, error } = await sb.from(AUTOMATIONS).insert({
    name: `${a.name} (copy)`.slice(0, 80), status: 'disabled', chats: a.chats, question: a.question, options: a.options, multiple_answers: a.multiple_answers,
    days_of_week: a.days_of_week, send_time: a.send_time, timezone: a.timezone, expires_on: a.expires_on, replies_enabled: false, reply_rules: rules,
    response_mode: 'preview', response_max_recipients: a.response_max_recipients, response_excluded_numbers: a.response_excluded_numbers,
    response_allow_previous_days: a.response_allow_previous_days, response_absent_option: null,
    created_by: userId, updated_by: userId,
  }).select('*').single();
  if (error) throw new Error(error.message);
  return { automation: decorate(data as Automation) };
}

async function actionSetStatus(body: any, userId: string) {
  const status = String(body.status || '');
  if (!['active', 'paused', 'disabled'].includes(status)) throw new HttpError(400, 'Unknown status');
  const a = await getAutomation(body.id);
  const patch: Record<string, unknown> = { status, updated_at: nowISO(), updated_by: userId };

  if (status === 'active' && a.status !== 'active') {
    if (!nextRuns(scheduleOf(a), new Date(), 1).length) throw new HttpError(400, 'This schedule has no upcoming runs (it has expired or has no valid days). Edit it first.');
    if (a.legacy_cron_job && !a.legacy_handoff_confirmed) {
      if (body.confirm_legacy_disabled !== true) {
        throw new HttpError(409, `This automation replaces "${a.legacy_cron_job}". Disable that cron-job.org job first so polls are not sent twice, then confirm.`, 'legacy_confirm_required');
      }
      patch.legacy_handoff_confirmed = true;
    }
    patch.activated_at = nowISO(); // no catch-up for slots that passed while it was off/paused
  }
  const { data, error } = await sb.from(AUTOMATIONS).update(patch).eq('id', a.id).select('*').single();
  if (error) throw new Error(error.message);
  return { automation: decorate(data as Automation) };
}

/** Quick switches from the automation card: private answers on/off and Preview/Live. */
async function actionSetResponses(body: any, userId: string) {
  const a = await getAutomation(body.id);
  const patch: Record<string, unknown> = { updated_at: nowISO(), updated_by: userId };
  if (typeof body.enabled === 'boolean') {
    if (body.enabled && !a.reply_rules.length) throw new HttpError(400, 'Write at least one answer message (Edit → Private answers) before switching answers on.');
    patch.replies_enabled = body.enabled;
  }
  if (body.mode === 'preview' || body.mode === 'live') patch.response_mode = body.mode;
  if ('absent_option' in body) {
    const opt = String(body.absent_option ?? '').trim() || null;
    if (opt && !a.options.includes(opt)) throw new HttpError(400, 'That answer does not exist in this poll');
    patch.response_absent_option = opt;
  }
  const { data, error } = await sb.from(AUTOMATIONS).update(patch).eq('id', a.id).select('*').single();
  if (error) throw new Error(error.message);
  return { automation: decorate(data as Automation) };
}

async function actionDelete(body: any) {
  const a = await getAutomation(body.id);
  const { error } = await sb.from(AUTOMATIONS).delete().eq('id', a.id);
  if (error) throw new Error(error.message);
  return { ok: true };
}

async function actionSendNow(body: any, userId: string) {
  const a = await getAutomation(body.id);
  const wanted = Array.isArray(body.chat_ids) && body.chat_ids.length ? new Set(body.chat_ids.map(String)) : null;
  const chats = a.chats.filter((c) => !wanted || wanted.has(c.chat_id));
  if (!chats.length) throw new HttpError(400, 'No groups selected');

  const since = new Date(Date.now() - 30_000).toISOString();
  const results: SendResult[] = [];
  for (const chat of chats) {
    const { data: recent } = await sb.from(RUNS).select('id').eq('automation_id', a.id).eq('chat_id', chat.chat_id)
      .eq('trigger_type', 'manual').in('status', ['pending', 'sent']).gte('created_at', since).limit(1);
    if (recent?.length) {
      results.push({ chat_id: chat.chat_id, label: chat.label, status: 'skipped', error: 'Sent a few seconds ago — wait before sending again' });
      continue;
    }
    results.push(await deliverPoll(a, chat, { trigger: 'manual', dedupe: `manual|${a.id}|${chat.chat_id}|${crypto.randomUUID()}`, userId }));
    if (chats.length > 1) await sleep(DELAY_BETWEEN_SENDS_MS);
  }
  await recordAutomationRun(a.id, results);
  return { results };
}

async function resolveTestTarget(body: any) {
  const { data: s } = await sb.from('whatsapp_automation_settings').select('test_phone, default_country_code').eq('id', 1).maybeSingle();
  const phone = normalizePhone(body.phone || s?.test_phone || '', s?.default_country_code || '1');
  if (!phone.ok) throw new HttpError(400, 'Enter a valid test WhatsApp number');
  return { chat: { chat_id: `${phone.digits}@c.us`, label: `Test number ${maskPhone(phone.digits!)}` } };
}

async function throttleTests(kind: 'poll' | 'reply', trigger: string) {
  const { data: recent } = await sb.from(RUNS).select('id').eq('kind', kind).eq('trigger_type', trigger).gte('created_at', new Date(Date.now() - 10_000).toISOString()).limit(1);
  if (recent?.length) throw new HttpError(429, 'Please wait a few seconds between tests');
}

/** Sends the poll (clearly marked as a test) to ONE private number — never to the groups. Works on unsaved drafts. */
async function actionTest(body: any, userId: string) {
  const d: Draft = body.id ? await getAutomation(body.id) : validateDraft(body.automation);
  const { chat } = await resolveTestTarget(body);
  await throttleTests('poll', 'test');
  const question = `🧪 TEST: ${d.question}`.slice(0, 255);
  // Remembered so that voting on this test poll can be answered with the real response messages (see handleTestVote).
  const firstGroup = d.chats[0];
  const testSnapshot = {
    group_label: firstGroup?.label ?? '', question: d.question, timezone: d.timezone, absent_option: d.response_absent_option ?? null,
    rules: d.reply_rules.map((r) => ({ option: r.option, message: messageFor(r as ReplyRule, firstGroup?.chat_id ?? '') })),
  };
  const r = await deliverPoll(
    { id: body.id ? String(body.id) : null, name: d.name, question, options: d.options, multiple_answers: d.multiple_answers },
    chat, { trigger: 'test', dedupe: null, userId, masked: true, testSnapshot },
  );
  if (r.status !== 'sent') throw new HttpError(502, `Test poll failed: ${r.error}`);
  return { ok: true, sent_to: chat.label, payload: pollPayload('(test number)', question, d.options, d.multiple_answers) };
}

async function actionTestReply(body: any, userId: string) {
  const d: Draft = body.id ? await getAutomation(body.id) : validateDraft(body.automation);
  const option = String(body.option || '');
  const rule = d.reply_rules.find((r) => r.option === option);
  if (!rule) throw new HttpError(400, 'Write a reply message for that answer first');
  const group = d.chats.find((c) => c.chat_id === body.chat_id) ?? d.chats[0];
  const { chat } = await resolveTestTarget(body);
  await throttleTests('reply', 'reply_test');
  const classDate = new Intl.DateTimeFormat('en-US', { timeZone: d.timezone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
  const text = renderReply(messageFor(rule as ReplyRule, group.chat_id), { group_name: group.label, option, question: d.question, class_date: classDate });
  const message = '🧪 TEST — sample reply\n\n' + text;
  const { data: row } = await sb.from(RUNS).insert({
    automation_id: body.id ? String(body.id) : null, automation_name: d.name, kind: 'reply', trigger_type: 'reply_test', chat_id: chat.label, chat_label: `${option} · ${group.label}`,
    status: 'pending', attempts: 1, payload: { option, group: group.label }, sent_by: userId,
  }).select('id').single();
  try {
    const res = await ga('sendMessage', { body: { chatId: chat.chat_id, message } });
    await sb.from(RUNS).update({ status: 'sent', http_status: 200, provider_message_id: res?.idMessage ?? null, response: scrubJson(res), updated_at: nowISO() }).eq('id', row?.id);
    return { ok: true, sent_to: chat.label };
  } catch (e) {
    const msg = scrub((e as Error).message);
    await sb.from(RUNS).update({ status: 'failed', attempts: 99, http_status: e instanceof GaHttpError ? e.httpStatus : null, error: msg, updated_at: nowISO() }).eq('id', row?.id);
    throw new HttpError(502, `Test reply failed: ${msg}`);
  }
}

/** Live "next executions" for the editor (unsaved values). Pure computation, no side effects. */
function actionPreviewSchedule(body: any) {
  const days = (Array.isArray(body.days_of_week) ? body.days_of_week : []).map(Number).filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6);
  const expires_on = String(body.expires_on ?? '').trim() || null;
  if (!days.length || !parseHHMM(String(body.send_time ?? '')) || !isValidTimeZone(String(body.timezone ?? '')) || (expires_on && !isValidDateISO(expires_on))) return { next_runs: [] };
  return { next_runs: nextRuns({ days_of_week: days, send_time: String(body.send_time), timezone: String(body.timezone), expires_on }, new Date(), 5).map((d) => d.toISOString()) };
}

async function actionHistory(body: any) {
  const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 200);
  const offset = Math.max(Number(body.offset) || 0, 0);
  let q = sb.from(RUNS)
    .select('id, created_at, automation_id, automation_name, kind, trigger_type, chat_id, chat_label, scheduled_for, status, attempts, http_status, provider_message_id, payload, response, error', { count: 'exact' })
    .order('id', { ascending: false }).range(offset, offset + limit - 1);
  if (body.automation_id) q = q.eq('automation_id', String(body.automation_id));
  if (body.status === 'failed') q = q.eq('status', 'failed');
  else if (body.status === 'sent') q = q.eq('status', 'sent');
  if (body.kind === 'poll' || body.kind === 'reply') q = q.eq('kind', body.kind);
  const { data, count, error } = await q;
  if (error) throw new Error(error.message);
  return { total: count || 0, rows: data || [] };
}

// ── private answers + absences (WhatsApp poll votes) ───────────────────────────────────────

/** The message a rule sends for a given group: the group's own text if set, otherwise the rule's default. */
function messageFor(rule: ReplyRule, chatId: string): string {
  return rule.groups?.[chatId] || rule.message;
}

const OWNER_ID = '19098081818@c.us'; // the WhatsApp account owner never receives automated answers
const WEBHOOK_URL = `${SB_URL}/functions/v1/whatsapp-polls`;
const LEDGER = 'whatsapp_poll_response_ledger';
const validStudentId = (id: unknown): id is string => typeof id === 'string' && /^\d{7,15}@c\.us$/.test(id);
const textRes = (text: string, status = 200) => new Response(text, { status, headers: CORS });
/** "Not ours": the event is passed on to the previous webhook endpoint (if one is set up) so its other consumers keep working. */
const passRes = (text: string) => new Response(text, { status: 200, headers: { ...CORS, 'x-pass-through': '1' } });
const daysBetween = (earlier: string, later: string) => Math.round((Date.parse(later + 'T00:00:00Z') - Date.parse(earlier + 'T00:00:00Z')) / 86_400_000);
const normText = (t: unknown) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

interface ResponseEvent {
  automation: Automation; chat_id: string; rule_id?: string | null; option_name?: string | null; class_date?: string | null; mode: 'live' | 'preview';
  outcome: 'processed' | 'validation_failed' | 'limit_exceeded' | 'no_recipients' | 'error'; reason?: string | null; action?: 'message' | 'absence';
  eligible?: number; queued?: number; duplicates_skipped?: number; requires_review?: number; recipients?: { last4: string; status: string; message_id?: string | null; error?: string }[];
}

/** One processed vote, for the admin history. Counts and masked recipients only; a logging problem never affects the response. */
async function logResponseEvent(e: ResponseEvent) {
  const { error } = await sb.from('whatsapp_poll_response_events').insert({
    automation_id: e.automation.id, automation_name: e.automation.name, rule_id: e.rule_id ?? null, option_name: e.option_name ?? null,
    chat_id: e.chat_id, chat_label: e.automation.chats.find((c) => c.chat_id === e.chat_id)?.label ?? null, class_date: e.class_date ?? null,
    mode: e.mode, outcome: e.outcome, reason: e.reason ? scrub(e.reason).slice(0, 200) : null, action: e.action ?? 'message',
    eligible: e.eligible ?? 0, queued: e.queued ?? 0, duplicates_skipped: e.duplicates_skipped ?? 0, requires_review: e.requires_review ?? 0,
    recipients: (e.recipients ?? []).slice(0, 500).map((r) => ({ last4: r.last4, status: r.status, ...(r.message_id ? { message_id: r.message_id } : {}), ...(r.error ? { error: scrub(r.error).slice(0, 160) } : {}) })),
  });
  if (error) console.error('response event not stored:', scrub(error.message));
}

/**
 * A vote on a TEST poll (sent to the admin's own number, never to a group). Answers with the real response message of the
 * answer that was voted, clearly marked as a test, so the whole path — Green API → this website → WhatsApp — can be checked
 * before going live. Never touches the Calendar or the duplicate ledger.
 */
async function handleTestVote(chatId: string, poll: any): Promise<Response> {
  if (!poll?.stanzaId || !Array.isArray(poll.votes)) return passRes('Ignored');
  const { data: run } = await sb.from(RUNS).select('automation_id, automation_name, payload').eq('kind', 'poll').eq('trigger_type', 'test')
    .eq('provider_message_id', String(poll.stanzaId)).eq('status', 'sent').limit(1).maybeSingle();
  const snap = run?.payload?.test;
  if (!run || !snap) return passRes('Ignored');

  const chosen: string[] = poll.votes.filter((v: any) => Array.isArray(v?.optionVoters) && v.optionVoters.includes(chatId)).map((v: any) => String(v.optionName));
  const classDate = new Intl.DateTimeFormat('en-US', { timeZone: snap.timezone || 'America/Los_Angeles', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
  const masked = maskPhone(chatId.replace('@c.us', ''));
  const out: { option: string; status: string }[] = [];
  for (const option of chosen) {
    const rule = (snap.rules || []).find((r: any) => r.option === option);
    let message: string;
    if (rule) message = `🧪 TEST — this is what a student receives after voting “${option}”:\n\n` + renderReply(rule.message, { group_name: snap.group_label || '', option, question: snap.question || '', class_date: classDate });
    else if (snap.absent_option === option) message = `🧪 TEST — a student who votes “${option}” is marked absent in the Calendar. Nothing was changed because this is a test.`;
    else message = `🧪 TEST — no private message is set for “${option}”.`;

    const { data: row, error } = await sb.from(RUNS).insert({
      automation_id: run.automation_id, automation_name: run.automation_name, kind: 'reply', trigger_type: 'reply_test', chat_id: masked, chat_label: option,
      status: 'pending', attempts: 1, payload: { option, via: 'test vote' }, dedupe_key: `testvote|${poll.stanzaId}|${chatId}|${option}`,
    }).select('id').single();
    if (error) { out.push({ option, status: (error as any).code === '23505' ? 'duplicate' : 'failed' }); continue; }
    try {
      const res = await ga('sendMessage', { body: { chatId, message } });
      await sb.from(RUNS).update({ status: 'sent', http_status: 200, provider_message_id: res?.idMessage ?? null, response: scrubJson(res), updated_at: nowISO() }).eq('id', row.id);
      out.push({ option, status: 'sent' });
    } catch (e) {
      await sb.from(RUNS).update({ status: 'failed', attempts: 99, http_status: e instanceof GaHttpError ? e.httpStatus : null, error: scrub((e as Error).message), updated_at: nowISO() }).eq('id', row.id);
      out.push({ option, status: 'failed' });
    }
  }
  return json({ test: true, replies: out });
}

/**
 * Green API → this function (replaces the Cloudflare Worker). Every check of the Worker is kept:
 * webhook token, instance id, configured group, original poll (outgoing, sent by API, same question, scheduled day, today's
 * date or — if enabled — an earlier scheduled day), group membership, owner exclusion, recipient limit, atomic per-student
 * claims in a ledger, batches of 5. Messages sent by the old Worker the same day are recognised through Green API's outgoing
 * journal, so switching over never messages a student twice.
 */
async function handlePollWebhook(event: any): Promise<Response> {
  if (
    String(event?.instanceData?.idInstance) !== String(GA_ID) ||
    event?.typeWebhook !== 'incomingMessageReceived' ||
    event?.messageData?.typeMessage !== 'pollUpdateMessage'
  ) return passRes('Ignored');

  const groupId = event.senderData?.chatId;
  const poll = event.messageData?.pollMessageData;
  const instanceOwner = event.instanceData?.wid;

  // A vote in a private chat can only belong to a test poll sent from the admin panel.
  if (typeof groupId === 'string' && groupId.endsWith('@c.us')) return await handleTestVote(groupId, poll);

  const { data: all, error: cfgErr } = await sb.from(AUTOMATIONS).select('*').order('created_at', { ascending: true });
  if (cfgErr) throw new Error(cfgErr.message);
  const forGroup = ((all || []) as Automation[]).filter((a) => ((a.replies_enabled && a.reply_rules.length) || a.response_absent_option) && a.chats.some((c) => c.chat_id === groupId));
  if (!forGroup.length) return passRes('Unknown group');
  if (!poll?.stanzaId || typeof poll.name !== 'string' || !Array.isArray(poll.votes)) return passRes('Unrecognized poll');

  // One automation per group + question: the oldest wins if the same poll was configured twice.
  const automation = forGroup.find((a) => a.question === poll.name);
  if (!automation) return passRes('Unrecognized poll');

  const mode: 'live' | 'preview' = automation.response_mode === 'live' ? 'live' : 'preview';
  const groupLabel = automation.chats.find((c) => c.chat_id === groupId)?.label || automation.name;
  const maxRecipients = Number(automation.response_max_recipients) || 35;
  const excluded = new Set((automation.response_excluded_numbers || []).map((n) => `${n}@c.us`));
  const ev = (e: Omit<ResponseEvent, 'automation' | 'chat_id' | 'mode'>) => logResponseEvent({ ...e, automation, chat_id: groupId, mode });

  try {
    const votersByOption = (option: string): string[] => {
      const chosen = poll.votes.find((v: any) => v.optionName === option);
      return Array.isArray(chosen?.optionVoters) ? chosen.optionVoters : [];
    };
    const usable = (voter: string) => validStudentId(voter) && voter !== OWNER_ID && voter !== instanceOwner && !excluded.has(voter);
    const eligibleFor = (option: string) => {
      const others = new Set(poll.votes.filter((v: any) => v.optionName !== option).flatMap((v: any) => (Array.isArray(v.optionVoters) ? v.optionVoters : [])));
      return [...new Set(votersByOption(option))].filter((v) => usable(v) && (automation.multiple_answers || !others.has(v)));
    };

    const plans: { rule: ReplyRule; eligible: string[] }[] = [];
    if (automation.replies_enabled) {
      for (const rule of automation.reply_rules) {
        const eligible = eligibleFor(rule.option);
        if (eligible.length) plans.push({ rule, eligible });
      }
    }

    // Absence plan: who voted "absent", and who voted something else (to undo an absence created here if they changed their mind).
    const absentOption = automation.response_absent_option;
    let absence: { absentVoters: string[]; presentVoters: string[] } | null = null;
    if (absentOption) {
      const absentRaw = new Set(votersByOption(absentOption));
      const absentVoters = eligibleFor(absentOption);
      const presentVoters = [...new Set(poll.votes.filter((v: any) => v.optionName !== absentOption).flatMap((v: any) => (Array.isArray(v.optionVoters) ? v.optionVoters : [])))]
        .filter((v: any) => usable(v) && !absentRaw.has(v)) as string[];
      if (absentVoters.length || presentVoters.length) absence = { absentVoters, presentVoters };
    }
    if (!plans.length && !absence) return textRes('No reminder needed');

    // The original poll must be a scheduled attendance poll of this group, sent by this system.
    const original = await ga('getMessage', { body: { chatId: groupId, idMessage: poll.stanzaId } });
    const today = localDateISO(automation.timezone, new Date());
    const validTimestamp = Number.isFinite(Number(original?.timestamp)) && Number(original.timestamp) > 0;
    const originalDate = validTimestamp ? localDateISO(automation.timezone, new Date(Number(original.timestamp) * 1000)) : null;
    const ageDays = originalDate ? daysBetween(originalDate, today) : null;
    const checks = {
      outgoing: original?.type === 'outgoing',
      pollMessage: original?.typeMessage === 'pollMessage',
      sentByApi: original?.sendByApi === true,
      correctQuestion: original?.pollMessageData?.name === automation.question,
      correctDate: originalDate !== null && (originalDate === today || (automation.response_allow_previous_days === true && ageDays! > 0 && ageDays! <= 7)),
      scheduledDay: originalDate !== null && automation.days_of_week.includes(new Date(originalDate + 'T00:00:00Z').getUTCDay()),
    };
    if (!Object.values(checks).every(Boolean)) {
      await ev({
        class_date: originalDate, outcome: 'validation_failed', reason: 'Failed checks: ' + Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k).join(', '),
        eligible: plans.reduce((n, p) => n + p.eligible.length, 0),
      });
      return textRes("Not today's scheduled attendance poll");
    }
    const classDate = originalDate!;

    // Recipients must belong to the group.
    const groupData = await ga('getGroupData', { body: { groupId } });
    if (!Array.isArray(groupData?.participants)) throw new Error('Group participants unavailable');
    const members = new Set<string>(groupData.participants.map((p: any) => p.phoneNumber).filter(validStudentId));

    const classDateLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(classDate + 'T12:00:00Z'));
    const totals = { messagesQueued: 0, duplicatesSkipped: 0, requiresReview: 0 };
    let eligibleTotal = 0;

    // Outgoing journal (read-only): lets us recognise a reminder the previous system already sent for this poll.
    let journal: any[] | null = null;
    const alreadyMessaged = async (chatId: string, text: string, pollTs: number) => {
      if (journal === null) {
        const minutes = Math.ceil((Date.now() / 1000 - pollTs) / 60) + 1;
        journal = minutes >= 1 && minutes <= 1440 ? ((await ga('lastOutgoingMessages', { query: `minutes=${minutes}`, timeoutMs: 8_000 })) as any[]) : [];
        if (!Array.isArray(journal)) journal = [];
      }
      const want = normText(text);
      return journal.some((m) => m?.chatId === chatId && Number(m?.timestamp) >= pollTs && [m?.textMessage, m?.extendedTextMessage?.text, m?.caption].some((t) => t && normText(t) === want));
    };

    for (const { rule, eligible } of plans) {
      const recipients = eligible.filter((v) => members.has(v));
      const base = { rule_id: rule.id, option_name: rule.option, class_date: classDate };
      if (!recipients.length) { await ev({ ...base, outcome: 'no_recipients', reason: 'No voter is a member of the group', eligible: 0 }); continue; }
      eligibleTotal += recipients.length;
      if (recipients.length > maxRecipients) {
        await ev({ ...base, outcome: 'limit_exceeded', reason: `${recipients.length} recipients exceeds the limit of ${maxRecipients}`, eligible: recipients.length });
        continue;
      }
      if (mode !== 'live') {
        await ev({ ...base, outcome: 'processed', reason: 'Preview mode: nothing was sent', eligible: recipients.length });
        continue;
      }

      const text = renderReply(messageFor(rule, groupId), { group_name: groupLabel, option: rule.option, question: automation.question, class_date: classDateLabel });
      // Rules migrated from the old Worker keep the plain group id as their key, so earlier reminders still count.
      const ledgerGroup = rule.legacy_key ? groupId : `${groupId}#${rule.id}`;
      const pollTs = Number(original.timestamp);

      // Reserve each recipient before sending (atomic: the primary key rejects a second claim).
      const claimed: string[] = [];
      let duplicatesSkipped = 0;
      await Promise.all(recipients.map(async (student) => {
        const { error } = await sb.from(LEDGER).insert({ group_key: ledgerGroup, student_id: student, class_date: classDate, status: 'pending' });
        if (!error) claimed.push(student);
        else if ((error as any).code === '23505') duplicatesSkipped++;
        else throw new Error(error.message);
      }));

      const pending: string[] = [];
      for (const student of claimed) {
        if (await alreadyMessaged(student, text, pollTs)) {
          duplicatesSkipped++;
          await sb.from(LEDGER).update({ status: 'queued' }).eq('group_key', ledgerGroup).eq('student_id', student).eq('class_date', classDate);
        } else pending.push(student);
      }

      const outcomes: { student: string; status: 'queued' | 'review'; messageId: string | null }[] = [];
      for (let i = 0; i < pending.length; i += 5) {
        outcomes.push(...await Promise.all(pending.slice(i, i + 5).map(async (student) => {
          try {
            const sent = await ga('sendMessage', { body: { chatId: student, message: text } });
            return sent?.idMessage ? { student, status: 'queued' as const, messageId: String(sent.idMessage) } : { student, status: 'review' as const, messageId: null };
          } catch {
            return { student, status: 'review' as const, messageId: null };
          }
        })));
      }
      await Promise.all(outcomes.map((o) => sb.from(LEDGER).update({ status: o.status }).eq('group_key', ledgerGroup).eq('student_id', o.student).eq('class_date', classDate)));

      const queued = outcomes.filter((o) => o.status === 'queued').length;
      const review = outcomes.filter((o) => o.status === 'review').length;
      totals.messagesQueued += queued; totals.duplicatesSkipped += duplicatesSkipped; totals.requiresReview += review;
      // One row per student in the poll execution history ("Replies"): masked number, answer, group, Green API message id and status.
      if (outcomes.length) {
        const { error: runErr } = await sb.from(RUNS).insert(outcomes.map((o) => ({
          automation_id: automation.id, automation_name: automation.name, kind: 'reply', trigger_type: 'reply',
          chat_id: maskPhone(o.student.replace('@c.us', '')), chat_label: `${rule.option} · ${groupLabel}`, scheduled_for: null,
          status: o.status === 'queued' ? 'sent' : 'failed', attempts: 1, http_status: o.status === 'queued' ? 200 : null,
          provider_message_id: o.messageId, payload: { option: rule.option, group: groupLabel, class_date: classDate },
          error: o.status === 'review' ? 'Green API did not accept the message' : null,
        })));
        if (runErr) console.error('reply history not stored:', scrub(runErr.message));
      }
      await ev({
        ...base, outcome: 'processed', eligible: recipients.length, queued, duplicates_skipped: duplicatesSkipped, requires_review: review,
        recipients: outcomes.map((o) => ({ last4: o.student.replace('@c.us', '').slice(-4), status: o.status, message_id: o.messageId, error: o.status === 'review' ? 'Green API did not accept the message' : undefined })),
      });
    }

    // Calendar absences.
    let absenceResult: { marked: number; duplicates_skipped: number; requires_review: number; ignored: number } | null = null;
    if (absence) {
      const absentRecipients = absence.absentVoters.filter((v) => members.has(v));
      const presentRecipients = absence.presentVoters.filter((v) => members.has(v));
      const base = { rule_id: 'absence', option_name: absentOption, class_date: classDate, action: 'absence' as const };
      if (absentRecipients.length > maxRecipients) {
        await ev({ ...base, outcome: 'limit_exceeded', reason: `${absentRecipients.length} absent votes exceeds the limit of ${maxRecipients}`, eligible: absentRecipients.length });
      } else if (mode !== 'live') {
        if (absentRecipients.length) await ev({ ...base, outcome: 'processed', reason: 'Preview mode: nobody was marked absent', eligible: absentRecipients.length });
      } else if (absentRecipients.length || presentRecipients.length) {
        try {
          absenceResult = await processAbsences(automation, groupId, classDate, absentRecipients.map((v) => v.replace('@c.us', '')), presentRecipients.map((v) => v.replace('@c.us', '')));
        } catch (e) {
          await ev({ ...base, outcome: 'error', reason: (e as Error).message, eligible: absentRecipients.length });
        }
      }
    }

    if (eligibleTotal === 0 && !absenceResult) return textRes('No eligible recipients');
    if (mode !== 'live') return json({ mode: 'preview', group: groupLabel, eligibleRecipients: eligibleTotal, messagesSent: 0 });
    return json({
      group: groupLabel, ...totals,
      ...(absenceResult ? { absencesMarked: absenceResult.marked, absenceDuplicatesSkipped: absenceResult.duplicates_skipped, absenceRequiresReview: absenceResult.requires_review, absencesIgnored: absenceResult.ignored } : {}),
    });
  } catch (e) {
    console.error('poll webhook error:', scrub((e as Error).message));
    await ev({ outcome: 'error', reason: (e as Error).message });
    return textRes('Processing failed', 500); // Green API retries a failed webhook after a minute; the ledger prevents duplicates
  }
}

/**
 * Everything this site does not handle (other WhatsApp events, polls of other groups/questions) is passed on, unchanged, to the
 * webhook endpoint that was configured before the switch (e.g. a webhook router), with its original authorization — so other
 * automations that depend on it keep working. Its response (and so any failure) is returned to Green API, which retries.
 */
async function forwardToPrevious(rawBody: string, fallback: Response): Promise<Response> {
  const { data: st } = await sb.from('whatsapp_poll_webhook_state').select('previous_url, previous_token, restored_at, forward_enabled').eq('id', 1).maybeSingle();
  if (!st?.previous_url || st.restored_at || st.forward_enabled === false || st.previous_url === WEBHOOK_URL) return textRes(await fallback.text());
  const token = String(st.previous_token ?? '').trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = /^(bearer|basic) /i.test(token) ? token : `Bearer ${token}`;
  try {
    const res = await fetch(st.previous_url, { method: 'POST', headers, body: rawBody, signal: AbortSignal.timeout(20_000) });
    return textRes(await res.text(), res.status >= 200 && res.status < 300 ? 200 : res.status);
  } catch (e) {
    console.error('forward to previous endpoint failed:', scrub((e as Error).message));
    return textRes('Forwarding failed', 502);
  }
}

// ── switching the Green API webhook between this site and the previous endpoint ───────────

let settingsCache: { at: number; value: any } | null = null;

/** Green API's current webhook settings (token never returned) and whether this site already receives the votes. */
async function actionWebhookStatus() {
  let s: any = null;
  let problem = '';
  if (settingsCache && Date.now() - settingsCache.at < 30_000) s = settingsCache.value;
  else {
    try {
      s = await ga('getSettings');
      settingsCache = { at: Date.now(), value: s };
    } catch (e) {
      problem = scrub((e as Error).message); // e.g. HTTP 429: Green API rate-limits this call, especially right after a settings change
    }
  }
  const { data: st } = await sb.from('whatsapp_poll_webhook_state').select('previous_url, switched_at, restored_at, forward_enabled').eq('id', 1).maybeSingle();
  const canRestore = !!st?.previous_url && !st?.restored_at;
  const isOurs = s ? s.webhookUrl === WEBHOOK_URL : null;
  return {
    unknown: !s, problem, url: String(s?.webhookUrl ?? ''), is_ours: isOurs === true, our_url: WEBHOOK_URL,
    pending: canRestore && isOurs !== true, // a switch was requested; Green API applies it within ~5 minutes
    token_configured: !!WEBHOOK_TOKEN, incoming_enabled: s?.incomingWebhook === 'yes', poll_votes_enabled: s?.pollMessageWebhook === 'yes',
    can_restore: canRestore, previous_url: canRestore ? String(st!.previous_url) : '', switched_at: st?.switched_at ?? null, forward_enabled: st?.forward_enabled !== false,
  };
}

/** One-time cut-over: Green API sends poll votes here instead of to the Cloudflare Worker. The old URL is remembered for a one-click rollback. */
async function actionWebhookSwitch(userId: string) {
  if (!WEBHOOK_TOKEN) throw new HttpError(503, 'POLL_WEBHOOK_TOKEN is not set on the server');
  const s = await ga('getSettings');
  if (s?.webhookUrl === WEBHOOK_URL) return { ok: true, already: true };
  if (s?.incomingWebhook !== 'yes' || s?.pollMessageWebhook !== 'yes') {
    throw new HttpError(409, 'Green API is not set to send incoming-message and poll notifications. Enable them in the Green API console first.');
  }
  await sb.from('whatsapp_poll_webhook_state').upsert({
    id: 1, previous_url: String(s?.webhookUrl ?? ''), previous_token: String(s?.webhookUrlToken ?? ''), switched_at: nowISO(), switched_by: userId, restored_at: null,
  }, { onConflict: 'id' });
  settingsCache = null;
  await ga('setSettings', { body: { webhookUrl: WEBHOOK_URL, webhookUrlToken: `Bearer ${WEBHOOK_TOKEN}` }, timeoutMs: 30_000 });
  return { ok: true, note: 'Green API applies the change within about 5 minutes (the instance restarts briefly).' };
}

async function actionWebhookForward(body: any) {
  const { data: st } = await sb.from('whatsapp_poll_webhook_state').select('previous_url').eq('id', 1).maybeSingle();
  if (!st?.previous_url) throw new HttpError(409, 'There is no previous endpoint.');
  await sb.from('whatsapp_poll_webhook_state').update({ forward_enabled: body.enabled !== false }).eq('id', 1);
  return { ok: true };
}

async function actionWebhookRestore() {
  const { data: st } = await sb.from('whatsapp_poll_webhook_state').select('previous_url, previous_token, restored_at').eq('id', 1).maybeSingle();
  if (!st?.previous_url || st.restored_at) throw new HttpError(409, 'There is no previous webhook to restore.');
  settingsCache = null;
  await ga('setSettings', { body: { webhookUrl: st.previous_url, webhookUrlToken: st.previous_token ?? '' }, timeoutMs: 30_000 });
  await sb.from('whatsapp_poll_webhook_state').update({ restored_at: nowISO() }).eq('id', 1);
  return { ok: true, note: 'Green API applies the change within about 5 minutes.' };
}

const MAX_ABSENCE_VOTERS = 500;

/**
 * "No, I will be absent" → a row in the Calendar's `student_absences` table (the same row "Mark absent" creates; the admin
 * removes it with "Remove absent status"). Called AFTER the webhook handler validated the original poll, the scheduled day/date,
 * group membership and the recipient limit. Here: phone → student (active, in the group that owns this chat, unique match),
 * then the ledger decides whether this student/day may still be touched.
 */
/** The Calendar data (students, payments, absences …) is large; a burst of votes shares one copy for a few seconds. */
let calendarCache: { at: number; today: string; ix: ReturnType<typeof buildIndex> } | null = null;
async function calendarIndex(today: string) {
  if (calendarCache && calendarCache.today === today && Date.now() - calendarCache.at < 15_000) return calendarCache.ix;
  const ix = buildIndex(await loadCalendarDataset(sb), today);
  calendarCache = { at: Date.now(), today, ix };
  return ix;
}

async function processAbsences(a: Automation, chatId: string, classDate: string, absentIn: string[], presentIn: string[]) {
  const asDigits = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x ?? '').replace(/\D/g, '')).filter((d) => d.length >= 8 && d.length <= 15);
  const absent = [...new Set(asDigits(absentIn))].slice(0, MAX_ABSENCE_VOTERS);
  const present = [...new Set(asDigits(presentIn))].filter((d) => !absent.includes(d)).slice(0, MAX_ABSENCE_VOTERS);

  const { data: gs } = await sb.from('whatsapp_group_settings').select('group_name').eq('chat_id', chatId).maybeSingle();
  const groupName = gs?.group_name ? String(gs.group_name) : null;

  // Only students with a RED DOT in Calendar-NEW for this class (an unpaid class that day) may be marked absent. The red dots
  // are computed by the same rules the Calendar uses (shared/unpaid.ts); a student without one is ignored.
  const today = localDateISO(a.timezone, new Date());
  const ix = groupName && (absent.length || present.length) ? await calendarIndex(today) : null;
  const byPhone = new Map<string, any[]>();
  if (ix && groupName) {
    for (const s of ix.ds.students) {
      const inGroup = String(s.group_name ?? '').trim() === groupName || secondaryGroupOf(s) === groupName || ix.manualTag.get(`${s.id}-${classDate}`) === groupName;
      if (!inGroup) continue;
      const p = normalizePhone(s.phone, '1');
      if (p.ok) byPhone.set(p.digits!, [...(byPhone.get(p.digits!) ?? []), s]);
    }
  }
  const hasRedDot = (s: any): boolean => {
    if (isFreeStudent(s)) return false;
    const enrolled = ix!.manual.has(`${s.id}-${classDate}`);
    if (getStudentClassPrice(ix!, s) <= 0 && !enrolled) return false; // nothing can be owed → the Calendar shows no dot
    const o = computeOutstanding(ix!, s, today);
    const homeGroup = String(s.group_name ?? '').trim() === groupName || ix!.manualTag.get(`${s.id}-${classDate}`) === groupName;
    return (homeGroup && o.dates.includes(classDate)) || (secondaryGroupOf(s) === groupName && o.secondaryDates.includes(classDate));
  };

  const recipients: { last4: string; status: string; error?: string }[] = [];
  let marked = 0, duplicates = 0, review = 0, ignored = 0;

  for (const digits of absent) {
    const last4 = digits.slice(-4);
    if (!ix || !groupName) { review++; recipients.push({ last4, status: 'review', error: 'No student group is linked to this WhatsApp chat (WhatsApp Automation → Message → group chats)' }); continue; }
    const same = byPhone.get(digits) ?? [];
    const dotted = same.filter(hasRedDot);
    if (!dotted.length) {
      ignored++;
      recipients.push({ last4, status: 'ignored', error: same.length ? 'No red dot in the Calendar for this class (nothing unpaid), so the answer is ignored' : 'No student of this group has this number' });
      continue;
    }
    if (dotted.length > 1) { review++; recipients.push({ last4, status: 'review', error: 'More than one student with a red dot has this number' }); continue; }
    const student = dotted[0];

    const claim = await sb.from('whatsapp_poll_auto_absences').insert({ student_id: student.id, class_date: classDate, automation_id: a.id, chat_id: chatId });
    if (claim.error) {
      if ((claim.error as any).code !== '23505') { review++; recipients.push({ last4, status: 'review', error: scrub(claim.error.message) }); continue; }
      // Handled before. Only a student who changed their answer (the automation removed its own absence) may be marked again;
      // an absence an admin removed stays removed.
      const { data: led } = await sb.from('whatsapp_poll_auto_absences').select('id, reverted_at').eq('student_id', student.id).eq('class_date', classDate).maybeSingle();
      if (!led?.reverted_at) { duplicates++; recipients.push({ last4, status: 'already_handled' }); continue; }
      await sb.from('whatsapp_poll_auto_absences').update({ reverted_at: null }).eq('id', led.id).not('reverted_at', 'is', null);
    }
    const ins = await sb.from('student_absences').insert({ student_id: student.id, class_date: classDate });
    if (ins.error && (ins.error as any).code !== '23505') { review++; recipients.push({ last4, status: 'review', error: scrub(ins.error.message) }); continue; }
    if (ins.error) { duplicates++; recipients.push({ last4, status: 'already_absent' }); continue; }
    marked++; recipients.push({ last4, status: 'absent_marked' });
  }

  // Students who changed their vote away from the absent answer: remove only the absence this automation created.
  // (They no longer have a red dot — they are absent — so every student with that number in the group is considered.)
  for (const digits of present) {
    for (const student of byPhone.get(digits) ?? []) {
      const { data: led } = await sb.from('whatsapp_poll_auto_absences').select('id, reverted_at').eq('student_id', student.id).eq('class_date', classDate).maybeSingle();
      if (!led || led.reverted_at) continue;
      const del = await sb.from('student_absences').delete().eq('student_id', student.id).eq('class_date', classDate).select('id');
      await sb.from('whatsapp_poll_auto_absences').update({ reverted_at: nowISO() }).eq('id', led.id);
      if (del.data?.length) recipients.push({ last4: digits.slice(-4), status: 'absence_removed' });
    }
  }

  if (absent.length || recipients.length) {
    await sb.from('whatsapp_poll_response_events').insert({
      automation_id: a.id, automation_name: a.name, rule_id: 'absence', option_name: a.response_absent_option, chat_id: chatId,
      chat_label: a.chats.find((c) => c.chat_id === chatId)?.label ?? null, class_date: classDate, mode: 'live', outcome: 'processed', action: 'absence',
      reason: groupName ? `Calendar absences (group ${groupName})${ignored ? ` — ${ignored} ignored: no red dot` : ''}` : 'No student group linked to this chat',
      eligible: absent.length, queued: marked, duplicates_skipped: duplicates, requires_review: review, recipients,
    });
  }
  return { marked, duplicates_skipped: duplicates, requires_review: review, ignored, removed: recipients.filter((r) => r.status === 'absence_removed').length };
}

async function actionResponseHistory(body: any) {
  const limit = Math.min(Math.max(Number(body.limit) || 30, 1), 200);
  const offset = Math.max(Number(body.offset) || 0, 0);
  let q = sb.from('whatsapp_poll_response_events')
    .select('id, created_at, automation_id, automation_name, option_name, chat_id, chat_label, class_date, mode, outcome, reason, action, eligible, queued, duplicates_skipped, requires_review, recipients', { count: 'exact' })
    .order('id', { ascending: false }).range(offset, offset + limit - 1);
  if (body.automation_id) q = q.eq('automation_id', String(body.automation_id));
  if (body.filter === 'review') q = q.gt('requires_review', 0);
  else if (body.filter === 'problems') q = q.in('outcome', ['validation_failed', 'limit_exceeded', 'error']);
  else if (body.filter === 'live') q = q.eq('mode', 'live');
  else if (body.filter === 'preview') q = q.eq('mode', 'preview');
  const { data, count, error } = await q;
  if (error) throw new Error(error.message);
  return { total: count || 0, rows: data || [] };
}

/** Totals over the last 7 days (eligible recipients, queued, duplicates skipped, needing review). */
async function actionResponseStats() {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data, error } = await sb.from('whatsapp_poll_response_events')
    .select('mode, outcome, action, eligible, queued, duplicates_skipped, requires_review').gte('created_at', since).limit(5000);
  if (error) throw new Error(error.message);
  const t = { events: 0, eligible: 0, queued: 0, absences_marked: 0, duplicates_skipped: 0, requires_review: 0, problems: 0, preview_events: 0 };
  for (const r of data || []) {
    t.events++;
    t.eligible += r.eligible; t.duplicates_skipped += r.duplicates_skipped; t.requires_review += r.requires_review;
    if (r.action === 'absence') t.absences_marked += r.queued; else t.queued += r.queued;
    if (r.outcome === 'validation_failed' || r.outcome === 'limit_exceeded' || r.outcome === 'error') t.problems++;
    if (r.mode === 'preview') t.preview_events++;
  }
  return { since, ...t };
}

/** Read-only: asks Green API's outgoing journal what happened to messages the Worker queued in the last 24 h. */
async function actionRefreshResponseDelivery() {
  let items: any[];
  try {
    const r = await ga('lastOutgoingMessages', { query: 'minutes=1440', timeoutMs: 15_000 });
    items = Array.isArray(r) ? r : [];
  } catch (e) {
    throw new HttpError(502, `Delivery status unavailable: ${scrub((e as Error).message)}`);
  }
  const byId = new Map(items.map((m: any) => [String(m.idMessage), String(m.statusMessage || '').toLowerCase()]));
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const { data } = await sb.from('whatsapp_poll_response_events').select('id, recipients, requires_review').eq('mode', 'live').gte('created_at', since).limit(500);
  let updated = 0;
  for (const row of data || []) {
    let changed = false;
    const recipients = (row.recipients || []).map((r: any) => {
      if (!r.message_id || !['queued', 'delivered'].includes(r.status)) return r;
      const st = byId.get(String(r.message_id));
      const next = st === 'read' ? 'read' : st === 'delivered' && r.status === 'queued' ? 'delivered' : st === 'failed' || st === 'noaccount' ? 'failed' : r.status;
      if (next !== r.status) { changed = true; updated++; return { ...r, status: next }; }
      return r;
    });
    if (changed) {
      await sb.from('whatsapp_poll_response_events').update({
        recipients, requires_review: recipients.filter((r: any) => r.status === 'review' || r.status === 'failed').length, updated_at: nowISO(),
      }).eq('id', row.id);
    }
  }
  return { updated };
}

// ── auth + routing ─────────────────────────────────────────────────────────────────────────

async function requireAdmin(req: Request): Promise<string> {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!jwt) throw new HttpError(401, 'Sign in required');
  const { data, error } = await sb.auth.getUser(jwt);
  if (error || !data?.user) throw new HttpError(401, 'Invalid session');
  const { data: admin } = await sb.from('admin_accounts').select('*').eq('auth_user_id', data.user.id).maybeSingle();
  if (!admin || admin.is_active === false) throw new HttpError(403, 'Administrators only');
  return data.user.id;
}

function requireSecret(req: Request) {
  const provided = req.headers.get('x-cron-secret') || '';
  if (!CRON_SECRET || !timingSafeEqual(provided, CRON_SECRET)) throw new HttpError(401, 'Unauthorized');
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    let body: any;
    const rawBody = await req.text();
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new HttpError(400, 'Invalid JSON');
    }
    const action = String(body?.action || '');

    if (action === 'cron') {
      requireSecret(req);
      return json(await actionCron());
    }
    // Green API webhook (no `action`): authorised by the webhook token Green API sends as `Authorization: Bearer <token>`.
    if (!action && body?.typeWebhook) {
      const provided = req.headers.get('Authorization') || '';
      if (!WEBHOOK_TOKEN || !timingSafeEqual(provided, `Bearer ${WEBHOOK_TOKEN}`)) throw new HttpError(401, 'Unauthorized');
      const res = await handlePollWebhook(body);
      return res.headers.get('x-pass-through') ? await forwardToPrevious(rawBody, res) : res;
    }

    const userId = await requireAdmin(req);
    switch (action) {
      case 'get_state': return json(await actionGetState());
      case 'discover_groups': return json(await actionDiscoverGroups());
      case 'save': return json(await actionSave(body, userId));
      case 'duplicate': return json(await actionDuplicate(body, userId));
      case 'set_status': return json(await actionSetStatus(body, userId));
      case 'set_responses': return json(await actionSetResponses(body, userId));
      case 'delete': return json(await actionDelete(body));
      case 'send_now': return json(await actionSendNow(body, userId));
      case 'test': return json(await actionTest(body, userId));
      case 'test_reply': return json(await actionTestReply(body, userId));
      case 'history': return json(await actionHistory(body));
      case 'preview_schedule': return json(actionPreviewSchedule(body));
      case 'response_history': return json(await actionResponseHistory(body));
      case 'response_stats': return json(await actionResponseStats());
      case 'refresh_response_delivery': return json(await actionRefreshResponseDelivery());
      case 'webhook_status': return json(await actionWebhookStatus());
      case 'webhook_switch': return json(await actionWebhookSwitch(userId));
      case 'webhook_restore': return json(await actionWebhookRestore());
      case 'webhook_forward': return json(await actionWebhookForward(body));
      default: throw new HttpError(400, 'Unknown action');
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error('whatsapp-polls error:', scrub((e as Error)?.message));
    return json({ error: 'Internal error' }, 500);
  }
});
