"use client";

import { useContext, useState } from "react";
import { Wallet, TrendingUp, Gauge, ShoppingBag, Eye, Layers, Search } from "lucide-react";
import { fmtNum } from "@/lib/format";
import { useT } from "@/lib/lang";
import {
  type Base, type Col, type Prev, type TimeWin, DataTable, Frame, KpiRow, Loading, Note, SpendGmvChart, dayLabel, daysIn,
  TtamOn, hourInWindow, roas, sum, useBrandName, useJson, useRange, useWindow,
} from "./kit";
import { ShopCardSection, ShopOverallSection, ShopSalesDaily } from "./tabsShop";

const ICONS = { spend: Wallet, gmv: TrendingUp, roas: Gauge, orders: ShoppingBag };
const roasTotal = <T,>(gmv: (r: T) => number, cost: (r: T) => number) => (rows: T[]) => roas(sum(rows, gmv), sum(rows, cost));
const cpo = (cost: number, orders: number) => (orders > 0 ? cost / orders : null);
/** GMV Max LIVE campaigns by hour (/api/brand/stats?view=hourly): the source for a time window. */
type HourRow = { hour: string; campaign_id: string; campaign_name: string | null; tt_account_name: string | null; cost: number; gmv: number; orders: number; views: number };
const hourUrl = (from: string, to: string) => `/api/brand/stats?view=hourly&from=${from}&to=${to}`;
/** Hours that overlap the window, per day. */
function hourDays(rows: HourRow[], win: TimeWin): SalesDay[] {
  const m = new Map<string, SalesDay & { ids: Set<string> }>();
  for (const r of rows) {
    if (!hourInWindow(win, r.hour)) continue;
    const date = r.hour.slice(0, 10);
    const a = m.get(date) ?? { date, campaigns: 0, cost: 0, net_cost: null, net_n: 0, gmv: 0, orders: 0, live_views: 0, budget: 0, ids: new Set<string>() };
    a.cost += r.cost; a.gmv += r.gmv; a.orders += r.orders; a.live_views = (a.live_views ?? 0) + r.views; a.ids.add(r.campaign_id);
    a.campaigns = a.ids.size;
    m.set(date, a);
  }
  return [...m.values()].sort((a, b) => b.date.localeCompare(a.date));
}
/** Hours that overlap the window, per campaign × day. */
function hourCamps(rows: HourRow[], win: TimeWin): CampRow[] {
  const m = new Map<string, CampRow>();
  for (const r of rows) {
    if (!hourInWindow(win, r.hour)) continue;
    const date = r.hour.slice(0, 10), k = `${r.campaign_id}:${date}`;
    const a = m.get(k) ?? {
      date, advertiser_id: "", advertiser_name: "", campaign_id: r.campaign_id, campaign_name: r.campaign_name, operation_status: null,
      tt_account_name: r.tt_account_name, bid_type: null, roas_bid: null, budget: 0, cost: 0, net_cost: null, gmv: 0, orders: 0, roi: 0, live_views: 0,
    };
    a.cost += r.cost; a.gmv += r.gmv; a.orders += r.orders; a.live_views = (a.live_views ?? 0) + r.views;
    m.set(k, a);
  }
  return [...m.values()].sort((a, b) => b.date.localeCompare(a.date) || b.cost - a.cost);
}

/** A campaign-day with no cost, no gross and no orders (TikTok lists every campaign every day). */
const isEmpty = (r: { cost: number; gmv: number; orders: number }) => !(r.cost > 0) && !(r.gmv > 0) && !(r.orders > 0);

/** "Tunjuk kempen kosong (n)" — off by default, like the marketer's import (real rows only). */
function EmptyToggle({ n, on, set }: { n: number; on: boolean; set: (v: boolean) => void }) {
  const t = useT();
  if (n === 0) return null;
  return (
    <label className="flex items-center gap-2 text-xs text-ink">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      {t("Tunjuk kempen kosong ({n})", { n })}
    </label>
  );
}

