import { runWrite, writeGate, type Actor, type Gate } from "@/lib/adsWrite";
import { NO_SCOPE, getConn, smartAccounts, str } from "@/lib/adsSmart";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";

/**
 * Business Center assets (Aset → Pengurusan Pixel, key asset-pixel; Aset → Ikatan Akaun Iklan, key asset-binding).
 * Reads: /bc/get/, /bc/asset/get/ (ADVERTISER, PIXEL), /bc/member/get/, /bc/asset/member/get/, /bc/pixel/link/get/,
 *   /bc/asset/admin/get/ (PIXEL, BC admins only: the BC-owned Pixels not assigned to the connected user yet).
 * Writes, one TikTok call per pair and each through lib/adsWrite.ts (gate, dry run, audit, per-account lock):
 *   /bc/pixel/link/update/ LINK (Pixel → ad account), /bc/asset/assign/ and /bc/asset/unassign/ (ad account ↔ member).
 * As in AdRate: a pair succeeds or fails on its own (no rollback); one role per batch; only BOUND members can be given
 * an account; changing a role = unbind then bind; the connecting user must be the BC's ADMIN to write.
 * Response fields are read defensively (TikTok has renamed them between versions).
 */

/** pairs/pixelAccounts = one confirm in the UI; chunk = per request (the browser sends a batch a few at a time). */
export const BC_LIMITS = { pairs: 50, pixelAccounts: 50, chunk: 5, pages: 10 } as const;
export const BC_ROLES = ["ADMIN", "OPERATOR", "ANALYST"] as const;
export type BcRole = (typeof BC_ROLES)[number];

export type Bc = { bc_id: string; name: string; role: string | null };
export type BcAccount = { advertiser_id: string; name: string; role: string | null; status: string | null };
export type BcPixel = {
  pixel_id: string; name: string; code: string | null; ownership: "owned" | "shared" | null;
  /** Only in the BC admin read (/bc/asset/admin/get/): not shared to an ad account yet — listed, never linked from here. */
  unshared?: boolean;
};
export type BcMember = { user_id: string; name: string; email: string | null; role: string | null; status: string | null };
export type PairResult = {
  advertiser_id: string; user_id?: string | null; pixel_code?: string | null;
  status: "success" | "dry_run" | "failed" | "blocked" | "skipped"; error: string | null;
  /** skipped: "bound" = the member already has this account (role); "no_access" = nothing to unbind. */
  note?: "bound" | "no_access" | null; role?: string | null;
};

const BC_RX = /^(\d{5,25}|DEMO-BC-\d+)$/;
const ID_RX = /^(\d{3,25}|DEMO-([A-Z]+-)?\d+)$/;

async function conn(bid: number): Promise<{ demo: boolean; tok: string }> {
  const c = await getConn(bid);
  if (c?.demo) return { demo: true, tok: "" };
  if (!c?.access_token_enc) throw new Error(NO_SCOPE);
  return { demo: false, tok: decryptToken(c.access_token_enc) };
}
const get = (bid: number, tok: string, path: string, query: Record<string, unknown>) =>
  withTtContext(bid, "ui", 25_000, () => ttFetch(path, { token: tok, bigIntSafe: true, query }));

/** All pages of a paged BC list (page_size max 50; members 20), capped at BC_LIMITS.pages. */
async function pages(bid: number, tok: string, path: string, query: Record<string, unknown>, size = 50): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; page <= BC_LIMITS.pages; page++) {
    const d = await get(bid, tok, path, { ...query, page, page_size: size });
    const list = Array.isArray(d?.list) ? d.list : [];
    out.push(...list);
    const totalPages = Number(d?.page_info?.total_page ?? 0);
    if (!list.length || list.length < size || (totalPages && page >= totalPages)) break;
  }
  return out;
}
const up = (v: unknown) => (str(v).trim() ? str(v).trim().toUpperCase() : null);

/* ── Demo (BRD-REVIEW): one Business Center, nothing reaches TikTok ─────────────────── */

