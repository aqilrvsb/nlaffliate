"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Loader2, RefreshCw, Search, Store, Trophy } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { toast } from "@/lib/swal";
import { ErrorBox, Loading, Note } from "./kit";
import { getJson } from "./gmvCreate";

/**
 * Insight → Pasaran & Kata Kunci (lib/marketInsight.ts, /api/brand/market). READ only:
 *   Bestseller   — top 100 products / creators / videos / LIVEs in the shop's market (GMV is TikTok's privacy range)
 *   Kata Kunci   — what buyers search for in a category (TikTok index scores, not counts)
 *   Ranking      — the shop's own rank in its category, and the top 50 shops
 *   Promosi      — the shop's own promotions: summary + list
 */

const API = "/api/brand/market";
type View = "best" | "kw" | "rank" | "promo";
type BestKind = "products" | "creators" | "videos" | "lives";
type Category = { id: string; name: string };
type BestRow = {
  rank: number; id: string; name: string; sub: string | null; img: string | null; gmv_lo: number | null; gmv_hi: number | null; currency: string;
  stats: Record<string, number | string | null>; mine: boolean; aff?: boolean;
};
type Best = { kind: BestKind; slot: string; date: string; category_id: string | null; rows: BestRow[]; demo: boolean; fetched: string };
type KwRow = { keyword: string; volume: number | null; ctr: number | null; cvr: number | null; clicks: number | null; orders: number | null; potential: number | null; products: number | null };
type Kw = { type: string; window: string; intent: string; category_id: string; from: string; to: string; rows: KwRow[]; categories: Category[]; demo: boolean; fetched: string };
type RankShop = { rank: number | null; rank_change: number | null; status: string | null; shop_id: string; name: string; img: string | null };
type Rank = { period: string; type: string; category_id: string; snapshot: string | null; total: number | null; categories: Category[]; self: RankShop | null; shops: RankShop[]; demo: boolean; fetched: string };
type Promo = { id: string; name: string; status: string | null; type: string | null; start: string | null; end: string | null; gmv: number | null; orders: number | null; items: number | null; aov: number | null };
type Promos = {
  from: string; to: string; currency: string;
  summary: { gmv: number | null; orders: number | null; items: number | null; aov: number | null; customers: number | null } | null;
  change: { gmv: number | null; orders: number | null; items: number | null; aov: number | null } | null;
  list: Promo[]; total: number | null; demo: boolean; fetched: string;
};

const nf = new Intl.NumberFormat("en-MY");
const cf = new Intl.NumberFormat("en-MY", { notation: "compact", maximumFractionDigits: 1 });
const int = (v: number | string | null | undefined) => (v == null || v === "" || !Number.isFinite(Number(v)) ? "—" : nf.format(Math.round(Number(v))));
const compact = (v: number | string | null | undefined) => (v == null || v === "" || !Number.isFinite(Number(v)) ? "—" : cf.format(Number(v)));
const score = (v: number | null) => (v == null ? "—" : v >= 100 ? nf.format(Math.round(v)) : v.toFixed(1));
const money = (v: number | null, cur = "MYR") => (v == null ? "—" : `${cur === "MYR" ? "RM" : `${cur} `}${nf.format(Math.round(v * 100) / 100)}`);
const range = (r: BestRow) => (r.gmv_lo == null ? "—" : `${r.currency === "MYR" ? "RM" : `${r.currency} `}${cf.format(r.gmv_lo)} – ${cf.format(r.gmv_hi ?? r.gmv_lo)}`);
const dur = (s: number | string | null | undefined) => {
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60);
  return h ? `${h}j ${m}m` : m ? `${m}m` : `${Math.round(n)}s`;
};
const day = (unix: number | string | null | undefined) => {
  const n = Number(unix);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000 + 8 * 3600_000).toISOString().slice(0, 10) : "—";
};
const pctChange = (v: number | null) => (v == null ? null : Math.round(v * 1000) / 10);

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast(done);
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap rounded-lg border border-line p-0.5" role="group" aria-label={label}>
      {options.map(([k, l]) => (
        <button key={k} type="button" className={`rounded-md px-3 py-1.5 text-sm ${value === k ? "bg-primary text-white" : "text-ink"}`} aria-pressed={value === k} onClick={() => onChange(k)}>
          {l}
        </button>
      ))}
    </div>
  );
}

