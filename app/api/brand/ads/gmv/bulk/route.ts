import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { writeGate } from "@/lib/adsWrite";
import { MAX_BULK, createBulkJob, parseBulkOp, previewBulk } from "@/lib/adsBatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const CID_RX = /^[\w-]{3,40}$/;

/**
 * GMV Max → Kempen: the bulk bar (Enable / Pause / Delete / Budget / ROAS target), two human clicks:
 *   step "preview" — every campaign planned fresh with all guards: before → after, warnings, or why it is skipped.
 *   step "commit"  — creates one batch job (ads_batch_jobs, kind "bulk"); the page then runs it item by item
 *                    (POST /api/brand/ads/tasks { op: "run" }), each item through lib/adsWrite.ts.
 * Body: { step, advertiser_id, campaign_ids: string[], op, confirm? }. Delete needs confirm = "PADAM" / "DELETE".
 * Brand and admin only (a marketer uses the single-campaign actions).
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const adv = String(b?.advertiser_id ?? "");
  const cids: string[] = Array.isArray(b?.campaign_ids) ? [...new Set<string>(b.campaign_ids.map((x: unknown) => String(x)))] : [];
  const op = parseBulkOp(b?.op);
  if (!ADV_RX.test(adv) || !op || !cids.length || cids.some((c) => !CID_RX.test(c)))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  if (cids.length > MAX_BULK) return NextResponse.json({ error: t("Maksimum {n} kempen sekali gus.", { n: MAX_BULK }) }, { status: 400 });
  const bid = ctx.brandUserId;
  const gate = await writeGate(bid, "gmv_max", `gmv_max:campaign:${op.kind === "budget" || op.kind === "roas" ? "budget_roi" : op.kind}`);

  if (b?.step !== "commit") {
    const rows = await previewBulk(bid, adv, cids, op);
    return NextResponse.json({
      rows: rows.map((r) => ({ ...r, warnings: r.warnings.map((w) => serverText(w)), error: serverText(r.error) })),
      gate,
    });
  }

  if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Kawalan iklan dikunci") }, { status: 403 });
  if (op.kind === "delete" && !["PADAM", "DELETE"].includes(String(b?.confirm ?? "").trim().toUpperCase()))
    return NextResponse.json({ error: t("Taip PADAM untuk mengesahkan padam.") }, { status: 400 });
  // Names for the task list (our synced rows; no TikTok call). The item re-plans when it runs.
  const names = await db
    .prepare(
      `SELECT DISTINCT ON (campaign_id) campaign_id, campaign_name FROM tiktok_gmv_campaign_daily
        WHERE brand_user_id = ? AND advertiser_id = ? AND campaign_id = ANY(?::text[]) ORDER BY campaign_id, stat_date DESC`
    )
    .all<{ campaign_id: string; campaign_name: string | null }>(bid, adv, `{${cids.join(",")}}`);
  const nm = new Map(names.map((n) => [n.campaign_id, n.campaign_name]));
  const keep = Array.isArray(b?.keep) ? new Set<string>(b.keep.map(String)) : null;
  const items = cids.filter((c) => !keep || keep.has(c)).map((c) => ({ campaign_id: c, name: nm.get(c) ?? null }));
  if (!items.length) return NextResponse.json({ error: t("Tiada kempen untuk diubah.") }, { status: 400 });
  const title = op.kind === "status" ? (op.value === "ENABLE" ? "Hidupkan kempen" : "Henti sementara kempen")
    : op.kind === "delete" ? "Padam kempen" : op.kind === "budget" ? "Bajet" : "Sasaran ROAS";
  const jobId = await createBulkJob(bid, { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role }, adv, items, op, title);
  return NextResponse.json({ job_id: jobId, mode: gate.mode });
}