const DEMO_BC: Bc = { bc_id: "DEMO-BC-1", name: "Demo Business Center", role: "ADMIN" };
const DEMO_MEMBERS: BcMember[] = [
  { user_id: "DEMO-U-1", name: "Pemilik Demo", email: "pemilik@contoh-kedai.my", role: "ADMIN", status: "BOUND" },
  { user_id: "DEMO-U-2", name: "Operator Demo", email: "operator@contoh-kedai.my", role: "STANDARD", status: "BOUND" },
  { user_id: "DEMO-U-3", name: "Jemputan Demo", email: "jemputan@contoh-kedai.my", role: "STANDARD", status: "PENDING" },
];
async function demoAccounts(bid: number): Promise<BcAccount[]> {
  return (await smartAccounts(bid, true)).map((a) => ({ advertiser_id: a.advertiser_id, name: a.advertiser_name, role: "ADMIN", status: "STATUS_ENABLE" }));
}

/* ── Reads ──────────────────────────────────────────────────────── */

export async function bcList(bid: number): Promise<{ demo: boolean; gate: Gate; bcs: Bc[] }> {
  const { demo, tok } = await conn(bid);
  const gate = await writeGate(bid, "smart_plus", "aset:bc");
  if (demo) return { demo, gate, bcs: [DEMO_BC] };
  return { demo, gate, bcs: await readBcs(bid, tok) };
}
async function readBcs(bid: number, tok: string): Promise<Bc[]> {
  return (await pages(bid, tok, "/bc/get/", {}))
    .map((x: any) => ({ bc_id: str(x?.bc_info?.bc_id ?? x?.bc_id), name: str(x?.bc_info?.name ?? x?.name), role: up(x?.user_role ?? x?.bc_info?.user_role ?? x?.user_info?.user_role) }))
    .filter((b: Bc) => b.bc_id);
}

const checkBcConn = conn;
async function checkBc(bid: number, bcId: string): Promise<{ demo: boolean; tok: string; bc: Bc }> {
  if (!BC_RX.test(bcId)) throw new Error("Pilih Business Center.");
  const { demo, tok } = await conn(bid);
  if (demo) {
    if (bcId !== DEMO_BC.bc_id) throw new Error("Business Center tidak dijumpai.");
    return { demo, tok, bc: DEMO_BC };
  }
  const bc = (await bcList(bid)).bcs.find((b) => b.bc_id === bcId);
  if (!bc) throw new Error("Business Center tidak dijumpai.");
  return { demo, tok, bc };
}

export async function bcAccounts(bid: number, bcId: string): Promise<BcAccount[]> {
  const { demo, tok } = await checkBc(bid, bcId);
  if (demo) return demoAccounts(bid);
  const rows = await pages(bid, tok, "/bc/asset/get/", { bc_id: bcId, asset_type: "ADVERTISER" });
  return rows
    .map((x: any) => ({
      advertiser_id: str(x?.asset_id ?? x?.advertiser_id), name: str(x?.asset_name ?? x?.advertiser_name),
      role: up(x?.advertiser_role ?? x?.asset_role), status: str(x?.advertiser_status ?? x?.status) || null,
    }))
    .filter((a: BcAccount) => a.advertiser_id);
}

/**
 * Pixels the connected user can see in this BC. withAdmin (Aset → Pengurusan Pixel only): a BC admin also gets the
 * BC-owned Pixels the normal read leaves out (marked unshared). Linking and Batch Cipta keep the normal read only.
 */
