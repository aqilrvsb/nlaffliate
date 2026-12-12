import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getBrandContext } from "@/lib/brand";
import { syncShop } from "@/lib/tiktokShopSync";
import { CLAIM_COOKIE, attachShop, consumeClaim, isClaimId, openClaim, shopTakenBy } from "@/lib/shopConnect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST { c } — confirm a store-initiated TikTok Shop install for the
 * logged-in brand (or the brand an admin is managing). The claim must be
 * live, unused and opened in the same browser that came back from TikTok.
 */
export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Hanya akaun Brand boleh menyambung kedai TikTok Shop." }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const id = String(body.c ?? "");
  if (!isClaimId(id)) return NextResponse.json({ error: "Pautan tidak sah." }, { status: 400 });
  if (cookies().get(CLAIM_COOKIE)?.value !== id)
    return NextResponse.json(
      { error: "Buka pautan ini dalam pelayar yang sama yang digunakan semasa memasang app dari TikTok Shop." },
      { status: 403 }
    );

  const claim = await openClaim(id);
  if (!claim)
    return NextResponse.json({ error: "Pautan ini tamat tempoh atau sudah digunakan. Sambung semula dari tab Sambungan." }, { status: 410 });

  const taken = await shopTakenBy(ctx.brandUserId, claim.shops.map((s) => s.id));
  if (taken.length)
    return NextResponse.json(
      { error: `Kedai ini sudah disambung ke brand lain (${taken.map((t) => t.staff_id || t.name).join(", ")}). Putuskan di sana dahulu.` },
      { status: 409 }
    );

  if (!(await consumeClaim(id, ctx.brandUserId)))
    return NextResponse.json({ error: "Pautan ini baru sahaja digunakan. Sambung semula dari tab Sambungan." }, { status: 410 });

  const pick = await attachShop(ctx.brandUserId, claim, claim.shops);
  cookies().delete(CLAIM_COOKIE);
  if (pick) await syncShop(ctx.brandUserId, 30_000).catch(() => null);
  return NextResponse.json({ ok: true, shop: pick?.name ?? null });
}
