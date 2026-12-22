import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import db from "@/lib/db";
import { normaliseStaffId } from "@/lib/staff";
import { normalisePhone } from "@/lib/whatsapp";
import { sendAccountWa } from "@/lib/waAccount";
import { notifyAdmins } from "@/lib/waOutbox";
import { phoneClash, phoneClashError } from "@/lib/accounts";
import { registeredPendingWa } from "@/lib/approval";
import { passwordProblem, SIGNUP_PASSWORD_MIN } from "@/lib/passwordRule";
import { clientIp, overLimit, recordHits, signupRules, SIGNUP_LIMIT_MSG } from "@/lib/authHits";
import {
  BRAND_SIGNUP_MSG, cleanCompany, companyProblem, loginIdProblem, newBrandSignupMessage, phoneProblem,
} from "@/lib/brandSignup";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * Self-registration of a brand (public /registerbrand page) — local TikTok Shop
 * Malaysia stores only.
 *
 * Unlike the admin-provisioned BRD-### logins (api/admin/create-brand), the
 * brand chooses its own login ID and password. The account is created PENDING
 * (lib/approval.ts) and deactivated: it cannot log in until an admin approves
 * it. No catalogue brand, no Switch Brand group, no marketer grant and no
 * WhatsApp report are set up here — the dashboard falls back to the login's
 * own name (lib/brand.ts brandCatalogue).
 *
 * The password is never echoed, logged or sent anywhere.
 */
export async function POST(req: Request) {
  const raw = await req.json().catch(() => null);
  const body: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};

  // Honeypot: a hidden field people never see. Filled = a bot; create nothing.
  if (String(body.website ?? "").trim()) return fail(BRAND_SIGNUP_MSG.generic, 400);

  const company = cleanCompany(body.company);
  const loginId = normaliseStaffId(typeof body.login_id === "string" ? body.login_id : "");
  const password = typeof body.password === "string" ? body.password : "";
  const phone = normalisePhone(body.phone == null ? "" : String(body.phone));

  const problem =
    companyProblem(company) ??
    loginIdProblem(loginId) ??
    passwordProblem(password, loginId, SIGNUP_PASSWORD_MIN) ??
    phoneProblem(phone);
  if (problem) return fail(problem, 400);
  if (body.local_shop !== true) return fail(BRAND_SIGNUP_MSG.localOnly, 400);

  // Per IP and per phone; a hit is recorded only once an account exists.
  const rules = signupRules(clientIp(req), phone);
  if (await overLimit(rules)) return fail(SIGNUP_LIMIT_MSG, 429);

  const taken = await db
    .prepare("SELECT 1 AS x FROM users WHERE upper(staff_id) = ?")
    .get<{ x: number }>(loginId);
  if (taken) return fail(BRAND_SIGNUP_MSG.loginIdTaken, 409);

  // One phone = one account (lib/accounts), whatever the role.
  const clash = await phoneClash(phone);
  if (clash) return fail(phoneClashError(clash), 409);

  const hash = await bcrypt.hash(password, 10);
  let newId: number | null = null;
  try {
    const info = await db
      .prepare(
        `INSERT INTO users (name, phone, password_hash, role, staff_id, activated,
                            signup_source, approval_status, brand_demo, brand_group, leader_id)
         VALUES (?, ?, ?, 'brand', ?, false, 'self', 'pending', false, NULL, NULL) RETURNING id`
      )
      .run(company, phone, hash, loginId);
    newId = info.lastInsertRowid;
  } catch (e: any) {
    // Two sign-ups racing for the same ID: users_staff_id_key decides.
    if (String(e?.code) === "23505") return fail(BRAND_SIGNUP_MSG.loginIdTaken, 409);
    throw e;
  }

  // Everything below is best-effort: the account exists and must never be undone.
  try {
    await recordHits(rules);
  } catch (e: any) {
    console.error("register-brand: recordHits failed:", e?.message || e);
  }
  // The registrant (immediate: they just acted) and HQ side by side, so two 30 s gateway
  // timeouts can never stack past the route budget. Neither throws (lib/waOutbox).
  const [wa] = await Promise.all([
    sendAccountWa(phone, registeredPendingWa({ name: company, loginId }), { kind: "signup", refUserId: newId }),
    notifyAdmins(newBrandSignupMessage({ name: company, loginId, phone })),
  ]);

  return NextResponse.json({ ok: true, login_id: loginId, pending: true, notified: wa.ok, wa_status: wa.status });
}
