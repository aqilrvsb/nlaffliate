import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getPrefs, setPrefs } from "@/lib/brandPrefs";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Brand display preferences: "Mod pemula" (beginner mode, ON by default) and the hidden
 * "Langkah seterusnya" checklist. GET: the brand, an admin acting as it, or a granted marketer
 * (who sees the brand's mode, can_edit false). POST: the brand / admin only.
 */
export async function GET() {
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  return NextResponse.json({ ok: true, ...(await getPrefs(ctx.brandUserId)), can_edit: !ctx.viaMarketer },
    { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const p: { beginner?: boolean; checklist_hidden?: boolean } = {};
  if (typeof b?.beginner === "boolean") p.beginner = b.beginner;
  if (typeof b?.checklist_hidden === "boolean") p.checklist_hidden = b.checklist_hidden;
  if (!Object.keys(p).length) return NextResponse.json({ error: "Permintaan tidak sah." }, { status: 400 });
  return NextResponse.json({ ok: true, ...(await setPrefs(ctx.brandUserId, p)), can_edit: true });
}