/** Chart periods for every day of the range from the first synced day on. */
function dailyPeriods<T extends { date: string }>(rows: T[], from: string, to: string, dataFrom: string | null | undefined,
  spend: (r: T) => number, gmv: (r: T) => number) {
  const by = new Map<string, { spend: number; gmv: number }>();
  for (const r of rows) {
    const a = by.get(r.date) ?? { spend: 0, gmv: 0 };
    a.spend += spend(r); a.gmv += gmv(r);
    by.set(r.date, a);
  }
  const start = dataFrom && dataFrom > from ? dataFrom : from;
  return daysIn(start, to).map((d) => ({ key: d, label: dayLabel(d), spend: by.get(d)?.spend ?? 0, gmv: by.get(d)?.gmv ?? 0 }));
}

/* ── Sales · LIVE / Sales · Product (per day) ─────────────────────── */

type SalesDay = {
  date: string; campaigns: number; cost: number; net_cost: number | null; net_n: number; gmv: number;
  orders: number; live_views: number | null; budget: number;
};

export function SalesDailyTab({ type, goTab }: { type: "LIVE" | "PRODUCT"; goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: SalesDay[]; prev: Prev }>(`/api/brand/stats?view=sales&type=${type}&from=${from}&to=${to}`);
  const live = type === "LIVE";
  const { win } = useWindow();
  const byHour = live && win.on;
  const hres = useJson<Base & { rows: HourRow[] }>(byHour ? hourUrl(from, to) : null);
  const brand = useBrandName();
  // Marketer columns: No, Brand, Date, Cost, SKU Orders, Cost / Order, Gross Revenue, ROI (+ LIVE Views).
  const cols: Col<SalesDay>[] = [
    { key: "no", label: "No", get: () => null, fmt: "no" },
    { key: "brand", label: "Brand", get: () => brand || "—", className: "pv whitespace-nowrap" },
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "cost", label: "Cost", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "orders", label: "SKU Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "cpo", label: "Cost / Order", get: (r) => cpo(r.cost, r.orders), fmt: "rm", right: true,
      total: (rows) => cpo(sum(rows, (r) => r.cost), sum(rows, (r) => r.orders)) },
    { key: "gmv", label: "Gross Revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "roi", label: "ROI", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
    ...(live ? [{ key: "views", label: "LIVE Views", get: (r: SalesDay) => r.live_views, fmt: "num" as const, right: true, total: true }] : []),
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <ShopSalesDaily kind={type} goTab={goTab} />}>
      {(d) => {
        if (byHour && !hres.data) return <Loading />;
        const rows = byHour ? hourDays(hres.data?.rows ?? [], win) : d.rows ?? [];
        const spend = sum(rows, (r) => r.cost), gmv = sum(rows, (r) => r.gmv), orders = sum(rows, (r) => r.orders);
        return (
          <>
            <KpiRow spend={spend} gmv={gmv} orders={orders} prev={byHour ? null : d.prev} icons={ICONS}
              extra={live ? [{ Icon: Eye, label: "LIVE views", value: fmtNum(sum(rows, (r) => r.live_views)) }] : [{ Icon: Layers, label: t("Hari berdata"), value: fmtNum(rows.length) }]} />
            <SpendGmvChart title={t("Spend & GMV harian — {type} GMV Max (RM)", { type: live ? "LIVE" : "Product" })}
              periods={dailyPeriods(rows, from, to, d.data_from, (r) => r.cost, (r) => r.gmv)} />
            <DataTable title={t("Sales · {type} — ikut hari", { type: live ? "LIVE" : "Product" })} rows={rows} cols={cols}
              csvName={`sales-${live ? "live" : "product"}-${from}_${to}.csv`} minWidth={live ? 960 : 860}
              rowKey={(r) => r.date} />
            <Note>
              {t("Sumber: TikTok GMV Max report, peringkat kempen ({type}) per hari. ROI = Gross Revenue ÷ Cost; Cost / Order = Cost ÷ SKU Orders.", { type: live ? "LIVE" : "PRODUCT" })}
              {live ? "" : " " + t("Angka Product tidak termasuk pesanan dari LIVE (definisi TikTok).")}
              {byHour && " " + t("Slot masa: angka dari laporan GMV Max LIVE ikut jam (setiap jam yang bertindih dengan slot); data ikut jam disimpan untuk 30 hari terakhir.")}
            </Note>
          </>
        );
      }}
    </Frame>
  );
}

