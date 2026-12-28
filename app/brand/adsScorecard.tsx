"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Gauge, Lightbulb, Loader2, RefreshCw } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { ErrorBox, Loading, Note, useJson } from "./kit";
import { acctLabel, type ScopeAccount } from "./iklan";
import { getJson } from "./gmvCreate";

/**
 * Iklan TTAM → Kad Skor Kreatif (lib/adsScorecard.ts). READ only: every ad of one account over 7 or 30 days, scored on
 * hook (2-second views ÷ impressions), hold (6s ÷ 2s), finish (100% ÷ plays), CTR and CPA against the account's other
 * ads, graded A–D with one plain next step; plus TikTok's own ad-group suggestions when the token allows them.
 */

const API = "/api/brand/ads/scorecard";
type ScopeResp = { bid: number; accounts: ScopeAccount[] };
type Row = {
  ad_id: string; name: string | null; campaign: string | null; adgroup: string | null; spend: number; impressions: number; clicks: number;
  conversions: number; plays: number; p25: number; p50: number; p75: number; p100: number; avg_play: number | null; hook: number | null; hold: number | null; finish: number | null; ctr: number | null;
  cpa: number | null; score: number | null; grade: "A" | "B" | "C" | "D" | null; advice: string[];
};
type Card = {
  advertiser_name: string; currency: string; days: number; from: string; to: string; demo: boolean; rows: Row[]; graded: number;
  medians: { hook: number | null; hold: number | null; finish: number | null; ctr: number | null; cpa: number | null };
  diagnosis: { items: { adgroup_id: string; name: string | null; notes: string[] }[]; error: string | null }; fetched: string;
};
type SortKey = "spend" | "score" | "hook" | "hold" | "finish" | "ctr" | "cpa";

