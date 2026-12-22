"use client";

import { useContext, useState, type ReactNode } from "react";
import { Wallet, TrendingUp, Gauge, ShoppingBag, Eye, Layers, Search, Megaphone, Store, PackageSearch, AlertTriangle } from "lucide-react";
import { fmtDate, fmtNum, fmtRM } from "@/lib/format";
import { Help, type HelpKey } from "./help";
import type { GrowthRadar } from "@/lib/growthRadar";
import { useT } from "@/lib/lang";
import {
  type Base, type Col, type CutData, type Prev, type TimeWin, Approx, CutWarn, DataTable, Frame, Kpi, dataFromOf, KpiRow, Loading, Note, SpendGmvChart, dayLabel, daysIn,
  TtamOn, fmtRoas, hourInWindow, roas, sum, useBrandName, useJson, useRange, useWindow,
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
            {byHour && <CutWarn data={hres.data as CutData} />}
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
/** view=campaigns totals over ALL rows of the range; "_all" includes the empty campaign-days. */
type CampTotals = {
  spend: number; gmv: number; orders: number; views: number; views_all: number;
  campaigns: number; campaigns_all: number; rows_full: number; rows_all: number;
};

export function SalesCampaignTab({ type, goTab }: { type: "LIVE" | "PRODUCT"; goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: CampRow[]; prev: Prev; totals?: CampTotals; cap?: number }>(`/api/brand/stats?view=campaigns&type=${type}&from=${from}&to=${to}`);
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
        // Server totals over every row of the range (the list is capped at d.cap rows, non-empty first).
        const tot = byHour ? null : d.totals ?? null;
        const listFull = raw.filter((r) => !isEmpty(r)).length;
        const empties = tot ? tot.rows_all - tot.rows_full : raw.length - listFull;
        const all = showEmpty ? raw : raw.filter((r) => !isEmpty(r));
        const needle = q.trim().toLowerCase();
        const rows = needle
          ? all.filter((r) => `${r.campaign_name} ${r.campaign_id} ${r.tt_account_name ?? ""}`.toLowerCase().includes(needle))
          : all;
        // A search filters the list (all non-empty rows are in it); otherwise the figures are the server's.
        const useTot = !!tot && !needle;
        const spend = useTot ? tot!.spend : sum(rows, (r) => r.cost);
        const gmv = useTot ? tot!.gmv : sum(rows, (r) => r.gmv);
        const orders = useTot ? tot!.orders : sum(rows, (r) => r.orders);
        const camps = useTot ? (showEmpty ? tot!.campaigns_all : tot!.campaigns) : new Set(rows.map((r) => r.campaign_id)).size;
        const views = useTot ? (showEmpty ? tot!.views_all : tot!.views) : sum(rows, (r) => r.live_views);
        const shown = showEmpty ? raw.length : listFull, inRange = tot ? (showEmpty ? tot.rows_all : tot.rows_full) : shown;
        return (
          <>
            {byHour && <CutWarn data={hres.data as CutData} />}
            <KpiRow spend={spend} gmv={gmv} orders={orders}
              prev={needle || byHour ? null : d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Kempen"), value: fmtNum(camps) }]} />
            <label className="glass flex max-w-md items-center gap-2 rounded-xl px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />
              <input className="w-full bg-transparent text-sm outline-none" placeholder={live ? t("Cari kempen / akaun TikTok…") : t("Cari kempen…")}
                value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("Cari kempen")} />
            </label>
            <EmptyToggle n={empties} on={showEmpty} set={setShowEmpty} />
            <DataTable title={t("Sales · {type} Campaign — ikut kempen & hari", { type: live ? "LIVE" : "Product" })} rows={rows} cols={cols}
              subtitle={shown < inRange
                ? t("{a} baris teratas daripada {b} dipaparkan; jumlah dikira dari semua baris.", { a: fmtNum(shown), b: fmtNum(inRange) })
                : undefined}
              csvNote
              totals={useTot ? { cost: spend, orders, cpo: cpo(spend, orders), gmv, roi: roas(gmv, spend), views } : undefined}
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
    <Frame res={res} from={from} to={to} goTab={goTab} src="creative" shop={() => <ShopCardSection goTab={goTab} />}>
      {(d) => {
        const raw = d.rows ?? [];
        const empties = raw.filter(isEmpty).length;
        const rows = showEmpty ? raw : raw.filter((r) => !isEmpty(r));
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.cost)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.orders)} prev={d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Produk"), value: fmtNum(new Set(rows.map((r) => r.item_group_id)).size) }]} />
            <SpendGmvChart title={t("Product Card — Spend & GMV harian (RM)")}
              periods={dailyPeriods(rows, from, to, dataFromOf(d, "creative"), (r) => r.cost, (r) => r.gmv)} />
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
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <><ShopOverallSection goTab={goTab} /><GrowthRadarCard /></>}>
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
            <GmvVsShopPanel from={from} to={to} />
            <GrowthRadarCard />
          </>
        );
      }}
    </Frame>
  );
}

