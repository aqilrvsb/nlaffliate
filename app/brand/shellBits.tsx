"use client";

/**
 * The small pieces the brand shell shows on every page (header bell, balance chips, reconnect
 * button, role context, LIVE card badges). Kept apart from the big tab modules (tabsAds,
 * gmvRules, adsAccessUi, tabsInsight re-export them) so each tab can load only when opened.
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, Loader2, Plug, Wallet } from "lucide-react";
import { fmtRM, fmtNum } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { GmvAccount } from "@/lib/adsControl";
import { alertDialog, confirmDialog } from "@/lib/swal";
import { useJson } from "./kit";

export type AdsRole = "brand" | "marketer";
export const AdsRoleCtx = createContext<AdsRole>("brand");
export const useAdsRole = () => useContext(AdsRoleCtx);


export const money = (n: number | null | undefined, cur: string) =>
  n == null ? "—" : cur === "MYR" ? fmtRM(n) : cur ? `${cur} ${fmtNum(n, 2)}` : fmtNum(n, 2);

/** Days of spend the balance still covers: red < 1, amber < 3. */
export function daysTone(d: number | null) {
  if (d == null) return "bg-slate-100 text-slate-700";
  if (d < 1) return "bg-red-100 text-red-800";
  if (d < 3) return "bg-amber-100 text-amber-900";
  return "bg-emerald-100 text-emerald-800";
}
export const daysText = (d: number | null, t: TFn) =>
  d == null ? t("Baki ≈ — hari") : d < 1 ? t("Baki < 1 hari") : t("Baki ≈ {n} hari", { n: d < 10 ? d.toFixed(1) : Math.round(d) });

/**
 * "Sambung semula" — opens TikTok's ads authorisation at once (no Putuskan step). The callback
 * swaps in the new token in place, so every report, link and history row is kept.
 */
export function ReconnectAdsButton({ className = "btn" }: { className?: string }) {
  const role = useAdsRole();
  return role === "marketer" ? null : <ReconnectAdsButtonInner className={className} />;
}

/**
 * Before TikTok's consent page (TikTok's own page — we cannot tick for the brand): tick EVERY ad
 * account and permission. Unticked accounts are checked on return and named on Sambungan.
 */
export async function tickAllFirst(t: (k: string) => string): Promise<boolean> {
  return confirmDialog({
    title: t("Sebelum ke TikTok: tanda SEMUA akaun iklan"),
    text: t("Di halaman kebenaran TikTok, tanda SEMUA akaun iklan dalam senarai dan semua kebenaran yang diminta. Akaun iklan yang tidak ditanda tidak dapat dibaca, jadi belanja iklannya tidak masuk laporan. Selepas kembali ke sini, sistem semak sendiri dan beritahu jika masih ada akaun dalam Business Center kedai anda yang tertinggal."),
    confirmText: t("Teruskan ke TikTok"),
  });
}

function ReconnectAdsButtonInner({ className }: { className: string }) {
  const t = useT();
  const tx = useText();
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!(await tickAllFirst(t))) return;
    setBusy(true);
    try {
      const res = await fetch("/api/tiktok-ads/connect", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.url) throw new Error(d.error || t("Gagal."));
      window.location.href = d.url;
    } catch (e: any) {
      setBusy(false);
      await alertDialog({ title: t("Tidak berjaya"), text: tx(e?.message) || t("Ralat."), variant: "warning" });
    }
  }
  return (
    <button type="button" className={className} onClick={go} disabled={busy}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plug className="h-4 w-4" aria-hidden="true" />}
      {t("Sambung semula")}
    </button>
  );
}

/* ── Balance chips on LIVE Sekarang ─────────────────────────────── */

export function AdsBalanceChips({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { data, reload } = useJson<{ demo: boolean; accounts: GmvAccount[] }>("/api/brand/ads/gmv?accounts=1");
  useEffect(() => {
    const id = setInterval(reload, 5 * 60_000);
    return () => clearInterval(id);
  }, [reload]);
  // Accounts that spend (all of them when none spent in 7 days).
  const all = data?.accounts ?? [];
  const list = all.some((a) => a.avg7_rm > 0) ? all.filter((a) => a.avg7_rm > 0) : all;
  if (!list.length) return null;
  const muted = "chip !py-1 bg-slate-100 text-slate-700";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {list.map((a) =>
        a.balance == null ? (
          <button key={a.advertiser_id} type="button" onClick={() => goTab("sambungan")} className={muted}>
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="pv max-w-[10rem] truncate">{a.advertiser_name}</span>
            <span>· {t("Baki: sambung semula untuk lihat")}</span>
          </button>
        ) : a.balance_note === "zero_spending" ? (
          <button key={a.advertiser_id} type="button" onClick={() => goTab("run-gmv")} className={muted}
            title={t("TikTok laporkan baki 0 tetapi akaun ini masih berbelanja — dana mungkin dari kredit atau Business Center. Semak baki di TikTok Ads Manager.")}>
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="pv max-w-[10rem] truncate">{a.advertiser_name}</span>
            <span>· {t("Baki: semak di TikTok Ads Manager")}</span>
          </button>
        ) : (
          <button key={a.advertiser_id} type="button" onClick={() => goTab("run-gmv")}
            className={`chip !py-1 ${daysTone(a.days_left)}`} title={t("Baki akaun iklan · purata belanja 7 hari {v}/hari", { v: fmtRM(a.avg7_rm) })}>
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="pv max-w-[10rem] truncate">{a.advertiser_name}</span>
            <span className="tabular-nums">{money(a.balance, a.currency)}</span>
            <span>· {daysText(a.days_left, t)}</span>
          </button>
        ))}
    </div>
  );
}

