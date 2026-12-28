import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { parseJson } from "@/lib/mcpTokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Admin → Log MCP: how brands use their AI connection (brand_mcp_calls), to see what they ask for and which
 * requests no tool covers yet. Read only, admins only.
 *   GET ?days=30&brand=<id>  → per-brand summary, tools, missing capabilities, recent calls (≤200)
 * "Missing" = report_missing_capability calls + calls to a tool that does not exist.
 */
export async function GET(req: Request) {
  const u = await getRealSession();
  if (!u || u.role !== "admin") return NextResponse.json({ error: "Admin sahaja." }, { status: 403 });
  const q = new URL(req.url).searchParams;
  const days = Math.min(180, Math.max(1, Math.round(Number(q.get("days") ?? 30)) || 30));
  const brand = /^\d{1,10}$/.test(q.get("brand") ?? "") ? Number(q.get("brand")) : null;
  const cond = "c.created_at > now() - make_interval(days => ?)" + (brand ? " AND c.brand_user_id = ?" : "");
  const p = brand ? [days, brand] : [days];
  // Sequential on purpose: the DB pool is small (lib/db.ts).
  const brands = await db
    .prepare(
      `SELECT c.brand_user_id AS id, u.staff_id, COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE NOT c.ok)::int AS failed,
              COUNT(DISTINCT c.tool)::int AS tools, COUNT(*) FILTER (WHERE c.user_request IS NOT NULL)::int AS with_request,
              MAX(c.created_at)::text AS last_at
         FROM brand_mcp_calls c JOIN users u ON u.id = c.brand_user_id
        WHERE ${cond} GROUP BY 1, 2 ORDER BY calls DESC`
    )
    .all<any>(...p);
  const tools = await db
    .prepare(
      `SELECT c.tool, COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE NOT c.ok)::int AS failed,
              ROUND(AVG(c.ms))::int AS avg_ms, COUNT(DISTINCT c.brand_user_id)::int AS brands
         FROM brand_mcp_calls c WHERE ${cond} GROUP BY 1 ORDER BY calls DESC`
    )
    .all<any>(...p);
  const missing = await db
    .prepare(
      `SELECT c.id, c.created_at::text AS created_at, u.staff_id, c.tool, c.user_request, c.args, c.error
         FROM brand_mcp_calls c JOIN users u ON u.id = c.brand_user_id
        WHERE ${cond} AND (c.tool = 'report_missing_capability' OR c.error = 'unknown tool')
        ORDER BY c.created_at DESC LIMIT 100`
    )
    .all<any>(...p);
  const recent = await db
    .prepare(
      `SELECT c.id, c.created_at::text AS created_at, u.staff_id, k.name AS key_name, c.tool, c.ok, c.error, c.user_request,
              c.args, c.result_rows, c.result_bytes, c.ms, c.client
         FROM brand_mcp_calls c JOIN users u ON u.id = c.brand_user_id JOIN brand_mcp_tokens k ON k.id = c.token_id
        WHERE ${cond} ORDER BY c.created_at DESC LIMIT 200`
    )
    .all<any>(...p);
  const fix = (r: any) => ({ ...r, id: Number(r.id), ...(r.args !== undefined ? { args: parseJson(r.args) } : {}) });
  return NextResponse.json(
    { days, brand, brands: brands.map((b) => ({ ...b, id: Number(b.id) })), tools, missing: missing.map(fix), recent: recent.map(fix) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