export async function bcPixels(bid: number, bcId: string, withAdmin = false): Promise<BcPixel[]> {
  const { demo, tok, bc } = await checkBc(bid, bcId);
  if (demo)
    return [
      { pixel_id: "DEMO-PX-1", name: "Pixel Kedai Demo", code: "CDEMO1PIXEL0001", ownership: "owned" },
      { pixel_id: "DEMO-PX-2", name: "Pixel Rakan Kongsi", code: null, ownership: "shared" },
      ...(withAdmin ? [{ pixel_id: "DEMO-PX-3", name: "Pixel BC Demo", code: null, ownership: "owned" as const, unshared: true }] : []),
    ];
  const rows = await pages(bid, tok, "/bc/asset/get/", { bc_id: bcId, asset_type: "PIXEL" });
  const px: BcPixel[] = rows
    .map((x: any) => ({
      pixel_id: str(x?.asset_id ?? x?.pixel_id), name: str(x?.asset_name ?? x?.pixel_name ?? x?.name),
      code: str(x?.pixel_code ?? x?.code).trim() || null, ownership: ownershipOf(x, bcId),
    }))
    .filter((p: BcPixel) => p.pixel_id);
  // /bc/asset/get/ may leave out the Pixel Code: fill it from /pixel/list/ of a few ad accounts in this BC (read only).
  if (px.some((p) => !p.code)) {
    const codes = new Map<string, string>();
    for (const a of (await bcAccounts(bid, bcId)).slice(0, 5)) {
      const d = await get(bid, tok, "/pixel/list/", { advertiser_id: a.advertiser_id, page: 1, page_size: 20 }).catch(() => null);
      for (const x of Array.isArray(d?.pixels) ? d.pixels : []) if (x?.pixel_id && x?.pixel_code) codes.set(str(x.pixel_id), str(x.pixel_code));
      if (px.every((p) => p.code || codes.has(p.pixel_id))) break;
    }
    for (const p of px) if (!p.code) p.code = codes.get(p.pixel_id) ?? null;
  }
  // After the code fill, so these never trigger the /pixel/list/ loop (no ad account can see them yet).
  // Any refusal → the list exactly as before, no error.
  if (withAdmin && bc.role === "ADMIN")
    px.push(...(await adminPixels(bid, tok, bcId, new Set(px.map((p) => p.pixel_id))).catch(() => [])));
  return px;
}

/**
 * BC-owned Pixels only a BC admin sees: /bc/asset/get/ lists the ones assigned to the connected user, so a Pixel the
 * BC owns but hasn't shared is missing there; /bc/asset/admin/get/ lists them all. Those not in `known`, minus Pixels
 * shared in from another BC. Read only.
 */
async function adminPixels(bid: number, tok: string, bcId: string, known: Set<string>): Promise<BcPixel[]> {
  const rows = await pages(bid, tok, "/bc/asset/admin/get/", { bc_id: bcId, asset_type: "PIXEL" });
  return rows
    .map((x: any): BcPixel => ({
      pixel_id: str(x?.asset_id ?? x?.pixel_id), name: str(x?.asset_name ?? x?.pixel_name ?? x?.name),
      code: str(x?.pixel_code ?? x?.code).trim() || null, ownership: ownershipOf(x, bcId), unshared: true,
    }))
    .filter((p: BcPixel) => p.pixel_id && p.ownership !== "shared" && !known.has(p.pixel_id) && !!known.add(p.pixel_id));
}

/**
 * Ads wizard, ad account with no Pixel: the Pixels its owner BC owns, when the connected user is that BC's ADMIN —
 * the account can't use them until they're shared to it. [] for demo, a non-admin, an unknown BC or any refusal.
 */
export async function ownerBcPixels(bid: number, bcId: string): Promise<{ pixel_id: string; name: string }[]> {
  if (!/^\d{5,25}$/.test(bcId)) return [];
  try {
    const { demo, tok } = await conn(bid);
    if (demo) return [];
    if ((await readBcs(bid, tok)).find((b) => b.bc_id === bcId)?.role !== "ADMIN") return [];
    // A few lines at most under the Pixel field.
    return (await adminPixels(bid, tok, bcId, new Set())).slice(0, 10).map((p) => ({ pixel_id: p.pixel_id, name: p.name || p.code || p.pixel_id }));
  } catch {
    return [];
  }
}
/** Owned by this BC or shared to it — the owner BC id wins; otherwise the relation word. Unknown stays null. */
function ownershipOf(x: any, bcId: string): BcPixel["ownership"] {
  const owner = str(x?.owner_bc_id ?? x?.owner_bc?.bc_id ?? x?.owner_bc_info?.bc_id);
  if (owner) return owner === bcId ? "owned" : "shared";
  const rel = up(x?.relation_type ?? x?.ownership ?? x?.asset_ownership ?? x?.pixel_ownership);
  if (!rel) return null;
  if (/OTHER|PARTNER|SHARE|AGENC|CLIENT|AUTHORI/.test(rel)) return "shared";
  return /OWN|SELF/.test(rel) ? "owned" : null;
}

