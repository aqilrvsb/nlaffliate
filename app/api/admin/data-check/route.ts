import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { openAlertCount } from "@/lib/syncHealth";
import { limitAlerts } from "@/lib/apiUsage";
import { openIncidentCount } from "@/lib/dbHealth";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

/**
 * Admin → Semakan Data. ?count=1: only the sidebar badge (open sync alerts + red spend rows in the
 * last 8 days). Otherwise the sync health per brand × source × job (lib/syncHealth.ts) with the
 * alerts of the last 30 days, and the spend check rows (lib/spendRecon.ts) of the last 30 days,
 * red first, plus each brand's last run. Admin only; brands never see this.
 */
export async function GET(req: Request) {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const url = new URL(req.url);
  const badSpend = await db
    .prepare(
      `SELECT COUNT(*)::int AS n FROM tiktok_spend_recon
        WHERE status = 'bad' AND stat_date >= (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 8`
    )
    .get<{ n: number }>();
  const alertsOpen = await openAlertCount();
  // Kesihatan sistem: incidents needing a look, not cleared (lib/dbHealth.ts).
  const incidents = await openIncidentCount();
  const count = (badSpend?.n ?? 0) + alertsOpen + incidents;
  if (url.searchParams.get("count") === "1") return NextResponse.json({ count, alerts: alertsOpen, spend: badSpend?.n ?? 0, incidents });

  const health = await db
    .prepare(
      `WITH k AS (
         SELECT brand_user_id, source, job FROM sync_health
         UNION SELECT brand_user_id, source, job FROM sync_alerts WHERE resolved_at IS NULL)
       SELECT k.brand_user_id, u.name AS brand, u.staff_id, k.source, k.job,
              to_char(h.last_ok_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS last_ok,
              to_char(h.last_run_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS last_run,
              to_char(h.last_fail_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS last_fail,
              COALESCE(h.consec_fails, 0) AS consec_fails, COALESCE(h.partial, false) AS partial,
              h.last_kind, h.last_code, h.last_error,
              (SELECT json_agg(json_build_object('kind', a.kind, 'detail', a.detail,
                        'opened', to_char(a.opened_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI')) ORDER BY a.opened_at)
                 FROM sync_alerts a
                WHERE a.resolved_at IS NULL AND a.brand_user_id = k.brand_user_id AND a.source = k.source AND a.job = k.job) AS alerts
         FROM k JOIN users u ON u.id = k.brand_user_id
         LEFT JOIN sync_health h ON h.brand_user_id = k.brand_user_id AND h.source = k.source AND h.job = k.job
        ORDER BY u.name, k.source, k.job`
    )
    .all();
  const alertLog = await db
    .prepare(
      `SELECT a.id, a.brand_user_id, u.name AS brand, a.source, a.job, a.kind, a.detail,
              to_char(a.opened_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS opened,
              to_char(a.resolved_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS resolved
         FROM sync_alerts a JOIN users u ON u.id = a.brand_user_id
        WHERE a.resolved_at IS NULL OR a.opened_at > now() - interval '30 days'
        ORDER BY a.resolved_at IS NULL DESC, a.opened_at DESC
        LIMIT 300`
    )
    .all();

  const rows = await db
    .prepare(
      `SELECT r.brand_user_id, u.name AS brand, u.staff_id, r.advertiser_id,
              (SELECT l.advertiser_name FROM tiktok_ads_links l
                WHERE l.brand_user_id = r.brand_user_id AND l.advertiser_id = r.advertiser_id LIMIT 1) AS advertiser_name,
              to_char(r.stat_date, 'YYYY-MM-DD') AS stat_date, r.kind, r.ours::float8 AS ours, r.tiktok::float8 AS tiktok,
              r.diff::float8 AS diff, r.pct::float8 AS pct, r.status, r.detail,
              to_char(r.checked_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS checked_at
         FROM tiktok_spend_recon r JOIN users u ON u.id = r.brand_user_id
        WHERE r.checked_at > now() - interval '30 days'
        ORDER BY CASE r.status WHEN 'bad' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, r.stat_date DESC, u.name, r.kind, r.advertiser_id
        LIMIT 3000`
    )
    .all();
  const runs = await db
    .prepare(
      `SELECT r.brand_user_id, u.name AS brand, to_char(r.last_run_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS last_run_at,
              r.error
         FROM tiktok_recon_runs r JOIN users u ON u.id = r.brand_user_id ORDER BY u.name`
    )
    .all();
  const apiAlerts = await limitAlerts();
  return NextResponse.json({ count, alerts: alertsOpen, spend: badSpend?.n ?? 0, rows, runs, health, alertLog, apiAlerts });
}
