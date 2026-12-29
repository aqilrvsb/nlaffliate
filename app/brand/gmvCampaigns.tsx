"use client";

/**
 * IKLAN → GMV Max → Kempen, laid out like AdRate's GMV Max Campaigns page (fields and flow only; our own
 * wording and design): Product / LIVE tabs, the scope bar (authorization → ad account → store → date range →
 * Search), a campaign table with an inline status switch, a bulk bar (enable / pause / delete / budget /
 * ROAS target with a per-campaign preview), Copy & Rebuild, and a right-hand drawer per campaign
 * (configuration, data overview, daily trend, quick edit, products, creative types, the full controls).
 * Every write: confirm modal → lib/adsWrite.ts (single actions) or a batch job of human-confirmed items.
 */
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CalendarClock, Plus, RefreshCw, Search, Pencil, Trash2, CopyPlus, Play, Pause, X, SlidersHorizontal, ChevronLeft, ChevronRight,
  ChevronDown, Loader2, AlertTriangle, Package, Film, LayoutGrid, CircleHelp, ArrowUp, ArrowDown, ArrowUpDown, Sparkles, FlaskConical,
} from "lucide-react";
import { fmtRM, fmtNum } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { GmvAccount, GmvCampaign, GmvPayload } from "@/lib/adsControl";
import { Beginner, ErrorBox, Loading, Note, addDays, useJson, useEscClose } from "./kit";
import {
  AccountHeader, ActionModal, BeforeAfter, CampaignRow, ChangelogNote, GateCard, withoutNoAccount, HistorySection, MarginCtx, ModeBanner, NextSteps, SelfChangeBanner,
  StatusChip, TypeChip, money, useChangelogSync, type Action, type CreativePick, type Prefill,
} from "./tabsAds";
import { MY_FEES } from "@/lib/margin";
import type { SessionPick } from "./gmvDetail";
import { LivePromoSection } from "./gmvLiveV2";
import { CreateWizard } from "./gmvCreate";
import { ProposalsPanel, useAdsRole } from "./adsAccessUi";
import { GmvNoAccount, InfoTip, JobDrawer, ScopeBar, ScopeEmpty, type IklanScope, type ScopeMissing } from "./iklan";

type Sum = { spend: number; net: number; orders: number; gmv: number };
type RangeList = { campaigns: Record<string, Sum>; total: Sum };
type RangeOne = {
  total: Sum; daily: (Sum & { d: string })[];
  products: { spu: string; name: string | null; image: string | null; status: string | null; total: Sum; daily: (Sum & { d: string })[] }[];
  creatives: (Sum & { kind: "VIDEO" | "PRODUCT_CARD" | "OTHER"; items: number })[];
};
type Config = {
  source: "tiktok" | "synced" | "demo"; name: string; status: string; type: "LIVE" | "PRODUCT"; currency: string;
  store_id: string | null; store_name: string | null; budget: number | null; roas_bid: number | null; bid_type: string | null;
  auto_budget: { auto_budget_enabled: boolean; budget_increase_percentage: number | null; increase_limit: number | null } | null;
  promotion_days: { is_enabled: boolean; auto_schedule_enabled: boolean; custom: { start: string; end: string }[]; roas_bid_multiplier?: number | null } | null;
  schedule_start: string | null; schedule_end: string | null;
  product_scope: { mode: "ALL" | "CUSTOM"; count: number | null } | null;
  affiliate_posts: boolean | null; identities: number | null; video_manual: boolean | null; protected_until: string | null;
  /** TikTok's ROI-protection credit status today (null = not read, demo, or Max Delivery). */
  roi_compensation?: "IN_EFFECT" | "NOT_ELIGIBLE" | null;
};

const ZERO: Sum = { spend: 0, net: 0, orders: 0, gmv: 0 };
const roiOf = (s: Sum) => (s.spend > 0 ? s.gmv / s.spend : null);
const fmtRoi = (n: number | null) => (n == null ? "—" : n.toFixed(2));
const cpo = (s: Sum) => (s.orders > 0 ? s.spend / s.orders : null);

/* ── Sortable column headers (click: high → low first; text columns A → Z first; empty values always last) ── */
type Sort<K extends string> = { k: K; dir: 1 | -1 };
const nextSort = <K extends string>(s: Sort<K>, k: K, text: boolean): Sort<K> =>
  (s.k === k ? { k, dir: (s.dir * -1) as 1 | -1 } : { k, dir: text ? 1 : -1 });
function bySort<T>(dir: 1 | -1, get: (x: T) => number | string | null) {
  return (a: T, b: T) => {
    const va = get(a), vb = get(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return (typeof va === "string" || typeof vb === "string" ? String(va).localeCompare(String(vb)) : va - vb) * dir;
  };
}
function SortTh<K extends string>({ k, sort, onSort, text = false, right = false, className, label, extra }: {
  k: K; sort: Sort<K>; onSort: (s: Sort<K>) => void; text?: boolean; right?: boolean; className: string; label: string; extra?: React.ReactNode;
}) {
  const on = sort.k === k;
  return (
    <th scope="col" className={`${className} ${right ? "text-right" : ""}`} aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <span className={`inline-flex items-center gap-1 ${right ? "flex-row-reverse" : ""}`}>
        <button type="button" className={`inline-flex items-center gap-1 font-semibold hover:text-ink ${on ? "text-ink" : ""} ${right ? "flex-row-reverse" : ""}`}
          onClick={() => onSort(nextSort(sort, k, text))}>
          {label}
          {on ? (sort.dir === 1 ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />)
            : <ArrowUpDown className="h-3 w-3 opacity-40" aria-hidden="true" />}
        </button>
        {extra}
      </span>
    </th>
  );
}
type CampSortK = "name" | "status" | "budget" | "roas_bid" | "spend" | "orders" | "gmv" | "roi";
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const PAGE = 20;

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}

/** Budget in the account's currency, with ≈ RM for other currencies. */
function Budget({ c }: { c: GmvCampaign }) {
  return (
    <>
      <span className="tabular-nums">{money(c.budget, c.currency)}</span>
      {c.currency !== "MYR" && c.budget_rm != null && <span className="block text-xs tabular-nums text-muted-fg">≈ {fmtRM(c.budget_rm)}</span>}
    </>
  );
}

