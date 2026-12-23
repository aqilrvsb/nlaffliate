"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";
import { fmtRM } from "@/lib/format";
import SyncHealthSection, { type AlertLog, type HealthRow } from "./SyncHealth";
import SystemHealthSection from "./SystemHealth";
import ApiUsageCard, { LimitAlertList } from "./ApiUsage";
import type { LimitAlert } from "@/lib/apiUsage";

type Row = {
  brand_user_id: number; brand: string; staff_id: string | null; advertiser_id: string; advertiser_name: string | null;
  stat_date: string; kind: "live_day" | "live_7d" | "product_day" | "total_day";
  ours: number; tiktok: number; diff: number; pct: number | null; status: "ok" | "warn" | "bad";
  /** total_day: product_card, video_unmatched, live_unmatched, data_diff, no_creatives; LIVE day edge: edge, diff,
   *  allowance, tol, edge_out, edge_in, src (hourly | bound | mixed); product_day before the creative floor: src "produk". */
  detail: Record<string, number | string> | null; checked_at: string;
};
type Run = { brand_user_id: number; brand: string; last_run_at: string | null; error: string | null };

const KIND: Record<Row["kind"], string> = {
  live_day: "LIVE (sehari)",
  live_7d: "LIVE (7 hari)",
  product_day: "Produk & video (sehari)",
  total_day: "Jumlah brand vs Affiliate",
};
const STATUS: Record<Row["status"], { label: string; cls: string }> = {
  bad: { label: "Merah", cls: "bg-danger/10 text-danger" },
  warn: { label: "Kuning", cls: "bg-amber-100 text-amber-700" },
  ok: { label: "OK", cls: "bg-emerald-100 text-emerald-700" },
};
const PAGE = 100;

const n = (v: number | string | undefined) => Number(v ?? 0) || 0;
const EDGE_SRC: Record<string, string> = {
  hourly: "ikut jam sebenar (data LIVE per jam)",
  bound: "had kos room (tiada data jam)",
  mixed: "jam sebenar + had kos room",
};

function note(r: Row): string {
  const d = r.detail;
  // lib/spendRecon.ts day-edge rule: what LIVEs crossing midnight moved (edge 1: explains the row; 0: it does not).
  if (d && d.edge !== undefined) {
    const nums = `beza ${fmtRM(n(d.diff))}, dijangka ${fmtRM(n(d.expected))}, had ${fmtRM(n(d.lo))} hingga ${fmtRM(n(d.hi))} `
      + `(termasuk toleransi ${fmtRM(n(d.tol))}; lepas tengah malam ${fmtRM(n(d.edge_out))} · dari hari sebelum ${fmtRM(n(d.edge_in))}), `
      + `${EDGE_SRC[String(d.src)] ?? String(d.src)}.`;
    return n(d.edge) ? `LIVE melintasi tengah malam: ${nums}` : `LIVE melintasi tengah malam, tetapi beza di luar had — bukan sebab tengah malam sahaja: ${nums}`;
  }
  if (r.kind === "total_day" && d) {
    const base = `Tidak dikira dalam tab Laporan Affiliate: kad produk ${fmtRM(n(d.product_card))} · video tanpa akaun ${fmtRM(n(d.video_unmatched))} · room tanpa padanan LIVE ${fmtRM(n(d.live_unmatched))}`;
    const all = d.data_diff ? `${base} · beza data akaun (lihat baris LIVE/produk) ${fmtRM(n(d.data_diff))}` : base;
    return d.no_creatives ? `Sebelum data kreatif bermula: tab Affiliate tiada spend video untuk hari ini (baris produk menyemak hari ini). ${all}` : all;
  }
  if (r.kind === "product_day" && d?.src === "produk") return "Sebelum data kreatif bermula: dibanding dengan jadual produk, bukan kreatif.";
  if (r.kind === "live_day" && r.status === "warn") return "Beza sehari sahaja — jumlah 7 hari sepadan (LIVE melintasi tengah malam).";
  return "";
}

/**
 * Admin → Semakan Data: the daily spend check (lib/spendRecon.ts). Our stored GMV Max spend vs
 * TikTok's own campaign cost per ad account and day; red rows first.
 */
