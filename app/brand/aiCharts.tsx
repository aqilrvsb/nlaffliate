"use client";

import { type ReactNode, useState } from "react";
import { type Block, showTick, showValue, type Unit } from "@/lib/aiDeck";
import { useT } from "@/lib/lang";
import { labelEvery, useWidth } from "./kit";

/** Charts of the AI's presentations: line, grouped columns, ranking bars, share of a whole. Every chart also opens as a table. */
type Chart = Extract<Block, { type: "chart" }>;
/** Fixed order, never cycled (checked for colour-blind readers side by side in this order). */
export const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const MUTED = "#64748b", TEXT = "#0f172a", GRID = "#e2e8f0";

/** Clean axis from data that may go below zero. */
function axis(values: number[]) {
  const hi = Math.max(0, ...values), lo = Math.min(0, ...values), raw = (hi - lo || 1) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw - 1e-12) ?? 10) * mag;
  const top = Math.ceil(hi / step - 1e-9) * step, bottom = Math.floor(lo / step + 1e-9) * step;
  return { top: top === bottom ? step : top, bottom, ticks: Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => Number((bottom + i * step).toPrecision(12))) };
}
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function Tip({ left, top, title, rows }: { left: number; top: number; title: string; rows: { color: string; name: string; value: string }[] }) {
  return (
    <div className="pointer-events-none absolute z-10 w-max max-w-[220px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-lift print:hidden" style={{ left, top }}>
      <p className="mb-1 break-words text-slate-500">{title}</p>
      {rows.map((r) => (
        <p key={r.name} className="flex items-center gap-1.5"><span className="h-0.5 w-3 shrink-0 rounded" style={{ background: r.color }} /><b className="tabular-nums text-slate-900">{r.value}</b><span className="truncate text-slate-500">{r.name}</span></p>
      ))}
    </div>
  );
}