/** The badge a LIVE-account action puts on that account's LIVE Sekarang card. */
export const BADGE: Record<string, { label: string; cls: string }> = {
  burn: { label: "Spend tanpa jualan", cls: "bg-red-100 text-red-800" },
  low_roas: { label: "ROAS rendah", cls: "bg-red-100 text-red-800" },
  nosale: { label: "Tiada jualan", cls: "bg-red-100 text-red-800" },
  budget: { label: "Bajet hampir habis", cls: "bg-amber-100 text-amber-900" },
  gap: { label: "Iklan berhenti", cls: "bg-amber-100 text-amber-900" },
  scale: { label: "Prestasi tinggi — tambah bajet", cls: "bg-emerald-100 text-emerald-800" },
  organic: { label: "Laku tanpa iklan", cls: "bg-emerald-100 text-emerald-800" },
  top: { label: "Akaun terbaik", cls: "bg-emerald-100 text-emerald-800" },
};

/** "2026-12-17 14:05:09.123+00" → "17/12 22:05" (MYT). */
export function myt(ts: string | null | undefined): string {
  if (!ts) return "—";
  // Postgres timestamptz text: "2026-12-17 14:05:09.123456+00" → ISO the browser can parse.
  const d = new Date(ts.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1").replace(/([+-]\d{2})$/, "$1:00"));
  if (Number.isNaN(d.getTime())) return ts;
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const g = (k: string) => p.find((x) => x.type === k)?.value ?? "";
  return `${g("day")}/${g("month")} ${g("hour")}:${g("minute")}`;
}

/* ── Bell ───────────────────────────────────────────────────────── */

type Notif = { id: number; kind: string; title: string; body: string | null; link: string | null; created_at: string; read: boolean };

export function NotifBell() {
  const t = useT();
  const router = useRouter();
  const [d, setD] = useState<{ unread: number; items: Notif[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/notifications", { cache: "no-store" });
      if (r.status === 403) { setHidden(true); return; }
      if (r.ok) setD(await r.json());
    } catch { /* offline: keep the last list */ }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 120_000);
    return () => clearInterval(id);
  }, [load]);
  if (hidden) return null;
  async function markRead(ids?: number[]) {
    await fetch("/api/brand/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "read", ids }) }).catch(() => null);
    void load();
  }
  const n = d?.unread ?? 0;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((x) => !x)} aria-label={t("Notifikasi")} aria-expanded={open}
        className="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-line bg-white/70 text-muted-fg hover:text-ink">
        <Bell className="h-4 w-4" aria-hidden="true" />
        {n > 0 && <span className="absolute -right-1 -top-1 min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-[18px] text-white">{n > 99 ? "99+" : n}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className="absolute right-0 z-50 mt-2 w-[min(92vw,360px)] overflow-hidden rounded-2xl border border-line bg-white shadow-2xl max-sm:fixed max-sm:inset-x-2 max-sm:top-14 max-sm:mt-0 max-sm:w-auto" role="dialog" aria-label={t("Notifikasi")}>
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <p className="flex-1 text-sm font-bold text-ink">{t("Notifikasi")}</p>
              {n > 0 && <button type="button" className="text-xs font-semibold text-primary hover:underline" onClick={() => void markRead()}>{t("Tanda semua dibaca")}</button>}
            </div>
            <ul className="max-h-[60vh] divide-y divide-line/60 overflow-y-auto">
              {(d?.items ?? []).map((x) => (
                <li key={x.id}>
                  <button type="button" className={`block w-full px-3 py-2 text-left text-sm hover:bg-slate-50 ${x.read ? "text-muted-fg" : "font-semibold text-ink"}`}
                    onClick={() => { void markRead([x.id]); setOpen(false); if (x.link) router.push(x.link); }}>
                    {x.title}
                    {x.body && <span className="block text-xs font-normal text-muted-fg">{x.body}</span>}
                    <span className="block text-[11px] font-normal text-muted-fg">{myt(x.created_at)}</span>
                  </button>
                </li>
              ))}
              {!(d?.items ?? []).length && <li className="px-3 py-8 text-center text-xs text-muted-fg">{t("Tiada notifikasi")}</li>}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
