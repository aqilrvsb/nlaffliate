import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { serverT, serverText } from "@/lib/i18nServer";
import { TikTokError } from "@/lib/tiktokAds";
import { PRE_MAX, cleanMaterials, createTask, listTasks, preContext, refreshTask } from "@/lib/adsPreReview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Aset → Pra-semak Kreatif (lib/adsPreReview.ts).
 *   GET  ?advertiser_id                 → this ad account's recent pre-review tasks (each still-processing task read again)
 *   POST { advertiser_id, materials, is_ecommerce } → a new TikTok pre-review task (Malaysia)
 * Nothing in the ad account changes; reads and the check run only on a person's click.
 */
const tiktokErr = (e: any) => ({
  code: e instanceof TikTokError ? e.code : null, message: String(e?.message || e).slice(0, 300),
  request_id: e instanceof TikTokError ? e.requestId ?? null : null,
});

async function ctxOf(bid: number, adv: string) {
  try {
    return { c: await preContext(bid, adv) };
  } catch (e: any) {
    return { err: serverText(String(e?.message || e)) };
  }
}

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const adv = new URL(req.url).searchParams.get("advertiser_id") ?? "";
  const { c, err } = await ctxOf(bid, adv);
  if (err) return NextResponse.json({ error: err }, { status: 403 });
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  let tasks = await listTasks(bid, adv);
  // Read again only the still-processing ones (≤5 per open, ~5 minutes per task at TikTok).
  const open = tasks.filter((x) => x.status === "processing").slice(0, 5);
  if (open.length) {
    const fresh = new Map<string, Awaited<ReturnType<typeof refreshTask>>>();
    for (const x of open) fresh.set(x.task_id, await refreshTask(bid, c, x.task_id));
    tasks = tasks.map((x) => fresh.get(x.task_id) ?? x);
  }
  return NextResponse.json({ tasks: tasks.map(({ raw: _raw, ...x }) => x), max: PRE_MAX, demo: c.demo });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const bid = ctx.brandUserId;
  const adv = String(b?.advertiser_id ?? "");
  const { c, err } = await ctxOf(bid, adv);
  if (err) return NextResponse.json({ error: err }, { status: 403 });
  if (!c) return NextResponse.json({ error: t("Akaun iklan tidak dijumpai untuk brand ini.") }, { status: 404 });
  let materials;
  try {
    materials = cleanMaterials(b?.materials);
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  try {
    const task = await createTask(bid, c, materials, b?.is_ecommerce === true);
    return NextResponse.json({ task });
  } catch (e: any) {
    const tiktok = tiktokErr(e);
    console.error("[prereview POST]", adv, JSON.stringify(tiktok));
    return NextResponse.json({ error: e instanceof TikTokError ? t("TikTok menolak permintaan semakan.") : serverText(String(e?.message || e)), tiktok }, { status: 502 });
  }
}
