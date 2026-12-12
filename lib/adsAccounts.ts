import db from "@/lib/db";
import { TikTokError, listAdvertisers, listGmvMaxStores } from "@/lib/tiktokAds";

/**
 * List the ad accounts (and their GMV Max stores) a TikTok for Business token
 * can see, upsert them into the Sambungan picker, and record TikTok's actual
 * answer on the connection (accounts_info / accounts_error), so the UI can
 * tell a real "0 ad accounts" apart from an API error — "TikTok menolak: …".
 *
 * Used by the OAuth callback, the "Semak semula akaun iklan" button, and the
 * cron (hourly while a real connection still has no ad accounts).
 */
export type AccountsResult = {
  advertisers: number; stores: number; usable: number; autoSelected: boolean;
  info: string; error: string | null;
};

const why = (e: any) => {
  const m = String(e?.message || e).slice(0, 160);
  if (e instanceof TikTokError)
    return `${m} (kod ${e.code}${e.requestId ? `, request_id ${e.requestId}` : ""})`;
  return m;
};

export async function refreshAdAccounts(bid: number, token: string, fallbackIds: string[] = []): Promise<AccountsResult> {
  const errors: string[] = [];
  let advertisers: { advertiser_id: string; advertiser_name: string }[] = [];
  let info: string;
  try {
    const r = await listAdvertisers(token);
    advertisers = r.list;
    info = `advertiser/get: ${r.list.length} akaun iklan${r.requestId ? ` (request_id ${r.requestId})` : ""}`;
  } catch (e: any) {
    errors.push(`TikTok menolak senarai akaun iklan: ${why(e)}`);
    // The token response also names the authorised advertisers — use them if listing failed.
    advertisers = fallbackIds.map((id) => ({ advertiser_id: id, advertiser_name: id }));
    info = `advertiser/get gagal; ${fallbackIds.length} ID akaun dari token`;
  }

  const pairs: { adv: string; advName: string; store: string; storeName: string | null; ok: boolean }[] = [];
  for (const a of advertisers.slice(0, 30)) {
    let stores: Awaited<ReturnType<typeof listGmvMaxStores>> = [];
    try {
      stores = await listGmvMaxStores(token, a.advertiser_id);
    } catch (e: any) {
      errors.push(`Senarai kedai GMV Max (${a.advertiser_name}): ${why(e)}`);
    }
    if (stores.length === 0)
      pairs.push({ adv: a.advertiser_id, advName: a.advertiser_name, store: "", storeName: null, ok: false });
    for (const s of stores)
      pairs.push({ adv: a.advertiser_id, advName: a.advertiser_name, store: s.store_id, storeName: s.store_name, ok: s.is_gmv_max_available });
  }
  const stores = pairs.filter((p) => p.store).length;
  const usable = pairs.filter((p) => p.store && p.ok);
  if (advertisers.length) info += ` · ${stores} kedai GMV Max (${usable.length} boleh dipilih)`;

  // Upsert, keeping whatever the brand already ticked.
  for (const p of pairs) {
    await db
      .prepare(
        `INSERT INTO tiktok_ads_links (brand_user_id, advertiser_id, advertiser_name, store_id, store_name, gmv_max_available, selected)
         VALUES (?, ?, ?, ?, ?, ?, false)
         ON CONFLICT (brand_user_id, advertiser_id, store_id) DO UPDATE
           SET advertiser_name = EXCLUDED.advertiser_name, store_name = EXCLUDED.store_name,
               gmv_max_available = EXCLUDED.gmv_max_available`
      )
      .run(bid, p.adv, p.advName, p.store, p.storeName, p.ok);
  }

  // Exactly one usable pair and nothing ticked yet: tick it.
  let autoSelected = false;
  if (usable.length === 1) {
    const ticked = await db
      .prepare("SELECT 1 AS x FROM tiktok_ads_links WHERE brand_user_id = ? AND selected LIMIT 1")
      .get(bid);
    if (!ticked) {
      await db
        .prepare("UPDATE tiktok_ads_links SET selected = true WHERE brand_user_id = ? AND advertiser_id = ? AND store_id = ?")
        .run(bid, usable[0].adv, usable[0].store);
      autoSelected = true;
    }
  }

  const error = errors.length ? [...new Set(errors)].join(" · ").slice(0, 500) : null;
  await db
    .prepare(
      `UPDATE tiktok_ads_connections SET accounts_checked_at = now(), accounts_info = ?, accounts_error = ?
        WHERE brand_user_id = ?`
    )
    .run(info.slice(0, 300), error, bid);
  return { advertisers: advertisers.length, stores, usable: usable.length, autoSelected, info, error };
}
