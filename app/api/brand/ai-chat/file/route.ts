import { NextResponse } from "next/server";
import { AiFileError, aiFile, startFile } from "@/lib/aiFiles";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { name, mime, size } → { id, upload_url }: the browser puts the file there, then sends the id with the question. */
export async function POST(req: Request) {
  const t = serverT(), ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  try {
    return NextResponse.json(await startFile(ctx.brandUserId, await req.json().catch(() => ({}))));
  } catch (e: any) {
    if (e instanceof AiFileError) return NextResponse.json({ error: t(e.message) }, { status: 400 });
    console.error("[ai chat file]", String(e?.message || e).slice(0, 200));
    return NextResponse.json({ error: t("Gagal memuat naik fail. Cuba lagi.") }, { status: 500 });
  }
}

/** GET ?id= a file the user showed the AI, for the signed-in brand only. */
export async function GET(req: Request) {
  const t = serverT(), ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const f = await aiFile(ctx.brandUserId, new URL(req.url).searchParams.get("id") ?? "");
  if (!f) return NextResponse.json({ error: t("Fail tidak dijumpai.") }, { status: 404 });
  return new Response(new Uint8Array(f.bytes), { headers: { "Content-Type": f.mime, "Content-Disposition": "inline", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
}