/** Ad accounts the Pixel is already linked to (by Pixel Code). */
export async function pixelLinks(bid: number, bcId: string, code: string): Promise<string[]> {
  const { demo, tok } = await checkBc(bid, bcId);
  if (!/^[A-Z0-9]{5,40}$/i.test(code)) throw new Error("Pixel ini tiada Kod Pixel.");
  if (demo) return code === "CDEMO1PIXEL0001" ? (await demoAccounts(bid)).slice(0, 1).map((a) => a.advertiser_id) : [];
  const d = await get(bid, tok, "/bc/pixel/link/get/", { bc_id: bcId, pixel_code: code });
  const list: any[] = [d?.list, d?.advertisers, d?.advertiser_list, d?.advertiser_ids, d?.link_list].find(Array.isArray) ?? [];
  const linked = (x: any) => {
    const rs = str(x?.relation_status ?? x?.link_status);
    return !rs || (/LINK|BOUND|ACTIVE/i.test(rs) && !/UNLINK|UNBOUND/i.test(rs));
  };
  return [...new Set(list.filter((x) => typeof x !== "object" || linked(x)).map((x) => str(typeof x === "object" ? x?.advertiser_id : x)).filter(Boolean))];
}

export async function bcMembers(bid: number, bcId: string): Promise<BcMember[]> {
  const { demo, tok } = await checkBc(bid, bcId);
  if (demo) return DEMO_MEMBERS;
  const rows = await pages(bid, tok, "/bc/member/get/", { bc_id: bcId }, 20);
  return rows.map(toMember).filter((m: BcMember) => m.user_id);
}
function toMember(x: any): BcMember {
  return {
    user_id: str(x?.user_id), name: str(x?.user_name ?? x?.name ?? x?.display_name), email: str(x?.user_email ?? x?.email) || null,
    role: up(x?.advertiser_role ?? x?.user_role ?? x?.role), status: up(x?.relation_status ?? x?.status),
  };
}

/** Members who can reach one ad account (and their role on it). */
export async function accountMembers(bid: number, bcId: string, adv: string): Promise<BcMember[]> {
  const { demo, tok } = await checkBc(bid, bcId);
  return readAccountMembers(bid, demo, tok, bcId, adv);
}
/** Who already has which of these accounts (pre-check before a bind; up to BC_LIMITS.pairs accounts). */
export async function boundPairs(bid: number, bcId: string, rawAdvs: unknown): Promise<{ advertiser_id: string; user_id: string; role: string | null }[]> {
  const { demo, tok } = await checkBc(bid, bcId);
  const advs = [...new Set<string>((Array.isArray(rawAdvs) ? rawAdvs : String(rawAdvs ?? "").split(",")).map((x: unknown) => str(x).trim()).filter(Boolean))];
  if (advs.length > BC_LIMITS.pairs) throw new Error(`Maksimum ${BC_LIMITS.pairs} akaun iklan sekali gus.`);
  const out: { advertiser_id: string; user_id: string; role: string | null }[] = [];
  for (const adv of advs) for (const m of await readAccountMembers(bid, demo, tok, bcId, adv)) out.push({ advertiser_id: adv, user_id: m.user_id, role: m.role });
  return out;
}
async function readAccountMembers(bid: number, demo: boolean, tok: string, bcId: string, adv: string): Promise<BcMember[]> {
  if (!ID_RX.test(adv)) throw new Error("Akaun iklan tidak sah.");
  if (demo) {
    const first = (await demoAccounts(bid))[0]?.advertiser_id;
    return adv === first
      ? [{ ...DEMO_MEMBERS[0], role: "ADMIN" }, { ...DEMO_MEMBERS[1], role: "OPERATOR" }]
      : [{ ...DEMO_MEMBERS[0], role: "ADMIN" }];
  }
  const rows = await pages(bid, tok, "/bc/asset/member/get/", { bc_id: bcId, asset_type: "ADVERTISER", asset_id: adv }, 20);
  return rows.map(toMember).filter((m: BcMember) => m.user_id);
}