/* ── Sales · LIVE Campaign / Product Campaign ─────────────────────── */

type CampRow = {
  date: string; advertiser_id: string; advertiser_name: string; campaign_id: string; campaign_name: string | null;
  operation_status: string | null; tt_account_name: string | null; bid_type: string | null; roas_bid: number | null;
  budget: number; cost: number; net_cost: number | null; gmv: number; orders: number; roi: number; live_views: number | null;
};

export function SalesCampaignTab({ type, goTab }: { type: "LIVE" | "PRODUCT"; goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: CampRow[]; prev: Prev }>(`/api/brand/stats?view=campaigns&type=${type}&from=${from}&to=${to}`);
  const [q, setQ] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const live = type === "LIVE";
  const { win } = useWindow();
  const byHour = live && win.on;
  const hres = useJson<Base & { rows: HourRow[] }>(byHour ? hourUrl(from, to) : null);
  const brand = useBrandName();
  // Marketer columns: No, Brand, Date, Campaign, Cost, SKU Orders, Cost / Order, Gross Revenue, ROI (+ LIVE Views).
  const cols: Col<CampRow>[] = [
    { key: "no", label: "No", get: () => null, fmt: "no" },
    { key: "brand", label: "Brand", get: () => brand || "—", className: "pv whitespace-nowrap" },
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "campaign", label: "Campaign", get: (r) => r.campaign_name || r.campaign_id,
      render: (r) => (
        <div className="max-w-[280px]">
          <p className="pv truncate font-semibold text-ink" title={r.campaign_name ?? ""}>{r.campaign_name || "—"}</p>
          <p className="truncate font-mono text-xs text-muted-fg" title={r.advertiser_name}>
            {r.campaign_id}{live && r.tt_account_name ? <> · <span className="pv">@{r.tt_account_name}</span></> : ""}
          </p>
        </div>
      ) },
    { key: "cost", label: "Cost", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "orders", label: "SKU Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "cpo", label: "Cost / Order", get: (r) => cpo(r.cost, r.orders), fmt: "rm", right: true,
      total: (rows) => cpo(sum(rows, (r) => r.cost), sum(rows, (r) => r.orders)) },
    { key: "gmv", label: "Gross Revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "roi", label: "ROI", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
    ...(live ? [{ key: "views", label: "LIVE Views", get: (r: CampRow) => r.live_views, fmt: "num" as const, right: true, total: true }] : []),
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab}>
      {(d) => {
        if (byHour && !hres.data) return <Loading />;
        const raw = byHour ? hourCamps(hres.data?.rows ?? [], win) : d.rows ?? [];
        const empties = raw.filter(isEmpty).length;
        const all = showEmpty ? raw : raw.filter((r) => !isEmpty(r));
        const needle = q.trim().toLowerCase();
        const rows = needle
          ? all.filter((r) => `${r.campaign_name} ${r.campaign_id} ${r.tt_account_name ?? ""}`.toLowerCase().includes(needle))
          : all;
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.cost)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.orders)}
              prev={needle || byHour ? null : d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Kempen"), value: fmtNum(new Set(rows.map((r) => r.campaign_id)).size) }]} />
            <label className="glass flex max-w-md items-center gap-2 rounded-xl px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />
              <input className="w-full bg-transparent text-sm outline-none" placeholder={live ? t("Cari kempen / akaun TikTok…") : t("Cari kempen…")}
                value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("Cari kempen")} />
            </label>
            <EmptyToggle n={empties} on={showEmpty} set={setShowEmpty} />
            <DataTable title={t("Sales · {type} Campaign — ikut kempen & hari", { type: live ? "LIVE" : "Product" })} rows={rows} cols={cols}
              csvName={`sales-${live ? "live" : "product"}-campaign-${from}_${to}.csv`} minWidth={live ? 1120 : 1020}
              rowKey={(r) => `${r.advertiser_id}:${r.campaign_id}:${r.date}`} />
            <Note>
              {t("Sumber: TikTok GMV Max report, peringkat kempen per hari. ROI = Gross Revenue ÷ Cost; Cost / Order = Cost ÷ SKU Orders.")}
              {byHour && " " + t("Slot masa: angka dari laporan GMV Max LIVE ikut jam (setiap jam yang bertindih dengan slot); data ikut jam disimpan untuk 30 hari terakhir.")}
            </Note>
          </>
        );
      }}
    </Frame>
  );
}

