"use client";

/**
 * IKLAN → GMV Max → Laporan, laid out like AdRate's GMV Max Reports page (fields and flow only; our own wording
 * and design): Refresh + Subscription Settings, a multi-store picker (all by default) and a date range, six KPI
 * cards whose checkboxes put that metric into ONE trend chart (two y-axes: the first unit on the left, the
 * second on the right, dashed), and a store table with sorting and a store → campaign drill-down.
 * Read only: the report comes from the stored GMV Max daily rows (/api/brand/ads/gmv/report, money in RM);
 * report subscriptions (/api/brand/ads/gmv/report/subs) only choose which ad accounts count here.
 */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, Inbox, Loader2, Plug, RefreshCw, Settings2, X } from "lucide-react";
import { fmtNum, fmtRM } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import { alertDialog, confirmDialog, toast } from "@/lib/swal";
import { ErrorBox, Loading, Note, addDays, todayMY, useJson, useEscClose } from "./kit";
import { TypeChip } from "./tabsAds";
import { DateRangeButton, InfoTip } from "./iklan";

type Sum = { spend: number; net: number; orders: number; gmv: number };
type Report = {
  connected: boolean; accounts: number;
  stores: { store_id: string; store_name: string | null }[];
  daily: (Sum & { s: string; d: string })[];
  campaigns: (Sum & { s: string; id: string; name: string | null; type: string | null; adv: string; adv_name: string | null })[];
};
type Reason = "other_shop" | "no_store" | "no_shop" | "no_rate" | "unknown" | "gone" | null;
type Subs = {
  auto_subscribe: boolean; can_edit: boolean;
  items: { advertiser_id: string; advertiser_name: string | null; store_names: string[]; source: "sambungan" | "manual" | "rule"; enabled: boolean; valid: boolean; reason: Reason; last_synced: string | null }[];
  candidates: { advertiser_id: string; advertiser_name: string | null; reason: Reason }[];
  removed?: number;
};

const ZERO: Sum = { spend: 0, net: 0, orders: 0, gmv: 0 };
const add = (a: Sum, b: Sum): Sum => ({ spend: a.spend + b.spend, net: a.net + b.net, orders: a.orders + b.orders, gmv: a.gmv + b.gmv });

/* ── Metrics ── colours: the validated reference categorical palette, fixed order (card order). */
type MKey = "spend" | "net" | "orders" | "cpo" | "gmv" | "roi";
type Unit = "rm" | "n" | "x";
const METRICS: { k: MKey; label: string; unit: Unit; color: string }[] = [
  { k: "spend", label: "Kos", unit: "rm", color: "#257de0" },
  { k: "net", label: "Kos bersih", unit: "rm", color: "#f47230" },
  { k: "orders", label: "Pesanan", unit: "n", color: "#00b894" },
  { k: "cpo", label: "CPO", unit: "rm", color: "#f2a600" },
  { k: "gmv", label: "Hasil", unit: "rm", color: "#ee7fac" },
  { k: "roi", label: "ROI", unit: "x", color: "#008a17" },
];
const val = (s: Sum, k: MKey): number | null =>
  k === "cpo" ? (s.orders > 0 ? s.spend / s.orders : null)
    : k === "roi" ? (s.spend > 0 ? s.gmv / s.spend : null)
    : s[k];
const fmtRoi = (n: number | null) => (n == null ? "—" : n.toFixed(2));
function fmtVal(k: MKey, v: number | null) {
  if (v == null) return "—";
  if (k === "orders") return fmtNum(v);
  if (k === "roi") return fmtRoi(v);
  return fmtRM(v);
}
/** KPI card value: the unit is in the card label, so money shows as a plain 2-decimal number. */
function kpiText(m: { k: MKey; unit: Unit }, v: number | null) {
  if (v == null) return "—";
  return m.unit === "rm" ? fmtNum(v, 2) : fmtVal(m.k, v);
}
const unitLabel = (u: Unit, t: TFn) => (u === "rm" ? "RM" : u === "n" ? t("Pesanan") : "ROI");
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
function datesBetween(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 120; d = addDays(d, 1)) out.push(d);
  return out;
}