/** Ad accounts one member can reach (and the role). */
export async function memberAccounts(bid: number, bcId: string, userId: string): Promise<BcAccount[]> {
  const { demo, tok } = await checkBc(bid, bcId);
  if (!ID_RX.test(userId)) throw new Error("Ahli tidak sah.");
  if (demo) {
    const accs = await demoAccounts(bid);
    if (userId === "DEMO-U-1") return accs;
    if (userId === "DEMO-U-2") return accs.slice(0, 1).map((a) => ({ ...a, role: "OPERATOR" }));
    return [];
  }
  const rows = await pages(bid, tok, "/bc/asset/get/", { bc_id: bcId, asset_type: "ADVERTISER", filtering: { user_id: userId } });
  return rows
    .map((x: any) => ({ advertiser_id: str(x?.asset_id), name: str(x?.asset_name), role: up(x?.advertiser_role), status: str(x?.advertiser_status) || null }))
    .filter((a: BcAccount) => a.advertiser_id);
}

/* ── Writes ─────────────────────────────────────────────────────── */

function adminOnly(bc: Bc) {
  if (bc.role !== "ADMIN") throw new Error("Hanya Admin Business Center ini boleh membuat perubahan — anda boleh melihat sahaja.");
}
const resultOf = (w: { status: string; message: string | null }): Pick<PairResult, "status" | "error"> => {
  const status: PairResult["status"] = w.status === "ok" ? "success" : w.status === "dry_run" ? "dry_run" : w.status === "blocked" ? "blocked" : "failed";
  return { status, error: status === "failed" || status === "blocked" ? (w.message ?? "Gagal").slice(0, 300) : null };
};

/** Pixel → ad accounts (LINK), one call per account. */
export async function linkPixel(bid: number, actor: Actor, bcId: string, rawCode: unknown, rawAdvs: unknown): Promise<{ results: PairResult[]; gate: Gate }> {
  const { bc } = await checkBc(bid, bcId);
  adminOnly(bc);
  const code = str(rawCode).trim();
  const pixel = (await bcPixels(bid, bcId)).find((p) => p.code === code);
  if (!pixel?.code) throw new Error("Pixel ini tiada Kod Pixel.");
  const advs = [...new Set((Array.isArray(rawAdvs) ? rawAdvs : []).map(str))];
  if (!advs.length) throw new Error("Pilih sekurang-kurangnya satu akaun iklan.");
  if (advs.length > BC_LIMITS.chunk) throw new Error(`Maksimum ${BC_LIMITS.chunk} akaun iklan setiap permintaan.`);
  const accounts = new Map((await bcAccounts(bid, bcId)).map((a) => [a.advertiser_id, a.name]));
  if (advs.some((a) => !accounts.has(a))) throw new Error("Akaun iklan ini bukan dalam Business Center ini.");
  const gate = await writeGate(bid, "smart_plus", "aset:bc");
  if (!gate.allowed) throw new Error(gate.reason ?? "Dikunci");
  const results: PairResult[] = [];
  for (const adv of advs) {
    const w = await runWrite({
      bid, actor, platform: "smart_plus", advertiserId: adv, objectType: "pixel", objectId: pixel.pixel_id, objectName: pixel.name,
      action: "pixel_link", before: null, after: { pixel_code: pixel.code, advertiser: accounts.get(adv) ?? adv, relation_status: "LINK" },
      path: "/bc/pixel/link/update/", body: { bc_id: bcId, pixel_code: pixel.code, advertiser_ids: [adv], relation_status: "LINK" },
    });
    results.push({ advertiser_id: adv, pixel_code: pixel.code, ...resultOf(w) });
  }
  return { results, gate };
}

