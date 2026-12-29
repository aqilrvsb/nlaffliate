import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { backTo, issueCode, oauthOrigin, parseAuthReq } from "@/lib/mcpOauth";
import { MAX_KEYS } from "@/lib/mcpTokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The consent screen's button (/oauth/authorize). Same-site JSON only; everything is checked again here. */
export async function POST(req: Request) {
  const t = serverT();
  const origin = oauthOrigin(req);
  if (req.headers.get("origin") !== origin || !(req.headers.get("content-type") ?? "").startsWith("application/json"))
    return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 403 });
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const a = b?.params && typeof b.params === "object" ? parseAuthReq(b.params, origin) : null;
  // The brand on the screen must still be the brand signed in (an admin may have switched in another tab).
  if (!a || Number(b.brand) !== ctx.brandUserId) return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
  if (b.allow !== true) return NextResponse.json({ to: backTo(a, { error: "access_denied" }) });
  const code = await issueCode(a, ctx.brandUserId, b.scope === "propose" ? "propose" : "read", me.id);
  if (!code) return NextResponse.json({ error: t("Had {k} sambungan aktif dicapai. Batalkan satu dalam tab MCP dahulu.", { k: MAX_KEYS }) }, { status: 400 });
  return NextResponse.json({ to: backTo(a, { code }) }, { headers: { "Cache-Control": "no-store" } });
}
