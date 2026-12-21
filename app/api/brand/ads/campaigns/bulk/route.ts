import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { writeGate } from "@/lib/adsWrite";
import { MAX_BULK, createAdsBulkJob, parseBulkOp, previewAdsBulk, type AdsBulkItem } from "@/lib/adsBatch";
import { getConn, smartAccounts } from "@/lib/adsSmart";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
const CID_RX = /^[\w-]{3,40}$/;

/**
 * Ads → Campaigns: the bulk bar (Enable / Pause / Budget) over Manual and Smart+ campaigns of the chosen accounts.
 *   step "preview" — every campaign planned fresh with all guards: before → after, warnings, or why it is skipped.
 *   step "commit"  — one batch job (ads_batch_jobs, platform smart_plus, kind "bulk"); the page then runs it item by
 *                    item (POST /api/brand/ads/tasks { op: "run" }), each through lib/adsWrite.ts. Undo = "Buat asal batch".
 * Body: { step, items: [{ advertiser_id, campaign_id, ctype: MANUAL|SMART }], op, keep?: campaign_ids }.
 * Brand and admin only (a marketer uses the single-campaign actions).
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const op = parseBulkOp(b?.op);
  const raw: any[] = Array.isArray(b?.items) ? b.items : [];
  const seen = new Set<string>();
  const items: AdsBulkItem[] = [];
  for (const x of raw) {
    const it = { advertiser_id: String(x?.advertiser_id ?? ""), campaign_id: String(x?.campaign_id ?? ""), ctype: x?.ctype === "MANUAL" ? "MANUAL" as const : x?.ctype === "SMART" ? "SMART" as const : null };
    if (!ADV_RX.test(it.advertiser_id) || !CID_RX.test(it.campaign_id) || !it.ctype)
      return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    const k = `${it.advertiser_id}:${it.campaign_id}`;
    if (!seen.has(k)) { seen.add(k); items.push(it as AdsBulkItem); }
  }
  if (!op || !items.length || (op.kind !== "status" && op.kind !== "budget"))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  if (items.length > MAX_BULK) return NextResponse.json({ error: t("Maksimum {n} kempen sekali gus.", { n: MAX_BULK }) }, { status: 400 });
  const bid = ctx.brandUserId;
  const conn = await getConn(bid);
  const owned = new Set((conn ? await smartAccounts(bid, !!conn.demo) : []).map((a) => a.advertiser_id));
  if (items.some((i) => !owned.has(i.advertiser_id)))
    return NextResponse.json({ error: t("Akaun iklan ini bukan milik brand ini.") }, { status: 403 });
  const gate = await writeGate(bid, "smart_plus", `ttam:campaign:${op.kind}`);

  if (b?.step !== "commit") {
    const rows = await previewAdsBulk(bid, items, op);
    return NextResponse.json({
      rows: rows.map((r) => ({ ...r, warnings: r.warnings.map((w) => serverText(w)), error: serverText(r.error) })),
      gate,
    });
  }

  if (!gate.allowed) return NextResponse.json({ error: gate.reason ? t(gate.reason) : t("Kawalan iklan dikunci") }, { status: 403 });
  // The rows the preview could plan and the person kept (no TikTok read here: each item re-plans fresh when it runs).
  // names = the preview's campaign names, for the task list only (the audit row takes the name TikTok returns).
  const keep = Array.isArray(b?.keep) ? new Set<string>(b.keep.map(String)) : null;
  const names: Record<string, unknown> = b?.names && typeof b.names === "object" ? b.names : {};
  const go = items.filter((r) => !keep || keep.has(r.campaign_id))
    .map((r) => ({ ...r, name: typeof names[r.campaign_id] === "string" ? String(names[r.campaign_id]).slice(0, 200) : null }));
  if (!go.length) return NextResponse.json({ error: t("Tiada kempen untuk diubah.") }, { status: 400 });
  const title = op.kind === "status" ? (op.value === "ENABLE" ? "Hidupkan kempen" : "Henti sementara kempen") : "Bajet";
  const jobId = await createAdsBulkJob(bid, { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role }, go, op, title);
  return NextResponse.json({ job_id: jobId, mode: gate.mode });
}
