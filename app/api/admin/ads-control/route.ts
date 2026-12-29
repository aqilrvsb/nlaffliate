import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { setSetting } from "@/lib/settings";
import { LIVE_ACTIONS, OWNER_OPENED, adsWriteMode, allBrandsLive, extraActions, killSwitchOn, liveBrands, testBrands } from "@/lib/adsWrite";

/** Server write settings shown in Admin → Kawalan Iklan (env, read-only here). */
const envInfo = () => ({
  mode: adsWriteMode(), live_brands: liveBrands(), all_live: allBrandsLive(), test_brands: testBrands(),
  open_actions: [...Object.entries(LIVE_ACTIONS).map(([key, label]) => ({ key, label })),
    ...Object.entries(OWNER_OPENED).map(([key, label]) => ({ key, label: `${label} (dibuka tanpa ujian live)` })),
    ...extraActions().map((key) => ({ key, label: "ADS_WRITE_EXTRA_ACTIONS" }))],
});

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** jsonb columns can arrive as JSON text: hand the client objects. */
const parsed = (v: unknown) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
};

async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

/** Admin → Kawalan Iklan: server mode, the kill switch, each brand's two switches, and every brand's audit log. */
export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const brands = await db
    .prepare(
      `SELECT u.id AS brand_user_id, u.name, u.staff_id,
              COALESCE(c.gmv_enabled, false) AS gmv_enabled, COALESCE(c.smart_enabled, false) AS smart_enabled,
              to_char(c.updated_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS updated_at,
              (SELECT ok FROM ads_scope_checks s WHERE s.brand_user_id = u.id AND s.endpoint = '/gmv_max/campaign/get/') AS gmv_scope_ok,
              (SELECT ok FROM ads_scope_checks s WHERE s.brand_user_id = u.id AND s.endpoint = '/smart_plus/campaign/get/') AS smart_scope_ok
         FROM users u
         JOIN tiktok_ads_connections a ON a.brand_user_id = u.id
         LEFT JOIN brand_ads_control c ON c.brand_user_id = u.id
        WHERE u.role = 'brand' ORDER BY u.name`
    )
    .all();
  const audit = await db
    .prepare(
      `SELECT a.id, to_char(a.at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at, u.name AS brand,
              a.actor_name, a.actor_role, a.platform, a.advertiser_id, a.object_id, a.object_name, a.action, a.before, a.after,
              a.mode, a.status, a.response_code, a.response_message, a.request_id
         FROM ads_write_audit a JOIN users u ON u.id = a.brand_user_id
        ORDER BY a.at DESC LIMIT 300`
    )
    .all<Record<string, unknown>>();
  const rows = audit.map((r) => ({ ...r, before: parsed(r.before), after: parsed(r.after) }));
  return NextResponse.json({ ...envInfo(), kill: await killSwitchOn(), brands, audit: rows });
}

export async function POST(req: Request) {
  const me = await admin();
  if (!me) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (typeof b?.kill !== "boolean") return NextResponse.json({ error: "Bad request." }, { status: 400 });
  await setSetting("ads_kill_switch", b.kill ? "on" : "off");
  return NextResponse.json({ ...envInfo(), kill: await killSwitchOn() });
}
