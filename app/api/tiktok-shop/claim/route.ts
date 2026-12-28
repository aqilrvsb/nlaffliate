import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getBrandContext } from "@/lib/brand";
import { syncShop } from "@/lib/tiktokShopSync";
import { relinkAfterShop } from "@/lib/tiktokSync";
import { CLAIM_COOKIE, attachShop, consumeClaim, isClaimId, openClaim, shopTakenBy } from "@/lib/shopConnect";
import { serverT } from "@/lib/i18nServer";
import { auditWho, logAppEvent } from "@/lib/adsAudit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST { c } — confirm a store-initiated TikTok Shop install for the
 * logged-in brand (or the brand an admin is managing). The claim must be
 * live, unused and opened in the same browser that came back from TikTok.
 */
export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Hanya akaun Brand boleh menyambung kedai TikTok Shop.") }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const id = String(body.c ?? "");
  if (!isClaimId(id)) return NextResponse.json({ error: t("Pautan tidak sah.") }, { status: 400 });
  if (cookies().get(CLAIM_COOKIE)?.value !== id)
    return NextResponse.json(
      { error: t("Buka pautan ini dalam pelayar yang sama yang digunakan semasa memasang app dari TikTok Shop.") },
      { status: 403 }
    );

  const claim = await openClaim(id);
  if (!claim)
    return NextResponse.json({ error: t("Pautan ini tamat tempoh atau sudah digunakan. Sambung semula dari tab Sambungan.") }, { status: 410 });

  const taken = await shopTakenBy(ctx.brandUserId, claim.shops.map((s) => s.id));
  if (taken.length)
    return NextResponse.json(
      { error: t("Kedai ini sudah disambung ke brand lain ({who}). Putuskan di sana dahulu.", { who: taken.map((b) => b.staff_id || b.name).join(", ") }) },
      { status: 409 }
    );

  if (!(await consumeClaim(id, ctx.brandUserId)))
    return NextResponse.json({ error: t("Pautan ini baru sahaja digunakan. Sambung semula dari tab Sambungan.") }, { status: 410 });

  const pick = await attachShop(ctx.brandUserId, claim, claim.shops);
  cookies().delete(CLAIM_COOKIE);
  if (pick)
    await logAppEvent(ctx.brandUserId, await auditWho(ctx), { platform: "all", action: "connect", object_type: "connection", object_name: "TikTok Shop",
      after: { shop: pick.name ?? null, shops: claim.shops.length } });
  // The ad accounts are matched by this shop's id: at once (GMV Max may have been connected first).
  if (pick) await relinkAfterShop(ctx.brandUserId);
  if (pick) await syncShop(ctx.brandUserId, 30_000).catch(() => null);
  return NextResponse.json({ ok: true, shop: pick?.name ?? null });
}