/** Line and column charts share the frame: one value axis, x labels, one hover band per x. */
function XY({ c, big }: { c: Chart; big: boolean }) {
  const [box, boxW] = useWidth<HTMLDivElement>(620), [hover, setHover] = useState<number | null>(null);
  const line = c.kind === "line", n = c.x.length, size = big ? 15 : 12;
  const W = Math.max(240, boxW), H = big ? 380 : 250, { top, bottom, ticks } = axis(c.series.flatMap((s) => s.data.map((v) => v ?? 0)));
  const reach = Math.max(Math.abs(top), Math.abs(bottom)), L = Math.max(34, Math.max(...ticks.map((v) => showTick(v, reach, c.unit).length)) * size * 0.58 + 12), R = line ? 14 : 6, T = size + 10, B = size + 16;
  const band = (W - L - R) / n, y = (v: number) => T + (H - T - B) * (1 - (v - bottom) / (top - bottom)), cx = (i: number) => L + band * (i + 0.5);
  const k = c.series.length, bw = Math.max(2, Math.min(24, (band * 0.72 - 2 * (k - 1)) / k));
  const column = (x: number, v: number) => {
    const y0 = y(0), y1 = y(v), h = Math.abs(y0 - y1), r = Math.min(4, h, bw / 2), d = v >= 0 ? 1 : -1;
    return h < 0.5 ? "" : `M${x},${y0} V${y1 + r * d} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r * d} V${y0} Z`;
  };
  const path = (data: (number | null)[]) => { let pen = false; return data.map((v, i) => { if (v == null) { pen = false; return ""; } const p = `${pen ? "L" : "M"}${cx(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; return p; }).join(""); };
  const every = labelEvery(n, W - L - R, Math.min(110, Math.max(44, Math.max(...c.x.map((s) => Math.min(14, s.length))) * size * 0.58 + 10)));
  // Direct labels: every column when they are few, else only the highest point of the first series.
  const few = !line && n * k <= 8 && band > 56 * k * (big ? 1.25 : 1);
  const peak = c.series[0].data.reduce<number>((a, v, i) => (v != null && (a < 0 || v > (c.series[0].data[a] ?? -Infinity)) ? i : a), -1);
  const tag = (x: number, v: number, key: string) => <text key={key} x={Math.min(W - 30, Math.max(L + 12, x))} y={v >= 0 ? y(v) - 6 : y(v) + size + 3} textAnchor="middle" fontSize={size} fontWeight={700} fill={TEXT}>{showTick(v, Math.max(reach, 1e4 - 1), c.unit)}</text>;
  const move = (i: number) => ({ onMouseEnter: () => setHover(i), onFocus: () => setHover(i), onTouchStart: () => setHover(i) });
  return (
    <div className="relative" ref={box} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={c.title || c.series.map((s) => s.name).join(", ")}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#cbd5e1" : GRID} strokeWidth={1} />
            <text x={L - 7} y={y(v) + size / 3} textAnchor="end" fontSize={size} fill={MUTED} style={{ fontVariantNumeric: "tabular-nums" }}>{showTick(v, reach, c.unit)}</text>
          </g>
        ))}
        {hover != null && (line ? <line x1={cx(hover)} x2={cx(hover)} y1={T} y2={H - B} stroke="#94a3b8" strokeWidth={1} /> : <rect x={L + band * hover} y={T} width={band} height={H - T - B} fill={TEXT} opacity={0.04} />)}
        {line && k === 1 && bottom === 0 && !c.series[0].data.includes(null) && <path d={`${path(c.series[0].data)}L${cx(n - 1)},${y(0)}L${cx(0)},${y(0)}Z`} fill={SERIES[0]} opacity={0.1} />}
        {c.series.map((s, j) => line
          ? <path key={s.name + j} d={path(s.data)} fill="none" stroke={SERIES[j]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          : s.data.map((v, i) => (v == null ? null : <path key={`${j}-${i}`} d={column(cx(i) - (k * bw + (k - 1) * 2) / 2 + j * (bw + 2), v)} fill={SERIES[j]} />)))}
        {line && c.series.map((s, j) => s.data.map((v, i) => (v != null && (i === hover || i === n - 1 || (s.data[i - 1] == null && s.data[i + 1] == null)) ? <circle key={`${j}-${i}`} cx={cx(i)} cy={y(v)} r={4} fill={SERIES[j]} stroke="#fff" strokeWidth={2} /> : null)))}
        {few ? c.series.flatMap((s, j) => s.data.map((v, i) => (v == null ? null : tag(cx(i) - (k * bw + (k - 1) * 2) / 2 + j * (bw + 2) + bw / 2, v, `${j}-${i}`))))
          : k === 1 && peak >= 0 && tag(cx(peak), c.series[0].data[peak]!, "peak")}
        {c.x.map((s, i) => (i % every === 0 ? <text key={i} x={cx(i)} y={H - 7} textAnchor="middle" fontSize={size} fill={MUTED}>{cut(s, Math.max(6, Math.floor((band * every) / (size * 0.56))))}</text> : null))}
        {c.x.map((s, i) => <rect key={i} x={L + band * i} y={0} width={band} height={H} fill="transparent" tabIndex={0} aria-label={`${s}: ${c.series.map((r) => `${r.name} ${showValue(r.data[i], c.unit)}`).join(", ")}`} style={{ outline: "none" }} {...move(i)} />)}
      </svg>
      {hover != null && <Tip left={Math.min(Math.max(0, W - 200), Math.max(0, cx(hover) + 12))} top={T} title={c.x[hover]} rows={c.series.map((s, j) => ({ color: SERIES[j], name: s.name, value: showValue(s.data[hover], c.unit) }))} />}
    </div>
  );
}

/** Ranking: names on the left, one bar each, the value at its tip. */
function Bars({ c, big }: { c: Chart; big: boolean }) {
  const data = c.series[0].data, max = Math.max(...data.map((v) => Math.abs(v ?? 0))) || 1;
  return (
    <ul className={big ? "space-y-3" : "space-y-2"}>
      {c.x.map((name, i) => {
        const v = data[i];
        return (
          <li key={i} className="group grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3" title={`${name}: ${showValue(v, c.unit)}`}>
            <span className={`line-clamp-2 break-words text-right leading-tight text-slate-700 ${big ? "text-base" : "text-xs"}`}>{name}</span>
            <span className="flex min-w-0 items-center gap-2">
              <span className={`shrink rounded-r group-hover:brightness-110 ${big ? "h-6" : "h-[18px]"}`} style={{ width: `${(Math.abs(v ?? 0) / max) * 100}%`, minWidth: v ? 2 : 0, background: (v ?? 0) < 0 ? SERIES[7] : SERIES[0], printColorAdjust: "exact" }} />
              <b className={`shrink-0 tabular-nums text-slate-900 ${big ? "text-base" : "text-xs"}`}>{showValue(v, c.unit)}</b>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** One whole split into parts; the list under it carries every name, value and share. */
function Share({ c, big }: { c: Chart; big: boolean }) {
  const data = c.series[0].data.map((v) => v ?? 0), all = data.reduce((a, v) => a + v, 0) || 1, pct = (v: number) => `${((v / all) * 100).toFixed(1).replace(/\.0$/, "")}%`;
  return (
    <div>
      <div className="flex h-7 gap-0.5" role="img" aria-label={c.x.map((s, i) => `${s} ${pct(data[i])}`).join(", ")}>
        {data.map((v, i) => v > 0 && <span key={i} title={`${c.x[i]}: ${showValue(v, c.unit)} (${pct(v)})`} className="min-w-[3px] rounded hover:brightness-110" style={{ flexGrow: v, flexBasis: 0, background: SERIES[i], printColorAdjust: "exact" }} />)}
      </div>
      <ul className={`mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-2 ${big ? "text-base" : "text-xs"}`}>
        {c.x.map((s, i) => (
          <li key={i} className="flex items-baseline gap-2"><span className="h-2.5 w-2.5 shrink-0 self-center rounded-sm" style={{ background: SERIES[i], printColorAdjust: "exact" }} /><span className="min-w-0 flex-1 break-words text-slate-700">{s}</span><b className="tabular-nums text-slate-900">{pct(data[i])}</b><span className="tabular-nums text-slate-500">{showValue(data[i], c.unit)}</span></li>
        ))}
      </ul>
    </div>
  );
}

export function ValueTable({ columns, rows, big }: { columns: { label: string; unit: Unit }[]; rows: (string | number | null)[][]; big?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
      <table className={`w-full border-collapse ${big ? "text-base" : "text-xs sm:text-sm"}`}>
        <thead><tr className="bg-slate-50 text-left text-slate-500">{columns.map((c, i) => <th key={i} className={`px-3 py-2 font-semibold ${c.unit === "text" ? "" : "text-right"}`}>{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-slate-100">{r.map((v, j) => <td key={j} className={`px-3 py-2 align-top ${columns[j].unit === "text" ? "break-words text-slate-700" : "whitespace-nowrap text-right tabular-nums text-slate-900"} ${j === 0 ? "font-semibold" : ""}`}>{showValue(v, columns[j].unit)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function ChartBlock({ c, big = false }: { c: Chart; big?: boolean }) {
  const t = useT(), [table, setTable] = useState(false);
  const wrap = (body: ReactNode) => (
    <figure className="rounded-2xl border border-slate-200 bg-white p-4" data-chart={c.title}>
      <figcaption className="mb-3 flex items-start justify-between gap-3">
        <span className={`font-bold text-slate-900 ${big ? "text-lg" : "text-sm"}`}>{c.title}</span>
        <button type="button" onClick={() => setTable(!table)} className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 print:hidden">{table ? t("Graf") : t("Jadual")}</button>
      </figcaption>
      {!table && c.series.length > 1 && (
        <p className={`mb-2 flex flex-wrap gap-x-4 gap-y-1 text-slate-600 ${big ? "text-base" : "text-xs"}`}>
          {c.series.map((s, i) => <span key={i} className="flex items-center gap-1.5"><span className={`w-3 shrink-0 rounded-sm ${c.kind === "line" ? "h-0.5" : "h-2.5"}`} style={{ background: SERIES[i], printColorAdjust: "exact" }} />{s.name}</span>)}
        </p>
      )}
      {body}
      {c.note && <p className={`mt-2 text-slate-500 ${big ? "text-sm" : "text-xs"}`}>{c.note}</p>}
    </figure>
  );
  if (table) return wrap(<ValueTable big={big} columns={[{ label: "", unit: "text" }, ...c.series.map((s) => ({ label: s.name, unit: c.unit }))]} rows={c.x.map((x, i) => [x, ...c.series.map((s) => s.data[i])])} />);
  return wrap(c.kind === "bar" ? <Bars c={c} big={big} /> : c.kind === "share" ? <Share c={c} big={big} /> : <XY c={c} big={big} />);
}
