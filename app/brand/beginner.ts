import type { GmvCampaign } from "@/lib/adsControl";
import { aovOf, breakEvenRoi, type Margin } from "@/lib/margin";

/**
 * "Apa patut saya buat?" — fixed rules over the campaign's own numbers (no AI, no TikTok call).
 * Every text is a fixed BM sentence (an i18n key) with {vars}; the caller formats money / dates.
 * Thresholds match the Tindakan rules: spend ≥ RM50 with no sales, ROI under 90% of the target
 * after RM100, ROI ≥ 1.3× target with ≥ 80% of the daily budget used.
 */
export type Advice = {
  tone: "ok" | "info" | "warn" | "bad";
  text: string;
  vars?: Record<string, string | number>;
  /** The one button that helps (opens the normal confirm flow; nothing is sent by itself). */
  act?: "budget_roi" | "status" | "diagnose";
};

/**
 * H6: spend far below the budget → offer "Kenapa tak spend?". Active campaigns only.
 *   Product: today under 20% of the daily budget after 12:00 MYT, or the 7 days under 30% of 7 × budget.
 *   LIVE (judged per LIVE session, never per calendar day — owner rule): the account is on air now
 *   and this session spent under 20% of the daily budget after 30 min; or there were LIVE days in the
 *   7-day window but spend on those days is under 30% of budget × LIVE days. No LIVE in 7 days → no
 *   button (the card says why instead — see noLive7).
 * A budget with no RM value (currency without a rate) offers the check — the currency row explains it.
 */
export function lowSpend(c: GmvCampaign, now: number): boolean {
  if (c.status !== "ENABLE") return false;
  const b = c.budget_rm;
  if (c.type === "LIVE" && c.live_rule) {
    const r = c.live_rule;
    if (b == null || b <= 0) return c.budget != null && c.budget > 0 && (!!r.on_air || r.days7 > 0);
    if (r.on_air && r.on_air.mins >= 30 && r.on_air.spend < 0.2 * b) return true;
    return r.days7 > 0 && r.spend_live_days < 0.3 * b * r.days7;
  }
  if (b == null || b <= 0) return c.budget != null && c.budget > 0;
  const hour = new Date(now + 8 * 3600_000).getUTCHours();
  return (hour >= 12 && c.today.spend < 0.2 * b) || c.d7.spend < 0.3 * 7 * b;
}

/** An active LIVE campaign whose account had no LIVE at all in 7 days (and isn't on air now). */
export function noLive7(c: GmvCampaign): boolean {
  return c.status === "ENABLE" && c.type === "LIVE" && !!c.live_rule && !c.live_rule.on_air && c.live_rule.days7 === 0;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
/** Break-even + 10 %, rounded UP to one decimal (TikTok takes ROI targets to 1 dp). */
export const safeRoi = (be: number) => Math.ceil(be * 1.1 * 10) / 10;

export const isLearning = (c: GmvCampaign, now: number) => !!c.learn_until && Date.parse(c.learn_until) > now;

/** "YYYY-MM-DDTHH:MM:SSZ" → "DD-MM HH:mm" in Malaysia time. */
export function fmtMyt(iso: string): string {
  const d = new Date(Date.parse(iso) + 8 * 3600_000).toISOString();
  return `${d.slice(8, 10)}-${d.slice(5, 7)} ${d.slice(11, 16)}`;
}

export function advise(
  c: GmvCampaign, m: Margin | null, now: number,
  fmt: { money: (n: number) => string; rm: (n: number) => string },
): Advice[] {
  if (c.status === "DELETE") return [];
  const target = c.bid_type === "NO_BID" ? null : c.roas_bid;
  const be = m ? breakEvenRoi(m, aovOf(c.d7.gmv, c.orders_d7)) : null;
  const under = !!m && target != null && (be == null || target < be);
  const roi7 = c.d7.roas;
  const out: Advice[] = [];

  if (isLearning(c, now)) {
    out.push({ tone: "info", text: "Kempen dalam fasa belajar sehingga {d} MYT. Biarkan dulu — elak ubah ROI atau bajet.", vars: { d: fmtMyt(c.learn_until!) } });
    if (under && be != null)
      out.push({ tone: "bad", act: "budget_roi", text: "Tetapi ROI target {t} bawah pulang modal ≈ {b}. Jika mahu ubah, naikkan terus ke {s} sekali sahaja.",
        vars: { t: r2(target!), b: r2(be), s: safeRoi(be) } });
    return out;
  }

  if (c.status !== "ENABLE") {
    if (target != null && c.d7.spend > 0 && roi7 != null && roi7 >= target)
      out.push({ tone: "ok", act: "status", text: "Kempen dihentikan sementara, tetapi ROI 7 hari {r} capai target {t}. Boleh aktifkan semula.", vars: { r: r2(roi7), t: r2(target) } });
    else out.push({ tone: "info", text: "Kempen dihentikan sementara. Aktifkan bila produk atau LIVE sudah sedia." });
    return out;
  }

  if (under)
    out.push(be == null
      ? { tone: "bad", text: "Margin anda tidak cukup untuk tampung yuran TikTok — kempen ini dijangka rugi pada apa-apa ROI." }
      : { tone: "bad", act: "budget_roi", text: "ROI target {t} bawah pulang modal ≈ {b}. Naikkan ROI target ke sekurang-kurangnya {s} supaya tidak rugi.",
          vars: { t: r2(target!), b: r2(be), s: safeRoi(be) } });

  if (c.today.spend >= 50 && c.today.gmv === 0)
    out.push({ tone: "bad", text: "Belanja {s} hari ini tanpa jualan. Semak video / LIVE kempen ini; jika berterusan sehingga esok, naikkan ROI target sedikit.",
      vars: { s: fmt.rm(c.today.spend) } });
  else if (target != null && c.d7.spend >= 100 && roi7 != null && roi7 < target * 0.9)
    out.push(be != null && !under
      ? { tone: "warn", text: "ROI 7 hari {r} bawah target {t}. TikTok akan perlahankan belanja sendiri — biarkan, atau turunkan ROI target sedikit jika mahu lebih jualan (jangan bawah pulang modal ≈ {b}).",
          vars: { r: r2(roi7), t: r2(target), b: r2(be) } }
      : { tone: "warn", text: "ROI 7 hari {r} bawah target {t}. TikTok akan perlahankan belanja sendiri — biarkan, atau turunkan ROI target sedikit jika mahu lebih jualan.",
          vars: { r: r2(roi7), t: r2(target) } });
  else if (roi7 != null && c.budget_rm && c.budget && c.today.spend >= 0.8 * c.budget_rm
    // Max Delivery has no target: only with a margin set, and well above break-even.
    && (target == null ? be != null && roi7 >= be * 1.3 : roi7 >= target * 1.3))
    out.push({ tone: "ok", act: "budget_roi", text: "ROI 7 hari {r} baik dan bajet hari ini hampir habis. Naikkan bajet sedikit (≤30% sehari), cth. {a} → {b}.",
      vars: { r: r2(roi7), a: fmt.money(c.budget), b: fmt.money(Math.round(c.budget * 1.3)) } });
  else if (c.d7.spend === 0 && c.today.spend === 0)
    out.push({ tone: "warn", text: "Kempen aktif tetapi tiada belanja dalam 7 hari. Semak status kempen dan video / LIVE di TikTok Ads Manager." });

  if (!out.length) out.push({ tone: "ok", text: "Tiada tindakan diperlukan — prestasi dalam julat. Biarkan TikTok terus belajar." });
  return out.slice(0, 2);
}