export default function DataCheckTab() {
  const [rows, setRows] = useState<Row[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [health, setHealth] = useState<HealthRow[]>([]);
  const [alertLog, setAlertLog] = useState<AlertLog[]>([]);
  const [apiAlerts, setApiAlerts] = useState<LimitAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [brand, setBrand] = useState("all");
  const [status, setStatus] = useState<"all" | Row["status"]>("all");
  const [kind, setKind] = useState<"all" | Row["kind"]>("all");
  const [shown, setShown] = useState(PAGE);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/admin/data-check", { cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
      setRows(d.rows ?? []);
      setRuns(d.runs ?? []);
      setHealth(d.health ?? []);
      setAlertLog(d.alertLog ?? []);
      setApiAlerts(d.apiAlerts ?? []);
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const brands = useMemo(
    () => [...new Map(rows.map((r) => [String(r.brand_user_id), r.brand])).entries()].sort((a, b) => a[1].localeCompare(b[1])),
    [rows]
  );
  const list = useMemo(
    () => rows.filter((r) => (brand === "all" || String(r.brand_user_id) === brand)
      && (status === "all" || r.status === status) && (kind === "all" || r.kind === kind)),
    [rows, brand, status, kind]
  );
  const counts = useMemo(() => {
    const c = { bad: 0, warn: 0, ok: 0 };
    for (const r of rows) if (brand === "all" || String(r.brand_user_id) === brand) c[r.status]++;
    return c;
  }, [rows, brand]);
  useEffect(() => setShown(PAGE), [brand, status, kind]);

  return (
    <section className="space-y-4">
      <LimitAlertList alerts={apiAlerts} />
      <SystemHealthSection />
      <div className="border-t border-line pt-4">
        <SyncHealthSection health={health} alertLog={alertLog} loading={loading} />
      </div>

      <div className="border-t border-line pt-4">
        <ApiUsageCard />
      </div>

      <div className="flex flex-wrap items-start justify-between gap-2 border-t border-line pt-4">
        <div className="min-w-0">
          <h2 className="section-title">Semakan spend GMV Max</h2>
          <p className="text-sm text-muted-fg">
            Setiap pagi (selepas 07:00) spend yang kami simpan dibandingkan dengan kos kempen TikTok sendiri, bagi semalam
            dan 7 hari sebelumnya. Merah = beza lebih 2% <b>dan</b> lebih RM20. Brand tidak nampak halaman ini.
          </p>
          <p className="mt-1 text-sm text-muted-fg">
            Setiap akaun iklan disemak dari hari pertama data kempennya; hari sebelum itu tiada baris. LIVE yang melintasi
            tengah malam boleh jadi Kuning (beza dalam had yang ditunjukkan), tidak pernah OK.
          </p>
          <p className="mt-1 text-sm text-muted-fg">
            Hari yang ditarik semula (jurang, kreatif tertunggak) disemak semula sendiri — baris lama ditulis ganti, tidak dipadam.
          </p>
        </div>
        <button className="btn-ghost !py-2" onClick={load} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />Muat semula
        </button>
      </div>

      {error && (
        <p className="flex items-center gap-1.5 text-sm text-danger">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />{error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <select className="input !w-auto !py-1.5 text-sm" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
          <option value="all">Semua brand</option>
          {brands.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select className="input !w-auto !py-1.5 text-sm" value={kind} onChange={(e) => setKind(e.target.value as any)} aria-label="Jenis">
          <option value="all">Semua jenis</option>
          {(Object.keys(KIND) as Row["kind"][]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
        </select>
        {(["all", "bad", "warn", "ok"] as const).map((s) => (
          <button key={s} onClick={() => setStatus(s)}
            className={`chip cursor-pointer ${status === s ? "bg-primary text-primary-fg" : s === "all" ? "bg-primary/10 text-primary" : STATUS[s].cls}`}>
            {s === "all" ? `Semua (${counts.bad + counts.warn + counts.ok})` : `${STATUS[s].label} (${counts[s]})`}
          </button>
        ))}
      </div>

      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[980px] text-sm">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted-fg">
            <tr>
              <th className="px-3 py-3 font-semibold">Status</th>
              <th className="px-3 py-3 font-semibold">Brand</th>
              <th className="px-3 py-3 font-semibold">Akaun iklan</th>
              <th className="px-3 py-3 font-semibold">Tarikh</th>
              <th className="px-3 py-3 font-semibold">Jenis</th>
              <th className="px-3 py-3 text-right font-semibold">Kami</th>
              <th className="px-3 py-3 text-right font-semibold">TikTok</th>
              <th className="px-3 py-3 text-right font-semibold">Beza</th>
              <th className="px-3 py-3 text-right font-semibold">%</th>
              <th className="px-3 py-3 font-semibold">Nota</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={10} className="px-4 py-8 text-center text-muted-fg">
                <Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden="true" />Loading…
              </td></tr>
            ) : list.length === 0 ? (
              <tr><td colSpan={10} className="px-4 py-8 text-center text-muted-fg">Tiada baris.</td></tr>
            ) : list.slice(0, shown).map((r) => (
              <tr key={`${r.brand_user_id}|${r.advertiser_id}|${r.stat_date}|${r.kind}`}
                className={`border-b border-line/60 last:border-0 ${r.status === "bad" ? "bg-danger/[0.04]" : ""}`}>
                <td className="px-3 py-2"><span className={`chip ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span></td>
                <td className="whitespace-nowrap px-3 py-2 font-semibold text-ink">{r.brand}</td>
                <td className="px-3 py-2">
                  {r.advertiser_id ? (
                    <>
                      <div className="max-w-[180px] truncate text-ink">{r.advertiser_name || "—"}</div>
                      <div className="font-mono text-[11px] text-muted-fg">{r.advertiser_id}</div>
                    </>
                  ) : <span className="text-muted-fg">Semua akaun</span>}
                </td>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{r.stat_date}</td>
                <td className="whitespace-nowrap px-3 py-2">{KIND[r.kind]}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{fmtRM(r.ours)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{fmtRM(r.tiktok)}</td>
                <td className={`whitespace-nowrap px-3 py-2 text-right font-semibold ${r.status === "bad" ? "text-danger" : ""}`}>{fmtRM(r.diff)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{r.pct == null ? "—" : `${r.pct.toFixed(1)}%`}</td>
                <td className="min-w-[220px] px-3 py-2 text-xs text-muted-fg">{note(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.length > shown && (
        <button className="btn-ghost w-full !py-2" onClick={() => setShown((n) => n + PAGE)}>
          Tunjuk {Math.min(PAGE, list.length - shown)} lagi ({list.length - shown} baki)
        </button>
      )}

      {runs.length > 0 && (
        <div className="glass rounded-2xl p-4">
          <h3 className="mb-2 text-sm font-bold text-ink">Semakan terakhir</h3>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {runs.map((r) => (
              <li key={r.brand_user_id} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-ink">{r.brand}</span>
                <span className="font-mono text-xs text-muted-fg">{r.last_run_at ?? "—"}</span>
                {r.error && <span className="truncate text-xs text-danger" title={r.error}>{r.error}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
