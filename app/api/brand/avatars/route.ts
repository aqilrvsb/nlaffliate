import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET — { map: { "<lower username>": "<avatar url>" } } for the brand's creators.
 * Filled by the sync (brand_creator_avatars, from /gmv_max/identity/get/ profile_image). The URLs
 * are TikTok's signed CDN links; one that is about to expire is left out, so the client shows the
 * creator's initials instead of a broken image. Read once per page, apart from the LIVE refresh.
 */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const rows = await db
    .prepare(
      `SELECT username, image_url FROM brand_creator_avatars
        WHERE brand_user_id = ? AND fetched_at > now() - interval '47 hours'`
    )
    .all<{ username: string; image_url: string }>(ctx.brandUserId);
  const soon = Math.floor(Date.now() / 1000) + 15 * 60;
  const map: Record<string, string> = {};
  for (const r of rows) {
    let exp = 0;
    try {
      const u = new URL(r.image_url);
      exp = Number(u.searchParams.get("x-expires") || u.searchParams.get("expires") || 0);
    } catch {
      continue;
    }
    if (exp && exp < soon) continue;
    map[r.username] = r.image_url;
  }
  return NextResponse.json({ map }, { headers: { "cache-control": "private, max-age=300" } });
}
