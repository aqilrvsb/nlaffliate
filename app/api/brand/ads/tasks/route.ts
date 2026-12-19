import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT, serverText } from "@/lib/i18nServer";
import { getRealSession } from "@/lib/session";
import { cancelJob, retryJob, runJob, undoJob } from "@/lib/adsBatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const parsed = (v: unknown) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
};
const MYT = (col: string) => `to_char(${col} AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS')`;

/**
 * Tasks & Logs (IKLAN → GMV Max / Ads): the brand's batch jobs (ads_batch_jobs + ads_batch_items).
 *   GET ?platform=gmv_max&list=batch   Batch Tasks: Batch Create, single Create, bulk edits and their undo
 *   GET ?platform=gmv_max&list=copy    Copy Tasks: Copy & Rebuild (Ads: Salin Iklan)
 *   GET ?platform=smart_plus&list=create|bulk   Ads Activity Log: Create Tasks (Cipta Iklan / Batch Cipta) · bulk edits + undo
 *   GET ?job=<id>                      one job with every item (before → after, result, error)
 * Newest 200 jobs.
 *   POST { op: "run" | "cancel" | "retry" | "undo", job, item? } — see lib/adsBatch.ts. "run" works through the
 *   job's pending items for ~20 s (one at a time, each via lib/adsWrite.ts) and returns the job; the page calls
 *   it again until nothing is pending. Only jobs a human confirmed exist, so every write here was clicked.
 */
export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const url = new URL(req.url);

  const jobId = url.searchParams.get("job");
  if (jobId) {
    if (!/^\d+$/.test(jobId)) return NextResponse.json({ error: t("Tugasan tidak dijumpai.") }, { status: 404 });
    const out = await jobDetail(bid, Number(jobId));
    if (!out) return NextResponse.json({ error: t("Tugasan tidak dijumpai.") }, { status: 404 });
    return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
  }

  const platform = url.searchParams.get("platform") === "smart_plus" ? "smart_plus" : "gmv_max";
  const lp = url.searchParams.get("list");
  const list = lp === "copy" || lp === "create" || lp === "bulk" ? lp : "batch";
  const kinds = list === "copy" ? ["copy"] : list === "create" ? ["create"] : list === "bulk" ? ["bulk", "undo"] : ["create", "bulk", "undo"];
  const jobs = await db
    .prepare(
      `SELECT j.id, j.kind, j.title, j.actor_name, j.actor_role, j.status, j.mode, j.total, j.done, j.failed, j.undo_of, j.config,
              ${MYT("j.created_at")} AS created_at, ${MYT("j.finished_at")} AS finished_at,
              f.object_id AS first_object_id, f.object_name AS first_object_name, f.advertiser_id AS first_advertiser_id,
              f.result AS first_result
         FROM ads_batch_jobs j
         LEFT JOIN LATERAL (SELECT object_id, object_name, advertiser_id, result FROM ads_batch_items i
                             WHERE i.job_id = j.id ORDER BY seq LIMIT 1) f ON true
        WHERE j.brand_user_id = ? AND j.platform = ? AND j.kind = ANY(?::text[])
          AND (j.config->>'material_copy') IS DISTINCT FROM 'true' AND (j.config->>'video_push') IS DISTINCT FROM 'true'
        ORDER BY j.created_at DESC LIMIT 200`
    )
    .all<Record<string, unknown>>(bid, platform, `{${kinds.join(",")}}`);
  return NextResponse.json(
    { jobs: jobs.map((j) => { const c = parsed(j.config); return { ...j, config: slim(c), summary: summary(c), first_result: parsed(j.first_result) }; }) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** Copies and accounts of a Salin Iklan / Batch Cipta task (the list shows them; the full forms stay out of it). */
function summary(c: unknown): { copies: number; accounts: number } | null {
  if (!c || typeof c !== "object") return null;
  const x = c as { units?: { adv?: string }[]; values?: unknown[]; accounts?: { advertiser_id?: string; copies?: number }[] };
  if (Array.isArray(x.units)) return { copies: x.units.length, accounts: new Set(x.units.map((u) => u?.adv)).size };
  if (Array.isArray(x.values)) return { copies: x.values.length, accounts: Array.isArray(x.accounts) ? x.accounts.length : 1 };
  return null;
}

/** The list doesn't need each copy's full form (Batch Cipta / Cipta Iklan) — the drawer reads it. */
function slim(c: unknown) {
  if (!c || typeof c !== "object") return c;
  const { values: _v, assets: _a, value: _one, units: _u, ctas: _c, ...rest } = c as Record<string, unknown>; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest;
}

async function jobDetail(bid: number, id: number) {
  const job = await db
    .prepare(
      `SELECT id, platform, kind, title, actor_name, actor_role, status, mode, total, done, failed, config, undo_of,
              (SELECT j2.id FROM ads_batch_jobs j2 WHERE j2.undo_of = ads_batch_jobs.id LIMIT 1) AS undone_by,
              ${MYT("created_at")} AS created_at, ${MYT("started_at")} AS started_at, ${MYT("finished_at")} AS finished_at
         FROM ads_batch_jobs WHERE id = ? AND brand_user_id = ?`
    )
    .get<Record<string, unknown>>(id, bid);
  if (!job) return null;
  const items = await db
    .prepare(
      `SELECT id, seq, advertiser_id, object_type, object_id, object_name, action, before, after, warnings, status,
              attempts, result, error, audit_id, ${MYT("started_at")} AS started_at, ${MYT("finished_at")} AS finished_at,
              payload->>'step' AS step, payload->>'copy' AS copy
         FROM ads_batch_items WHERE job_id = ? AND brand_user_id = ? ORDER BY seq`
    )
    .all<Record<string, unknown>>(id, bid);
  return {
    job: { ...job, config: parsed(job.config) },
    items: items.map((i) => ({
      ...i, before: parsed(i.before), after: parsed(i.after), warnings: parsed(i.warnings), result: parsed(i.result),
      copy: i.copy == null || i.copy === "" ? null : Number(i.copy),
    })),
  };
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const b = await req.json().catch(() => null);
  const id = Number(b?.job);
  const op = String(b?.op ?? "");
  if (!Number.isInteger(id) || id <= 0 || !["run", "cancel", "retry", "undo"].includes(op))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  try {
    if (op === "run") await runJob(bid, id, actor, 20_000);
    else if (op === "cancel") await cancelJob(bid, id);
    else if (op === "retry") await retryJob(bid, id, b?.item == null ? null : Number(b.item));
    else {
      const undo = await undoJob(bid, id, actor);
      const out = await jobDetail(bid, undo);
      return NextResponse.json({ ...out, undo_job: undo }, { headers: { "Cache-Control": "no-store" } });
    }
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
  const out = await jobDetail(bid, id);
  if (!out) return NextResponse.json({ error: t("Tugasan tidak dijumpai.") }, { status: 404 });
  return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
}
