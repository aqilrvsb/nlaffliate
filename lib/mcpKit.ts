import db from "@/lib/db";
import type { McpKey } from "@/lib/mcpTokens";

/** Shared pieces of the MCP tools (lib/mcpTools.ts = data, lib/mcpAds.ts = ads options + proposals). */
export type Json = Record<string, unknown>;
export type ToolDef = {
  name: string; title: string; description: string; inputSchema: Json; propose?: boolean;
  run: (k: McpKey, a: Json) => Promise<unknown>;
};

/** A tool error the AI should read (sent back as isError, not a protocol error). */
export class ToolError extends Error {}

export async function demoOf(bid: number): Promise<boolean> {
  const r = await db.prepare("SELECT COALESCE(brand_demo, false) AS d FROM users WHERE id = ?").get<{ d: boolean }>(bid);
  return !!r?.d;
}

const OBJ_ID = /^[A-Za-z0-9-]{4,40}$/;
/** A required TikTok id. */
export function needId(v: unknown, name: string): string {
  const s = String(v ?? "").trim();
  if (!OBJ_ID.test(s)) throw new ToolError(`${name} must be an id from one of the list / options tools.`);
  return s;
}
export function needReason(v: unknown): string {
  const s = String(v ?? "").trim().slice(0, 300);
  if (s.length < 5) throw new ToolError("Give a reason the brand can judge (at least a short sentence).");
  return s;
}

/** At most 20 AI proposals waiting per brand, and one per object. */
export async function proposalRoom(k: McpKey, objectId: string | null) {
  const pending = await db
    .prepare("SELECT COUNT(*)::int AS n FROM ads_proposals WHERE brand_user_id = ? AND mcp_token_id IS NOT NULL AND status = 'pending'")
    .get<{ n: number }>(k.bid);
  if ((pending?.n ?? 0) >= 20) throw new ToolError("20 AI proposals are already waiting for the brand. Wait for decisions before proposing more.");
  if (!objectId) return;
  const dup = await db
    .prepare("SELECT id FROM ads_proposals WHERE brand_user_id = ? AND object_id = ? AND mcp_token_id IS NOT NULL AND status = 'pending' LIMIT 1")
    .get<{ id: number }>(k.bid, objectId);
  if (dup) throw new ToolError(`A proposal for this object is already waiting (#${dup.id}). Wait for the brand's decision.`);
}

export type NewProposal = {
  platform: "gmv_max" | "smart_plus"; adv: string; objectType: string; objectId: string | null; objectName: string | null;
  level: string | null; action: string; value: Json; before: unknown; after: unknown; warnings: string[]; reason: string; currency: string;
};
/** The one INSERT for AI proposals. Nothing reaches TikTok here. */
export async function insertProposal(k: McpKey, p: NewProposal): Promise<number> {
  const r = await db
    .prepare(
      `INSERT INTO ads_proposals (brand_user_id, marketer_user_id, marketer_name, platform, advertiser_id, object_type, object_id,
          object_name, level, action, value, before, after, warnings, reason, currency, mcp_token_id)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, ?, ?) RETURNING id`
    )
    .get<{ id: number }>(
      k.bid, `AI · ${k.name}`.slice(0, 80), p.platform, p.adv, p.objectType, p.objectId, p.objectName, p.level, p.action, JSON.stringify(p.value),
      JSON.stringify(p.before ?? {}), JSON.stringify(p.after ?? {}), JSON.stringify(p.warnings), p.reason, p.currency, k.id
    );
  return Number(r?.id);
}
