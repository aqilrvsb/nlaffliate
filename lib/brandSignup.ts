/**
 * Brand self-registration: /registerbrand → POST /api/auth/register-brand.
 *
 * A brand chooses its own login ID and password, and the account is created
 * PENDING (lib/approval.ts) — no catalogue brand, no group, no grants. An admin
 * approves it before it can log in.
 *
 * Pure helpers only (no DB, no WhatsApp): the sign-up page runs the same checks
 * before it posts, and the route runs them again. Every message is Bahasa
 * Melayu; the page translates it with translateText (EN in lib/i18n/en-kit.ts).
 */

export const COMPANY_MAX = 80;

/** A self-chosen login ID after normaliseStaffId (no spaces, upper-case). */
export const LOGIN_ID_RE = /^[A-Z0-9_-]{4,20}$/;

/**
 * Generated / staff login IDs (MNL-001, AFL-001, LMNL-001, BRD-001, ADMINNL, HQNL):
 * a self-chosen ID may never look like one.
 */
export const RESERVED_LOGIN_PREFIXES = ["MNL-", "AFL-", "LMNL-", "BRD-", "ADMIN", "HQ"] as const;

export const BRAND_SIGNUP_MSG = {
  generic: "Pendaftaran gagal. Sila cuba lagi.",
  companyRequired: "Nama brand / syarikat diperlukan.",
  companyTooLong: "Nama brand / syarikat terlalu panjang (maksimum 80 aksara).",
  loginIdRequired: "ID login diperlukan.",
  loginIdFormat: "ID login mesti 4–20 aksara: A–Z, 0–9, - atau _.",
  loginIdReserved: "ID login ini tidak dibenarkan.",
  loginIdTaken: "ID login sudah digunakan.",
  phoneRequired: "No WhatsApp diperlukan.",
  phoneInvalid: "No WhatsApp tidak sah. Contoh: 0123456789",
  localOnly: "Pendaftaran ini untuk kedai TikTok Shop Malaysia (tempatan) sahaja.",
} as const;

/** The brand / company name as stored: one line, single spaces (it is shown in WhatsApp alerts). */
export function cleanCompany(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim();
}

export function companyProblem(company: string): string | null {
  if (!company) return BRAND_SIGNUP_MSG.companyRequired;
  if (company.length > COMPANY_MAX) return BRAND_SIGNUP_MSG.companyTooLong;
  return null;
}

/** Why a (normalised) login ID cannot be chosen, or null. Uniqueness is the route's job. */
export function loginIdProblem(id: string): string | null {
  if (!id) return BRAND_SIGNUP_MSG.loginIdRequired;
  if (!LOGIN_ID_RE.test(id)) return BRAND_SIGNUP_MSG.loginIdFormat;
  if (RESERVED_LOGIN_PREFIXES.some((p) => id.startsWith(p))) return BRAND_SIGNUP_MSG.loginIdReserved;
  return null;
}

/** A phone after normalisePhone: a Malaysian number, 60 + 8–10 digits. */
export function phoneProblem(phone: string): string | null {
  if (!phone) return BRAND_SIGNUP_MSG.phoneRequired;
  if (!/^60\d{8,10}$/.test(phone)) return BRAND_SIGNUP_MSG.phoneInvalid;
  return null;
}

/** WhatsApp to the admin numbers: a brand registered itself. Never carries a password. */
export function newBrandSignupMessage(opts: { name: string; loginId: string; phone: string }): string {
  return [
    "Notification NLAffliateArmy",
    "",
    "Pendaftaran Brand Baharu",
    "",
    `Nama: ${opts.name}`,
    `ID login: ${opts.loginId}`,
    `Phone: ${opts.phone || "-"}`,
    "Cara: daftar sendiri di website",
    "",
    "Sila semak di Admin Console → Menunggu kelulusan.",
  ].join("\n");
}
