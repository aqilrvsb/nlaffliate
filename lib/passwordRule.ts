import { normaliseStaffId } from "@/lib/staff";

/** Self-registration (every role) and /profile password minimums. */
export const SIGNUP_PASSWORD_MIN = 10;
export const PROFILE_PASSWORD_MIN = 8;

/**
 * Why `password` is not acceptable for the account `loginId`, or null.
 * Compared the way login IDs are (spaces dropped, upper-cased), so "mnl-012"
 * is refused for MNL-012.
 */
export function passwordProblem(password: string, loginId: string, min: number): string | null {
  const pw = String(password ?? "");
  if (pw.length < min) return `Password mesti sekurang-kurangnya ${min} aksara.`;
  const id = normaliseStaffId(loginId);
  if (id && normaliseStaffId(pw) === id) return "Password tidak boleh sama dengan ID login.";
  return null;
}
