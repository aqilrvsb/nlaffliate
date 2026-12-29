import { NextResponse } from "next/server";
import { CORS, oauthOrigin, redeemCode, sameResource } from "@/lib/mcpOauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const H = { ...CORS, "Cache-Control": "no-store", Pragma: "no-cache" };
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status, headers: H });

/** Code → access token (PKCE). The token lives until the brand revokes it in the MCP tab. */
export async function POST(req: Request) {
  const text = await req.text();
  if (text.length > 20_000) return bad("invalid_request");
  const p = Object.fromEntries(new URLSearchParams(text));
  if (p.grant_type !== "authorization_code") return bad("unsupported_grant_type");
  if (p.resource != null && !sameResource(p.resource, oauthOrigin(req))) return bad("invalid_target");
  try {
    const r = await redeemCode(p);
    if (!r) return bad("invalid_grant");
    return NextResponse.json({ access_token: r.token, token_type: "Bearer", expires_in: 31_536_000, scope: r.scope }, { headers: H });
  } catch (e: any) {
    console.error("[mcp token]", String(e?.message || e).slice(0, 160));
    return bad("server_error", 500);
  }
}
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }); }
