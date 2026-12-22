import db from "@/lib/db";
import { getSetting } from "@/lib/settings";
import {
  adminNotifyNumbers, normalisePhone, phoneTail, sendWhatsApp, SEND_TIMEOUT_MS,
  type SendOutcome, type SendResult,
} from "@/lib/whatsapp";
import { recordWaHealth, waFailReason } from "@/lib/waAccount";
import { safeWaText } from "@/lib/waGateway";
import { addIncident } from "@/lib/dbHealth";

/**
 * The account WhatsApp outbox (owner-approved number protection, 22 Dec 2026). Owner decision
 * ("hapuskan"): exactly four account messages remain, all through here to the PeningBot admin
 * device, every attempt a row in wa_outbox (sql/2026-12-22-wa-outbox.sql):
 *   signup       immediate — confirmation to the person who just registered (affiliate, marketer, brand)
 *   admin_alert  immediate — "Pendaftaran … Baharu" to the admin_notify numbers
 *   approved     held      — the approval notice to the registrant (Lulus)
 *   admin_test   immediate — the admin's own test send
 * Login details, "sistem sedia", assignment, sample-shipped and schedule / results alerts were
 * removed (no template, no send, no row). LIVE group reports do NOT come here: they keep their own
 * path (lib/liveWaReport.ts, cron live-wa-report) and are never held by this.
 *
 * Rules that protect the number:
 *  1. Daily cap on NEW numbers (no earlier successful send, wa_contacts.first_sent_at): setting
 *     wa_new_number_cap, default 20 per MYT day. Over it, signup / admin_test are 'skipped' for
 *     good; approved is never dropped — kept queued for the next day ("had harian — akan dihantar
 *     esok"), up to 3 days from created_at, then failed "had harian dicapai 3 hari".
 *     Admin alert numbers (setting admin_notify) never count and are never held.
 *  2. Different new numbers are spaced a random 20–60 s apart (the gate: setting
 *     wa_outbox_new_gate, epoch ms of the earliest next new-number send), at most one new number
 *     per drain run. The sign-up confirmation to someone who just registered may go at once.
 *  3. The approval notice (the registrant did not just act) is sent 08:00–22:00 MYT only; outside,
 *     held to 08:00.
 *  4. First contact: a first message to a new number is never link-only, and its first line is
 *     "NL Affiliate Army — <recipient name>" (else "NL Affiliate Army — notifikasi akaun anda").
 *  5. Daily total fuse: wa_daily_total_cap (default 200) caps account messages sent / sending per
 *     MYT day (admin_alert not counted, never held): at the fuse everything else waits for 08:00
 *     tomorrow, and one wa_fuse incident a day says so.
 *  A WhatsApp 403 / forbidden for a number blocks it for good (wa_contacts.blocked_at).
 *  No remaining message carries a password (registeredPendingWa / approvedWa in lib/approval.ts,
 *  newRegistrationMessage in lib/whatsapp.ts, newBrandSignupMessage in lib/brandSignup.ts).
 *
 * Sending: waSendNow() (immediate kinds) tries in the request with a 30 s timeout; on "device not
 * connected / is starting" the row is re-queued once, 30 s later (by the drain — never a sleep in a
 * user's request). waQueue() (held kinds) only inserts; the drain (drainWaOutbox, cron
 * /api/cron/wa-outbox every minute) applies all of the above. A send is NOT idempotent: a timeout
 * or a row found stuck in 'sending' is recorded as failed with an unknown outcome and never re-sent.
 * true = "dihantar ke WhatsApp" (accepted by the gateway), never "delivered".
 */

export type WaKind =
  | "signup"      // immediate: confirmation to the person who just registered
  | "admin_alert" // immediate: alert to the admin_notify numbers
  | "admin_test"  // immediate: the admin's own test send
  | "approved";   // held: approval notice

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

/** Stored in `detail` of a queued row: why it waits (the approvals tab reads it). */
const MARK_CAP = "had harian — akan dihantar esok";
const MARK_FUSE = "had harian keseluruhan";

