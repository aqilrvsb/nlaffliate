import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import {
  adminNotifyNumbers, normalisePhone, phoneTail, sendWhatsApp, SEND_TIMEOUT_MS,
  type SendOutcome, type SendResult,
} from "@/lib/whatsapp";
import { recordWaHealth, waFailReason } from "@/lib/waAccount";
import { safeWaText } from "@/lib/waGateway";

/**
 * The account WhatsApp outbox (owner-approved number protection, 22 Dec 2026). Every account
 * message — sign-up confirmation, admin alerts, approval, login details, assignment, sample
 * shipped, schedule / results alerts — goes through here to the PeningBot admin device, and every
 * attempt is a row in wa_outbox (sql/2026-12-22-wa-outbox.sql). LIVE group reports do NOT: they
 * keep their own path (lib/liveWaReport.ts, cron live-wa-report) and are never held by this.
 *
 * Rules that protect the number:
 *  1. Daily cap on NEW numbers (no earlier successful send, wa_contacts.first_sent_at): setting
 *     wa_new_number_cap, default 20 per MYT day. Over it: status 'skipped' (reason cap), shown on
 *     the approvals tab. Admin alert numbers (setting admin_notify) never count and are never held.
 *  2. Different new numbers are spaced a random 20–60 s apart (the gate: setting
 *     wa_outbox_new_gate, epoch ms of the earliest next new-number send), at most one new number
 *     per drain run. The sign-up confirmation to someone who just registered may go at once.
 *  3. Notices to people who did not just act are sent 08:00–22:00 MYT only; outside, held to 08:00.
 *  4. A first message to a new number is never link-only (personalised by name / login ID).
 *  A WhatsApp 403 / forbidden for a number blocks it for good (wa_contacts.blocked_at).
 *
 * Sending: waSendNow() (immediate kinds) tries in the request with a 30 s timeout; on "device not
 * connected / is starting" the row is re-queued once, 30 s later (by the drain — never a sleep in a
 * user's request). waQueue() (held kinds) only inserts; the drain (drainWaOutbox, cron
 * /api/cron/wa-outbox every minute) applies cap, spacing and hours. A send is NOT idempotent: a
 * timeout or a row found stuck in 'sending' is recorded as failed with an unknown outcome and never
 * re-sent. true = "dihantar ke WhatsApp" (accepted by the gateway), never "delivered".
 */

export type WaKind =
  | "signup"          // immediate: confirmation to the person who just registered
  | "admin_alert"     // immediate: alert to the admin_notify numbers
  | "admin_test"      // immediate: the admin's own test send
  | "approved"        // held: approval notice
  | "account_created" // held: login details for an account someone else created
  | "welcome"         // held: "system ready" after a marketer activates an affiliate
  | "assigned"        // held: admin assigned an affiliate to a marketer
  | "sample_shipped"  // held: the sample parcel is on its way
  | "schedule"        // held: an affiliate booked / changed / dropped a live
  | "results";        // held: live results uploaded

export type WaStatus = "sent" | "queued" | "failed" | "skipped";

export type WaResult = {
  /** true = accepted by the WhatsApp gateway now ("dihantar ke WhatsApp"). */
  ok: boolean;
  status: WaStatus;
  /** Plain Malay for the admin / UI: what happened, or why not. */
  note: string | null;
  /** wa_outbox row (null when nothing was logged, e.g. no number). */
  id: number | null;
  msgId?: string | null;
};

export const NOTE = {
  sent: "dihantar ke WhatsApp",
  queued: "dalam giliran",
  queuedMorning: "dalam giliran (dihantar dari 08:00)",
  sending: "sedang dihantar",
  retry: "device tidak bersambung — dicuba semula dalam 30 saat",
  cap: "had harian nombor baru dicapai",
  blocked: "nombor disekat (403)",
  noPhone: "tiada nombor telefon",
  linkOnly: "mesej pertama tidak boleh pautan sahaja",
  stuck: "hasil tidak diketahui (tidak diulang)",
  error: "gagal dihantar",
} as const;

