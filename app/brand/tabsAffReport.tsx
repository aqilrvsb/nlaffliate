"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ClipboardCopy, Download, Link2, Pencil, Tag, Trash2, UserCheck, UserMinus, Users, X } from "lucide-react";
import { fmtRM, fmtNum, fmtDate } from "@/lib/format";
import { confirmDialog, toast } from "@/lib/swal";
import { useLang, useT } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import { Note, downloadCsv, useBrandName, useRange } from "./kit";
import { CreatorAvatar } from "./avatar";
import { type ShopBase, ShopFrame, accLabel, useShop } from "./tabsShop";

/* ── Types (lib/affReport.ts) ───────────────────────────────────── */

type Totals = { lives: number; secs: number; live_gmv: number; video_gmv: number; orders: number; viewers: number; contents: number };
type Row = Totals & { id: string; name: string; kind: "affiliate" | "label"; affiliate_id: number | null; accounts: string[]; keys: string[] };
type Acc = Totals & { acc: string; username: string; nickname: string | null; types: string[] };
type Mapping = { acc: string; affiliate_id: number | null; label: string | null; name: string };
type Resp = ShopBase & {
  rows: Row[]; unmatched: Acc[]; affiliates: { id: number; name: string }[]; mappings: Mapping[]; video_to: string | null;
};

const sales = (r: Totals) => r.live_gmv + r.video_gmv;
const hmm = (secs: number) => {
  const m = Math.round(secs / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
};
const totalOf = (rows: Totals[]): Totals => rows.reduce<Totals>((a, r) => ({
  lives: a.lives + r.lives, secs: a.secs + r.secs, live_gmv: a.live_gmv + r.live_gmv, video_gmv: a.video_gmv + r.video_gmv,
  orders: a.orders + r.orders, viewers: a.viewers + r.viewers, contents: a.contents + r.contents,
}), { lives: 0, secs: 0, live_gmv: 0, video_gmv: 0, orders: 0, viewers: 0, contents: 0 });
const active = (r: Totals) => r.lives > 0 || r.contents > 0 || sales(r) > 0 || r.orders > 0;

/** The owner's sheet columns, in order (BM text is the i18n key). */
const COLS = [
  "TOTAL DURATION", "TOTAL GMV (LIVE)", "SALES BEG KUNING", "TOTAL ORDER", "VIEWER", "BIL CONTENT", "TOTAL SALES",
] as const;
const cells = (r: Totals) => [hmm(r.secs), fmtRM(r.live_gmv), fmtRM(r.video_gmv), fmtNum(r.orders), fmtNum(Math.round(r.viewers)), fmtNum(r.contents), fmtRM(sales(r))];
const csvCells = (r: Totals) => [hmm(r.secs), r.live_gmv.toFixed(2), r.video_gmv.toFixed(2), r.orders, Math.round(r.viewers), r.contents, sales(r).toFixed(2)];

/* ── Tab ────────────────────────────────────────────────────────── */

export function AffiliateReportTab({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<Resp>("affreport", from, to);
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} lives
      uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE", "videos"]}
      what="report setiap affiliate (LIVE + video Beg Kuning)">
      {(d) => <Report d={d} from={from} to={to} reload={res.reload} />}
    </ShopFrame>
  );
}