export const NOTE = {
  sent: "dihantar ke WhatsApp",
  queued: "dalam giliran",
  queuedMorning: "dalam giliran (dihantar dari 08:00)",
  capDefer: `dalam giliran (${MARK_CAP})`,
  fuse: `dalam giliran (${MARK_FUSE})`,
  sending: "sedang dihantar",
  retry: "device tidak bersambung — dicuba semula dalam 30 saat",
  cap: "had harian nombor baru dicapai",
  capDays: "had harian dicapai 3 hari",
  blocked: "nombor disekat (403)",
  noPhone: "tiada nombor telefon",
  linkOnly: "mesej pertama tidak boleh pautan sahaja",
  stuck: "hasil tidak diketahui (tidak diulang)",
  error: "gagal dihantar",
} as const;

/** Never dropped by the daily new-number cap: tried again the next day, up to CAP_DEFER_DAYS. */
const CAP_DEFER = new Set<string>(["approved"]);
const CAP_DEFER_DAYS = 3;

const DEFAULT_CAP = 20;
const DEFAULT_FUSE = 200;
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
const HEADER = "Notification NLAffliateArmy";
/** Outcomes that say the device / gateway is down: stop this drain run, the rest waits. */
const DEVICE_LEVEL = new Set<SendOutcome>(["retry", "unknown_device", "unreachable", "timeout", "no_device"]);

/** Watchdog thresholds for the outbox cron (lib/watchdog.ts → outboxStallCheck). */
export const OUTBOX_WATCH = {
  /** A queued message due this long ago… */
  LATE_MIN: 15,
  /** …while the cron's heartbeat is this old (or missing) = the cron is not running. */
  HB_STALE_MIN: 5,
  /** One incident per this many minutes at most. */
  REPEAT_MIN: 60,
} as const;

/** Clock + randomness, replaceable by the unit test (scripts-test/wa-outbox.test.cjs). */
export const waClock = { now: () => new Date(), rand: () => Math.random() };

/* ── Time (Malaysia = UTC+8, no DST) ─────────────────────────────── */

const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const MYT = 8 * HOUR;
const iso = (d: Date) => d.toISOString();
const ago = (now: Date, ms: number) => new Date(now.getTime() - ms);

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

/** MYT midnight that starts the day of `now` (the daily cap / fuse window). */
export function mytDayStart(now: Date): Date {
  return new Date(Math.floor((now.getTime() + MYT) / DAY) * DAY - MYT);
}

/** 08:00 MYT tomorrow (the fuse counts per MYT day, so it always waits for the next one). */
export function tomorrowStart(now: Date): Date {
  return new Date(mytDayStart(now).getTime() + DAY + 8 * HOUR);
}

const mytDate = (now: Date) => new Date(now.getTime() + MYT).toISOString().slice(0, 10);
const mytHm = (d: Date) => new Date(d.getTime() + MYT).toISOString().slice(11, 16);

