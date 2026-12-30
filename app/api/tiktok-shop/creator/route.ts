import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { creatorAuthUrl, page } from "@/lib/creatorLive";
import { DEVICE_SQL } from "@/lib/waDefaultDevice";
import { sendToGroup } from "@/lib/liveWaReport";
import { decryptToken } from "@/lib/tiktokAds";
import { shopConfigured } from "@/lib/tiktokShop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Invite link for a TikTok account holder: ?k=<code> → TikTok's consent page (lib/creatorLive.ts). */
export async function GET(req: Request) {
  const to = shopConfigured() ? await creatorAuthUrl(new URL(req.url).searchParams.get("k") ?? "") : null;
  if (!to) return page("Link tidak sah", `<div class="c">Link ini salah atau sudah tamat. Minta link baru daripada brand.</div>`, 404);
  return NextResponse.redirect(to, { headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

const text = (url: string) => `*Sambung akaun TikTok: bilangan penonton LIVE*

Hai semua. Kami sedang uji paparan bilangan orang yang *sedang menonton* LIVE anda dalam dashboard brand.

Cara sambung (sekali sahaja):
1. Buka link di bawah.
2. Log masuk TikTok guna akaun yang anda guna untuk LIVE.
3. Pastikan *Live Data* hidup, kemudian tekan setuju.

${url}

Kami baca data LIVE sahaja. Kami tidak pos, ubah atau padam apa-apa di akaun anda, dan tidak nampak kata laluan anda. Kebenaran boleh dibatalkan bila-bila masa di TikTok.

Link ini sah 7 hari.`;

/** Brand: post its newest invite to one of its saved report groups ({group: exact name}). Once per invite. */
export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const name = String((await req.json().catch(() => null))?.group ?? "").trim();
  const g = await db
    .prepare(
      `SELECT g->>'jid' AS jid, ${DEVICE_SQL("r")} AS device_enc
         FROM wa_live_reports r CROSS JOIN LATERAL jsonb_array_elements(r.groups::jsonb) g
        WHERE r.brand_user_id = ? AND g->>'name' = ? ORDER BY r.seq LIMIT 1`
    )
    .get<{ jid: string; device_enc: string | null }>(ctx.brandUserId, name);
  if (!g?.device_enc) return NextResponse.json({ error: "Group ini tiada dalam laporan LIVE brand." }, { status: 404 });
  // Claimed before sending: a send is not idempotent, so a second click must never post it again.
  const inv = await db
    .prepare(
      `UPDATE tiktok_creator_invites SET shared_at = now()
        WHERE code = (SELECT code FROM tiktok_creator_invites WHERE brand_user_id = ? AND expires_at > now() ORDER BY created_at DESC LIMIT 1)
          AND shared_at IS NULL RETURNING code`
    )
    .get<{ code: string }>(ctx.brandUserId);
  if (!inv) return NextResponse.json({ error: "Tiada link baru untuk dihantar (link sudah dihantar atau tamat)." }, { status: 409 });
  const r = await sendToGroup(decryptToken(g.device_enc), g.jid, text(`https://www.nlaffliatearmy.com/api/tiktok-shop/creator?k=${inv.code}`));
  if (!r.ok && r.retryable) await db.prepare("UPDATE tiktok_creator_invites SET shared_at = NULL WHERE code = ?").run(inv.code);
  return NextResponse.json({ ok: r.ok, detail: r.detail }, { status: r.ok ? 200 : 502 });
}