function useMarket<T>(url: string) {
  const t = useT();
  const tx = useText();
  const [data, setData] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = useCallback(async (fresh = false) => {
    setBusy(true); setErr("");
    try {
      setData(await getJson<T>(`${url}${fresh ? "&fresh=1" : ""}`));
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      setBusy(false);
    }
  }, [url, t, tx]);
  useEffect(() => { load(); }, [load]);
  return { data, busy, err, load };
}

function Refresh({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <button type="button" className="btn-ghost" disabled={busy} onClick={onClick}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
    </button>
  );
}

export function MarketTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const [view, setView] = useState<View>("best");
  useEffect(() => {
    try { const v = localStorage.getItem("nl.market.view"); if (v === "best" || v === "kw" || v === "rank" || v === "promo") setView(v); } catch { /* private mode */ }
  }, []);
  const pick = (v: View) => { setView(v); try { localStorage.setItem("nl.market.view", v); } catch { /* private mode */ } };
  return (
    <div className="space-y-4">
      <Seg value={view} onChange={pick} label={t("Bahagian")} options={[
        ["best", t("Bestseller Pasaran")], ["kw", t("Kata Kunci Carian")], ["rank", t("Ranking Kedai")], ["promo", t("Promosi Kedai")],
      ]} />
      {view === "best" ? <BestView goTab={goTab} /> : view === "kw" ? <KwView /> : view === "rank" ? <RankView /> : <PromoView />}
    </div>
  );
}

/* ───────────── Bestseller ───────────── */

