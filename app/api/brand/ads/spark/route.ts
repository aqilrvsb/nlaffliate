import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { applySpark, sparkMeta, sparkPosts, unbindSpark } from "@/lib/adsSpark";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One call = up to 4 code × account pairs, each a read and a write (each waits up to ~20 s).
export const maxDuration = 180;

/**
 * Aset → Spark Ads (lib/adsSpark.ts). Brand login only (a marketer never sees Aset).
 *   GET                                         → ad accounts, write gate, limits
 *   GET ?view=posts&advertiser_id=&keyword=&page= → Siaran Dibenarkan (/tt_video/list/)
 *   POST { op: "apply", pairs: [{ i, code, advertiser_id }], original } → /tt_video/info/ + /tt_video/authorize/ per pair
 *   POST { op: "unbind", advertiser_id, item_id } → /tt_video/unbind/ (one post out of one ad account)
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get("view") === "posts")
      return NextResponse.json(await sparkPosts(ctx.brandUserId, String(sp.get("advertiser_id") ?? ""), String(sp.get("keyword") ?? ""), Number(sp.get("page") ?? 1)),
        { headers: { "Cache-Control": "no-store" } });
    return NextResponse.json(await sparkMeta(ctx.brandUserId), { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  try {
    if (b?.op === "apply") {
      const r = await applySpark(ctx.brandUserId, actor, b?.pairs, b?.original);
      return NextResponse.json({
        mode: r.gate.mode, demo: r.gate.demo,
        results: r.results.map((x) => ({ ...x, error: x.error ? serverText(x.error) : null })),
      });
    }
    if (b?.op === "unbind") {
      const r = await unbindSpark(ctx.brandUserId, actor, String(b?.advertiser_id ?? ""), b?.item_id);
      return NextResponse.json({ result: { ...r, message: r.message ? serverText(r.message) : null } }, { status: r.status === "error" ? 502 : 200 });
    }
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
