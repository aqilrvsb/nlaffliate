"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Download, RefreshCw } from "lucide-react";
import { fmtCpv, fmtDate, fmtNum, fmtRM } from "@/lib/format";
import { useT } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { SheetData, SheetLive } from "@/lib/liveSheet";
import { ErrorBox, Loading, Note, downloadCsv, fmtRoas, useJson, useRange } from "./kit";

/**
 * Reporting Sheet per LIVE, laid out like the owner's own sheet (29 Dec 2026): one block per LIVE, one row every
 * 15 minutes since it started. Fixed step, date filter only (owner: "remove filter masa, fix 15 minute").
 */
const STEP = 15;
const PAGE = 10;
/** A GMV Max reading older than this says nothing about the row: shown as "—", never guessed. */
const READING_MAX_AGE = 15;
type Mode = "cum" | "slot";
export type SheetRow = {
  m0: number; m1: number; cpv: number | null; views: number | null; gross: number | null; cost: number | null; roi: number | null;
  vb: number | null; cvb: number | null;
};

const ms = (w: string) => Date.parse(`${w.slice(0, 19).replace(" ", "T")}Z`);
const lenOf = (l: SheetLive) => Math.min(48 * 60, Math.max(1, Math.round(((l.end ? ms(l.end) : Date.now() + 8 * 3600_000) - ms(l.start)) / 60_000)));

/** The last reading at or before minute m (0 at the start of the LIVE; null when nothing recent enough). */
function reading(xs: number[][], m: number, maxAge: number): number[] | null {
  if (m <= 0) return [0, 0, 0];
  let hit: number[] | null = null;
  for (const x of xs) { if (x[0] <= m) hit = x; else break; }
  return hit && m - hit[0] <= maxAge ? hit.slice(1) : null;
}

export function sheetRows(l: SheetLive, step: number, mode: Mode): SheetRow[] {
  if (!l.minutes.length && !l.ads.length) return [];
  const len = lenOf(l), n = Math.ceil(len / step), out: SheetRow[] = [];
  const ended = !l.running;
  // Boosts are stored on change only, so an old reading still holds; before the first one there was no boost yet.
  const boostAt = (m: number): number[] | null =>
    !l.boosts.length ? null : m >= len && ended && l.boost ? [l.boost.budget, l.boost.cost] : reading(l.boosts, m, Infinity) ?? [0, 0];
  const adsAt = (m: number) => (m >= len && ended && l.cost != null ? [l.cost, l.gross ?? 0, l.views ?? 0] : reading(l.ads, m, READING_MAX_AGE));
  for (let i = 1; i <= n; i++) {
    const m0 = (i - 1) * step, m1 = Math.min(i * step, len);
    let gross: number | null = null, cost: number | null = null, views: number | null = null;
    if (l.ads.length) {
      const b = adsAt(m1), a = mode === "slot" ? adsAt(m0) : [0, 0, 0];
      if (a && b) { cost = Math.max(0, b[0] - a[0]); gross = Math.max(0, b[1] - a[1]); views = Math.max(0, b[2] - a[2]); }
    } else if (l.minutes.length) {
      gross = l.minutes.reduce((s, x) => ((x[0] < m1 || i === n) && (mode === "cum" || x[0] >= m0) ? s + x[2] : s), 0);
    }
    const b1 = boostAt(m1), b0 = mode === "slot" ? boostAt(m0) : null;
    out.push({
      m0, m1, cpv: cpvOf(cost, views), views, gross, cost, roi: cost && cost > 0 && gross != null ? gross / cost : null,
      vb: b1 && b1[0] > 0 ? b1[0] : null, cvb: b1 && b1[0] > 0 ? Math.max(0, b1[1] - (b0?.[1] ?? 0)) : null,
    });
  }
  return out;
}

const span = (m: number, t: TFn) => {
  const h = Math.floor(m / 60), r = m % 60;
  return h && r ? t("{h} JAM {m} MIN", { h, m: r }) : h ? t("{h} JAM", { h }) : t("{m} MIN", { m: r });
};
const clock = (l: SheetLive, m: number) => new Date(ms(l.start) + m * 60_000).toISOString().slice(11, 16);
const rm = (v: number | null) => (v == null ? "—" : fmtRM(v));
const HEAD = ["C.Viewers", "R.Target", "G.Revenue", "Cost", "ROI", "V.Boost", "C.V.Boost", "D.Time"];

