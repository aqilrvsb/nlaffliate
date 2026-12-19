import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT, serverText } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * In-app notifications (bell): Auto Rules "Send group notification", ROI-protection skips, pending approvals.
 *   GET            unread count + the latest 20
 *   POST { op: "read", ids? }   mark read (all when no ids)
 */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx || ctx.viaMarketer) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const rows = await db
    .prepare(
      `SELECT id, kind, title, body, params, link, created_at::text AS created_at, read_at IS NOT NULL AS read
         FROM brand_notifications WHERE brand_user_id = ? ORDER BY created_at DESC LIMIT 20`
    )
    .all<any>(ctx.brandUserId);
  const unread = await db
    .prepare("SELECT COUNT(*)::int AS n FROM brand_notifications WHERE brand_user_id = ? AND read_at IS NULL")
    .get<{ n: number }>(ctx.brandUserId);
  return NextResponse.json(
    { unread: Number(unread?.n ?? 0), items: rows.map((r) => {
      // Task alerts carry the job's kind name (k) and test marker (u) in BM: translate them too.
      const p: Record<string, string | number | null> = { ...(r.params ?? {}) };
      if (String(r.kind).startsWith("task_") || r.kind === "copy_rebuild_failed")
        for (const key of ["k", "u"]) if (typeof p[key] === "string" && p[key]) p[key] = key === "u" ? ` (${t("ujian")})` : t(p[key] as string);
      return { ...r, id: Number(r.id), title: t(r.title, p), body: r.body ? (serverText(t(r.body, p)) ?? r.body) : null };
    }) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx || ctx.viaMarketer) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const ids = (Array.isArray(b?.ids) ? b.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0);
  if (ids.length)
    await db.prepare("UPDATE brand_notifications SET read_at = now() WHERE brand_user_id = ? AND id = ANY(?::bigint[]) AND read_at IS NULL").run(ctx.brandUserId, ids);
  else await db.prepare("UPDATE brand_notifications SET read_at = now() WHERE brand_user_id = ? AND read_at IS NULL").run(ctx.brandUserId);
  return NextResponse.json({ ok: true });
}
