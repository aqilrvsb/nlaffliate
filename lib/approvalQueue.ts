import db from "@/lib/db";
import { getSession, type SessionUser } from "@/lib/session";
import { sendAccountWa, waHealth } from "@/lib/waAccount";
import { waReply, waStatesFor, type WaStatus, type WaTone } from "@/lib/waOutbox";
import { APPROVAL_OK_SQL, BRAND_TESTED_CAPACITY, approvedWa } from "@/lib/approval";

/**
 * Admin → "Menunggu kelulusan": the queue of self-registrations waiting for an
 * admin (lib/approval.ts explains the statuses), and the two decisions on it.
 *
 * Both decisions are a single UPDATE guarded by `approval_status = 'pending'`,
 * so two admins pressing at the same moment can never both win: the second
 * one updates no row and is told the account was already decided.
 */

export type QueueRow = {
  id: number;
  role: string;
  name: string;
  staff_id: string | null;
  phone: string | null;
  created_at: string;
  signup_source: string | null;
  approval_status: "pending" | "approved" | "rejected";
  approval_at: string | null;
  approval_reason: string | null;
  approved_by_name: string | null;
  /** The deciding admin's login ID (e.g. ADMINHQ): stays meaningful with several admins. */
  approved_by_staff: string | null;
};

/**
 * A queue row plus the registrant's latest WhatsApp notice from the outbox (lib/waOutbox):
 * wa_kind 'signup' (pendaftaran) or 'approved' (kelulusan); wa_label in the admin's words
 * ("dihantar ke WhatsApp", "dalam giliran (dihantar dari 08:00)", "tidak dihantar — …");
 * all null when the outbox has no row for it (e.g. registered before the outbox).
 */
export type QueueRowWa = QueueRow & { wa_kind: string | null; wa_label: string | null; wa_tone: WaTone | null };

/** The pending list shows at most this many (oldest first); the badge count is always the full total. */
const PENDING_LIMIT = 200;
/** "Keputusan terkini": the last N decided accounts. */
const RECENT_LIMIT = 30;

export const REASON_MIN = 3;
export const REASON_MAX = 300;

/**
 * A real admin, never one acting as someone else: getSession() resolves the
 * "manage as marketer" override to the marketer, so an admin inside that mode
 * is not 'admin' here and cannot decide approvals from it.
 */
export async function realAdmin(): Promise<SessionUser | null> {
  const u = await getSession();
  return u && u.role === "admin" && !u.impersonatorId ? u : null;
}

const COLS = `u.id, u.role, u.name, u.staff_id, u.phone, u.created_at, u.signup_source,
              u.approval_status, u.approval_at, u.approval_reason, a.name AS approved_by_name,
              a.staff_id AS approved_by_staff`;

export async function pendingCount(): Promise<number> {
  const r = await db
    .prepare("SELECT COUNT(*)::int AS n FROM users WHERE approval_status = 'pending'")
    .get<{ n: number }>();
  return Number(r?.n) || 0;
}

export async function approvalQueue() {
  const pending = await db
    .prepare(
      `SELECT ${COLS}
         FROM users u LEFT JOIN users a ON a.id = u.approval_by
        WHERE u.approval_status = 'pending'
        ORDER BY u.created_at, u.id
        LIMIT ${PENDING_LIMIT}`
    )
    .all<QueueRow>();
  const recent = await db
    .prepare(
      `SELECT ${COLS}
         FROM users u LEFT JOIN users a ON a.id = u.approval_by
        WHERE u.approval_status IN ('approved', 'rejected')
        ORDER BY u.approval_at DESC NULLS LAST, u.id DESC
        LIMIT ${RECENT_LIMIT}`
    )
    .all<QueueRow>();
  // Brands that count against the tested capacity: live, real (not the demo login), not held back.
  const brands = await db
    .prepare(
      `SELECT COUNT(*)::int AS n FROM users
        WHERE role = 'brand' AND activated AND NOT brand_demo AND ${APPROVAL_OK_SQL}`
    )
    .get<{ n: number }>();
  const total = pending.length < PENDING_LIMIT ? pending.length : await pendingCount();
  const states = await waStatesFor([...pending, ...recent].map((r) => Number(r.id)));
  const withWa = (r: QueueRow): QueueRowWa => {
    const s = states.get(Number(r.id));
    return { ...r, wa_kind: s?.kind ?? null, wa_label: s?.label ?? null, wa_tone: s?.tone ?? null };
  };
  return {
    pending: pending.map(withWa),
    pending_total: total,
    recent: recent.map(withWa),
    brands_active: Number(brands?.n) || 0,
    tested_capacity: BRAND_TESTED_CAPACITY,
    wa: await waHealth(),
  };
}