/* ── Product Card ─────────────────────────────────────────────────── */

type CardRow = {
  date: string; campaign_id: string; campaign_name: string | null; item_group_id: string; product_name: string | null;
  cost: number; orders: number; gmv: number; roi: number;
};

export function ProductCardTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: CardRow[]; prev: Prev }>(`/api/brand/stats?view=card&from=${from}&to=${to}`);
  const brand = useBrandName();
  const [showEmpty, setShowEmpty] = useState(false);
  // Marketer columns: No, Brand, Date, Campaign Name, Campaign ID, Product ID, Cost, SKU Order, Cost / Order, Gross Revenue, ROI.
  const cols: Col<CardRow>[] = [
    { key: "no", label: "No", get: () => null, fmt: "no" },
    { key: "brand", label: "Brand", get: () => brand || "—", className: "pv whitespace-nowrap" },
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "campaign", label: "Campaign Name", get: (r) => r.campaign_name, className: "pv max-w-[240px] truncate font-semibold text-ink" },
    { key: "cid", label: "Campaign ID", get: (r) => r.campaign_id, className: "font-mono text-xs" },
    { key: "pid", label: "Product ID", get: (r) => r.item_group_id,
      render: (r) => (
        <span className="block max-w-[220px]">
          <span className="block font-mono text-xs">{r.item_group_id}</span>
          {r.product_name && <span className="pv block truncate text-xs text-muted-fg" title={r.product_name}>{r.product_name}</span>}
        </span>
      ) },
    { key: "cost", label: "Cost", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "orders", label: "SKU Order", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "cpo", label: "Cost / Order", get: (r) => cpo(r.cost, r.orders), fmt: "rm", right: true,
      total: (rows) => cpo(sum(rows, (r) => r.cost), sum(rows, (r) => r.orders)) },
    { key: "gmv", label: "Gross Revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roi", label: "ROI", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <ShopCardSection goTab={goTab} />}>
      {(d) => {
        const raw = d.rows ?? [];
        const empties = raw.filter(isEmpty).length;
        const rows = showEmpty ? raw : raw.filter((r) => !isEmpty(r));
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.cost)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.orders)} prev={d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Produk"), value: fmtNum(new Set(rows.map((r) => r.item_group_id)).size) }]} />
            <SpendGmvChart title={t("Product Card — Spend & GMV harian (RM)")}
              periods={dailyPeriods(rows, from, to, d.data_from, (r) => r.cost, (r) => r.gmv)} />
            <EmptyToggle n={empties} on={showEmpty} set={setShowEmpty} />
            <DataTable title={t("Product Card — ikut kempen, produk & hari")} rows={rows} cols={cols}
              csvName={`product-card-${from}_${to}.csv`} minWidth={1240}
              rowKey={(r) => `${r.campaign_id}:${r.item_group_id}:${r.date}`} />
            <Note>
              {t("Sumber: TikTok GMV Max report peringkat kreatif — baris dengan item_id = -1 ialah Product Card (ditetapkan oleh TikTok). TikTok hanya memulangkan kreatif yang ada kos pada hari itu.")}
            </Note>
            <ShopCardSection goTab={goTab} />
          </>
        );
      }}
    </Frame>
  );
}