/** The inline on/off switch: opens the usual confirm modal (before → after), nothing is sent on the click itself. */
function StatusSwitch({ c, disabled, onClick }: { c: GmvCampaign; disabled: boolean; onClick: () => void }) {
  const t = useT();
  const on = c.status === "ENABLE";
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={(e) => { e.stopPropagation(); onClick(); }}
      aria-label={on ? t("Henti sementara kempen {n}", { n: c.name }) : t("Hidupkan kempen {n}", { n: c.name })}
      className="group inline-flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50">
      <span className={`relative inline-block h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-emerald-500" : "bg-slate-300"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
      </span>
      <span className="text-xs text-ink">{on ? t("Aktif") : t("Berhenti")}</span>
    </button>
  );
}

/* ── Page ───────────────────────────────────────────────────────── */

type Modal = { c: GmvCampaign; a: Action; creative?: CreativePick; session?: SessionPick; prefill?: Prefill };
type BulkKind = "enable" | "pause" | "delete" | "budget" | "roas";

export function GmvCampaignsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const role = useAdsRole();
  const full = useJson<GmvPayload>("/api/brand/ads/gmv");
  // First paint from the database + last cached TikTok reads (no TikTok call) while the full load runs (spinner on Muat semula).
  const quick = useJson<GmvPayload>(full.data ? null : "/api/brand/ads/gmv?quick=1");
  const data = full.data ?? quick.data;
  const { loading, error, reload } = full;
  const [scope, setScope] = useState<IklanScope | null>(null);
  const [missing, setMissing] = useState<ScopeMissing | null>(null);
  const [type, setType] = useState<"PRODUCT" | "LIVE">("PRODUCT");
  const [status, setStatus] = useState<"" | "ENABLE" | "DISABLE">("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<Modal | null>(null);
  const [bulk, setBulk] = useState<BulkKind | null>(null);
  const [copy, setCopy] = useState<GmvCampaign | null>(null);
  const [drawer, setDrawer] = useState<string | null>(null);
  const [job, setJob] = useState<number | null>(null);
  const [histKey, setHistKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createType, setCreateType] = useState<"LIVE" | "PRODUCT" | undefined>(undefined);
  const prefs = useContext(Beginner);
  const clog = useChangelogSync(() => { reload(); setHistKey((k) => k + 1); });
  const rangeUrl = scope
    ? `/api/brand/ads/gmv/range?from=${scope.from}&to=${scope.to}&advertiser_id=${encodeURIComponent(scope.adv)}${scope.store ? `&store_id=${encodeURIComponent(scope.store)}` : ""}&k=${histKey}`
    : null;
  const range = useJson<RangeList>(rangeUrl);
  const brandOnly = role !== "marketer";

  const refresh = () => { reload(); setHistKey((k) => k + 1); };
  const [csort, setCsort] = useState<Sort<CampSortK>>({ k: "spend", dir: -1 });
  useEffect(() => { setPage(0); setSel(new Set()); }, [scope, type, status, q]);
  useEffect(() => { setPage(0); }, [csort]);

  const list = useMemo(() => {
    if (!data || !scope) return [];
    const s = q.trim().toLowerCase();
    const m = range.data?.campaigns ?? {};
    return data.campaigns
      .filter((c) => c.advertiser_id === scope.adv && (!scope.store || !c.store_id || c.store_id === scope.store)
        && c.type === type && c.status !== "DELETE" && (!status || c.status === status)
        && (!s || c.name.toLowerCase().includes(s) || c.campaign_id.includes(s)))
      .sort((a, b) => {
        const z: Sum = { spend: 0, net: 0, orders: 0, gmv: 0 };
        const sa = m[a.campaign_id] ?? z, sb = m[b.campaign_id] ?? z;
        const get = (c: GmvCampaign, s: Sum): number | string | null => {
          switch (csort.k) {
            case "name": return c.name.toLowerCase();
            case "status": return c.status;
            case "budget": return c.budget_rm ?? c.budget;
            case "roas_bid": return c.bid_type === "NO_BID" ? null : c.roas_bid;
            case "spend": return s.spend;
            case "orders": return s.orders;
            case "gmv": return s.gmv;
            case "roi": return roiOf(s);
          }
        };
        return bySort<[GmvCampaign, Sum]>(csort.dir, ([c, s]) => get(c, s))([a, sa], [b, sb]) || a.name.localeCompare(b.name);
      });
  }, [data, scope, type, status, q, range.data, csort]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!data) return null;

  const can = data.gate.allowed;
  const margin = data.margin ?? null;
  const account: GmvAccount | undefined = scope ? data.accounts.find((a) => a.advertiser_id === scope.adv) : undefined;
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const shown = list.slice(page * PAGE, page * PAGE + PAGE);
  const m = range.data?.campaigns ?? {};
  const tot = list.reduce((a, c) => {
    const s = m[c.campaign_id] ?? ZERO;
    return { spend: a.spend + s.spend, net: a.net + s.net, orders: a.orders + s.orders, gmv: a.gmv + s.gmv };
  }, ZERO);
  const allOnPage = shown.length > 0 && shown.every((c) => sel.has(c.campaign_id));
  const picked = list.filter((c) => sel.has(c.campaign_id));
  const drawerC = drawer ? data.campaigns.find((c) => c.campaign_id === drawer) ?? null : null;
  const th = "px-3 py-3 font-semibold";

  return (
    <MarginCtx.Provider value={margin}>
      <div className="space-y-4">
        <ModeBanner mode={data.mode} demo={data.demo} gate={data.accounts.length ? data.gate : withoutNoAccount(data.gate)} quiet />

        <div role="tablist" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
          {(["PRODUCT", "LIVE"] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={type === k} onClick={() => setType(k)}
              className={`flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors duration-200 ${
                type === k ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
              {k === "PRODUCT" ? t("Produk") : "LIVE"}
            </button>
          ))}
        </div>

        {data.accounts.length > 0 && (
          <ScopeBar stores="linked" auto busy={range.loading && !!scope} onSearch={(s) => { setMissing(null); setScope(s); if (scope) refresh(); }}
            onMissing={setMissing} goTab={goTab} />
        )}

        {/* AdRate order: tabs + scope first; setup and alerts below, each one line until opened. */}
        <NextSteps data={data} margin={margin} can={can} goTab={goTab} onCreate={(ty) => { setCreateType(ty); setCreating(true); }} />
        <GateCard gate={data.accounts.length ? data.gate : withoutNoAccount(data.gate)} goTab={goTab} />
        <SelfChangeBanner reloadKey={histKey} />
        <ProposalsPanel platform="gmv_max" onChanged={refresh} />
        {role === "marketer" && (
          <p className="text-xs text-muted-fg">{prefs.beginner ? t("Mod pemula: hidup (tetapan brand)") : t("Mod pemula: mati (tetapan brand)")}</p>
        )}

        {!data.accounts.length ? (
          <GmvNoAccount goTab={goTab} />
        ) : !scope ? (
          <ScopeEmpty missing={missing} goTab={goTab} />
        ) : (
          <>
            {account && <section className="glass rounded-2xl p-4"><AccountHeader a={account} count={list.length} /></section>}

            <div className="glass flex flex-wrap items-center gap-2 rounded-2xl p-3">
              <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-44" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label={t("Status")}>
                <option value="">{t("Semua status")}</option>
                <option value="ENABLE">{t("Aktif")}</option>
                <option value="DISABLE">{t("Berhenti")}</option>
              </select>
              <label className="relative min-w-0 flex-1 basis-48">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
                <input className="input min-h-[40px] !py-1.5 !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari nama atau ID kempen")} aria-label={t("Cari nama atau ID kempen")} />
              </label>
              <button type="button" className="btn-ghost min-h-[40px]" onClick={refresh} disabled={loading || range.loading}>
                <RefreshCw className={`h-4 w-4 ${loading || range.loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}
              </button>
              <button type="button" className="btn min-h-[40px]" onClick={() => { setCreateType(type); setCreating(true); }} disabled={!can}
                title={!can ? t("Kawalan iklan dikunci") : t("Cipta kempen GMV Max baharu")}>
                <Plus className="h-4 w-4" aria-hidden="true" />{t("Kempen baharu")}
              </button>
            </div>

            {!data.demo && !data.scope.ok && (
              <Note>{t("Senarai kempen dari data kemas kini terakhir — token TikTok ini belum boleh membaca kempen GMV Max secara terus.")}</Note>
            )}
            {range.error && <ErrorBox text={range.error} retry={range.reload} />}

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                [t("Belanja"), fmtRM(tot.spend)], [t("Pesanan"), fmtNum(tot.orders)], [t("Hasil"), fmtRM(tot.gmv)], ["ROI", fmtRoi(roiOf(tot))],
              ].map(([k, v]) => (
                <div key={k} className="glass rounded-2xl px-4 py-3">
                  <p className="text-xs font-semibold text-muted-fg">{k}</p>
                  <p className="text-lg font-extrabold tabular-nums text-ink">{range.loading && !range.data ? "…" : v}</p>
                </div>
              ))}
            </div>

            {brandOnly && sel.size > 0 && (
              <div className="glass flex flex-wrap items-center gap-2 rounded-2xl border-primary/40 p-3" role="toolbar" aria-label={t("Tindakan pukal")}>
                <span className="text-sm font-semibold text-ink">{t("{n} kempen dipilih", { n: sel.size })}</span>
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!can} title={!can ? t("Dikunci — lihat langkah di atas") : undefined} onClick={() => setBulk("enable")}><Play className="h-3.5 w-3.5" aria-hidden="true" />{t("Hidupkan")}</button>
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!can} title={!can ? t("Dikunci — lihat langkah di atas") : undefined} onClick={() => setBulk("pause")}><Pause className="h-3.5 w-3.5" aria-hidden="true" />{t("Henti sementara")}</button>
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!can} title={!can ? t("Dikunci — lihat langkah di atas") : undefined} onClick={() => setBulk("budget")}><SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet")}</button>
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!can} title={!can ? t("Dikunci — lihat langkah di atas") : undefined} onClick={() => setBulk("roas")}><SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Sasaran ROAS")}</button>
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs !text-red-700" disabled={!can} title={!can ? t("Dikunci — lihat langkah di atas") : undefined} onClick={() => setBulk("delete")}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Padam")}</button>
                <button type="button" className="btn-ghost ml-auto !px-3 !py-1.5 text-xs" onClick={() => setSel(new Set())}><X className="h-3.5 w-3.5" aria-hidden="true" />{t("Kosongkan pilihan")}</button>
              </div>
            )}

            <div className="glass overflow-hidden rounded-2xl">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[980px] text-sm">
                  <thead className="bg-slate-50 text-left text-xs text-muted-fg">
                    <tr>
                      {brandOnly && (
                        <th className="w-10 px-3 py-3">
                          <input type="checkbox" className="h-4 w-4 cursor-pointer accent-primary" checked={allOnPage} aria-label={t("Pilih semua di halaman ini")}
                            onChange={() => setSel((s) => {
                              const n = new Set(s);
                              shown.forEach((c) => (allOnPage ? n.delete(c.campaign_id) : n.add(c.campaign_id)));
                              return n;
                            })} />
                        </th>
                      )}
                      <SortTh k="name" text sort={csort} onSort={setCsort} className={th} label={t("Nama kempen")} />
                      <SortTh k="status" text sort={csort} onSort={setCsort} className={th} label={t("Status")} />
                      <SortTh k="budget" sort={csort} onSort={setCsort} className={th} label={t("Bajet")} />
                      <SortTh k="roas_bid" sort={csort} onSort={setCsort} className={th} label={t("Sasaran ROAS")} />
                      <SortTh k="spend" right sort={csort} onSort={setCsort} className={th} label={t("Belanja")} />
                      <SortTh k="orders" right sort={csort} onSort={setCsort} className={th} label={t("Pesanan")} />
                      <SortTh k="gmv" right sort={csort} onSort={setCsort} className={th} label={t("Hasil")} />
                      <SortTh k="roi" right sort={csort} onSort={setCsort} className={th} label="ROI"
                        extra={<InfoTip label={t("Maksud {h}", { h: "ROI" })} text={t("Hasil ÷ Belanja untuk julat tarikh yang dipilih (dari data GMV Max, dalam RM).")} />} />
                      <th className={th}>{t("Tindakan")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {shown.map((c) => {
                      const s = m[c.campaign_id] ?? ZERO;
                      const off = !can || c.status === "DELETE";
                      const lockTip = !can ? t("Dikunci — lihat langkah di atas") : undefined;
                      const copyable = c.type === "PRODUCT" && c.bid_type !== "NO_BID";
                      return (
                        <tr key={c.campaign_id} className="cursor-pointer align-top hover:bg-slate-50/70" onClick={() => setDrawer(c.campaign_id)}>
                          {brandOnly && (
                            <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                              <input type="checkbox" className="h-4 w-4 cursor-pointer accent-primary" checked={sel.has(c.campaign_id)} aria-label={t("Pilih {n}", { n: c.name })}
                                onChange={() => setSel((x) => { const n = new Set(x); if (n.has(c.campaign_id)) n.delete(c.campaign_id); else n.add(c.campaign_id); return n; })} />
                            </td>
                          )}
                          <td className="max-w-[18rem] px-3 py-3">
                            <button type="button" className="pv break-words text-left font-semibold text-ink hover:text-primary hover:underline" onClick={(e) => { e.stopPropagation(); setDrawer(c.campaign_id); }}>{c.name}</button>
                            <span className="block font-mono text-xs text-muted-fg">{c.campaign_id}</span>
                          </td>
                          <td className="px-3 py-3" title={lockTip}><StatusSwitch c={c} disabled={off} onClick={() => setModal({ c, a: "status" })} /></td>
                          <td className="px-3 py-3"><Budget c={c} /></td>
                          <td className="px-3 py-3 tabular-nums">{c.bid_type === "NO_BID" ? <span className="text-muted-fg">{t("Max Delivery")}</span> : c.roas_bid ?? "—"}
                            {c.bid_type !== "NO_BID" && c.promo_roas != null && <span className="block whitespace-nowrap text-[11px] text-amber-800">{t("Hari promosi: {x} hari ini", { x: String(Math.round(c.promo_roas * 100) / 100) })}</span>}</td>
                          <td className="px-3 py-3 text-right tabular-nums">{fmtRM(s.spend)}</td>
                          <td className="px-3 py-3 text-right tabular-nums">{fmtNum(s.orders)}</td>
                          <td className="px-3 py-3 text-right tabular-nums">{fmtRM(s.gmv)}</td>
                          <td className="px-3 py-3 text-right font-semibold tabular-nums">{fmtRoi(roiOf(s))}</td>
                          <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                            <div className="flex flex-wrap gap-1">
                              <button type="button" className="btn-ghost !px-2 !py-1 text-xs" disabled={off} title={lockTip} onClick={() => setModal({ c, a: "budget_roi" })}>
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Edit")}
                              </button>
                              {brandOnly && (
                                <button type="button" className="btn-ghost !px-2 !py-1 text-xs" disabled={off || !copyable} onClick={() => setCopy(c)}
                                  title={lockTip ?? (!copyable ? t("Salin & Bina Semula hanya untuk kempen Produk dengan ROI target.") : undefined)}>
                                  <CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin & Bina Semula")}
                                </button>
                              )}
                              <button type="button" className="btn-ghost !px-2 !py-1 text-xs !text-red-700" disabled={off} title={lockTip} onClick={() => setModal({ c, a: "delete" })}>
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Padam")}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!shown.length && (
                <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Package className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
                  <p className="text-sm font-semibold text-ink">{type === "PRODUCT" ? t("Tiada kempen Produk GMV Max") : t("Tiada kempen LIVE GMV Max")}</p>
                  <p className="max-w-md text-xs text-muted-fg">{t("Untuk akaun dan kedai ini dalam 30 hari lalu. Tukar tab, status atau kata carian.")}</p>
                </div>
              )}
              {list.length > PAGE && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-xs text-muted-fg">
                  <span>{t("{a}–{b} daripada {n}", { a: page * PAGE + 1, b: Math.min(list.length, page * PAGE + PAGE), n: list.length })}</span>
                  <span className="flex items-center gap-1">
                    <button type="button" className="btn-ghost !p-1.5" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label={t("Halaman sebelumnya")}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
                    <span className="tabular-nums">{page + 1} / {pages}</span>
                    <button type="button" className="btn-ghost !p-1.5" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} aria-label={t("Halaman seterusnya")}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
                  </span>
                </div>
              )}
            </div>
            <Note>{t("Belanja, Pesanan, Hasil dan ROI untuk {a} – {b} dari data GMV Max yang disegerak (dalam RM). Bajet ikut mata wang akaun iklan. Klik nama kempen untuk butiran.", { a: dm(scope.from), b: dm(scope.to) })}</Note>
            {margin ? (
              <Note>
                {t("Pulang modal & untung anggaran = anggaran: margin kasar {m}%{a}, yuran TikTok Shop MY (komisen ~{c}%, transaksi ~{x}%, RM{p} + SST setiap pesanan; disemak {d}). GMV Max ikut harga sebelum diskaun, jadi untung sebenar mungkin lebih rendah.", {
                  m: margin.margin_pct,
                  a: margin.affiliate_pct > 0 ? t(", komisen affiliate {v}%", { v: margin.affiliate_pct }) : "",
                  c: MY_FEES.commission_pct, x: MY_FEES.transaction_pct, p: MY_FEES.platform_fee_base_rm.toFixed(2),
                  d: MY_FEES.reviewed.split("-").reverse().join("/"),
                })}{" "}
                <a href="/profile#margin" className="underline">{t("Ubah di Profil")}</a>
              </Note>
            ) : role === "brand" ? (
              <Note>
                {t("Isi margin kasar di Profil untuk lihat ROI pulang modal & untung anggaran setiap kempen.")}{" "}
                <a href="/profile#margin" className="underline">{t("Tetapkan margin")}</a>
              </Note>
            ) : null}
            {clog && <ChangelogNote s={clog} />}
          </>
        )}

        <HistorySection reloadKey={histKey} />

        {creating && (
          <CreateWizard accounts={data.accounts} initialType={createType} onClose={() => setCreating(false)} onDone={refresh} />
        )}
        {drawerC && scope && (
          <CampaignDrawer c={drawerC} account={account} can={can} scope={scope} reloadKey={histKey} brandOnly={brandOnly}
            onClose={() => setDrawer(null)} onAction={(c, a, prefill) => setModal({ c, a, prefill })}
            onCreative={(c, item) => setModal({ c, a: "creative", creative: item })}
            onSession={(c, p) => setModal({ c, a: p.op === "create" ? "session_create" : p.op === "update" ? "session_update" : "session_delete", session: p })}
            onCopy={(c) => setCopy(c)} />
        )}
        {bulk && scope && (
          <BulkDialog kind={bulk} adv={scope.adv} campaigns={picked} currency={account?.currency ?? picked[0]?.currency ?? "MYR"}
            onClose={() => setBulk(null)} onJob={(id) => { setBulk(null); setSel(new Set()); setJob(id); }} />
        )}
        {copy && (
          <CopyDialog c={copy} onClose={() => setCopy(null)} onJob={(id) => { setCopy(null); setDrawer(null); setJob(id); }} />
        )}
        {modal && (
          <ActionModal c={modal.c} action={modal.a} creative={modal.creative} session={modal.session} prefill={modal.prefill}
            onClose={() => setModal(null)} onDone={refresh} />
        )}
        {job != null && <JobDrawer id={job} autoRun onClose={() => { setJob(null); refresh(); }} onOpen={setJob} />}
      </div>
    </MarginCtx.Provider>
  );
}

/* ── Bulk bar dialog: preview every campaign → confirm → batch job ── */

type PreviewRow = { campaign_id: string; name: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; warnings: string[]; error: string | null };
const MODES = [
  ["set", "Tetapkan kepada"], ["inc$", "Naikkan (nilai tetap)"], ["dec$", "Turunkan (nilai tetap)"], ["inc%", "Naikkan (%)"], ["dec%", "Turunkan (%)"],
] as const;

function bulkTitle(kind: BulkKind, t: TFn) {
  return kind === "enable" ? t("Hidupkan kempen") : kind === "pause" ? t("Henti sementara kempen") : kind === "delete" ? t("Padam kempen")
    : kind === "budget" ? t("Ubah bajet") : t("Ubah sasaran ROAS");
}

function BulkDialog({ kind, adv, campaigns, currency, onClose, onJob }: {
  kind: BulkKind; adv: string; campaigns: GmvCampaign[]; currency: string; onClose: () => void; onJob: (id: number) => void;
}) {
  const t = useT();
  const tx = useText();
  const valued = kind === "budget" || kind === "roas";
  const [mode, setMode] = useState<(typeof MODES)[number][0]>("set");
  const [value, setValue] = useState("");
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState<"" | "preview" | "commit">("");
  const [err, setErr] = useState("");
  const op = kind === "enable" ? { kind: "status", value: "ENABLE" } : kind === "pause" ? { kind: "status", value: "DISABLE" }
    : kind === "delete" ? { kind: "delete" } : { kind, mode, value: Number(value) };
  const body = { advertiser_id: adv, campaign_ids: campaigns.map((c) => c.campaign_id), op };

  async function preview() {
    setBusy("preview"); setErr(""); setRows(null);
    try { setRows((await postJson<{ rows: PreviewRow[] }>("/api/brand/ads/gmv/bulk", { step: "preview", ...body })).rows); }
    catch (e: any) { setErr(String(e?.message || e)); }
    setBusy("");
  }
  async function commit() {
    if (!rows) return;
    setBusy("commit"); setErr("");
    try {
      const r = await postJson<{ job_id: number }>("/api/brand/ads/gmv/bulk", {
        step: "commit", ...body, keep: rows.filter((x) => !x.error).map((x) => x.campaign_id), confirm: typed,
      });
      onJob(r.job_id);
    } catch (e: any) { setErr(String(e?.message || e)); setBusy(""); }
  }
  // Enable / pause / delete: straight to the preview.
  const once = useRef(false);
  useEffect(() => { if (!valued && !once.current) { once.current = true; void preview(); } });
  useEscClose(onClose, !!busy);

  const ok = rows?.filter((r) => !r.error) ?? [];
  const pct = mode === "inc%" || mode === "dec%";
  const canPreview = !valued || (Number(value) > 0 && Number.isFinite(Number(value)));
  const canCommit = ok.length > 0 && (kind !== "delete" || ["PADAM", "DELETE"].includes(typed.trim().toUpperCase()));
  const title = bulkTitle(kind, t);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            <p className="font-extrabold text-ink">{title}</p>
            <p className="text-xs text-muted-fg">{t("{n} kempen dipilih", { n: campaigns.length })}</p>
          </div>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} disabled={!!busy} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {valued && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-xs font-semibold text-muted-fg">
                {t("Cara")}
                <select className="input min-h-[40px] !py-1.5 text-sm" value={mode} onChange={(e) => { setMode(e.target.value as typeof mode); setRows(null); }}>
                  {MODES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-muted-fg">
                {pct ? t("Peratus (%)") : kind === "budget" ? t("Nilai ({c})", { c: currency }) : t("Nilai ROAS")}
                <input className="input min-h-[40px] !w-36 !py-1.5 text-sm tabular-nums" inputMode="decimal" value={value}
                  onChange={(e) => { setValue(e.target.value.replace(",", ".")); setRows(null); }} />
              </label>
              <button type="button" className="btn min-h-[40px]" disabled={!canPreview || busy === "preview"} onClick={() => void preview()}>
                {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}{t("Pratonton")}
              </button>
            </div>
          )}
          {busy === "preview" && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Menyemak setiap kempen…")}</p>}
          {rows && (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[620px] text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
                  <tr><th className="px-3 py-2">{t("Kempen")}</th><th className="px-3 py-2">{t("Sebelum → selepas")}</th><th className="px-3 py-2">{t("Amaran")}</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => (
                    <tr key={r.campaign_id} className={`align-top ${r.error ? "bg-slate-50 text-muted-fg" : ""}`}>
                      <td className="max-w-[14rem] px-3 py-2"><span className="pv break-words font-semibold">{r.name}</span><span className="block font-mono text-xs text-muted-fg">{r.campaign_id}</span></td>
                      <td className="px-3 py-2">
                        {r.error ? <span className="text-xs text-red-700">{t("Dilangkau")}: {tx(r.error)}</span>
                          : r.after ? <BeforeAfter before={r.before ?? {}} after={r.after} cur={currency} /> : "—"}
                      </td>
                      <td className="px-3 py-2 text-xs text-amber-900">
                        {r.warnings.length ? <ul className="list-disc space-y-0.5 pl-4">{r.warnings.map((w) => <li key={w}>{tx(w)}</li>)}</ul> : <span className="text-muted-fg">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows && kind === "delete" && ok.length > 0 && (
            <label className="block space-y-1">
              <span className="text-xs font-semibold text-red-700">{t("Padam tidak boleh dibuat asal. Taip PADAM untuk mengesahkan.")}</span>
              <input className="input min-h-[40px] !w-48 !py-1.5" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="PADAM" aria-label={t("Taip PADAM untuk mengesahkan padam.")} />
            </label>
          )}
          {rows && <p className="text-xs text-muted-fg">{t("{a} akan diubah · {b} dilangkau. Setiap kempen dijalankan satu demi satu; kemajuan ada di Tugasan & Log → Tugasan Batch.", { a: ok.length, b: rows.length - ok.length })}</p>}
          {err && <p className="text-xs text-red-700">{tx(err)}</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={!!busy}>{t("Batal")}</button>
          <button type="button" className={kind === "delete" ? "btn !bg-red-600" : "btn"} disabled={!canCommit || !!busy} onClick={() => void commit()}>
            {busy === "commit" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Sahkan untuk {n} kempen", { n: ok.length })}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Copy & Rebuild ─────────────────────────────────────────────── */

type CopyPreview = { source: { campaign_id: string; name: string; status: string; roas_bid: number | null }; after: Record<string, unknown>; warnings: string[]; not_copied: string[] };

function CopyDialog({ c, onClose, onJob }: { c: GmvCampaign; onClose: () => void; onJob: (id: number) => void }) {
  const t = useT();
  const tx = useText();
  const [name, setName] = useState(`${c.name} - R1`);
  const [days, setDays] = useState("3");
  const [roi, setRoi] = useState(c.roas_bid != null ? String(c.roas_bid) : "");
  const [pv, setPv] = useState<CopyPreview | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "commit">("");
  const [err, setErr] = useState("");
  const daysOk = /^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 365;
  const roiOk = roi.trim() === "" || (/^\d+(\.\d+)?$/.test(roi.trim()) && Number(roi) >= 0.1 && Number(roi) <= 100);
  const body = () => ({ advertiser_id: c.advertiser_id, campaign_id: c.campaign_id, new_name: name, protect_days: Number(days), roas_bid: roi.trim() === "" ? null : Number(roi) });
  const srcRoi = pv?.source.roas_bid ?? c.roas_bid;
  const newRoi = pv ? Number(pv.after.roas_bid) : null;
  const roiChanged = srcRoi != null && newRoi != null && Number.isFinite(newRoi) && Math.round(srcRoi * 10) / 10 !== newRoi;

  async function preview() {
    setBusy("preview"); setErr(""); setPv(null);
    try { setPv(await postJson<CopyPreview>("/api/brand/ads/gmv/copy", { step: "preview", ...body() })); }
    catch (e: any) { setErr(String(e?.message || e)); }
    setBusy("");
  }
  async function commit() {
    setBusy("commit"); setErr("");
    try { onJob((await postJson<{ job_id: number }>("/api/brand/ads/gmv/copy", { step: "commit", ...body() })).job_id); }
    catch (e: any) { setErr(String(e?.message || e)); setBusy(""); }
  }
  const once = useRef(false);
  useEffect(() => { if (!once.current) { once.current = true; void preview(); } });
  useEscClose(onClose, !!busy);
  const title = t("Salin & Bina Semula");

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-extrabold text-ink">{title}</p>
            <p className="pv truncate text-xs text-muted-fg">{t("Sumber")}: {c.name} · {c.campaign_id}</p>
          </div>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} disabled={!!busy} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          <p className="text-xs text-muted-fg">{t("Bina semula kempen Produk yang merosot: kempen baharu dengan tetapan yang sama dicipta, dan kempen sumber dihentikan sementara dahulu.")}</p>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
            <label className="flex flex-col gap-1 text-xs font-semibold text-muted-fg">
              {t("Nama kempen baharu")}
              <input className="input min-h-[40px] !py-1.5 text-sm" value={name} maxLength={512} onChange={(e) => { setName(e.target.value); setPv(null); }} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-muted-fg">
              <span className="inline-flex items-center gap-1">{t("Hari perlindungan")}
                <InfoTip label={t("Maksud {h}", { h: t("Hari perlindungan") })} text={t("Kempen baharu ini tidak boleh dibina semula lagi (secara manual atau oleh peraturan) selama bilangan hari ini, supaya ia sempat belajar.")} />
              </span>
              <input className="input min-h-[40px] !w-28 !py-1.5 text-sm tabular-nums" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-muted-fg">
              <span className="inline-flex items-center gap-1">{t("ROI target salinan")}
                <InfoTip label={t("Maksud {h}", { h: t("ROI target salinan") })} text={t("Sama seperti kempen sumber secara lalai. Ubah jika anda mahu kempen baharu bermula dengan ROI target lain (0.1–100).")} />
              </span>
              <input className="input min-h-[40px] !w-28 !py-1.5 text-sm tabular-nums" inputMode="decimal" value={roi} aria-invalid={!roiOk || undefined}
                aria-describedby="copy-roi-hint" maxLength={8} onChange={(e) => { setRoi(e.target.value.replace(/,/g, ".")); setPv(null); }} />
              <span id="copy-roi-hint" className={`text-[11px] font-normal ${roiOk ? "text-muted-fg" : "text-red-700"}`}>
                {roiOk ? t("Sumber: {v}", { v: c.roas_bid ?? "—" }) : t("ROI target salinan mesti 0.1–100.")}
              </span>
            </label>
          </div>
          {!pv && (
            <button type="button" className="btn-ghost" disabled={busy === "preview" || !name.trim() || !daysOk || !roiOk} onClick={() => void preview()}>
              {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}{t("Pratonton tetapan")}
            </button>
          )}
          {pv && (
            <>
              <div className="rounded-xl border border-line p-3">
                <p className="mb-2 text-xs font-semibold text-muted-fg">{t("Tetapan salinan")}</p>
                <BeforeAfter before={{}} after={pv.after} cur={c.currency} />
                {roiChanged && (
                  <p className="mt-2 text-xs text-ink">{t("ROI target: {a} (sumber) → {b} (salinan)", { a: srcRoi!, b: newRoi! })}</p>
                )}
              </div>
              <ol className="list-decimal space-y-1 pl-5 text-xs text-ink">
                {pv.source.status === "ENABLE" && <li>{t("Henti sementara kempen sumber.")}</li>}
                <li>{t("Cipta kempen baharu dengan tetapan di atas (TikTok terus menghidupkannya).")}</li>
                <li>{t("Jika cipta gagal, kempen sumber dihidupkan semula secara automatik.")}</li>
              </ol>
              {pv.not_copied.length > 0 && (
                <div className="rounded-xl bg-slate-50 p-3 text-xs">
                  <p className="font-semibold text-ink">{t("Tidak disalin")}</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-fg">{pv.not_copied.map((w) => <li key={w}>{tx(w)}</li>)}</ul>
                </div>
              )}
              {pv.warnings.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs text-amber-900">{pv.warnings.map((w) => <li key={w}>{tx(w)}</li>)}</ul>}
              {pv.source.status === "ENABLE" && (
                <p className="flex items-start gap-1.5 rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {t("Menghentikan sementara kempen sumber membatalkan perlindungan ROI TikTok untuk kempen itu hari ini.")}
                </p>
              )}
            </>
          )}
          {err && <p className="text-xs text-red-700">{tx(err)}</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={!!busy}>{t("Batal")}</button>
          <button type="button" className="btn" disabled={!pv || !daysOk || !roiOk || !name.trim() || !!busy} onClick={() => void commit()}>
            {busy === "commit" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Sahkan Salin & Bina Semula")}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Campaign drawer ────────────────────────────────────────────── */

/**
 * LIVE Sekarang → "Kawal iklan": one campaign's drawer and actions outside Kempen GMV Max — the same dialogs,
 * the same write gate and access rules. Paints from ?quick=1 (no TikTok call) while the full load runs.
 */
export function GmvCampaignControl({ adv, campaignId, onClose, top }: { adv: string; campaignId: string; onClose: () => void; /** Shown first in the drawer (LIVE card: the 15-minute sheet). */ top?: ReactNode }) {
  const t = useT();
  const role = useAdsRole();
  const full = useJson<GmvPayload>("/api/brand/ads/gmv");
  const quick = useJson<GmvPayload>(full.data ? null : "/api/brand/ads/gmv?quick=1");
  const data = full.data ?? quick.data;
  const [modal, setModal] = useState<Modal | null>(null);
  const [copy, setCopy] = useState<GmvCampaign | null>(null);
  const [job, setJob] = useState<number | null>(null);
  const [histKey, setHistKey] = useState(0);
  const refresh = () => { full.reload(); setHistKey((k) => k + 1); };
  useEscClose(onClose, false, !data || !data.campaigns.some((x) => x.campaign_id === campaignId && x.advertiser_id === adv)); // the drawer has its own once loaded
  const c = data?.campaigns.find((x) => x.campaign_id === campaignId && x.advertiser_id === adv) ?? null;
  if (!data || !c) {
    const err = full.error && !quick.data ? full.error : null;
    const body = !data && !err ? <Loading /> : err ? <ErrorBox text={err} retry={full.reload} />
      : <p className="text-sm text-ink">{full.loading ? t("Membaca kempen dari TikTok…") : t("Kempen ini tiada dalam akaun iklan yang dipautkan pada kedai brand.")}</p>;
    // The sheet never waits for (or disappears with) the campaign read.
    if (top) return (
      <div className="fixed inset-0 z-40 flex justify-end bg-black/40" onClick={onClose}>
        <div role="dialog" aria-modal="true" aria-label={t("Kawal iklan")} onClick={(e) => e.stopPropagation()}
          className="flex h-full w-full max-w-3xl flex-col overflow-hidden bg-slate-50 shadow-2xl">
          <div className="flex justify-end border-b border-line bg-white px-4 py-3">
            <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
          </div>
          <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">{top}{body}</div>
        </div>
      </div>
    );
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3" onClick={onClose}>
        <div role="dialog" aria-modal="true" aria-label={t("Kawal iklan")} className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
          {body}
          <div className="mt-3 flex justify-end"><button type="button" className="btn-ghost" onClick={onClose}>{t("Tutup")}</button></div>
        </div>
      </div>
    );
  }
  const account = data.accounts.find((a) => a.advertiser_id === adv && (!c.store_id || a.store_id === c.store_id))
    ?? data.accounts.find((a) => a.advertiser_id === adv);
  const scope: IklanScope = {
    adv, store: c.store_id || null, from: addDays(data.today, -6), to: data.today,
    account: { id: adv, name: account?.advertiser_name ?? null, currency: account?.currency ?? c.currency, timezone: "Asia/Kuala_Lumpur", stores: [] },
  };
  return (
    <MarginCtx.Provider value={data.margin ?? null}>
      <CampaignDrawer c={c} account={account} can={data.gate.allowed} scope={scope} reloadKey={histKey} brandOnly={role !== "marketer"} top={top}
        onClose={onClose} onAction={(x, a, prefill) => setModal({ c: x, a, prefill })}
        onCreative={(x, item) => setModal({ c: x, a: "creative", creative: item })}
        onSession={(x, p) => setModal({ c: x, a: p.op === "create" ? "session_create" : p.op === "update" ? "session_update" : "session_delete", session: p })}
        onCopy={(x) => setCopy(x)} />
      {copy && <CopyDialog c={copy} onClose={() => setCopy(null)} onJob={(id) => { setCopy(null); setJob(id); }} />}
      {modal && (
        <ActionModal c={modal.c} action={modal.a} creative={modal.creative} session={modal.session} prefill={modal.prefill}
          onClose={() => setModal(null)} onDone={refresh} />
      )}
      {job != null && <JobDrawer id={job} autoRun onClose={() => { setJob(null); refresh(); }} onOpen={setJob} />}
    </MarginCtx.Provider>
  );
}

function CampaignDrawer({ c, account, can, scope, reloadKey, brandOnly, top, onClose, onAction, onCreative, onSession, onCopy }: {
  c: GmvCampaign; account: GmvAccount | undefined; can: boolean; scope: IklanScope; reloadKey: number; brandOnly: boolean; top?: ReactNode;
  onClose: () => void; onAction: (c: GmvCampaign, a: Action, prefill?: Prefill) => void;
  onCreative: (c: GmvCampaign, item: CreativePick) => void; onSession: (c: GmvCampaign, p: SessionPick) => void;
  onCopy: (c: GmvCampaign) => void;
}) {
  const t = useT();
  const cfg = useJson<Config>(`/api/brand/ads/gmv/config?campaign_id=${encodeURIComponent(c.campaign_id)}&advertiser_id=${encodeURIComponent(c.advertiser_id)}&k=${reloadKey}`);
  const one = useJson<RangeOne>(`/api/brand/ads/gmv/range?campaign_id=${encodeURIComponent(c.campaign_id)}&advertiser_id=${encodeURIComponent(c.advertiser_id)}&from=${scope.from}&to=${scope.to}&k=${reloadKey}`);
  const [full, setFull] = useState(false);
  useEscClose(onClose);
  const off = !can || c.status === "DELETE";
  const lockTip = !can ? t("Kawalan iklan dikunci") : undefined;
  const tot = one.data?.total ?? ZERO;
  const btn = "btn-ghost !px-2.5 !py-1.5 text-xs";

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40" onClick={onClose}>
      <div role="dialog" aria-label={c.name} onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-3xl flex-col overflow-hidden bg-slate-50 shadow-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line bg-white px-4 py-3">
          <div className="min-w-0">
            <p className="pv break-words font-extrabold text-ink">{c.name}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
              <TypeChip type={c.type} /><StatusChip s={c.status} /><span className="font-mono">{c.campaign_id}</span>
              {c.tt_account_name && <span className="pv">· @{c.tt_account_name}</span>}
            </p>
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">
          {top}
          {/* Quick edit */}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={btn} disabled={off} title={lockTip} onClick={() => onAction(c, "status")}>
              {c.status === "ENABLE" ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
              {c.status === "ENABLE" ? t("Henti sementara") : t("Aktifkan")}
            </button>
            <button type="button" className={btn} disabled={off} title={lockTip} onClick={() => onAction(c, "rename")}><Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Nama")}</button>
            <button type="button" className={btn} disabled={off} title={lockTip} onClick={() => onAction(c, "end_time")}><CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />{t("Masa tamat")}</button>
            <button type="button" className={btn} disabled={off} title={lockTip} onClick={() => onAction(c, "budget_roi")}><SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet & ROI")}</button>
            {c.type === "PRODUCT" && (
              <>
                <button type="button" className={btn} disabled={off} title={lockTip} onClick={() => onAction(c, "affiliate_posts")}><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />{t("Video affiliate")}</button>
                <button type="button" className={btn} disabled={off} title={lockTip} onClick={() => onAction(c, "accelerate_testing")}><FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />{t("Uji video baru")}</button>
              </>
            )}
            {brandOnly && c.type === "PRODUCT" && c.bid_type !== "NO_BID" && (
              <button type="button" className={btn} disabled={off} title={lockTip} onClick={() => onCopy(c)}><CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin & Bina Semula")}</button>
            )}
          </div>

          {/* Configuration */}
          <section className="glass rounded-2xl p-4">
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-fg">{t("Konfigurasi")}</h3>
            {cfg.loading && !cfg.data ? <Loading /> : cfg.error && !cfg.data ? <ErrorBox text={cfg.error} retry={cfg.reload} /> : cfg.data && (
              <ConfigGrid d={cfg.data} />
            )}
          </section>

          {/* Data overview + trend */}
          <section className="glass rounded-2xl p-4">
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-fg">{t("Gambaran data")} · {dm(scope.from)} – {dm(scope.to)}</h3>
            {one.error && !one.data ? <ErrorBox text={one.error} retry={one.reload} /> : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {[
                    [t("Belanja"), fmtRM(tot.spend)], [t("Pesanan"), fmtNum(tot.orders)], [t("Kos / pesanan"), cpo(tot) == null ? "—" : fmtRM(cpo(tot))],
                    [t("Hasil"), fmtRM(tot.gmv)], ["ROI", fmtRoi(roiOf(tot))],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-white/70 px-3 py-2">
                      <p className="text-[11px] font-semibold text-muted-fg">{k}</p>
                      <p className="font-extrabold tabular-nums text-ink">{one.loading && !one.data ? "…" : v}</p>
                    </div>
                  ))}
                </div>
                <div className="mt-3">
                  {one.data && one.data.daily.length ? <TrendChart rows={one.data.daily} target={c.roas_bid} /> : !one.loading && <p className="text-xs text-muted-fg">{t("Tiada data harian dalam julat ini.")}</p>}
                </div>
              </>
            )}
          </section>

          {/* Products */}
          {c.type === "PRODUCT" && (
            <section className="glass rounded-2xl p-4">
              <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-fg"><Package className="h-3.5 w-3.5" aria-hidden="true" />{t("Produk")}</h3>
              {one.data ? <ProductTable rows={one.data.products} /> : one.error ? <p className="text-xs text-muted-fg">{t("Gagal memuatkan data.")}</p> : <Loading />}
            </section>
          )}

          {/* Creatives by type */}
          <section className="glass rounded-2xl p-4">
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted-fg"><Film className="h-3.5 w-3.5" aria-hidden="true" />{t("Analisis kreatif")}</h3>
            {one.data ? <CreativeMix rows={one.data.creatives} /> : one.error ? <p className="text-xs text-muted-fg">{t("Gagal memuatkan data.")}</p> : <Loading />}
          </section>

          {/* LIVE: which videos fed the LIVE and the spend per mode — up front, not 3 clicks deep. */}
          {c.type === "LIVE" && <LivePromoSection advertiserId={c.advertiser_id} campaignId={c.campaign_id} />}

          {/* The full controls (videos, LIVE sessions, "Kenapa tak spend?") */}
          <section>
            <button type="button" className="btn-ghost w-full justify-between" aria-expanded={full} onClick={() => setFull((v) => !v)}>
              <span className="flex items-center gap-1.5"><LayoutGrid className="h-4 w-4" aria-hidden="true" />{t("Kawalan penuh: video, sesi boost, diagnosis")}</span>
              <ChevronDown className={`h-4 w-4 transition-transform ${full ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
            {full && (
              <div className="mt-2">
                <CampaignRow c={c} account={account} can={can} reloadKey={reloadKey} onAction={onAction} onCreative={onCreative} onSession={onSession} />
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function ConfigGrid({ d }: { d: Config }) {
  const t = useT();
  const yes = (b: boolean | null | undefined) => (b == null ? "—" : b ? t("Ya") : t("Tidak"));
  const sched = d.schedule_start
    ? `${d.schedule_start}${d.schedule_end ? ` → ${d.schedule_end}` : ` → ${t("tiada tarikh tamat")}`} MYT`
    : "—";
  const promo = !d.promotion_days ? "—" : d.promotion_days.is_enabled
    ? (d.promotion_days.auto_schedule_enabled ? t("Hidup (jadual automatik)") : t("Hidup ({n} julat)", { n: d.promotion_days.custom.length }))
    : t("Mati");
  const scope = !d.product_scope ? "—" : d.product_scope.mode === "ALL" ? t("Semua produk kedai")
    : d.product_scope.count != null ? t("Produk pilihan ({n})", { n: d.product_scope.count }) : t("Produk pilihan");
  const rows: [string, string][] = [
    [t("Kedai"), d.store_name || d.store_id || "—"],
    [t("Jenis promosi"), d.type === "PRODUCT" ? t("Produk") : "LIVE"],
    [t("Jadual kempen"), sched],
    [t("Hari promosi"), promo],
    [t("Bajet harian"), money(d.budget, d.currency)],
    // With Hari promosi on, TikTok bids target × multiplier on promotion days (e.g. 20 × 90% = 18) — the
    // campaign list and reports show that effective value, so name both here.
    [t("Sasaran ROAS"), d.bid_type === "NO_BID" ? t("Max Delivery") : d.roas_bid == null ? "—"
      : d.promotion_days?.is_enabled && d.promotion_days.roas_bid_multiplier && d.promotion_days.roas_bid_multiplier !== 100
        ? t("{a} · semasa Hari promosi {b} ({m}%)", { a: String(d.roas_bid), b: String(Math.round(d.roas_bid * d.promotion_days.roas_bid_multiplier / 10) / 10), m: d.promotion_days.roas_bid_multiplier })
        : String(d.roas_bid)],
    [t("Auto bajet"), d.auto_budget ? (d.auto_budget.auto_budget_enabled ? t("Hidup") : t("Mati")) : "—"],
    ...(d.roi_compensation ? [[t("Kredit ROI protection hari ini"),
      d.roi_compensation === "IN_EFFECT" ? t("Layak") : t("Tidak layak")] as [string, string]] : []),
    ...(d.type === "PRODUCT" ? [[t("Skop produk"), scope] as [string, string], [t("Post affiliate"), yes(d.affiliate_posts)] as [string, string]] : []),
    ...(d.identities != null ? [[t("Identiti TikTok"), String(d.identities)] as [string, string]] : []),
    ...(d.protected_until ? [[t("Dilindungi (Salin & Bina Semula) sehingga"), d.protected_until.split("-").reverse().join("/")] as [string, string]] : []),
  ];
  return (
    <>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 border-b border-line/60 py-1">
            <dt className="text-xs text-muted-fg">{k}</dt><dd className="pv text-right text-xs font-semibold text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {d.source !== "tiktok" && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-fg">
          <CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {d.source === "demo" ? t("Data demo.") : t("Dari data kemas kini terakhir — jadual, skop produk dan post affiliate hanya boleh dibaca terus dari TikTok selepas akaun iklan disambung semula.")}
        </p>
      )}
    </>
  );
}

type ProdSortK = "name" | "status" | "spend" | "orders" | "cpo" | "gmv" | "roi";
function ProductTable({ rows: raw }: { rows: RangeOne["products"] }) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort<ProdSortK>>({ k: "spend", dir: -1 });
  const rows = useMemo(() => [...raw].sort(bySort<RangeOne["products"][number]>(sort.dir, (p) => {
    switch (sort.k) {
      case "name": return (p.name ?? p.spu).toLowerCase();
      case "status": return p.status;
      case "spend": return p.total.spend;
      case "orders": return p.total.orders;
      case "cpo": return cpo(p.total);
      case "gmv": return p.total.gmv;
      case "roi": return roiOf(p.total);
    }
  })), [raw, sort]);
  if (!rows.length) return <p className="text-xs text-muted-fg">{t("Tiada data produk dalam julat ini.")}</p>;
  const th = "px-2 py-2 font-semibold";
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="text-left text-xs text-muted-fg">
          <tr>
            <SortTh k="name" text sort={sort} onSort={setSort} className={th} label={t("Produk")} />
            <SortTh k="status" text sort={sort} onSort={setSort} className={th} label={t("Status")} />
            <SortTh k="spend" right sort={sort} onSort={setSort} className={th} label={t("Belanja")} />
            <SortTh k="orders" right sort={sort} onSort={setSort} className={th} label={t("Pesanan")} />
            <SortTh k="cpo" right sort={sort} onSort={setSort} className={th} label={t("Kos / pesanan")} />
            <SortTh k="gmv" right sort={sort} onSort={setSort} className={th} label={t("Hasil")} />
            <SortTh k="roi" right sort={sort} onSort={setSort} className={th} label="ROI" />
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((p) => (
            <ProductRow key={p.spu} p={p} open={open === p.spu} onToggle={() => setOpen((o) => (o === p.spu ? null : p.spu))} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProductRow({ p, open, onToggle }: { p: RangeOne["products"][number]; open: boolean; onToggle: () => void }) {
  const t = useT();
  const c = cpo(p.total);
  return (
    <>
      <tr className="cursor-pointer align-middle hover:bg-slate-50/70" onClick={onToggle}>
        <td className="px-2 py-2">
          <span className="flex items-center gap-2">
            <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-muted-fg transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
            {p.image ? <img src={p.image} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" loading="lazy" /> : <span className="h-9 w-9 shrink-0 rounded-lg bg-slate-100" />}
            <span className="min-w-0">
              <button type="button" className="pv line-clamp-2 text-left text-xs font-semibold text-ink" aria-expanded={open}>{p.name || p.spu}</button>
              <span className="block font-mono text-[11px] text-muted-fg">{p.spu}</span>
            </span>
          </span>
        </td>
        <td className="px-2 py-2 text-xs">{p.status ? <ProductStatus s={p.status} delivered={p.total.spend > 0 || p.total.orders > 0} /> : "—"}</td>
        <td className="px-2 py-2 text-right tabular-nums">{fmtRM(p.total.spend)}</td>
        <td className="px-2 py-2 text-right tabular-nums">{fmtNum(p.total.orders)}</td>
        <td className="px-2 py-2 text-right tabular-nums">{c == null ? "—" : fmtRM(c)}</td>
        <td className="px-2 py-2 text-right tabular-nums">{fmtRM(p.total.gmv)}</td>
        <td className="px-2 py-2 text-right font-semibold tabular-nums">{fmtRoi(roiOf(p.total))}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7} className="bg-slate-50/70 px-2 py-2">
            {p.daily.length > 1 && <TrendChart rows={p.daily} small />}
            <table className="mt-1 w-full text-xs">
              <thead className="text-left text-muted-fg">
                <tr><th className="px-2 py-1 font-semibold">{t("Tarikh")}</th><th className="px-2 py-1 text-right font-semibold">{t("Belanja")}</th><th className="px-2 py-1 text-right font-semibold">{t("Pesanan")}</th><th className="px-2 py-1 text-right font-semibold">{t("Hasil")}</th><th className="px-2 py-1 text-right font-semibold">ROI</th></tr>
              </thead>
              <tbody>
                {[...p.daily].reverse().map((d) => (
                  <tr key={d.d}>
                    <td className="px-2 py-0.5 tabular-nums">{dm(d.d)}</td><td className="px-2 py-0.5 text-right tabular-nums">{fmtRM(d.spend)}</td>
                    <td className="px-2 py-0.5 text-right tabular-nums">{fmtNum(d.orders)}</td><td className="px-2 py-0.5 text-right tabular-nums">{fmtRM(d.gmv)}</td>
                    <td className="px-2 py-0.5 text-right tabular-nums">{fmtRoi(roiOf(d))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}

/** GMV Max product status: available = promoted by the campaign, excluded = left out of it. TikTok's report
 *  also returns "excluded" for products of an all-products campaign that do get spend, so a product with
 *  spend or orders in the range is shown as promoted whatever the flag says. */
function ProductStatus({ s, delivered }: { s: string; delivered: boolean }) {
  const t = useT();
  const k = s.toLowerCase();
  if (k === "available" || delivered) return <span className="chip bg-emerald-100 text-emerald-800">{t("Dipromosikan")}</span>;
  if (k === "excluded") return <span className="chip bg-slate-100 text-slate-700">{t("Dikecualikan")}</span>;
  return <span className="chip bg-slate-100 text-slate-700">{s}</span>;
}

const KIND_LABEL: Record<string, string> = { VIDEO: "Iklan video", PRODUCT_CARD: "Kad produk", OTHER: "Lain-lain" };

function CreativeMix({ rows }: { rows: RangeOne["creatives"] }) {
  const t = useT();
  const spend = rows.reduce((a, r) => a + r.spend, 0);
  const orders = rows.reduce((a, r) => a + r.orders, 0);
  if (!spend && !orders) return <p className="text-xs text-muted-fg">{t("Tiada data kreatif dalam julat ini.")}</p>;
  const share = (v: number, of: number) => (of > 0 ? Math.round((v / of) * 1000) / 10 : 0);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <thead className="text-left text-xs text-muted-fg">
          <tr>
            <th className="px-2 py-2 font-semibold">{t("Jenis kreatif")}</th>
            <th className="px-2 py-2 font-semibold">{t("Bahagian belanja")}</th>
            <th className="px-2 py-2 text-right font-semibold">{t("Bahagian pesanan")}</th>
            <th className="px-2 py-2 text-right font-semibold">{t("Belanja")}</th>
            <th className="px-2 py-2 text-right font-semibold">ROI</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.filter((r) => r.spend > 0 || r.orders > 0).map((r) => (
            <tr key={r.kind}>
              <td className="px-2 py-2">{t(KIND_LABEL[r.kind] ?? r.kind)}{r.items > 0 && <span className="text-xs text-muted-fg"> · {t("{n} kreatif", { n: r.items })}</span>}</td>
              <td className="px-2 py-2">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-28 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-primary" style={{ width: `${share(r.spend, spend)}%` }} /></span>
                  <span className="text-xs tabular-nums">{share(r.spend, spend)}%</span>
                </span>
              </td>
              <td className="px-2 py-2 text-right text-xs tabular-nums">{share(r.orders, orders)}%</td>
              <td className="px-2 py-2 text-right tabular-nums">{fmtRM(r.spend)}</td>
              <td className="px-2 py-2 text-right font-semibold tabular-nums">{fmtRoi(roiOf(r))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Daily trend: one measure per chart, one axis each (never two y-scales) ──
 * "Belanja & Hasil" = two RM lines on one RM axis; "Pesanan" = daily order columns; "ROI" = the daily ROI line
 * (gaps on days with no spend) with the campaign's ROI target as a dashed reference. */

const SPEND_C = "#2563eb";
const GMV_C = "#d97706";
const ORD_C = "#0d9488";
const ROI_C = "#7c3aed";

type TrendMetric = "money" | "orders" | "roi";
type TrendRow = Sum & { d: string };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/** The trend chart with its measure switch (Belanja & Hasil · Pesanan · ROI). */
function TrendChart({ rows, small = false, target = null }: { rows: TrendRow[]; small?: boolean; target?: number | null }) {
  const t = useT();
  const [m, setM] = useState<TrendMetric>("money");
  const opts: { k: TrendMetric; label: string }[] = [
    { k: "money", label: t("Belanja & Hasil") }, { k: "orders", label: t("Pesanan") }, { k: "roi", label: "ROI" },
  ];
  return (
    <div>
      <div className="mb-1.5 inline-flex rounded-lg border border-line bg-white p-0.5 text-xs" role="tablist" aria-label={t("Ukuran carta")}>
        {opts.map((o) => (
          <button key={o.k} type="button" role="tab" aria-selected={m === o.k} onClick={() => setM(o.k)}
            className={`rounded-md px-2.5 py-1 font-semibold ${m === o.k ? "bg-primary text-white" : "text-muted-fg hover:text-ink"}`}>
            {o.label}
          </button>
        ))}
      </div>
      <TrendPlot rows={rows} small={small} metric={m} target={target} />
    </div>
  );
}

function TrendPlot({ rows, small, metric, target }: { rows: TrendRow[]; small: boolean; metric: TrendMetric; target: number | null }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hi, setHi] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = small ? 140 : 210;
  const pad = { l: 56, r: 12, t: 12, b: 26 };
  const iw = w - pad.l - pad.r, ih = H - pad.t - pad.b;

  // The series of this measure (null = no value that day, e.g. ROI with no spend).
  const series: { key: string; label: string; color: string; val: (r: TrendRow) => number | null }[] =
    metric === "money"
      ? [{ key: "spend", label: `${t("Belanja")} (RM)`, color: SPEND_C, val: (r) => r.spend }, { key: "gmv", label: `${t("Hasil")} (RM)`, color: GMV_C, val: (r) => r.gmv }]
      : metric === "orders"
        ? [{ key: "orders", label: t("Pesanan"), color: ORD_C, val: (r) => r.orders }]
        : [{ key: "roi", label: "ROI", color: ROI_C, val: (r) => roiOf(r) }];
  const vals = rows.flatMap((r) => series.map((s) => s.val(r) ?? 0));
  const tgt = metric === "roi" && target != null && target > 0 ? target : null;
  const max = niceMax(Math.max(...vals, tgt ?? 0, metric === "orders" ? 4 : 0, 0));
  const slot = rows.length ? iw / rows.length : iw;
  const x = (i: number) => (metric === "orders"
    ? pad.l + slot * (i + 0.5)
    : pad.l + (rows.length === 1 ? iw / 2 : (i / (rows.length - 1)) * iw));
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const path = (val: (r: TrendRow) => number | null) => {
    let d = "";
    let pen = false;
    rows.forEach((r, i) => {
      const v = val(r);
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const tickTxt = (v: number) => (metric === "roi"
    ? (max <= 5 ? v.toFixed(1) : String(Math.round(v)))
    : v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(Math.round(v)));
  const xs = rows.length <= 2 ? rows.map((_, i) => i) : [0, Math.floor((rows.length - 1) / 2), rows.length - 1];
  function move(e: React.MouseEvent<SVGSVGElement>) {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0;
    rows.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    setHi(best);
  }
  const h = hi != null ? rows[hi] : null;
  const barW = Math.max(2, Math.min(28, slot - 2));
  const aria = metric === "money" ? t("Trend harian belanja dan hasil") : metric === "orders" ? t("Pesanan harian") : t("ROI harian");
  return (
    <div ref={box} className="relative">
      <div className="mb-1 flex flex-wrap items-center gap-4 text-xs text-ink">
        {series.length > 1 && series.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: s.color }} />{s.label}</span>
        ))}
        {series.length === 1 && <span className="font-semibold">{metric === "orders" ? t("Pesanan sehari") : t("ROI sehari (hasil ÷ belanja)")}</span>}
        {tgt != null && (
          <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-slate-500" />{t("ROI target {v}", { v: fmtRoi(tgt) })}</span>
        )}
      </div>
      <svg width={w} height={H} role="img" aria-label={aria} onMouseMove={move} onClick={move} onMouseLeave={() => setHi(null)} className="block">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} stroke="currentColor" className="text-slate-200" strokeWidth={1} />
            <text x={pad.l - 6} y={y(v) + 3} textAnchor="end" className="fill-slate-500 text-[10px] tabular-nums">{tickTxt(v)}</text>
          </g>
        ))}
        {xs.map((i) => (
          <text key={i} x={x(i)} y={H - 8}
            textAnchor={metric !== "orders" && i === 0 && rows.length > 1 ? "start" : metric !== "orders" && i === rows.length - 1 && rows.length > 1 ? "end" : "middle"}
            className="fill-slate-500 text-[10px] tabular-nums">{dm(rows[i].d)}</text>
        ))}
        {h && metric !== "orders" && <line x1={x(hi!)} x2={x(hi!)} y1={pad.t} y2={pad.t + ih} stroke="currentColor" className="text-slate-300" strokeWidth={1} />}
        {tgt != null && <line x1={pad.l} x2={w - pad.r} y1={y(tgt)} y2={y(tgt)} stroke="#64748b" strokeWidth={1.5} strokeDasharray="5 4" />}
        {metric === "orders"
          ? rows.map((r, i) => {
              const top = y(r.orders);
              const bh = pad.t + ih - top;
              if (bh <= 0) return null;
              const rad = Math.min(4, bh, barW / 2);
              const x0 = x(i) - barW / 2;
              // Rounded top, square base on the axis.
              const d = `M${x0},${pad.t + ih}V${top + rad}Q${x0},${top} ${x0 + rad},${top}H${x0 + barW - rad}Q${x0 + barW},${top} ${x0 + barW},${top + rad}V${pad.t + ih}Z`;
              return <path key={r.d} d={d} fill={ORD_C} opacity={hi == null || hi === i ? 1 : 0.55} />;
            })
          : series.map((s) => <path key={s.key} d={path(s.val)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />)}
        {metric !== "orders" && series.map((s) => rows.map((r, i) => {
          const v = s.val(r);
          // A lone point (one day, or a day between gaps) still shows as a dot.
          const lone = v != null && (rows.length === 1 || ((i === 0 || s.val(rows[i - 1]) == null) && (i === rows.length - 1 || s.val(rows[i + 1]) == null)));
          return lone ? <circle key={`${s.key}${r.d}`} cx={x(i)} cy={y(v!)} r={4} fill={s.color} /> : null;
        }))}
        {h && metric !== "orders" && series.map((s) => {
          const v = s.val(h);
          return v == null ? null : <circle key={s.key} cx={x(hi!)} cy={y(v)} r={4.5} fill={s.color} stroke="white" strokeWidth={2} />;
        })}
      </svg>
      {h && (
        <div className="pointer-events-none absolute top-6 z-10 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg"
          style={{ left: Math.min(Math.max(x(hi!) - 70, 0), w - 150) }}>
          <p className="font-semibold">{dm(h.d)}</p>
          <p className="tabular-nums">{t("Belanja")}: {fmtRM(h.spend)}</p>
          <p className="tabular-nums">{t("Hasil")}: {fmtRM(h.gmv)}</p>
          <p className="tabular-nums">{t("Pesanan")}: {fmtNum(h.orders)} · ROI {fmtRoi(roiOf(h))}</p>
        </div>
      )}
    </div>
  );
}