const DEFAULT_CAP = 20;
const MAX_ATTEMPTS = 2; // the first try + one retry
const RETRY_AFTER_MS = 30_000;
const STUCK_MS = 10 * 60_000;
const GAP_MIN_MS = 20_000;
const GAP_MAX_MS = 60_000;
/** A drain run stays under ~50 s (route maxDuration 60): a send starts only if it can finish. */
const RUN_BUDGET_MS = 48_000;
const MAX_PER_RUN = 5;
const CANDIDATES = 50;
const GATE_KEY = "wa_outbox_new_gate";
/** Outcomes that say the device / gateway is down: stop this drain run, the rest waits. */
const DEVICE_LEVEL = new Set<SendOutcome>(["retry", "unknown_device", "unreachable", "timeout", "no_device"]);

/** Clock + randomness, replaceable by the unit test (scripts-test/wa-outbox.test.cjs). */
export const waClock = { now: () => new Date(), rand: () => Math.random() };

/* ── Time (Malaysia = UTC+8, no DST) ─────────────────────────────── */

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const MYT = 8 * HOUR;
const iso = (d: Date) => d.toISOString();

/** 08:00 ≤ MYT time < 22:00. */
export function inSendHours(now: Date): boolean {
  const h = new Date(now.getTime() + MYT).getUTCHours();
  return h >= 8 && h < 22;
}

/** The next 08:00 MYT at or after `now` (today's when before 08:00, else tomorrow's). */
export function nextSendStart(now: Date): Date {
  const wall = now.getTime() + MYT;
  let at = Math.floor(wall / DAY) * DAY + 8 * HOUR;
  if (wall >= at) at += DAY;
  return new Date(at - MYT);
}

/** MYT midnight that starts the day of `now` (the daily cap's window). */
export function mytDayStart(now: Date): Date {
  return new Date(Math.floor((now.getTime() + MYT) / DAY) * DAY - MYT);
}

/** "dalam giliran (dihantar dari 08:00)" for a held row, "dalam giliran" for one due now / soon. */
export function queueNote(due: Date, now: Date): string {
  return due.getTime() - now.getTime() > 5 * 60_000 ? NOTE.queuedMorning : NOTE.queued;
}

const gapMs = () => GAP_MIN_MS + Math.round(waClock.rand() * (GAP_MAX_MS - GAP_MIN_MS));

/** Nothing but links (and the standard header) — not allowed as a first message to a new number. */
export function linkOnly(text: string): boolean {
  const rest = text
    .replace(/Notification NLAffliateArmy/gi, "")
    .replace(/https?:\/\/\S+|www\.\S+/gi, "")
    .replace(/[^\p{L}]+/gu, "");
  return rest.length < 3;
}

/* ── SQL (tagged so logs / pg_stat_statements / the unit-test stub can tell them apart) ── */

