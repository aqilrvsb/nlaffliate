import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** jsonb columns can arrive as JSON text: hand the client objects. */
const parsed = (v: unknown) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
};

/** The brand's ads-control audit log (newest first, 300): every write, rehearsal and blocked attempt;
 *  plus (GMV Max) the changes TikTok's change log saw made outside this app (newest 200). */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const url = new URL(req.url);
  const platform = url.searchParams.get("platform");
  const object = url.searchParams.get("object");
  const rows = await db
    .prepare(
      `SELECT id, to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at, actor_name, actor_role, platform,
              advertiser_id, object_type, object_id, object_name, action, before, after, warnings, request_path, request_body,
              mode, status, response_code, response_message, request_id, verified
         FROM ads_write_audit
        WHERE brand_user_id = ? AND (?::text IS NULL OR platform = ?::text) AND (?::text IS NULL OR object_id = ?::text)
          AND (NOT ?::boolean OR object_type IS DISTINCT FROM 'access')
        ORDER BY at DESC LIMIT 300`
    )
    // A granted marketer sees ad actions only — not who else has access or the guardrail changes.
    .all<Record<string, unknown>>(ctx.brandUserId, platform, platform, object, object, !!ctx.viaMarketer);
  const out = rows.map((r) => ({ ...r, before: parsed(r.before), after: parsed(r.after), warnings: parsed(r.warnings),
    request_body: parsed(r.request_body), verified: parsed(r.verified) }));
  // GMV Max: changes made outside this app, from TikTok's change log (lib/adsChangelog.ts).
  const external = platform === "gmv_max" || platform == null
    ? await db
        .prepare(
          `SELECT c.id, to_char(c.at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at, c.at_local, c.advertiser_id,
                  c.object_type, c.object_id, c.campaign_id, c.section, c.operator, c.source, c.action, c.field, c.before, c.after, c.kind,
                  (SELECT d.campaign_name FROM tiktok_gmv_campaign_daily d
                    WHERE d.brand_user_id = c.brand_user_id AND d.campaign_id = c.campaign_id ORDER BY d.stat_date DESC LIMIT 1) AS campaign_name
             FROM ads_tt_changelog c
            WHERE c.brand_user_id = ? AND NOT c.ours AND (?::text IS NULL OR c.campaign_id = ?::text)
            ORDER BY c.at DESC LIMIT 200`
        )
        .all<Record<string, unknown>>(ctx.brandUserId, object, object)
    : [];
  return NextResponse.json({ rows: out, external }, { headers: { "Cache-Control": "no-store" } });
}
