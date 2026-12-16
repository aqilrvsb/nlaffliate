import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** jsonb columns can arrive as JSON text: hand the client objects. */
const parsed = (v: unknown) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
};

/** The brand's ads-control audit log (newest first, 300): every write, rehearsal and blocked attempt. */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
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
        ORDER BY at DESC LIMIT 300`
    )
    .all<Record<string, unknown>>(ctx.brandUserId, platform, platform, object, object);
  const out = rows.map((r) => ({ ...r, before: parsed(r.before), after: parsed(r.after), warnings: parsed(r.warnings),
    request_body: parsed(r.request_body), verified: parsed(r.verified) }));
  return NextResponse.json({ rows: out }, { headers: { "Cache-Control": "no-store" } });
}
