import { NextResponse } from "next/server";
import { CORS, SCOPES, oauthOrigin } from "@/lib/mcpOauth";

export const dynamic = "force-dynamic";

/** RFC 8414: where to register, sign in and swap the code (lib/mcpOauth.ts). */
export async function GET(req: Request) {
  const o = oauthOrigin(req);
  return NextResponse.json(
    {
      issuer: o, authorization_endpoint: `${o}/oauth/authorize`, token_endpoint: `${o}/api/oauth/token`, registration_endpoint: `${o}/api/oauth/register`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code"], code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"], scopes_supported: SCOPES,
    },
    { headers: CORS }
  );
}
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }); }
