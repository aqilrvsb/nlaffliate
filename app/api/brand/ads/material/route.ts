import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { createMaterialJobs } from "@/lib/adsBatch";
import { materialJobs, materialMeta, materialSource, planMaterial } from "@/lib/adsMaterial";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A preview reads the source account (up to 4 video pages + identities).
export const maxDuration = 60;

/**
 * Aset → Salin Bahan (lib/adsMaterial.ts). Brand login only (a marketer never sees Aset).
 *   GET                                   → ad accounts, write gate, limits
 *   GET ?view=source&advertiser_id=        → what the source account has (videos, custom identities)
 *   GET ?view=jobs                         → Task History (Salin Bahan tasks only)
 *   POST { op: "preview", source, targets, content } → the plan (per target: videos to copy, reused, identities)
 *   POST { op: "start", … }                → the same plan as a batch task → { job }; the page then drives it
 *                                            through /api/brand/ads/tasks (run / retry / cancel), as Salin Iklan does.
 */
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const sp = new URL(req.url).searchParams;
  try {
    if (sp.get("view") === "source") {
      const s = await materialSource(ctx.brandUserId, String(sp.get("advertiser_id") ?? ""));
      return NextResponse.json({
        videos: s.videos.length, more: s.more, sample: s.videos.slice(0, 5).map((v) => v.name),
        identities: s.identities.map((x) => ({ name: x.name, avatar: x.avatar })),
      }, NO_STORE);
    }
    if (sp.get("view") === "jobs") return NextResponse.json({ jobs: await materialJobs(ctx.brandUserId) }, NO_STORE);
    return NextResponse.json(await materialMeta(ctx.brandUserId), NO_STORE);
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
    if (b?.op !== "preview" && b?.op !== "start") return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    const plan = await planMaterial(ctx.brandUserId, b);
    if (b.op === "preview")
      return NextResponse.json({
        source: plan.source, content: plan.content, items: plan.items, live: plan.config.live,
        videos: plan.src.videos.length, identities: plan.src.identities.map((x) => x.name), targets: plan.targets,
      });
    // Over 400 copies: several tasks of at most 400, queued in order (lib/adsBatch.ts createMaterialJobs).
    const jobs = await createMaterialJobs(ctx.brandUserId, actor, plan);
    return NextResponse.json({ job: jobs[0], jobs });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
