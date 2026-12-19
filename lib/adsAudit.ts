import db from "@/lib/db";
import { adsWriteModeFor } from "@/lib/adsWrite";
import { getRealSession } from "@/lib/session";

/**
 * App-side changes in the ads audit log (WP-21): TikTok connect / reconnect / disconnect, rule save / toggle /
 * delete / import and webhook changes. They sit next to the ad writes of lib/adsWrite.ts in "Sejarah perubahan"
 * (same table, status "ok", no TikTok request). Rows are never deleted by the app — the log keeps at least 1 year.
 *
 * Platform "all" = a change that touches both GMV Max and Smart+ (the TikTok login, the rule webhook).
 * Secrets are never logged: a webhook is kept as channel + masked host, a token not at all.
 */
export type AuditWho = { id: number | null; name: string | null; role: string | null };
export type AuditPlatform = "gmv_max" | "smart_plus" | "all";

/** Who did it: the real logged-in user (an admin managing the brand is logged as "admin"). */
export async function auditWho(ctx: { viaAdmin?: boolean } | null): Promise<AuditWho> {
  const me = await getRealSession().catch(() => null);
  return { id: me?.id ?? null, name: me?.name ?? null, role: ctx?.viaAdmin ? "admin" : me?.role ?? null };
}

export async function logAppEvent(bid: number, who: AuditWho, e: {
  platform: AuditPlatform; action: string; object_type?: string | null; object_id?: string | number | null; object_name?: string | null;
  advertiser_id?: string | null; before?: unknown; after?: unknown;
}): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO ads_write_audit (brand_user_id, actor_user_id, actor_name, actor_role, platform, advertiser_id, object_type, object_id, object_name,
            action, before, after, mode, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?, 'ok')`
      )
      .run(bid, who.id, who.name, who.role, e.platform, e.advertiser_id ?? null, e.object_type ?? null,
        e.object_id != null ? String(e.object_id) : null, e.object_name ?? null, e.action,
        JSON.stringify(e.before ?? null), JSON.stringify(e.after ?? null), adsWriteModeFor(bid));
  } catch (err) {
    // The change itself already happened: a lost log line must never turn it into an error.
    console.error("[adsAudit] log failed", e.action, String((err as Error)?.message ?? err).slice(0, 200));
  }
}

/** A rule row as logged: its name and on/off state (the full rule stays in ads_rules). */
export const ruleSnap = (r: { name?: string | null; enabled?: boolean | null } | null | undefined) =>
  r ? { name: r.name ?? null, enabled: r.enabled ?? null } : null;