const SQL = {
  contact: "/*wa:contact*/ SELECT phone, first_sent_at, blocked_at FROM wa_contacts WHERE phone = ?",
  contacts: "/*wa:contacts*/ SELECT phone, first_sent_at, blocked_at FROM wa_contacts WHERE phone = ANY(?::text[])",
  newToday:
    "/*wa:newtoday*/ SELECT COUNT(*)::int AS n FROM wa_contacts WHERE first_sent_at >= ?::timestamptz AND NOT (phone = ANY(?::text[]))",
  insert: `/*wa:insert*/ INSERT INTO wa_outbox (kind, phone, message, ref_user_id, immediate, due_at, status, detail, attempts, claimed_at)
           VALUES (?, ?, ?, ?, ?, ?::timestamptz, ?, ?, ?, ?::timestamptz) RETURNING id`,
  sent: "/*wa:sent*/ UPDATE wa_outbox SET status = 'sent', msg_id = ?, sent_at = ?::timestamptz, detail = NULL WHERE id = ?",
  requeue: "/*wa:requeue*/ UPDATE wa_outbox SET status = 'queued', due_at = ?::timestamptz, detail = ? WHERE id = ?",
  fail: "/*wa:fail*/ UPDATE wa_outbox SET status = 'failed', detail = ? WHERE id = ?",
  skip: "/*wa:skip*/ UPDATE wa_outbox SET status = 'skipped', detail = ? WHERE id = ?",
  hold: "/*wa:hold*/ UPDATE wa_outbox SET due_at = ?::timestamptz WHERE id = ?",
  claim: "/*wa:claim*/ UPDATE wa_outbox SET status = 'sending', claimed_at = ?::timestamptz, attempts = attempts + 1 WHERE id = ?",
  contactSent: `/*wa:contact_sent*/ INSERT INTO wa_contacts (phone, first_sent_at, last_sent_at) VALUES (?, ?::timestamptz, ?::timestamptz)
                ON CONFLICT (phone) DO UPDATE SET last_sent_at = excluded.last_sent_at,
                  first_sent_at = COALESCE(wa_contacts.first_sent_at, excluded.first_sent_at)`,
  contactBlock: `/*wa:contact_block*/ INSERT INTO wa_contacts (phone, blocked_at, blocked_reason) VALUES (?, ?::timestamptz, ?)
                 ON CONFLICT (phone) DO UPDATE SET blocked_at = COALESCE(wa_contacts.blocked_at, excluded.blocked_at),
                   blocked_reason = COALESCE(wa_contacts.blocked_reason, excluded.blocked_reason)`,
  gateGet: `/*wa:gate_get*/ SELECT value FROM settings WHERE key = '${GATE_KEY}'`,
  // Only ever moves the gate later (two writers can never shorten a gap).
  gatePush: `/*wa:gate_push*/ INSERT INTO settings (key, value) VALUES ('${GATE_KEY}', ?)
             ON CONFLICT (key) DO UPDATE SET value = CASE WHEN settings.value ~ '^[0-9]+$'
               THEN GREATEST(settings.value::bigint, excluded.value::bigint)::text ELSE excluded.value END`,
  stuck: "/*wa:stuck*/ UPDATE wa_outbox SET status = 'failed', detail = ? WHERE status = 'sending' AND claimed_at < ?::timestamptz",
  dueAny: "/*wa:due_any*/ SELECT 1 AS x FROM wa_outbox WHERE status = 'queued' AND due_at <= ?::timestamptz LIMIT 1",
  lock: "/*wa:lock*/ SELECT pg_advisory_xact_lock(hashtext('wa_outbox_drain'))",
  candidates: `/*wa:candidates*/ SELECT id, kind, phone, message, ref_user_id, immediate, attempts FROM wa_outbox
               WHERE status = 'queued' AND due_at <= ?::timestamptz
               ORDER BY due_at, id LIMIT ${CANDIDATES} FOR UPDATE SKIP LOCKED`,
  refState: `/*wa:ref_state*/ SELECT DISTINCT ON (ref_user_id) ref_user_id, kind, status, detail, due_at
             FROM wa_outbox WHERE ref_user_id = ANY(?::int[]) AND kind IN ('signup', 'approved')
             ORDER BY ref_user_id, id DESC`,
};

type ContactRow = { phone: string; first_sent_at: string | Date | null; blocked_at: string | Date | null };
type Candidate = {
  id: number; kind: string; phone: string; message: string;
  ref_user_id: number | null; immediate: boolean; attempts: number;
};
type Ctx = { isNew: boolean; exempt: boolean };

async function capLimit(): Promise<number> {
  const raw = (await getSetting("wa_new_number_cap"))?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_CAP;
}

async function newToday(now: Date, admins: string[]): Promise<number> {
  const r = await db.prepare(SQL.newToday).get<{ n: number }>(iso(mytDayStart(now)), admins);
  return Number(r?.n) || 0;
}

