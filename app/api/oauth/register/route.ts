import { NextResponse } from "next/server";
import { CORS, goodRedirect, registerClient } from "@/lib/mcpOauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Dynamic client registration (RFC 7591). Stores nothing: the client_id itself carries the signed details. */
export async function POST(req: Request) {
  const b = await req.json().catch(() => null);
  const uris: unknown = b?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 6 || !uris.every(goodRedirect))
    return NextResponse.json({ error: "invalid_redirect_uri", error_description: "redirect_uris: 1-6 https, loopback or supported app links." }, { status: 400, headers: CORS });
  const c = registerClient(b.client_name, uris as string[]);
  return NextResponse.json(
    {
      client_id: c.client_id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: c.name, redirect_uris: uris,
      grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none",
    },
    { status: 201, headers: { ...CORS, "Cache-Control": "no-store" } }
  );
}
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }); }
