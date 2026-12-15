"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ClipboardCopy, Download, PlaySquare, Users } from "lucide-react";
import { fmtRM, fmtNum, fmtDate } from "@/lib/format";
import { toast } from "@/lib/swal";
import { useT } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import { Note, downloadCsv, useBrandName, useRange } from "./kit";
import { AccLabel, CreatorAvatar } from "./avatar";
import { type ShopBase, ShopFrame, accLabel, useShop } from "./tabsShop";

/* ── Types (lib/affReport.ts) ───────────────────────────────────── */

type Totals = { lives: number; secs: number; live_gmv: number; video_gmv: number; orders: number; viewers: number; contents: number; spend: number };
/** One TikTok account (@username) over the range. */
type Row = Totals & { acc: string; username: string; nickname: string | null; types: string[]; aff?: string | null };
/** CSV name: "Name (AFL-…) · @username" for a linked affiliate, else "@username". */
const accName = (r: Row) => (r.aff ? `${r.aff} · @${r.username}` : `@${r.username}`);
type Resp = ShopBase & { rows: Row[]; video_to: string | null; spend_unmatched?: number };

const sales = (r: Totals) => r.live_gmv + r.video_gmv;
/**
 * Owner's ROI (%): Total Spend ÷ Total Sales × 100, rounded to 2 decimals (null when there are no
 * sales; 0 when sales came with no spend). E.g. RM43.21 ÷ RM4,165.52 × 100 = 1.0373 → 1.04.
 */
