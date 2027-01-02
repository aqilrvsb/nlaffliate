"use client";

import { useEffect, useState } from "react";
import { Bot, Loader2, Wallet } from "lucide-react";
import { fmtNum, fmtRM } from "@/lib/format";
import { loadingDialog, toast } from "@/lib/swal";
import { useT } from "@/lib/lang";
import type { AffCommit, AffRow, KpiState, Pillar } from "@/lib/dailySummary";
import type { Promotions, Rates } from "@/lib/marketInsight";
import type { ProductPnl } from "@/lib/productCosts";
import type { Finance } from "@/lib/shopHealth";
import type { SummaryAi } from "@/lib/summaryAi";
import { kpiText } from "@/lib/summaryKpis";
import { type Col, DataTable, dayLabel, useJson } from "./kit";

/** Parts of the Summary tab: AI analysis, KPI targets + typed-in Seller Center numbers, affiliate commitment, promotions. */

const TONE = { red: "bg-red-100 text-red-800", amber: "bg-amber-100 text-amber-900", green: "bg-emerald-100 text-emerald-800", none: "bg-slate-100 text-slate-700" } as const;

export async function saveKpis(body: { targets?: Record<string, string | number | null>; manual?: Record<string, string | number | null> }, fallback: string) {
  const r = await fetch("/api/brand/summary", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || fallback);
}

