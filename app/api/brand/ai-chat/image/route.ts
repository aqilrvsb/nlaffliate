import { NextResponse } from "next/server";
import { aiImage, productPhoto } from "@/lib/aiChat";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?id=<uuid> a picture the AI drew, or ?product=<id> a product's photo, for the signed-in brand only. */
export async function GET(req: Request) {
  const t = serverT(), ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const q = new URL(req.url).searchParams, id = q.get("id") ?? "", product = q.get("product") ?? "";
  const f = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? await aiImage(ctx.brandUserId, id) : product ? await productPhoto(ctx.brandUserId, product) : null;
  if (!f) return NextResponse.json({ error: t("Gambar tidak dijumpai.") }, { status: 404 });
  return new Response(new Uint8Array(f.bytes), { headers: { "Content-Type": f.mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
}