function Report({ d, from, to, reload }: { d: Resp; from: string; to: string; reload: () => void }) {
  const t = useT();
  const en = useLang() === "en";
  const brand = useBrandName();
  const [sel, setSel] = useState<string[]>([]);
  const [assign, setAssign] = useState<{ acc: string; current?: Mapping } | null>(null);
  const [manage, setManage] = useState<{ keys: string[] | null; name?: string } | null>(null);
  const [allUnmatched, setAllUnmatched] = useState(false);

  // A selection that no longer exists (other range) is dropped, never kept as a hidden filter.
  const ids = useMemo(() => new Set(d.rows.map((r) => r.id)), [d.rows]);
  const picked = sel.filter((s) => ids.has(s));
  const rows = picked.length ? d.rows.filter((r) => picked.includes(r.id)) : d.rows;
  const tot = totalOf(rows);
  const un = d.unmatched;
  const unTot = totalOf(un);
  const shownUn = allUnmatched ? un : un.slice(0, 25);
  const range = from === to ? fmtDate(from) : `${fmtDate(from)} – ${fmtDate(to)}`;
  const [busy, setBusy] = useState("");
  const unname = async (r: Row) => {
    if (r.keys.length > 1) { setManage({ keys: r.keys, name: r.name }); return; }
    const acc = r.keys[0];
    const yes = await confirmDialog({
      title: t("Buang nama @{acc}?", { acc }),
      text: t("Akaun kembali ke \"Belum dipadankan\". Angka tidak berubah."),
      confirmText: t("Buang"), danger: true,
    });
    if (!yes) return;
    setBusy(r.id);
    try {
      const res = await fetch(`/api/brand/names?acc=${encodeURIComponent(acc)}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      toast(t("Nama dibuang."));
      reload();
    } catch {
      toast(t("Gagal membuang nama."), "error");
    } finally {
      setBusy("");
    }
  };
  const videoLate = !d.video_to || d.video_to < to;

  const csv = () => {
    const head = [t("NAMA AKAUN"), ...COLS.map((c) => t(c))];
    const lines: (string | number)[][] = rows.map((r) => [r.name, ...csvCells(r)]);
    lines.push([t("TOTAL"), ...csvCells(tot)]);
    if (un.length && !picked.length) {
      lines.push([]);
      lines.push([t("Belum dipadankan")]);
      for (const a of un) lines.push([`@${a.username}`, ...csvCells(a)]);
    }
    downloadCsv(`affiliate-${from}_${to}.csv`, head, lines);
  };

  const wa = async () => {
    const list = rows.filter(active);
    const idle = rows.length - list.length;
    const text = [
      "*AFFILIATE*",
      [brand, range].filter(Boolean).join(" · "),
      ...list.map((r, i) => waBlock(`${i + 1}. *${r.name}*`, r, t)),
      idle > 0 ? `\n${t("{n} affiliate tiada aktiviti dalam julat ini.", { n: idle })}` : "",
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
        <AffPicker rows={d.rows} sel={picked} onChange={setSel} />
        <div className="ml-auto flex flex-wrap gap-2">
          <button className="btn-ghost" onClick={() => setManage({ keys: null })}>
            <Tag className="h-4 w-4" aria-hidden="true" />{t("Urus padanan")}{d.mappings.length ? ` (${d.mappings.length})` : ""}
          </button>
          <button className="btn-ghost" onClick={csv} disabled={!rows.length && !un.length}>
            <Download className="h-4 w-4" aria-hidden="true" />{t("Export CSV")}
          </button>
          <button className="btn" onClick={wa} disabled={!rows.length}>
            <ClipboardCopy className="h-4 w-4" aria-hidden="true" />{t("Salin format WhatsApp")}
          </button>
        </div>
      </div>

      <div className="glass relative overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[980px] border-collapse text-sm">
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
            {rows.map((r) => (
              <tr key={r.id} className="odd:bg-white even:bg-[#fff5f7]">
                <th scope="row" className="sticky left-0 z-[1] w-[45vw] min-w-[120px] max-w-[45vw] sm:w-auto sm:min-w-[150px] sm:max-w-[320px] border border-line bg-inherit px-3 py-2 text-left font-normal">
                  <span className="flex min-w-0 items-center gap-2">
                    <CreatorAvatar username={r.accounts[0] ?? r.name} />
                    <span className="block min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-1.5 font-semibold text-ink">
                        <span className="line-clamp-2 min-w-0 break-words">{r.name}</span>
                        {r.kind === "label" && <span className="chip !py-0 bg-violet-100 text-xs lg:text-[10px] text-violet-800">{t("Nama brand")}</span>}
                      </span>
                      <span className="block max-w-full truncate text-xs text-muted-fg" title={r.accounts.map((a) => `@${a}`).join(", ")}>
                        {r.accounts.map((a) => `@${a}`).join(", ") || "—"}
                      </span>
                    </span>
                    {r.keys.length > 0 && (
                      <button className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted-fg hover:bg-red-50 hover:text-danger disabled:opacity-50 sm:h-8 sm:w-8"
                        onClick={() => unname(r)} disabled={busy === r.id}
                        title={t("Buang nama")} aria-label={t("Buang nama {name}", { name: r.name })}>
                        <UserMinus className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                </th>
                {cells(r).map((v, i) => (
                  <td key={i} className={`border border-line px-3 py-2 text-right tabular-nums ${i === 6 ? "font-semibold text-ink" : ""}`}>{v}</td>
                ))}
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={8} className="border border-line px-3 py-6 text-center text-sm text-muted-fg">
                  {un.length
                    ? t("Belum ada akaun yang diberi nama — tetapkan nama akaun di bahagian \"Belum dipadankan\" di bawah.")
                    : t("Tiada LIVE atau video affiliate dalam julat ini.")}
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

      {un.length > 0 && !picked.length && (
        <section className="glass rounded-2xl p-4" aria-labelledby="aff-unmatched">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="aff-unmatched" className="font-bold text-ink">
              {t("Belum dipadankan")} <span className="font-normal text-muted-fg">({fmtNum(un.length)} {t("akaun")})</span>
            </h3>
            <p className="text-xs text-muted-fg tabular-nums">
              LIVE {fmtNum(unTot.lives)} · {t("GMV LIVE")} {fmtRM(unTot.live_gmv)} · {t("Beg Kuning")} {fmtRM(unTot.video_gmv)} · <b className="text-ink">{t("Total Sales")} {fmtRM(sales(unTot))}</b>
            </p>
          </div>
          <p className="mb-3 text-xs text-muted-fg">
            {t("Akaun TikTok dalam data kedai yang belum diberi nama. Tetapkan nama sekali — ia dipakai untuk semua tarikh dan tab (Report LIVE, Ranking, WhatsApp).")}
          </p>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="text-left text-xs text-muted-fg">
                <tr>
                  <th scope="col" className="sticky left-0 z-[1] bg-white py-1.5 pr-3 font-semibold">{t("Akaun TikTok")}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">LIVE</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">{t("TOTAL DURATION")}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">{t("TOTAL GMV (LIVE)")}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">{t("SALES BEG KUNING")}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">{t("TOTAL SALES")}</th>
                  <th scope="col" className="py-1.5 text-right font-semibold"><span className="sr-only">{t("Tindakan")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shownUn.map((a) => (
                  <tr key={a.acc}>
                    <td className="sticky left-0 z-[1] bg-white py-1.5 pr-3">
                      <span className="flex items-center gap-2">
                        <CreatorAvatar username={a.username} />
                        <span className="block min-w-0">
                          <span className="block max-w-[150px] truncate font-semibold text-ink sm:max-w-[260px]" title={`@${a.username}`}>@{a.username}</span>
                          <span className="block max-w-[150px] truncate text-xs text-muted-fg sm:max-w-[260px]">
                            {[a.nickname, ...a.types.map((x) => accLabel(t, x))].filter(Boolean).join(" · ") || "—"}
                          </span>
                        </span>
                      </span>
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{fmtNum(a.lives)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{hmm(a.secs)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{fmtRM(a.live_gmv)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{fmtRM(a.video_gmv)}</td>
                    <td className="py-1.5 pr-3 text-right font-semibold tabular-nums text-ink">{fmtRM(sales(a))}</td>
                    <td className="py-1.5 text-right">
                      <button className="btn-ghost min-h-[40px] !px-2 !py-1 text-xs" onClick={() => setAssign({ acc: a.username })}>
                        <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />{t("Tetapkan nama")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {un.length > shownUn.length && (
            <button className="btn-ghost mt-2 text-xs" onClick={() => setAllUnmatched(true)}>
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />{t("Tunjuk semua ({n})", { n: un.length })}
            </button>
          )}
        </section>
      )}

      <Note>
        {t("Semua angka dari TikTok Shop (Seller Center) — tiada Spend dalam report ini.")}{" "}
        {t("LIVE (Tempoh, GMV LIVE, Viewer) hampir masa nyata; LIVE hari ini dikemas kini setiap ~10 minit.")}{" "}
        {t("Beg Kuning, Order video & Bil Content ialah data TikTok T+1 (sehingga {d}).", { d: d.video_to ? fmtDate(d.video_to) : "—" })}{" "}
        {t("TOTAL ORDER = pesanan SKU LIVE + video. VIEWER = LIVE views GMV Max bila LIVE itu beriklan, jika tidak views Seller Center (sama seperti Report LIVE). Bil Content = video yang dipos dalam julat ini.")}{" "}
        {t("Nama akaun hanya dari \"Tetapkan nama\" oleh brand — tiada padanan automatik. Buang nama untuk kembalikan akaun ke \"Belum dipadankan\"; angka tidak berubah.")}
      </Note>

      {assign && (
        <AssignDialog acc={assign.acc} current={assign.current} affiliates={d.affiliates}
          labels={[...new Set(d.mappings.map((m) => m.label).filter((l): l is string => !!l))]}
          onClose={() => setAssign(null)} onSaved={() => { setAssign(null); reload(); }} />
      )}
      {manage && !assign && (
        <ManageDialog mappings={manage.keys ? d.mappings.filter((m) => manage.keys!.includes(m.acc)) : d.mappings}
          name={manage.name} onClose={() => setManage(null)}
          onEdit={(m) => setAssign({ acc: m.acc, current: m })} onChanged={reload} />
      )}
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
  ].join("\n");
}

/* ── "Akaun Affiliate" multi-select ─────────────────────────────── */

function AffPicker({ rows, sel, onChange }: { rows: Row[]; sel: string[]; onChange: (s: string[]) => void }) {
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
  const list = rows.filter((r) => !q || r.name.toLowerCase().includes(q.toLowerCase()) || r.accounts.some((a) => a.includes(q.toLowerCase())));
  const toggle = (id: string) => onChange(sel.includes(id) ? sel.filter((s) => s !== id) : [...sel, id]);
  return (
    <div className="relative" ref={box}>
      <button className="btn-ghost" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={!rows.length}>
        <Users className="h-4 w-4" aria-hidden="true" />
        {t("Akaun Affiliate")}: <b className="text-ink">{sel.length ? t("{n} dipilih", { n: sel.length }) : t("Semua")}</b>
        <ChevronDown className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-80 rounded-xl border border-line bg-white p-2 shadow-lg">
          <input className="input mb-2 w-full" placeholder={t("Cari nama atau @akaun")} value={q} onChange={(e) => setQ(e.target.value)}
            aria-label={t("Cari nama atau @akaun")} autoFocus />
          <ul role="listbox" aria-multiselectable="true" className="max-h-72 overflow-y-auto">
            {list.map((r) => (
              <li key={r.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-pink-50">
                  <input type="checkbox" checked={sel.includes(r.id)} onChange={() => toggle(r.id)} />
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <span className="text-xs tabular-nums text-muted-fg">{fmtRM(sales(r))}</span>
                </label>
              </li>
            ))}
            {!list.length && <li className="px-2 py-2 text-sm text-muted-fg">{t("Tiada padanan.")}</li>}
          </ul>
          <div className="mt-2 flex justify-between gap-2 border-t border-line pt-2">
            <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange(list.map((r) => r.id))}>{t("Pilih semua")}</button>
            <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange([])}>{t("Kosongkan")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Dialogs ────────────────────────────────────────────────────── */

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const t = useT();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="aff-dlg-title" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id="aff-dlg-title" className="text-lg font-bold text-ink">{title}</h2>
          <button className="rounded-lg p-1 text-muted-fg hover:bg-muted" onClick={onClose} aria-label={t("Tutup")}>
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function AssignDialog({ acc, current, affiliates, labels, onClose, onSaved }: {
  acc: string; current?: Mapping; affiliates: { id: number; name: string }[]; labels: string[];
  onClose: () => void; onSaved: () => void;
}) {
  const t = useT();
  const [mode, setMode] = useState<"aff" | "label">(current?.label || !affiliates.length ? "label" : "aff");
  const [affId, setAffId] = useState<string>(current?.affiliate_id ? String(current.affiliate_id) : "");
  const [label, setLabel] = useState(current?.label ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const body = mode === "aff" ? { acc, affiliate_id: Number(affId) || null } : { acc, label };
      const res = await fetch("/api/brand/names", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || t("Gagal menyimpan."));
      toast(t("Nama disimpan untuk @{acc}.", { acc }));
      onSaved();
    } catch (e: any) {
      setErr(e?.message || t("Gagal menyimpan."));
    } finally {
      setBusy(false);
    }
  };
  const ok = mode === "aff" ? !!affId : !!label.trim();
  return (
    <Modal title={t("Tetapkan nama untuk @{acc}", { acc })} onClose={onClose}>
      <fieldset className="space-y-3">
        <legend className="sr-only">{t("Jenis nama")}</legend>
        <label className={`flex items-start gap-2 rounded-xl border p-3 ${mode === "aff" ? "border-primary bg-pink-50/50" : "border-line"}`}>
          <input type="radio" name="aff-mode" className="mt-1" checked={mode === "aff"} onChange={() => setMode("aff")} disabled={!affiliates.length} />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-ink">{t("Affiliate brand ini")}</span>
            {affiliates.length ? (
              <select className="input mt-1 w-full" value={affId} onChange={(e) => { setAffId(e.target.value); setMode("aff"); }}
                aria-label={t("Pilih affiliate")}>
                <option value="">{t("— Pilih affiliate —")}</option>
                {affiliates.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            ) : (
              <span className="block text-xs text-muted-fg">{t("Tiada affiliate berdaftar pada brand katalog anda.")}</span>
            )}
          </span>
        </label>
        <label className={`flex items-start gap-2 rounded-xl border p-3 ${mode === "label" ? "border-primary bg-pink-50/50" : "border-line"}`}>
          <input type="radio" name="aff-mode" className="mt-1" checked={mode === "label"} onChange={() => setMode("label")} />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-ink">{t("Nama sendiri (tiada login)")}</span>
            <input className="input mt-1 w-full" list="aff-labels" maxLength={80} value={label}
              placeholder={t("cth. Akaun Rasmi, Host Aina")} aria-label={t("Nama sendiri")}
              onChange={(e) => { setLabel(e.target.value); setMode("label"); }} />
            <datalist id="aff-labels">{labels.map((l) => <option key={l} value={l} />)}</datalist>
            <span className="mt-1 block text-xs text-muted-fg">{t("Guna nama yang sama untuk beberapa akaun — ia digabungkan dalam report.")}</span>
          </span>
        </label>
      </fieldset>
      {err && <p className="mt-3 text-sm text-danger" role="alert">{err}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button className="btn" onClick={save} disabled={!ok || busy}>
          <Link2 className="h-4 w-4" aria-hidden="true" />{busy ? t("Menyimpan…") : t("Simpan")}
        </button>
      </div>
    </Modal>
  );
}

function ManageDialog({ mappings, name, onClose, onEdit, onChanged }: {
  mappings: Mapping[]; name?: string; onClose: () => void; onEdit: (m: Mapping) => void; onChanged: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState("");
  const remove = async (m: Mapping) => {
    const yes = await confirmDialog({
      title: t("Buang padanan @{acc}?", { acc: m.acc }),
      text: t("Akaun ini kembali ke \"Belum dipadankan\". Angka tidak berubah."),
      confirmText: t("Buang"), danger: true,
    });
    if (!yes) return;
    setBusy(m.acc);
    try {
      const res = await fetch(`/api/brand/names?acc=${encodeURIComponent(m.acc)}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      toast(t("Padanan dibuang."));
      onChanged();
    } catch {
      toast(t("Gagal membuang padanan."), "error");
    } finally {
      setBusy("");
    }
  };
  return (
    <Modal title={name ? t("Buang nama — {name}", { name }) : t("Urus padanan nama")} onClose={onClose}>
      <p className="mb-3 text-sm text-muted-fg">{t("Nama yang brand tetapkan untuk akaun TikTok. Buang nama untuk kembalikan akaun ke \"Belum dipadankan\" (angka tidak berubah).")}</p>
      {mappings.length ? (
        <ul className="divide-y divide-line">
          {mappings.map((m) => (
            <li key={m.acc} className="flex items-center gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-ink">@{m.acc}</span>
                <span className="block truncate text-xs text-muted-fg">
                  → {m.name}{m.label ? ` · ${t("Nama brand")}` : ""}
                </span>
              </span>
              <button className="btn-ghost min-h-[40px] !px-2 !py-1 text-xs" onClick={() => onEdit(m)} aria-label={t("Ubah @{acc}", { acc: m.acc })}>
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Ubah")}
              </button>
              <button className="btn-ghost min-h-[40px] !px-2 !py-1 text-xs text-danger" onClick={() => remove(m)} disabled={busy === m.acc}
                aria-label={t("Buang @{acc}", { acc: m.acc })}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Buang")}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl bg-muted/50 p-4 text-center text-sm text-muted-fg">
          {name ? t("Semua nama untuk baris ini sudah dibuang.") : t("Belum ada padanan. Guna \"Tetapkan nama\" pada akaun di bahagian Belum dipadankan.")}
        </p>
      )}
      <div className="mt-4 flex justify-end">
        <button className="btn-ghost" onClick={onClose}>{t("Tutup")}</button>
      </div>
    </Modal>
  );
}
