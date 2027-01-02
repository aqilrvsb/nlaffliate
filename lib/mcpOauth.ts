import crypto from "node:crypto";
import db from "@/lib/db";
import { CHAT_PREFIX, MAX_KEYS, createKey, type McpScope } from "@/lib/mcpTokens";

/**
 * OAuth 2.1 sign-in for the brand MCP (/api/mcp), so AI apps that can't send a pasted key — claude.ai, ChatGPT — connect
 * with the brand's own login. Public clients with PKCE (S256) only.
 *   discovery   /.well-known/oauth-protected-resource, /.well-known/oauth-authorization-server
 *   register    POST /api/oauth/register  stateless: the client_id carries its name + redirect URIs, signed by us
 *   authorize   /oauth/authorize          brand login, then a consent screen → one-time code (5 minutes)
 *   token       POST /api/oauth/token     code + verifier → a brand_mcp_tokens key, listed and revocable in the MCP tab
 */
const CANON = "https://www.nlaffliatearmy.com";
export const SCOPES: McpScope[] = ["read", "propose"];
const CODE_MIN = 5;
/** App links of desktop editors; every other custom scheme is refused. */
const APP_SCHEMES = new Set(["cursor:", "vscode:", "vscode-insiders:", "windsurf:", "claude:"]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** Our public address. Never taken from an unknown Host header. */
export function oauthOrigin(req: Request): string {
  const host = req.headers.get("host") ?? "";
  return /^localhost(:\d+)?$/.test(host) ? `http://${host}` : CANON;
}
export const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "*" };

function sign(payload: string): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error("JWT_SECRET missing");
  return crypto.createHmac("sha256", s).update(`mcp-client:${payload}`).digest("base64url");
}

export type OauthClient = { name: string; uris: string[]; hash: string };

export function goodRedirect(u: unknown): u is string {
  if (typeof u !== "string" || u.length > 500) return false;
  let x: URL;
  try { x = new URL(u); } catch { return false; }
  if (x.hash || x.username || x.password) return false;
  if (x.protocol === "https:") return true;
  if (x.protocol === "http:") return LOOPBACK.has(x.hostname);
  return APP_SCHEMES.has(x.protocol);
}

/** App names are shown on the consent screen: printable, short. */
const cleanName = (v: unknown) => (typeof v === "string" ? v.replace(/[^\p{L}\p{N} ._\-()]/gu, "").trim().slice(0, 40) : "") || "AI";

export function registerClient(name: unknown, uris: string[]): { client_id: string; name: string } {
  const n = cleanName(name);
  const payload = Buffer.from(JSON.stringify({ n, r: uris, i: crypto.randomBytes(6).toString("base64url") })).toString("base64url");
  return { client_id: `${payload}.${sign(payload)}`, name: n };
}

export function readClient(id: unknown): OauthClient | null {
  if (typeof id !== "string" || id.length > 6000) return null;
  const [payload, sig, more] = id.split(".");
  if (!payload || !sig || more !== undefined) return null;
  const want = Buffer.from(sign(payload)), got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return { name: String(d.n), uris: d.r, hash: sha(id) };
  } catch { return null; }
}

/** Exact match; on this computer (loopback) the port may differ (RFC 8252). */
function redirectOk(c: OauthClient, uri: string): boolean {
  if (!goodRedirect(uri)) return false;
  if (c.uris.includes(uri)) return true;
  const bare = (u: string) => { const x = new URL(u); if (x.protocol !== "http:" || !LOOPBACK.has(x.hostname)) return null; x.port = ""; return x.toString(); };
  const b = bare(uri);
  return b != null && c.uris.some((u) => bare(u) === b);
}

export type AuthReq = { client: OauthClient; redirect: string; challenge: string; state: string | null; wantsPropose: boolean };
type Params = Record<string, unknown>;