const roiPct = (r: Totals) => {
  const s = sales(r);
  return s > 0 ? Math.round(((r.spend / s) * 100 + Number.EPSILON) * 100) / 100 : null;
};
const roiTxt = (r: Totals) => {
  const v = roiPct(r);
  return v == null ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const hmm = (secs: number) => {
  const m = Math.round(secs / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
};
const totalOf = (rows: Totals[]): Totals => rows.reduce<Totals>((a, r) => ({
  lives: a.lives + r.lives, secs: a.secs + r.secs, live_gmv: a.live_gmv + r.live_gmv, video_gmv: a.video_gmv + r.video_gmv,
  orders: a.orders + r.orders, viewers: a.viewers + r.viewers, contents: a.contents + r.contents, spend: a.spend + r.spend,
}), { lives: 0, secs: 0, live_gmv: 0, video_gmv: 0, orders: 0, viewers: 0, contents: 0, spend: 0 });
const active = (r: Totals) => r.lives > 0 || r.contents > 0 || sales(r) > 0 || r.orders > 0 || r.spend > 0;

/** The owner's sheet columns, in order (BM text is the i18n key). */
const COLS = [
  "TOTAL DURATION", "TOTAL GMV (LIVE)", "SALES BEG KUNING", "TOTAL ORDER", "VIEWER", "BIL CONTENT", "TOTAL SALES", "TOTAL SPEND", "ROI (%)",
] as const;
const cells = (r: Totals) => [
  hmm(r.secs), fmtRM(r.live_gmv), fmtRM(r.video_gmv), fmtNum(r.orders), fmtNum(Math.round(r.viewers)), fmtNum(r.contents), fmtRM(sales(r)),
  fmtRM(r.spend), roiTxt(r),
];
const csvCells = (r: Totals) => [
  hmm(r.secs), r.live_gmv.toFixed(2), r.video_gmv.toFixed(2), r.orders, Math.round(r.viewers), r.contents, sales(r).toFixed(2),
  r.spend.toFixed(2), roiPct(r) == null ? "" : roiPct(r)!.toFixed(2),
];

/* ── Tab ────────────────────────────────────────────────────────── */

export function AffiliateReportTab({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<Resp>("affreport", from, to);
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} lives
      uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE", "videos"]}
      what="report setiap akaun TikTok (LIVE + video Beg Kuning)">
      {(d) => <Report d={d} from={from} to={to} />}
    </ShopFrame>
  );
}

function Report({ d, from, to }: { d: Resp; from: string; to: string }) {
  const t = useT();
  const brand = useBrandName();
  const [sel, setSel] = useState<string[]>([]);

  // A selection that no longer exists (other range) is dropped, never kept as a hidden filter.
  const accs = useMemo(() => new Set(d.rows.map((r) => r.acc)), [d.rows]);
  const picked = sel.filter((s) => accs.has(s));
  const rows = picked.length ? d.rows.filter((r) => picked.includes(r.acc)) : d.rows;
  const tot = totalOf(rows);
  const range = from === to ? fmtDate(from) : `${fmtDate(from)} – ${fmtDate(to)}`;
  const videoLate = !d.video_to || d.video_to < to;

  const csv = () => {
    const head = [t("NAMA AKAUN"), ...COLS.map((c) => t(c))];
    const lines: (string | number)[][] = rows.map((r) => [accName(r), ...csvCells(r)]);
    lines.push([t("TOTAL"), ...csvCells(tot)]);
    downloadCsv(`affiliate-${from}_${to}.csv`, head, lines);
  };

  const wa = async () => {
    const list = rows.filter(active);
    const idle = rows.length - list.length;
    const text = [
      "*AFFILIATE*",
      [brand, range].filter(Boolean).join(" · "),
      ...list.map((r, i) => waBlock(r.aff ? `${i + 1}. *${r.aff}* @${r.username}` : `${i + 1}. *@${r.username}*`, r, t)),
      idle > 0 ? `\n${t("{n} akaun tiada aktiviti dalam julat ini.", { n: idle })}` : "",
      waBlock(`*${t("TOTAL")}*`, tot, t),
      videoLate ? `\n_${t("Beg Kuning & Content: data TikTok T+1 (sehingga {d}).", { d: d.video_to ? fmtDate(d.video_to) : "—" })}_` : "",
    ].filter(Boolean).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast(t("Format WhatsApp disalin."));
    } catch {
      toast(t("Tidak dapat menyalin — benarkan akses papan keratan."), "error");
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <AccPicker rows={d.rows} sel={picked} onChange={setSel} />
        <div className="ml-auto flex flex-wrap gap-2">
          <button className="btn-ghost" onClick={csv} disabled={!rows.length}>
            <Download className="h-4 w-4" aria-hidden="true" />{t("Export CSV")}
          </button>
          <button className="btn" onClick={wa} disabled={!rows.length}>
            <ClipboardCopy className="h-4 w-4" aria-hidden="true" />{t("Salin format WhatsApp")}
          </button>
        </div>
      </div>

      <div className="glass relative overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[1180px] border-collapse text-sm">
          <caption className="sr-only">{t("Affiliate")} · {range}</caption>
          <thead>
            <tr>
              <th scope="col" className="th-sheet w-[45vw] min-w-[120px] max-w-[45vw] sm:w-auto sm:min-w-[150px] sm:max-w-[320px] border border-pink-600 px-3 py-2 text-left font-bold">{t("NAMA AKAUN")}</th>
              {COLS.map((c) => (
                <th key={c} scope="col" className="th-sheet border border-pink-600 px-3 py-2 text-right font-bold">{t(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const sub = [r.nickname, ...r.types.map((x) => accLabel(t, x))].filter(Boolean).join(" · ");
              return (
                <tr key={r.acc} className="odd:bg-white even:bg-[#fff5f7]">
                  <th scope="row" className="sticky left-0 z-[1] w-[45vw] min-w-[120px] max-w-[45vw] sm:w-auto sm:min-w-[150px] sm:max-w-[320px] border border-line bg-inherit px-3 py-2 text-left font-normal">
                    <span className="flex min-w-0 items-center gap-2">
                      <CreatorAvatar username={r.username} />
                      <AccLabel username={r.username} aff={r.aff} sub={sub || "—"} />
                    </span>
                  </th>
                  {cells(r).map((v, i) => (
                    <td key={i} className={`border border-line px-3 py-2 text-right tabular-nums ${i === 6 ? "font-semibold text-ink" : ""}`}>
                      {i === 2 && (r.video_gmv > 0 || r.contents > 0) ? (
                        // Sales Beg Kuning → this account's video gallery in a new tab (same range).
                        <a href={`/brand/videos?acc=${encodeURIComponent(r.username)}&from=${from}&to=${to}`} target="_blank" rel="noopener"
                          title={t("Buka galeri video Beg Kuning akaun ini")}
                          className="touch-link inline-flex items-center gap-1 font-semibold text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary">
                          {v}<PlaySquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        </a>
                      ) : v}
                    </td>
                  ))}
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={10} className="border border-line px-3 py-6 text-center text-sm text-muted-fg">
                  {t("Tiada LIVE atau video dalam julat ini.")}
                </td>
              </tr>
            )}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="bg-slate-900 font-bold text-white">
                <th scope="row" className="sticky left-0 z-[1] w-[45vw] min-w-[120px] max-w-[45vw] sm:w-auto sm:min-w-[150px] sm:max-w-[320px] border border-slate-700 bg-slate-900 px-3 py-2 text-left">
                  {t("TOTAL")}{picked.length ? ` · ${t("{n} dipilih", { n: picked.length })}` : ""}
                </th>
                {cells(tot).map((v, i) => <td key={i} className="border border-slate-700 px-3 py-2 text-right tabular-nums">{v}</td>)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <Note>
        {t("Sales, Order, Viewer & Content dari TikTok Shop (Seller Center). TOTAL SPEND dari GMV Max: spend LIVE yang dipadankan (sama seperti Report LIVE) + spend video kempen produk bagi akaun itu (mata wang lain ditukar ikut kadar Profile). ROI (%) = TOTAL SPEND ÷ TOTAL SALES × 100.")}{" "}
        {(d.spend_unmatched ?? 0) > 0 && <>{t("Spend video {rm} tidak dapat dipadankan dengan mana-mana akaun (tidak dikira dalam baris).", { rm: fmtRM(d.spend_unmatched ?? 0) })}{" "}</>}
        {t("LIVE (Tempoh, GMV LIVE, Viewer) hampir masa nyata; LIVE hari ini dikemas kini setiap ~10 minit.")}{" "}
        {t("Beg Kuning, Order video & Bil Content ialah data TikTok T+1 (sehingga {d}).", { d: d.video_to ? fmtDate(d.video_to) : "—" })}{" "}
        {t("TOTAL ORDER = pesanan SKU LIVE + video. VIEWER = LIVE views GMV Max bila LIVE itu beriklan, jika tidak views Seller Center (sama seperti Report LIVE). Bil Content = video yang dipos dalam julat ini.")}{" "}
        {t("Satu baris bagi setiap akaun TikTok (@username) dalam data kedai untuk julat ini.")}
      </Note>
    </>
  );
}

function waBlock(title: string, r: Totals, t: TFn) {
  return [
    "",
    title,
    `${t("Tempoh")}: ${hmm(r.secs)} | ${t("GMV LIVE")}: ${fmtRM(r.live_gmv)}`,
    `${t("Beg Kuning")}: ${fmtRM(r.video_gmv)} | Order: ${fmtNum(r.orders)}`,
    `Viewer: ${fmtNum(Math.round(r.viewers))} | Content: ${fmtNum(r.contents)}`,
    `${t("Total Sales")}: *${fmtRM(sales(r))}*`,
    `Spend ${fmtRM(r.spend)} · ROI ${roiTxt(r)}`,
  ].join("\n");
}

/* ── "Akaun Affiliate" multi-select (@accounts) ─────────────────── */

function AccPicker({ rows, sel, onChange }: { rows: Row[]; sel: string[]; onChange: (s: string[]) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const needle = q.trim().replace(/^@/, "").toLowerCase();
  const list = rows.filter((r) => !needle || r.acc.includes(needle) || (r.nickname ?? "").toLowerCase().includes(needle)
    || (r.aff ?? "").toLowerCase().includes(needle));
  const toggle = (acc: string) => onChange(sel.includes(acc) ? sel.filter((s) => s !== acc) : [...sel, acc]);
  return (
    <div className="relative" ref={box}>
      <button className="btn-ghost" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={!rows.length}>
        <Users className="h-4 w-4" aria-hidden="true" />
        {t("Akaun Affiliate")}: <b className="text-ink">{sel.length ? t("{n} dipilih", { n: sel.length }) : t("Semua")}</b>
        <ChevronDown className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-white p-2 shadow-lg">
          <input className="input mb-2 w-full" placeholder={t("Cari @akaun atau nama")} value={q} onChange={(e) => setQ(e.target.value)}
            aria-label={t("Cari @akaun atau nama")} autoFocus />
          <ul role="listbox" aria-multiselectable="true" className="max-h-72 overflow-y-auto">
            {list.map((r) => (
              <li key={r.acc}>
                <label className="flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-pink-50">
                  <input type="checkbox" checked={sel.includes(r.acc)} onChange={() => toggle(r.acc)} />
                  <span className="pv min-w-0 flex-1 truncate" title={[r.aff, `@${r.username}`, r.nickname].filter(Boolean).join(" · ")}>
                    {r.aff ? <>{r.aff} <span className="text-muted-fg">@{r.username}</span></> : `@${r.username}`}
                  </span>
                  <span className="text-xs tabular-nums text-muted-fg">{fmtRM(sales(r))}</span>
                </label>
              </li>
            ))}
            {!list.length && <li className="px-2 py-2 text-sm text-muted-fg">{t("Tiada padanan.")}</li>}
          </ul>
          <div className="mt-2 flex justify-between gap-2 border-t border-line pt-2">
            <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange(list.map((r) => r.acc))}>{t("Pilih semua")}</button>
            <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange([])}>{t("Kosongkan")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