/** "dalam giliran (dihantar dari 08:00)" for a held row, "dalam giliran" for one due now / soon. */
export function queueNote(due: Date, now: Date): string {
  return due.getTime() - now.getTime() > 5 * MIN ? NOTE.queuedMorning : NOTE.queued;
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

/** First contact: "NL Affiliate Army — <name>" replaces the standard header line (or leads the text). */
export function withIdentity(text: string, name: string | null | undefined): string {
  const clean = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const head = clean ? `NL Affiliate Army — ${clean}` : "NL Affiliate Army — notifikasi akaun anda";
  const lines = text.split("\n");
  if (lines[0].trim() === HEADER) {
    lines[0] = head;
    return lines.join("\n");
  }
  return `${head}\n\n${text}`;
}

/* ── SQL (tagged so logs / pg_stat_statements / the unit-test stub can tell them apart) ── */

const SQL = {
  contact: "/*wa:contact*/ SELECT phone, first_sent_at, blocked_at FROM wa_contacts WHERE phone = ?",
  contacts: "/*wa:contacts*/ SELECT phone, first_sent_at, blocked_at FROM wa_contacts WHERE phone = ANY(?::text[])",
  newToday:
    "/*wa:newtoday*/ SELECT COUNT(*)::int AS n FROM wa_contacts WHERE first_sent_at >= ?::timestamptz AND NOT (phone = ANY(?::text[]))",
  todayTotal: `/*wa:today_total*/ SELECT COUNT(*)::int AS n FROM wa_outbox
               WHERE kind <> 'admin_alert'
                 AND ((status = 'sent' AND sent_at >= ?::timestamptz) OR (status = 'sending' AND claimed_at >= ?::timestamptz))`,
  insert: `/*wa:insert*/ INSERT INTO wa_outbox (created_at, kind, phone, message, ref_user_id, immediate, due_at, status, detail, attempts, claimed_at)
           VALUES (?::timestamptz, ?, ?, ?, ?, ?, ?::timestamptz, ?, ?, ?, ?::timestamptz) RETURNING id`,
  sent: "/*wa:sent*/ UPDATE wa_outbox SET status = 'sent', msg_id = ?, sent_at = ?::timestamptz, detail = NULL WHERE id = ?",
  requeue: "/*wa:requeue*/ UPDATE wa_outbox SET status = 'queued', due_at = ?::timestamptz, detail = ? WHERE id = ?",
  fail: "/*wa:fail*/ UPDATE wa_outbox SET status = 'failed', detail = ? WHERE id = ?",
  skip: "/*wa:skip*/ UPDATE wa_outbox SET status = 'skipped', detail = ? WHERE id = ?",
  hold: "/*wa:hold*/ UPDATE wa_outbox SET due_at = ?::timestamptz WHERE id = ?",
  defer: "/*wa:defer*/ UPDATE wa_outbox SET due_at = ?::timestamptz, detail = ? WHERE id = ?",
  claim: "/*wa:claim*/ UPDATE wa_outbox SET status = 'sending', claimed_at = ?::timestamptz, attempts = attempts + 1 WHERE id = ?",
  contactSent: `/*wa:contact_sent*/ INSERT INTO wa_contacts (phone, first_sent_at, last_sent_at) VALUES (?, ?::timestamptz, ?::timestamptz)
                ON CONFLICT (phone) DO UPDATE SET last_sent_at = excluded.last_sent_at,
                  first_sent_at = COALESCE(wa_contacts.first_sent_at, excluded.first_sent_at)`,
  contactBlock: `/*wa:contact_block*/ INSERT INTO wa_contacts (phone, blocked_at, blocked_reason) VALUES (?, ?::timestamptz, ?)
                 ON CONFLICT (phone) DO UPDATE SET blocked_at = COALESCE(wa_contacts.blocked_at, excluded.blocked_at),
                   blocked_reason = COALESCE(wa_contacts.blocked_reason, excluded.blocked_reason)`,
  user: "/*wa:user*/ SELECT id, name, phone FROM users WHERE id = ?",
  // Phones are stored raw (0… or 60…, maybe with spaces / dashes): compare digits, both forms.
  userByPhone: `/*wa:user_by_phone*/ SELECT name FROM users
                WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') IN (?, ?) ORDER BY id LIMIT 1`,
  gateGet: `/*wa:gate_get*/ SELECT value FROM settings WHERE key = '${GATE_KEY}'`,
  // Only ever moves the gate later (two writers can never shorten a gap).
  gatePush: `/*wa:gate_push*/ INSERT INTO settings (key, value) VALUES ('${GATE_KEY}', ?)
             ON CONFLICT (key) DO UPDATE SET value = CASE WHEN settings.value ~ '^[0-9]+$'
               THEN GREATEST(settings.value::bigint, excluded.value::bigint)::text ELSE excluded.value END`,
  // The cron's one cheap query when idle: anything due? anything stuck? (+ the heartbeat).
  probe: `/*wa:probe*/ SELECT EXISTS (SELECT 1 FROM wa_outbox WHERE status = 'queued' AND due_at <= ?::timestamptz) AS due,
                              EXISTS (SELECT 1 FROM wa_outbox WHERE status = 'sending' AND claimed_at < ?::timestamptz) AS stuck`,
  probeHb: `/*wa:probe_hb*/ WITH hb AS (
                INSERT INTO cron_heartbeat (src, at, n) VALUES (?, ?::timestamptz, 1)
                ON CONFLICT (src) DO UPDATE SET at = excluded.at, n = cron_heartbeat.n + 1 RETURNING 1)
            SELECT EXISTS (SELECT 1 FROM wa_outbox WHERE status = 'queued' AND due_at <= ?::timestamptz) AS due,
                   EXISTS (SELECT 1 FROM wa_outbox WHERE status = 'sending' AND claimed_at < ?::timestamptz) AS stuck,
                   (SELECT COUNT(*) FROM hb)::int AS hb`,
  stuck: "/*wa:stuck*/ UPDATE wa_outbox SET status = 'failed', detail = ? WHERE status = 'sending' AND claimed_at < ?::timestamptz",
  lock: "/*wa:lock*/ SELECT pg_advisory_xact_lock(hashtext('wa_outbox_drain'))",
  candidates: `/*wa:candidates*/ SELECT id, created_at, kind, phone, message, ref_user_id, immediate, attempts FROM wa_outbox
               WHERE status = 'queued' AND due_at <= ?::timestamptz
               ORDER BY due_at, id LIMIT ${CANDIDATES} FOR UPDATE SKIP LOCKED`,
  refState: `/*wa:ref_state*/ SELECT DISTINCT ON (ref_user_id) ref_user_id, kind, status, detail, due_at
             FROM wa_outbox WHERE ref_user_id = ANY(?::int[]) AND kind IN ('signup', 'approved')
             ORDER BY ref_user_id, id DESC`,
  incidentSeen: `/*wa:incident_seen*/ SELECT 1 AS x FROM system_incidents
                 WHERE kind = ? AND data->>'key' = ? AND at > ?::timestamptz LIMIT 1`,
  stall: `/*wa:stall*/ SELECT (SELECT MAX(at) FROM cron_heartbeat WHERE src LIKE 'outbox:%') AS hb,
                 (SELECT COUNT(*)::int FROM wa_outbox WHERE status = 'queued' AND due_at <= ?::timestamptz) AS waiting,
                 (SELECT COUNT(*)::int FROM wa_outbox WHERE status = 'sending' AND claimed_at < ?::timestamptz) AS stuck`,
};

type ContactRow = { phone: string; first_sent_at: string | Date | null; blocked_at: string | Date | null };
type Candidate = {
  id: number; created_at: string | Date; kind: string; phone: string; message: string;
  ref_user_id: number | null; immediate: boolean; attempts: number;
};
type SendRow = { id: number; kind: string; phone: string; message: string; ref_user_id: number | null };
type Ctx = { isNew: boolean; exempt: boolean };

async function numSetting(key: string, dflt: number): Promise<number> {
  const raw = (await getSetting(key))?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
}
const capLimit = () => numSetting("wa_new_number_cap", DEFAULT_CAP);
const fuseLimit = () => numSetting("wa_daily_total_cap", DEFAULT_FUSE);

async function newToday(now: Date, admins: string[]): Promise<number> {
  const r = await db.prepare(SQL.newToday).get<{ n: number }>(iso(mytDayStart(now)), admins);
  return Number(r?.n) || 0;
}

async function todayTotal(now: Date): Promise<number> {
  const since = iso(mytDayStart(now));
  const r = await db.prepare(SQL.todayTotal).get<{ n: number }>(since, since);
  return Number(r?.n) || 0;
}

type Base = { kind: string; phone: string; text: string; refUserId: number | null; immediate: boolean; now: Date };

async function insertRow(o: Base & {
  dueAt: Date; status: "queued" | "sending" | "skipped" | "failed"; detail: string | null; attempts: number; claimedAt: Date | null;
}): Promise<number> {
  const r = await db.prepare(SQL.insert).run(
    iso(o.now), o.kind, o.phone, o.text, o.refUserId, o.immediate, iso(o.dueAt), o.status, o.detail, o.attempts,
    o.claimedAt ? iso(o.claimedAt) : null
  );
  return Number(r.lastInsertRowid);
}

/** Log a message that is not sent (blocked, cap, link-only), so it shows. */
async function closedRow(base: Base, why: string): Promise<WaResult> {
  const id = await insertRow({ ...base, dueAt: base.now, status: "skipped", detail: why, attempts: 0, claimedAt: null });
  console.warn(`[wa] ${base.kind} #${id} to ${phoneTail(base.phone)} tidak dihantar: ${why}`);
  return { ok: false, status: "skipped", note: why, id };
}

/** Log a message that waits (cap → tomorrow, fuse → tomorrow), with the reason in detail. */
async function waitingRow(base: Base, due: Date, mark: string, note: string): Promise<WaResult> {
  const id = await insertRow({ ...base, dueAt: due, status: "queued", detail: mark, attempts: 0, claimedAt: null });
  console.warn(`[wa] ${base.kind} #${id} to ${phoneTail(base.phone)}: ${note}`);
  return { ok: false, status: "queued", note, id };
}

async function quietly(what: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e: any) {
    console.error(`[wa] outbox ${what} failed:`, String(e?.message || e).slice(0, 200));
  }
}

