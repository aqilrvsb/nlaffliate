import { NextResponse } from "next/server";
import { keyFromHeader, logCall, rateLimited, type McpKey } from "@/lib/mcpTokens";
import { TOOLS, ToolError, toolByName } from "@/lib/mcpTools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Brand MCP server — Model Context Protocol over Streamable HTTP, stateless: every POST carries one
 * JSON-RPC message and gets one JSON answer (no SSE stream, no session id). Auth = the brand's key from
 * Sambungan → "Sambungan AI (MCP)" as `Authorization: Bearer nlmcp_…`. Tools: lib/mcpTools.ts.
 *   claude mcp add --transport http nl-affiliate https://www.nlaffliatearmy.com/api/mcp --header "Authorization: Bearer nlmcp_…"
 */
const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "nl-affiliate-army", title: "NL Affiliate Army", version: "1.0.0" };
const INSTRUCTIONS =
  "Data of ONE TikTok Shop brand on NL Affiliate Army (Malaysia; money in the shop's currency, usually MYR; dates in Malaysia time). " +
  "Shop GMV follows Seller Center; GMV Max revenue is TikTok's ad attribution. Read tools never call TikTok. " +
  "propose_gmv_campaign_change only files a proposal: the brand must approve it in the dashboard before anything changes.";

type RpcId = string | number | null;
const ok = (id: RpcId, result: unknown) => NextResponse.json({ jsonrpc: "2.0", id, result });
const fail = (id: RpcId, code: number, message: string, status = 200) =>
  NextResponse.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });

function unauthorized() {
  return new NextResponse(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Missing or invalid key. Create one in Sambungan → Sambungan AI (MCP) and send it as 'Authorization: Bearer nlmcp_…'." } }), {
    status: 401,
    headers: { "content-type": "application/json", "WWW-Authenticate": 'Bearer realm="nl-affiliate-army"' },
  });
}

const visible = (k: McpKey) => TOOLS.filter((t) => !t.propose || k.scope === "propose");

export async function POST(req: Request) {
  const key = await keyFromHeader(req.headers.get("authorization"));
  if (!key) return unauthorized();

  let msg: any;
  try {
    msg = await req.json();
  } catch {
    return fail(null, -32700, "Parse error", 400);
  }
  if (Array.isArray(msg)) return fail(null, -32600, "Batch requests are not supported; send one message per request.", 400);
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(msg?.id ?? null, -32600, "Invalid request", 400);
  const id: RpcId = msg.id ?? null;

  // Notifications (no id) and client responses: accepted, nothing to answer.
  if (msg.id === undefined || msg.id === null) return new NextResponse(null, { status: 202 });

  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      return ok(id, {
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: visible(key).map((t) => ({
          name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
          annotations: t.propose
            ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
            : { readOnlyHint: true, openWorldHint: false },
        })),
      });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const tool = toolByName(name);
      if (!tool || (tool.propose && key.scope !== "propose")) {
        return fail(id, -32602, tool ? "This key is read-only. Ask the brand for a key with the 'propose' scope." : `Unknown tool: ${name}`);
      }
      const limited = await rateLimited(key);
      if (limited) return ok(id, { content: [{ type: "text", text: limited }], isError: true });
      const args = msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {};
      const t0 = Date.now();
      try {
        const data = await tool.run(key, args);
        await logCall(key, name, true, Date.now() - t0, null);
        return ok(id, { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false });
      } catch (e: any) {
        const known = e instanceof ToolError;
        const text = known ? e.message : "The tool failed on the server. Try again later.";
        await logCall(key, name, false, Date.now() - t0, String(e?.message || e));
        return ok(id, { content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${msg.method}`);
  }
}

/** No server-to-client stream: this server answers each POST directly. */
export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
