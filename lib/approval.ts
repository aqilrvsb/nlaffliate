/**
 * Admin approval of self-registrations (owner rule, 22 Dec 2026): every
 * account created from the public sign-up pages — affiliate, marketer and
 * brand — waits for an admin before it can be used.
 *
 * users.approval_status:
 *   NULL       not subject to approval: every account that existed before the
 *              rule, and every account an admin or a marketer creates.
 *   'pending'  self-registered, waiting. Login is refused and no session is
 *              ever issued (lib/session also refuses an old cookie).
 *   'approved' an admin said yes (approval_by / approval_at record who/when).
 *   'rejected' an admin said no (approval_reason). Login is refused.
 *
 * Approval never replaces the account's other gates: an approved affiliate
 * still waits for a marketer to claim it, exactly as before.
 */

export type ApprovalStatus = "pending" | "approved" | "rejected" | null;

export const PENDING_MSG = "Pendaftaran anda sedang menunggu kelulusan admin.";
export const REJECTED_MSG = "Pendaftaran tidak diluluskan.";

/** Brands the system has been load-tested for; past it the admin sees a warning. */
export const BRAND_TESTED_CAPACITY = 30;

const LOGIN_URL = "https://www.nlaffliatearmy.com/login";
const HEADER = "Notification NLAffliateArmy";

/** Why this account may not log in / use a session, or null when it may. */
export function approvalBlock(status: string | null | undefined): { code: "pending" | "rejected"; error: string } | null {
  if (status === "pending") return { code: "pending", error: PENDING_MSG };
  if (status === "rejected") return { code: "rejected", error: REJECTED_MSG };
  return null;
}

/** Why a marketer may not claim / activate this affiliate yet, or null. */
export function affiliateHeld(status: string | null | undefined): string | null {
  if (status === "pending") return "Affiliate ini sedang menunggu kelulusan admin.";
  if (status === "rejected") return "Pendaftaran affiliate ini tidak diluluskan oleh admin.";
  return null;
}

/** SQL fragment: the account is not held back by approval. */
export const APPROVAL_OK_SQL = "(approval_status IS NULL OR approval_status = 'approved')";

/** WhatsApp to the registrant right after a self-registration. Never carries a password. */
export function registeredPendingWa(opts: { name: string; loginId: string }) {
  return [
    HEADER, "",
    `Terima kasih ${opts.name}.`, "",
    "Pendaftaran anda telah diterima.",
    `ID login: ${opts.loginId}`, "",
    "Akaun anda sedang menunggu kelulusan admin. Anda akan dimaklumkan melalui WhatsApp sebaik sahaja ia diluluskan.",
  ].join("\n");
}

/** WhatsApp to the registrant when an admin approves. */
export function approvedWa(opts: { name: string; loginId: string; role: string }) {
  const next = opts.role === "affiliate"
    ? "Langkah seterusnya: seorang marketer akan mengaktifkan akaun anda."
    : "Log masuk dengan ID di atas dan password yang anda tetapkan semasa mendaftar.";
  return [
    HEADER, "",
    `Tahniah ${opts.name}.`, "",
    `Akaun anda telah diluluskan — log masuk di ${LOGIN_URL}`,
    `ID login: ${opts.loginId}`, "",
    next,
  ].join("\n");
}