const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`);
const int = (v: number) => new Intl.NumberFormat("en-MY").format(Math.round(v));
/**
 * Watch curve: share of plays still watching at 25 / 50 / 75 / 100% of the video (TikTok's quartile counts).
 * One series, one hue, bars anchored to the baseline; each bar carries its own tooltip and the strip a text label.
 */
function WatchCurve({ r }: { r: Row }) {
  const t = useT();
  if (!(r.plays > 0)) return <span className="text-xs text-muted-fg">—</span>;
  const pts = ([["25%", r.p25], ["50%", r.p50], ["75%", r.p75], ["100%", r.p100]] as const)
    .map(([k, v]) => ({ k, v: Math.max(0, Math.min(1, (v || 0) / r.plays)) }));
  const label = pts.map((x) => `${x.k}: ${pct(x.v)}`).join(" · ");
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span className="inline-flex h-8 items-end gap-[2px] border-b border-line" role="img" aria-label={t("Masih menonton — {x}", { x: label })}>
        {pts.map((x) => (
          <span key={x.k} title={t("Tonton {k} video: {v} daripada yang main", { k: x.k, v: pct(x.v) })}
            className="flex h-8 w-3 cursor-default items-end">
            <span className="block w-full rounded-t-[4px] bg-primary" style={{ height: `${Math.max(2, Math.round(x.v * 32))}px` }} />
          </span>
        ))}
      </span>
      {/* The two ends as numbers: bars alone are too small to read at a glance. */}
      <span className="whitespace-nowrap text-[11px] tabular-nums text-muted-fg" aria-hidden="true">{pct(pts[0].v)} → {pct(pts[3].v)}</span>
    </span>
  );
}

const GRADE_CLS: Record<string, string> = {
  A: "bg-emerald-100 text-emerald-800", B: "bg-sky-100 text-sky-800", C: "bg-amber-100 text-amber-900", D: "bg-red-100 text-red-800",
};

export function AdsScorecardTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope");
  const [adv, setAdv] = useState("");
  const [days, setDays] = useState<7 | 30>(7);
  const [card, setCard] = useState<Card | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sort, setSort] = useState<SortKey>("spend");
  const [onlyGraded, setOnlyGraded] = useState(true);

  useEffect(() => {
    const d = scope.data;
    if (!d) return;
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.ttam.${d.bid}`) || localStorage.getItem(`nl.iklan.scope.${d.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = d.accounts.find((x) => x.id === saved.adv) ?? (d.accounts.length === 1 ? d.accounts[0] : undefined);
    if (a) setAdv(a.id);
  }, [scope.data]);

  const load = useCallback(async (fresh = false) => {
    if (!adv) return;
    setBusy(true); setErr("");
    try {
      setCard(await getJson<Card>(`${API}?advertiser_id=${encodeURIComponent(adv)}&days=${days}${fresh ? "&fresh=1" : ""}`));
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      setBusy(false);
    }
  }, [adv, days, t, tx]);
  useEffect(() => { setCard(null); if (adv) load(); }, [adv, days, load]);

  const rows = useMemo(() => {
    const list = (card?.rows ?? []).filter((r) => !onlyGraded || r.score != null);
    const val = (r: Row) => (sort === "spend" ? r.spend : sort === "cpa" ? (r.cpa == null ? Infinity : -r.cpa) : (r[sort] ?? -1));
    return [...list].sort((a, b) => val(b) - val(a)).slice(0, 100);
  }, [card, sort, onlyGraded]);

  if (scope.loading) return <Loading />;
  if (scope.error) return <ErrorBox text={scope.error} retry={scope.reload} />;
  const accounts = scope.data?.accounts ?? [];
  if (!accounts.length) {
    return (
      <div className="card space-y-3 p-4">
        <p className="text-sm text-ink">{t("Tiada akaun iklan TikTok disambung untuk brand ini.")}</p>
        <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Pergi ke Sambungan")}</button>
      </div>
    );
  }
  const money = (v: number | null) => (v == null ? "—" : `${card?.currency ?? "MYR"} ${v.toFixed(2)}`);
  const head = (k: SortKey, label: string, hint?: string) => (
    <th className="px-3 py-2 text-right" aria-sort={sort === k ? "descending" : "none"}>
      <button type="button" className={`font-semibold hover:underline ${sort === k ? "text-ink" : ""}`} onClick={() => setSort(k)} title={hint}>{label}</button>
    </th>
  );

  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-[16rem] flex-1">
            <span className="label">{t("Akaun iklan")}</span>
            <select className="input" value={adv} onChange={(e) => setAdv(e.target.value)}>
              <option value="">{t("Pilih akaun iklan")}</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
            </select>
          </label>
          <div className="flex rounded-lg border border-line p-0.5" role="group" aria-label={t("Tempoh")}>
            {([7, 30] as const).map((d) => (
              <button key={d} type="button" className={`rounded-md px-3 py-1.5 text-sm ${days === d ? "bg-primary text-white" : "text-ink"}`} aria-pressed={days === d} onClick={() => setDays(d)}>
                {t("{n} hari", { n: d })}
              </button>
            ))}
          </div>
          <button type="button" className="btn-ghost" disabled={!adv || busy} onClick={() => load(true)}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
          </button>
        </div>
        <Note>{t("Setiap iklan dibandingkan dengan iklan lain dalam akaun yang sama (sekurang-kurangnya 1,000 tera). Hook = tonton 2 saat ÷ tera. Tahan = tonton 6 saat ÷ tonton 2 saat. Habis = tonton 100% ÷ main. Baca sahaja — tiada perubahan dihantar ke TikTok.")}</Note>
      </div>

      {!adv ? null : busy && !card ? <Loading /> : err ? <ErrorBox text={err} retry={() => load(true)} /> : card && (
        <>
          {card.demo && <Note>{t("Data demo — bukan angka sebenar.")}</Note>}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {([
              ["Hook (median)", pct(card.medians.hook)], ["Tahan 6s (median)", pct(card.medians.hold)], ["Tonton habis (median)", pct(card.medians.finish)],
              ["CTR (median)", pct(card.medians.ctr)], ["CPA (median)", money(card.medians.cpa)],
            ] as const).map(([k, v]) => (
              <div key={k} className="card p-3"><p className="text-xs text-muted-fg">{t(k)}</p><p className="text-lg font-bold tabular-nums text-ink">{v}</p></div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-fg">
            <span>{t("{a} iklan dinilai daripada {b} · {from} – {to} · dibaca {at}", { a: card.graded, b: card.rows.length, from: card.from, to: card.to, at: card.fetched })}</span>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={onlyGraded} onChange={(e) => setOnlyGraded(e.target.checked)} />{t("Hanya iklan yang dinilai")}</label>
          </div>
          {!rows.length ? (
            <div className="card flex flex-col items-center gap-2 px-4 py-10 text-center">
              <Gauge className="h-8 w-8 text-muted-fg" aria-hidden="true" />
              <p className="text-sm font-semibold text-ink">{t("Tiada iklan dengan tera yang cukup dalam tempoh ini")}</p>
              <p className="max-w-md text-xs text-muted-fg">{t("Cuba tempoh 30 hari, atau buang tanda \"Hanya iklan yang dinilai\".")}</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-line bg-white">
              <table className="w-full min-w-[1060px] text-left text-sm">
                <thead className="bg-slate-50 text-xs text-muted-fg">
                  <tr>
                    <th className="px-3 py-2">{t("Iklan")}</th>
                    {head("score", t("Skor"))}
                    {head("spend", t("Belanja"))}
                    <th className="px-3 py-2 text-right">{t("Tera")}</th>
                    {head("hook", t("Hook"), t("Tonton 2 saat ÷ tera"))}
                    {head("hold", t("Tahan 6s"), t("Tonton 6 saat ÷ tonton 2 saat"))}
                    {head("finish", t("Habis"), t("Tonton 100% ÷ main"))}
                    <th className="px-3 py-2" title={t("Bahagian yang masih menonton pada 25%, 50%, 75% dan 100% video")}>{t("Lengkung tonton")}</th>
                    {head("ctr", t("CTR"))}
                    {head("cpa", t("CPA"))}
                    <th className="px-3 py-2">{t("Langkah seterusnya")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => (
                    <tr key={r.ad_id} className="align-top">
                      <td className="px-3 py-2">
                        <p className="pv line-clamp-2 max-w-[260px] font-semibold text-ink">{r.name || r.ad_id}</p>
                        <p className="pv text-xs text-muted-fg">{[r.campaign, r.adgroup].filter(Boolean).join(" · ") || r.ad_id}</p>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {r.grade ? <span className={`chip tabular-nums ${GRADE_CLS[r.grade]}`}>{r.grade} · {r.score}</span> : <span className="text-xs text-muted-fg">{t("Tera belum cukup")}</span>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(r.spend)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{int(r.impressions)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{pct(r.hook)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{pct(r.hold)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{pct(r.finish)}</td>
                      <td className="px-3 py-2"><WatchCurve r={r} /></td>
                      <td className="px-3 py-2 text-right tabular-nums">{pct(r.ctr)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.conversions > 0 ? money(r.cpa) : "—"}</td>
                      <td className="px-3 py-2 text-xs text-ink">
                        {r.advice.length ? <ul className="list-disc space-y-0.5 pl-4">{r.advice.map((a) => <li key={a}>{a}</li>)}</ul> : <span className="text-muted-fg">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="card space-y-2 p-4">
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink"><Lightbulb className="h-4 w-4 text-amber-600" aria-hidden="true" />{t("Cadangan TikTok untuk ad group aktif")}</h3>
            {card.diagnosis.error ? <p className="text-xs text-muted-fg">{card.diagnosis.error}</p>
              : !card.diagnosis.items.length ? <p className="text-xs text-muted-fg">{t("TikTok tiada cadangan untuk ad group aktif akaun ini sekarang.")}</p>
              : (
                <ul className="space-y-2">
                  {card.diagnosis.items.map((d) => (
                    <li key={d.adgroup_id} className="text-sm">
                      <p className="pv font-semibold text-ink">{d.name || d.adgroup_id}</p>
                      <ul className="ml-4 list-disc text-xs text-ink">{d.notes.map((x) => <li key={x}>{x}</li>)}</ul>
                    </li>
                  ))}
                </ul>
              )}
          </div>
        </>
      )}
    </div>
  );
}
