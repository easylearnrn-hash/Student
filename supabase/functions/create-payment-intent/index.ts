/**
 * ARNOMA – create-payment-intent Edge Function
 *
 * Called by payment.html to create a Stripe PaymentIntent and
 * return the clientSecret to the browser.
 *
 * Environment secrets (set in Supabase Dashboard → Settings → Edge Functions):
 *   STRIPE_SECRET_KEY   – your sk_live_... key (NEVER in client code)
 *
 * Deploy:
 *   supabase functions deploy create-payment-intent --no-verify-jwt
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.1';
import { supabaseSecretKey } from '../_shared/secret-key.ts';
import { evaluatePayment, laTodayISO, loadStudentDataset } from '../_shared/validate-payment.ts';

const STRIPE_SECRET_KEY = Deno.env.get('STRIPE_SECRET_KEY') ?? '';
const SB_URL = Deno.env.get('SUPABASE_URL') ?? Deno.env.get('DB_URL') ?? '';
const SB_SERVICE_KEY = supabaseSecretKey();
// enforce (default) = reject bad requests | log = only log them | off = skip the check.
// To switch off in an emergency: supabase secrets set PAYMENT_VALIDATION=off
const CARD_TAX_RATE = 0.05; // same as STRIPE_TAX_RATE in payment.html
const PAYMENT_VALIDATION = (Deno.env.get('PAYMENT_VALIDATION') ?? 'enforce').toLowerCase();

const CORS = {
  'Access-Control-Allow-Origin' : '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

/** Format a YYYY-MM-DD string as "Jun 12, 2026" */
function formatClassDate(dateStr: string): string {
  try {
    const [year, month, day] = dateStr.split('-').map(Number);
    const d = new Date(year, month - 1, day);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return dateStr;
  }
}

const METADATA_CHUNK_SIZE = 480;

function setChunkedMetadata(body: URLSearchParams, key: string, value: string): void {
  const chunks = value.length > 0 ? value.match(new RegExp(`[\\s\\S]{1,${METADATA_CHUNK_SIZE}}`, 'g')) ?? [''] : [''];
  chunks.forEach((chunk, i) => {
    body.set(`metadata[${i === 0 ? key : `${key}_${i + 1}`}]`, chunk);
  });
}

/** Find or create a Stripe Customer keyed by our internal student_id.
 *  Returns the Stripe customer ID string, or null on failure. */
async function findOrCreateStripeCustomer(
  studentId: string,
  studentName: string,
  studentEmail: string,
): Promise<string | null> {
  const headers = {
    'Authorization': `Bearer ${STRIPE_SECRET_KEY}`,
    'Content-Type' : 'application/x-www-form-urlencoded',
  };

  // 1. Search for existing customer by arnoma_student_id metadata
  const searchQuery = encodeURIComponent(`metadata['arnoma_student_id']:'${studentId}'`);
  const searchResp = await fetch(
    `https://api.stripe.com/v1/customers/search?query=${searchQuery}&limit=1`,
    { headers },
  );
  if (searchResp.ok) {
    const searchData = await searchResp.json();
    if (searchData.data && searchData.data.length > 0) {
      const existing = searchData.data[0];
      // Update name if it changed
      if (existing.name !== studentName && studentName) {
        await fetch(`https://api.stripe.com/v1/customers/${existing.id}`, {
          method : 'POST',
          headers,
          body   : new URLSearchParams({ name: studentName }).toString(),
        });
      }
      return existing.id;
    }
  }

  // 2. Create new customer
  const createBody = new URLSearchParams({
    name                          : studentName || 'Student',
    'metadata[arnoma_student_id]' : studentId,
  });
  if (studentEmail) createBody.set('email', studentEmail);

  const createResp = await fetch('https://api.stripe.com/v1/customers', {
    method : 'POST',
    headers,
    body   : createBody.toString(),
  });
  if (createResp.ok) {
    const createData = await createResp.json();
    return createData.id ?? null;
  }

  console.error('Failed to create Stripe customer:', await createResp.text());
  return null;
}