type GsProduct = {
  product_id: string; name: string | null; image_url: string | null; spend: number; gmv_max: number; max_orders: number;
  shop_gmv: number | null; shop_orders: number | null;
};
type GsFlag = {
  campaign_id: string; campaign_name: string | null; tt_account_name: string | null; type: string;
  spend: number; gmv: number; roi: number; target: number;
};
/** view=gmvshop totals over EVERY product of the range (the list is the top `cap` by GMV Max). */
type GsTotals = {
  products: number; spend: number; gmv_max: number; max_orders: number; shop_gmv: number | null; shop_orders: number | null;
};
type GsPayload = Base & {
  products?: GsProduct[]; totals?: GsTotals; cap?: number;
  flags?: GsFlag[]; shop_linked?: boolean; shop_to?: string | null; flag_min_spend?: number;
};

/**
 * M5 — GMV Max (sales TikTok credits to the ads) next to Shop Analytics GMV (every sale) per product.
 * They count a sale differently, so they sit side by side and are NEVER added together. Campaigns whose
 * ROI runs > 120% of target are flagged: the 1-day attribution has likely caught organic/affiliate sales.
 */
function GmvVsShopPanel({ from, to }: { from: string; to: string }) {
  const t = useT();
  const { data } = useJson<GsPayload>(`/api/brand/stats?view=gmvshop&from=${from}&to=${to}`);
  const [moreFlags, setMoreFlags] = useState(false);
  const products = data?.products ?? [];
  const flags = data?.flags ?? [];
  if (!data || (!products.length && !flags.length)) return null;
  const linked = !!data.shop_linked;
  const lag = linked && data.shop_to && data.shop_to < to ? data.shop_to : null;
  // KPIs, the product count and the table total row are over every product; the list is the top by GMV Max.
  const tot = data.totals ?? null;
  const nAll = tot ? tot.products : products.length;
  const maxAll = tot ? tot.gmv_max : sum(products, (r) => r.gmv_max);
  const shopAll = tot ? (tot.shop_gmv ?? 0) : sum(products, (r) => r.shop_gmv);
  const over = (r: GsProduct) => linked && r.shop_gmv != null && r.gmv_max > r.shop_gmv + 0.005;
  const overText = t("GMV Max lebih tinggi daripada GMV kedai — atribusi iklan mengira jualan secara berbeza.");
  const cols: Col<GsProduct>[] = [
    { key: "name", label: t("Produk"), get: (r) => r.name ?? r.product_id, render: (r) => (
      <span className="flex min-w-0 max-w-[170px] items-center gap-2 sm:max-w-[260px]">
        {r.image_url
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={r.image_url} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" loading="lazy" />
          : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted"><PackageSearch className="h-4 w-4 text-muted-fg" aria-hidden="true" /></span>}
        <span className="min-w-0">
          <span className="pv block truncate font-semibold text-ink" title={r.name ?? ""}>{r.name || r.product_id}</span>
          <span className="block font-mono text-xs text-muted-fg">{r.product_id}</span>
        </span>
      </span>
    ) },
    { key: "max", label: t("GMV Max (iklan)"), get: (r) => r.gmv_max, fmt: "rm", right: true, total: true, className: "font-semibold",
      hint: t("Jualan yang TikTok kaitkan dengan iklan Product GMV Max (gross revenue, atribusi)."),
      render: (r) => over(r)
        ? <span className="text-amber-700" title={overText}>{fmtRM(r.gmv_max)} <span aria-hidden="true">▲</span><span className="sr-only">{overText}</span></span>
        : fmtRM(r.gmv_max) },
    ...(linked ? [{ key: "shop", label: t("GMV kedai"), get: (r: GsProduct) => r.shop_gmv, fmt: "rm" as const, right: true, total: true,
      className: "font-semibold", hint: t("Semua jualan produk ini dalam Seller Center — iklan, LIVE, organik dan affiliate.") }] : []),
    { key: "mo", label: t("Pesanan iklan"), get: (r) => r.max_orders, fmt: "num", right: true, total: true },
    ...(linked ? [{ key: "so", label: t("Pesanan kedai"), get: (r: GsProduct) => r.shop_orders, fmt: "num" as const, right: true, total: true }] : []),
    { key: "spend", label: "Spend", get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "roas", label: t("ROAS iklan"), get: (r) => roas(r.gmv_max, r.spend), fmt: "roas", right: true,
      total: (rows) => fmtRoas(roas(sum(rows, (r) => r.gmv_max), sum(rows, (r) => r.spend))) },
  ];
  const shown = moreFlags ? flags : flags.slice(0, 3);
  return (
    <section className="space-y-3" aria-label={t("GMV Max vs kedai — ikut produk")}>
      <div>
        <h2 className="pt-1 text-sm font-extrabold text-ink">{t("GMV Max vs kedai — ikut produk")}</h2>
        <p className="text-xs text-muted-fg">{t("Dua sumber, dua cara kira. Baca sebelah-menyebelah — jangan dicampur.")}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi Icon={Megaphone} label={t("GMV Max (atribusi iklan)")} value={fmtRM(maxAll)}
          sub={t("{n} produk · kempen Product", { n: nAll })} />
        {/* Shop Analytics GMV is the shop's own MYR — never converted, so no "≈". */}
        <Approx.Provider value={null}>
          <Kpi Icon={Store} label={t("GMV kedai (Shop Analytics)")} value={linked ? fmtRM(shopAll) : "—"}
            sub={linked ? t("Produk yang sama · semua saluran") : t("Kedai belum disambung")} />
        </Approx.Provider>
      </div>
      {flags.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950" role="note">
          <p className="flex items-start gap-2 font-semibold">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            <span>{t("ROI luar biasa — mungkin termasuk jualan organik/affiliate (atribusi 1 hari)")}</span>
          </p>
          <p className="text-xs">
            {t("{n} kempen dengan ROI lebih 120% daripada sasaran (spend sekurang-kurangnya RM{m}). Semak GMV kedai sebelum naikkan bajet.",
              { n: flags.length, m: data.flag_min_spend ?? 20 })}
          </p>
          <ul className="space-y-2">
            {shown.map((f) => (
              <li key={f.campaign_id} className="rounded-xl border border-amber-200 bg-white/70 px-3 py-2 text-sm">
                <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <b className="tabular-nums text-amber-800">ROI {f.roi.toFixed(2)}</b>
                  <span className="tabular-nums text-ink">{t("sasaran {x} · {p}% daripada sasaran", { x: f.target.toFixed(2), p: Math.round((f.roi / f.target) * 100) })}</span>
                </p>
                <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
                  <span className="pv break-words font-semibold text-ink">{f.campaign_name || f.campaign_id}</span>
                  <span className="text-xs text-muted-fg">{f.type === "PRODUCT" ? "Product" : "LIVE"} · Spend {fmtRM(f.spend)} · GMV {fmtRM(f.gmv)}</span>
                </p>
              </li>
            ))}
          </ul>
          {!moreFlags && flags.length > 3 && (
            <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setMoreFlags(true)}>{t("Tunjuk {n} lagi", { n: flags.length - 3 })}</button>
          )}
        </div>
      )}
      {products.length > 0 && (
        <DataTable title={t("Ikut produk — GMV Max dan GMV kedai")} rows={products} cols={cols} csvName={`gmvmax-vs-kedai-${from}_${to}.csv`}
          subtitle={nAll > products.length
            ? t("{a} teratas (ikut GMV Max) daripada {b} produk; jumlah dikira dari semua produk.", { a: products.length, b: nAll })
            : undefined}
          csvNote
          totals={tot ? {
            max: tot.gmv_max, shop: tot.shop_gmv, mo: tot.max_orders, so: tot.shop_orders, spend: tot.spend,
            roas: roas(tot.gmv_max, tot.spend),
          } : undefined}
          minWidth={linked ? 900 : 700} rowKey={(r) => r.product_id} />
      )}
      <Note>
        {t("GMV Max = jualan yang TikTok kaitkan dengan iklan Product GMV Max (atribusi, ikut harga sebelum diskaun). GMV kedai = semua jualan produk itu dalam Seller Center (iklan, LIVE, organik dan affiliate). Cara kira berbeza, jadi dua angka ini tidak boleh dicampur. Kempen LIVE tidak dipecahkan ikut produk.")}
        {" "}{t("Angka GMV Max berwarna jingga dengan ▲ = lebih tinggi daripada GMV kedai.")}
        {lag && <>{" "}{t("Data produk kedai sehingga {d} (TikTok kemas kini T+1).", { d: dayLabel(lag) })}</>}
      </Note>
    </section>
  );
}

