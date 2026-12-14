"use client";

import { useState } from "react";
import { Wallet, TrendingUp, Gauge, ShoppingBag, Eye, Layers, Search } from "lucide-react";
import { fmtNum } from "@/lib/format";
import { useT } from "@/lib/lang";
import {
  type Base, type Col, type Prev, DataTable, Frame, KpiRow, Note, SpendGmvChart, dayLabel, daysIn,
  roas, sum, useJson, useRange,
} from "./kit";
import { ShopCardSection, ShopOverallSection, ShopSalesDaily } from "./tabsShop";

const ICONS = { spend: Wallet, gmv: TrendingUp, roas: Gauge, orders: ShoppingBag };
const roasTotal = <T,>(gmv: (r: T) => number, cost: (r: T) => number) => (rows: T[]) => roas(sum(rows, gmv), sum(rows, cost));
const cpo = (cost: number, orders: number) => (orders > 0 ? cost / orders : null);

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
  const cols: Col<SalesDay>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "campaigns", label: t("Kempen"), get: (r) => r.campaigns, fmt: "num", right: true },
    { key: "cost", label: "Cost", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "net_cost", label: "Net cost", get: (r) => (r.net_n > 0 ? r.net_cost : null), fmt: "rm", right: true, total: true },
    { key: "gmv", label: "Gross revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roi", label: "ROI", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
    { key: "orders", label: "Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "cpo", label: "Cost / order", get: (r) => cpo(r.cost, r.orders), fmt: "rm", right: true,
      total: (rows) => cpo(sum(rows, (r) => r.cost), sum(rows, (r) => r.orders)) },
    ...(live ? [{ key: "views", label: "LIVE views", get: (r: SalesDay) => r.live_views, fmt: "num" as const, right: true, total: true }] : []),
    { key: "budget", label: t("Bajet (kempen aktif)"), get: (r) => r.budget, fmt: "rm", right: true },
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <ShopSalesDaily kind={type} goTab={goTab} />}>
      {(d) => {
        const rows = d.rows ?? [];
        const spend = sum(rows, (r) => r.cost), gmv = sum(rows, (r) => r.gmv), orders = sum(rows, (r) => r.orders);
        return (
          <>
            <KpiRow spend={spend} gmv={gmv} orders={orders} prev={d.prev} icons={ICONS}
              extra={live ? [{ Icon: Eye, label: "LIVE views", value: fmtNum(sum(rows, (r) => r.live_views)) }] : [{ Icon: Layers, label: t("Hari berdata"), value: fmtNum(rows.length) }]} />
            <SpendGmvChart title={t("Spend & GMV harian — {type} GMV Max (RM)", { type: live ? "LIVE" : "Product" })}
              periods={dailyPeriods(rows, from, to, d.data_from, (r) => r.cost, (r) => r.gmv)} />
            <DataTable title={t("Sales · {type} — ikut hari", { type: live ? "LIVE" : "Product" })} rows={rows} cols={cols}
              csvName={`sales-${live ? "live" : "product"}-${from}_${to}.csv`} minWidth={live ? 980 : 900}
              rowKey={(r) => r.date} />
            <Note>
              {t("Sumber: TikTok GMV Max report, peringkat kempen ({type}) per hari. ROI = Gross revenue ÷ Cost. Net cost (tolak kredit/kupon iklan) boleh lewat sehingga 11 jam — kosong (—) sehingga TikTok mengeluarkannya.", { type: live ? "LIVE" : "PRODUCT" })}
              {live ? "" : " " + t("Angka Product tidak termasuk pesanan dari LIVE (definisi TikTok).")}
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
  const live = type === "LIVE";
  const cols: Col<CampRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "campaign", label: t("Kempen"), get: (r) => r.campaign_name || r.campaign_id,
      render: (r) => (
        <div className="max-w-[260px]">
          <p className="truncate font-semibold text-ink" title={r.campaign_name ?? ""}>{r.campaign_name || "—"}</p>
          <p className="truncate font-mono text-[11px] text-muted-fg">{r.campaign_id}</p>
        </div>
      ) },
    ...(live ? [{ key: "acc", label: t("Akaun TikTok"), get: (r: CampRow) => r.tt_account_name, render: (r: CampRow) => (r.tt_account_name ? `@${r.tt_account_name}` : "—") }] : []),
    { key: "adv", label: t("Akaun iklan"), get: (r) => r.advertiser_name, className: "max-w-[180px] truncate text-xs text-muted-fg" },
    { key: "status", label: "Status", get: (r) => r.operation_status,
      render: (r) => <span className={`chip ${r.operation_status === "ENABLE" ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-fg"}`}>{r.operation_status === "ENABLE" ? "On" : r.operation_status === "DISABLE" ? "Off" : "—"}</span> },
    { key: "target", label: t("Sasaran ROI"), get: (r) => r.roas_bid, fmt: "dec", right: true },
    { key: "budget", label: t("Bajet"), get: (r) => r.budget || null, fmt: "rm", right: true },
    { key: "cost", label: "Cost", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "net", label: "Net cost", get: (r) => r.net_cost, fmt: "rm", right: true, total: true },
    { key: "gmv", label: "Gross revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roi", label: "ROI", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
    { key: "orders", label: "Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "cpo", label: "Cost / order", get: (r) => cpo(r.cost, r.orders), fmt: "rm", right: true },
    ...(live ? [{ key: "views", label: "LIVE views", get: (r: CampRow) => r.live_views, fmt: "num" as const, right: true, total: true }] : []),
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab}>
      {(d) => {
        const all = d.rows ?? [];
        const needle = q.trim().toLowerCase();
        const rows = needle
          ? all.filter((r) => `${r.campaign_name} ${r.campaign_id} ${r.tt_account_name ?? ""}`.toLowerCase().includes(needle))
          : all;
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.cost)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.orders)}
              prev={needle ? null : d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Kempen"), value: fmtNum(new Set(rows.map((r) => r.campaign_id)).size) }]} />
            <label className="glass flex max-w-md items-center gap-2 rounded-xl px-3 py-2">
              <Search className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />
              <input className="w-full bg-transparent text-sm outline-none" placeholder={live ? t("Cari kempen / akaun TikTok…") : t("Cari kempen…")}
                value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("Cari kempen")} />
            </label>
            <DataTable title={t("Sales · {type} Campaign — ikut kempen & hari", { type: live ? "LIVE" : "Product" })} rows={rows} cols={cols}
              csvName={`sales-${live ? "live" : "product"}-campaign-${from}_${to}.csv`} minWidth={live ? 1400 : 1280}
              rowKey={(r) => `${r.advertiser_id}:${r.campaign_id}:${r.date}`} />
            <Note>
              {t("Sumber: TikTok GMV Max report, peringkat kempen per hari — nama, status on/off, sasaran ROI (roas_bid) dan bajet (target_roi_budget / max_delivery_budget) ialah atribut kempen dari TikTok.")}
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
  const cols: Col<CardRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "campaign", label: "Campaign Name", get: (r) => r.campaign_name, className: "max-w-[240px] truncate font-semibold text-ink" },
    { key: "cid", label: "Campaign ID", get: (r) => r.campaign_id, className: "font-mono text-xs" },
    { key: "pid", label: "Product ID", get: (r) => r.item_group_id, className: "font-mono text-xs" },
    { key: "product", label: t("Produk"), get: (r) => r.product_name, className: "max-w-[240px] truncate" },
    { key: "cost", label: "Cost", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "orders", label: "SKU Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "cpo", label: "Cost / Order", get: (r) => cpo(r.cost, r.orders), fmt: "rm", right: true,
      total: (rows) => cpo(sum(rows, (r) => r.cost), sum(rows, (r) => r.orders)) },
    { key: "gmv", label: "Gross Revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roi", label: "ROI", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <ShopCardSection goTab={goTab} />}>
      {(d) => {
        const rows = d.rows ?? [];
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.cost)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.orders)} prev={d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Produk"), value: fmtNum(new Set(rows.map((r) => r.item_group_id)).size) }]} />
            <SpendGmvChart title={t("Product Card — Spend & GMV harian (RM)")}
              periods={dailyPeriods(rows, from, to, d.data_from, (r) => r.cost, (r) => r.gmv)} />
            <DataTable title={t("Product Card — ikut kempen, produk & hari")} rows={rows} cols={cols}
              csvName={`product-card-${from}_${to}.csv`} minWidth={1180}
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

export function TtamTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: TtamRow[]; prev: Prev }>(`/api/brand/stats?view=ttam&from=${from}&to=${to}`);
  const cols: Col<TtamRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "adv", label: t("Akaun iklan"), get: (r) => r.advertiser_name, className: "max-w-[260px] truncate" },
    { key: "spend", label: "Spend", get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "gmv", label: "Gross revenue (Shop)", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roas", label: "ROAS (Shop)", get: (r) => roas(r.gmv, r.spend), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.spend) },
    { key: "purchases", label: "Purchases (Shop)", get: (r) => r.purchases, fmt: "num", right: true, total: true },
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
            <DataTable title={t("TTAM — iklan bukan GMV Max, ikut akaun iklan & hari")} rows={rows} cols={cols}
              csvName={`ttam-${from}_${to}.csv`} minWidth={720} rowKey={(r) => `${r.advertiser_id}:${r.date}`} />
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
  const cols: Col<OverallRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "lc", label: "LIVE spend", get: (r) => r.live_cost, fmt: "rm", right: true, total: true },
    { key: "lg", label: "LIVE GMV", get: (r) => r.live_gmv, fmt: "rm", right: true, total: true },
    { key: "pc", label: "Product spend", get: (r) => r.prod_cost, fmt: "rm", right: true, total: true },
    { key: "pg", label: "Product GMV", get: (r) => r.prod_gmv, fmt: "rm", right: true, total: true },
    { key: "tc", label: "TTAM spend", get: (r) => r.ttam_cost, fmt: "rm", right: true, total: true },
    { key: "tg", label: "TTAM GMV (Shop)", get: (r) => r.ttam_gmv, fmt: "rm", right: true, total: true },
    { key: "sc", label: t("Jumlah spend"), get: tCost, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "sg", label: t("Jumlah GMV"), get: tGmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "roas", label: "ROAS", get: (r) => roas(tGmv(r), tCost(r)), fmt: "roas", right: true, total: roasTotal(tGmv, tCost) },
    { key: "orders", label: "Orders", get: tOrd, fmt: "num", right: true, total: true },
  ];
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <ShopOverallSection goTab={goTab} />}>
      {(d) => {
        const rows = d.rows ?? [];
        const parts = gmvParts(rows);
        return (
          <>
            <ShopOverallSection goTab={goTab} />
            <h2 className="pt-1 text-sm font-extrabold text-ink">{t("Iklan — GMV Max + TTAM")}</h2>
            <KpiRow spend={sum(rows, tCost)} gmv={sum(rows, tGmv)} orders={sum(rows, tOrd)} prev={d.prev} icons={ICONS}
              extra={[{ Icon: Layers, label: t("Pecahan GMV"), value: `${parts.live}% LIVE`, sub: `${parts.prod}% Product · ${parts.ttam}% TTAM` }]} />
            <SpendGmvChart title={t("Overall — Spend & GMV harian (LIVE + Product + TTAM, RM)")}
              periods={dailyPeriods(rows, from, to, d.data_from, tCost, tGmv)} />
            <DataTable title={t("Overall — ikut hari")} rows={rows} cols={cols} csvName={`overall-${from}_${to}.csv`}
              minWidth={1240} rowKey={(r) => r.date} />
            <Note>
              {t("Overall iklan = LIVE GMV Max + Product GMV Max (kempen, per hari) + TTAM (laporan BASIC) dari TikTok Marketing API. GMV seluruh kedai (termasuk organik) di atas datang dari TikTok Shop Analytics apabila kedai disambung.")}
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