export function GmvReportsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const [from, setFrom] = useState(() => addDays(todayMY(), -6));
  const [to, setTo] = useState(() => todayMY());
  const [key, setKey] = useState(0);
  const rep = useJson<Report>(`/api/brand/ads/gmv/report?from=${from}&to=${to}&k=${key}`);
  const [picked, setPicked] = useState<string[]>([]); // empty = all stores
  const [series, setSeries] = useState<MKey[]>(["spend", "orders"]);
  const [subsOpen, setSubsOpen] = useState(false);
  const data = rep.data;

  const storeName = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of data?.stores ?? []) m.set(s.store_id, s.store_name || s.store_id || t("Tanpa kedai"));
    return m;
  }, [data, t]);
  const inScope = (s: string) => !picked.length || picked.includes(s);

  const { total, daily, byStore } = useMemo(() => {
    let total = ZERO;
    const perDay = new Map<string, Sum>();
    const per = new Map<string, Sum>();
    for (const r of data?.daily ?? []) {
      if (!inScope(r.s)) continue;
      total = add(total, r);
      perDay.set(r.d, add(perDay.get(r.d) ?? ZERO, r));
      per.set(r.s, add(per.get(r.s) ?? ZERO, r));
    }
    const daily = datesBetween(from, to).map((d) => ({ d, ...(perDay.get(d) ?? ZERO) }));
    return { total, daily, byStore: per };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, picked, from, to]);

  // Units in the chart: at most two (left axis, right axis).
  const units = useMemo(() => {
    const u: Unit[] = [];
    for (const m of METRICS) if (series.includes(m.k) && !u.includes(m.unit)) u.push(m.unit);
    return u;
  }, [series]);
  function toggle(k: MKey) {
    setSeries((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-fg">
          {t("Laporan harian GMV Max ikut kedai, dengan tapisan beberapa kedai dan pecahan ke setiap kempen. Data dikemas kini sepanjang hari dan mungkin lewat sedikit daripada masa nyata.")}
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost min-h-[40px]" onClick={() => setKey((k) => k + 1)} disabled={rep.loading}>
            <RefreshCw className={`h-4 w-4 ${rep.loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}
          </button>
          <button type="button" className="btn min-h-[40px]" onClick={() => setSubsOpen(true)} disabled={!data?.connected}>
            <Settings2 className="h-4 w-4" aria-hidden="true" />{t("Tetapan Langganan")}
          </button>
        </div>
      </div>

      {rep.loading && !data ? <Loading />
        : rep.error && !data ? <ErrorBox text={rep.error} retry={rep.reload} />
        : data && !data.connected ? (
          <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm">
            <Plug className="h-5 w-5 text-primary" aria-hidden="true" />
            <p className="flex-1 text-ink">{t("Sambungkan TikTok For Business dahulu di tab Sambungan.")}</p>
            <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>
          </div>
        ) : data ? (
          <>
            <div className="glass relative z-10 flex flex-wrap items-center gap-2 rounded-2xl p-3">
              <StoreMulti stores={data.stores} picked={picked} onChange={setPicked} />
              <DateRangeButton from={from} to={to} label={t("Julat tarikh")} onChange={(a, b) => { setFrom(a); setTo(b); }} />
            </div>

            {data.accounts === 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
                <p className="flex-1">{t("Tiada akaun iklan dilanggan untuk laporan ini.")}</p>
                <button type="button" className="btn-ghost" onClick={() => setSubsOpen(true)}>{t("Buka Tetapan Langganan")}</button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              {METRICS.map((m) => {
                const on = series.includes(m.k);
                const blocked = !on && !units.includes(m.unit) && units.length >= 2;
                const label = t(m.label);
                return (
                  <label key={m.k}
                    className={`glass relative flex min-h-[96px] cursor-pointer flex-col justify-between rounded-2xl border-2 p-3 transition ${on ? "" : "border-transparent"} ${blocked ? "cursor-not-allowed" : ""}`}
                    style={on ? { borderColor: m.color } : undefined}
                    title={blocked ? t("Carta boleh tunjuk dua unit sahaja (RM, pesanan, ROI) — nyahtanda satu dahulu.") : undefined}>
                    <span className="flex items-start justify-between gap-2">
                      <span className="flex items-center gap-1 text-sm font-semibold text-ink">
                        {label}{m.unit === "rm" ? " (RM)" : ""}
                        {m.k === "net" && (
                          <InfoTip label={label} text={t("TikTok memuktamadkan kos bersih T+1 (lewat sehingga 11 jam). Untuk hari ini dan semalam, Kos bersih dikira sama dengan Kos sehingga muktamad.")} />
                        )}
                      </span>
                      <input type="checkbox" className="h-4 w-4 accent-primary" checked={on} disabled={blocked} onChange={() => toggle(m.k)}
                        aria-label={t("Tunjuk {m} dalam carta", { m: label })} />
                    </span>
                    <span className="mt-2 text-xl font-extrabold tabular-nums text-ink sm:text-2xl">
                      {kpiText(m, val(total, m.k))}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="glass rounded-2xl p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-ink">{t("Trend")}</p>
                <div className="flex flex-wrap items-center gap-3 text-xs text-ink">
                  {METRICS.filter((m) => series.includes(m.k)).map((m) => (
                    <span key={m.k} className="flex items-center gap-1.5">
                      <svg width="18" height="6" aria-hidden="true"><line x1="0" x2="18" y1="3" y2="3" stroke={m.color} strokeWidth="2" strokeDasharray={units[1] === m.unit ? "4 3" : undefined} /></svg>
                      {t(m.label)}
                      {units.length > 1 && <span className="text-muted-fg">({units[0] === m.unit ? t("kiri") : t("kanan")})</span>}
                    </span>
                  ))}
                </div>
              </div>
              {!data.daily.length || !series.length ? (
                <p className="py-14 text-center text-sm text-muted-fg">{!series.length ? t("Tandakan kad di atas untuk lihat trend.") : t("Tiada data laporan")}</p>
              ) : (
                <ReportChart rows={daily} series={series} units={units} />
              )}
            </div>

            <StoreTable data={data} storeName={storeName} byStore={byStore} inScope={inScope} />

            <Note>{t("Semua jumlah dalam RM (akaun bermata wang lain ditukar pada kadar di Profil). Kos bersih = kos selepas kredit iklan, muktamad T+1 (hari ini dan semalam = Kos); ROI = Hasil ÷ Kos. Tarikh ikut zon waktu setiap akaun iklan.")}</Note>
          </>
        ) : null}

      {subsOpen && <SubsDialog onClose={() => setSubsOpen(false)} onChanged={() => setKey((k) => k + 1)} />}
    </div>
  );
}

/* ── Multi-store picker (all by default) ── */
function StoreMulti({ stores, picked, onChange }: {
  stores: Report["stores"]; picked: string[]; onChange: (v: string[]) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("keydown", key); };
  }, [open]);
  const name = (s: Report["stores"][number]) => s.store_name || s.store_id || t("Tanpa kedai");
  const label = !picked.length ? t("Pilih kedai (semua secara lalai)")
    : picked.length === 1 ? name(stores.find((s) => s.store_id === picked[0]) ?? { store_id: picked[0], store_name: null })
    : t("{n} kedai dipilih", { n: picked.length });
  return (
    <div ref={box} className="relative min-w-0 flex-1 basis-64">
      <button type="button" className="input flex min-h-[40px] w-full items-center justify-between gap-2 !py-1.5 text-left text-sm"
        aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={!stores.length}>
        <span className={`pv truncate ${picked.length ? "text-ink" : "text-muted-fg"}`}>{stores.length ? label : t("Tiada kedai tersedia")}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />
      </button>
      {open && (
        <div role="listbox" aria-multiselectable="true" aria-label={t("Kedai")}
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-xl border border-line bg-white p-1 shadow-xl">
          <button type="button" className="w-full rounded-lg px-3 py-2 text-left text-sm font-semibold text-primary hover:bg-slate-50" onClick={() => { onChange([]); setOpen(false); }}>
            {t("Semua kedai")}
          </button>
          {stores.map((s) => {
            const on = picked.includes(s.store_id);
            return (
              <label key={s.store_id} role="option" aria-selected={on} className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-slate-50">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={on}
                  onChange={() => onChange(on ? picked.filter((x) => x !== s.store_id) : [...picked, s.store_id])} />
                <span className="pv min-w-0 flex-1 break-words text-ink">{name(s)}</span>
                {s.store_id && <span className="font-mono text-xs text-muted-fg">{s.store_id}</span>}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── Trend chart: one chart, up to two y-axes (left = first unit, right = second unit, dashed) ── */
/** Smallest of 1, 2, 2.5, 5, 10 × 10^k that is ≥ v. */
function niceStep(v: number) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
/** Left axis: about four round steps. Right axis: the same number of steps, so both share the gridlines. */
function axes(maxL: number, maxR: number | null) {
  const stepL = niceStep((maxL > 0 ? maxL : 1) / 4);
  const n = Math.max(2, Math.ceil((maxL > 0 ? maxL : 1) / stepL));
  const stepR = maxR == null ? 0 : niceStep((maxR > 0 ? maxR : 1) / n);
  return { n, topL: stepL * n, topR: stepR * n };
}
function tick(u: Unit, v: number) {
  if (u === "x") return String(+v.toFixed(2));
  return v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(+v.toFixed(1));
}

function ReportChart({ rows, series, units }: { rows: (Sum & { d: string })[]; series: MKey[]; units: Unit[] }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(700);
  const [hi, setHi] = useState<number | null>(null);
  // Measure before the first paint, so a phone never sees the 700px default (page scrolling sideways).
  useLayoutEffect(() => {
    const el = box.current;
    if (el) setW(Math.max(260, Math.floor(el.getBoundingClientRect().width)));
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 240;
  const two = units.length > 1;
  const pad = { l: 52, r: two ? 48 : 12, t: 18, b: 26 };
  const iw = w - pad.l - pad.r, ih = H - pad.t - pad.b;
  const ms = METRICS.filter((m) => series.includes(m.k));
  const peak = (u: Unit) => Math.max(0, ...ms.filter((m) => m.unit === u).flatMap((m) => rows.map((r) => val(r, m.k) ?? 0)));
  const ax = axes(peak(units[0]), two ? peak(units[1]) : null);
  const max: Record<string, number> = { [units[0]]: ax.topL, ...(two ? { [units[1]]: ax.topR } : {}) };
  const x = (i: number) => pad.l + (rows.length === 1 ? iw / 2 : (i / (rows.length - 1)) * iw);
  const y = (u: Unit, v: number) => pad.t + ih - (v / max[u]) * ih;
  const path = (m: (typeof METRICS)[number]) => {
    let d = "", pen = false;
    rows.forEach((r, i) => {
      const v = val(r, m.k);
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(m.unit, v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const fr = Array.from({ length: ax.n + 1 }, (_, i) => i / ax.n);
  const step = Math.max(1, Math.ceil(rows.length / Math.max(2, Math.floor(iw / 70))));
  // Date labels every `step` days plus the last day; one too close to the last day is dropped.
  const last = rows.length - 1;
  const xs = rows.map((_, i) => i).filter((i) => i === last || (i % step === 0 && (i === 0 || last - i >= step / 2)));
  function move(e: React.MouseEvent<SVGSVGElement>) {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0;
    rows.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    setHi(best);
  }
  const h = hi != null ? rows[hi] : null;
  const dashed = (u: Unit) => (two && u === units[1] ? "5 4" : undefined);
  return (
    <div ref={box} className="relative w-full min-w-0 [contain:inline-size]">
      <svg width={w} height={H} role="img" className="block" onMouseMove={move} onClick={move} onMouseLeave={() => setHi(null)}
        aria-label={t("Trend harian: {m}", { m: ms.map((m) => t(m.label)).join(", ") })}>
        <text x={pad.l - 6} y={10} textAnchor="end" className="fill-slate-500 text-[10px] font-semibold">{unitLabel(units[0], t)}</text>
        {two && <text x={w - pad.r + 6} y={10} textAnchor="start" className="fill-slate-500 text-[10px] font-semibold">{unitLabel(units[1], t)}</text>}
        {fr.map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={w - pad.r} y1={pad.t + ih - f * ih} y2={pad.t + ih - f * ih} stroke="currentColor" className="text-slate-200" strokeWidth={1} />
            <text x={pad.l - 6} y={pad.t + ih - f * ih + 3} textAnchor="end" className="fill-slate-500 text-[10px] tabular-nums">{tick(units[0], f * max[units[0]])}</text>
            {two && <text x={w - pad.r + 6} y={pad.t + ih - f * ih + 3} textAnchor="start" className="fill-slate-500 text-[10px] tabular-nums">{tick(units[1], f * max[units[1]])}</text>}
          </g>
        ))}
        {xs.map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor={rows.length > 1 && i === 0 ? "start" : rows.length > 1 && i === rows.length - 1 ? "end" : "middle"}
            className="fill-slate-500 text-[10px] tabular-nums">{dm(rows[i].d)}</text>
        ))}
        {h && <line x1={x(hi!)} x2={x(hi!)} y1={pad.t} y2={pad.t + ih} stroke="currentColor" className="text-slate-300" strokeWidth={1} />}
        {ms.map((m) => (
          <path key={m.k} d={path(m)} fill="none" stroke={m.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={dashed(m.unit)} />
        ))}
        {rows.length === 1 && ms.map((m) => { const v = val(rows[0], m.k); return v == null ? null : <circle key={m.k} cx={x(0)} cy={y(m.unit, v)} r={4} fill={m.color} />; })}
        {h && ms.map((m) => {
          const v = val(h, m.k);
          return v == null ? null : <circle key={m.k} cx={x(hi!)} cy={y(m.unit, v)} r={4.5} fill={m.color} stroke="white" strokeWidth={2} />;
        })}
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-6 z-10 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg"
          style={{ left: Math.min(Math.max(x(hi!) - 80, 0), w - 170) }}>
          <p className="font-semibold">{dm(h.d)}</p>
          {ms.map((m) => (
            <p key={m.k} className="flex items-center gap-1.5 tabular-nums">
              <span className="h-2 w-2 rounded-full" style={{ background: m.color }} aria-hidden="true" />
              {t(m.label)}: {fmtVal(m.k, val(h, m.k))}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Store table with sorting and the store → campaign drill-down ── */
type SortK = "name" | MKey;
function StoreTable({ data, storeName, byStore, inScope }: {
  data: Report; storeName: Map<string, string>; byStore: Map<string, Sum>; inScope: (s: string) => boolean;
}) {
  const t = useT();
  const [sort, setSort] = useState<{ k: SortK; dir: 1 | -1 }>({ k: "spend", dir: -1 });
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(50);
  useEffect(() => { setShown(50); }, [open]);
  const cmp = (a: { name: string; s: Sum }, b: { name: string; s: Sum }) => {
    if (sort.k === "name") return a.name.localeCompare(b.name) * sort.dir;
    const va = val(a.s, sort.k), vb = val(b.s, sort.k);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return (va - vb) * sort.dir;
  };
  const rows = Array.from(byStore.entries()).map(([id, s]) => ({ id, name: storeName.get(id) ?? (id || t("Tanpa kedai")), s })).sort(cmp);
  const camps = (sid: string) => data.campaigns.filter((c) => c.s === sid && inScope(c.s))
    .map((c) => ({ c, name: c.name || c.id, s: { spend: c.spend, net: c.net, orders: c.orders, gmv: c.gmv } })).sort(cmp);
  const cols: { k: SortK; label: string; right?: boolean; tip?: string }[] = [
    { k: "name", label: "Kedai" },
    { k: "spend", label: "Kos", right: true },
    { k: "net", label: "Kos bersih", right: true },
    { k: "orders", label: "Pesanan", right: true },
    { k: "cpo", label: "Kos/Pesanan", right: true },
    { k: "gmv", label: "Hasil", right: true },
    { k: "roi", label: "ROI", right: true },
  ];
  const click = (k: SortK) => setSort((s) => (s.k === k ? { k, dir: (s.dir * -1) as 1 | -1 } : { k, dir: k === "name" ? 1 : -1 }));
  const cells = (s: Sum) => (
    <>
      <td className="px-3 py-2.5 text-right tabular-nums">{fmtRM(s.spend)}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">{fmtRM(s.net)}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(s.orders)}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">{fmtVal("cpo", val(s, "cpo"))}</td>
      <td className="px-3 py-2.5 text-right tabular-nums">{fmtRM(s.gmv)}</td>
      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{fmtRoi(val(s, "roi"))}</td>
    </>
  );
  return (
    <div className="glass overflow-hidden rounded-2xl">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="bg-slate-50 text-xs text-muted-fg">
            <tr>
              {cols.map((c) => {
                const on = sort.k === c.k;
                return (
                  <th key={c.k} scope="col" className={`px-3 py-2.5 font-semibold ${c.right ? "text-right" : "text-left"}`}
                    aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                    <button type="button" className={`inline-flex items-center gap-1 hover:text-ink ${on ? "text-ink" : ""}`} onClick={() => click(c.k)}>
                      {t(c.label)}
                      {on ? (sort.dir === 1 ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />)
                        : <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden="true" />}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {!rows.length && (
              <tr><td colSpan={7} className="py-14 text-center text-sm text-muted-fg">
                <Inbox className="mx-auto mb-2 h-8 w-8 text-slate-300" aria-hidden="true" />{t("Tiada data laporan")}
              </td></tr>
            )}
            {rows.map((r) => {
              const isOpen = open === r.id;
              const list = isOpen ? camps(r.id) : [];
              return (
                <Fragment key={r.id}>
                  <tr className="cursor-pointer border-t border-line/60 hover:bg-slate-50/70" onClick={() => setOpen(isOpen ? null : r.id)}>
                    <td className="px-3 py-2.5">
                      <button type="button" className="flex items-start gap-1.5 text-left" aria-expanded={isOpen}
                        onClick={(e) => { e.stopPropagation(); setOpen(isOpen ? null : r.id); }}>
                        {isOpen ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />}
                        <span>
                          <span className="pv block font-semibold text-ink">{r.name}</span>
                          {r.id && <span className="block font-mono text-xs text-muted-fg">{r.id}</span>}
                        </span>
                      </button>
                    </td>
                    {cells(r.s)}
                  </tr>
                  {/* Drill-down: the store's campaigns as rows of the same table, so the columns line up. */}
                  {isOpen && (
                    <tr className="bg-slate-50/60">
                      <td colSpan={7} className="px-3 pb-1 pt-2 pl-9 text-xs font-semibold text-muted-fg">{t("Kempen: {n}", { n: list.length })}</td>
                    </tr>
                  )}
                  {isOpen && list.slice(0, shown).map(({ c, name, s }) => (
                    <tr key={`${c.adv}:${c.id}`} className="border-t border-line/40 bg-slate-50/60 text-[13px]">
                      <td className="max-w-[22rem] py-2 pl-9 pr-3">
                        <span className="pv block break-words font-medium text-ink">{name}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
                          {(c.type === "LIVE" || c.type === "PRODUCT") && <TypeChip type={c.type} />}
                          <span className="font-mono">{c.id}</span>
                          {c.adv_name && <span className="pv">· {c.adv_name}</span>}
                        </span>
                      </td>
                      {cells(s)}
                    </tr>
                  ))}
                  {isOpen && list.length > shown && (
                    <tr className="bg-slate-50/60">
                      <td colSpan={7} className="px-3 py-2 pl-9">
                        <button type="button" className="text-xs font-semibold text-primary underline" onClick={() => setShown((n) => n + 50)}>
                          {t("Tunjuk 50 lagi ({n} berbaki)", { n: list.length - shown })}
                        </button>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── Report Subscription Settings ── */
function reasonText(r: Reason, t: TFn) {
  switch (r) {
    case "other_shop": return t("Kedai lain — tidak disambung");
    case "no_store": return t("Tiada kedai GMV Max");
    case "no_shop": return t("Menunggu TikTok Shop disambung");
    case "no_rate": return t("Kadar mata wang belum ditetapkan");
    case "gone": return t("Tiada lagi dalam kebenaran TikTok");
    case "unknown": return t("Mata wang akaun belum diketahui");
    default: return "";
  }
}
function fmtWhen(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const my = new Date(d.getTime() + 8 * 3600_000).toISOString();
  return `${my.slice(8, 10)}/${my.slice(5, 7)}/${my.slice(0, 4)} ${my.slice(11, 16)}`;
}

function SubsDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<Subs>("/api/brand/ads/gmv/report/subs");
  const [state, setState] = useState<Subs | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (data) setState(data); }, [data]);
  useEscClose(onClose, !!busy);
  const s = state;
  const edit = !!s?.can_edit;

  async function post(body: Record<string, unknown>, tag: string) {
    setBusy(tag);
    try {
      const r = await fetch("/api/brand/ads/gmv/report/subs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(tx(j?.error) || t("Gagal."));
      setState(j as Subs);
      onChanged();
      return j as Subs;
    } catch (e: any) {
      await alertDialog({ title: t("Tidak berjaya"), text: e?.message || t("Ralat."), variant: "warning" });
      return null;
    } finally {
      setBusy(null);
    }
  }
  async function clean() {
    const bad = s?.items.filter((i) => !i.valid).length ?? 0;
    if (!bad) { toast(t("Tiada langganan tidak sah")); return; }
    const ok = await confirmDialog({
      title: t("Bersihkan langganan tidak sah?"),
      text: t("{n} langganan yang akaun iklannya tidak disambung akan dibuang. Tetapan ini sahaja berubah — tiada apa dihantar ke TikTok.", { n: bad }),
      confirmText: t("Bersihkan"), cancelText: t("Batal"), danger: true,
    });
    if (!ok) return;
    const j = await post({ op: "clean" }, "clean");
    if (j) toast(t("{n} langganan dibuang", { n: j.removed ?? bad }));
  }

  const title = t("Tetapan Langganan Laporan");
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            <p className="font-extrabold text-ink">{title}</p>
            <p className="text-xs text-muted-fg">{t("Langganan menentukan akaun iklan mana yang dikira dalam laporan kedai GMV Max.")}</p>
          </div>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} disabled={!!busy} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {loading && !s ? <Loading /> : error && !s ? <ErrorBox text={error} retry={reload} /> : s ? (
            <>
              {!edit && <p className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-muted-fg">{t("Hanya brand boleh ubah tetapan ini.")}</p>}
              <div className="flex items-center justify-between gap-3 rounded-xl border border-line p-3">
                <div>
                  <p className="font-semibold text-ink">{t("Langgan automatik sasaran peraturan")}</p>
                  <p className="text-xs text-muted-fg">{t("Bila Peraturan Auto GMV Max mengikat akaun iklan, langganan laporannya dicipta secara automatik. Berkuat kuasa bila Peraturan Auto dilancarkan.")}</p>
                </div>
                <Switch on={s.auto_subscribe} disabled={!edit || !!busy} label={t("Langgan automatik sasaran peraturan")}
                  onClick={() => void post({ op: "auto", on: !s.auto_subscribe }, "auto")} />
              </div>
              {edit && (
                <div className="flex flex-wrap items-center gap-2">
                  <select className="input min-h-[40px] min-w-0 flex-1 basis-60 !py-1.5 text-sm" value={pick} onChange={(e) => setPick(e.target.value)} aria-label={t("Pilih akaun iklan")}>
                    <option value="">{s.candidates.length ? t("Pilih akaun iklan") : t("Semua akaun iklan sudah dilanggan")}</option>
                    {s.candidates.map((c) => (
                      <option key={c.advertiser_id} value={c.advertiser_id}>
                        {(c.advertiser_name || c.advertiser_id) + (c.reason ? ` — ${reasonText(c.reason, t)}` : "")}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn min-h-[40px]" disabled={!pick || !!busy}
                    onClick={async () => { const j = await post({ op: "add", advertiser_id: pick }, "add"); if (j) { setPick(""); toast(t("Langganan ditambah")); } }}>
                    {busy === "add" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Tambah")}
                  </button>
                  <button type="button" className="btn-ghost min-h-[40px]" disabled={!!busy} onClick={() => void clean()}>
                    {busy === "clean" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Bersihkan tidak sah")}
                  </button>
                </div>
              )}
              <div className="overflow-x-auto rounded-xl border border-line">
                <table className="w-full min-w-[620px] text-sm">
                  <thead className="bg-slate-50 text-xs text-muted-fg">
                    <tr>
                      <th scope="col" className="px-3 py-2 text-left font-semibold">{t("Akaun iklan")}</th>
                      <th scope="col" className="px-3 py-2 text-left font-semibold">{t("Sumber")}</th>
                      <th scope="col" className="px-3 py-2 text-left font-semibold">{t("Terakhir disegerak")}</th>
                      <th scope="col" className="px-3 py-2 text-left font-semibold">
                        <span className="inline-flex items-center gap-1">{t("Kesahan")}
                          <InfoTip label={t("Kesahan")} text={t("Sah = akaun iklan disambung ke kedai brand ini dan datanya disegerak. Tidak sah = tiada data untuk akaun ini sehingga ia disambung.")} />
                        </span>
                      </th>
                      <th scope="col" className="px-3 py-2 text-left font-semibold">{t("Aktif")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!s.items.length && (
                      <tr><td colSpan={5} className="py-10 text-center text-muted-fg">
                        <Inbox className="mx-auto mb-2 h-8 w-8 text-slate-300" aria-hidden="true" />{t("Tiada langganan")}
                      </td></tr>
                    )}
                    {s.items.map((i) => (
                      <tr key={i.advertiser_id} className="border-t border-line/60 align-top">
                        <td className="px-3 py-2.5">
                          <p className="pv font-semibold text-ink">{i.advertiser_name || i.advertiser_id}</p>
                          <p className="font-mono text-xs text-muted-fg">{i.advertiser_id}</p>
                          {i.store_names.length > 0 && <p className="pv text-xs text-muted-fg">{i.store_names.join(", ")}</p>}
                        </td>
                        <td className="px-3 py-2.5 text-xs">{i.source === "sambungan" ? t("Sambungan") : i.source === "rule" ? t("Peraturan") : t("Manual")}</td>
                        <td className="px-3 py-2.5 text-xs tabular-nums">{fmtWhen(i.last_synced)}</td>
                        <td className="px-3 py-2.5 text-xs">
                          {i.valid ? <span className="chip bg-emerald-100 text-emerald-800">{t("Sah")}</span> : (
                            <>
                              <span className="chip bg-danger/10 text-danger">{t("Tidak sah")}</span>
                              {i.reason && <p className="mt-1 text-muted-fg">{reasonText(i.reason, t)}</p>}
                            </>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <Switch on={i.enabled} disabled={!edit || !!busy} label={t("Aktifkan langganan {a}", { a: i.advertiser_name || i.advertiser_id })}
                            onClick={() => void post({ op: "enable", advertiser_id: i.advertiser_id, on: !i.enabled }, `en:${i.advertiser_id}`)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Note>{t("Menutup langganan hanya menyembunyikan akaun iklan itu daripada laporan ini — penyegerakan dan tab lain tidak berubah.")}</Note>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function Switch({ on, disabled, label, onClick }: { on: boolean; disabled?: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50 ${on ? "bg-primary" : "bg-slate-300"}`}>
      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${on ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}
