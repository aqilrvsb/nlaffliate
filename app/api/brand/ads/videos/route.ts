import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { deleteVideo, finishUpload, listVideos, pushLog, pushVideos, signUpload, updateVideo } from "@/lib/adsVideos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A push is up to 10 TikTok uploads one after another (each waits up to ~25 s).
export const maxDuration = 300;

/**
 * Aset → Pustaka Video (lib/adsVideos.ts). Brand login only (a marketer never sees Aset).
 *   GET                      → videos (with 1 h player URLs), usage + limits, ad accounts, write gate
 *   GET ?part=pushes         → Push Log
 *   POST { op: "sign", name, size, mime }                 → one-time signed upload URL (the browser PUTs the file to Storage)
 *   POST { op: "finish", path, name, mime, width, height, duration } → the row (size read from Storage)
 *   POST { op: "update", id, name? | labels? | status? }  /  { op: "delete", id }
 *   POST { op: "push", video_ids, advertiser_ids }        → POST /file/video/ad/upload/ per pair via lib/adsWrite.ts
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    if (new URL(req.url).searchParams.get("part") === "pushes")
      return NextResponse.json({ pushes: (await pushLog(ctx.brandUserId)).map((p) => ({ ...p, error: p.error ? serverText(p.error) : null })) },
        { headers: { "Cache-Control": "no-store" } });
    return NextResponse.json(await listVideos(ctx.brandUserId), { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const bid = ctx.brandUserId;
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  const id = Number(b?.id);
  try {
    switch (b?.op) {
      case "sign":
        return NextResponse.json(await signUpload(bid, { name: b?.name, size: b?.size, mime: b?.mime }));
      case "finish":
        return NextResponse.json({ ok: true, id: await finishUpload(bid, actor, b ?? {}) });
      case "update":
        if (!Number.isInteger(id) || id <= 0) break;
        await updateVideo(bid, id, { name: b?.name, labels: b?.labels, status: b?.status });
        return NextResponse.json({ ok: true });
      case "delete":
        if (!Number.isInteger(id) || id <= 0) break;
        await deleteVideo(bid, id);
        return NextResponse.json({ ok: true });
      case "push": {
        const r = await pushVideos(bid, actor, b?.video_ids, b?.advertiser_ids);
        return NextResponse.json({
          mode: r.gate.mode, demo: r.gate.demo,
          results: r.results.map((x) => ({ ...x, error: x.error ? serverText(x.error) : null })),
        });
      }
    }
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