/** Ad accounts × members, one role (bind) — or the same pairs unbound. One call per pair, no rollback. */
export async function bindPairs(
  bid: number, actor: Actor, bcId: string, op: "bind" | "unbind", rawPairs: unknown, rawRole: unknown,
): Promise<{ results: PairResult[]; gate: Gate }> {
  const { bc } = await checkBc(bid, bcId);
  adminOnly(bc);
  const seen = new Set<string>();
  const pairs = (Array.isArray(rawPairs) ? rawPairs : [])
    .map((x: any) => ({ adv: str(x?.advertiser_id), user: str(x?.user_id) }))
    .filter((x) => x.adv && x.user && !seen.has(x.adv + ":" + x.user) && seen.add(x.adv + ":" + x.user));
  if (!pairs.length) throw new Error("Pilih akaun iklan dan ahli dahulu.");
  if (pairs.length > BC_LIMITS.chunk) throw new Error(`Maksimum ${BC_LIMITS.chunk} pasangan setiap permintaan.`);
  const advs = [...new Set(pairs.map((x) => x.adv))];
  const users = [...new Set(pairs.map((x) => x.user))];
  const role = str(rawRole).toUpperCase() as BcRole;
  if (op === "bind" && !BC_ROLES.includes(role)) throw new Error("Pilih peranan.");
  const accounts = new Map((await bcAccounts(bid, bcId)).map((a) => [a.advertiser_id, a.name]));
  if (advs.some((a) => !accounts.has(a))) throw new Error("Akaun iklan ini bukan dalam Business Center ini.");
  const members = new Map((await bcMembers(bid, bcId)).map((m) => [m.user_id, m]));
  if (users.some((u) => !members.has(u))) throw new Error("Ahli ini bukan dalam Business Center ini.");
  if (op === "bind" && users.some((u) => members.get(u)!.status !== "BOUND"))
    throw new Error("Hanya ahli berstatus BOUND boleh diberi akaun iklan (jemputan PENDING atau REJECTED tidak boleh).");
  const gate = await writeGate(bid, "smart_plus", "aset:bc");
  if (!gate.allowed) throw new Error(gate.reason ?? "Dikunci");
  // Who already has each account: a bind of a pair that exists is skipped (TikTok would refuse it or quietly change
  // the role — to change a role, unbind first); an unbind of a pair with no access is skipped too.
  const { demo, tok } = await checkBcConn(bid);
  const has = new Map<string, string | null>();
  for (const adv of advs) for (const m of await readAccountMembers(bid, demo, tok, bcId, adv)) has.set(`${adv}:${m.user_id}`, m.role);
  const results: PairResult[] = [];
  for (const { adv, user: u } of pairs) {
      const key = `${adv}:${u}`;
      if (op === "bind" && has.has(key)) { results.push({ advertiser_id: adv, user_id: u, status: "skipped", error: null, note: "bound", role: has.get(key) ?? null }); continue; }
      if (op === "unbind" && !has.has(key)) { results.push({ advertiser_id: adv, user_id: u, status: "skipped", error: null, note: "no_access", role: null }); continue; }
      const m = members.get(u)!;
      const who = m.name || m.email || u;
      const w = await runWrite({
        bid, actor, platform: "smart_plus", advertiserId: adv, objectType: "bc_member", objectId: u, objectName: who,
        action: op === "bind" ? "bc_assign" : "bc_unassign",
        before: null, after: op === "bind" ? { member: who, account: accounts.get(adv) ?? adv, advertiser_role: role } : { member: who, account: accounts.get(adv) ?? adv },
        path: op === "bind" ? "/bc/asset/assign/" : "/bc/asset/unassign/",
        body: { bc_id: bcId, user_id: u, asset_type: "ADVERTISER", asset_id: adv, ...(op === "bind" ? { advertiser_role: role } : {}) },
      });
      results.push({ advertiser_id: adv, user_id: u, ...resultOf(w) });
  }
  return { results, gate };
}

