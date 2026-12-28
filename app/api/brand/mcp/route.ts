import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import { MAX_KEYS, PER_DAY, PER_MIN, createKey, listCalls, listKeys, revokeKey, type McpScope } from "@/lib/mcpTokens";
import { TOOLS } from "@/lib/mcpTools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Sambungan → "Sambungan AI (MCP)": the brand's own keys for /api/mcp. Brand logins and admins only
 * (a marketer never sees or makes keys).
 *   GET                                   keys (never the key itself), limits, tool list
 *   POST { op: "create", name, scope }    → { key } shown ONCE
 *   POST { op: "revoke", id }
 */
export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  return NextResponse.json(
    {
      keys: await listKeys(ctx.brandUserId),
      limits: { keys: MAX_KEYS, per_min: PER_MIN, per_day: PER_DAY },
      tools: TOOLS.map((x) => ({ name: x.name, title: x.title, propose: !!x.propose })),
      // The brand's own AI activity (tool, arguments, the request its AI passed): the same log admins read.
      calls: await listCalls(ctx.brandUserId, 30),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (b?.op === "create") {
    const name = typeof b.name === "string" ? b.name.trim() : "";
    const scope: McpScope = b.scope === "propose" ? "propose" : "read";
    if (name.length < 2) return NextResponse.json({ error: t("Beri nama kunci (contoh: Claude Code saya).") }, { status: 400 });
    try {
      const r = await createKey(ctx.brandUserId, name, scope, me.id);
      return NextResponse.json({ ok: true, id: r.id, key: r.key }, { headers: { "Cache-Control": "no-store" } });
    } catch (e: any) {
      return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
    }
  }
  if (b?.op === "revoke") {
    const done = await revokeKey(ctx.brandUserId, Number(b.id));
    return done ? NextResponse.json({ ok: true }) : NextResponse.json({ error: t("Kunci tidak dijumpai.") }, { status: 404 });
  }
  return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
}