serve(async (req: Request) => {
  // Preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS });
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: CORS });
  }

  if (!STRIPE_SECRET_KEY) {
    console.error('STRIPE_SECRET_KEY env var is missing');
    return new Response(
      JSON.stringify({ error: 'Payment service not configured.' }),
      { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } },
    );
  }

  let body: {
    amount_cents     : number;
    currency         : string;
    student_id       : string;
    student_name     : string;
    student_email    : string;
    invoice_ref      : string;
    group_name      ?: string;
    for_class       ?: string;
    for_class_dates ?: string;
    for_class_groups?: string;
    class_group     ?: string;
    subtotal_dollars?: number;
    tax_dollars     ?: number;
    tax_rate        ?: number;
  };

  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ error: 'Invalid JSON body.' }),
      { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
    );
  }

  const {
    amount_cents, currency, student_id, student_name, student_email,
    invoice_ref, group_name, for_class, for_class_dates, for_class_groups, class_group,
    subtotal_dollars,
  } = body;

  if (!amount_cents || amount_cents < 50) {
    return new Response(
      JSON.stringify({ error: 'Amount must be at least $0.50.' }),
      { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
    );
  }

  // The charge must be the class total plus card tax, worked out here. Otherwise a small charge could be sent
  // with a large subtotal, and the subtotal is what gets recorded as paid.
  const subtotalNumber = Number(subtotal_dollars);
  const expectedTax = Math.round(subtotalNumber * CARD_TAX_RATE * 100) / 100;
  const expectedCents = Math.round((subtotalNumber + expectedTax) * 100);
  const currencyOk = String(currency || 'usd').toLowerCase() === 'usd';
  if (!currencyOk || !Number.isInteger(amount_cents) || !(subtotalNumber > 0) || Math.abs(expectedCents - amount_cents) > 1) {
    console.warn(`⛔ Payment amount rejected: charge=${amount_cents} subtotal=${subtotal_dollars} currency=${currency} student=${student_id}`);
    return new Response(
      JSON.stringify({ error: 'Payment amount mismatch. Please refresh and try again.' }),
      { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
    );
  }

  // ── Build human-readable description ──────────────────────────────────────
  // Parse class dates for display
  let classDatesArr: string[] = [];
  if (for_class_dates) {
    try { classDatesArr = (JSON.parse(for_class_dates) as string[]).filter(Boolean); } catch { /* ignore */ }
  }
  if (classDatesArr.length === 0 && for_class) {
    classDatesArr = for_class.split(',').map((d: string) => d.trim()).filter(Boolean);
  }

  let classGroupsArr: string[] = [];
  if (for_class_groups) {
    try {
      const parsed = JSON.parse(for_class_groups);
      if (Array.isArray(parsed)) {
        classGroupsArr = parsed.map((g: unknown) => String(g || '').trim());
      }
    } catch {
      classGroupsArr = for_class_groups.split(',').map((g: string) => g.trim());
    }
  }
  if (classGroupsArr.length === 0 && class_group) {
    classGroupsArr = [String(class_group || '').trim()];
  }
  while (classGroupsArr.length < classDatesArr.length) {
    classGroupsArr.push(class_group || '');
  }
  if (classGroupsArr.length > classDatesArr.length) {
    classGroupsArr = classGroupsArr.slice(0, classDatesArr.length);
  }

  // ── Check the request against what the student really owes ────────────────
  // A browser-supplied amount/date is never trusted for a payment tied to class dates.
  // If the check itself cannot run (database hiccup) the payment is allowed and the error is logged,
  // so a technical problem never blocks a student from paying.
  if (PAYMENT_VALIDATION !== 'off' && classDatesArr.length > 0 && student_id && SB_URL && SB_SERVICE_KEY) {
    try {
      const sb = createClient(SB_URL, SB_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
      const ds = await loadStudentDataset(sb, student_id);
      const verdict = evaluatePayment(ds, {
        studentId: student_id,
        subtotal: Number(subtotal_dollars),
        dates: classDatesArr,
        groups: classGroupsArr,
        invoiceRef: invoice_ref || '',
      }, laTodayISO());
      if (!verdict.ok) {
        console.warn(`⛔ Payment request ${PAYMENT_VALIDATION === 'enforce' ? 'rejected' : 'flagged'} [${verdict.code}] student=${student_id} subtotal=${subtotal_dollars} dates=${classDatesArr.join(',')} ref=${invoice_ref}`);
        if (PAYMENT_VALIDATION === 'enforce') {
          return new Response(
            JSON.stringify({ error: verdict.message, code: verdict.code }),
            { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } },
          );
        }
      }
    } catch (e) {
      console.error('Payment validation could not run (allowing payment):', (e as Error)?.message);
    }
  }

  const groupLabel = group_name ? ` Group ${group_name}` : '';
  let dateLabel = '';
  if (classDatesArr.length === 1) {
    dateLabel = ` for class ${formatClassDate(classDatesArr[0])}`;
  } else if (classDatesArr.length > 1) {
    dateLabel = ` for ${classDatesArr.length} classes (${formatClassDate(classDatesArr[0])} – ${formatClassDate(classDatesArr[classDatesArr.length - 1])})`;
  }
  const description = `ARNOMA class payment – ${student_name || 'Student'}${groupLabel}${dateLabel}`;

  // ── Find or create Stripe Customer (keyed by our student_id) ──────────────
  let stripeCustomerId: string | null = null;
  if (student_id) {
    stripeCustomerId = await findOrCreateStripeCustomer(student_id, student_name, student_email);
  }

  // ── Build PaymentIntent ───────────────────────────────────────────────────
  const paymentDate = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const stripeBody = new URLSearchParams({
    amount                            : String(amount_cents),
    currency                          : 'usd',
    'automatic_payment_methods[enabled]': 'true',
    description                       : description,
    'metadata[arnoma_student_id]'     : student_id       || '',
    'metadata[student_name]'          : student_name     || '',
    'metadata[student_email]'         : student_email    || '',
    'metadata[group_name]'            : group_name       || '',
    'metadata[invoice_ref]'           : invoice_ref      || '',
    'metadata[payment_date]'          : paymentDate,
    'metadata[class_count]'           : String(classDatesArr.length || 1),
    'metadata[subtotal_dollars]'      : Number.isFinite(subtotal_dollars) ? String(subtotal_dollars) : '',
    'metadata[tax_dollars]'           : String(expectedTax),
    'metadata[tax_rate]'              : String(CARD_TAX_RATE),
    // Only set when this payment is for a one-time class in a DIFFERENT group
    // than the student's own home group (Calendar-NEW cross-group add).
    'metadata[class_group]'           : class_group      || classGroupsArr[0] || '',
  });

  // Stripe rejects metadata values over 500 chars, which broke payments for students with many
  // unpaid classes. Long lists are split into key, key_2, key_3… (stripe-webhook re-joins them).
  setChunkedMetadata(stripeBody, 'for_class', for_class || '');
  setChunkedMetadata(stripeBody, 'for_class_dates', classDatesArr.join(','));
  setChunkedMetadata(stripeBody, 'for_class_groups', classGroupsArr.join(','));

  if (stripeCustomerId) {
    stripeBody.set('customer', stripeCustomerId);
  }
  if (student_email) {
    stripeBody.set('receipt_email', student_email);
  }

  const stripeResp = await fetch('https://api.stripe.com/v1/payment_intents', {
    method : 'POST',
    headers: {
      'Authorization': `Bearer ${STRIPE_SECRET_KEY}`,
      'Content-Type' : 'application/x-www-form-urlencoded',
    },
    body: stripeBody.toString(),
  });

  const stripeData = await stripeResp.json();

  if (!stripeResp.ok) {
    console.error('Stripe error:', stripeData);
    return new Response(
      JSON.stringify({ error: stripeData?.error?.message ?? 'Stripe error' }),
      { status: 502, headers: { ...CORS, 'Content-Type': 'application/json' } },
    );
  }

  return new Response(
    JSON.stringify({ clientSecret: stripeData.client_secret }),
    { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } },
  );
});
