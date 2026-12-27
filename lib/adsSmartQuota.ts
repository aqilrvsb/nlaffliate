import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { getConn } from "@/lib/adsSmart";

/**
 * Smart+ active-campaign quota — /smart_plus/campaign/quota/get/ (TikTok What's New, 18 Dec 2026): how many Upgraded
 * Smart+ campaigns an ad account may have active ({ available_quota, total_quota, used_quota, used_campaign_ids }).
 * From 1 Jan 2027 every new Sales / Lead / App campaign is Smart+, and TikTok asks callers not to retry once the quota
 * is full (pause one first). Salin Iklan, Batch Cipta and Cipta Iklan read it in their preview, so a person sees it
 * before the last step turns copies on. Read only (probe on QASTCADE COMEBACK 1, 27 Dec 2026: 200 / 200 free).
 * A failed read or a demo brand gives no warning — it never blocks a copy.
 */
export type SmartQuota = { available: number; total: number; used: number };
export type QuotaNeed = { adv: string; name: string; on: boolean };

const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const MAX_ACCOUNTS = 10;

async function readQuota(bid: number, token: string, adv: string): Promise<SmartQuota | null> {
  try {
    const d = await withTtContext(bid, "ui", 10_000, () => ttFetch("/smart_plus/campaign/quota/get/", { token, query: { advertiser_id: adv } }));
    const available = num(d?.available_quota);
    if (available == null) return null;
    const used = num(d?.used_quota) ?? 0;
    return { available, used, total: num(d?.total_quota) ?? available + used };
  } catch {
    return null;
  }
}

/**
 * One warning per ad account whose new Smart+ campaigns exceed its free quota. `needs` = one row per new Smart+
 * campaign (copies into an existing campaign don't count); `on` = the copy is turned on at the end.
 */
export async function smartQuotaWarnings(bid: number, needs: QuotaNeed[]): Promise<string[]> {
  if (!needs.length) return [];
  const conn = await getConn(bid).catch(() => null);
  if (!conn || conn.demo || !conn.access_token_enc) return [];
  let token: string;
  try { token = decryptToken(conn.access_token_enc); } catch { return []; }
  const per = new Map<string, { name: string; on: number; off: number }>();
  for (const x of needs) {
    const p = per.get(x.adv) ?? { name: x.name || x.adv, on: 0, off: 0 };
    if (x.on) p.on++; else p.off++;
    per.set(x.adv, p);
  }
  const out: string[] = [];
  for (const [adv, p] of [...per.entries()].slice(0, MAX_ACCOUNTS)) {
    const q = await readQuota(bid, token, adv);
    if (!q) continue;
    if (p.on > q.available)
      out.push(`${p.name} · Kuota kempen Smart+ aktif: baki ${q.available} daripada ${q.total} — ${p.on} salinan akan dihidupkan. Yang melebihi baki gagal dihidupkan; hentikan sementara kempen Smart+ lama dahulu, atau cipta salinan dalam keadaan tidak aktif.`);
    else if (p.on + p.off > q.available)
      out.push(`${p.name} · Kuota kempen Smart+ aktif: baki ${q.available} daripada ${q.total} — salinan yang tidak aktif hanya boleh dihidupkan selepas ada ruang.`);
  }
  return out;
}
