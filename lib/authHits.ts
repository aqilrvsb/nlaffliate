import db from "@/lib/db";

/**
 * Small rate limiter for the public sign-up routes (table auth_hits).
 * A hit is recorded only when an account is actually created, so a form that
 * fails validation never counts against a real person.
 */

export type HitRule = { key: string; max: number; windowSec: number };

export const SIGNUP_LIMIT_MSG = "Terlalu banyak pendaftaran dari sambungan ini. Sila cuba lagi kemudian.";

/** The caller's IP as Vercel reports it ("unknown" when absent). */
export function clientIp(req: Request): string {
  const xf = req.headers.get("x-forwarded-for") || "";
  return (xf.split(",")[0] || req.headers.get("x-real-ip") || "unknown").trim().slice(0, 64);
}

/** The sign-up rules for one request: per IP (hour + day) and per phone (day). */
export function signupRules(ip: string, phone: string): HitRule[] {
  const rules: HitRule[] = [
    { key: `signup:ip:${ip}`, max: 5, windowSec: 3600 },
    { key: `signup:ip:${ip}`, max: 20, windowSec: 86400 },
  ];
  if (phone) rules.push({ key: `signup:phone:${phone}`, max: 1, windowSec: 86400 });
  return rules;
}

/** True when any rule is already at its limit. */
export async function overLimit(rules: HitRule[]): Promise<boolean> {
  for (const r of rules) {
    const row = await db
      .prepare(`SELECT COUNT(*)::int AS n FROM auth_hits WHERE key = ? AND at > now() - (?::int * interval '1 second')`)
      .get<{ n: number }>(r.key, r.windowSec);
    if ((row?.n ?? 0) >= r.max) return true;
  }
  return false;
}

/** Record one hit per distinct key, and drop hits older than two days. */
export async function recordHits(rules: HitRule[]): Promise<void> {
  const keys = [...new Set(rules.map((r) => r.key))];
  for (const k of keys) await db.prepare("INSERT INTO auth_hits (key) VALUES (?)").run(k);
  await db.prepare("DELETE FROM auth_hits WHERE at < now() - interval '2 days'").run();
}
