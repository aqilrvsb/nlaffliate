import { NextResponse } from "next/server";
import { creatorAuthUrl, page } from "@/lib/creatorLive";
import { shopConfigured } from "@/lib/tiktokShop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Invite link for a TikTok account holder: ?k=<code> → TikTok's consent page (lib/creatorLive.ts). */
export async function GET(req: Request) {
  const to = shopConfigured() ? await creatorAuthUrl(new URL(req.url).searchParams.get("k") ?? "") : null;
  if (!to) return page("Link tidak sah", `<div class="c">Link ini salah atau sudah tamat. Minta link baru daripada brand.</div>`, 404);
  return NextResponse.redirect(to, { headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
