import { NextResponse } from "next/server";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT, serverText } from "@/lib/i18nServer";
import {
  BC_LIMITS, BC_ROLES, accountMembers, bcAccounts, boundPairs, bcList, bcMembers, bcPixels, bindPairs, linkPixel, memberAccounts, pixelLinks,
} from "@/lib/adsBc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One write call = up to BC_LIMITS.chunk pairs plus the BC reads that check them.
export const maxDuration = 120;

/**
 * Aset → Pengurusan Pixel and Aset → Ikatan Akaun Iklan (lib/adsBc.ts). Brand login only (a marketer never sees Aset).
 *   GET                                               → Business Centers (+ your role), write gate, limits
 *   GET ?view=accounts|pixels|members&bc_id=           → ad accounts / Pixels / members of one BC
 *                                                        (pixels: a BC admin also gets the BC-owned ones not shared yet)
 *   GET ?view=pixel_links&bc_id=&code=                 → ad accounts the Pixel is linked to
 *   GET ?view=account_members&bc_id=&advertiser_id=    → members who can reach one ad account
 *   GET ?view=member_accounts&bc_id=&user_id=          → ad accounts one member can reach
 *   GET ?view=bound&bc_id=&advertiser_ids=a,b          → existing account × member pairs (a bind skips them)
 *   POST { op: "pixel_link", bc_id, pixel_code, advertiser_ids } → /bc/pixel/link/update/ LINK, one call per account
 *   POST { op: "bind" | "unbind", bc_id, pairs: [{ advertiser_id, user_id }], role } → /bc/asset/assign|unassign/
 */
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const sp = new URL(req.url).searchParams;
  const bid = ctx.brandUserId;
  const bc = String(sp.get("bc_id") ?? "");
  try {
    switch (sp.get("view")) {
      case "accounts": return NextResponse.json({ accounts: await bcAccounts(bid, bc) }, NO_STORE);
      case "pixels": return NextResponse.json({ pixels: await bcPixels(bid, bc, true) }, NO_STORE);
      case "members": return NextResponse.json({ members: await bcMembers(bid, bc) }, NO_STORE);
      case "pixel_links": return NextResponse.json({ advertiser_ids: await pixelLinks(bid, bc, String(sp.get("code") ?? "")) }, NO_STORE);
      case "account_members": return NextResponse.json({ members: await accountMembers(bid, bc, String(sp.get("advertiser_id") ?? "")) }, NO_STORE);
      case "bound": return NextResponse.json({ pairs: await boundPairs(bid, bc, String(sp.get("advertiser_ids") ?? "")) }, NO_STORE);
      case "member_accounts": return NextResponse.json({ accounts: await memberAccounts(bid, bc, String(sp.get("user_id") ?? "")) }, NO_STORE);
      default: {
        const r = await bcList(bid);
        return NextResponse.json({ ...r, limits: BC_LIMITS, roles: BC_ROLES }, NO_STORE);
      }
    }
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => null);
  const actor = { id: me.id, name: me.name, role: ctx.viaAdmin ? "admin" : me.role };
  const bc = String(b?.bc_id ?? "");
  try {
    let r;
    if (b?.op === "pixel_link") r = await linkPixel(ctx.brandUserId, actor, bc, b?.pixel_code, b?.advertiser_ids);
    else if (b?.op === "bind" || b?.op === "unbind") r = await bindPairs(ctx.brandUserId, actor, bc, b.op, b?.pairs, b?.role);
    else return NextResponse.json({ error: t("Permintaan tidak sah.") }, { status: 400 });
    return NextResponse.json({
      mode: r.gate.mode, demo: r.gate.demo,
      results: r.results.map((x) => ({ ...x, error: x.error ? serverText(x.error) : null })),
    });
  } catch (e: any) {
    return NextResponse.json({ error: serverText(String(e?.message || e)) }, { status: 400 });
  }
}
