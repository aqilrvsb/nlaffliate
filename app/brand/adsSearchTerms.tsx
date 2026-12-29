"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCw, Search } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { ErrorBox, Loading, Note, useJson } from "./kit";
import { acctLabel, type ScopeAccount } from "./iklan";
import { getJson } from "./gmvCreate";

/** Iklan TTAM → Kata Carian (lib/adsSearchTerms.ts). READ only: what people searched when this account's TTAM ads showed. */

type Row = { term: string; spend: number; impressions: number | null; clicks: number; conversions: number };
type Resp = {
  currency: string; from: string; to: string; demo: boolean; rows: Row[]; more: boolean; fetched: string;
  totals: { terms: number; spend: number; clicks: number; conversions: number };
};
type View = "all" | "sell" | "waste";
const int = (v: number) => new Intl.NumberFormat("en-MY").format(v);
const SHOW = 100;

export function AdsSearchTermsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const scope = useJson<{ bid: number; accounts: ScopeAccount[] }>("/api/brand/ads/scope");
  const [adv, setAdv] = useState("");
  const [days, setDays] = useState<7 | 30>(30);
  const [d, setD] = useState<Resp | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [view, setView] = useState<View>("all");
  const [q, setQ] = useState("");
  const [n, setN] = useState(SHOW);
  const seq = useRef(0);

  useEffect(() => {
    const s = scope.data;
    if (!s) return;
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.ttam.${s.bid}`) || localStorage.getItem(`nl.iklan.scope.${s.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = s.accounts.find((x) => x.id === saved.adv) ?? (s.accounts.length === 1 ? s.accounts[0] : undefined);
    if (a) setAdv(a.id);
  }, [scope.data]);

  const load = useCallback(async (fresh = false) => {
    if (!adv) return;
    const me = ++seq.current;
    setBusy(true); setErr("");
    try {
      // days first: ad blockers drop any URL whose query starts with advertiser_id.
      const r = await getJson<Resp>(`/api/brand/ads/search-terms?days=${days}&advertiser_id=${encodeURIComponent(adv)}${fresh ? "&fresh=1" : ""}`);
      if (me === seq.current) setD(r);
    } catch (e: any) {
      if (me === seq.current) setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      if (me === seq.current) setBusy(false);
    }
  }, [adv, days, t, tx]);
  useEffect(() => { setD(null); setN(SHOW); void load(); }, [load]);

  const rows = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (d?.rows ?? []).filter((r) => (view === "sell" ? r.conversions > 0 : view === "waste" ? r.spend > 0 && r.conversions === 0 : true) && (!k || r.term.toLowerCase().includes(k)));
  }, [d, view, q]);

  if (scope.loading) return <Loading />;
  if (scope.error) return <ErrorBox text={scope.error} retry={scope.reload} />;
  const accounts = scope.data?.accounts ?? [];
  if (!accounts.length)
    return (
      <div className="card space-y-3 p-4">
        <p className="text-sm text-ink">{t("Tiada akaun iklan TikTok disambung untuk brand ini.")}</p>
        <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Pergi ke Sambungan")}</button>
      </div>
    );
  const money = (v: number) => `${d?.currency ?? "MYR"} ${v.toFixed(2)}`;
  const seg = (on: boolean) => `rounded-md px-3 py-1.5 text-sm ${on ? "bg-primary text-white" : "text-ink"}`;

  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-[14rem] flex-1">
            <span className="label">{t("Akaun iklan")}</span>
            <select className="input" value={adv} onChange={(e) => setAdv(e.target.value)}>
              <option value="">{t("Pilih akaun iklan")}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
            </select>
          </label>
          <div className="flex rounded-lg border border-line p-0.5" role="group" aria-label={t("Tempoh")}>
            {([7, 30] as const).map((x) => <button key={x} type="button" className={seg(days === x)} aria-pressed={days === x} onClick={() => setDays(x)}>{t("{n} hari", { n: x })}</button>)}
          </div>
          <button type="button" className="btn-ghost" disabled={!adv || busy} onClick={() => load(true)}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
          </button>
        </div>
        <Note>{t("Apa yang orang cari di TikTok bila iklan TTAM anda keluar. Guna carian yang menjual sebagai ayat dalam video dan kapsyen. GMV Max tiada laporan ini.")}</Note>
      </div>

      {!adv ? null : busy && !d ? <Loading /> : err ? <ErrorBox text={err} retry={() => load(true)} /> : d && (
        !d.rows.length ? (
          <div className="card flex flex-col items-center gap-2 px-4 py-10 text-center">
            <Search className="h-8 w-8 text-muted-fg" aria-hidden="true" />
            <p className="text-sm font-semibold text-ink">{t("Tiada iklan keluar dalam hasil carian dalam tempoh ini")}</p>
            <p className="max-w-md text-xs text-muted-fg">{t("Hanya iklan Laman web, Trafik, Prospek dan Aplikasi boleh keluar dalam carian, dan suis carian dalam ad group mesti hidup.")}</p>
          </div>
        ) : (
          <>
            {d.demo && <Note>{t("Data demo — bukan angka sebenar.")}</Note>}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([["Carian", int(d.totals.terms)], ["Belanja", money(d.totals.spend)], ["Klik", int(d.totals.clicks)], ["Penukaran", int(d.totals.conversions)]] as const).map(([k, v]) => (
                <div key={k} className="card p-3"><p className="text-xs text-muted-fg">{t(k)}</p><p className="text-lg font-bold tabular-nums text-ink">{v}</p></div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg border border-line p-0.5" role="group" aria-label={t("Tapis carian")}>
                {([["all", "Semua"], ["sell", "Ada penukaran"], ["waste", "Belanja tanpa penukaran"]] as const).map(([k, l]) => (
                  <button key={k} type="button" className={seg(view === k)} aria-pressed={view === k} onClick={() => { setView(k); setN(SHOW); }}>{t(l)}</button>
                ))}
              </div>
              <input className="input min-w-[10rem] flex-1 !py-1.5 sm:max-w-xs" value={q} onChange={(e) => { setQ(e.target.value); setN(SHOW); }} placeholder={t("Cari perkataan")} aria-label={t("Cari perkataan")} />
            </div>
            <div className="overflow-x-auto rounded-2xl border border-line bg-white">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead className="bg-slate-50 text-xs text-muted-fg">
                  <tr>
                    <th className="px-3 py-2">{t("Carian")}</th>
                    {["Belanja", "Tera", "Klik", "CPC", "Penukaran"].map((h) => <th key={h} className="px-3 py-2 text-right">{t(h)}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.slice(0, n).map((r) => (
                    <tr key={r.term}>
                      <td className="max-w-[260px] break-words px-3 py-2 font-medium text-ink">{r.term}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(r.spend)}</td>
                      <td className="px-3 py-2 text-right tabular-nums" title={r.impressions == null ? t("TikTok sorokkan angka yang terlalu kecil") : undefined}>{r.impressions == null ? "<5" : int(r.impressions)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{int(r.clicks)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.clicks > 0 ? money(r.spend / r.clicks) : "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{int(r.conversions)}</td>
                    </tr>
                  ))}
                  {!rows.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-muted-fg">{t("Tiada carian sepadan.")}</td></tr>}
                </tbody>
              </table>
            </div>
            {rows.length > n && <button type="button" className="btn-ghost" onClick={() => setN(n + SHOW)}>{t("Tunjuk lagi")}</button>}
            <p className="text-xs text-muted-fg">
              {t("{from} – {to} · dibaca {at}", { from: d.from, to: d.to, at: d.fetched })}
              {d.more && <> · {t("Carian dengan belanja paling rendah tidak ditunjukkan.")}</>}
            </p>
          </>
        )
      )}
    </div>
  );
}
