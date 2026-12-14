import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * PROBE (read-only, temporary): can the brand's current TikTok token read the top-up balance
 * of its ticked GMV Max ad accounts? GET → advertiser/info (balance, owner_bc_id, status);
 * &bc=1 also tries the Business Center advertiser/balance/get/ per owner BC.
 * Returns only account ids/names, money fields and TikTok error codes — never tokens or
 * contact fields. To be replaced by the LIVE Sekarang balance feature (or removed).
 */
type Err = { code: number | null; message: string };
const err = (e: any): Err => ({ code: Number.isFinite(Number(e?.code)) ? Number(e.code) : null, message: String(e?.message ?? e).slice(0, 200) });
const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

export async function GET(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const conn = await db
    .prepare("SELECT demo, access_token_enc, scope FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; access_token_enc: string | null; scope: string | null }>(bid);
  if (!conn || conn.demo || !conn.access_token_enc) return NextResponse.json({ ok: false, reason: "no_ads" });
  const token = decryptToken(conn.access_token_enc);
  const links = await db
    .prepare("SELECT DISTINCT advertiser_id, advertiser_name FROM tiktok_ads_links WHERE brand_user_id = ? AND selected ORDER BY advertiser_name")
    .all<{ advertiser_id: string; advertiser_name: string }>(bid);
  const ids = links.map((l) => l.advertiser_id);

  let info: any[] = [];
  let infoErr: Err | null = null;
  try {
    const d = await ttFetch("/advertiser/info/", {
      token, query: { advertiser_ids: ids, fields: ["advertiser_id", "name", "currency", "balance", "owner_bc_id", "status", "role"] },
    });
    info = (d.list ?? []).map((a: any) => pick(a, ["advertiser_id", "name", "currency", "balance", "owner_bc_id", "status", "role"]));
  } catch (e) {
    infoErr = err(e);
  }

  const bc: Record<string, unknown> = {};
  if (new URL(req.url).searchParams.get("bc") === "1") {
    const bcs = [...new Set(info.map((a) => a.owner_bc_id).filter(Boolean).map(String))];
    for (const id of bcs) {
      try {
        const d = await ttFetch("/advertiser/balance/get/", { token, query: { bc_id: id, page: 1, page_size: 50 } });
        const list = (d.advertiser_account_list ?? d.list ?? []) as any[];
        bc[id] = {
          total: list.length,
          mine: list
            .filter((a) => ids.includes(String(a.advertiser_id)))
            .map((a) => pick(a, [
              "advertiser_id", "advertiser_name", "advertiser_status", "advertiser_type", "currency",
              "account_balance", "valid_account_balance", "frozen_balance", "cash_balance", "valid_cash_balance",
              "grant_balance", "valid_grant_balance", "transferable_amount", "budget_mode", "budget", "budget_cost", "budget_remaining",
            ])),
          keys: Object.keys(list[0] ?? {}).filter((k) => !/contact|email|phone|company|license|address/i.test(k)),
        };
      } catch (e) {
        bc[id] = { error: err(e) };
      }
    }
  }

  return NextResponse.json(
    { ok: true, scope_count: (conn.scope ?? "").split(/[,\s]+/).filter(Boolean).length, ticked: links, info, info_error: infoErr, bc },
    { headers: { "cache-control": "private, no-store" } }
  );
}