/* ── TTAM (non-GMV-Max auction ads) ───────────────────────────────── */

type TtamRow = { date: string; advertiser_id: string; advertiser_name: string; spend: number; gmv: number; purchases: number };
type TtamDay = { date: string; spend: number; gmv: number };
/** Every ad account's TTAM row of a day → one row per day (newest first). */
function ttamDays(rows: TtamRow[]): TtamDay[] {
  const m = new Map<string, TtamDay>();
  for (const r of rows) {
    const d = m.get(r.date) ?? { date: r.date, spend: 0, gmv: 0 };
    d.spend += r.spend; d.gmv += r.gmv;
    m.set(r.date, d);
  }
  return [...m.values()].sort((a, b) => b.date.localeCompare(a.date));
}

export function TtamTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: TtamRow[]; prev: Prev }>(`/api/brand/stats?view=ttam&from=${from}&to=${to}`);
  const brand = useBrandName();
  // Marketer columns: Date, Brand, TTAM Cost, TTAM Gross Revenue — one row per day (all ad accounts).
  const cols: Col<TtamDay>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "brand", label: "Brand", get: () => brand || "—", className: "pv whitespace-nowrap" },
    { key: "spend", label: "TTAM Cost", get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "gmv", label: "TTAM Gross Revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab}>
      {(d) => {
        const rows = d.rows ?? [];
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.spend)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.purchases)} prev={d.prev} icons={ICONS} />
            <SpendGmvChart title={t("TTAM — Spend & Gross revenue (Shop) harian (RM)")}
              periods={dailyPeriods(rows, from, to, d.data_from, (r) => r.spend, (r) => r.gmv)} />
            <DataTable title={t("TTAM — iklan bukan GMV Max, ikut hari")} rows={ttamDays(rows).filter((r) => r.spend > 0 || r.gmv > 0)} cols={cols}
              csvName={`ttam-${from}_${to}.csv`} minWidth={560} rowKey={(r) => r.date}
              empty={t("Akaun iklan ini tiada kempen TTAM (bukan GMV Max) dalam julat ini.")} />
            <Note>
              {t("Sumber: TikTok /report/integrated/get/ (BASIC, AUCTION_ADVERTISER) — metrik spend, total_onsite_shopping_value (Gross revenue Shop) dan onsite_shopping (Purchases Shop). Menurut dokumentasi TikTok, kempen GMV Max tidak termasuk dalam laporan ini (ia ada di tab Sales).")}
            </Note>
          </>
        );
      }}
    </Frame>
  );
}

/* ── Overall ──────────────────────────────────────────────────────── */

type OverallRow = {
  date: string; live_cost: number; live_gmv: number; live_orders: number; prod_cost: number; prod_gmv: number;
  prod_orders: number; ttam_cost: number; ttam_gmv: number; ttam_orders: number;
};
const tCost = (r: OverallRow) => r.live_cost + r.prod_cost + r.ttam_cost;
const tGmv = (r: OverallRow) => r.live_gmv + r.prod_gmv + r.ttam_gmv;
const tOrd = (r: OverallRow) => r.live_orders + r.prod_orders + r.ttam_orders;

