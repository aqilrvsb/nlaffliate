"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Gauge, Loader2, RefreshCw } from "lucide-react";
import { fmtNum } from "@/lib/format";
import type { DayUsage, LimitAlert } from "@/lib/apiUsage";

/**
 * Admin → Semakan Data → Penggunaan API: TikTok API use per day (14 days + today) against
 * TikTok's official limits, the owner alert "Had API TikTok hampir penuh", and our 95% fuses.
 * Real numbers to quote when applying for the next rate tier.
 */
type Fuse = { grp: string; perMin: number; perSec: number; base: { perMin: number; perSec: number }; override: { at: string; why: string } | null };
type Data = {
  days: DayUsage[]; today: DayUsage[]; alerts: LimitAlert[]; fuses: Fuse[];
  groups: { grp: string; label: string; limitMin: number | null }[];
  limits: { app: { perMin: number; perSec: number; perDay: number }; report: { perMin: number; perSec: number; perDay: number } };
  qpd_fuse: number; tier: "advanced" | "premium"; report_day: { calls: number; fuse: number; cap: number };
  capacity: Capacity | null;
};
type QRow = { bid: number; brand: string; status: string; since: string; admitted: boolean; pos: number | null; hold: "queued" | "wa" | "cap" | "cap_start" | "db" | null };
type Capacity = {
  day: { used: number; cap: number; last_hour: number; projected: number; share: number; projected_share: number };
  max: number; guard: number; wa_now: boolean; queue: { ads: QRow[]; shop: QRow[] };
};
const HOLD: Record<NonNullable<QRow["hold"]>, string> = {
  queued: "Dalam giliran",
  wa: "Dihentikan sementara: slot report WhatsApp (±5 min)",
  cap: "Dihentikan sementara: report hari ini ≥ 70% had",
  cap_start: "Belum dimulakan: unjuran hujung hari ≥ 70% had",
  db: "Ditahan: pangkalan data sibuk (Kesihatan sistem)",
};

