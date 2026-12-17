import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSession } from "@/lib/session";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Bulk-delete Live (campaign overview) rows.
 *   DELETE  body: { ids: number[] }
 * Scoped to this marketer, so one marketer can never delete another's rows.
 */
export async function DELETE(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "marketer" && user.role !== "leader")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const ids = Array.isArray(body.ids)
    ? body.ids.map(Number).filter((n: number) => Number.isFinite(n))
    : [];
  if (ids.length === 0)
    return NextResponse.json({ error: "No rows selected." }, { status: 400 });

  const ph = ids.map(() => "?").join(", ");
  const res = await db
    .prepare(`DELETE FROM sales_live WHERE marketer_id = ? AND id IN (${ph})`)
    .run(user.id, ...ids);

  return NextResponse.json({ ok: true, deleted: res.changes });
}
