import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const parsed = (v: unknown) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
};
const MYT = (col: string) => `to_char(${col} AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS')`;

/**
 * Tasks & Logs (IKLAN → GMV Max / Ads): the brand's batch jobs (ads_batch_jobs + ads_batch_items).
 *   GET ?platform=gmv_max&list=batch   Batch Tasks: Batch Create, single Create, bulk edits and their undo
 *   GET ?platform=gmv_max&list=copy    Copy Tasks: Copy & Rebuild
 *   GET ?job=<id>                      one job with every item (before → after, result, error)
 * Newest 200 jobs. Read-only: running, retrying and cancelling go through the job's own routes.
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
    const job = await db
      .prepare(
        `SELECT id, platform, kind, title, actor_name, actor_role, status, mode, total, done, failed, config, undo_of,
                ${MYT("created_at")} AS created_at, ${MYT("started_at")} AS started_at, ${MYT("finished_at")} AS finished_at
           FROM ads_batch_jobs WHERE id = ? AND brand_user_id = ?`
      )
      .get<Record<string, unknown>>(Number(jobId), bid);
    if (!job) return NextResponse.json({ error: t("Tugasan tidak dijumpai.") }, { status: 404 });
    const items = await db
      .prepare(
        `SELECT id, seq, advertiser_id, object_type, object_id, object_name, action, before, after, warnings, status,
                attempts, result, error, audit_id, ${MYT("started_at")} AS started_at, ${MYT("finished_at")} AS finished_at
           FROM ads_batch_items WHERE job_id = ? AND brand_user_id = ? ORDER BY seq`
      )
      .all<Record<string, unknown>>(Number(jobId), bid);
    return NextResponse.json(
      {
        job: { ...job, config: parsed(job.config) },
        items: items.map((i) => ({ ...i, before: parsed(i.before), after: parsed(i.after), warnings: parsed(i.warnings), result: parsed(i.result) })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const platform = url.searchParams.get("platform") === "smart_plus" ? "smart_plus" : "gmv_max";
  const list = url.searchParams.get("list") === "copy" ? "copy" : "batch";
  const kinds = list === "copy" ? ["copy"] : ["create", "bulk", "undo"];
  const jobs = await db
    .prepare(
      `SELECT j.id, j.kind, j.title, j.actor_name, j.actor_role, j.status, j.mode, j.total, j.done, j.failed, j.undo_of,
              ${MYT("j.created_at")} AS created_at, ${MYT("j.finished_at")} AS finished_at,
              f.object_id AS first_object_id, f.object_name AS first_object_name, f.advertiser_id AS first_advertiser_id,
              f.result AS first_result
         FROM ads_batch_jobs j
         LEFT JOIN LATERAL (SELECT object_id, object_name, advertiser_id, result FROM ads_batch_items i
                             WHERE i.job_id = j.id ORDER BY seq LIMIT 1) f ON true
        WHERE j.brand_user_id = ? AND j.platform = ? AND j.kind = ANY(?::text[])
        ORDER BY j.created_at DESC LIMIT 200`
    )
    .all<Record<string, unknown>>(bid, platform, `{${kinds.join(",")}}`);
  return NextResponse.json(
    { jobs: jobs.map((j) => ({ ...j, first_result: parsed(j.first_result) })) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