function BestView({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const [kind, setKind] = useState<BestKind>("products");
  const [slot, setSlot] = useState<"1D" | "7D" | "30D">("7D");
  const [cat, setCat] = useState("");
  const [cats, setCats] = useState<Category[]>([]);
  const [mineOnly, setMineOnly] = useState(false);
  useEffect(() => {
    try { setCat(localStorage.getItem("nl.market.cat") || ""); } catch { /* private mode */ }
    getJson<{ categories: Category[] }>(`${API}?view=cats`).then((d) => setCats(d.categories ?? []), () => setCats([]));
  }, []);
  const q = useMarket<Best>(`${API}?view=best&kind=${kind}&slot=${slot}${kind === "products" && cat ? `&category=${encodeURIComponent(cat)}` : ""}`);
  const rows = useMemo(() => (q.data?.rows ?? []).filter((r) => !mineOnly || r.mine || r.aff), [q.data, mineOnly]);
  const mine = (q.data?.rows ?? []).filter((r) => r.mine || r.aff).length;
  const scopeErr = /Sambungan/.test(q.err);

  return (
    <div className="space-y-3">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <Seg value={kind} onChange={setKind} label={t("Jenis")} options={[["products", t("Produk")], ["creators", t("Creator")], ["videos", t("Video")], ["lives", "LIVE"]]} />
          <Seg value={slot} onChange={setSlot} label={t("Tempoh")} options={[["1D", t("1 hari")], ["7D", t("7 hari")], ["30D", t("30 hari")]]} />
          {kind === "products" && cats.length > 0 && (
            <label className="block min-w-[14rem]">
              <span className="label">{t("Kategori")}</span>
              <select className="input" value={cat} onChange={(e) => { setCat(e.target.value); try { localStorage.setItem("nl.market.cat", e.target.value); } catch { /* private mode */ } }}>
                <option value="">{t("Semua kategori")}</option>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          <Refresh busy={q.busy} onClick={() => q.load(true)} />
        </div>
        <Note>{t("100 teratas di pasaran kedai anda (semua kedai, bukan kedai anda sahaja), disusun ikut GMV. TikTok hanya beri julat GMV yang dianggarkan untuk privasi — bandingkan susunan, bukan angka tepat. Baca sahaja.")}</Note>
      </div>
      {q.busy && !q.data ? <Loading /> : q.err ? (
        <div className="space-y-2">
          <ErrorBox text={q.err} retry={() => q.load(true)} />
          {scopeErr && <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Pergi ke Sambungan")}</button>}
        </div>
      ) : q.data && (
        <>
          {q.data.demo && <Note>{t("Data demo — bukan angka sebenar.")}</Note>}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-fg">
            <span>{t("{n} baris · hingga {date} · dibaca {at}", { n: q.data.rows.length, date: q.data.date, at: q.data.fetched })}</span>
            {kind !== "videos" && (
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />
                {t("Hanya milik saya ({n})", { n: mine })}
              </label>
            )}
          </div>
          {!rows.length ? (
            <div className="card px-4 py-10 text-center text-sm text-muted-fg">
              {mineOnly ? t("Kedai, akaun LIVE atau affiliate anda belum masuk 100 teratas untuk pilihan ini.") : t("TikTok tiada data untuk pilihan ini.")}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-line bg-white">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="bg-slate-50 text-xs text-muted-fg">
                  <tr>
                    <th className="w-12 px-3 py-2 text-right">#</th>
                    <th className="px-3 py-2">{kind === "products" ? t("Produk") : kind === "creators" ? t("Creator") : kind === "videos" ? t("Produk dalam video") : "LIVE"}</th>
                    <th className="px-3 py-2 text-right">{t("Julat GMV")}</th>
                    {kind === "creators" && <><th className="px-3 py-2 text-right">{t("Pengikut")}</th><th className="px-3 py-2 text-right">{t("Suka")}</th></>}
                    {kind === "videos" && <><th className="px-3 py-2 text-right">{t("Tontonan")}</th><th className="px-3 py-2 text-right">{t("Suka")}</th><th className="px-3 py-2 text-right">{t("Tempoh")}</th><th className="px-3 py-2">{t("Disiar")}</th></>}
                    {kind === "lives" && <><th className="px-3 py-2 text-right">{t("Tempoh")}</th><th className="px-3 py-2">{t("Mula")}</th></>}
                    {kind === "products" && <th className="px-3 py-2 text-right">{t("Rating")}</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => (
                    <tr key={`${r.rank}-${r.id}`} className={r.mine ? "bg-emerald-50" : r.aff ? "bg-sky-50" : undefined}>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-ink">{r.rank}</td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          {r.img && <img src={r.img} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" loading="lazy" referrerPolicy="no-referrer" />}
                          <div className="min-w-0">
                            <p className="line-clamp-2 max-w-[420px] font-semibold text-ink">{r.name}{r.mine && <span className="chip ml-1.5 bg-emerald-100 text-emerald-800">{t("Anda")}</span>}{r.aff && <span className="chip ml-1.5 bg-sky-100 text-sky-800">{t("Affiliate anda")}</span>}</p>
                            {r.sub && <p className="truncate text-xs text-muted-fg">{r.sub}{kind === "videos" && Number(r.stats.products) > 1 ? ` · ${t("+{n} produk lain", { n: Number(r.stats.products) - 1 })}` : ""}</p>}
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{range(r)}</td>
                      {kind === "creators" && <><td className="px-3 py-2 text-right tabular-nums">{compact(r.stats.followers)}</td><td className="px-3 py-2 text-right tabular-nums">{compact(r.stats.likes)}</td></>}
                      {kind === "videos" && <>
                        <td className="px-3 py-2 text-right tabular-nums">{compact(r.stats.views)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{compact(r.stats.likes)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{dur(r.stats.secs)}</td>
                        <td className="whitespace-nowrap px-3 py-2 tabular-nums">{day(r.stats.posted)}</td>
                      </>}
                      {kind === "lives" && <><td className="px-3 py-2 text-right tabular-nums">{dur(r.stats.secs)}</td><td className="whitespace-nowrap px-3 py-2 tabular-nums">{day(r.stats.start)}</td></>}
                      {kind === "products" && <td className="px-3 py-2 text-right tabular-nums">{r.stats.rating == null ? "—" : Number(r.stats.rating).toFixed(1)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ───────────── Kata kunci ───────────── */

function KwView() {
  const t = useT();
  const [type, setType] = useState<"TOP_SEARCH" | "RISING" | "HIGH_POTENTIAL">("TOP_SEARCH");
  const [win, setWin] = useState<"DAY" | "WEEK">("DAY");
  const [intent, setIntent] = useState<"PRODUCT" | "CONTENT">("PRODUCT");
  const [cat, setCat] = useState("");
  const [find, setFind] = useState("");
  useEffect(() => { try { setCat(localStorage.getItem("nl.market.kwcat") || ""); } catch { /* private mode */ } }, []);
  const w = type === "HIGH_POTENTIAL" ? "WEEK" : win;
  const q = useMarket<Kw>(`${API}?view=kw&type=${type}&window=${w}&intent=${intent}${cat ? `&category=${encodeURIComponent(cat)}` : ""}`);
  const rows = useMemo(() => {
    const f = find.trim().toLowerCase();
    return (q.data?.rows ?? []).filter((r) => !f || r.keyword.toLowerCase().includes(f));
  }, [q.data, find]);
  const max = Math.max(1, ...rows.map((r) => (type === "HIGH_POTENTIAL" ? r.potential ?? 0 : r.volume ?? 0)));
  const hp = type === "HIGH_POTENTIAL";

  return (
    <div className="space-y-3">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <Seg value={type} onChange={setType} label={t("Jenis")} options={[["TOP_SEARCH", t("Paling dicari")], ["RISING", t("Sedang naik")], ["HIGH_POTENTIAL", t("Berpotensi")]]} />
          {!hp && <Seg value={win} onChange={setWin} label={t("Tempoh")} options={[["DAY", t("Sehari")], ["WEEK", t("Seminggu")]]} />}
          <Seg value={intent} onChange={setIntent} label={t("Niat carian")} options={[["PRODUCT", t("Cari produk")], ["CONTENT", t("Cari video")]]} />
          {!!q.data?.categories.length && (
            <label className="block min-w-[14rem]">
              <span className="label">{t("Kategori")}</span>
              <select className="input" value={q.data.category_id} onChange={(e) => { setCat(e.target.value); try { localStorage.setItem("nl.market.kwcat", e.target.value); } catch { /* private mode */ } }}>
                {q.data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          <Refresh busy={q.busy} onClick={() => q.load(true)} />
        </div>
        <Note>{t("Apa yang pembeli cari di TikTok Shop dalam kategori ini. Skor ialah indeks TikTok (bukan bilangan sebenar) — guna untuk banding kata kunci. Letak kata kunci teratas dalam tajuk produk, caption video dan tajuk LIVE supaya muncul dalam carian.")}</Note>
      </div>
      {q.busy && !q.data ? <Loading /> : q.err ? <ErrorBox text={q.err} retry={() => q.load(true)} /> : q.data && (
        <>
          {q.data.demo && <Note>{t("Data demo — bukan angka sebenar.")}</Note>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-fg">{t("{n} kata kunci · {from} – {to} · dibaca {at}", { n: q.data.rows.length, from: q.data.from, to: q.data.to, at: q.data.fetched })}</span>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-fg" aria-hidden="true" />
                <input className="input !py-1.5 pl-8 text-sm" placeholder={t("Tapis kata kunci")} value={find} onChange={(e) => setFind(e.target.value)} aria-label={t("Tapis kata kunci")} />
              </label>
              <button type="button" className="btn-ghost !py-1.5 text-xs" disabled={!rows.length} onClick={() => copy(rows.slice(0, 10).map((r) => r.keyword).join(", "), t("Disalin ke clipboard"))}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin 10 teratas")}
              </button>
            </div>
          </div>
          {!rows.length ? (
            <div className="card px-4 py-10 text-center text-sm text-muted-fg">{t("TikTok tiada data untuk pilihan ini.")}</div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-line bg-white">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="bg-slate-50 text-xs text-muted-fg">
                  <tr>
                    <th className="w-12 px-3 py-2 text-right">#</th>
                    <th className="px-3 py-2">{t("Kata kunci")}</th>
                    <th className="px-3 py-2">{hp ? t("Skor potensi") : t("Skor carian")}</th>
                    {hp ? <th className="px-3 py-2 text-right">{t("Skor carian")}</th> : <>
                      <th className="px-3 py-2 text-right" title={t("Indeks klik selepas carian")}>{t("Skor CTR")}</th>
                      <th className="px-3 py-2 text-right" title={t("Indeks pembelian selepas klik")}>{t("Skor CVR")}</th>
                    </>}
                    <th className="px-3 py-2 text-right">{t("Produk bersaing")}</th>
                    <th className="w-10 px-2 py-2"><span className="sr-only">{t("Salin")}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r, i) => {
                    const v = hp ? r.potential : r.volume;
                    return (
                      <tr key={r.keyword}>
                        <td className="px-3 py-2 text-right tabular-nums text-muted-fg">{i + 1}</td>
                        <td className="px-3 py-2 font-semibold text-ink">{r.keyword}</td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <div className="h-2 w-28 rounded-full bg-slate-100" aria-hidden="true"><div className="h-2 rounded-full bg-primary" style={{ width: `${Math.max(2, ((v ?? 0) / max) * 100)}%` }} /></div>
                            <span className="tabular-nums">{score(v)}</span>
                          </div>
                        </td>
                        {hp ? <td className="px-3 py-2 text-right tabular-nums">{score(r.volume ?? null)}</td> : <>
                          <td className="px-3 py-2 text-right tabular-nums">{score(r.ctr)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{score(r.cvr)}</td>
                        </>}
                        <td className="px-3 py-2 text-right tabular-nums">{int(r.products)}</td>
                        <td className="px-2 py-2">
                          <button type="button" className="rounded p-1 text-muted-fg hover:bg-slate-100 hover:text-ink" title={t("Salin")} aria-label={t("Salin {k}", { k: r.keyword })} onClick={() => copy(r.keyword, t("Disalin ke clipboard"))}>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ───────────── Ranking kedai ───────────── */

function Change({ v }: { v: number | null }) {
  if (!v) return <span className="text-muted-fg">—</span>;
  return v > 0
    ? <span className="inline-flex items-center gap-0.5 text-emerald-700"><ArrowUp className="h-3 w-3" aria-hidden="true" />{v}</span>
    : <span className="inline-flex items-center gap-0.5 text-red-700"><ArrowDown className="h-3 w-3" aria-hidden="true" />{Math.abs(v)}</span>;
}

function RankView() {
  const t = useT();
  const [period, setPeriod] = useState<"DAY" | "LAST_7_DAYS" | "LAST_30_DAYS">("LAST_7_DAYS");
  const [type, setType] = useState<"TOTAL_GMV" | "LIVE_GMV" | "VIDEO_GMV" | "PRODUCT_CARD_GMV">("TOTAL_GMV");
  const [cat, setCat] = useState("");
  const q = useMarket<Rank>(`${API}?view=rank&period=${period}&type=${type}${cat ? `&category=${encodeURIComponent(cat)}` : ""}`);
  const self = q.data?.self;
  const status = (s: RankShop) =>
    s.status === "OUT_OF_TOP_5000" ? t("Di luar 5,000 teratas") : s.status === "UNAVAILABLE" ? t("Tiada data") : s.status === "NEW_ENTRY" ? t("Baru masuk") : null;

  return (
    <div className="space-y-3">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <Seg value={period} onChange={setPeriod} label={t("Tempoh")} options={[["DAY", t("Semalam")], ["LAST_7_DAYS", t("7 hari")], ["LAST_30_DAYS", t("30 hari")]]} />
          <Seg value={type} onChange={setType} label={t("Jenis GMV")} options={[["TOTAL_GMV", t("Semua")], ["LIVE_GMV", "LIVE"], ["VIDEO_GMV", t("Video")], ["PRODUCT_CARD_GMV", t("Kad Produk")]]} />
          {!!q.data?.categories.length && (
            <label className="block min-w-[14rem]">
              <span className="label">{t("Kategori")}</span>
              <select className="input" value={q.data.category_id} onChange={(e) => setCat(e.target.value)}>
                {q.data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          <Refresh busy={q.busy} onClick={() => q.load(true)} />
        </div>
        <Note>{t("Kedudukan kedai anda berbanding kedai lain dalam kategori yang sama, ikut GMV. TikTok tidak beri GMV kedai lain. Baca sahaja.")}</Note>
      </div>
      {q.busy && !q.data ? <Loading /> : q.err ? <ErrorBox text={q.err} retry={() => q.load(true)} /> : q.data && (
        <>
          {q.data.demo && <Note>{t("Data demo — bukan angka sebenar.")}</Note>}
          {self && (
            <div className="card flex flex-wrap items-center gap-4 p-4">
              <Trophy className="h-8 w-8 text-amber-500" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-fg">{t("Kedudukan kedai anda")}</p>
                <p className="pv truncate text-sm font-semibold text-ink">{self.name}</p>
              </div>
              <div className="text-right">
                <p className="text-3xl font-bold tabular-nums text-ink">{self.rank ? `#${nf.format(self.rank)}` : "—"}</p>
                <p className="text-xs text-muted-fg">
                  {status(self) ?? t("daripada {n} kedai", { n: int(q.data.total) })} · <Change v={self.rank_change} />
                </p>
              </div>
            </div>
          )}
          <p className="text-xs text-muted-fg">{t("Snapshot {d} · dibaca {at}", { d: q.data.snapshot ?? "—", at: q.data.fetched })}</p>
          {!q.data.shops.length ? (
            <div className="card px-4 py-10 text-center text-sm text-muted-fg">{t("TikTok tiada data untuk pilihan ini.")}</div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-line bg-white">
              <table className="w-full min-w-[480px] text-left text-sm">
                <thead className="bg-slate-50 text-xs text-muted-fg">
                  <tr><th className="w-16 px-3 py-2 text-right">#</th><th className="px-3 py-2">{t("Kedai")}</th><th className="px-3 py-2 text-right">{t("Perubahan")}</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {q.data.shops.map((s) => (
                    <tr key={s.shop_id} className={self && s.shop_id === self.shop_id ? "bg-emerald-50" : undefined}>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-ink">{s.rank ?? "—"}</td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          {s.img ? <img src={s.img} alt="" className="h-7 w-7 rounded-full object-cover" loading="lazy" referrerPolicy="no-referrer" /> : <Store className="h-5 w-5 text-muted-fg" aria-hidden="true" />}
                          <span className="font-semibold text-ink">{s.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums"><Change v={s.rank_change} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ───────────── Promosi ───────────── */

function PromoView() {
  const t = useT();
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const to = new Date(Date.now() + 8 * 3600_000 - 86400_000).toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (Number(days) - 1) * 86400_000).toISOString().slice(0, 10);
  const q = useMarket<Promos>(`${API}?view=promo&from=${from}&to=${to}`);
  const st = (s: string | null) =>
    s === "ONGOING" ? t("Sedang berjalan") : s === "UPCOMING" ? t("Akan datang") : s === "EXPIRED" ? t("Tamat") : s === "DEACTIVATED" ? t("Dihentikan") : s ?? "—";
  const tile = (label: string, value: string, ch: number | null | undefined) => (
    <div className="card p-3">
      <p className="text-xs text-muted-fg">{label}</p>
      <p className="text-lg font-bold tabular-nums text-ink">{value}</p>
      {ch != null && <p className={`text-xs tabular-nums ${ch >= 0 ? "text-emerald-700" : "text-red-700"}`}>{ch >= 0 ? "+" : ""}{ch}% {t("vs tempoh sebelum")}</p>}
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <Seg value={days} onChange={setDays} label={t("Tempoh")} options={[["7", t("7 hari")], ["30", t("30 hari")], ["90", t("90 hari")]]} />
          <Refresh busy={q.busy} onClick={() => q.load(true)} />
        </div>
        <Note>{t("Jualan yang datang melalui promosi kedai (diskaun, flash deal, baucar...). Senarai promosi menunjukkan angka 365 hari terkini setiap promosi. Baca sahaja.")}</Note>
      </div>
      {q.busy && !q.data ? <Loading /> : q.err ? <ErrorBox text={q.err} retry={() => q.load(true)} /> : q.data && (
        <>
          {q.data.demo && <Note>{t("Data demo — bukan angka sebenar.")}</Note>}
          {q.data.summary ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {tile(t("GMV promosi"), money(q.data.summary.gmv, q.data.currency), pctChange(q.data.change?.gmv ?? null))}
              {tile(t("Pesanan"), int(q.data.summary.orders), pctChange(q.data.change?.orders ?? null))}
              {tile(t("Item terjual"), int(q.data.summary.items), pctChange(q.data.change?.items ?? null))}
              {tile(t("Purata nilai pesanan"), money(q.data.summary.aov, q.data.currency), pctChange(q.data.change?.aov ?? null))}
            </div>
          ) : <Note>{t("Tiada data promosi untuk tempoh ini.")}</Note>}
          <p className="text-xs text-muted-fg">{t("{n} promosi · {from} – {to} · dibaca {at}", { n: q.data.total ?? q.data.list.length, from: q.data.from, to: q.data.to, at: q.data.fetched })}</p>
          {!!q.data.list.length && (
            <div className="overflow-x-auto rounded-2xl border border-line bg-white">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead className="bg-slate-50 text-xs text-muted-fg">
                  <tr>
                    <th className="px-3 py-2">{t("Promosi")}</th><th className="px-3 py-2">{t("Status")}</th><th className="px-3 py-2">{t("Tempoh")}</th>
                    <th className="px-3 py-2 text-right">{t("GMV (365 hari)")}</th><th className="px-3 py-2 text-right">{t("Pesanan")}</th><th className="px-3 py-2 text-right">{t("Purata pesanan")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {q.data.list.map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-2"><p className="pv font-semibold text-ink">{p.name || p.id}</p><p className="text-xs text-muted-fg">{p.type ?? ""}</p></td>
                      <td className="px-3 py-2"><span className={`chip ${p.status === "ONGOING" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>{st(p.status)}</span></td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs tabular-nums">{(p.start ?? "").slice(0, 10)} – {(p.end ?? "").slice(0, 10)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(p.gmv, q.data!.currency)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{int(p.orders)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{money(p.aov, q.data!.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
