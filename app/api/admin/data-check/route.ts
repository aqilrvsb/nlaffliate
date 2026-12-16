import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

/**
 * Admin → Semakan Data. ?count=1: only the sidebar badge (red spend rows in the last 8 days).
 * Otherwise the spend check rows (lib/spendRecon.ts) of the last 30 days, red first, plus each
 * brand's last run. Admin only; brands never see this.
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
  if (url.searchParams.get("count") === "1") return NextResponse.json({ count: badSpend?.n ?? 0 });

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
  return NextResponse.json({ count: badSpend?.n ?? 0, rows, runs });
}