/* ── TikTok accounts in a BC (Aset → Ikatan Akaun Iklan → Akaun TikTok) ─────────────── */
// Reads: /bc/asset/get/ (TT_ACCOUNT, MANAGED_BUSINESS_ACCOUNT), /bc/asset/advertiser/assigned/ (ad accounts a TikTok
// account is linked to). Writes, each through lib/adsWrite.ts: /bc/asset/account/authorization/ (a QR link the creator
// scans to give the BC "Existing posts" + "TikTok posts" — nothing changes until they approve in the TikTok app),
// /bc/asset/advertiser/assign/ and /unassign/ (TikTok account ↔ ad account, one call per account). BC Admin only.

export const TT_TYPES = ["TT_ACCOUNT", "MANAGED_BUSINESS_ACCOUNT"] as const;
export type TtType = (typeof TT_TYPES)[number];
export type BcTtAccount = { asset_id: string; name: string; type: TtType };
/** The allowlist keys of these writes (LIVE_ACTIONS); the page locks each until its own live test. */
export const TT_KEYS = { qr: "ttam:bc:creator_qr", link: "ttam:tt_account:tt_link", unlink: "ttam:tt_account:tt_unlink" } as const;
const ASSET_RX = /^[A-Za-z0-9_.:-]{3,80}$/;

const DEMO_TT: BcTtAccount[] = [
  { asset_id: "DEMO-TT-1", name: "kedai.demo.official", type: "TT_ACCOUNT" },
  { asset_id: "DEMO-TT-2", name: "creator.demo", type: "TT_ACCOUNT" },
];

export async function bcTtAccounts(bid: number, bcId: string): Promise<BcTtAccount[]> {
  const { demo, tok } = await checkBc(bid, bcId);
  if (demo) return DEMO_TT;
  const out: BcTtAccount[] = [];
  for (const type of TT_TYPES) {
    let rows: any[] = [];
    try {
      rows = await pages(bid, tok, "/bc/asset/get/", { bc_id: bcId, asset_type: type });
    } catch (e) {
      if (type === "TT_ACCOUNT") throw e; // Business-account management may be off for this BC: the TikTok accounts still show.
    }
    for (const x of rows) {
      const id = str(x?.asset_id);
      if (id && !out.some((o) => o.asset_id === id)) out.push({ asset_id: id, name: str(x?.asset_name) || id, type });
    }
  }
  return out;
}

async function checkTt(bid: number, bcId: string, assetId: string, rawType: unknown): Promise<{ demo: boolean; tok: string; bc: Bc; tt: BcTtAccount }> {
  const c = await checkBc(bid, bcId);
  if (!ASSET_RX.test(assetId)) throw new Error("Pilih akaun TikTok.");
  const type = (TT_TYPES as readonly string[]).includes(String(rawType)) ? (String(rawType) as TtType) : "TT_ACCOUNT";
  const tt = (await bcTtAccounts(bid, bcId)).find((x) => x.asset_id === assetId && x.type === type);
  if (!tt) throw new Error("Akaun TikTok ini bukan dalam Business Center ini.");
  return { ...c, tt };
}

export async function ttAccountAdvertisers(bid: number, bcId: string, assetId: string, rawType: unknown): Promise<{ advertiser_id: string; name: string }[]> {
  const { demo, tok, tt } = await checkTt(bid, bcId, assetId, rawType);
  if (demo) return [];
  const rows = await pages(bid, tok, "/bc/asset/advertiser/assigned/", { bc_id: bcId, asset_id: tt.asset_id, asset_type: tt.type });
  return rows.map((x: any) => ({ advertiser_id: str(x?.advertiser_id), name: str(x?.advertiser_name) })).filter((a) => a.advertiser_id);
}