async function insertRow(o: {
  kind: string; phone: string; text: string; refUserId: number | null; immediate: boolean;
  dueAt: Date; status: "queued" | "sending" | "skipped"; detail: string | null; attempts: number; claimedAt: Date | null;
}): Promise<number> {
  const r = await db.prepare(SQL.insert).run(
    o.kind, o.phone, o.text, o.refUserId, o.immediate, iso(o.dueAt), o.status, o.detail, o.attempts,
    o.claimedAt ? iso(o.claimedAt) : null
  );
  return Number(r.lastInsertRowid);
}

/** Log a message that is not sent (blocked number, cap, link-only), so it shows and is counted. */
async function skipRow(base: { kind: string; phone: string; text: string; refUserId: number | null; immediate: boolean; now: Date }, why: string): Promise<WaResult> {
  const id = await insertRow({ ...base, dueAt: base.now, status: "skipped", detail: why, attempts: 0, claimedAt: null });
  console.warn(`[wa] ${base.kind} #${id} to ${phoneTail(base.phone)} tidak dihantar: ${why}`);
  return { ok: false, status: "skipped", note: why, id };
}

async function quietly(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e: any) {
    console.error(`[wa] outbox ${what} failed:`, String(e?.message || e).slice(0, 200));
  }
}

/** Plain-words reason for a failed attempt. */
function reasonFor(res: SendResult): string {
  switch (res.outcome) {
    case "retry": return "device tidak bersambung";
    case "timeout": return "dihantar tetapi hasil tidak diketahui (timeout)";
    case "blocked": return NOTE.blocked;
    case "unknown_device": return "device ID tidak dikenali";
    case "unreachable": return "PeningBot tidak dapat dihubungi";
    case "no_device": return "tiada peranti WhatsApp ditetapkan";
    default: return waFailReason(res.error || res.skipped);
  }
}

/**
 * Record one attempt's outcome on its row (and the contact / gate / health). The transport's
 * answer is the truth: a bookkeeping error is logged, never turned into a different result.
 */
async function finish(row: { id: number; kind: string; phone: string; attempts: number }, res: SendResult, ctx: Ctx): Promise<WaResult> {
  const now = waClock.now();
  const tail = phoneTail(row.phone);
  if (res.ok) {
    console.log(`[wa] ${row.kind} #${row.id} to ${tail} dihantar ke WhatsApp, id=${res.msgId ?? "-"}`);
    await quietly("sent", async () => {
      await db.prepare(SQL.sent).run(res.msgId ?? null, iso(now), row.id);
      await db.prepare(SQL.contactSent).run(row.phone, iso(now), iso(now));
      if (ctx.isNew && !ctx.exempt) await db.prepare(SQL.gatePush).run(String(now.getTime() + gapMs()));
    });
    await recordWaHealth(true, null);
    return { ok: true, status: "sent", note: NOTE.sent, id: row.id, msgId: res.msgId ?? null };
  }

  const reason = reasonFor(res);
  const raw = String(res.error || res.skipped || "").slice(0, 200);
  const detail = raw && raw !== reason ? `${reason} · ${raw}` : reason;
  if (res.outcome === "retry" && row.attempts < MAX_ATTEMPTS) {
    // Nothing was sent: try once more ~30 s later, from the drain.
    console.warn(`[wa] ${row.kind} #${row.id} to ${tail}: ${reason} — dicuba semula sekali`);
    await quietly("requeue", () => db.prepare(SQL.requeue).run(iso(new Date(now.getTime() + RETRY_AFTER_MS)), detail, row.id));
    return { ok: false, status: "queued", note: NOTE.retry, id: row.id };
  }
  console.warn(`[wa] ${row.kind} #${row.id} to ${tail} tidak dihantar: ${reason}`);
  await quietly("fail", async () => {
    await db.prepare(SQL.fail).run(detail, row.id);
    if (res.outcome === "blocked") await db.prepare(SQL.contactBlock).run(row.phone, iso(now), raw || reason);
  });
  await recordWaHealth(false, reason);
  return { ok: false, status: "failed", note: reason, id: row.id };
}