/** One incident per key per window (the app's incident list: system_incidents via addIncident). */
async function incidentOnce(
  kind: string, key: string, sinceMs: number, title: string,
  opts: { level?: "red" | null; detail?: string; data?: Record<string, unknown> }
) {
  const now = waClock.now();
  // A failed check counts as "seen": never flood the list because the check itself failed.
  const seen = await db.prepare(SQL.incidentSeen).get(kind, key, iso(ago(now, sinceMs))).catch(() => ({ x: 1 }));
  if (seen) return false;
  await addIncident(kind, title, { level: opts.level ?? null, detail: opts.detail ?? null, data: { key, ...(opts.data ?? {}) } });
  return true;
}

/** The fuse tripped: one wa_fuse incident per MYT day. Never throws. */
async function fuseTripped(now: Date, total: number, limit: number) {
  await quietly("fuse incident", () =>
    incidentOnce("wa_fuse", `wa_fuse:${mytDate(now)}`, 2 * DAY, `Had harian keseluruhan WhatsApp akaun dicapai (${total}/${limit})`, {
      level: "red",
      detail: "Mesej akaun (selain amaran admin) ditahan hingga 08:00 esok. Naikkan wa_daily_total_cap jika memang perlu.",
      data: { total, limit },
    })
  );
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
 * The text that actually goes out. On first contact (new number, not an admin number) the first
 * line says who is writing and to whom: "NL Affiliate Army — <name>". The name comes from
 * ref_user_id when that account owns this number, else from users by phone (digits only, 0… and
 * 60… forms), else the generic line. Repeat contacts get the text as stored.
 */
async function sendable(r: SendRow, ctx: Ctx): Promise<string> {
  if (!ctx.isNew || ctx.exempt) return r.message;
  let name: string | null = null;
  if (r.ref_user_id != null) {
    const u = await db.prepare(SQL.user).get<{ name: string | null; phone: string | null }>(r.ref_user_id).catch(() => null);
    if (u && normalisePhone(u.phone) === r.phone) name = u.name;
  }
  if (!name) {
    const alt = r.phone.startsWith("60") ? `0${r.phone.slice(2)}` : r.phone;
    name = (await db.prepare(SQL.userByPhone).get<{ name: string }>(r.phone, alt).catch(() => null))?.name ?? null;
  }
  return safeWaText(withIdentity(r.message, name));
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
 * The checks waSendNow / waQueue share before a row is written, in order: blocked → the daily
 * total fuse → (new number, not exempt) link-only → today's cap. `done` = settled here (logged);
 * else go ahead with these facts.
 */
async function gate(base: Base, held: boolean): Promise<{ done: WaResult } | { isNew: boolean; exempt: boolean; due: Date }> {
  const { kind, phone, now } = base;
  const admins = await adminNotifyNumbers();
  const exempt = kind === "admin_alert" || admins.includes(phone);
  const c = await db.prepare(SQL.contact).get<ContactRow>(phone);
  if (c?.blocked_at) return { done: await closedRow(base, NOTE.blocked) };
  if (kind !== "admin_alert") {
    const total = await todayTotal(now);
    const limit = await fuseLimit();
    if (total >= limit) {
      await fuseTripped(now, total, limit);
      return { done: await waitingRow(base, tomorrowStart(now), MARK_FUSE, NOTE.fuse) };
    }
  }
  const sameDay = !held || exempt || inSendHours(now);
  const due = sameDay ? now : nextSendStart(now);
  const isNew = !c?.first_sent_at;
  if (isNew && !exempt) {
    if (linkOnly(base.text)) return { done: await closedRow(base, NOTE.linkOnly) };
    // Due today: today's cap is the one that applies — say it now, not "queued" then skip.
    if (sameDay && (await newToday(now, admins)) >= (await capLimit())) {
      if (CAP_DEFER.has(kind)) return { done: await waitingRow(base, nextSendStart(now), MARK_CAP, NOTE.capDefer) };
      return { done: await closedRow(base, NOTE.cap) };
    }
  }
  return { isNew, exempt, due };
}

/**
 * Immediate kinds (the person just acted / an admin alert / the admin's test): checked against
 * the block list, the fuse and the cap, logged as 'sending', sent now (30 s), outcome recorded.
 * Never throws.
 */
export async function waSendNow(
  kind: WaKind, phone: string | null | undefined, message: string, opts: { refUserId?: number | null } = {}
): Promise<WaResult> {
  const number = normalisePhone(phone);
  if (!number) return { ok: false, status: "skipped", note: NOTE.noPhone, id: null };
  const text = safeWaText(message);
  try {
    const now = waClock.now();
    const base: Base = { kind, phone: number, text, refUserId: opts.refUserId ?? null, immediate: true, now };
    const g = await gate(base, false);
    if ("done" in g) return g.done;
    const id = await insertRow({ ...base, dueAt: now, status: "sending", detail: null, attempts: 1, claimedAt: now });
    const ctx = { isNew: g.isNew, exempt: g.exempt };
    const out = await sendable({ id, kind, phone: number, message: text, ref_user_id: base.refUserId }, ctx);
    const res = await sendWhatsApp(number, out);
    return await finish({ id, kind, phone: number, attempts: 1 }, res, ctx);
  } catch (e: any) {
    console.error(`[wa] ${kind} to ${phoneTail(number)}: outbox unavailable:`, String(e?.message || e).slice(0, 200));
    return { ok: false, status: "failed", note: NOTE.error, id: null };
  }
}

/**
 * Held kinds (the approval notice — the registrant did not just act): queued for the drain — due
 * now inside 08:00–22:00 MYT, else at the next 08:00. Blocked or link-only is recorded 'skipped'
 * at once; a new number when today's cap is used up waits for tomorrow; at the fuse it waits for
 * tomorrow — so the caller can say so honestly. Never throws.
 */
export async function waQueue(
  kind: WaKind, phone: string | null | undefined, message: string, opts: { refUserId?: number | null } = {}
): Promise<WaResult> {
  const number = normalisePhone(phone);
  if (!number) return { ok: false, status: "skipped", note: NOTE.noPhone, id: null };
  try {
    const now = waClock.now();
    const base: Base = { kind, phone: number, text: safeWaText(message), refUserId: opts.refUserId ?? null, immediate: false, now };
    const g = await gate(base, true);
    if ("done" in g) return g.done;
    const id = await insertRow({ ...base, dueAt: g.due, status: "queued", detail: null, attempts: 0, claimedAt: null });
    return { ok: false, status: "queued", note: queueNote(g.due, now), id };
  } catch (e: any) {
    console.error(`[wa] ${kind} to ${phoneTail(number)}: outbox unavailable:`, String(e?.message || e).slice(0, 200));
    return { ok: false, status: "failed", note: NOTE.error, id: null };
  }
}

/** Alert every admin_notify number. Immediate, exempt from the cap, the hours and the fuse. Never throws. */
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
type RunEnv = { admins: string[]; cap: number; fuse: number; allowNew: boolean; fuseHit: number | null };

/**
 * Pick the next row this run may send, inside one short transaction (an advisory lock makes
 * concurrent runs take turns; FOR UPDATE SKIP LOCKED never hands a row to two of them). Rows that
 * cannot go now are settled on the way: blocked → skipped; fuse → tomorrow 08:00; held kind
 * outside hours → 08:00; cap → skipped (signup / admin_test) or tomorrow (approved, up to 3 days
 * from created_at, then failed). A new number (not an immediate retry) needs the gate open and
 * none sent yet this run; the gate is moved on before the send. Returns the row now marked
 * 'sending', or null.
 */
async function claimNext(env: RunEnv, items: DrainItem[]) {
  return db.tx(async (q) => {
    const now = waClock.now();
    await q(SQL.lock);
    const rows = await q<Candidate>(SQL.candidates, iso(now));
    if (!rows.length) return null;
    const contacts = await q<ContactRow>(SQL.contacts, [...new Set(rows.map((r) => r.phone))]);
    const byPhone = new Map(contacts.map((c) => [c.phone, c]));
    let newCount: number | null = null;
    let total: number | null = null;
    let gateAt: number | null = null;
    for (const r of rows) {
      const id = Number(r.id);
      const c = byPhone.get(r.phone);
      const exempt = r.kind === "admin_alert" || env.admins.includes(r.phone);
      const settle = async (status: "skipped" | "failed", why: string) => {
        await q(status === "skipped" ? SQL.skip : SQL.fail, why, id);
        items.push({ id, kind: r.kind, status, note: why });
      };
      const wait = async (due: Date, mark: string | null, note: string) => {
        if (mark) await q(SQL.defer, iso(due), mark, id);
        else await q(SQL.hold, iso(due), id);
        items.push({ id, kind: r.kind, status: "held", note });
      };
      if (c?.blocked_at) { await settle("skipped", NOTE.blocked); continue; }
      if (r.kind !== "admin_alert") {
        if (total == null) {
          const since = iso(mytDayStart(now));
          total = Number((await q<{ n: number }>(SQL.todayTotal, since, since))[0]?.n) || 0;
        }
        if (total >= env.fuse) {
          env.fuseHit = total;
          await wait(tomorrowStart(now), MARK_FUSE, NOTE.fuse);
          continue;
        }
      }
      if (!r.immediate && !exempt && !inSendHours(now)) { await wait(nextSendStart(now), null, NOTE.queuedMorning); continue; }
      const isNew = !c?.first_sent_at;
      if (isNew && !exempt) {
        if (linkOnly(r.message)) { await settle("skipped", NOTE.linkOnly); continue; }
        newCount ??= Number((await q<{ n: number }>(SQL.newToday, iso(mytDayStart(now)), env.admins))[0]?.n) || 0;
        if (newCount >= env.cap) {
          if (!CAP_DEFER.has(r.kind)) { await settle("skipped", NOTE.cap); continue; }
          if (now.getTime() - new Date(r.created_at).getTime() >= CAP_DEFER_DAYS * DAY) { await settle("failed", NOTE.capDays); continue; }
          await wait(nextSendStart(now), MARK_CAP, NOTE.capDefer);
          continue;
        }
        if (!r.immediate) {
          if (!env.allowNew) continue;
          gateAt ??= Number((await q<{ value: string }>(SQL.gateGet))[0]?.value) || 0;
          if (now.getTime() < gateAt) continue; // spacing: try again on a later run
          await q(SQL.gatePush, String(now.getTime() + gapMs()));
        }
      }
      await q(SQL.claim, iso(now), id);
      return { row: { ...r, id, attempts: Number(r.attempts) || 0 }, ctx: { isNew, exempt } };
    }
    return null;
  });
}

/**
 * One drain run. First ONE cheap query (also the cron heartbeat when `heartbeat` is given): is
 * anything queued and due, or stuck in 'sending' > 10 min? Neither → return. Stuck rows → failed
 * (outcome unknown, never re-sent; a 'heal' incident). Then up to MAX_PER_RUN sends, at most one to
 * a new number, each started only while it can finish inside the run budget. A device-level failure
 * (not connected, unknown id, unreachable, timeout) ends the run — the rest waits for the next minute.
 */
export async function drainWaOutbox(opts: { heartbeat?: string } = {}): Promise<{ recovered: number; items: DrainItem[] }> {
  const t0 = Date.now();
  const items: DrainItem[] = [];
  const now0 = waClock.now();
  const cutoff = iso(ago(now0, STUCK_MS));
  type Probe = { due: boolean; stuck: boolean };
  const plain = () => db.prepare(SQL.probe).get<Probe>(iso(now0), cutoff);
  // The heartbeat rides on the probe; if only the heartbeat part fails, the drain still runs.
  const probe = opts.heartbeat
    ? await db.prepare(SQL.probeHb).get<Probe>(opts.heartbeat, iso(now0), iso(now0), cutoff).catch(plain)
    : await plain();
  if (!probe?.due && !probe?.stuck) return { recovered: 0, items };

  let recovered = 0;
  if (probe.stuck) {
    recovered = (await db.prepare(SQL.stuck).run(NOTE.stuck, cutoff)).changes;
    if (recovered) {
      console.warn(`[wa] outbox: ${recovered} mesej tersangkut 'sending' → failed (tidak diulang)`);
      await quietly("stuck incident", () =>
        addIncident("heal", `${recovered} mesej WhatsApp akaun tersangkut → gagal (tidak diulang)`, {
          detail: "Tersangkut 'sending' > 10 min (proses terhenti semasa menghantar). Hasil tidak diketahui; tidak dihantar semula.",
          data: { key: "wa_outbox:stuck", n: recovered },
        })
      );
    }
  }
  if (!probe.due) return { recovered, items };

  const env: RunEnv = {
    admins: await adminNotifyNumbers(),
    cap: await capLimit(),
    fuse: await fuseLimit(),
    allowNew: true,
    fuseHit: null,
  };
  let attempts = 0;
  while (attempts < MAX_PER_RUN && Date.now() - t0 < RUN_BUDGET_MS - SEND_TIMEOUT_MS) {
    const pick = await claimNext(env, items);
    // The incident is written after the transaction (never a second pooled query inside it).
    if (env.fuseHit != null) {
      await fuseTripped(now0, env.fuseHit, env.fuse);
      env.fuseHit = null;
    }
    if (!pick) break;
    attempts++;
    if (pick.ctx.isNew && !pick.ctx.exempt && !pick.row.immediate) env.allowNew = false;
    const text = await sendable(pick.row, pick.ctx);
    const res = await sendWhatsApp(pick.row.phone, text);
    const out = await finish({ id: pick.row.id, kind: pick.row.kind, phone: pick.row.phone, attempts: pick.row.attempts + 1 }, res, pick.ctx);
    items.push({ id: pick.row.id, kind: pick.row.kind, status: out.status, note: out.note });
    if (!res.ok && DEVICE_LEVEL.has(res.outcome)) break;
  }
  return { recovered, items };
}

/* ── Cron health (lib/watchdog.ts and the cron route) ────────────── */

/**
 * Watchdog check (run with the other watchdog checks, minutes 6, 16, 26… via tiktok-sync): a
 * queued message due ≥ 15 min ago, or a row stuck in 'sending', while the cron's heartbeat
 * (cron_heartbeat src 'outbox:…', written by every /api/cron/wa-outbox call) is ≥ 5 min old or
 * missing → the cron is not running: a red 'heal_fail' incident (admin bell + Kesihatan sistem),
 * at most once an hour.
 */
export async function outboxStallCheck(): Promise<{ stalled: boolean; waiting: number; stuck: number }> {
  const now = waClock.now();
  const r = await db
    .prepare(SQL.stall)
    .get<{ hb: string | Date | null; waiting: number; stuck: number }>(iso(ago(now, OUTBOX_WATCH.LATE_MIN * MIN)), iso(ago(now, STUCK_MS)));
  const waiting = Number(r?.waiting) || 0;
  const stuck = Number(r?.stuck) || 0;
  const hb = r?.hb ? new Date(r.hb) : null;
  const stale = !hb || now.getTime() - hb.getTime() >= OUTBOX_WATCH.HB_STALE_MIN * MIN;
  const stalled = (waiting > 0 || stuck > 0) && stale;
  if (stalled)
    await incidentOnce("heal_fail", "wa_outbox:stalled", OUTBOX_WATCH.REPEAT_MIN * MIN,
      `Cron wa-outbox tidak berjalan — ${waiting + stuck} mesej WhatsApp akaun menunggu`, {
        level: "red",
        detail: `Degupan cron terakhir: ${hb ? `${mytHm(hb)} MYT` : "tiada"}. Semak Vercel Cron /api/cron/wa-outbox (CRON_SECRET) dan log fungsi.`,
        data: { waiting, stuck },
      });
  return { stalled, waiting, stuck };
}

/** The cron route's drain threw: a red 'heal_fail' incident, at most once an hour. Never throws. */
export async function outboxCronFailed(err: unknown): Promise<void> {
  const msg = String((err as any)?.message || err || "ralat").replace(/\s+/g, " ").slice(0, 160);
  await quietly("cron incident", () =>
    incidentOnce("heal_fail", "wa_outbox:error", OUTBOX_WATCH.REPEAT_MIN * MIN, "Cron wa-outbox gagal", {
      level: "red", detail: `${msg}. Mesej WhatsApp akaun menunggu dalam giliran.`,
    })
  );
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
    case "queued": {
      const d = r.detail ?? "";
      if (d.includes(MARK_FUSE)) return { label: NOTE.fuse, tone: "wait" };
      if (d.includes(MARK_CAP)) return { label: NOTE.capDefer, tone: "wait" };
      return { label: queueNote(r.due_at ? new Date(r.due_at) : now, now), tone: "wait" };
    }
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