/** One radar number: value, whether it meets TikTok's condition (red) or not (green), and the limit. */
function RadarTile({ Icon, label, term, value, bad, state, sub, help }: {
  Icon: any; label: string; term?: string; value: string; bad: boolean | null; state: string | null; sub: ReactNode; help?: HelpKey;
}) {
  return (
    <div className="glass min-w-0 rounded-2xl p-4">
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs font-semibold uppercase tracking-wide text-muted-fg">
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>{label}</span>
        {term && <span className="font-normal normal-case tracking-normal">({term})</span>}
        {help && <Help k={help} />}
      </p>
      <p className="mt-1 break-words text-lg font-extrabold tabular-nums text-ink xl:text-xl">{value}</p>
      {state && <p className={`text-xs font-semibold ${bad == null ? "text-amber-800" : bad ? "text-red-700" : "text-emerald-700"}`}>{state}</p>}
      <p className="text-xs text-muted-fg">{sub}</p>
    </div>
  );
}

/**
 * M7 — Growth Reinvestment radar: the two numbers TikTok uses to auto-enrol a shop (30-day average
 * daily GMV vs USD 250, ad take rate vs 5%), days on which TikTok paused 2+ of the brand's GMV Max
 * campaigns, and how to opt out. Always "kemungkinan": there is no API flag for enrolment.
 */
