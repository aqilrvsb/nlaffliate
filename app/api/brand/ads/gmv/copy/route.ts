import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { writeGate } from "@/lib/adsWrite";
import { createCopyJob, planCopy, type CopyRoi } from "@/lib/adsBatch";
import { COPY_ROI_SET } from "@/lib/adsRules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const CID_RX = /^[\w-]{3,40}$/;

/**
 * GMV Max → Kempen → "Salin & Bina Semula" (Product campaigns), two human clicks:
 *   step "preview" — the source read fresh; the copy's settings, what cannot be copied, warnings.
 *   step "commit"  — a Copy Task (ads_batch_jobs kind "copy"): pause the source, then create the copy
 *                    (TikTok starts it active); if the create fails the source is turned back on.
 *                    The page runs it via POST /api/brand/ads/tasks { op: "run" }.
 * Body: { step, advertiser_id, campaign_id, new_name, protect_days (≥1, default 3), roas_bid? (the copy's ROI
 *         target, 0.1–100; blank = the source's) }.
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const adv = String(b?.advertiser_id ?? "");
  const cid = String(b?.campaign_id ?? "");
  if (!ADV_RX.test(adv) || !CID_RX.test(cid)) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const days = b?.protect_days == null || b?.protect_days === "" ? 3 : Number(b.protect_days);
  if (!Number.isInteger(days) || days < 1 || days > 365) return NextResponse.json({ error: t("Hari perlindungan mesti nombor bulat 1 atau lebih.") }, { status: 400 });
  let roi: CopyRoi = { mode: "same" };
  if (b?.roas_bid != null && b?.roas_bid !== "") {
    const r = Number(b.roas_bid);
    if (!Number.isFinite(r) || r < COPY_ROI_SET[0] || r > COPY_ROI_SET[1]) return NextResponse.json({ error: t("ROI target salinan mesti 0.1–100.") }, { status: 400 });
    roi = { mode: "set", value: r };
  }
  const bid = ctx.brandUserId;
  const gate = await writeGate(bid, "gmv_max", "gmv_max:campaign:copy");

  let plan;
  try {
    plan = await planCopy(bid, adv, cid, String(b?.new_name ?? ""), roi);
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  if (b?.step !== "commit") {
    return NextResponse.json({
      source: plan.source, after: plan.after, warnings: plan.warnings.map((w) => serverText(w)), not_copied: plan.notCopied.map((w) => serverText(w)), gate,
    });
  }
  if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Kawalan iklan dikunci") }, { status: 403 });
  const jobId = await createCopyJob(bid, { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role }, adv, plan, days);
  return NextResponse.json({ job_id: jobId, mode: gate.mode });
}