/* ── Sending ─────────────────────────────────────────────────────── */

/**
 * Immediate kinds (the person just acted / an admin alert): checked against the block list and
 * the cap, logged as 'sending', sent now (30 s), outcome recorded. Never throws.
 */
export async function waSendNow(
  kind: WaKind, phone: string | null | undefined, message: string, opts: { refUserId?: number | null } = {}
): Promise<WaResult> {
  const number = normalisePhone(phone);
  if (!number) return { ok: false, status: "skipped", note: NOTE.noPhone, id: null };
  const text = safeWaText(message);
  try {
    const now = waClock.now();
    const admins = await adminNotifyNumbers();
    const exempt = kind === "admin_alert" || admins.includes(number);
    const base = { kind, phone: number, text, refUserId: opts.refUserId ?? null, immediate: true, now };
    const c = await db.prepare(SQL.contact).get<ContactRow>(number);
    if (c?.blocked_at) return await skipRow(base, NOTE.blocked);
    const isNew = !c?.first_sent_at;
    if (isNew && !exempt) {
      if (linkOnly(text)) return await skipRow(base, NOTE.linkOnly);
      if ((await newToday(now, admins)) >= (await capLimit())) return await skipRow(base, NOTE.cap);
    }
    const id = await insertRow({ ...base, dueAt: now, status: "sending", detail: null, attempts: 1, claimedAt: now });
    const res = await sendWhatsApp(number, text);
    return await finish({ id, kind, phone: number, attempts: 1 }, res, { isNew, exempt });
  } catch (e: any) {
    console.error(`[wa] ${kind} to ${phoneTail(number)}: outbox unavailable:`, String(e?.message || e).slice(0, 200));
    return { ok: false, status: "failed", note: NOTE.error, id: null };
  }
}

/**
 * Held kinds (a notice to someone who did not just act): queued for the drain — due now inside
 * 08:00–22:00 MYT, else at the next 08:00. A blocked number, a link-only first message, or a new
 * number when today's cap is already reached is recorded 'skipped' at once, so the caller can say
 * so honestly. Never throws.
 */
export async function waQueue(
  kind: WaKind, phone: string | null | undefined, message: string, opts: { refUserId?: number | null } = {}
): Promise<WaResult> {
  const number = normalisePhone(phone);
  if (!number) return { ok: false, status: "skipped", note: NOTE.noPhone, id: null };
  const text = safeWaText(message);
  try {
    const now = waClock.now();
    const admins = await adminNotifyNumbers();
    const exempt = kind === "admin_alert" || admins.includes(number);
    const base = { kind, phone: number, text, refUserId: opts.refUserId ?? null, immediate: false, now };
    const c = await db.prepare(SQL.contact).get<ContactRow>(number);
    if (c?.blocked_at) return await skipRow(base, NOTE.blocked);
    const today = exempt || inSendHours(now);
    const due = today ? now : nextSendStart(now);
    if (!c?.first_sent_at && !exempt) {
      if (linkOnly(text)) return await skipRow(base, NOTE.linkOnly);
      // Due today: today's cap is the one that will apply — say it now, not "queued" then skip.
      if (today && (await newToday(now, admins)) >= (await capLimit())) return await skipRow(base, NOTE.cap);
    }
    const id = await insertRow({ ...base, dueAt: due, status: "queued", detail: null, attempts: 0, claimedAt: null });
    return { ok: false, status: "queued", note: queueNote(due, now), id };
  } catch (e: any) {
    console.error(`[wa] ${kind} to ${phoneTail(number)}: outbox unavailable:`, String(e?.message || e).slice(0, 200));
    return { ok: false, status: "failed", note: NOTE.error, id: null };
  }
}