/** The request behind /oauth/authorize, or null when any part is not valid (nothing is then sent to redirect_uri). */
export function parseAuthReq(p: Params, origin: string): AuthReq | null {
  const client = readClient(p.client_id);
  if (!client || typeof p.redirect_uri !== "string" || !redirectOk(client, p.redirect_uri)) return null;
  if (p.response_type !== "code" || p.code_challenge_method !== "S256") return null;
  if (typeof p.code_challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge)) return null;
  if (p.resource != null && !sameResource(p.resource, origin)) return null;
  const state = typeof p.state === "string" && p.state.length <= 2000 ? p.state : null;
  return { client, redirect: p.redirect_uri, challenge: p.code_challenge, state, wantsPropose: String(p.scope ?? "").split(" ").includes("propose") };
}
export const sameResource = (r: unknown, origin: string) =>
  typeof r === "string" && [`${origin}/api/mcp`, origin].includes(r.replace(/\/+$/, ""));

export function backTo(a: AuthReq, q: Record<string, string>): string {
  const u = new URL(a.redirect);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  if (a.state != null) u.searchParams.set("state", a.state);
  return u.toString();
}

/** Active keys that a sign-in of this app would NOT replace. */
async function othersActive(bid: number, clientHash: string): Promise<number> {
  const r = await db
    .prepare(`SELECT COUNT(*)::int AS n FROM brand_mcp_tokens WHERE brand_user_id = ? AND revoked_at IS NULL AND prefix <> '${CHAT_PREFIX}' AND client_hash IS DISTINCT FROM ?`)
    .get<{ n: number }>(bid, clientHash);
  return r?.n ?? 0;
}

/** Brand pressed "Benarkan": the one-time code (null = no room for another key). */
export async function issueCode(a: AuthReq, bid: number, scope: McpScope, by: number): Promise<string | null> {
  if ((await othersActive(bid, a.client.hash)) >= MAX_KEYS) return null;
  const code = crypto.randomBytes(32).toString("base64url");
  await db.prepare("DELETE FROM brand_mcp_codes WHERE expires_at < now() - interval '1 day'").run();
  await db
    .prepare(
      `INSERT INTO brand_mcp_codes (code_hash, brand_user_id, client_hash, client_name, redirect_uri, challenge, scope, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, now() + interval '${CODE_MIN} minutes')`
    )
    .run(sha(code), bid, a.client.hash, a.client.name, a.redirect, a.challenge, scope, by);
  return code;
}

/** Code + PKCE verifier → access token. Any mismatch = null; a code works once, right or wrong. */
export async function redeemCode(p: Params): Promise<{ token: string; scope: McpScope } | null> {
  const client = readClient(p.client_id);
  if (!client || typeof p.code !== "string" || typeof p.code_verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier)) return null;
  const row = await db
    .prepare(
      `UPDATE brand_mcp_codes c SET used_at = now() FROM users u
        WHERE c.code_hash = ? AND c.used_at IS NULL AND c.expires_at > now() AND u.id = c.brand_user_id AND u.role = 'brand' AND u.activated
        RETURNING c.brand_user_id, c.client_hash, c.client_name, c.redirect_uri, c.challenge, c.scope, c.created_by`
    )
    .get<{ brand_user_id: number; client_hash: string; client_name: string; redirect_uri: string; challenge: string; scope: McpScope; created_by: number | null }>(sha(p.code));
  if (!row || row.client_hash !== client.hash || row.redirect_uri !== p.redirect_uri) return null;
  if (crypto.createHash("sha256").update(p.code_verifier).digest("base64url") !== row.challenge) return null;
  const bid = Number(row.brand_user_id);
  if ((await othersActive(bid, client.hash)) >= MAX_KEYS) return null;
  // Signing in again from the same app replaces its old token.
  await db.prepare("UPDATE brand_mcp_tokens SET revoked_at = now() WHERE brand_user_id = ? AND client_hash = ? AND revoked_at IS NULL").run(bid, client.hash);
  const k = await createKey(bid, row.client_name, row.scope, row.created_by == null ? null : Number(row.created_by), client.hash);
  return { token: k.key, scope: row.scope };
}