export type Decision =
  /**
   * The approval notice is a held kind (lib/waOutbox): normally queued, sent by the drain within a
   * minute between 08:00 and 22:00 MYT, else from 08:00. wa_status says which: 'queued' (notified
   * null, notify_note "dalam giliran…"), 'skipped' / 'failed' (notified false, notify_note = why),
   * 'sent' (notified true).
   */
  | { ok: true; status: "approved"; notified: boolean | null; notify_note: string | null; wa_status: WaStatus | null }
  | { ok: true; status: "rejected" }
  | { ok: false; httpStatus: number; error: string };

const ALREADY = "Sudah diputuskan oleh admin lain.";

/** Why no row was updated: the account is gone (404), or it is no longer pending (409). */
async function notUpdated(id: number): Promise<Decision> {
  const row = await db.prepare("SELECT id FROM users WHERE id = ?").get(id);
  return row
    ? { ok: false, httpStatus: 409, error: ALREADY }
    : { ok: false, httpStatus: 404, error: "Akaun tidak dijumpai." };
}

/**
 * Lulus. Marketer and brand become usable at once (activated = true). An
 * affiliate keeps activated as it is: it still waits for a marketer to claim
 * and activate it, exactly as before the approval rule. The WhatsApp to the
 * registrant is best-effort and never undoes the approval: it is queued in the
 * outbox (they did not just act), and the result says so honestly.
 */
export async function approveRegistration(id: number, adminId: number): Promise<Decision> {
  const row = await db
    .prepare(
      `UPDATE users
          SET approval_status = 'approved',
              approval_by = ?,
              approval_at = now(),
              approval_reason = NULL,
              activated = CASE WHEN role IN ('marketer', 'brand') THEN true ELSE activated END
        WHERE id = ? AND approval_status = 'pending'
        RETURNING id, role, name, staff_id, phone`
    )
    .get<{ id: number; role: string; name: string; staff_id: string | null; phone: string | null }>(adminId, id);
  if (!row) return notUpdated(id);

  const wa = await sendAccountWa(
    row.phone,
    approvedWa({ name: row.name, loginId: row.staff_id ?? "", role: row.role }),
    { kind: "approved", refUserId: Number(row.id), held: true }
  ); // never throws (lib/waOutbox)
  return { ok: true, status: "approved", ...waReply(wa) };
}

/** Validated rejection reason, or an error message. */
export function cleanReason(raw: unknown): { reason: string } | { error: string } {
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reason.length < REASON_MIN || reason.length > REASON_MAX)
    return { error: `Sebab penolakan diperlukan (${REASON_MIN}–${REASON_MAX} aksara).` };
  return { reason };
}

/** Tolak. The account stays switched off; no WhatsApp is sent. */
export async function rejectRegistration(id: number, adminId: number, reason: string): Promise<Decision> {
  const row = await db
    .prepare(
      `UPDATE users
          SET approval_status = 'rejected',
              approval_reason = ?,
              approval_by = ?,
              approval_at = now(),
              activated = false
        WHERE id = ? AND approval_status = 'pending'
        RETURNING id`
    )
    .get<{ id: number }>(reason, adminId, id);
  if (!row) return notUpdated(id);
  return { ok: true, status: "rejected" };
}