/** Alert every admin_notify number. Immediate, exempt from the cap and the hours. Never throws. */
export async function notifyAdmins(message: string): Promise<void> {
  try {
    const nums = await adminNotifyNumbers();
    if (nums.length === 0) return;
    await Promise.allSettled(nums.map((n) => waSendNow("admin_alert", n, message)));
  } catch (e: any) {
    console.error("[wa] admin alert failed:", String(e?.message || e).slice(0, 200));
  }
}

/**
 * The fields a route returns about its message: notified true = dihantar ke WhatsApp,
 * null = dalam giliran (not sent yet), false = tidak dihantar (notify_note says why).
 */
export function waReply(r: WaResult | null | undefined) {
  if (!r) return { notified: null as boolean | null, notify_note: null as string | null, wa_status: null as WaStatus | null };
  return {
    notified: r.status === "sent" ? true : r.status === "queued" ? null : false,
    notify_note: r.status === "sent" ? null : r.note,
    wa_status: r.status,
  };
}

/* ── The drain (cron /api/cron/wa-outbox, every minute) ──────────── */

export type DrainItem = { id: number; kind: string; status: WaStatus | "held"; note: string | null };

/**
 * Pick the next row this run may send, inside one short transaction (an advisory lock makes
 * concurrent runs take turns; FOR UPDATE SKIP LOCKED never hands a row to two of them). Rows that
 * can never go are settled on the way (blocked → skipped, cap → skipped, held kind outside hours →
 * due at 08:00). A new number (not an immediate retry) needs the gate open and none sent yet this
 * run; the gate is moved on before the send. Returns the row now marked 'sending', or null.
 */
async function claimNext(admins: string[], cap: number, allowNew: boolean, items: DrainItem[]) {
  return db.tx(async (q) => {
    const now = waClock.now();
    await q(SQL.lock);
    const rows = await q<Candidate>(SQL.candidates, iso(now));
    if (!rows.length) return null;
    const contacts = await q<ContactRow>(SQL.contacts, [...new Set(rows.map((r) => r.phone))]);
    const byPhone = new Map(contacts.map((c) => [c.phone, c]));
    let newCount: number | null = null;
    let gate: number | null = null;
    for (const r of rows) {
      const c = byPhone.get(r.phone);
      const exempt = r.kind === "admin_alert" || admins.includes(r.phone);
      const settle = async (status: "skipped", why: string) => {
        await q(SQL.skip, why, r.id);
        items.push({ id: Number(r.id), kind: r.kind, status, note: why });
      };
      if (c?.blocked_at) { await settle("skipped", NOTE.blocked); continue; }
      if (!r.immediate && !exempt && !inSendHours(now)) {
        await q(SQL.hold, iso(nextSendStart(now)), r.id);
        items.push({ id: Number(r.id), kind: r.kind, status: "held", note: NOTE.queuedMorning });
        continue;
      }
      const isNew = !c?.first_sent_at;
      if (isNew && !exempt) {
        if (linkOnly(r.message)) { await settle("skipped", NOTE.linkOnly); continue; }
        newCount ??= Number((await q<{ n: number }>(SQL.newToday, iso(mytDayStart(now)), admins))[0]?.n) || 0;
        if (newCount >= cap) { await settle("skipped", NOTE.cap); continue; }
        if (!r.immediate) {
          if (!allowNew) continue;
          gate ??= Number((await q<{ value: string }>(SQL.gateGet))[0]?.value) || 0;
          if (now.getTime() < gate) continue; // spacing: try again on a later run
          await q(SQL.gatePush, String(now.getTime() + gapMs()));
        }
      }
      await q(SQL.claim, iso(now), r.id);
      return { row: { ...r, id: Number(r.id), attempts: Number(r.attempts) || 0 }, ctx: { isNew, exempt } };
    }
    return null;
  });
}