/** One pillar's KPIs: current number (typed in where TikTok has no API), target, and how much of it is reached. */
export function KpiEditor({ p, reload }: { p: Pillar; reload: () => void }) {
  const t = useT();
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (!p.kpis.length) return null;
  const val = (key: string, v: number | null) => edit[key] ?? (v == null ? "" : String(Math.round(v * 100) / 100));
  const save = async () => {
    setBusy(true);
    try {
      const pick = (pre: string) => Object.fromEntries(Object.entries(edit).filter(([k]) => k.startsWith(pre)).map(([k, v]) => [k.slice(pre.length), v.trim() === "" ? null : v]));
      await saveKpis({ targets: pick("t:"), manual: pick("m:") }, t("Gagal menyimpan."));
      setEdit({});
      toast(t("Disimpan."));
      reload();
    } catch (e: any) {
      toast(String(e?.message ?? e), "error");
    } finally {
      setBusy(false);
    }
  };
  const input = (k: KpiState, kind: "t" | "m") => (
    <input className="input !w-24 !px-2 !py-1.5 text-right" type="number" min={0} step="any" inputMode="decimal" value={val(`${kind}:${k.code}`, kind === "t" ? k.target : k.value)}
      placeholder={kind === "t" && k.suggest != null ? String(k.suggest) : "—"} aria-label={`${k.label} · ${kind === "t" ? t("Target") : t("Sekarang")}`}
      onChange={(e) => setEdit({ ...edit, [`${kind}:${k.code}`]: e.target.value })} />
  );
  return (
    <div className="max-w-3xl">
      <div>
        <table className="block w-full text-sm sm:table">
          <thead className="hidden sm:table-header-group"><tr className="text-left text-xs text-muted-fg"><th className="py-1 font-bold">KPI</th><th className="py-1 text-right font-bold">{t("Sekarang")}</th><th className="py-1 text-right font-bold">{t("Target")}</th><th className="py-1 text-right font-bold">{t("Capaian")}</th></tr></thead>
          <tbody className="block sm:table-row-group">
            {p.kpis.map((k) => (
              <tr key={k.code} className="grid grid-cols-3 items-end gap-x-2 border-t border-black/5 py-2 sm:table-row sm:py-0">
                <td className="col-span-3 pb-1 pr-2 text-ink sm:table-cell sm:py-1.5">{k.label}{k.unit === "pct" ? " (%)" : k.unit === "rm" ? " (RM)" : ""}
                  <span className="block text-xs text-muted-fg">
                    {[k.manual ? (k.day ? t("Diisi {d}", { d: dayLabel(k.day) }) : k.where ? t("Isi daripada Seller Center → {w}", { w: k.where }) : t("Isi sendiri")) : t("Automatik"), k.lower ? t("lagi rendah lagi baik") : ""].filter(Boolean).join(" · ")}
                  </span></td>
                <td className="text-left font-bold tabular-nums text-ink sm:py-1.5 sm:pl-2 sm:text-right"><span className="block text-left text-[11px] font-normal text-muted-fg sm:hidden">{t("Sekarang")}</span>{k.manual ? <span className="inline-flex justify-end">{input(k, "m")}</span> : kpiText(k.unit, k.value)}</td>
                <td className="text-left sm:py-1.5 sm:pl-2 sm:text-right"><span className="block text-left text-[11px] font-normal text-muted-fg sm:hidden">{t("Target")}</span><span className="inline-flex justify-end">{input(k, "t")}</span></td>
                <td className="text-left sm:py-1.5 sm:pl-2 sm:text-right"><span className="block text-left text-[11px] font-normal text-muted-fg sm:hidden">{t("Capaian")}</span><span className={`chip ${TONE[k.rag]}`}>{k.pct == null ? "—" : `${Math.min(999, Math.round(k.pct))}%`}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {Object.keys(edit).length > 0 && <button className="btn mt-2 !py-2" disabled={busy} onClick={save}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Simpan")}</button>}
    </div>
  );
}

export function AiPanel({ from, to, brand, disabled, ai: saved, onDone }: { from: string; to: string; brand: string; disabled: boolean; ai: { result: SummaryAi; at: string } | null; onDone: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<{ result: SummaryAi; at: string } | null>(null);
  const [error, setError] = useState("");
  const [turn, setTurn] = useState(0);
  // Runs by itself on every open, refresh and date change (the panel is mounted again for each range). The server answers at
  // once when nothing in the data changed, so the dialog only appears when the AI really has to think.
  useEffect(() => {
    if (disabled) return;
    const stop = new AbortController();
    let close = () => {}, show: ReturnType<typeof setTimeout> | undefined;
    const steps = [t("Membaca 11 pillar…"), t("Mencari kaitan antara masalah…"), t("Menyemak angka dengan data…"), t("Menyusun apa yang perlu dibuat dulu…")];
    // A short wait, so clicking through several dates starts one run and not five.
    const start = setTimeout(async () => {
      setBusy(true); setError("");
      show = setTimeout(() => {
        close = loadingDialog(t("AI sedang berfikir"), (s) => `${steps[Math.min(steps.length - 1, Math.floor(s / 9))]} ${t("{n} saat", { n: s })}`, t("Biasanya siap dalam 10 hingga 60 saat. Klik di luar kotak ini untuk terus baca data, analisis tetap berjalan."), true);
      }, 4000);
      try {
        const r = await fetch("/api/brand/summary/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from, to, brand }), signal: stop.signal });
        const j = await r.json().catch(() => ({}));
        if (stop.signal.aborted) return;
        if (!r.ok) throw new Error(j.error || t("AI tak dapat menjawab sekarang. Cuba lagi sebentar."));
        setFresh(j.ai); onDone();
      } catch (e: any) {
        if (!stop.signal.aborted) setError(String(e?.message ?? e));
      } finally {
        clearTimeout(show); close();
        if (!stop.signal.aborted) setBusy(false);
      }
    }, 700);
    return () => { clearTimeout(start); clearTimeout(show); stop.abort(); close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, disabled, turn]);
  const ai = fresh ?? saved, a = ai?.result;
  return (
    <section className="glass rounded-2xl p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="h-4 w-4 text-primary" aria-hidden="true" /><h2 className="font-extrabold text-ink">{t("Analisis AI")}</h2>
        {ai && <span className="text-xs text-muted-fg">{t("Dibuat {d}", { d: ai.at })}</span>}
        {busy && <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{a ? t("Mengemas kini analisis…") : t("AI sedang berfikir")}</span>}
      </div>
      {error && !busy && <p className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 p-2 text-sm text-amber-900"><span className="min-w-0 flex-1">{error}{a ? ` ${t("Analisis di bawah ialah yang terakhir.")}` : ""}</span><button type="button" className="font-semibold underline" onClick={() => setTurn(turn + 1)}>{t("Cuba lagi")}</button></p>}
      {!a ? <p className="mt-1 text-sm text-muted-fg">{t("AI baca semua pillar sekali, cari punca yang paling mungkin, dan susun apa yang perlu dibuat dulu. AI tak ubah angka, warna, iklan atau bajet.")}</p> : (
        <div className="mt-3 space-y-3 text-sm">
          <p className="break-words text-base text-ink">{a.rumusan}</p>
          <div>
            <h3 className="font-extrabold text-ink">{t("Buat dulu")}</h3>
            <ol className="mt-1 list-decimal space-y-1 pl-5 text-ink">{a.buat_dahulu.map((x, i) => <li key={i} className="break-words">{x}</li>)}</ol>
          </div>
          {a.punca.length > 0 && (
            <div className="grid gap-3 lg:grid-cols-3">
              {a.punca.map((p, i) => (
                <div key={i} className="min-w-0 rounded-xl bg-white/60 p-3">
                  <p className="break-words font-bold text-ink">{p.masalah}</p>
                  <p className="mt-1 break-words text-ink">{p.sebab}</p>
                  {p.bukti.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted-fg">{p.bukti.map((b, n) => <li key={n} className="break-words">{b}</li>)}</ul>}
                  {p.semak && <p className="mt-2 break-words text-ink"><b>{t("Semak:")}</b> {p.semak}</p>}
                </div>
              ))}
            </div>
          )}
          {a.tiada_data.length > 0 && <p className="break-words text-xs text-muted-fg"><b>{t("Tiada data:")}</b> {a.tiada_data.join(" · ")}</p>}
          {a.asing.length > 0 && <p className="break-words rounded-xl bg-amber-50 p-2 text-xs text-amber-900">{t("Semak dulu: angka ini tiada dalam data yang dihantar kepada AI: {n}", { n: a.asing.join(", ") })}</p>}
          <p className="text-xs text-muted-fg">{t("AI boleh silap. Semak bukti sebelum ubah iklan, harga atau creator.")}</p>
        </div>
      )}
    </section>
  );
}

const hm = (h: number) => h.toFixed(1);

/** P5: LIVE and video done by each affiliate, and on how many days the daily commitment was met. */
export function AffiliateCommitment({ from, to, reload }: { from: string; to: string; reload: () => void }) {
  const t = useT();
  const { data: d, loading, error, reload: again } = useJson<AffCommit>(`/api/brand/summary/extra?part=affiliate&from=${from}&to=${to}`);
  const [h, setH] = useState<string | null>(null), [v, setV] = useState<string | null>(null);
  if (!d) return <p className="text-muted-fg">{loading ? t("Memuatkan…") : error}</p>;
  const save = async () => {
    try {
      await saveKpis({ targets: { ...(h !== null ? { aff_live_hours: h } : {}), ...(v !== null ? { aff_videos: v } : {}) } }, t("Gagal menyimpan."));
      setH(null); setV(null);
      toast(t("Disimpan."));
      again(); reload();
    } catch (e: any) { toast(String(e?.message ?? e), "error"); }
  };
  const ok = (n: number, on: number | null) => (on == null ? null : <span className={`chip ${n >= d.days ? TONE.green : n * 2 >= d.days ? TONE.amber : TONE.red}`}>{t("{a}/{b} hari", { a: n, b: d.days })}</span>);
  const met = (key: "ok_live" | "ok_video", label: string, on: number | null): Col<AffRow>[] =>
    on == null ? [] : [{ key, label, right: true, get: (r) => r[key], render: (r) => ok(r[key], on) }];
  const cols: Col<AffRow>[] = [
    { key: "acc", label: "Affiliate", get: (r) => `@${r.acc}` },
    { key: "gmv", label: "GMV", right: true, fmt: "rm", get: (r) => r.gmv },
    { key: "hours", label: t("Jam LIVE"), right: true, get: (r) => r.hours, render: (r) => hm(r.hours) },
    { key: "live_days", label: t("Hari LIVE"), right: true, fmt: "num", get: (r) => r.live_days },
    { key: "videos", label: t("Video baru"), right: true, fmt: "num", get: (r) => r.videos },
    ...met("ok_live", t("Capai target LIVE"), d.target.live_hours),
    ...met("ok_video", t("Capai target video"), d.target.videos),
  ];
  return (
    <div className="space-y-2">
      <h3 className="font-extrabold text-ink">{t("Komitmen harian setiap affiliate")}</h3>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block text-xs font-bold text-muted-fg">{t("Target jam LIVE sehari")}<input className="input mt-1 block !w-28 !py-1.5" type="number" min={0} step="0.5" value={h ?? d.target.live_hours ?? ""} onChange={(e) => setH(e.target.value)} /></label>
        <label className="block text-xs font-bold text-muted-fg">{t("Target video sehari")}<input className="input mt-1 block !w-28 !py-1.5" type="number" min={0} step="1" value={v ?? d.target.videos ?? ""} onChange={(e) => setV(e.target.value)} /></label>
        {(h !== null || v !== null) && <button className="btn !py-2" onClick={save}>{t("Simpan")}</button>}
      </div>
      <div className="max-h-[28rem] overflow-y-auto">
        <DataTable cols={cols} rows={d.rows} rowKey={(r) => r.acc} csvName={`affiliate-komitmen-${from}_${to}.csv`} empty={t("Tiada LIVE atau video affiliate dalam tarikh ini.")} />
      </div>
      <p className="text-xs text-muted-fg">
        {d.total > d.rows.length && <>{t("Menunjukkan {a} teratas daripada {b} affiliate.", { a: d.rows.length, b: fmtNum(d.total) })} </>}
        {d.video_to && d.video_to < to && t("Kiraan video sampai {d}. TikTok lambat beri data video.", { d: dayLabel(d.video_to) })}
      </p>
    </div>
  );
}

const PROMO: Record<string, string> = { PERCENTAGE_OFF: "Product discount", FLASH_SALE: "Flash sale", FLASHSALE: "Flash sale", PRODUCT_DISCOUNT: "Product discount", DIRECT_DISCOUNT: "Product discount", FIXED_PRICE: "Fixed price", SHIPPING_DISCOUNT: "Shipping discount", BUY_MORE_SAVE_MORE: "Buy more save more", COUPON: "Voucher", VOUCHER: "Voucher" };
const nice = (s: string | null) => (s ? PROMO[s.toUpperCase()] ?? s.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()) : "—");

/** TikTok leaves the type of a flash sale empty; the seller's own name usually says it. */
const promoKind = (p: { type: string | null; name: string }) => (p.type ? nice(p.type) : /flash/i.test(p.name) ? "Flash sale" : "");

/** P7: promotions. TikTok gives the shop total for the dates, but each promotion only its total since it started. */
export function PromoPart({ from, to }: { from: string; to: string }) {
  const t = useT();
  const { data: d, loading, error } = useJson<Promotions>(`/api/brand/summary/extra?part=promo&from=${from}&to=${to}`);
  if (!d) return <p className="text-muted-fg">{loading ? t("Memuatkan…") : error}</p>;
  const list = d.list.filter((p) => (p.gmv ?? 0) > 0).slice(0, 15), day = (x: string | null) => (x ? dayLabel(x.slice(0, 10)) : "?");
  return (
    <div className="space-y-2">
      <h3 className="font-extrabold text-ink">{t("Promosi dan flash sale")}</h3>
      {d.summary && <p className="text-ink">{t("Dalam tarikh ini: GMV promosi {v}, {n} order.", { v: fmtRM(d.summary.gmv ?? 0), n: fmtNum(d.summary.orders ?? 0) })}</p>}
      {list.length > 0 && <p className="text-xs text-muted-fg">{t("Senarai di bawah ialah jumlah sejak setiap promosi bermula, bukan untuk tarikh ini sahaja.")}</p>}
      {list.length === 0 ? <p className="text-muted-fg">{t("Tiada promosi yang ada jualan dalam tarikh ini.")}</p> : (
        <ul className="max-w-3xl">
          {list.map((p) => (
            <li key={p.id} className="flex items-baseline justify-between gap-3 border-b border-black/5 py-1.5 last:border-0">
              <span className="min-w-0 truncate text-ink" title={p.name}>{p.name || p.id} <span className="text-xs text-muted-fg">{[promoKind(p), `${day(p.start)} - ${day(p.end)}`].filter(Boolean).join(" · ")}</span></span>
              <span className="shrink-0 font-bold tabular-nums text-ink">{fmtRM(p.gmv ?? 0)} <span className="font-normal text-muted-fg">({fmtNum(p.orders ?? 0)})</span></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Estimated profit from the cost of each product; asks for the costs when the brand has not typed any in. */
export function ProfitCard({ pnl: p }: { pnl: ProductPnl | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!p) return (
    <section className="glass flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 text-sm">
      <Wallet className="h-4 w-4 text-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1 text-ink"><b>{t("Untung rugi belum boleh dikira.")}</b> {t("Isi modal seunit produk sekali, kemudian untung bersih keluar di sini setiap hari.")}</span>
      <a href="/profile#modal" className="btn-ghost !px-3 !py-1.5 text-xs">{t("Isi modal produk")}</a>
    </section>
  );
  const rows: [string, number][] = [[t("Jualan produk yang ada modal"), p.gmv], [t("Modal produk"), -p.cogs], [p.actual_pct != null ? t("Fee TikTok, affiliate dan pos (sebenar)") : t("Fee TikTok dan komisen affiliate"), -p.fees], [p.actual_pct != null ? t("Packaging dan kos lain") : t("Packaging, pos dan kos lain"), -p.ops], [t("Untung sebelum iklan"), p.before_ads]];
  if (p.net != null) rows.push([t("Kos iklan"), -p.ads]);
  const end = p.net ?? p.before_ads;
  return (
    <section className="glass rounded-2xl px-4 py-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 self-center font-extrabold text-ink"><Wallet className="h-4 w-4 text-primary" aria-hidden="true" />{p.net != null ? t("Untung bersih (anggaran)") : t("Untung sebelum iklan (anggaran)")}</h2>
        <b className={`text-xl tabular-nums ${end < 0 ? "text-red-700" : "text-emerald-700"}`}>{fmtRM(end)}</b>
        <span className="text-muted-fg">{p.gmv > 0 && t("{n}% daripada jualan", { n: ((end / p.gmv) * 100).toFixed(1) })}</span>
        <button type="button" className="btn-ghost ml-auto !px-3 !py-1.5 text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t("Tutup") : t("Lihat pecahan")}</button>
      </div>
      {!p.full && <p className="mt-1 text-amber-900">{t("Modal yang diisi baru meliputi {c}% jualan, jadi untung selepas iklan belum ditunjukkan. {n} produk lagi belum diisi.", { c: (p.coverage * 100).toFixed(0), n: p.missing })} <a href="/profile#modal" className="font-semibold underline">{t("Isi di Profil")}</a></p>}
      {open && (
        <div className="mt-3 grid gap-4 border-t border-black/5 pt-3 lg:grid-cols-2">
          <dl>{rows.map(([k, v]) => <div key={k} className="flex items-baseline justify-between gap-3 border-b border-black/5 py-1.5 last:border-0"><dt className="text-muted-fg">{k}</dt><dd className="font-bold tabular-nums text-ink">{fmtRM(v)}</dd></div>)}</dl>
          <ul className="max-h-72 overflow-y-auto">{p.lines.map((l) => <li key={l.id} className="flex items-baseline justify-between gap-3 border-b border-black/5 py-1.5 last:border-0"><span className="min-w-0 truncate text-ink" title={l.title}>{l.title}</span><span className={`shrink-0 font-bold tabular-nums ${l.before_ads < 0 ? "text-red-700" : "text-emerald-700"}`}>{fmtRM(l.before_ads)} ({l.pct.toFixed(0)}%)</span></li>)}</ul>
          <p className="text-xs text-muted-fg lg:col-span-2">{p.actual_pct != null ? t("Senarai produk: untung sebelum iklan. Fee ialah kadar sebenar {f}% daripada penyata TikTok 90 hari, termasuk komisen affiliate dan pos. Order batal dan refund belum ditolak.", { f: p.actual_pct }) : t("Senarai produk: untung sebelum iklan. Fee ikut kadar rasmi TikTok Shop Malaysia, komisen affiliate ikut purata {a}% di Profil. Order batal dan refund belum ditolak.", { a: p.affiliate_pct })}{p.actual_pct == null && !p.category_picked && ` ${t("Kategori produk belum dipilih, jadi kadar Skincare digunakan. Pilih kategori di kad Margin kasar.")}`}</p>
        </div>
      )}
    </section>
  );
}

/** P0: what TikTok settled and charged. By settlement day, so it does not match the sales of the same dates. */
export function FinancePart({ from, to }: { from: string; to: string }) {
  const t = useT();
  const { data: d } = useJson<Finance | null>(`/api/brand/summary/extra?part=finance&from=${from}&to=${to}`);
  if (!d) return null;
  const rows: [string, number][] = [[t("Hasil dalam penyata"), d.revenue], [t("Caj dan komisen"), d.fee], [t("Kos pos"), d.shipping], [t("Pelarasan"), d.adjustment], [t("Jumlah dibayar TikTok"), d.settlement]];
  return (
    <dl className="max-w-2xl">
      <p className="pb-1 font-bold text-ink">{t("Penyata bayaran TikTok")}</p>
      {d.n > 0 && rows.map(([k, v]) => <div key={k} className="flex items-baseline justify-between gap-3 border-b border-black/5 py-1.5 last:border-0"><dt className="text-muted-fg">{k}</dt><dd className="font-bold tabular-nums text-ink">{fmtRM(v)}</dd></div>)}
      <p className="pt-1 text-xs text-muted-fg">{d.n > 0 ? t("{n} penyata, ikut tarikh TikTok buat bayaran, bukan tarikh order. Caj termasuk komisen affiliate. Kos barang belum ditolak.", { n: fmtNum(d.n) }) : t("Tiada penyata bayaran untuk tarikh ini.")}{d.partial ? ` ${t("Senarai terlalu panjang, jadi jumlah ini tidak lengkap. Pilih tarikh lebih pendek.")}` : ""}</p>
    </dl>
  );
}

/** P2 / P3 / P1: conversion, watch time and the discounts the shop itself paid. Hidden when TikTok has no row. */
export function RatesPart({ from, to, show }: { from: string; to: string; show: "content" | "discount" }) {
  const t = useT();
  const { data: d } = useJson<Rates | null>(`/api/brand/summary/extra?part=rates&from=${from}&to=${to}`);
  if (!d) return null;
  const pc = (v: number | null) => (v == null ? null : `${(v <= 1 ? v * 100 : v).toFixed(2)}%`);
  const rows = (show === "content"
    ? [["CTOR", pc(d.ctor)], [t("Purata tonton LIVE"), d.live_watch_s == null ? null : t("{n} saat", { n: Math.round(d.live_watch_s) })], [t("Video ditonton sampai habis"), pc(d.video_finish)]]
    : [[t("Diskaun produk ditanggung kedai"), d.seller_discount == null ? null : fmtRM(d.seller_discount)], [t("Diskaun pos ditanggung kedai"), d.seller_shipping == null ? null : fmtRM(d.seller_shipping)]]
  ).filter((r): r is [string, string] => r[1] != null);
  if (!rows.length) return null;
  return (
    <dl className="max-w-2xl">
      {rows.map(([k, v]) => <div key={k} className="flex items-baseline justify-between gap-3 border-b border-black/5 py-1.5 last:border-0"><dt className="text-muted-fg">{k}</dt><dd className="font-bold tabular-nums text-ink">{v}</dd></div>)}
      <p className="pt-1 text-xs text-muted-fg">{t("Data TikTok sampai {d}.", { d: dayLabel(d.to) })}</p>
    </dl>
  );
}
