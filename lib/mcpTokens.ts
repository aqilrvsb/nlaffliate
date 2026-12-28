import crypto from "node:crypto";
import db from "@/lib/db";

/**
 * Brand MCP keys (Sambungan → "Sambungan AI (MCP)"). A key is `nlmcp_` + 40 random base62 characters,
 * shown to the brand ONCE; only its SHA-256 is stored, with a short prefix to tell keys apart.
 *   scope "read"    → read tools only (numbers the brand already sees on its dashboard).
 *   scope "propose" → read + propose changes; each proposal waits in the Cadangan panel for the brand's
 *                     own "Semak & lulus" click, then runs through lib/adsWrite.ts like any other write.
 * Every call is logged (brand_mcp_calls) and limited per key.
 */
export type McpScope = "read" | "propose";
export type McpKey = { id: number; bid: number; name: string; scope: McpScope };
export type McpKeyRow = {
  id: number; name: string; prefix: string; scope: McpScope; created_at: string; last_used_at: string | null;
  revoked_at: string | null; calls_7d: number;
};

/** Keys per brand (active), calls per key per minute / per day. */
export const MAX_KEYS = 5;
export const PER_MIN = 30;
export const PER_DAY = 2000;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

function randomKey(): string {
  const bytes = crypto.randomBytes(40);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `nlmcp_${out}`;
}

export async function listKeys(bid: number): Promise<McpKeyRow[]> {
  const rows = await db
    .prepare(
      `SELECT k.id, k.name, k.prefix, k.scope, k.created_at::text AS created_at, k.last_used_at::text AS last_used_at,
              k.revoked_at::text AS revoked_at,
              (SELECT COUNT(*)::int FROM brand_mcp_calls c WHERE c.token_id = k.id AND c.created_at > now() - interval '7 days') AS calls_7d
         FROM brand_mcp_tokens k
        WHERE k.brand_user_id = ? AND (k.revoked_at IS NULL OR k.revoked_at > now() - interval '30 days')
        ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC LIMIT 20`
    )
    .all<McpKeyRow>(bid);
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

/** A new key: the plain value is returned once and never stored. */
export async function createKey(bid: number, name: string, scope: McpScope, by: number | null): Promise<{ id: number; key: string }> {
  const active = await db
    .prepare("SELECT COUNT(*)::int AS n FROM brand_mcp_tokens WHERE brand_user_id = ? AND revoked_at IS NULL")
    .get<{ n: number }>(bid);
  if ((active?.n ?? 0) >= MAX_KEYS) throw new Error(`Had ${MAX_KEYS} kunci aktif dicapai. Batalkan kunci lama dahulu.`);
  const key = randomKey();
  const r = await db
    .prepare(
      `INSERT INTO brand_mcp_tokens (brand_user_id, name, token_hash, prefix, scope, created_by)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`
    )
    .get<{ id: number }>(bid, name.slice(0, 60), sha(key), key.slice(0, 12), scope, by);
  return { id: Number(r?.id), key };
}

export async function revokeKey(bid: number, id: number): Promise<boolean> {
  const r = await db
    .prepare("UPDATE brand_mcp_tokens SET revoked_at = now() WHERE id = ? AND brand_user_id = ? AND revoked_at IS NULL RETURNING id")
    .get<{ id: number }>(id, bid);
  return !!r;
}

/** The key behind an `Authorization: Bearer nlmcp_…` header (active only), or null. */
export async function keyFromHeader(header: string | null): Promise<McpKey | null> {
  const m = /^Bearer\s+(nlmcp_[A-Za-z0-9]{40})\s*$/.exec(header ?? "");
  if (!m) return null;
  const row = await db
    .prepare(
      `SELECT k.id, k.brand_user_id, k.name, k.scope FROM brand_mcp_tokens k
         JOIN users u ON u.id = k.brand_user_id
        WHERE k.token_hash = ? AND k.revoked_at IS NULL AND u.role = 'brand'`
    )
    .get<{ id: number; brand_user_id: number; name: string; scope: McpScope }>(sha(m[1]));
  if (!row) return null;
  // last_used_at at most once a minute (no write per call).
  await db
    .prepare("UPDATE brand_mcp_tokens SET last_used_at = now() WHERE id = ? AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')")
    .run(row.id);
  return { id: Number(row.id), bid: Number(row.brand_user_id), name: row.name, scope: row.scope };
}

/** null = allowed; otherwise the reason (per-minute or per-day limit). */
export async function rateLimited(k: McpKey): Promise<string | null> {
  const r = await db
    .prepare(
      `SELECT COUNT(*) FILTER (WHERE created_at > now() - interval '1 minute')::int AS m,
              COUNT(*)::int AS d
         FROM brand_mcp_calls WHERE token_id = ? AND created_at > now() - interval '1 day'`
    )
    .get<{ m: number; d: number }>(k.id);
  if ((r?.m ?? 0) >= PER_MIN) return `Too many calls: limit ${PER_MIN} per minute per key. Wait a minute and retry.`;
  if ((r?.d ?? 0) >= PER_DAY) return `Daily limit reached: ${PER_DAY} calls per key per day.`;
  return null;
}

export async function logCall(k: McpKey, tool: string, ok: boolean, ms: number, error: string | null): Promise<void> {
  await db
    .prepare("INSERT INTO brand_mcp_calls (token_id, brand_user_id, tool, ok, ms, error) VALUES (?, ?, ?, ?, ?, ?)")
    .run(k.id, k.bid, tool.slice(0, 60), ok, Math.round(ms), error ? error.slice(0, 300) : null)
    .catch(() => null);
}