export function OverallTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: OverallRow[]; prev: Prev }>(`/api/brand/stats?view=overall&from=${from}&to=${to}`);
  const brand = useBrandName();
  const ttamOn = useContext(TtamOn);
  const gmCost = (r: OverallRow) => r.live_cost + r.prod_cost, gmGmv = (r: OverallRow) => r.live_gmv + r.prod_gmv;
  const allCols: Col<OverallRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "brand", label: "Brand", get: () => brand || "—", className: "pv whitespace-nowrap" },
    { key: "gs", label: "Overall Spend", get: gmCost, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "gg", label: "Gross Revenue", get: gmGmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "groi", label: "ROI", get: (r) => roas(gmGmv(r), gmCost(r)), fmt: "roas", right: true, total: roasTotal(gmGmv, gmCost) },
    { key: "gord", label: "SKU Orders", get: (r) => r.live_orders + r.prod_orders, fmt: "num", right: true, total: true },
    { key: "lc", label: "LIVE spend", get: (r) => r.live_cost, fmt: "rm", right: true, total: true },
    { key: "lg", label: "LIVE GMV", get: (r) => r.live_gmv, fmt: "rm", right: true, total: true },
    { key: "pc", label: "Product spend", get: (r) => r.prod_cost, fmt: "rm", right: true, total: true },
    { key: "pg", label: "Product GMV", get: (r) => r.prod_gmv, fmt: "rm", right: true, total: true },
    { key: "tc", label: "TTAM spend", get: (r) => r.ttam_cost, fmt: "rm", right: true, total: true },
    { key: "tg", label: "TTAM GMV (Shop)", get: (r) => r.ttam_gmv, fmt: "rm", right: true, total: true },
  ];
  // No TTAM spend in 90 days: the TTAM columns go (they would only ever be RM0).
  const cols = ttamOn ? allCols : allCols.filter((c) => c.key !== "tc" && c.key !== "tg");
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <ShopOverallSection goTab={goTab} />}>
      {(d) => {
        const rows = d.rows ?? [];
        const parts = gmvParts(rows);
        return (
          <>
            <ShopOverallSection goTab={goTab} />
            <h2 className="pt-1 text-sm font-extrabold text-ink">{ttamOn ? t("Iklan — GMV Max + TTAM") : t("Iklan — GMV Max")}</h2>
            <KpiRow spend={sum(rows, tCost)} gmv={sum(rows, tGmv)} orders={sum(rows, tOrd)} prev={d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Pecahan GMV"), value: `${parts.live}% LIVE`, sub: ttamOn ? `${parts.prod}% Product · ${parts.ttam}% TTAM` : `${parts.prod}% Product` }]} />
            <SpendGmvChart title={ttamOn ? t("Overall — Spend & GMV harian (LIVE + Product + TTAM, RM)") : t("Overall — Spend & GMV harian (LIVE + Product, RM)")}
              periods={dailyPeriods(rows, from, to, d.data_from, tCost, tGmv)} />
            <DataTable title={ttamOn ? t("Overall iklan — ikut hari (GMV Max + TTAM)") : t("Overall iklan — ikut hari (GMV Max)")} rows={rows} cols={cols} csvName={`overall-iklan-${from}_${to}.csv`}
              minWidth={ttamOn ? 1320 : 1120} rowKey={(r) => r.date} />
            <Note>
              {ttamOn
                ? t("Overall iklan = LIVE GMV Max + Product GMV Max (kempen, per hari) + TTAM (laporan BASIC) dari TikTok Marketing API. GMV seluruh kedai (termasuk organik) di atas datang dari TikTok Shop Analytics apabila kedai disambung.")
                : t("Overall iklan = LIVE GMV Max + Product GMV Max (kempen, per hari) dari TikTok Marketing API. GMV seluruh kedai (termasuk organik) di atas datang dari TikTok Shop Analytics apabila kedai disambung.")}
            </Note>
          </>
        );
      }}
    </Frame>
  );
}

/** Share of GMV by source (plain function — it runs inside a render prop). */
function gmvParts(rows: OverallRow[]) {
  const g = sum(rows, tGmv) || 1;
  const p = (n: number) => Math.round((n / g) * 100);
  return { live: p(sum(rows, (r) => r.live_gmv)), prod: p(sum(rows, (r) => r.prod_gmv)), ttam: p(sum(rows, (r) => r.ttam_gmv)) };
}