function Seg<T extends string | number>({ label, value, set, opts }: { label: string; value: T; set: (v: T) => void; opts: [T, string][] }) {
  return (
    <div>
      {label && <p className="mb-1 text-xs font-semibold text-ink">{label}</p>}
      <div className="inline-flex overflow-hidden rounded-xl border border-line bg-white/70" role="group" aria-label={label || undefined}>
        {opts.map(([v, text]) => (
          <button key={String(v)} type="button" aria-pressed={v === value} onClick={() => set(v)}
            className={`px-3 py-1.5 text-sm font-semibold transition-colors ${v === value ? "bg-primary text-primary-fg" : "text-ink hover:bg-primary/10"}`}>{text}</button>
        ))}
      </div>
    </div>
  );
}

export function LiveSheetSection() {
  const t = useT();
  /** V.Boost being typed, not saved yet: "live|slot minute" → text. */
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const { from, to } = useRange();
  const [day, setDay] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("cum");
  const [acc, setAcc] = useState("");
  const [show, setShow] = useState(PAGE);
  const pick = day && day >= from && day <= to ? `&date=${day}` : "";
  const res = useJson<SheetData>(`/api/brand/live-sheet?from=${from}&to=${to}${pick}`);
  const d = res.data, reload = res.reload;
  const running = !!d?.lives.some((l) => l.running);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => { if (!document.hidden) void reload(); }, 120_000);
    return () => clearInterval(id);
  }, [running, reload]);
  useEffect(() => { setShow(PAGE); }, [d?.date, acc]);
  useEffect(() => { setDraft({}); setSaveErr(null); }, [d?.date]);

  const all = useMemo(() => d?.lives ?? [], [d]);
  const accs = useMemo(() => [...new Set(all.filter(hasData).map((l) => l.account))].sort((a, b) => a.localeCompare(b)), [all]);
  const accOn = accs.includes(acc) ? acc : "";
  const lives = useMemo(() => all.filter((l) => hasData(l) && (!accOn || l.account === accOn)), [all, accOn]);
  const blocks = useMemo(() => lives.map((l) => ({ l, rows: sheetRows(l, STEP, mode) })), [lives, mode]);
  const without = all.filter((l) => !hasData(l)).length;

  if (res.error && !d) return <ErrorBox text={res.error} retry={res.reload} />;
  if (!d) return <Loading />;
  const opts = d.days.some((x) => x.date === d.date) ? d.days : [{ date: d.date, lives: 0 }, ...d.days];

  const savedOf = (l: SheetLive, m0: number) => (l.vboost[m0] == null ? "" : String(l.vboost[m0]));
  const type = (l: SheetLive, m0: number, v: string) => {
    if (!/^\d{0,7}([.,]\d{0,2})?$/.test(v)) return;
    setDraft((x) => { const n = { ...x }, k = `${l.id}|${m0}`; if (v === savedOf(l, m0)) delete n[k]; else n[k] = v; return n; });
  };
  const dirty = Object.keys(draft).length;
  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true); setSaveErr(null);
    const sent = draft;
    const edits = Object.entries(sent).flatMap(([k, v]) => {
      const [id, m] = k.split("|"), l = all.find((x) => x.id === id);
      return l ? [{ live: l.id, room: l.room, minute: Number(m), budget: v.trim() === "" ? null : Number(v.replace(",", ".")) || 0 }] : [];
    });
    try {
      const r = await fetch("/api/brand/live-sheet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ edits }) });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error || t("Tidak dapat menyimpan. Cuba lagi."));
      await reload();
      // Anything typed while saving stays unsaved.
      setDraft((x) => Object.fromEntries(Object.entries(x).filter(([k, v]) => sent[k] !== v)));
    } catch (e: any) { setSaveErr(e?.message || t("Tidak dapat menyimpan. Cuba lagi.")); } finally { setSaving(false); }
  };

  const csv = () => {
    const raw = (v: number | null) => (v == null ? "" : Math.round(v * 100) / 100);
    const lines = blocks.flatMap(({ l, rows }) => {
      const s = `${l.account} ${l.start.slice(11, 16)}-${l.end ? l.end.slice(11, 16) : ""}`;
      const tot = totalOf(l);
      return [
        ...rows.map((r) => [s, span(r.m1, t), clock(l, r.m1), raw(r.cpv), raw(l.target), raw(r.gross), raw(r.cost), raw(r.roi), raw(l.vboost[r.m0] ?? r.vb), raw(r.cvb), r.m1]),
        [s, t("JUMLAH"), "", raw(cpvOf(l.cost, l.views)), raw(l.target), raw(tot.gross), raw(l.cost), raw(tot.roi), raw(vbTotal(l)), raw(l.boost?.cost ?? null), lenOf(l)],
      ];
    });
    downloadCsv(`reporting-sheet-live-${d.date}-15min.csv`, [t("Sesi"), t("Masa"), t("Jam"), ...HEAD.slice(0, 7), "D.Time (min)"], lines);
  };

  const R = "whitespace-nowrap border border-line/70 px-2 py-1 text-right tabular-nums";
  return (
    <section className="space-y-3" aria-label={t("Reporting Sheet LIVE")}>
      <h2 className="text-lg font-extrabold text-ink">{t("Reporting Sheet LIVE")}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold text-ink">{t("Tarikh")}
          <select className="input mt-1 block !py-1.5 text-sm" value={d.date} onChange={(e) => setDay(e.target.value)}>
            {opts.map((x) => <option key={x.date} value={x.date}>{fmtDate(x.date)} · {x.lives} LIVE</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-ink">{t("Livehost / akaun")}
          <select className="input mt-1 block max-w-[220px] !py-1.5 text-sm" value={accOn} onChange={(e) => setAcc(e.target.value)}>
            <option value="">{t("Semua akaun ({n})", { n: accs.length })}</option>
            {accs.map((a) => <option key={a} value={a}>@{a}</option>)}
          </select>
        </label>
        <Seg<Mode> label={t("Angka")} value={mode} set={setMode} opts={[["cum", t("Terkumpul")], ["slot", t("Dalam slot")]]} />
        <div className="ml-auto flex gap-2">
          <button type="button" className="btn-ghost !py-2" onClick={() => void reload()} disabled={res.loading}>
            <RefreshCw className={`h-4 w-4 ${res.loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}</button>
          <button type="button" className="btn-ghost !py-2" onClick={csv} disabled={!blocks.length}><Download className="h-4 w-4" aria-hidden="true" />CSV</button>
        </div>
      </div>
      {d.boost_error && (
        <p className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("Jumlah Viewer Boost tidak dapat dibaca dari TikTok sekarang — tekan Muat semula sebentar lagi.")}</p>
      )}
      {!blocks.length ? (
        <p className="rounded-xl border border-line bg-white/70 px-4 py-3 text-sm text-ink">
          {all.length
            ? t("{n} LIVE pada {d}, tetapi tiada satu pun ada iklan GMV Max atau data seminit dari TikTok.", { n: all.length, d: fmtDate(d.date) })
            : t("Tiada LIVE pada {d}.", { d: fmtDate(d.date) })}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-line bg-white/80">
          <table className="w-full min-w-[960px] border-collapse text-sm">
            <caption className="sr-only">{t("Reporting Sheet LIVE")} {fmtDate(d.date)}</caption>
            <thead className="bg-sky-800 text-xs uppercase text-white">
              <tr>
                <th className="border border-sky-900/40 px-3 py-2 text-left">{t("Sesi")}</th>
                <th className="border border-sky-900/40 px-2 py-2 text-left">{t("Masa")}</th>
                {HEAD.map((h) => <th key={h} className="border border-sky-900/40 px-2 py-2 text-right" title={t(TIP[h])}>{h}{SUB[h] && <span className="block text-[10px] font-normal normal-case text-sky-100">{SUB[h]}</span>}</th>)}
              </tr>
            </thead>
            {blocks.slice(0, show).map(({ l, rows }) => {
              const tot = totalOf(l), len = lenOf(l);
              const roiCls = (v: number | null) => (v == null || !l.target ? "" : v >= l.target ? "text-emerald-700" : "text-red-700");
              const host = (
                <th rowSpan={rows.length + 1} scope="rowgroup" className="w-[190px] border border-line/70 bg-sky-50 px-3 py-2 text-left align-top font-normal">
                  <p className="pv break-all font-extrabold text-ink">@{l.account}</p>
                  {l.nickname && l.nickname !== l.account && <p className="pv text-xs text-muted-fg">{l.nickname}</p>}
                  <p className="mt-1 text-xs tabular-nums text-ink">{l.start.slice(11, 16)} – {l.end ? l.end.slice(11, 16) : t("sedang LIVE")}</p>
                  {l.running && <span className="chip mt-1 bg-red-100 text-red-700">LIVE</span>}
                </th>
              );
              return (
                <tbody key={l.id} className="border-b-2 border-sky-800">
                  {rows.map((r, i) => (
                    <tr key={r.m0} className={i % 2 ? "" : "bg-slate-50/70"}>
                      {i === 0 && host}
                      <td className="whitespace-nowrap border border-line/70 px-2 py-1 text-ink">{span(r.m1, t)} <span className="text-xs tabular-nums text-muted-fg">{clock(l, r.m1)}</span></td>
                      <td className={R} title={r.views != null ? `${fmtNum(r.views)} LIVE Views` : undefined}>{fmtCpv(r.cpv)}</td>
                      <td className={R}>{l.target ? fmtRoas(l.target) : "—"}</td>
                      <td className={`${R} font-semibold text-ink`}>{rm(r.gross)}</td>
                      <td className={R}>{rm(r.cost)}</td>
                      <td className={`${R} font-semibold ${roiCls(r.roi)}`}>{r.roi == null ? "—" : fmtRoas(r.roi)}</td>
                      <td className="border border-line/70 px-1 py-0.5 text-right">
                        <input inputMode="decimal" className={`w-20 rounded-md border bg-white px-1.5 py-0.5 text-right text-sm tabular-nums text-ink placeholder:text-muted-fg/70 ${draft[`${l.id}|${r.m0}`] != null ? "border-amber-500" : "border-line"}`}
                          value={draft[`${l.id}|${r.m0}`] ?? savedOf(l, r.m0)} placeholder={r.vb == null ? "—" : String(r.vb)} disabled={saving}
                          aria-label={t("V.Boost @{a}, {m}", { a: l.account, m: span(r.m1, t) })}
                          onChange={(e) => type(l, r.m0, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} />
                      </td>
                      <td className={R}>{rm(r.cvb)}</td>
                      <td className={R}>{hm(r.m1, t)}</td>
                    </tr>
                  ))}
                  <tr className="bg-sky-100/70 font-bold text-ink">
                    {!rows.length && host}
                    <td className="border border-line/70 px-2 py-1.5">{l.running ? t("SETAKAT INI") : t("JUMLAH")}</td>
                    <td className={R} title={l.views ? `${fmtNum(l.views)} LIVE Views` : undefined}>{fmtCpv(cpvOf(l.cost, l.views))}</td>
                    <td className={R}>{l.target ? fmtRoas(l.target) : "—"}</td>
                    <td className={R} title={l.shop_gmv != null ? t("Seller Center: {v}", { v: fmtRM(l.shop_gmv) }) : undefined}>{rm(tot.gross)}</td>
                    <td className={R}>{rm(l.cost)}</td>
                    <td className={`${R} ${roiCls(tot.roi)}`}>{tot.roi == null ? "—" : fmtRoas(tot.roi)}</td>
                    <td className={R}>{rm(vbTotal(l))}</td>
                    <td className={R}>{rm(l.boost?.cost ?? null)}</td>
                    <td className={R}>{hm(len, t)}</td>
                  </tr>
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      {(dirty > 0 || saveErr) && (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 shadow-lg" role="status">
          <p className="mr-auto text-sm font-semibold text-amber-900">{saveErr ?? t("{n} V.Boost belum disimpan", { n: dirty })}</p>
          <button type="button" className="btn-ghost !py-2" onClick={() => { setDraft({}); setSaveErr(null); }} disabled={saving}>{t("Batal")}</button>
          <button type="button" className="btn !py-2" onClick={() => void save()} disabled={saving || !dirty}>{saving ? t("Menyimpan…") : t("Simpan")}</button>
        </div>
      )}
      {blocks.length > show && (
        <button type="button" className="btn-ghost w-full justify-center" onClick={() => setShow((s) => s + PAGE)}>{t("Tunjuk lagi ({n} LIVE)", { n: blocks.length - show })}</button>
      )}
      {without > 0 && blocks.length > 0 && <Note>{t("{n} LIVE lain pada hari ini tidak disenaraikan: tiada iklan GMV Max dan tiada data seminit dari TikTok.", { n: without })}</Note>}
      <Note>{t("C.Viewers = kos setiap view (Cost ÷ LIVE Views GMV Max); hanya untuk LIVE yang ada iklan.")}</Note>
      <Note>{t("G.Revenue, Cost & ROI = GMV Max LIVE, direkod setiap beberapa minit semasa LIVE (data TikTok lewat ~30 minit; baris terakhir guna angka muktamad). LIVE tanpa rekod itu: G.Revenue dari Seller Center dan Cost hanya pada baris Jumlah. Rekod disimpan 35 hari, bermula 27-12-2026.")}</Note>
      <Note>{t("V.Boost = bajet Viewer Boost: taip bajet pada baris masa ia dihidupkan, kemudian Simpan (Jumlah = semua yang ditaip). Angka kelabu = bajet dari TikTok, dipakai jika tiada yang ditaip. C.V.Boost = kosnya (sudah termasuk dalam Cost). Pecahan ikut slot direkod mulai 29-12-2026; LIVE sebelum itu papar jumlah sahaja. D.Time = tempoh LIVE pada saat itu.")}</Note>
    </section>
  );
}

const ONE_NAME: Record<string, string> = { "C.Viewers": "Cost per view", "C.V.Boost": "Cost viewer boost" };
const ONE_HEAD = ["C.Viewers", "Views", "G.Revenue", "Cost", "ROI", "C.V.Boost", "D.Time"];

/** "Lagi" on a LIVE card: this LIVE's own 15-minute sheet, without the columns typed by hand (R.Target, V.Boost). */
export function LiveSheetOne({ room, account, start }: { room: string | null; account: string; start: string }) {
  const t = useT();
  const [mode, setMode] = useState<Mode>("cum");
  const day = start.slice(0, 10);
  const res = useJson<SheetData>(`/api/brand/live-sheet?from=${day}&to=${day}&date=${day}`);
  const d = res.data, reload = res.reload;
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) void reload(); }, 120_000);
    return () => clearInterval(id);
  }, [reload]);
  const name = account.replace(/^@/, "").toLowerCase();
  const l = d?.lives.find((x) => x.id === room)
    ?? d?.lives.find((x) => [x.account, x.nickname].some((a) => a?.replace(/^@/, "").toLowerCase() === name) && Math.abs(ms(x.start) - ms(start)) <= 15 * 60_000);
  const rows = l ? sheetRows(l, STEP, mode) : [];
  /** Boosts were read and this LIVE has none: RM0.00, not "unknown". */
  const noBoost = !!d && !d.boost_error && !!l && l.cost != null && !l.boost;
  const R = "whitespace-nowrap border border-line/70 px-2 py-1 text-right tabular-nums";
  const roiCls = (v: number | null) => (v == null || !l?.target ? "" : v >= l.target ? "text-emerald-700" : "text-red-700");
  const cells = (x: { cpv: number | null; views: number | null; gross: number | null; cost: number | null; roi: number | null; cvb: number | null; m: number }) => (
    <>
      <td className={R}>{fmtCpv(x.cpv)}</td>
      <td className={R}>{x.views == null ? "—" : fmtNum(x.views)}</td>
      <td className={`${R} font-semibold text-ink`}>{rm(x.gross)}</td>
      <td className={R}>{rm(x.cost)}</td>
      <td className={`${R} font-semibold ${roiCls(x.roi)}`}>{x.roi == null ? "—" : fmtRoas(x.roi)}</td>
      <td className={R}>{x.cvb == null && noBoost ? rm(0) : rm(x.cvb)}</td>
      <td className={R}>{hm(x.m, t)}</td>
    </>
  );
  const tot = l ? totalOf(l) : null;
  return (
    <section className="glass rounded-2xl p-3" aria-label={t("Sheet 15 minit")}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-wide text-muted-fg">{t("Sheet 15 minit")}</h3>
        <div className="flex items-center gap-2">
          <Seg<Mode> label="" value={mode} set={setMode} opts={[["cum", t("Terkumpul")], ["slot", t("Dalam slot")]]} />
          <button type="button" className="btn-ghost !p-2" onClick={() => void reload()} disabled={res.loading} aria-label={t("Muat semula")}>
            <RefreshCw className={`h-4 w-4 ${res.loading ? "animate-spin" : ""}`} aria-hidden="true" /></button>
        </div>
      </div>
      {res.error && !d ? <ErrorBox text={res.error} retry={res.reload} /> : !d ? <Loading />
        : !l || !rows.length ? <p className="text-sm text-ink">{t("Belum ada rekod 15 minit untuk LIVE ini — data TikTok lewat ~30 minit.")}</p> : (
          <div className="max-h-[55vh] overflow-auto rounded-xl border border-line bg-white">
            <table className="w-full min-w-[620px] border-collapse text-sm">
              <thead className="sticky top-0 bg-sky-800 text-xs uppercase text-white">
                <tr>
                  <th className="border border-sky-900/40 px-2 py-2 text-left">{t("Masa")}</th>
                  {ONE_HEAD.map((h) => <th key={h} className="border border-sky-900/40 px-2 py-2 text-right" title={TIP[h] ? t(TIP[h]) : undefined}>{ONE_NAME[h] ?? h}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.m0} className={i % 2 ? "" : "bg-slate-50/70"}>
                    <td className="whitespace-nowrap border border-line/70 px-2 py-1 text-ink">{span(r.m1, t)} <span className="text-xs tabular-nums text-muted-fg">{clock(l, r.m1)}</span></td>
                    {cells({ ...r, m: r.m1 })}
                  </tr>
                ))}
                <tr className="bg-sky-100/70 font-bold text-ink">
                  <td className="border border-line/70 px-2 py-1.5">{l.running ? t("SETAKAT INI") : t("JUMLAH")}</td>
                  {cells({ cpv: cpvOf(l.cost, l.views), views: l.views, gross: tot!.gross, cost: l.cost, roi: tot!.roi, cvb: l.boost?.cost ?? null, m: lenOf(l) })}
                </tr>
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}

const SUB: Record<string, string> = { "C.Viewers": "cost per view", "V.Boost": "bajet viewer boost", "C.V.Boost": "cost viewer boost" };
const TIP: Record<string, string> = {
  "C.Viewers": "Kos setiap view (Cost ÷ LIVE Views)", "R.Target": "ROI sasaran kempen GMV Max LIVE", "G.Revenue": "Jualan kasar GMV Max LIVE",
  Cost: "Belanja GMV Max LIVE, termasuk Viewer Boost", ROI: "G.Revenue ÷ Cost", "V.Boost": "Bajet Viewer Boost yang ditetapkan", "C.V.Boost": "Kos Viewer Boost", "D.Time": "Tempoh LIVE pada saat itu",
};
const hm = (m: number, t: TFn) => (m >= 60 ? t("{h}j {m}m", { h: Math.floor(m / 60), m: m % 60 }) : `${m}m`);
/** Cost per view; null when there is no spend or no view to divide by. */
const cpvOf = (cost: number | null, views: number | null) => (cost != null && cost > 0 && views ? cost / views : null);
/** V.Boost of the LIVE: what was typed, added up; else TikTok's own total. */
const vbTotal = (l: SheetLive) => { const xs = Object.values(l.vboost); return xs.length ? xs.reduce((a, x) => a + x, 0) : l.boost?.budget ?? null; };
const hasData = (l: SheetLive) => l.minutes.length > 0 || l.ads.length > 0 || (l.cost ?? 0) > 0;
function totalOf(l: SheetLive) {
  // Same source as the rows: GMV Max when the LIVE has ad readings or spend, else Seller Center.
  const gross = l.ads.length || (!l.minutes.length && l.cost) ? l.gross : l.shop_gmv ?? l.gross;
  return {
    gross,
    roi: l.cost && l.cost > 0 && l.gross != null ? l.gross / l.cost : null,
  };
}
