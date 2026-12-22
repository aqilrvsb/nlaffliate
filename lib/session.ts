import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import db from "@/lib/db";

const secret = new TextEncoder().encode(
  process.env.JWT_SECRET || "dev-secret-change-me-please-32chars-min"
);

const COOKIE = "session";
/** Set by a leader to manage one of their marketers (see getSession). */
export const ACT_AS = "act_as";

export type SessionUser = {
  id: number;
  name: string;
  email: string;
  /** The login identity: MNL-/AFL-/ADMINNL/LMNL-/HQNL. */
  staff_id: string;
  role: "marketer" | "affiliate" | "admin" | "leader" | "director" | "brand";
  /** When a leader or admin is managing a marketer, who is really behind it. */
  impersonatorId?: number;
  impersonatorName?: string;
  impersonatorRole?: "leader" | "admin";
};

export async function createSession(user: SessionUser) {
  const token = await new SignJWT({ ...user })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(secret);

  cookies().set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
}

/**
 * A session cookie is a signed JWT that lives 7 days, so on its own it would
 * outlive a deactivation, a rejection or a pending registration. Each request
 * therefore re-checks the account (activated, and not pending/rejected admin
 * approval — lib/approval), cached per server instance for a minute so it is
 * at most one primary-key read per user per minute. A database error fails
 * OPEN (the signed cookie stands): a DB stall must never log everybody out.
 */
const ACCOUNT_TTL_MS = 60_000;
const accountOk = new Map<number, { ok: boolean; at: number }>();
async function accountUsable(id: number): Promise<boolean> {
  const hit = accountOk.get(id);
  if (hit && Date.now() - hit.at < ACCOUNT_TTL_MS) return hit.ok;
  try {
    const r = await db
      .prepare("SELECT activated, approval_status FROM users WHERE id = ?")
      .get<{ activated: boolean; approval_status: string | null }>(id);
    const ok = !!r && !!r.activated && r.approval_status !== "pending" && r.approval_status !== "rejected";
    accountOk.set(id, { ok, at: Date.now() });
    return ok;
  } catch {
    return true;
  }
}

/** The logged-in identity from the JWT, ignoring any "manage as" override. */
export async function getRealSession(): Promise<SessionUser | null> {
  const token = cookies().get(COOKIE)?.value;
  if (!token) return null;
  let id: number;
  try {
    const { payload } = await jwtVerify(token, secret);
    id = payload.id as number;
    if (!(await accountUsable(Number(id)))) return null;
    return {
      id: payload.id as number,
      name: payload.name as string,
      email: (payload.email as string) ?? "",
      staff_id: (payload.staff_id as string) ?? "",
      role: payload.role as SessionUser["role"],
    };
  } catch {
    return null;
  }
}

/**
 * The effective identity for this request.
 *
 * Normally the logged-in user. But a leader — or an admin — may be *managing*
 * a marketer (an `act_as` cookie): the whole app then runs as that marketer,
 * reads AND writes, so every tab and endpoint works with no special-casing. A
 * leader may only reach their own team; an admin may reach any marketer. The
 * permission is re-checked on every call, so a tampered cookie can never reach
 * a marketer the caller isn't allowed to manage.
 */
export async function getSession(): Promise<SessionUser | null> {
  const real = await getRealSession();
  if (!real) return null;

  const actAs = cookies().get(ACT_AS)?.value;
  const canManage = real.role === "leader" || real.role === "admin";
  if (actAs && canManage && /^\d+$/.test(actAs)) {
    const mid = Number(actAs);
    const m =
      real.role === "admin"
        ? await db
            .prepare("SELECT id, name, email, staff_id FROM users WHERE id = ? AND role = 'marketer'")
            .get<{ id: number; name: string; email: string | null; staff_id: string | null }>(mid)
        : await db
            .prepare("SELECT id, name, email, staff_id FROM users WHERE id = ? AND role = 'marketer' AND leader_id = ?")
            .get<{ id: number; name: string; email: string | null; staff_id: string | null }>(mid, real.id);
    if (m) {
      return {
        id: Number(m.id),
        name: m.name,
        email: m.email ?? "",
        staff_id: m.staff_id ?? "",
        role: "marketer",
        impersonatorId: real.id,
        impersonatorName: real.name,
        impersonatorRole: real.role as "leader" | "admin",
      };
    }
    // Stale/invalid override — fall through as the real user.
  }
  return real;
}

export function destroySession() {
  cookies().delete(COOKIE);
  cookies().delete(ACT_AS); // never carry a "manage as" override across logins
  cookies().delete("act_as_brand"); // nor an admin managing a brand (lib/brand.ts)
}
