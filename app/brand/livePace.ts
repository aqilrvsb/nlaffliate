import type { TFn } from "@/lib/i18n";
import type { Pacing } from "@/lib/livePacing";
import { fmtRM } from "@/lib/format";

/**
 * M8 — pacing chips for one LIVE card on the LIVE Sekarang wall. Notify only: they never change
 * anything. Rules (owner spec):
 *   budget    today's spend > 80% of the campaign's daily budget (100% = "Bajet habis")
 *   zero      on air 20+ min with a GMV Max room still at RM0 spend
 *   roi       this LIVE's ROI < 90% of the Target ROI (only once it has spent RM20, so the first
 *             minutes of a LIVE don't raise it)
 *   asset     Seller Center shows the LIVE (15+ min) but GMV Max has no room for it while a LIVE
 *             campaign of the account is ON — TikTok Ads Manager says "Asset is not available"
 *   maxdeliv  Max Delivery campaign with no end time
 * Ad data is judged only when the room was synced in the last 8 minutes.
 */
export type PaceChip = { key: string; label: string; tip: string; red: boolean };
export type PaceCard = {
  account: string; username: string | null; nickname: string | null; started: string;
  room: { campaign_id: string; campaign_name: string | null; cost: number; roi: number; synced_at: string | null; ended_at: string | null; tt_account_name: string | null } | null;
};

const wallMs = (s: string) => Date.parse(`${s}Z`);
const key = (s: string | null | undefined) => (s ?? "").trim().replace(/^@/, "").toLowerCase();
export const ROI_MIN_SPEND = 20;

export function paceIndex(list: Pacing[] | null | undefined) {
  const byCamp = new Map<string, Pacing>();
  const byAcc = new Map<string, Pacing[]>();
  for (const p of list ?? []) {
    byCamp.set(p.campaign_id, p);
    const k = key(p.account);
    if (k && p.status === "ENABLE") byAcc.set(k, [...(byAcc.get(k) ?? []), p]);
  }
  return { byCamp, byAcc };
}

/** `now` = Malaysia wall time "YYYY-MM-DDTHH:MM:SS" (same clock as the card times). */
export function paceChips(c: PaceCard, idx: ReturnType<typeof paceIndex>, withAds: boolean, now: string, t: TFn): PaceChip[] {
  if (!withAds) return [];
  const nowMs = wallMs(now);
  const onMin = Math.floor((nowMs - wallMs(c.started)) / 60_000);
  const out: PaceChip[] = [];
  const r = c.room;
  if (r) {
    if (r.ended_at || !r.synced_at || nowMs - wallMs(r.synced_at) > 8 * 60_000) return out;
    const p = idx.byCamp.get(r.campaign_id);
    const camp = r.campaign_name || p?.name || r.campaign_id;
    if (r.cost <= 0 && onMin >= 20)
      out.push({ key: "zero", red: true, label: t("RM0 iklan {n} min", { n: onMin }),
        tip: t("LIVE sudah {n} minit tetapi spend iklan masih RM0. Semak bajet, baki akaun iklan dan status kempen \"{c}\".", { n: onMin, c: camp }) });
    if (p?.budget && p.budget > 0) {
      const total = p.budget + (p.boost_budget ?? 0); // boosts carry their own budget
      const pct = Math.round((p.spend_today / total) * 100);
      if (pct >= 100)
        out.push({ key: "budget", red: true, label: t("Bajet habis"),
          tip: t("Kempen \"{c}\" sudah guna {s} daripada bajet harian {b} ({p}%). Iklan berhenti bila bajet habis.", { c: camp, s: fmtRM(p.spend_today), b: fmtRM(total), p: pct }) });
      else if (pct > 80)
        out.push({ key: "budget", red: false, label: t("Bajet {p}%", { p: pct }),
          tip: t("Kempen \"{c}\" sudah guna {s} daripada bajet harian {b} ({p}%). Iklan berhenti bila bajet habis.", { c: camp, s: fmtRM(p.spend_today), b: fmtRM(total), p: pct }) });
    }
    // Judged against the target TikTok aims for today: the promotion-days one while it applies.
    const aim = p?.promo_target ?? p?.target ?? null;
    if (p && p.bid_type !== "NO_BID" && aim && aim > 0 && r.cost >= ROI_MIN_SPEND && r.roi < aim * 0.9)
      out.push(p.promo_target
        ? { key: "roi", red: false, label: t("ROI {x} < sasaran {y} (hari promosi)", { x: r.roi.toFixed(2), y: aim.toFixed(2) }),
            tip: t("ROI LIVE ini {x}, bawah 90% daripada sasaran hari promosi {y} (sasaran asas {b}; spend {s}).", { x: r.roi.toFixed(2), y: aim.toFixed(2), b: (p.target ?? 0).toFixed(2), s: fmtRM(r.cost) }) }
        : { key: "roi", red: false, label: t("ROI {x} < sasaran {y}", { x: r.roi.toFixed(2), y: aim.toFixed(2) }),
            tip: t("ROI LIVE ini {x}, bawah 90% daripada sasaran {y} (spend {s}).", { x: r.roi.toFixed(2), y: aim.toFixed(2), s: fmtRM(r.cost) }) });
    if (p?.bid_type === "NO_BID" && p.no_end === true)
      out.push({ key: "maxdeliv", red: false, label: t("Max Delivery tanpa masa tamat"),
        tip: t("Kempen \"{c}\" guna Max Delivery tanpa masa tamat: ia terus belanja sehingga bajet habis. Tetapkan masa tamat di TikTok Ads Manager.", { c: camp }) });
  } else if (onMin >= 15) {
    const keys = new Set([c.username, c.account, c.nickname].map(key).filter(Boolean));
    const on = [...keys].flatMap((k) => idx.byAcc.get(k) ?? []);
    // Every ON campaign of the account has already spent its daily budget: that is why no ad room.
    const spent = on.find((p) => p.budget && p.budget > 0 && p.spend_today >= p.budget);
    if (on.length && on.every((p) => p.budget && p.budget > 0 && p.spend_today >= p.budget) && spent)
      out.push({ key: "budget", red: true, label: t("Bajet habis"),
        tip: t("Kempen \"{c}\" sudah guna {s} daripada bajet harian {b} ({p}%). Iklan berhenti bila bajet habis.",
          { c: spent.name || spent.campaign_id, s: fmtRM(spent.spend_today), b: fmtRM(spent.budget!), p: Math.round((spent.spend_today / spent.budget!) * 100) }) });
    else if (on.length)
      out.push({ key: "asset", red: true, label: t("Iklan tak sampai LIVE"),
        tip: t("Kempen LIVE GMV Max \"{c}\" ON, tetapi TikTok belum kaitkan iklan dengan LIVE ini (Ads Manager: \"Asset is not available\"). Pastikan host LIVE pada akaun TikTok kempen itu.", { c: on[0].name || on[0].campaign_id }) });
  }
  return out.sort((a, b) => Number(b.red) - Number(a.red));
}