/** Today's GMV Max report calls against the daily cap + the 90-day back-fill queue (lib/backfill). */
function CapacityPanel({ c, onMax, busy }: { c: Capacity; onMax: (n: number) => void; busy: boolean }) {
  const pct = (x: number) => Math.round(x * 100);
  const tone = (x: number) => (x >= 0.9 ? "bg-red-100 text-red-800" : x >= c.guard ? "bg-amber-100 text-amber-900" : "bg-emerald-50 text-emerald-800");
  const all = [...c.queue.ads.map((r) => ({ ...r, src: "GMV Max" })), ...c.queue.shop.map((r) => ({ ...r, src: "Seller Center" }))];
  return (
    <section className="space-y-2 rounded-xl border border-line bg-white p-3">
      <h3 className="text-sm font-semibold text-ink">Kapasiti hari ini &amp; giliran back-fill</h3>
      <div className="flex flex-wrap gap-2 text-xs">
        <span className={`chip ${tone(c.day.share)}`}>Report GMV Max hari ini (UTC): {fmtNum(c.day.used)} / {fmtNum(c.day.cap)} ({pct(c.day.share)}%)</span>
        <span className={`chip ${tone(c.day.projected_share)}`}>Unjuran hujung hari: {fmtNum(c.day.projected)} ({pct(c.day.projected_share)}%) · 60 min lepas {fmtNum(c.day.last_hour)}</span>
        <span className="chip bg-slate-100 text-slate-700">Pengawal: back-fill baharu tidak bermula bila unjuran ≥ {pct(c.guard)}%; semua back-fill dihentikan sementara bila hari ini ≥ {pct(c.guard)}%</span>
        {c.wa_now && <span className="chip bg-sky-50 text-sky-800">Slot WhatsApp sekarang: back-fill dihentikan sementara</span>}
        <span className="chip bg-indigo-50 text-indigo-800">
          Back-fill serentak (setiap sumber):{" "}
          <select className="ml-1 rounded border border-line bg-white px-1" value={c.max} disabled={busy}
            onChange={(e) => onMax(Number(e.target.value))} aria-label="Back-fill serentak">
            {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </span>
      </div>
      {all.length === 0 ? (
        <p className="text-xs text-muted-fg">Tiada back-fill sejarah 90 hari sedang berjalan atau menunggu.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-muted-fg">
              <tr><th className="px-3 py-2">Brand</th><th className="px-3 py-2">Sumber</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Sejak (MYT)</th><th className="px-3 py-2">Keadaan</th></tr>
            </thead>
            <tbody>
              {all.map((r) => (
                <tr key={`${r.src}-${r.bid}`} className="border-t border-line">
                  <td className="px-3 py-2">{r.brand}</td>
                  <td className="px-3 py-2">{r.src}</td>
                  <td className="px-3 py-2">{r.status === "running" ? "Sedang berjalan" : "Menunggu"}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{r.since}</td>
                  <td className="px-3 py-2">
                    {r.hold == null ? <span className="chip bg-emerald-50 text-emerald-800">Menarik</span>
                      : <span className="chip bg-amber-100 text-amber-900">{HOLD[r.hold]}{r.hold === "queued" && r.pos ? ` #${r.pos}` : ""}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const pctOf = (n: number, lim: number) => (lim > 0 ? Math.round((n / lim) * 100) : null);
function PctChip({ n, lim }: { n: number; lim: number }) {
  const p = pctOf(n, lim);
  if (p == null) return <span className="text-muted-fg">—</span>;
  const tone = p >= 95 ? "bg-red-100 text-red-800" : p >= 90 ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700";
  return <span className={`chip ${tone}`}>{p}%</span>;
}

export function LimitAlertList({ alerts }: { alerts: LimitAlert[] }) {
  const open = alerts.filter((a) => !a.resolved);
  if (!open.length) return null;
  return (
    <div className="space-y-2">
      {open.map((a) => (
        <div key={a.id} className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold">{a.title}</p>
            <p className="break-words">
              <b>{a.label}</b> · puncak {fmtNum(a.peak_min)}/min{a.limit_min ? ` vs had ${fmtNum(a.limit_min)}/min` : ""}
              {" · "}{a.minutes_90} minit ≥90% · {a.refusals}× ditolak TikTok semasa sibuk (40100) · {a.fuse_events}× ditahan fius &gt;30 s / digugurkan
            </p>
            {a.acct_refusals > 0 && (
              <p className="text-xs">
                Info: {a.acct_refusals}× ditolak untuk satu akaun iklan / kedai sahaja ("Request too frequent") — bukan had app,
                tidak mencetuskan amaran.
              </p>
            )}
            <p className="text-xs">Dibuka {a.opened} MYT · terakhir dicetuskan {a.last_seen} MYT{a.endpoints ? ` · ${a.endpoints}` : ""}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ApiUsageCard() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const r = await fetch("/api/admin/api-usage", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setData(d);
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  const reset = async (grp: string) => {
    setBusy(grp);
    await fetch("/api/admin/api-usage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reset: grp }) }).catch(() => null);
    setBusy("");
    load();
  };

  const setTier = async (tier: "advanced" | "premium") => {
    if (!confirm(tier === "premium"
      ? "Tukar ke tahap Premium? Buat ini HANYA selepas TikTok luluskan permohonan (600/min, 20/s, 200,000/hari untuk laporan GMV Max)."
      : "Kembali ke tahap Advanced (360/min, 12/s, 120,000/hari)?")) return;
    setBusy("tier");
    await fetch("/api/admin/api-usage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tier }) }).catch(() => null);
    setBusy("");
    load();
  };
  const setMax = async (n: number) => {
    setBusy("max");
    const r = await fetch("/api/admin/api-usage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ backfill_max: n }) })
      .then((x) => x.json()).catch(() => null);
    setBusy("");
    if (!r?.ok) alert(r?.error || "Gagal menyimpan.");
    load();
  };
  const rows = data ? [...data.today.map((d) => ({ ...d, today: true })), ...data.days.map((d) => ({ ...d, today: false }))] : [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="section-title flex items-center gap-2"><Gauge className="h-5 w-5" aria-hidden="true" />Penggunaan API</h2>
          <p className="text-sm text-muted-fg">
            Panggilan TikTok sebenar berbanding had rasmi TikTok — Marketing API tahap {data?.tier === "advanced" ? "Advanced" : "Premium"}:
            laporan GMV Max {data ? fmtNum(data.limits.report.perSec) : 20}/saat, {data ? fmtNum(data.limits.report.perMin) : "600"}/min,{" "}
            {data ? fmtNum(data.limits.report.perDay) : "200,000"}/hari; endpoint lain {data ? fmtNum(data.limits.app.perSec) : 20}/saat,{" "}
            {data ? fmtNum(data.limits.app.perMin) : "1,200"}/min, {data ? fmtNum(data.limits.app.perDay) : "1,728,000"}/hari. Fius kami pada 95% had —
            kerja sebenar berjalan selaju perlu; keutamaan LIVE &gt; segerak &gt; sejarah &gt; repair hanya bila fius dicapai.
          </p>
        </div>
        <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={load} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />Muat semula
        </button>
      </div>
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {loading && !data && <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Memuatkan…</p>}
      {data && (
        <>
          <LimitAlertList alerts={data.alerts} />
          {data.capacity && <CapacityPanel c={data.capacity} busy={busy === "max"} onMax={setMax} />}
          <div className="flex flex-wrap gap-2 text-xs">
            {data.fuses.map((f) => (
              <span key={f.grp} className={`chip ${f.override ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>
                Fius {f.grp}: {fmtNum(f.perMin)}/min · {f.perSec}/s
                {f.override && (
                  <>
                    {" "}(diturunkan {f.override.why} {f.override.at.slice(0, 16).replace("T", " ")} UTC)
                    <button type="button" className="ml-1 underline" disabled={busy === f.grp} onClick={() => reset(f.grp)}>pulihkan</button>
                  </>
                )}
              </span>
            ))}
            <span className="chip bg-slate-100 text-slate-700">Fius harian: {fmtNum(data.qpd_fuse)}</span>
            <span className={`chip ${data.report_day.calls >= data.report_day.fuse ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700"}`}>
              Laporan GMV Max hari ini (UTC): {fmtNum(data.report_day.calls)} / {fmtNum(data.report_day.cap)} · segerak berhenti pada {fmtNum(data.report_day.fuse)}
            </span>
            <span className="chip bg-indigo-50 text-indigo-800">
              Tahap TikTok: {data.tier === "premium" ? "Premium" : "Advanced"} ({fmtNum(data.limits.report.perMin)}/min · {data.limits.report.perSec}/s)
              <button type="button" className="ml-1 underline" disabled={busy === "tier"}
                onClick={() => setTier(data.tier === "premium" ? "advanced" : "premium")}>
                {data.tier === "premium" ? "kembali ke Advanced" : "tukar ke Premium"}
              </button>
            </span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-muted-fg">
                <tr>
                  <th className="px-3 py-2">Hari (MYT)</th><th className="px-3 py-2">Kumpulan</th>
                  <th className="px-3 py-2 text-right">Panggilan</th><th className="px-3 py-2 text-right">Puncak/min</th>
                  <th className="px-3 py-2 text-right">p95/min</th><th className="px-3 py-2 text-right">Purata/min semasa LIVE</th>
                  <th className="px-3 py-2 text-right">% had</th><th className="px-3 py-2 text-right">40100</th>
                  <th className="px-3 py-2 text-right">Digugurkan</th><th className="px-3 py-2 text-right">Tunggu &gt;30 s</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const label = data.groups.find((g) => g.grp === r.grp)?.label ?? r.grp;
                  return (
                    <tr key={`${r.day}-${r.grp}`} className="border-t border-line">
                      <td className="whitespace-nowrap px-3 py-2">{r.day}{r.today && <span className="ml-1 text-xs text-muted-fg">(setakat ini)</span>}</td>
                      <td className="whitespace-nowrap px-3 py-2">{label}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtNum(r.calls)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtNum(r.peak_min)}{r.limit_min ? <span className="text-muted-fg"> / {fmtNum(r.limit_min)}</span> : null}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtNum(r.p95_min)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.avg_live_min == null ? "—" : fmtNum(r.avg_live_min, 1)}</td>
                      <td className="px-3 py-2 text-right"><PctChip n={r.peak_min} lim={r.limit_min} /></td>
                      <td className={`px-3 py-2 text-right tabular-nums ${r.refusals ? "font-bold text-red-700" : ""}`}>{fmtNum(r.refusals)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${r.giveups ? "font-bold text-amber-800" : ""}`}>{fmtNum(r.giveups)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtNum(r.waits30)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-fg">
            Puncak / p95 = panggilan dalam satu minit (p95 dikira atas minit yang ada panggilan). Purata semasa LIVE = minit yang ada tarikan LIVE.
            % had = puncak ÷ had rasmi TikTok. Had /gmv_max/report/get/ ikut tahap semasa ({data?.tier === "advanced" ? "Advanced" : "Premium"}): {data ? fmtNum(data.limits.report.perMin) : "600"}/min.
            Shop API tiada had rasmi didokumenkan. Ringkasan harian disimpan; data mentah 14 hari.
          </p>
        </>
      )}
    </div>
  );
}