function GrowthRadarCard() {
  const t = useT();
  const { data: r } = useJson<GrowthRadar>("/api/brand/growth-radar");
  if (!r || (!r.shop_linked && !r.ads_ready)) return null;
  const pct = (n: number) => `${n.toFixed(1)}%`;
  const limit = r.threshold_fixed
    ? t("Had: USD 250 = {rm} (kadar tetap anda)", { rm: fmtRM(r.threshold_rm) })
    : t("Had: USD 250 ≈ {rm} (anggaran — tetapkan kadar USD di Profil untuk angka tepat)", { rm: fmtRM(r.threshold_rm) });
  const open = r.at_risk === true || r.pauses.length > 0;
  return (
    <section className="space-y-3" aria-label={t("Radar Growth Reinvestment")}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="pt-1 text-sm font-extrabold text-ink">{t("Radar Growth Reinvestment")}</h2>
          <p className="text-xs text-muted-fg">{t("30 hari penuh lepas ({f} – {to}) · tidak ikut tarikh di atas", { f: fmtDate(r.from), to: fmtDate(r.to) })}</p>
        </div>
        {r.at_risk === true
          ? <span className="chip bg-red-100 font-semibold text-red-800"><AlertTriangle className="mr-1 h-3.5 w-3.5" aria-hidden="true" />{t("Berisiko auto-enrol pada 15hb ({d})", { d: fmtDate(r.next_enrol) })}</span>
          : r.at_risk === false
            ? <span className="chip bg-emerald-100 font-semibold text-emerald-800">{t("Tidak berisiko")}</span>
            : <span className="chip bg-slate-100 text-slate-700">{t("Belum dapat dinilai")}</span>}
      </div>
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4">
        <RadarTile Icon={Store} label={t("Purata GMV kedai sehari")} value={r.avg_gmv != null ? fmtRM(r.avg_gmv) : "—"}
          bad={r.gmv_over} state={r.gmv_over == null ? null : r.gmv_over ? t("Melebihi had") : t("Bawah had")}
          sub={!r.shop_linked ? t("Kedai belum disambung")
            : <>{limit}{r.shop_days < 30 ? <> · {t("{n} hari data", { n: r.shop_days })}</> : null}</>} />
        <RadarTile Icon={Gauge} label={t("Kadar iklan")} term="take rate" help="take_rate" value={r.take_rate != null ? pct(r.take_rate) : "—"}
          bad={r.take_under}
          state={r.take_under != null ? (r.take_under ? t("Bawah 5%") : t("5% atau lebih"))
            : r.take_rate != null && r.uncounted.length
              ? t("Belum dapat dinilai — tetapkan kadar {c} di Profil → Tukaran Mata Wang", { c: r.uncounted.join(", ") })
              : null}
          sub={!r.ads_ready ? t("Akaun iklan GMV Max belum disambung")
            : r.spend != null && r.shop_gmv != null
              ? t("Spend GMV Max {s} ÷ GMV kedai {g} · had 5% (3% jika kategori utama elektronik)", { s: fmtRM(r.spend), g: fmtRM(r.shop_gmv) })
              : t("Perlu data kedai untuk dikira")} />
      </div>
      {r.uncounted.length > 0 && (
        <Note>{t("Spend akaun iklan {c} tidak dikira (tiada kadar tukaran) — kadar iklan sebenar mungkin lebih tinggi.", { c: r.uncounted.join(", ") })}</Note>
      )}
      {r.pauses.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950" role="note">
          <p className="flex items-start gap-2 font-semibold">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            <span>{t("TikTok menghentikan sementara 2+ kempen GMV Max anda pada hari yang sama — kemungkinan kedai dimasukkan ke program.")}</span>
          </p>
          <ul className="space-y-1 text-sm">
            {r.pauses.map((p) => (
              <li key={p.day} className="rounded-xl border border-amber-200 bg-white/70 px-3 py-2">
                <b className="tabular-nums">{p.day_label}</b> · {t("{n} kempen", { n: p.count })}: <span className="pv break-words">{p.campaigns.join(", ")}</span>
                {p.raw && <span className="block text-xs text-muted-fg">{t("Log TikTok: {r}", { r: p.raw })}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="glass rounded-2xl p-4 text-sm" open={open}>
        <summary className="cursor-pointer font-semibold text-ink">{t("Cara keluar program (opt-out)")}</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-ink">
          <li>{t("Semak e-mel dan notifikasi Seller Center tentang \"Growth Reinvestment Program\".")}</li>
          <li>{t("Hubungi Account Manager TikTok Shop anda, atau hantar tiket di Seller Center (Bantuan → Hubungi kami).")}</li>
          <li>{t("Minta keluar (opt-out) daripada program. TikTok mengambil masa sehingga 15 hari bekerja.")}</li>
          <li>{t("Selepas diluluskan, hidupkan semula kempen GMV Max anda di tab Kempen GMV Max.")}</li>
        </ol>
      </details>
      <Note>
        {t("Peraturan TikTok Shop Malaysia (mulai 15 Sep 2026): kedai dengan purata GMV harian 30 hari melebihi USD 250 dan kadar iklan bawah 5% (3% elektronik) boleh dimasukkan secara automatik pada 15hb; 3–5% GMV dilaburkan semula ke kempen GMV Max automatik dan kempen GMV Max sedia ada dihentikan sementara. TikTok tiada API untuk status program, jadi radar ini hanya kemungkinan, dikira dari data kedai dan akaun iklan yang disambung.")}
      </Note>
    </section>
  );
}

/** Share of GMV by source (plain function — it runs inside a render prop). */
function gmvParts(rows: OverallRow[]) {
  const g = sum(rows, tGmv) || 1;
  const p = (n: number) => Math.round((n / g) * 100);
  return { live: p(sum(rows, (r) => r.live_gmv)), prod: p(sum(rows, (r) => r.prod_gmv)), ttam: p(sum(rows, (r) => r.ttam_gmv)) };
}