/** A QR link a TikTok account owner scans to give this BC ad-delivery access. One call, audited; the URL itself is not stored. */
export async function creatorAuthLink(bid: number, actor: Actor, bcId: string, adsOnly: boolean): Promise<{ url: string | null; status: PairResult["status"]; error: string | null; gate: Gate }> {
  const { bc } = await checkBc(bid, bcId);
  adminOnly(bc);
  const gate = await writeGate(bid, "smart_plus", TT_KEYS.qr);
  if (!gate.allowed) throw new Error(gate.reason ?? "Dikunci");
  let url = "";
  const w = await runWrite({
    bid, actor, platform: "smart_plus", advertiserId: bcId, objectType: "bc", objectId: bcId, objectName: bc.name,
    action: "creator_qr", before: null, after: { business_center: bc.name, ads_only: adsOnly },
    path: "/bc/asset/account/authorization/", body: { bc_id: bcId, is_ads_only_mode: adsOnly },
    verify: async (_tok, data) => {
      url = str(data?.bc_auth_qr_code).trim();
      return { link_received: /^https:\/\//.test(url) };
    },
  });
  const r = resultOf(w);
  if (r.status === "success" && !/^https:\/\//.test(url)) return { url: null, status: "failed", error: "TikTok tidak memulangkan pautan QR.", gate };
  return { url: r.status === "success" ? url : null, ...r, gate };
}

/** TikTok account → ad accounts (assign), or the same links removed (unassign). One call per account, no rollback. */
export async function linkTtAccount(
  bid: number, actor: Actor, bcId: string, op: "link" | "unlink", assetId: string, rawType: unknown, rawAdvs: unknown,
): Promise<{ results: PairResult[]; gate: Gate }> {
  const { demo, tok, bc, tt } = await checkTt(bid, bcId, assetId, rawType);
  adminOnly(bc);
  const advs = [...new Set((Array.isArray(rawAdvs) ? rawAdvs : []).map(str))].filter(Boolean);
  if (!advs.length) throw new Error("Pilih sekurang-kurangnya satu akaun iklan.");
  if (advs.length > BC_LIMITS.chunk) throw new Error(`Maksimum ${BC_LIMITS.chunk} akaun iklan setiap permintaan.`);
  const accounts = new Map((await bcAccounts(bid, bcId)).map((a) => [a.advertiser_id, a.name]));
  if (advs.some((a) => !accounts.has(a))) throw new Error("Akaun iklan ini bukan dalam Business Center ini.");
  const gate = await writeGate(bid, "smart_plus", op === "link" ? TT_KEYS.link : TT_KEYS.unlink);
  if (!gate.allowed) throw new Error(gate.reason ?? "Dikunci");
  // Already linked → a link is skipped; not linked → an unlink is skipped (TikTok would refuse either).
  const linked = new Set(demo ? [] : (await pages(bid, tok, "/bc/asset/advertiser/assigned/", { bc_id: bcId, asset_id: tt.asset_id, asset_type: tt.type }))
    .map((x: any) => str(x?.advertiser_id)));
  const results: PairResult[] = [];
  for (const adv of advs) {
    if (op === "link" && linked.has(adv)) { results.push({ advertiser_id: adv, status: "skipped", error: null, note: "bound" }); continue; }
    if (op === "unlink" && !demo && !linked.has(adv)) { results.push({ advertiser_id: adv, status: "skipped", error: null, note: "no_access" }); continue; }
    const w = await runWrite({
      bid, actor, platform: "smart_plus", advertiserId: adv, objectType: "tt_account", objectId: tt.asset_id, objectName: tt.name,
      action: op === "link" ? "tt_link" : "tt_unlink", before: null,
      after: { tiktok_account: tt.name, account: accounts.get(adv) ?? adv, linked: op === "link" },
      path: op === "link" ? "/bc/asset/advertiser/assign/" : "/bc/asset/advertiser/unassign/",
      body: { bc_id: bcId, advertiser_id: adv, asset_id: tt.asset_id, asset_type: tt.type },
      verify: async (vt) => {
        // runWrite already runs verify inside the brand's TikTok rate-limit context.
        const now = await ttFetch("/bc/asset/advertiser/assigned/", {
          token: vt, bigIntSafe: true, query: { bc_id: bcId, asset_id: tt.asset_id, asset_type: tt.type, page: 1, page_size: 50 },
        }).catch(() => null);
        const list = Array.isArray(now?.list) ? now.list.map((x: any) => str(x?.advertiser_id)) : null;
        return list ? { linked_now: list.includes(adv) } : { linked_now: null };
      },
    });
    results.push({ advertiser_id: adv, ...resultOf(w) });
  }
  return { results, gate };
}
