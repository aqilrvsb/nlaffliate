import { NextResponse } from "next/server";
import { CORS, SCOPES, oauthOrigin } from "@/lib/mcpOauth";

export const dynamic = "force-dynamic";

/** RFC 9728: tells an AI app which login protects /api/mcp. */
export async function GET(req: Request) {
  const o = oauthOrigin(req);
  return NextResponse.json(
    { resource: `${o}/api/mcp`, authorization_servers: [o], scopes_supported: SCOPES, bearer_methods_supported: ["header"], resource_name: "NL Affiliate Army" },
    { headers: CORS }
  );
}
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }); }