/**
 * One drain run: rows stuck in 'sending' > 10 min → failed (outcome unknown, never re-sent); then
 * up to MAX_PER_RUN sends, at most one to a new number, each started only while it can finish
 * inside the run budget. A device-level failure (not connected, unknown id, unreachable, timeout)
 * ends the run — the rest waits for the next minute.
 */
export async function drainWaOutbox(): Promise<{ recovered: number; items: DrainItem[] }> {
  const t0 = Date.now();
  const items: DrainItem[] = [];
  const now0 = waClock.now();
  const rec = await db.prepare(SQL.stuck).run(NOTE.stuck, iso(new Date(now0.getTime() - STUCK_MS)));
  if (rec.changes) console.warn(`[wa] outbox: ${rec.changes} mesej tersangkut 'sending' → failed (tidak diulang)`);
  if (!(await db.prepare(SQL.dueAny).get(iso(now0)))) return { recovered: rec.changes, items };

  const admins = await adminNotifyNumbers();
  const cap = await capLimit();
  let attempts = 0;
  let newSent = 0;
  while (attempts < MAX_PER_RUN && Date.now() - t0 < RUN_BUDGET_MS - SEND_TIMEOUT_MS) {
    const pick = await claimNext(admins, cap, newSent === 0, items);
    if (!pick) break;
    attempts++;
    if (pick.ctx.isNew && !pick.ctx.exempt && !pick.row.immediate) newSent++;
    const res = await sendWhatsApp(pick.row.phone, pick.row.message);
    const out = await finish({ id: pick.row.id, kind: pick.row.kind, phone: pick.row.phone, attempts: pick.row.attempts + 1 }, res, pick.ctx);
    items.push({ id: pick.row.id, kind: pick.row.kind, status: out.status, note: out.note });
    if (!res.ok && DEVICE_LEVEL.has(res.outcome)) break;
  }
  return { recovered: rec.changes, items };
}

/* ── Approvals tab: the registrant's notice state ────────────────── */

export type WaTone = "ok" | "wait" | "bad";
export type WaState = { kind: string; status: string; label: string; tone: WaTone };

/** One outbox row in the admin's words. */
export function waStateLabel(
  r: { status: string; detail: string | null; due_at?: string | Date | null },
  now: Date = waClock.now()
): { label: string; tone: WaTone } {
  switch (r.status) {
    case "sent":
      return { label: NOTE.sent, tone: "ok" };
    case "queued":
      return { label: queueNote(r.due_at ? new Date(r.due_at) : now, now), tone: "wait" };
    case "sending":
      return { label: NOTE.sending, tone: "wait" };
    case "skipped": {
      const why = waFailReason(r.detail);
      return { label: why === NOTE.cap ? "tidak dihantar — had harian dicapai" : `tidak dihantar — ${why}`, tone: "bad" };
    }
    default: {
      const why = waFailReason(r.detail);
      // A timeout / a crash mid-send: it may have gone out — never claim "tidak dihantar".
      return { label: /tidak diketahui/.test(why) ? why : `tidak dihantar — ${why}`, tone: "bad" };
    }
  }
}

/** The latest sign-up / approval notice per user id. Empty when the outbox is not there yet. */
export async function waStatesFor(ids: number[]): Promise<Map<number, WaState>> {
  const out = new Map<number, WaState>();
  const clean = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (!clean.length) return out;
  try {
    const rows = await db
      .prepare(SQL.refState)
      .all<{ ref_user_id: number; kind: string; status: string; detail: string | null; due_at: string | Date | null }>(clean);
    const now = waClock.now();
    for (const r of rows) out.set(Number(r.ref_user_id), { kind: r.kind, status: r.status, ...waStateLabel(r, now) });
  } catch (e: any) {
    console.error("[wa] outbox state read failed:", String(e?.message || e).slice(0, 200));
  }
  return out;
}
