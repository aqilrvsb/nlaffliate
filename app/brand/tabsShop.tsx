"use client";

import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import {
  Store, ShoppingBag, Radio, Video, CreditCard, Wallet, TrendingUp, Gauge, Users, Eye, Link2, Clock, Info,
  Loader2, RefreshCw, Unplug, CheckCircle2, XCircle, FlaskConical, History, AlertTriangle, Sprout, Megaphone,
  PackageSearch, Percent,
} from "lucide-react";
import { fmtRM, fmtNum, fmtDate } from "@/lib/format";
import { alertDialog, confirmDialog, toast } from "@/lib/swal";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import {
  type AdsLink, type Col, type CutData, AdsHint, AdsLinked, CutWarn, DataTable, ErrorBox, Kpi, Loading, Note, SpendGmvChart, daysIn, dayLabel, fmtRoas, labelEvery, roas, sum, todayMY, useWidth,
  TtamOn, addDays, downloadCsv, inWindow, spanInWindow, useBrandName, useJson, useRange, useWindow, type TimeWin,
} from "./kit";
import { SyncBars, useSyncProgress } from "./syncProgress";
import { type PlayableVideo, VideoCard, VideoModal, VideoStats, VideoThumb, mmss, ttUrl, useMore } from "./videoPlayer";
import { AccLabel, CreatorAvatar } from "./avatar";

/* ── Types ──────────────────────────────────────────────────────── */

export type ShopConn = {
  demo: boolean; seller_name: string | null; connected_at: string | null;
  last_sync_at: string | null; last_sync_ok: boolean | null; last_error: string | null;
  history_status: string; latest_available_date: string | null; data_from: string | null;
  shop_id: string | null; shop_name: string | null; shop_region: string | null; shops: number;
  today_live: { gmv: number; sku_orders: number; items_sold: number; views: number | null; updated_at: string | null; date: string } | null;
  needs_reauth: boolean; expiring: string | null;
  reauth?: "app" | "token" | "revoked" | "expired" | null; reauth_detail?: string | null;
  /** New Shop permissions this token lacks → "Sambung semula"; retry = still missing after reconnecting. */
  missing_scopes?: string[]; scopes_retry?: boolean;
  today_shop: {
    date: string; gmv: number; items_sold: number; customers: number; visitors: number; ready_at: string | null;
    hours: { hour: number; gmv: number; items_sold: number; visitors: number }[];
  } | null;
};
export type ShopBase = {
  /** Products / videos: the newest day that list actually has rows for (TikTok T+1). */
  data_to?: string | null;
  shop_configured: boolean; shop_demo_allowed: boolean; shop: ShopConn | null;
  /** GMV Max connected + synced (or demo). False → nothing is labelled Organik / Iklan (it would only be a guess). */
  ads_ready?: boolean;
  /** A GMV Max authorisation exists (it may still have no ad account picked). */
  ads_linked?: boolean;
  /** An ad account + shop is picked and synced, but no GMV Max data yet (no campaign). */
  ads_picked?: boolean;
  /** Currencies of ad accounts with no rate set. */
  ads_no_rate?: string[];
};
/** The ads-hint state from a shop base. */
export const shopAdsLink = (d: ShopBase | null | undefined): AdsLink =>
  ({ linked: !!d?.ads_linked, picked: !!d?.ads_picked, no_rate: d?.ads_no_rate ?? [] });
/** No GMV Max data yet: every organic-vs-ads figure is unknown, not 0. */
const adsOff = (d: ShopBase | null | undefined) => d?.ads_ready === false;
/** Ad-split columns hidden while GMV Max is not connected (their values would read as RM0 / "Organik"). */
const AD_COLS = new Set(["spend", "adg", "adc", "org", "broas", "gap", "match", "ac", "ag", "aroas", "roas", "roi", "src"]);
const keepCols = <T,>(cols: Col<T>[], off: boolean, keep: string[] = []) =>
  off ? cols.filter((c) => !AD_COLS.has(c.key) || keep.includes(c.key)) : cols;
type Res<T> = { data: T | null; loading: boolean; error: string; reload: () => void };

type DayRow = {
  date: string; gmv: number; orders: number; sku_orders: number; items_sold: number; customers: number; refunds: number;
  live_gmv: number; video_gmv: number; card_gmv: number; other_gmv: number;
  creator_live_gmv: number; seller_live_gmv: number; creator_video_gmv: number; seller_video_gmv: number;
  visitors: number; page_views: number; conversion_rate: number; product_impressions: number; product_clicks: number;
};
type AdDay = { date: string; gmvmax_cost: number; gmvmax_gmv: number; live_ad_cost: number; live_ad_gmv: number; ttam_cost: number; ttam_gmv: number };
type SummaryResp = ShopBase & {
  rows: DayRow[]; ads: AdDay[];
  prev: { gmv: number; orders: number; customers: number; live_gmv: number; spend: number; ad_gmv: number; days: number };
};
export type ShopLive = {
  live_id: string; date: string; account_type: string; title: string | null; started_at: string; ended_at: string | null;
  creator_username: string | null; creator_nickname?: string | null; synced_at?: string | null; gmv: number; direct_gmv: number; orders: number; customers: number; items_sold: number;
  products_sold: number; views: number; viewers: number; pcu: number; avg_view_secs: number;
  product_impressions: number; product_clicks: number; likes: number | null; comments: number | null;
  shares: number | null; new_followers: number | null; ad_cost: number; ad_gmv: number; ad_match: string | null;
  campaign_name: string | null; source: "Iklan" | "Organik" | "Iklan belum disambung"; organic_est: number; gap_hours: string[];
  gap_note: string | null; reasons: string[];
  /** GMV Max match: room LIVE views, campaign daily budget, ad account(s). */
  ad_views?: number; ad_budget?: number | null; ad_account?: string | null;
  /** "Name (AFL-…)" of the registered affiliate linked to this account (display only). */
  aff?: string | null;
};
export type LivesResp = ShopBase & { rows: ShopLive[]; prev: { lives: number; gmv: number } };
type ProductRow = {
  product_id: string; title: string | null; image_url: string | null; status: string | null; gmv: number; orders: number;
  sku_orders: number; items_sold: number; impressions: number; clicks: number; customers: number; days: number;
  ad_cost: number; ad_gmv: number; ad_orders: number;
};
/** view=products totals over EVERY product of the range (the list is the top `cap` by GMV). */
type ProductTotals = {
  n: number; sold: number; gmv: number; orders: number; items_sold: number; impressions: number; clicks: number;
  ad_cost: number; ad_gmv: number; ad_orders: number; org: number;
};
type VideoRow = {
  video_id: string; title: string | null; creator: string | null; author_type: string | null; posted_at: string | null;
  product_name: string | null; duration_secs: number | null; gmv: number; direct_gmv: number; sku_orders: number;
  items_sold: number; views: number; impressions: number; clicks: number; likes: number; comments: number; shares: number;
  new_followers: number; ad_cost: number; ad_gmv: number;
};
/** view=videos totals over ALL videos of the range (the list is the top `cap` by GMV). */
type VideoSums = { n: number; gmv: number; sku_orders: number; views: number; clicks: number; likes: number; comments: number; shares: number; ad_cost: number };
type VideosResp = ShopBase & { rows: VideoRow[]; totals?: { all: VideoSums; ads: VideoSums; org: VideoSums }; cap?: number };
/** A shop video as a playable post (the shop video id is the TikTok post id). */
const playable = (r: VideoRow, demo: boolean): PlayableVideo =>
  ({ id: r.video_id, creator: r.creator, title: r.title, duration_secs: r.duration_secs, demo });
/** The numbers shown beside a playing video. */
function videoStats(t: TFn, r: VideoRow): [string, string, boolean?][] {
  return [
    ["GMV", fmtRM(r.gmv)], ["Views", fmtNum(r.views)], [t("Pesanan SKU"), fmtNum(r.sku_orders)], [t("Item terjual"), fmtNum(r.items_sold)],
    [t("Klik produk"), fmtNum(r.clicks)], ["CTR", r.impressions > 0 ? `${((r.clicks / r.impressions) * 100).toFixed(1)}%` : "—"],
    [t("Tempoh"), mmss(r.duration_secs) || "—"], [t("Dipos"), r.posted_at ? fmtDate(r.posted_at.slice(0, 10)) : "—"],
    [t("Produk"), r.product_name || "—", true],
  ];
}
/** Play tile + TikTok link columns of a video table. */
function videoCols(t: TFn, demo: boolean, open: (r: VideoRow) => void): { play: Col<VideoRow>; url: Col<VideoRow> } {
  return {
    play: { key: "play", label: t("Tempoh"), get: (r) => r.duration_secs, render: (r) => <VideoThumb v={playable(r, demo)} onOpen={() => open(r)} /> },
    url: { key: "url", label: "URL", get: (r) => (demo ? "" : ttUrl({ id: r.video_id, creator: r.creator })), render: (r) => demo ? <span className="text-muted-fg">—</span> : (
      <a className="touch-link inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold text-primary hover:underline" target="_blank" rel="noopener noreferrer"
        href={ttUrl({ id: r.video_id, creator: r.creator })} title={ttUrl({ id: r.video_id, creator: r.creator })}>TikTok ↗</a>
    ) },
  };
}
/** The modal player for one of a tab's videos. */
function VideoDialog({ row, demo, onClose }: { row: VideoRow | null; demo: boolean; onClose: () => void }) {
  const t = useT();
  const v = useMemo(() => (row ? playable(row, demo) : null), [row, demo]);
  return <VideoModal v={v} onClose={onClose}>{row && <VideoStats items={videoStats(t, row)} />}</VideoModal>;
}
type CardRow = { date: string; shop_card_gmv: number; affiliate_card_gmv: number; seller_card_gmv: number; ad_cost: number; ad_gmv: number; organic_est: number };

/* ── Fetch + shared states ──────────────────────────────────────── */

export function useShop<T extends ShopBase>(view: string, from?: string, to?: string): Res<T> {
  const q = from && to ? `&from=${from}&to=${to}` : "";
  return useJson<T>(`/api/brand/shop?view=${view}${q}`);
}

/**
 * T+1 lists (products / videos): when the picked range is newer than the last day TikTok has
 * rows for (e.g. "Hari ini"), show that last day instead of an empty table — with a banner.
 */
export function useT1Shop<T extends ShopBase>(view: string, from: string, to: string) {
  const [last, setLast] = useState<string | null>(null);
  const fallback = !!last && from > last;
  const f = fallback ? last! : from;
  const tt = fallback ? last! : to;
  const res = useShop<T>(view, f, tt);
  const dataTo = res.data?.data_to;
  useEffect(() => { if (dataTo !== undefined) setLast(dataTo ?? null); }, [dataTo]);
  // undefined = not known yet (stamp keeps the shop date); null = this list has no rows at all ("—").
  return { res, from: f, to: tt, fallback, dataTo: dataTo !== undefined ? dataTo : last ?? undefined };
}

const ready = (b: ShopBase | null) => !!b?.shop?.shop_id;
const pendingApp = (b: ShopBase | null) => !!b && !b.shop_configured && !b.shop_demo_allowed;
const pct = (n: number, d: number) => (d > 0 ? (n / d) * 100 : 0);
const fmtPct = (n: number) => `${n.toFixed(n > 0 && n < 10 ? 1 : 0)}%`;
const ACC: Record<string, string> = { OFFICIAL_ACCOUNTS: "Rasmi", MARKETING_ACCOUNTS: "Marketing", AFFILIATE_ACCOUNTS: "Affiliate" };

/* ── T+1 readiness (all dates are Malaysia time, see todayMY) ───── */

/** Last day TikTok Shop's daily analytics are ready (T+1); yesterday until a sync says otherwise. */
const readyTo = (shop: ShopConn) => shop.latest_available_date ?? todayMY(-1);
/** The whole range is newer than that, so the daily lists (shop / LIVE / product / video) don't exist yet. */
const t1Pending = (shop: ShopConn, from: string) => from > readyTo(shop);
/** The real-time LIVE total, only when it is TODAY's reading (just after midnight the stored one is yesterday's). */
const liveToday = (shop: ShopConn) => (shop.today_live?.date === todayMY() ? shop.today_live : null);

/**
 * Shown instead of a T+1 section's numbers when the range has no daily shop
 * data yet — never a bare RM0 that reads like "no sales". With `live`, also
 * today's real-time LIVE total (the one same-day figure TikTok Shop gives).
 */
function T1Pending({ shop, live, lead, spend }: { shop: ShopConn; live?: boolean; lead?: string; spend?: number }) {
  const t = useT();
  const { from, to, setRange } = useRange();
  const today = todayMY();
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 basis-[15rem]">
          {lead && <b>{lead} </b>}
          {from >= today
            ? t("Data harian TikTok Shop dikemas kini esok (T+1) — pilih Semalam atau 7 hari.")
            : t("Data harian TikTok Shop untuk julat ini belum siap (T+1) — data terkini sehingga {d}. Pilih 7 hari.", { d: fmtDate(readyTo(shop)) })}
        </span>
        <span className="flex gap-2">
          {from >= today && (
            <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setRange(todayMY(-1), todayMY(-1))}>{t("Semalam")}</button>
          )}
          <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setRange(todayMY(-6), today)}>{t("7 hari")}</button>
        </span>
      </p>
      {live && to >= today && <TodayShopCard shop={shop} spend={from >= today ? spend : undefined} />}
      {live && to >= today && <TodayLiveCard shop={shop} />}
    </div>
  );
}

/** "Sambung TikTok Shop untuk data organik" — shown wherever organic data would go. */
export function ShopHint({ base, goTab, what = "data organik" }: { base: ShopBase | null; goTab: (k: string) => void; what?: string }) {
  const t = useT();
  if (!base) return null;
  // `what` arrives in Malay (or already translated — t() then returns it as is).
  const w = t(what);
  if (base.shop && !base.shop.shop_id)
    return (
      <p className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line bg-white/60 px-4 py-2 text-sm text-muted-fg">
        <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        {t("TikTok Shop disambung tetapi tiada kedai dipilih — pilih kedai di tab Sambungan untuk {what}.", { what: w })}
        <button className="btn-ghost ml-auto !px-3 !py-1 text-xs" onClick={() => goTab("sambungan")}>{t("Sambungan")}</button>
      </p>
    );
  if (base.shop) return null;
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line bg-white/60 px-4 py-2 text-sm text-muted-fg">
      <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      {pendingApp(base)
        ? t("TikTok Shop: menunggu konfigurasi app — {what} akan muncul di sini secara automatik selepas kedai disambung.", { what: w })
        : t("Sambung TikTok Shop untuk {what}.", { what: w })}
      {!pendingApp(base) && (
        <button className="btn-ghost ml-auto !px-3 !py-1 text-xs" onClick={() => goTab("sambungan")}>
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Sambung")}
        </button>
      )}
    </p>
  );
}

/**
 * Sync errors are "label: message · label: message" (lib/tiktokShopSync step
 * labels). A tab only warns about the endpoints it actually reads, so one
 * flaky endpoint doesn't put a warning on every tab (Sambungan lists them all).
 */
function failedFor(shop: ShopConn, uses?: string[]): string[] {
  if (!uses?.length || !shop.last_error || shop.last_sync_ok === false || shop.needs_reauth) return [];
  const labels = shop.last_error.split(" · ").map((p) => p.split(":")[0].trim());
  return [...new Set(labels.filter((l) => uses.some((u) => l.startsWith(u))))];
}
const LABEL_MS: Record<string, string> = {
  shop: "prestasi kedai harian", products: "produk", videos: "video", hourly: "GMV ikut jam", "live today": "LIVE hari ini",
  "live minutes": "LIVE ikut minit", "live OFFICIAL_ACCOUNTS": "LIVE rasmi", "live MARKETING_ACCOUNTS": "LIVE marketing",
  "live AFFILIATE_ACCOUNTS": "LIVE affiliate",
};

/** "TikTok Shop · data sehingga … (T+1)" + reconnect / back-fill notes. */
function ShopStamp({ shop, to, uses, dataTo }: { shop: ShopConn; to?: string; uses?: string[]; dataTo?: string | null }) {
  const t = useT();
  const syncKnown = !!useSyncProgress()?.data;
  const tx = useText();
  const latest = dataTo !== undefined ? dataTo : shop.latest_available_date;
  const failed = failedFor(shop, uses);
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-fg">
        <Store className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
        <span>TikTok Shop{shop.shop_name ? <> · <span className="pv">{shop.shop_name}</span></> : ""}</span>
        {shop.demo && <span className="chip bg-amber-100 text-amber-800"><FlaskConical className="h-3 w-3" aria-hidden="true" />{t("DEMO")}</span>}
        <span>· {t("data sehingga")} <b className="text-ink">{latest ? fmtDate(latest) : "—"}</b> (TikTok T+1)</span>
        {shop.last_sync_at && <span>· {t("dikemas kini")} {shop.last_sync_at.slice(11, 16)}</span>}
        {shop.last_sync_ok === false && <span className="text-danger">· {t("kemas kini terakhir ada ralat")}</span>}
        {failed.length > 0 && (
          <span className="text-amber-700" title={tx(shop.last_error)}>
            · {t("data {list} gagal dikemas kini (lihat Sambungan)", { list: failed.map((l) => (LABEL_MS[l] ? t(LABEL_MS[l]) : l)).join(", ") })}
          </span>
        )}
      </p>
      {shop.needs_reauth && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span><b>{t("Sila sambung semula TikTok Shop")}</b> — {t(REAUTH_SHORT[shop.reauth ?? "expired"])} {t("Data di bawah ialah data terakhir yang dikemas kini; sambung semula di tab Sambungan.")}</span>
        </p>
      )}
      {!shop.demo && shop.history_status !== "done" && !syncKnown && (
        <p className="flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          {t("Sedang tarik sejarah data kedai… (90 hari terakhir, 7 hari setiap ~10 minit)")}
        </p>
      )}
      {to && latest && to > latest && (
        <p className="text-xs text-muted-fg">{t("Analitik kedai TikTok ialah T+1 — hari selepas {d} belum tersedia.", { d: fmtDate(latest) })}</p>
      )}
    </div>
  );
}

/** Small embedded section inside an existing Phase 1 tab. */
function ShopSection<T extends ShopBase>({
  res, goTab, what, title, from, live, realtime, uses, spend, children,
}: {
  res: Res<T>; goTab: (k: string) => void; what: string; title: string;
  /** Range start — a range with no T+1 data yet shows <T1Pending> instead of zeros. */
  from: string; live?: boolean;
  /** Section reads real-time data (shop per hour) — never swapped for the T+1 hint. */
  realtime?: boolean;
  /** Sync step labels this section reads (scopes the "gagal dikemas kini" note). */
  uses?: string[];
  /** Today's ad spend, for the real-time blended ROAS on a "today" range. */
  spend?: (d: T) => number | undefined;
  children: (d: T) => ReactNode;
}) {
  const t = useT();
  const { data, loading, error, reload } = res;
  if (loading && !data)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-fg">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Memuatkan data TikTok Shop…")}
      </p>
    );
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!ready(data)) return <ShopHint base={data} goTab={goTab} what={what} />;
  return (
    <section className="space-y-3 rounded-2xl border border-primary/15 bg-primary/[0.03] p-3 md:p-4" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-extrabold text-ink">
          <Store className="h-4 w-4 text-primary" aria-hidden="true" />{title}
        </h2>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-fg" aria-label={t("Memuatkan")} />}
      </div>
      <ShopStamp shop={data!.shop!} uses={uses} />
      <CutWarn data={data as CutData} />
      <AdsLinked.Provider value={shopAdsLink(data!)}>
        {!realtime && t1Pending(data!.shop!, from)
          ? <T1Pending shop={data!.shop!} live={live} spend={spend?.(data!)} />
          : children(data!)}
      </AdsLinked.Provider>
    </section>
  );
}

/**
 * Full Phase 2 tab frame. `lives` = the tab reads the shop LIVE list, which a real shop
 * also has for TODAY (synced every ~10 min, provisional until T+1) — so today is not "pending".
 */
export function ShopFrame<T extends ShopBase>({
  res, goTab, from, to, what, uses, lives, bare, dataTo, fallback, children,
}: {
  res: Res<T>; goTab: (k: string) => void; from: string; to: string; what: string; uses?: string[]; lives?: boolean;
  /** T+1 list: its own last day (stamp), and whether the picked range was replaced by that day. */
  dataTo?: string | null; fallback?: boolean;
  /** Second frame on a page that already shows the shop stamp: no stamp / "data starts" line. */
  bare?: boolean;
  children: (d: T) => ReactNode;
}) {
  const t = useT();
  const { data, loading, error, reload } = res;
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!ready(data)) {
    const pend = pendingApp(data);
    return (
      <div className="glass rounded-2xl p-8 text-center">
        <Store className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
        <p className="font-semibold text-ink">{data?.shop ? t("Pilih kedai") : t("TikTok Shop belum disambung")}</p>
        <p className="mx-auto mb-4 max-w-xl text-sm text-muted-fg">
          {pend
            ? t("Menunggu konfigurasi app TikTok Shop — {what} akan muncul di sini secara automatik selepas kedai disambung.", { what: t(what) })
            : data?.shop
              ? t("Pilih kedai TikTok Shop anda di tab Sambungan.")
              : t("Sambung TikTok Shop (Seller Center) untuk {what}. Hanya analitik dibaca — tiada data pembeli.", { what: t(what) })}
        </p>
        <button className="btn" onClick={() => goTab("sambungan")}>
          <Link2 className="h-4 w-4" aria-hidden="true" />{t("Pergi ke Sambungan")}
        </button>
      </div>
    );
  }
  const shop = data!.shop!;
  const blocked = !!shop.data_from && to < shop.data_from;
  const today = lives && !shop.demo;
  const pending = !blocked && !today && t1Pending(shop, from);
  return (
    <div className="space-y-4">
      {!bare && <div className="flex flex-wrap items-start justify-between gap-2">
        <ShopStamp shop={shop} to={pending || today ? undefined : to} uses={uses} dataTo={dataTo} />
        {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-fg" aria-label={t("Memuatkan")} />}
      </div>}
      {!bare && shop.data_from && (
        <p className="text-xs text-muted-fg">{t("Data kedai bermula {d}.", { d: fmtDate(shop.data_from) })}</p>
      )}
      {today && to >= todayMY() && !blocked && (
        <p className="text-xs text-muted-fg">{t("LIVE hari ini dikemas kini setiap ~10 minit; angkanya sementara sehingga esok.")}</p>
      )}
      {fallback && dataTo && !blocked && !pending && (
        <p className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
          <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-[15rem]">
            {t("Data video/produk TikTok tersedia selepas tengah malam (T+1) — paparan data terkini ({d}):", { d: fmtDate(dataTo) })}
          </span>
        </p>
      )}
      {!blocked && !pending && <CutWarn data={data as CutData} />}
      <AdsLinked.Provider value={shopAdsLink(data!)}>{blocked ? null : pending ? <T1Pending shop={shop} /> : children(data!)}</AdsLinked.Provider>
    </div>
  );
}

/* ── GMV-by-source chart (validated categorical palette, stacked) ── */

const SRC = [
  { key: "live_gmv", label: "LIVE", color: "#257de0" },
  { key: "video_gmv", label: "Video", color: "#f47230" },
  { key: "card_gmv", label: "Kad produk", color: "#00b894" },
  { key: "other_gmv", label: "Lain-lain", color: "#f2a600" },
] as const;
type SrcKey = (typeof SRC)[number]["key"];

function SourceChart({ rows, from, to }: { rows: DayRow[]; from: string; to: string }) {
  const tr = useT();
  const [hover, setHover] = useState<number | null>(null);
  const [box, boxW] = useWidth<HTMLDivElement>(720);
  const byDate = useMemo(() => new Map(rows.map((r) => [r.date, r])), [rows]);
  const last = rows.reduce((m, r) => (r.date > m ? r.date : m), "");
  if (!rows.length || !last) return null;
  const first = rows.reduce((m, r) => (r.date < m ? r.date : m), last);
  const days = daysIn(from < first ? first : from, to > last ? last : to);
  const W = Math.max(200, boxW), H = 240, L = 56, R = 8, T = 12, B = 28;
  const vals = days.map((d) => SRC.map((s) => Number(byDate.get(d)?.[s.key as SrcKey] ?? 0)));
  const max = Math.max(1, ...vals.map((v) => v.reduce((a, b) => a + b, 0)));
  const raw = max / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const pw = (W - L - R) / days.length;
  const bw = Math.max(3, Math.min(26, pw - 4));
  const scale = (H - T - B) / top;
  const every = labelEvery(days.length, W - L - R);
  const hv = hover != null ? vals[hover] : null;
  return (
    <div className="glass rounded-2xl p-4">
      <p className="mb-1 text-sm font-bold text-ink">{tr("GMV kedai ikut sumber — harian (RM)")}</p>
      <div className="relative" ref={box}>
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
          {SRC.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden="true" />{tr(s.label)}
            </span>
          ))}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={tr("GMV kedai ikut sumber, harian")}
          onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={H - B - t * scale} y2={H - B - t * scale} stroke="#e2e8f0" strokeWidth={1} />
              <text x={L - 6} y={H - B - t * scale + 4} textAnchor="end" fontSize={12} fill="#64748b">
                {t >= 1000 ? `${(t / 1000).toFixed(t % 1000 ? 1 : 0)}k` : Number.isInteger(t) ? t : t.toFixed(1)}
              </text>
            </g>
          ))}
          {days.map((d, i) => {
            const x = L + pw * i + (pw - bw) / 2;
            let y0 = H - B;
            const v = vals[i];
            const topIdx = v.reduce((k, n, j) => (n > 0 ? j : k), -1);
            return (
              <g key={d}>
                {hover === i && <rect x={L + pw * i} y={T} width={pw} height={H - T - B} fill="#0f172a" opacity={0.04} />}
                {v.map((n, j) => {
                  if (n <= 0) return null;
                  const h = n * scale;
                  const yTop = y0 - h;
                  const gap = j === topIdx ? 0 : Math.min(2, h / 2); // 2px surface gap between stacked fills
                  const segH = Math.max(0, h - gap);
                  const segY = yTop + gap;
                  y0 = yTop;
                  if (j !== topIdx) return <rect key={j} x={x} y={segY} width={bw} height={segH} fill={SRC[j].color} />;
                  const r = Math.min(4, segH, bw / 2);
                  const yb = segY + segH;
                  return (
                    <path key={j} fill={SRC[j].color}
                      d={`M${x},${yb} V${segY + r} Q${x},${segY} ${x + r},${segY} H${x + bw - r} Q${x + bw},${segY} ${x + bw},${segY + r} V${yb} Z`} />
                  );
                })}
                {i % every === 0 && <text x={L + pw * i + pw / 2} y={H - 9} textAnchor="middle" fontSize={12} fill="#64748b">{dayLabel(d)}</text>}
                <rect x={L + pw * i} y={T} width={pw} height={H - T} fill="transparent" tabIndex={0}
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} />
              </g>
            );
          })}
        </svg>
        {hv && hover != null && (
          <div className="pointer-events-none absolute top-8 z-10 rounded-xl border border-line bg-white px-3 py-2 text-xs shadow-lift"
            style={{ left: `${Math.min(68, Math.max(0, ((L + pw * hover + pw / 2) / W) * 100 - 8))}%` }}>
            <p className="mb-1 font-bold text-ink">{fmtDate(days[hover])}</p>
            {SRC.map((s, j) => (
              <p key={s.key} className="flex items-center gap-1.5 text-ink">
                <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
                {tr(s.label)}: <b>{fmtRM(hv[j])}</b>
              </p>
            ))}
            <p className="mt-1 border-t border-line pt-1 text-ink">{tr("Jumlah")}: <b>{fmtRM(hv.reduce((a, b) => a + b, 0))}</b></p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Overall: whole-shop GMV vs ad spend ────────────────────────── */

export function ShopOverallSection({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const ttamOn = useContext(TtamOn);
  const brand = useBrandName();
  const { from, to } = useRange();
  const res = useShop<SummaryResp>("summary", from, to);
  return (
    <ShopSection res={res} goTab={goTab} from={from} live uses={["shop", "hourly"]}
      spend={(d) => { if (adsOff(d)) return undefined; const a = (d.ads ?? []).find((x) => x.date === todayMY()); return a ? a.gmvmax_cost + a.ttam_cost : 0; }}
      what="GMV seluruh kedai (termasuk organik) & ROAS gabungan" title={t("Seluruh kedai — organik + iklan (TikTok Shop)")}>
      {(d) => {
        const off = adsOff(d);
        const rows = d.rows ?? [];
        const ads = new Map((d.ads ?? []).map((a) => [a.date, a]));
        // Blend only over days the shop has data for (T+1), so spend and GMV cover the same days.
        const spendOf = (date: string) => { const a = ads.get(date); return a ? a.gmvmax_cost + a.ttam_cost : 0; };
        const adGmvOf = (date: string) => { const a = ads.get(date); return a ? a.gmvmax_gmv + a.ttam_gmv : 0; };
        const gmv = sum(rows, (r) => r.gmv);
        const spend = sum(rows, (r) => spendOf(r.date));
        const adGmv = sum(rows, (r) => adGmvOf(r.date));
        const organic = Math.max(0, gmv - adGmv);
        const p = d.prev;
        const parts = SRC.map((s) => ({ ...s, v: sum(rows, (r) => r[s.key as SrcKey]) }));
        // Marketer "Overall" columns: Date, Brand, Overall GMV (Seller Center), Overall Spend + Gross Revenue + ROI
        // (GMV Max: LIVE + Product), SKU Orders, Visitors, Impressions, Clicks, then the GMV split.
        type Line = DayRow & { gm_cost: number; gm_gmv: number };
        const lines: Line[] = rows.map((r) => {
          const a = ads.get(r.date);
          return { ...r, gm_cost: a?.gmvmax_cost ?? 0, gm_gmv: a?.gmvmax_gmv ?? 0 };
        });
        const cols: Col<Line>[] = [
          { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
          { key: "brand", label: "Brand", get: () => brand || "—", className: "pv whitespace-nowrap" },
          { key: "gmv", label: "Overall GMV", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
          { key: "spend", label: "Overall Spend", get: (r) => r.gm_cost, fmt: "rm", right: true, total: true },
          { key: "adg", label: "Gross Revenue", get: (r) => r.gm_gmv, fmt: "rm", right: true, total: true },
          { key: "roi", label: "ROI", get: (r) => (r.gm_cost > 0 ? roas(r.gm_gmv, r.gm_cost) : null), fmt: "roas", right: true,
            total: (rs) => { const c = sum(rs, (x) => x.gm_cost); return c > 0 ? roas(sum(rs, (x) => x.gm_gmv), c) : null; } },
          { key: "sku", label: "SKU Orders", get: (r) => r.sku_orders, fmt: "num", right: true, total: true },
          { key: "visitors", label: "Visitors", get: (r) => r.visitors, fmt: "num", right: true, total: true },
          { key: "impr", label: "Impressions", get: (r) => r.product_impressions, fmt: "num", right: true, total: true },
          { key: "clicks", label: "Clicks", get: (r) => r.product_clicks, fmt: "num", right: true, total: true },
          { key: "lc", label: "LIVE · Creator", get: (r) => r.creator_live_gmv, fmt: "rm", right: true, total: true },
          { key: "ls", label: "LIVE · Seller", get: (r) => r.seller_live_gmv, fmt: "rm", right: true, total: true },
          { key: "vc", label: "Video · Creator", get: (r) => r.creator_video_gmv, fmt: "rm", right: true, total: true },
          { key: "vs", label: "Video · Seller", get: (r) => r.seller_video_gmv, fmt: "rm", right: true, total: true },
          { key: "card", label: "Product Card", get: (r) => r.card_gmv, fmt: "rm", right: true, total: true },
        ];
        return (
          <>
            {off && <AdsHint goTab={goTab} />}
            <div className={`grid grid-cols-2 gap-3 md:grid-cols-3 ${off ? "xl:grid-cols-5" : "2xl:grid-cols-6"}`}>
              <Kpi Icon={Store} label={t("GMV kedai")} value={fmtRM(gmv)} cur={gmv} prev={p.gmv} />
              {off ? <>
                <Kpi Icon={ShoppingBag} label={t("Pesanan")} value={fmtNum(sum(rows, (r) => r.orders))} cur={sum(rows, (r) => r.orders)} prev={p.orders} />
                <Kpi Icon={Users} label={t("Pelanggan")} value={fmtNum(sum(rows, (r) => r.customers))} cur={sum(rows, (r) => r.customers)} prev={p.customers} />
                <Kpi Icon={Radio} label={t("GMV LIVE")} value={fmtRM(sum(rows, (r) => r.live_gmv))} cur={sum(rows, (r) => r.live_gmv)} prev={p.live_gmv} />
                <Kpi Icon={Eye} label={t("Pelawat")} value={fmtNum(sum(rows, (r) => r.visitors))} />
              </> : <>
                <Kpi Icon={Wallet} label={t("Spend iklan")} value={fmtRM(spend)} cur={spend} prev={p.spend} neutral sub={ttamOn ? "GMV Max + TTAM" : "GMV Max"} />
                <Kpi Icon={Gauge} label={t("ROAS gabungan")} value={fmtRoas(roas(gmv, spend))} cur={roas(gmv, spend)} prev={roas(p.gmv, p.spend)} sub={t("GMV kedai ÷ spend")} />
                <Kpi Icon={Megaphone} label={t("GMV dari iklan")} value={fmtPct(Math.min(100, pct(adGmv, gmv)))} sub={fmtRM(adGmv)} />
                <Kpi Icon={Sprout} label={t("Organik (anggaran)")} value={fmtRM(organic)} sub={t("{p} daripada GMV kedai", { p: fmtPct(pct(organic, gmv)) })} />
                <Kpi Icon={Percent} label="TACoS" value={fmtPct(pct(spend, gmv))} sub={t("Spend ÷ GMV kedai")} />
              </>}
            </div>
            <SourceChart rows={rows} from={from} to={to} />
            <div className="grid gap-3 md:grid-cols-4">
              {parts.map((s) => (
                <div key={s.key} className="glass min-w-0 rounded-2xl p-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-fg">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden="true" />{t(s.label)}
                  </p>
                  <p className="text-lg font-extrabold tabular-nums text-ink">{fmtRM(s.v)}</p>
                  <p className="text-xs text-muted-fg">
                    {t("{p} daripada GMV kedai", { p: fmtPct(pct(s.v, gmv)) })}
                    {s.key === "live_gmv" && ` · ${t("creator {c} · kedai {k}", { c: fmtRM(sum(rows, (r) => r.creator_live_gmv)), k: fmtRM(sum(rows, (r) => r.seller_live_gmv)) })}`}
                    {s.key === "video_gmv" && ` · ${t("creator {c} · kedai {k}", { c: fmtRM(sum(rows, (r) => r.creator_video_gmv)), k: fmtRM(sum(rows, (r) => r.seller_video_gmv)) })}`}
                  </p>
                </div>
              ))}
            </div>
            <DataTable title={t("Seluruh kedai — ikut hari")} rows={lines} cols={keepCols(cols, off)} csvName={`kedai-overall-${from}_${to}.csv`}
              minWidth={off ? 1400 : 1700} rowKey={(r) => r.date} defaultSort={{ key: "date", dir: -1 }}
              empty={t("Tiada data kedai dalam julat ini (analitik TikTok Shop ialah T+1).")} />
            <Note>
              {ttamOn
                ? t("Overall GMV, SKU Orders, Visitors, Impressions, Clicks dan pecahan GMV (LIVE & Video: creator / kedai, Product Card) dari TikTok Shop Analytics (Get Shop Performance). Overall Spend, Gross Revenue & ROI dalam jadual = GMV Max (LIVE + Product) pada hari yang sama; TTAM di tab Laporan TTAM. Kad atas: spend & GMV iklan termasuk TTAM; Organik (anggaran) = GMV kedai − GMV iklan (minimum 0). Dikira hanya untuk hari yang ada data kedai.")
                : t("Overall GMV, SKU Orders, Visitors, Impressions, Clicks dan pecahan GMV (LIVE & Video: creator / kedai, Product Card) dari TikTok Shop Analytics (Get Shop Performance). Overall Spend, Gross Revenue & ROI dalam jadual = GMV Max (LIVE + Product) pada hari yang sama. Kad atas: spend & GMV iklan GMV Max; Organik (anggaran) = GMV kedai − GMV iklan (minimum 0). Dikira hanya untuk hari yang ada data kedai.")}
            </Note>
          </>
        );
      }}
    </ShopSection>
  );
}

/* ── Product Card: shop card GMV vs GMV Max product card ────────── */

export function ShopCardSection({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: CardRow[] }>("card", from, to);
  const cols: Col<CardRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "shop", label: t("GMV kad produk (kedai)"), get: (r) => r.shop_card_gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "seller", label: t("Kad kedai"), get: (r) => r.seller_card_gmv, fmt: "rm", right: true, total: true },
    { key: "aff", label: t("Kad affiliate"), get: (r) => r.affiliate_card_gmv, fmt: "rm", right: true, total: true },
    { key: "ac", label: t("Spend iklan kad"), get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
    { key: "ag", label: t("GMV iklan kad"), get: (r) => r.ad_gmv, fmt: "rm", right: true, total: true },
    { key: "org", label: t("Organik (anggaran)"), get: (r) => r.organic_est, fmt: "rm", right: true, total: true },
  ];
  return (
    <ShopSection res={res} goTab={goTab} from={from} uses={["shop"]} what="GMV kad produk organik" title={t("Kad produk — seluruh kedai (organik + iklan)")}>
      {(d) => {
        const off = adsOff(d);
        const rows = d.rows ?? [];
        const shop = sum(rows, (r) => r.shop_card_gmv), ad = sum(rows, (r) => r.ad_gmv), org = sum(rows, (r) => r.organic_est);
        return (
          <>
            {off && <AdsHint goTab={goTab} />}
            <div className={`grid grid-cols-2 gap-3 ${off ? "md:grid-cols-3" : "md:grid-cols-4"}`}>
              <Kpi Icon={CreditCard} label={t("GMV kad (kedai)")} value={fmtRM(shop)} />
              {off ? <>
                <Kpi Icon={Store} label={t("Kad kedai")} value={fmtRM(sum(rows, (r) => r.seller_card_gmv))} />
                <Kpi Icon={Users} label={t("Kad affiliate")} value={fmtRM(sum(rows, (r) => r.affiliate_card_gmv))} />
              </> : <>
                <Kpi Icon={Megaphone} label={t("GMV kad dari iklan")} value={fmtRM(ad)} sub={t("{p} daripada kad", { p: fmtPct(Math.min(100, pct(ad, shop))) })} />
                <Kpi Icon={Sprout} label={t("Organik (anggaran)")} value={fmtRM(org)} />
                <Kpi Icon={Wallet} label={t("Spend iklan kad")} value={fmtRM(sum(rows, (r) => r.ad_cost))} />
              </>}
            </div>
            <DataTable rows={rows} cols={keepCols(cols, off)} csvName={`kedai-kad-produk-${from}_${to}.csv`} minWidth={off ? 600 : 900} rowKey={(r) => r.date}
              empty={t("Tiada data kedai dalam julat ini (T+1).")} />
            <Note>
              {t("GMV kad produk kedai (product_card_attributed_gmv) dari TikTok Shop Analytics; iklan kad = kreatif \"product card\" GMV Max (item -1). Organik = kedai − iklan, minimum 0 (anggaran).")}
            </Note>
          </>
        );
      }}
    </ShopSection>
  );
}

/* ── LIVE Sekarang: real-time shop LIVE total for today ─────────── */

export function ShopTodayCard({ goTab, quiet, listed }: { goTab: (k: string) => void; quiet?: boolean; listed?: boolean }) {
  const res = useShop<ShopBase>("base");
  useEffect(() => {
    const t = setInterval(res.reload, 5 * 60_000);
    return () => clearInterval(t);
  }, [res.reload]);
  const d = res.data;
  if (res.loading && !d) return null;
  if (res.error && !d) return null; // the ads view above still works on its own
  if (!ready(d)) return quiet ? null : <ShopHint base={d} goTab={goTab} what="jumlah LIVE seluruh kedai hari ini (termasuk LIVE organik)" />;
  return <TodayLiveCard shop={d!.shop!} listed={listed} />;
}

/** Today's real-time shop LIVE total (MYT day); "no reading yet" rather than yesterday's figures. */
function TodayLiveCard({ shop, listed }: { shop: ShopConn; listed?: boolean }) {
  const tr = useT();
  const t = liveToday(shop);
  return (
    <div className="glass min-w-0 rounded-2xl border border-primary/15 p-4">
      <p className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-ink">
        <ShoppingBag className="h-4 w-4 text-yellow-600" aria-hidden="true" />
        {tr("Semua LIVE kedai hari ini (termasuk organik)")}
        <span className="chip bg-red-100 text-red-700"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden="true" />{tr("masa nyata")}</span>
        {shop.demo && <span className="chip bg-amber-100 text-amber-800">{tr("DEMO")}</span>}
      </p>
      {t ? (
        <>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            <div><dt className="text-xs uppercase text-muted-fg">GMV LIVE</dt><dd className="text-lg font-extrabold tabular-nums">{fmtRM(t.gmv)}</dd></div>
            <div><dt className="text-xs uppercase text-muted-fg">{tr("Pesanan SKU")}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.sku_orders)}</dd></div>
            <div><dt className="text-xs uppercase text-muted-fg">{tr("Item terjual")}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.items_sold)}</dd></div>
            <div>
              <dt className="text-xs uppercase text-muted-fg">Views</dt>
              {t.views == null ? (
                <dd className="text-lg font-extrabold text-muted-fg" title={tr("TikTok tidak memberi jumlah views dalam data masa nyata hari ini.")}>—</dd>
              ) : (
                <dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.views)}</dd>
              )}
            </div>
          </dl>
          <p className="mt-1 text-xs text-muted-fg">
            {tr("TikTok Shop Analytics (overview hari ini, semua akaun)")}{t.updated_at ? ` · ${tr("dikemas kini")} ${String(t.updated_at).slice(11, 16)}` : ""}.
            {/* `listed`: today's LIVE list is on the same page (LIVE Sekarang) — no pointer elsewhere. */}
            {!listed && <>{" "}{tr("LIVE hari ini disenaraikan dalam ~10 minit di LIVE → LIVE Organik & Iklan; angkanya sementara sehingga esok.")}</>}
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted-fg">{tr("Belum ada bacaan hari ini — dikemas kini setiap ~10 minit.")}</p>
      )}
    </div>
  );
}

/* ── Today, whole shop, real time (Get Shop Performance Per Hour) ─ */

const hh2 = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** Today's whole-shop GMV in real time — the same-day figure the T+1 daily lists lack. */
/** Current hour of the day in Malaysia (0–23). */
const hourMY = () => new Date(Date.now() + 8 * 3600_000).getUTCHours();
/** "13-12-2026 08:00" from a MYT wall-clock "YYYY-MM-DDTHH:MM:SS". */
const fmtStamp = (s: string) => `${fmtDate(s.slice(0, 10))} ${s.slice(11, 16)}`;

function TodayShopCard({ shop, spend }: { shop: ShopConn; spend?: number }) {
  const tr = useT();
  const raw =shop.today_shop?.date === todayMY() ? shop.today_shop : null;
  // TikTok's latest_available_timestamp (stored as MYT wall clock) must fall on today, or the
  // reading is not today's data (a stale stamp from an earlier day — seen on sandbox shops).
  const t = raw?.ready_at && raw.ready_at.slice(0, 10) === raw.date ? raw : null;
  const stale = raw && !t ? raw.ready_at : null;
  const lastH = t ? Math.min(hourMY(), Number(t.ready_at!.slice(11, 13))) : -1;
  const [hover, setHover] = useState<number | null>(null);
  const [box, boxW] = useWidth<HTMLDivElement>(480);
  const hours = t ? Array.from({ length: 24 }, (_, h) => (h <= lastH ? t.hours.find((x) => x.hour === h) ?? null : null)) : [];
  const max = Math.max(1, ...hours.map((x) => x?.gmv ?? 0));
  const hv = hover != null ? hours[hover] : null;
  const W = Math.min(576, Math.max(200, boxW)), H = 64, pw = W / 24, bw = Math.max(2, pw - 4);
  return (
    <div className="glass min-w-0 rounded-2xl border border-primary/15 p-4">
      <p className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-ink">
        <Store className="h-4 w-4 text-primary" aria-hidden="true" />
        {tr("Seluruh kedai hari ini (semua sumber)")}
        <span className="chip bg-red-100 text-red-700"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden="true" />{tr("masa nyata")}</span>
        {shop.demo && <span className="chip bg-amber-100 text-amber-800">{tr("DEMO")}</span>}
      </p>
      {t ? (
        <>
          <dl className={`mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm ${spend !== undefined ? "sm:grid-cols-3 xl:grid-cols-6" : "sm:grid-cols-4"}`}>
            <div><dt className="text-xs uppercase text-muted-fg">{tr("GMV kedai")}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtRM(t.gmv)}</dd></div>
            <div><dt className="text-xs uppercase text-muted-fg">{tr("Pelanggan")}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.customers)}</dd></div>
            <div><dt className="text-xs uppercase text-muted-fg">{tr("Item terjual")}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.items_sold)}</dd></div>
            <div><dt className="text-xs uppercase text-muted-fg">{tr("Pelawat")}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.visitors)}</dd></div>
            {spend !== undefined && <>
              <div><dt className="text-xs uppercase text-muted-fg">{tr("Spend iklan")}</dt><dd className="text-lg font-extrabold tabular-nums">{fmtRM(spend)}</dd></div>
              <div><dt className="text-xs uppercase text-muted-fg">{tr("ROAS gabungan")}</dt><dd className="text-lg font-extrabold tabular-nums">{spend > 0 ? fmtRoas(roas(t.gmv, spend)) : "—"}</dd></div>
            </>}
          </dl>
          <div className="mt-3" ref={box}>
            <svg viewBox={`0 0 ${W} ${H + 16}`} className="h-auto w-full max-w-xl" role="img"
              aria-label={tr("GMV kedai hari ini ikut jam")} onMouseLeave={() => setHover(null)}>
              <line x1={0} x2={W} y1={H} y2={H} stroke="#e2e8f0" strokeWidth={1} />
              {hours.map((x, h) => {
                const v = x?.gmv ?? 0;
                const bh = v > 0 ? Math.max(2, (v / max) * (H - 4)) : 0;
                const xx = h * pw + 2, r = Math.min(3, bh, bw / 2);
                return (
                  <g key={h}>
                    {hover === h && <rect x={h * pw} y={0} width={pw} height={H} fill="#0f172a" opacity={0.05} />}
                    {bh > 0 && (
                      <path fill="#257de0" d={`M${xx},${H} V${H - bh + r} Q${xx},${H - bh} ${xx + r},${H - bh} H${xx + bw - r} Q${xx + bw},${H - bh} ${xx + bw},${H - bh + r} V${H} Z`} />
                    )}
                    {h % 6 === 0 && <text x={h ? h * pw + pw / 2 : 0} y={H + 13} textAnchor={h ? "middle" : "start"} fontSize={12} fill="#64748b">{hh2(h)}</text>}
                    <rect x={h * pw} y={0} width={pw} height={H + 14} fill="transparent" tabIndex={0}
                      onMouseEnter={() => setHover(h)} onFocus={() => setHover(h)} aria-label={`${hh2(h)}: ${fmtRM(v)}`} />
                  </g>
                );
              })}
            </svg>
            <p className="min-h-[1rem] text-xs text-ink">
              {hover != null
                ? <><b>{hh2(hover)}–{String(hover).padStart(2, "0")}:59</b> · GMV {fmtRM(hv?.gmv ?? 0)} · {tr("{n} item", { n: fmtNum(hv?.items_sold ?? 0) })} · {tr("{n} pelawat", { n: fmtNum(hv?.visitors ?? 0) })}</>
                : <span className="text-muted-fg">{tr("GMV kedai ikut jam — hala tetikus / tab ke bar untuk butiran.")}</span>}
            </p>
          </div>
          <p className="mt-1 text-xs text-muted-fg">
            {tr("TikTok Shop Analytics (prestasi kedai ikut jam) · data sehingga {time} (waktu Malaysia).", { time: t.ready_at!.slice(11, 16) })}
            {" "}{tr("Pecahan LIVE / Video / Kad produk, produk & video muncul esok (T+1).")}
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted-fg">
          {stale
            ? tr("Belum ada data hari ini daripada TikTok — data ikut jam terkini: {s}.", { s: fmtStamp(stale) })
            : tr("Belum ada bacaan hari ini — dikemas kini setiap ~10 minit.")}
        </p>
      )}
    </div>
  );
}

/* ── Masa Terbaik: whole-shop GMV per hour vs GMV Max LIVE spend ── */

type HourShopRow = { date: string; hour: number; gmv: number; items_sold: number; customers: number; visitors: number };
type HourSpendRow = { date: string; hour: number; cost: number; ad_gmv: number };

export function ShopHourSection({ goTab }: { goTab: (k: string) => void }) {
  const [chartBox, chartW] = useWidth<HTMLDivElement>(720);
  const tr = useT();
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: HourShopRow[]; spend: HourSpendRow[]; hourly_from: string | null; hourly_ready: string | null }>("hourly", from, to);
  const [hover, setHover] = useState<number | null>(null);
  return (
    <ShopSection res={res} goTab={goTab} from={from} realtime uses={["hourly"]}
      what="GMV seluruh kedai ikut jam (termasuk organik)" title={tr("Seluruh kedai ikut jam — GMV kedai vs spend GMV Max LIVE")}>
      {(d) => {
        const off = adsOff(d);
        const rows = d.rows ?? [], spend = d.spend ?? [];
        const today = todayMY();
        // TikTok has nothing for today yet when its latest-ready stamp is from an earlier day.
        const notToday = to >= today && (!d.hourly_ready || d.hourly_ready.slice(0, 10) < today);
        const lag = notToday && (
          <p className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
            {tr("Belum ada data kedai ikut jam untuk hari ini daripada TikTok")}
            {d.hourly_ready ? ` — ${tr("data terkini: {s}", { s: fmtStamp(d.hourly_ready) })}` : ""}.
            {" "}{from < today ? tr("Hari-hari sebelumnya dipaparkan di bawah.") : tr("Pilih Semalam atau 7 hari.")}
          </p>
        );
        if (!rows.length)
          return lag || (
            <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
              {tr("Tiada data kedai ikut jam dalam julat ini. TikTok hanya memberi prestasi kedai ikut jam untuk 7 hari terakhir — sistem menyimpannya setiap hari sejak kedai disambung")}
              {d.hourly_from ? ` — ${tr("data bermula {d}", { d: fmtDate(d.hourly_from) })}` : ""}.
            </p>
          );
        const agg = Array.from({ length: 24 }, (_, h) => ({
          h, gmv: sum(rows.filter((r) => r.hour === h), (r) => r.gmv), items: sum(rows.filter((r) => r.hour === h), (r) => r.items_sold),
          cost: sum(spend.filter((r) => r.hour === h), (r) => r.cost), adGmv: sum(spend.filter((r) => r.hour === h), (r) => r.ad_gmv),
        }));
        const days = new Set(rows.map((r) => r.date)).size;
        const top = [...agg].filter((a) => a.gmv > 0).sort((a, b) => b.gmv - a.gmv).slice(0, 3);
        const max = Math.max(1, ...agg.map((a) => Math.max(a.gmv, a.cost)));
        const raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
        const stepV = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
        const top2 = Math.ceil(max / stepV) * stepV;
        const ticks = Array.from({ length: Math.round(top2 / stepV) + 1 }, (_, i) => i * stepV);
        const W = Math.max(200, chartW), H = 220, L = 52, R = 8, T = 10, B = 24;
        const pw = (W - L - R) / 24, bw = Math.max(3, (pw - 6) / 2);
        const sc = (H - T - B) / top2;
        const a = hover != null ? agg[hover] : null;
        const SER = [
          { k: "gmv" as const, label: tr("GMV kedai"), color: "#257de0" },
          { k: "cost" as const, label: tr("Spend GMV Max LIVE"), color: "#f47230" },
        ].filter((x) => !off || x.k === "gmv");
        return (
          <>
            {off && <AdsHint goTab={goTab} />}
            {lag}
            <div className="grid gap-2 md:grid-cols-3">
              {top.map((s, i) => (
                <div key={s.h} className="min-w-0 rounded-xl border border-line bg-white/70 p-3">
                  <p className="text-xs font-bold text-muted-fg">#{i + 1} {tr("jam kedai")}</p>
                  <p className="font-extrabold text-ink">{hh2(s.h)}–{String(s.h).padStart(2, "0")}:59</p>
                  <p className="text-sm tabular-nums text-ink">{off
                    ? tr("GMV kedai {g} · {n} item", { g: fmtRM(s.gmv), n: fmtNum(s.items) })
                    : tr("GMV kedai {g} · spend LIVE {c}", { g: fmtRM(s.gmv), c: fmtRM(s.cost) })}</p>
                </div>
              ))}
            </div>
            <div className="glass rounded-2xl p-4">
              <p className="mb-1 text-sm font-bold text-ink">{tr("GMV kedai vs spend GMV Max LIVE — ikut jam (RM, {n} hari)", { n: days })}</p>
              <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
                {SER.map((s) => (
                  <span key={s.k} className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden="true" />{s.label}
                  </span>
                ))}
              </div>
              <div ref={chartBox}>
              <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={tr("GMV kedai dan spend GMV Max LIVE ikut jam")}
                onMouseLeave={() => setHover(null)}>
                {ticks.map((t) => (
                  <g key={t}>
                    <line x1={L} x2={W - R} y1={H - B - t * sc} y2={H - B - t * sc} stroke="#e2e8f0" strokeWidth={1} />
                    <text x={L - 6} y={H - B - t * sc + 4} textAnchor="end" fontSize={12} fill="#64748b">
                      {t >= 1000 ? `${(t / 1000).toFixed(t % 1000 ? 1 : 0)}k` : Number.isInteger(t) ? t : t.toFixed(1)}
                    </text>
                  </g>
                ))}
                {agg.map((x) => (
                  <g key={x.h}>
                    {hover === x.h && <rect x={L + pw * x.h} y={T} width={pw} height={H - T - B} fill="#0f172a" opacity={0.04} />}
                    {SER.map((s, j) => {
                      const v = x[s.k];
                      if (v <= 0) return null;
                      const bh = Math.max(1.5, v * sc), xx = L + pw * x.h + 2 + j * (bw + 2), y = H - B - bh, r = Math.min(3, bh, bw / 2);
                      return <path key={s.k} fill={s.color} d={`M${xx},${H - B} V${y + r} Q${xx},${y} ${xx + r},${y} H${xx + bw - r} Q${xx + bw},${y} ${xx + bw},${y + r} V${H - B} Z`} />;
                    })}
                    {x.h % (W - L - R < 480 ? 6 : 3) === 0 && <text x={L + pw * x.h + pw / 2} y={H - 7} textAnchor="middle" fontSize={12} fill="#64748b">{hh2(x.h)}</text>}
                    <rect x={L + pw * x.h} y={T} width={pw} height={H - T} fill="transparent" tabIndex={0}
                      onMouseEnter={() => setHover(x.h)} onFocus={() => setHover(x.h)}
                      aria-label={`${hh2(x.h)}: ${off ? tr("GMV kedai {g}", { g: fmtRM(x.gmv) }) : tr("GMV kedai {g}, spend {c}", { g: fmtRM(x.gmv), c: fmtRM(x.cost) })}`} />
                  </g>
                ))}
              </svg>
              </div>
              <p className="min-h-[1rem] text-xs text-ink">
                {a ? <><b>{hh2(a.h)}–{String(a.h).padStart(2, "0")}:59</b> · {off
                  ? tr("GMV kedai {g} · {n} item", { g: fmtRM(a.gmv), n: fmtNum(a.items) })
                  : tr("GMV kedai {g} · spend GMV Max LIVE {c} · GMV iklan LIVE {ad} · ROAS gabungan {r} · {n} item", {
                    g: fmtRM(a.gmv), c: fmtRM(a.cost), ad: fmtRM(a.adGmv), r: a.cost > 0 ? fmtRoas(roas(a.gmv, a.cost)) : "—", n: fmtNum(a.items),
                  })}</>
                  : <span className="text-muted-fg">{tr("Hala tetikus / tab ke jam untuk butiran.")}</span>}
              </p>
            </div>
            <Note>
              {tr("GMV kedai ikut jam = TikTok Shop Analytics (Get Shop Performance Per Hour — semua sumber, termasuk organik, masa nyata untuk hari ini; TikTok beri 7 hari terakhir, sistem simpan setiap hari sejak sambungan). Spend = laporan GMV Max LIVE ikut jam (stat_time_hour); kempen Product GMV Max tiada laporan ikut jam. Dijumlah ikut jam-dalam-hari untuk julat yang dipilih.")}
            </Note>
          </>
        );
      }}
    </ShopSection>
  );
}

/* ── Ranking / Creator: every creator in the shop (LIVE + video) ─── */

type ShopCreator = {
  username: string; nickname: string | null; types: string | null; author_type: string | null; lives: number; secs: number;
  gmv: number; items_sold: number; orders: number; viewers: number; views: number; posts: number; video_gmv: number;
  video_views: number; spend: number; ad_gmv: number; aff?: string | null;
};
/** LIVE account_type (OFFICIAL_ACCOUNTS…) and video author_type (OFFICIAL / AFFILIATE…) → one label set. */
export const accLabel = (tr: TFn, v: string) => {
  const k = v.trim().toUpperCase();
  const full = k.endsWith("_ACCOUNTS") ? k : `${k}_ACCOUNTS`;
  return ACC[full] ? tr(ACC[full]) : (k ? k.charAt(0) + k.slice(1).toLowerCase().replace(/_/g, " ") : "—");
};
const roasOf = <T,>(gmv: (r: T) => number, cost: (r: T) => number) => (rows: T[]) => roas(sum(rows, gmv), sum(rows, cost));

export function ShopCreatorRanking({ goTab, counts }: { goTab: (k: string) => void; counts?: boolean }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: ShopCreator[] }>("creators", from, to);
  const { win } = useWindow();
  // Time window: the LIVE columns are recounted from the LIVEs that overlap it (video columns stay full-day).
  const lv = useJson<LivesResp>(win.on ? `/api/brand/shop?view=lives&from=${from}&to=${to}` : null);
  const cols: Col<ShopCreator>[] = [
    { key: "acc", label: "Creator", get: (r) => r.username,
      render: (r) => (<div className="flex max-w-[220px] items-center gap-2"><CreatorAvatar username={r.username} />
        <AccLabel username={r.username} aff={r.aff} sub={r.nickname && r.nickname !== r.username ? r.nickname : null} /></div>) },
    { key: "type", label: t("Jenis"), get: (r) => (r.types ? r.types.split(",").map((x) => accLabel(t, x)).join(", ") : r.author_type ? accLabel(t, r.author_type) : "—") },
    { key: "lives", label: "LIVE", get: (r) => r.lives, fmt: "num", right: true, total: true },
    { key: "hours", label: t("Jam LIVE"), get: (r) => r.secs, fmt: "dur", right: true, total: true },
    { key: "gmv", label: "GMV LIVE", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "items", label: t("Item terjual"), get: (r) => r.items_sold, fmt: "num", right: true, total: true },
    { key: "viewers", label: t("Penonton"), get: (r) => r.viewers, fmt: "num", right: true, total: true },
    { key: "spend", label: t("Spend iklan LIVE"), get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "roas", label: t("ROAS iklan"), get: (r) => (r.spend > 0 ? roas(r.ad_gmv, r.spend) : null),
      render: (r) => (r.spend > 0 ? fmtRoas(roas(r.ad_gmv, r.spend)) : <span className="text-muted-fg">—</span>), fmt: "roas", right: true,
      total: roasOf((r) => r.ad_gmv, (r) => r.spend) },
    { key: "roi", label: "GMV LIVE ÷ spend", get: (r) => (r.spend > 0 ? roas(r.gmv, r.spend) : null),
      render: (r) => (r.spend > 0 ? fmtRoas(roas(r.gmv, r.spend)) : <span className="text-muted-fg">—</span>), fmt: "roas", right: true,
      total: roasOf((r) => r.gmv, (r) => r.spend) },
    { key: "posts", label: t("Post video"), get: (r) => r.posts, fmt: "num", right: true, total: true },
    { key: "vgmv", label: t("GMV video"), get: (r) => r.video_gmv, fmt: "rm", right: true, total: true },
  ];
  return (
    <ShopSection res={res} goTab={goTab} from={from} uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE", "videos"]}
      what="ranking creator seluruh kedai (LIVE + video, organik + iklan)" title={t("Ranking creator — seluruh kedai (TikTok Shop)")}>
      {(d0) => {
        if (win.on && !lv.data) return lv.error ? <ErrorBox text={lv.error} retry={lv.reload} /> : <Loading />;
        const d = win.on ? { ...d0, rows: winCreators(d0.rows ?? [], lv.data?.rows ?? [], win, !!lv.data?.ads_ready) } : d0;
        return (
        <>
          {adsOff(d) && <AdsHint goTab={goTab} />}
          {counts && (() => {
            const rows = d.rows ?? [];
            const aff = rows.filter((r) => `${r.types ?? ""},${r.author_type ?? ""}`.toUpperCase().includes("AFFILIATE")).length;
            return (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Kpi Icon={Users} label={t("Creator (julat)")} value={fmtNum(rows.length)} />
                <Kpi Icon={Radio} label={t("Akaun LIVE")} value={fmtNum(rows.filter((r) => r.lives > 0).length)} sub={t("{n} LIVE", { n: sum(rows, (r) => r.lives) })} />
                <Kpi Icon={Video} label={t("Creator video")} value={fmtNum(rows.filter((r) => r.posts > 0).length)} sub={t("{n} video", { n: sum(rows, (r) => r.posts) })} />
                <Kpi Icon={Link2} label="Affiliate" value={fmtNum(aff)} />
              </div>
            );
          })()}
          <DataTable title={t("Creator — LIVE & video (organik + iklan)")} rows={d.rows ?? []} cols={keepCols(cols, adsOff(d))}
            csvName={`ranking-creator-kedai-${from}_${to}.csv`} minWidth={adsOff(d) ? 1000 : 1300} defaultSort={{ key: "gmv", dir: -1 }}
            rowKey={(r) => r.username} empty={t("Tiada LIVE atau video kedai dalam julat ini.")} />
          <Note>
            {t("Sumber: TikTok Shop Analytics — setiap LIVE (akaun rasmi, marketing & affiliate) dan setiap video kedai, ikut creator_username. Jam LIVE = tamat − mula. Penonton = jumlah penonton unik setiap LIVE. Spend iklan LIVE & ROAS iklan = room GMV Max LIVE pada akaun TikTok yang sama; GMV LIVE ÷ spend = semua GMV LIVE (organik + iklan) berbanding spend itu. Post video = bilangan video kedai creator itu yang ada data dalam julat.")}
            {win.on && " " + t("Slot masa: lajur LIVE dikira semula dari LIVE yang bertindih dengan slot (Spend = kempen GMV Max yang dipadankan pada LIVE itu); lajur video kekal jumlah sehari penuh.")}
          </Note>
        </>
        );
      }}
    </ShopSection>
  );
}

/** Creator rows with the LIVE columns recounted from the LIVEs in the time window (creators without one drop out). */
function winCreators(rows: ShopCreator[], lives: ShopLive[], win: TimeWin, ads: boolean): ShopCreator[] {
  const m = new Map<string, { lives: number; secs: number; gmv: number; items_sold: number; orders: number; viewers: number; views: number; spend: number; ad_gmv: number }>();
  for (const l of lives) {
    if (!inWindow(win, l.started_at, l.ended_at)) continue;
    const k = (l.creator_username || l.creator_nickname || "").toLowerCase();
    const a = m.get(k) ?? { lives: 0, secs: 0, gmv: 0, items_sold: 0, orders: 0, viewers: 0, views: 0, spend: 0, ad_gmv: 0 };
    const matched = ads && !!l.ad_match;
    a.lives += 1; a.secs += liveSecs(l); a.gmv += l.gmv; a.items_sold += l.items_sold; a.orders += l.orders;
    a.viewers += l.viewers; a.views += l.views; a.spend += matched ? l.ad_cost : 0; a.ad_gmv += matched ? l.ad_gmv : 0;
    m.set(k, a);
  }
  return rows.filter((r) => m.has(r.username.toLowerCase())).map((r) => ({ ...r, ...m.get(r.username.toLowerCase())! }));
}

/* ── Reporting Sheet: 20-minute slots from per-minute LIVE curves ── */

type SheetSlot = { slot: number; viewers: number; peak: number; gmv: number; orders: number; views: number; minutes: number; lives: number };
type SheetHour = { hour: number; cost: number; cost_all: number; ad_gmv: number; bids: number[] | null };
type SheetLive = {
  live_id: string; account_type: string; title: string | null; creator_username: string | null;
  start: string; end: string | null; running: boolean; gmv: number; minutes_status: string | null;
};
type SheetResp = ShopBase & {
  date: string; days: { date: string; lives: number }[]; slots: SheetSlot[]; hours: SheetHour[]; lives: SheetLive[];
  /** LIVEs in the whole range by kind: per-minute curves exist only for the shop's own (official / marketing) LIVEs. */
  own_lives?: number; affiliate_lives?: number;
};

const pad2 = (n: number) => String(n).padStart(2, "0");
const h12 = (h: number) => `${h % 12 || 12}.00 ${h < 12 || h === 24 ? "AM" : "PM"}`;
/** Same 12 sessions × 6 slots as the marketer's Reporting Sheet ("8.00 PM - 10.00 PM", slots 8.1 … 8.6). */
const SHEET = Array.from({ length: 12 }, (_, i) => ({ i, label: `${h12(2 * i)} - ${h12(2 * i + 2)}` }));
const MIN_STATUS: Record<string, string> = { done: "", empty: "TikTok tiada data seminit", error: "gagal — cuba semula dalam 6 jam" };

export function ShopSheetSection({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const { win } = useWindow();
  const [day, setDay] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const pick = day && day >= from && day <= to ? `&date=${day}` : "";
  const res = useJson<SheetResp>(`/api/brand/shop?view=sheet&from=${from}&to=${to}${pick}`);
  return (
    <ShopSection res={res} goTab={goTab} from={from} realtime uses={["live minutes", "live OFFICIAL", "live MARKETING"]}
      what="Reporting Sheet 20 minit (LIVE rasmi & marketing)" title={t("Reporting Sheet — slot 20 minit (LIVE rasmi & marketing)")}>
      {(d) => {
        // Only affiliate LIVEs in the range: there will never be 20-minute data — say why instead of an empty sheet.
        if (d.own_lives === 0 && (d.affiliate_lives ?? 0) > 0)
          return (
            <>
              <p className="rounded-xl border border-line bg-white/70 px-4 py-3 text-sm text-ink">
                {t("Slot 20 minit perlukan LIVE dari akaun rasmi atau marketing kedai sendiri. Semua {n} LIVE kedai ini dalam julat ini ialah LIVE affiliate — jadual di bawah menunjukkan satu baris bagi setiap sesi LIVE.", { n: d.affiliate_lives })}
              </p>
              <SheetSessions from={from} to={to} />
            </>
          );
        // Time window: only the 20-minute slots / hours / 2-hour sessions that overlap it.
        const inSlots = (d.slots ?? []).filter((s) => spanInWindow(win, d.date, s.slot * 20, 20));
        const inHours = (d.hours ?? []).filter((h) => spanInWindow(win, d.date, h.hour * 60, 60));
        const slots = new Map(inSlots.map((s) => [s.slot, s]));
        const hours = new Map(inHours.filter((h) => h.cost > 0).map((h) => [h.hour, h]));
        const otherCost = sum(inHours, (h) => h.cost_all - h.cost);
        const lives = (d.lives ?? []).filter((l) => inWindow(win, `${d.date} ${l.start}:00`, l.end ? `${l.end < l.start ? addDays(d.date, 1) : d.date} ${l.end}:00` : null));
        const days = d.days ?? [];
        const used = SHEET.filter((ss) => spanInWindow(win, d.date, ss.i * 120, 120) && (all
          || [0, 1, 2, 3, 4, 5].some((j) => slots.has(ss.i * 6 + j)) || [0, 1].some((k) => hours.has(ss.i * 2 + k))));
        const tGmv = sum(inSlots, (s) => s.gmv), tCost = sum(inHours, (h) => h.cost);
        const tMin = sum(inSlots, (s) => s.minutes);
        const peak = Math.max(0, ...inSlots.map((s) => s.peak));
        const pending = lives.filter((l) => l.running || !l.minutes_status).length;
        const opts = days.some((x) => x.date === d.date) ? days : [{ date: d.date, lives: 0 }, ...days];
        const R = "px-2 py-1 text-right tabular-nums";
        return (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs font-semibold text-ink">
                {t("Tarikh")}
                <select className="input mt-1 block !py-1.5 text-sm" value={d.date} onChange={(e) => setDay(e.target.value)}>
                  {opts.map((x) => (
                    <option key={x.date} value={x.date}>{fmtDate(x.date)}{x.lives ? ` · ${x.lives} LIVE` : ` · ${t("tiada data seminit")}`}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 pb-1.5 text-xs text-ink">
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />{t("Tunjuk semua 12 sesi")}
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Kpi Icon={TrendingUp} label="G.Revenue (LIVE)" value={fmtRM(tGmv)} neutral />
              <Kpi Icon={Wallet} label="Cost (GMV Max LIVE)" value={fmtRM(tCost)} neutral />
              <Kpi Icon={Gauge} label="ROI" value={tCost > 0 && slots.size ? fmtRoas(roas(tGmv, tCost)) : "—"} neutral />
              <Kpi Icon={Users} label={t("Puncak penonton")} value={fmtNum(peak)} neutral />
              <Kpi Icon={Clock} label="D.Time" value={t("{h}j {m}m", { h: Math.floor(tMin / 60), m: tMin % 60 })} neutral />
              <Kpi Icon={Radio} label="LIVE" value={fmtNum(lives.length)} neutral />
            </div>
            {!slots.size && (
              <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
                {lives.length === 0
                  ? t("Tiada LIVE akaun rasmi / marketing pada {d}.", { d: fmtDate(d.date) })
                  : pending
                    ? t("{n} LIVE pada {d} belum ada data seminit — TikTok hanya beri selepas LIVE tamat; dikemas kini dalam ~10 minit.", { n: pending, d: fmtDate(d.date) })
                    : t("TikTok tiada data seminit untuk LIVE pada {d}.", { d: fmtDate(d.date) })}
              </p>
            )}
            {used.length > 0 && (
              <div className="overflow-x-auto rounded-2xl border border-line bg-white/70">
                <table className="w-full min-w-[820px] text-sm">
                  <caption className="sr-only">{t("Reporting Sheet {d} — slot 20 minit", { d: fmtDate(d.date) })}</caption>
                  <thead className="bg-primary/[0.06] text-xs text-ink">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">{t("Sesi")}</th>
                      <th className="px-2 py-2 text-left font-bold">{t("Masa")}</th>
                      <th className="px-2 py-2 text-right font-bold" title={t("Purata penonton seminit dalam slot")}>C.Viewers</th>
                      <th className="px-2 py-2 text-right font-bold">G.Revenue</th>
                      <th className="px-2 py-2 text-right font-bold" title={t("Spend GMV Max LIVE ikut jam")}>Cost</th>
                      <th className="px-2 py-2 text-right font-bold" title={t("G.Revenue jam itu ÷ Cost jam itu")}>ROI</th>
                      <th className="px-2 py-2 text-right font-bold">D.Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {used.flatMap((ss) => [0, 1, 2, 3, 4, 5].map((j) => {
                      const s = ss.i * 6 + j, h = Math.floor(s / 3), m = (s % 3) * 20;
                      const sl = slots.get(s), hr = hours.get(h);
                      return (
                        <tr key={s} className={j === 0 ? "border-t-2 border-line" : "border-t border-line/40"}>
                          {j === 0 && <th rowSpan={6} scope="rowgroup" className="whitespace-nowrap px-3 py-1 text-left align-top text-xs font-bold text-ink">{ss.label}</th>}
                          <td className="whitespace-nowrap px-2 py-1 text-xs tabular-nums text-ink">
                            {(2 * ss.i) % 12 || 12}.{j + 1} <span className="text-muted-fg">{pad2(h)}:{pad2(m)}–{pad2(h)}:{pad2(m + 19)}</span>
                          </td>
                          <td className={R} title={sl ? t("Puncak {p} · {v} views", { p: fmtNum(sl.peak), v: fmtNum(sl.views) }) : undefined}>{sl ? fmtNum(sl.viewers) : "—"}</td>
                          <td className={`${R} font-semibold text-ink`} title={sl ? `${fmtNum(sl.orders)} SKU orders` : undefined}>{sl ? fmtRM(sl.gmv) : "—"}</td>
                          {s % 3 === 0 && (
                            <td rowSpan={3} className={`${R} border-x border-line/40 align-middle`}
                              title={hr ? t("GMV iklan LIVE {v}", { v: fmtRM(hr.ad_gmv) }) : undefined}>{hr ? fmtRM(hr.cost) : "—"}</td>
                          )}
                          {s % 3 === 0 && (
                            <td rowSpan={3} className={`${R} border-r border-line/40 align-middle`}>
                              {hr && hr.cost > 0 ? fmtRoas(roas(sum([0, 1, 2], (k) => slots.get(h * 3 + k)?.gmv ?? 0), hr.cost)) : "—"}
                            </td>
                          )}
                          <td className={R}>{sl ? `${sl.minutes} min` : "—"}</td>
                        </tr>
                      );
                    }))}
                  </tbody>
                  <tfoot className="border-t-2 border-line bg-primary/[0.04] text-xs font-bold text-ink">
                    <tr>
                      <td className="px-3 py-2" colSpan={2}>{t("Jumlah")}</td>
                      <td className={R}>{t("puncak {n}", { n: fmtNum(peak) })}</td>
                      <td className={R}>{fmtRM(tGmv)}</td>
                      <td className={R}>{fmtRM(tCost)}</td>
                      <td className={R}>{tCost > 0 ? fmtRoas(roas(tGmv, tCost)) : "—"}</td>
                      <td className={R}>{tMin} min</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {otherCost > 0.005 && (
              <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-xs text-ink">
                {t("GMV Max LIVE juga berbelanja {c} pada {d} untuk akaun lain (bukan akaun LIVE rasmi / marketing kedai, cth. affiliate) — tidak dikira dalam Cost & ROI di atas. Lihat jadual ikut jam di bawah.", { c: fmtRM(otherCost), d: fmtDate(d.date) })}
              </p>
            )}
            <SheetSessions from={from} to={to} />
            {lives.length > 0 && (
              <ul className="flex flex-wrap gap-2 text-xs">
                {lives.map((l) => (
                  <li key={l.live_id} className="rounded-lg border border-line bg-white/70 px-2.5 py-1 text-ink">
                    <b className="pv">@{l.creator_username ?? "—"}</b> ·{ACC[l.account_type] ? t(ACC[l.account_type]) : l.account_type} · {l.start}–{l.end ?? t("sedang LIVE")} · {fmtRM(l.gmv)}
                    {l.running ? ` · ${t("belum tamat")}` : !l.minutes_status ? ` · ${t("menunggu data seminit")}`
                      : MIN_STATUS[l.minutes_status] ? ` · ${t(MIN_STATUS[l.minutes_status])}` : ""}
                  </li>
                ))}
              </ul>
            )}
            <Note>
              {t("Sumber: TikTok Shop Analytics (LIVE Performance Per Minute) — hanya LIVE akaun rasmi & marketing yang sudah tamat (7 hari terakhir semasa disambung, kemudian setiap LIVE baharu); LIVE affiliate tiada data seminit. C.Viewers = purata penonton seminit dalam slot (LIVE serentak dijumlahkan; puncak dalam tooltip). G.Revenue = GMV LIVE semua sumber (organik + iklan). D.Time = minit LIVE dalam slot. Cost ikut jam (GMV Max LIVE, stat_time_hour) bagi kempen pada akaun LIVE rasmi / marketing kedai sahaja — satu nilai untuk 3 slot jam itu; ROI = G.Revenue jam itu ÷ Cost. Jadual ikut sesi = satu baris setiap LIVE (termasuk affiliate) dari Seller Center + GMV Max.")}
            </Note>
          </>
        );
      }}
    </ShopSection>
  );
}

/**
 * Reporting Sheet per LIVE session: one row per LIVE (affiliate included) from Seller Center,
 * with GMV Max Cost / LIVE views when the LIVE matched a GMV Max LIVE campaign. Used when the
 * 20-minute curves don't exist (TikTok gives per-minute data only for the shop's own LIVEs).
 */
type SessRow = ShopLive & { secs: number; cv: number; spend: number | null; adGross: number | null };
function SheetSessions({ from, to }: { from: string; to: string }) {
  const t = useT();
  const res = useShop<LivesResp>("lives", from, to);
  const { win } = useWindow();
  const ads = !!res.data?.ads_ready;
  const rows: SessRow[] = (res.data?.rows ?? []).filter((l) => inWindow(win, l.started_at, l.ended_at)).map((l) => {
    const matched = ads && !!l.ad_match;
    return {
      ...l, secs: liveSecs(l), cv: matched && (l.ad_views ?? 0) > 0 ? l.ad_views! : l.views,
      spend: matched ? l.ad_cost : null, adGross: matched ? l.ad_gmv : null,
    };
  });
  if (res.error) return <ErrorBox text={res.error} retry={res.reload} />;
  if (!res.data) return <Loading />;
  if (!rows.length) return null;
  const hm = (w: string | null) => (w ? w.slice(11, 16) : "");
  const cols: Col<SessRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "sesi", label: t("Sesi"), get: (r) => SHEET[Math.floor(Number(r.started_at.slice(11, 13)) / 2)]?.label ?? null, className: "whitespace-nowrap text-xs" },
    { key: "masa", label: t("Masa"), get: (r) => r.started_at,
      render: (r) => <span className="whitespace-nowrap tabular-nums">{hm(r.started_at)}–{r.ended_at ? hm(r.ended_at) : t("sedang LIVE")}</span> },
    { key: "acc", label: "Live User", get: (r) => r.creator_username || r.creator_nickname,
      render: (r) => (
        <div className="flex min-w-0 items-center gap-2">
          <CreatorAvatar username={r.creator_username || r.creator_nickname} />
          <AccLabel username={r.creator_username || r.creator_nickname} aff={r.aff} />
        </div>
      ) },
    { key: "cv", label: "C.Viewers", get: (r) => r.cv, fmt: "num", right: true, total: true },
    { key: "gmv", label: "G.Revenue", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "cost", label: "Cost", get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "roi", label: "ROI", get: (r) => (r.spend && r.spend > 0 ? roas(r.adGross ?? 0, r.spend) : null), fmt: "roas", right: true,
      total: (rs: SessRow[]) => roas(sum(rs, (r) => r.adGross ?? 0), sum(rs, (r) => r.spend ?? 0)) },
    { key: "dt", label: "D.Time", get: (r) => r.secs, fmt: "dur", right: true, total: true },
  ];
  return (
    <>
      <DataTable title={t("Reporting Sheet — ikut sesi LIVE")} rows={rows} cols={cols} csvName={`reporting-sheet-sesi-${from}_${to}.csv`}
        minWidth={1020} defaultSort={{ key: "masa", dir: -1 }} rowKey={(r) => r.live_id} />
      <Note>
        {t("Satu baris setiap LIVE (rasmi, marketing & affiliate). G.Revenue = GMV LIVE Seller Center (organik + iklan). C.Viewers = LIVE views GMV Max bila LIVE dipadankan dengan kempen GMV Max, jika tidak penonton Seller Center. Cost & ROI = kempen GMV Max LIVE yang dipadankan (ROI = gross revenue GMV Max ÷ Cost, sama seperti Report LIVE); — = tiada padanan. D.Time = tempoh LIVE.")}
      </Note>
    </>
  );
}

/* ── Hint / links for tabs that only gain organic context ───────── */

/**
 * Not connected: the "Sambung TikTok Shop" hint. Connected: nothing — unless
 * `from` is given and the range has no T+1 shop data yet, then the T+1 note
 * (so missing shop-based alerts don't read as "all clear").
 */
export function ShopBaseHint({ goTab, what, from }: { goTab: (k: string) => void; what: string; from?: string }) {
  const t = useT();
  const res = useShop<ShopBase>("base");
  if (!res.data) return null;
  if (!ready(res.data)) return <ShopHint base={res.data} goTab={goTab} what={what} />;
  const shop = res.data.shop!;
  if (!from || !t1Pending(shop, from)) return null;
  const w = t(what);
  const cap = w.charAt(0).toUpperCase() + w.slice(1);
  return <T1Pending shop={shop} lead={`${cap}:`} />;
}

/** Links to the whole-shop product / video tabs (or the hint). */
export function ShopLinks({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const res = useShop<ShopBase>("base");
  if (!res.data) return null;
  if (!ready(res.data)) return <ShopHint base={res.data} goTab={goTab} what="produk & video seluruh kedai (organik + affiliate)" />;
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/15 bg-primary/[0.03] px-4 py-2 text-sm text-ink">
      <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      {t("Termasuk jualan organik & affiliate (TikTok Shop):")}
      <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => goTab("kedai-produk")}>
        <PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />{t("Produk Kedai")}
      </button>
      <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => goTab("kedai-video")}>
        <Video className="h-3.5 w-3.5" aria-hidden="true" />{t("Video Kedai")}
      </button>
    </p>
  );
}

/* ── Ringkasan: organic share of LIVE ───────────────────────────── */

export function ShopLiveShare({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useShop<LivesResp>("lives", from, to);
  return (
    <ShopSection res={res} goTab={goTab} from={from} live uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE", "hourly"]} what="bahagian LIVE organik vs iklan" title={t("LIVE seluruh kedai — organik vs iklan")}>
      {(d) => <LiveSplit rows={d.rows ?? []} goTab={goTab} off={adsOff(d)} />}
    </ShopSection>
  );
}

/** Seconds a shop LIVE ran (end − start); 0 while TikTok has no end time for it. */
/**
 * LIVE duration in seconds. Times are Malaysia wall clock; a LIVE still on air counts up to now (MYT),
 * but only if it started in the last 24 h — an old row TikTok never closed must not inflate totals.
 */
export const liveSecs = (r: { started_at: string; ended_at: string | null }) => {
  const start = Date.parse(`${r.started_at.replace(" ", "T").slice(0, 19)}Z`);
  if (r.ended_at) return Math.max(0, (Date.parse(`${r.ended_at.replace(" ", "T").slice(0, 19)}Z`) - start) / 1000);
  const nowWall = Date.now() + 8 * 3600_000;
  return nowWall - start < 24 * 3600_000 ? Math.max(0, (nowWall - start) / 1000) : 0;
};
export const hoursMins = (secs: number) => { const m = Math.round(secs / 60); return { h: Math.floor(m / 60), m: m % 60 }; };

function LiveSplit({ rows, goTab, off, connect }: {
  rows: ShopLive[]; goTab?: (k: string) => void; off?: boolean; connect?: (k: string) => void;
}) {
  const t = useT();
  const gmv = sum(rows, (r) => r.gmv);
  if (off) {
    // No GMV Max data: count + GMV are real; the ads / organic split is unknown (never shown as 0 or "Organik").
    return (
      <div className="space-y-3">
        <AdsHint goTab={connect ?? goTab} />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Kpi Icon={Radio} label={t("LIVE kedai")} value={fmtNum(rows.length)} sub={`GMV ${fmtRM(gmv)}`} />
          <Kpi Icon={ShoppingBag} label={t("Pesanan")} value={fmtNum(sum(rows, (r) => r.orders))} />
          <Kpi Icon={Eye} label="Views" value={fmtNum(sum(rows, (r) => r.views))} />
          <Kpi Icon={Users} label={t("Penonton")} value={fmtNum(sum(rows, (r) => r.viewers))} />
          <Kpi Icon={Clock} label={t("Jam LIVE")} value={t("{h}j {m}m", hoursMins(sum(rows, liveSecs)))} />
        </div>
        {goTab && rows.length > 0 && (
          <p className="flex text-xs">
            <button className="ml-auto cursor-pointer text-primary underline-offset-2 hover:underline" onClick={() => goTab("live-organik")}>
              {t("Lihat setiap LIVE →")}
            </button>
          </p>
        )}
      </div>
    );
  }
  const ads = rows.filter((r) => r.source === "Iklan");
  const org = rows.filter((r) => r.source === "Organik");
  const organicEst = sum(rows, (r) => r.organic_est);
  const adGmv = sum(ads, (r) => r.ad_gmv);
  const gaps = rows.filter((r) => r.gap_hours.length > 0).length;
  const share = pct(organicEst, gmv);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Kpi Icon={Radio} label={t("LIVE kedai")} value={fmtNum(rows.length)} sub={`GMV ${fmtRM(gmv)}`} />
        <Kpi Icon={Megaphone} label={t("LIVE dengan iklan")} value={fmtNum(ads.length)} sub={t("GMV kedai {g} · iklan {a}", { g: fmtRM(sum(ads, (r) => r.gmv)), a: fmtRM(adGmv) })} />
        <Kpi Icon={ShoppingBag} label={t("LIVE organik")} value={fmtNum(org.length)} sub={`GMV ${fmtRM(sum(org, (r) => r.gmv))}`} />
        <Kpi Icon={Sprout} label={t("GMV organik (anggaran)")} value={fmtRM(organicEst)} sub={t("{p} daripada GMV LIVE kedai", { p: fmtPct(share) })} />
        <Kpi Icon={AlertTriangle} label={t("Jurang iklan")} value={fmtNum(gaps)} sub={t("LIVE berjalan tanpa spend iklan")} />
      </div>
      {gmv > 0 && (
        <div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img"
            aria-label={t("Iklan {a}, organik {o}", { a: fmtPct(100 - share), o: fmtPct(share) })}>
            <span style={{ width: `${100 - share}%`, background: "#257de0" }} />
            <span style={{ width: `${share}%`, background: "#f2a600", borderLeft: share > 0 && share < 100 ? "2px solid white" : undefined }} />
          </div>
          <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-ink">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#257de0" }} aria-hidden="true" />{t("Dari iklan GMV Max {p}", { p: fmtPct(100 - share) })}</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#f2a600" }} aria-hidden="true" />{t("Organik (anggaran)")} {fmtPct(share)}</span>
            {goTab && (
              <button className="ml-auto cursor-pointer text-primary underline-offset-2 hover:underline" onClick={() => goTab("live-organik")}>
                {t("Lihat setiap LIVE →")}
              </button>
            )}
          </p>
        </div>
      )}
    </div>
  );
}

/* ── LIVE group: every LIVE, Iklan / Organik, Jurang iklan ──────── */

export function ShopLivesTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const { from, to } = useRange();
  const res = useShop<LivesResp>("lives", from, to);
  const { win } = useWindow();
  const [acc, setAcc] = useState("");
  const [src, setSrc] = useState<"" | "Iklan" | "Organik" | "gap">("");
  // reasons / gap_note are composed on the server (lib/shopJoin) — tx() maps them (incl. the RM budget pattern).
  const reason = (s: string) => tx(s);
  const cols: Col<ShopLive>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.started_at, render: (r) => (
      <span className="whitespace-nowrap tabular-nums">{fmtDate(r.date)}<br />
        <span className="text-xs text-muted-fg">{r.started_at.slice(11, 16)}–{r.ended_at ? r.ended_at.slice(11, 16) : "?"}</span></span>
    ) },
    { key: "dur", label: t("Tempoh"), get: (r) => liveSecs(r), fmt: "dur", right: true, total: true },
    { key: "acc", label: t("Akaun"), get: (r) => r.creator_username, render: (r) => (
      <span className="flex max-w-[220px] items-center gap-2">
        <CreatorAvatar username={r.creator_username} />
        <AccLabel username={r.creator_username} aff={r.aff} sub={ACC[r.account_type] ? t(ACC[r.account_type]) : r.account_type} />
      </span>
    ) },
    { key: "src", label: t("Sumber"), get: (r) => t(r.source), render: (r) => r.source === "Iklan"
      ? <span className="chip bg-sky-100 text-sky-800" title={r.campaign_name ?? ""}><Megaphone className="h-3 w-3" aria-hidden="true" />{t("Iklan")}</span>
      : <span className="chip bg-yellow-100 text-yellow-800"><ShoppingBag className="h-3 w-3" aria-hidden="true" />{t("Organik")}</span> },
    { key: "gmv", label: t("GMV kedai"), get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "adg", label: t("GMV iklan"), get: (r) => r.ad_gmv, fmt: "rm", right: true, total: true },
    { key: "adc", label: t("Spend iklan"), get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
    { key: "org", label: t("Organik (anggaran)"), get: (r) => r.organic_est, fmt: "rm", right: true, total: true },
    { key: "orders", label: t("Pesanan"), get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "views", label: "Views", get: (r) => r.views, fmt: "num", right: true, total: true },
    // TikTok's 202609 LIVE list has no PCU: show the column only when some LIVE carries one (never a column of 0).
    ...((res.data?.rows ?? []).some((r) => Number(r.pcu) > 0)
      ? [{ key: "pcu", label: "PCU", get: (r: ShopLive) => r.pcu, fmt: "num" as const, right: true }]
      : []),
    { key: "gap", label: t("Jurang iklan"), get: (r) => r.gap_hours.length, render: (r) => r.gap_hours.length ? (
      <span className="block max-w-[260px] text-xs">
        <span className="chip bg-red-100 text-red-700">{t("Tiada spend {h}", { h: r.gap_hours.join(", ") })}</span>
        {r.reasons.length > 0 && <span className="mt-0.5 block text-muted-fg">{r.reasons.map(reason).join(" · ")}</span>}
      </span>
    ) : r.source === "Organik" && r.reasons.length ? (
      <span className="block max-w-[260px] text-xs text-muted-fg">{r.reasons.map(reason).join(" · ")}</span>
    ) : r.gap_note ? <span className="text-xs text-muted-fg">{tx(r.gap_note)}</span> : <span className="text-muted-fg">—</span> },
    { key: "match", label: t("Padanan iklan"), get: (r) => r.ad_match ?? "", render: (r) => (
      <span className="text-xs text-muted-fg">{r.ad_match === "id" ? t("ID LIVE sama") : r.ad_match ? t("akaun + masa") : "—"}</span>
    ) },
  ];
  return (
    <div className="space-y-4">
      <ShopTodayCard goTab={goTab} quiet />
      <ShopFrame res={res} goTab={goTab} from={from} to={to} lives uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE"]} what="setiap LIVE (rasmi, marketing & affiliate) dengan tanda Iklan / Organik">
        {(d) => {
          const off = adsOff(d);
          const all = (d.rows ?? []).filter((r) => inWindow(win, r.started_at, r.ended_at));
          const rows = all.filter((r) =>
            (!acc || r.account_type === acc) &&
            (off || !src || (src === "gap" ? r.gap_hours.length > 0 : r.source === src)));
          const byAcc = Object.keys(ACC).map((k) => {
            const xs = all.filter((r) => r.account_type === k);
            return { k, n: xs.length, gmv: sum(xs, (r) => r.gmv), ads: xs.filter((r) => r.source === "Iklan").length };
          });
          return (
            <>
              <LiveSplit rows={all} off={off} connect={goTab} />
              <div className="grid gap-3 md:grid-cols-3">
                {byAcc.map((a) => (
                  <div key={a.k} className="glass min-w-0 rounded-2xl p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-fg">{t("Akaun {acc}", { acc: t(ACC[a.k]) })}</p>
                    <p className="text-lg font-extrabold tabular-nums text-ink">{fmtRM(a.gmv)}</p>
                    <p className="text-xs text-muted-fg">{off
                      ? t(a.n === 1 ? "1 LIVE" : "{n} LIVE", { n: a.n })
                      : t("{n} LIVE · {a} dengan iklan · {o} organik", { n: a.n, a: a.ads, o: a.n - a.ads })}</p>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {[["", "Semua akaun"], ...Object.entries(ACC)].map(([k, l]) => (
                  <button key={k || "all"} onClick={() => setAcc(k)} aria-pressed={acc === k}
                    className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${acc === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
                    {t(l)}
                  </button>
                ))}
                {!off && <>
                  <span className="mx-1 w-px self-stretch bg-line" aria-hidden="true" />
                  {([["", "Semua"], ["Iklan", "Iklan"], ["Organik", "Organik (beg kuning)"], ["gap", "Jurang iklan"]] as const).map(([k, l]) => (
                    <button key={k || "all-src"} onClick={() => setSrc(k)} aria-pressed={src === k}
                      className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${src === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
                      {t(l)}
                    </button>
                  ))}
                </>}
              </div>
              <DataTable title={t("Setiap LIVE kedai")} subtitle={t("{n} daripada {total} LIVE", { n: rows.length, total: all.length })} rows={rows}
                cols={keepCols(cols, off)}
                csvName={`kedai-live-${from}_${to}.csv`} minWidth={off ? 900 : 1320} rowKey={(r) => r.live_id}
                defaultSort={{ key: "date", dir: -1 }}
                rowClass={(r) => (r.gap_hours.length ? "bg-red-50/40" : "")}
                empty={t("Tiada LIVE kedai dalam julat ini (LIVE hari ini disenaraikan dalam ~10 minit).")} />
              <Note>
                {off
                  ? t("Senarai LIVE dari TikTok Shop Analytics (Get Shop LIVE Performance List) untuk akaun rasmi, marketing & affiliate; LIVE hari ini disenaraikan dalam ~10 minit dan angkanya sementara sehingga esok.")
                  : t("Senarai LIVE dari TikTok Shop Analytics (Get Shop LIVE Performance List) untuk akaun rasmi, marketing & affiliate. Dipadankan dengan LIVE GMV Max ikut ID LIVE, atau akaun TikTok + masa bertindih. Tiada spend GMV Max = Organik. Organik (anggaran) = GMV kedai − GMV iklan (minimum 0). Jurang iklan = jam dalam LIVE tanpa spend kempen selepas iklan sudah berjalan (laporan GMV Max ikut jam); sebab hanya dinyatakan jika ada dalam data (bajet harian habis / kempen DISABLE / tiada kempen).")}
              </Note>
            </>
          );
        }}
      </ShopFrame>
    </div>
  );
}

/* ── Produk & Kreatif: products and videos ──────────────────────── */

export function ShopProductsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const range = useRange();
  const { res, from, to, fallback, dataTo } =
    useT1Shop<ShopBase & {
      rows: ProductRow[]; totals?: ProductTotals; cap?: number; prev: { gmv: number; orders: number; spend: number; ad_gmv: number };
    }>("products", range.from, range.to);
  const cols: Col<ProductRow>[] = [
    { key: "title", label: t("Produk"), get: (r) => r.title, render: (r) => (
      <span className="flex min-w-0 max-w-[280px] items-center gap-2">
        {r.image_url
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={r.image_url} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" loading="lazy" />
          : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted"><PackageSearch className="h-4 w-4 text-muted-fg" aria-hidden="true" /></span>}
        <span className="min-w-0">
          <span className="pv block truncate font-semibold text-ink" title={r.title ?? ""}>{r.title || r.product_id}</span>
          <span className="block font-mono text-xs text-muted-fg">{r.product_id}{r.status && r.status !== "LIVE" ? ` · ${r.status}` : ""}</span>
        </span>
      </span>
    ) },
    { key: "gmv", label: t("GMV kedai"), get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "orders", label: t("Pesanan"), get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "items", label: t("Item terjual"), get: (r) => r.items_sold, fmt: "num", right: true, total: true },
    { key: "imp", label: "Impressions", get: (r) => r.impressions, fmt: "num", right: true, total: true },
    { key: "clk", label: t("Klik"), get: (r) => r.clicks, fmt: "num", right: true, total: true },
    { key: "ctr", label: "CTR", get: (r) => pct(r.clicks, r.impressions), render: (r) => fmtPct(pct(r.clicks, r.impressions)), right: true },
    { key: "cr", label: t("Klik→pesanan"), get: (r) => pct(r.orders, r.clicks), render: (r) => fmtPct(pct(r.orders, r.clicks)), right: true },
    { key: "ac", label: t("Spend GMV Max"), get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
    { key: "ag", label: t("GMV iklan"), get: (r) => r.ad_gmv, fmt: "rm", right: true, total: true },
    { key: "aroas", label: t("ROAS iklan"), get: (r) => roas(r.ad_gmv, r.ad_cost), fmt: "roas", right: true },
    { key: "org", label: t("Organik (anggaran)"), get: (r) => Math.max(0, r.gmv - r.ad_gmv), fmt: "rm", right: true, total: true },
  ];
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} dataTo={dataTo} fallback={fallback} uses={["products"]} what="prestasi setiap produk (organik + iklan)">
      {(d) => {
        const off = adsOff(d);
        const rows = d.rows ?? [];
        // KPIs, counts and the table total row are over every product of the range, never the listed rows.
        const tot = d.totals ?? null;
        const gmv = tot ? tot.gmv : sum(rows, (r) => r.gmv);
        const spend = tot ? tot.ad_cost : sum(rows, (r) => r.ad_cost);
        const adGmv = tot ? tot.ad_gmv : sum(rows, (r) => r.ad_gmv);
        const orders = tot ? tot.orders : sum(rows, (r) => r.orders);
        const clicks = tot ? tot.clicks : sum(rows, (r) => r.clicks);
        const imps = tot ? tot.impressions : sum(rows, (r) => r.impressions);
        const nAll = tot ? tot.n : rows.length;
        return (
          <>
            {off && <AdsHint goTab={goTab} />}
            <div className={`grid grid-cols-2 gap-3 md:grid-cols-3 ${off ? "xl:grid-cols-4" : "xl:grid-cols-5"}`}>
              <Kpi Icon={PackageSearch} label={t("Produk terjual")} value={fmtNum(tot ? tot.sold : rows.filter((r) => r.gmv > 0).length)} sub={t("{n} produk ada trafik", { n: nAll })} />
              <Kpi Icon={Store} label={t("GMV produk (kedai)")} value={fmtRM(gmv)} cur={gmv} prev={d.prev.gmv} />
              {off ? <>
                <Kpi Icon={ShoppingBag} label={t("Pesanan")} value={fmtNum(orders)} cur={orders} prev={d.prev.orders} />
                <Kpi Icon={Percent} label="CTR" value={fmtPct(pct(clicks, imps))} sub={t("Klik ÷ impressions")} />
              </> : <>
                <Kpi Icon={Wallet} label={t("Spend GMV Max")} value={fmtRM(spend)} cur={spend} prev={d.prev.spend} neutral />
                <Kpi Icon={Megaphone} label={t("GMV dari iklan")} value={fmtRM(adGmv)} sub={t("{p} daripada GMV produk", { p: fmtPct(Math.min(100, pct(adGmv, gmv))) })} />
                <Kpi Icon={Sprout} label={t("Organik (anggaran)")} value={fmtRM(Math.max(0, gmv - adGmv))} />
              </>}
            </div>
            <DataTable title={t("Produk — seluruh kedai")} rows={rows} cols={keepCols(cols, off)} csvName={`kedai-produk-${from}_${to}.csv`}
              subtitle={nAll > rows.length
                ? t("{a} teratas (ikut GMV) daripada {b} produk; jumlah dikira dari semua produk.", { a: rows.length, b: nAll })
                : undefined}
              csvNote
              totals={tot ? {
                gmv: tot.gmv, orders: tot.orders, items: tot.items_sold, imp: tot.impressions, clk: tot.clicks,
                ac: tot.ad_cost, ag: tot.ad_gmv, org: tot.org,
              } : undefined}
              minWidth={off ? 1000 : 1300} rowKey={(r) => r.product_id} defaultSort={{ key: "gmv", dir: -1 }} />
            <Note>
              {t("Prestasi produk dari TikTok Shop Analytics (Get Shop Product Performance List, semua sumber trafik — top 200 produk sehari). Spend & GMV iklan = laporan produk GMV Max untuk ID produk yang sama. Organik = GMV kedai − GMV iklan, minimum 0 (anggaran).")}
            </Note>
          </>
        );
      }}
    </ShopFrame>
  );
}

/** Video cards that play in place (TikTok embed player), GMV first; "more" pages 12 at a time. */
function VideoGrid({ rows, demo, n, onMore, onOpen, title, subtitle, csv }: {
  rows: VideoRow[]; demo: boolean; n: number; onMore?: () => void; onOpen: (r: VideoRow) => void;
  title: string; subtitle?: string; csv?: () => void;
}) {
  const t = useT();
  return (
    <section className="space-y-3" aria-label={title}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-ink">{title}</p>
          <p className="text-xs text-muted-fg">{subtitle ?? t("{n} video", { n: rows.length })} · {t("tekan ▶ pada kad untuk main di sini")}</p>
        </div>
        {csv && (
          <button className="btn-ghost !py-1.5 text-xs" onClick={csv}>Export CSV</button>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="glass rounded-2xl p-6 text-center text-sm text-muted-fg">{t("Tiada data dalam julat tarikh ini.")}</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
          {rows.slice(0, n).map((r) => (
            <VideoCard key={r.video_id} v={playable(r, demo)} onExpand={() => onOpen(r)}>
              <VideoStats items={[["GMV", fmtRM(r.gmv)], ["Views", fmtNum(r.views)], [t("Pesanan SKU"), fmtNum(r.sku_orders)], [t("Produk"), r.product_name || "—", true]]} />
            </VideoCard>
          ))}
        </div>
      )}
      {onMore && rows.length > n && (
        <div className="text-center">
          <button className="btn-ghost !py-2 text-xs" onClick={onMore}>{t("Tunjuk lagi ({n} lagi)", { n: rows.length - n })}</button>
        </div>
      )}
    </section>
  );
}

export function ShopVideosTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const range = useRange();
  const { res, from, to, fallback, dataTo } = useT1Shop<VideosResp>("videos", range.from, range.to);
  const [only, setOnly] = useState<"" | "ads" | "organic">("");
  const [asCards, setAsCards] = useState(false);
  const [open, setOpen] = useState<VideoRow | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const more = useMore();
  const demo = !!res.data?.shop?.demo;
  const vc = videoCols(t, demo, setOpen);
  const inRange = t("Dikira dalam julat tarikh dipilih sahaja — bukan jumlah sepanjang hayat video di TikTok.");
  const cols: Col<VideoRow>[] = [
    vc.play,
    { key: "title", label: "Video", get: (r) => r.title, render: (r) => (
      <span className="block max-w-[260px]">
        <span className="block truncate font-semibold text-ink" title={r.title ?? ""}>{r.title || r.video_id}</span>
        <span className="block truncate text-xs text-muted-fg"><span className="pv">@{r.creator || "—"}</span>{r.author_type ? ` · ${accLabel(t, r.author_type)}` : ""}</span>
      </span>
    ) },
    { key: "src", label: t("Sumber"), get: (r) => (r.ad_cost > 0 ? t("Iklan") : t("Organik")), render: (r) => r.ad_cost > 0
      ? <span className="chip bg-sky-100 text-sky-800"><Megaphone className="h-3 w-3" aria-hidden="true" />{t("Iklan")}</span>
      : <span className="chip bg-yellow-100 text-yellow-800"><Sprout className="h-3 w-3" aria-hidden="true" />{t("Organik")}</span> },
    { key: "posted", label: t("Dipos"), get: (r) => r.posted_at, render: (r) => <span className="whitespace-nowrap text-xs tabular-nums">{r.posted_at ? fmtDate(r.posted_at.slice(0, 10)) : "—"}</span> },
    { key: "prod", label: t("Produk"), get: (r) => r.product_name, render: (r) => <span className="pv block max-w-[160px] truncate text-xs" title={r.product_name ?? ""}>{r.product_name || "—"}</span> },
    { key: "gmv", label: "GMV", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "sku", label: t("Pesanan SKU"), get: (r) => r.sku_orders, fmt: "num", right: true, total: true },
    { key: "views", label: "Views", get: (r) => r.views, fmt: "num", right: true, total: true },
    { key: "clk", label: t("Klik produk"), get: (r) => r.clicks, fmt: "num", right: true, total: true },
    { key: "likes", label: t("Likes (dalam tempoh)"), hint: inRange, get: (r) => r.likes, fmt: "num", right: true, total: true },
    { key: "comments", label: t("Komen (dalam tempoh)"), hint: inRange, get: (r) => r.comments, fmt: "num", right: true, total: true },
    { key: "shares", label: t("Share (dalam tempoh)"), hint: inRange, get: (r) => r.shares, fmt: "num", right: true, total: true },
    { key: "ac", label: t("Spend GMV Max"), get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
    vc.url,
  ];
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} dataTo={dataTo} fallback={fallback} uses={["videos"]} what="prestasi setiap video (organik + iklan, termasuk affiliate)">
      {(d) => {
        const off = adsOff(d);
        const all = d.rows ?? [];
        const rows = all.filter((r) => off || !only || (only === "ads" ? r.ad_cost > 0 : r.ad_cost <= 0));
        const promoted = all.filter((r) => r.ad_cost > 0);
        // Totals and counts over every video of the range (the list holds the top d.cap by GMV).
        const vt = d.totals ?? null;
        const sel = vt ? (off || !only ? vt.all : only === "ads" ? vt.ads : vt.org) : null;
        const cut = !!sel && rows.length < sel.n;
        const cutNote = cut ? t("{a} teratas (ikut GMV) daripada {b} video; jumlah dikira dari semua video.", { a: fmtNum(rows.length), b: fmtNum(sel!.n) }) : undefined;
        return (
          <>
            {off && <AdsHint goTab={goTab} />}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi Icon={Video} label={t("Video ada jualan/views")} value={fmtNum(vt ? vt.all.n : all.length)} />
              <Kpi Icon={Store} label={t("GMV video")} value={fmtRM(vt ? vt.all.gmv : sum(all, (r) => r.gmv))} />
              {off
                ? <Kpi Icon={ShoppingBag} label={t("Pesanan SKU")} value={fmtNum(vt ? vt.all.sku_orders : sum(all, (r) => r.sku_orders))} />
                : <Kpi Icon={Megaphone} label={t("Diiklankan (GMV Max)")} value={fmtNum(vt ? vt.ads.n : promoted.length)} sub={`GMV ${fmtRM(vt ? vt.ads.gmv : sum(promoted, (r) => r.gmv))}`} />}
              <Kpi Icon={Eye} label="Views" value={fmtNum(vt ? vt.all.views : sum(all, (r) => r.views))} />
            </div>
            <div className="flex flex-wrap gap-2">
              {([[false, "Jadual"], [true, "Kad video"]] as const).map(([k, l]) => (
                <button key={l} onClick={() => setAsCards(k)} aria-pressed={asCards === k}
                  className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${asCards === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
                  {t(l)}
                </button>
              ))}
              {!off && <span className="mx-1 w-px self-stretch bg-line" aria-hidden="true" />}
              {!off && ([["", "Semua"], ["ads", "Diiklankan"], ["organic", "Organik"]] as const).map(([k, l]) => (
                <button key={k || "all"} onClick={() => setOnly(k)} aria-pressed={only === k}
                  className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${only === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
                  {t(l)}
                </button>
              ))}
            </div>
            {asCards ? (
              <VideoGrid rows={[...rows].sort((a, b) => b.gmv - a.gmv)} demo={demo} n={more.n} onMore={more.more} onOpen={setOpen}
                title={t("Video — seluruh kedai")} subtitle={cutNote} />
            ) : (
              <DataTable title={t("Video — seluruh kedai")} subtitle={cut ? `${cutNote} · ${t("klik ▶ untuk main")}` : t("{n} video · klik ▶ untuk main", { n: rows.length })}
                csvNote={cutNote}
                rows={rows} cols={keepCols(cols, off)}
                totals={sel ? { gmv: sel.gmv, sku: sel.sku_orders, views: sel.views, clk: sel.clicks, likes: sel.likes, comments: sel.comments, shares: sel.shares, ac: sel.ad_cost } : undefined}
                csvName={`kedai-video-${from}_${to}.csv`} minWidth={off ? 1200 : 1420} rowKey={(r) => r.video_id}
                defaultSort={{ key: "gmv", dir: -1 }} />
            )}
            <VideoDialog row={open} demo={demo} onClose={close} />
            <Note>
              {t("Video dari TikTok Shop Analytics (Get Shop Video Performance List, semua jenis akaun termasuk affiliate — top 200 sehari). \"Iklan\" = video yang sama ada spend dalam laporan kreatif GMV Max pada julat ini.")}
              {" "}{t("Likes, Komen & Share (dalam tempoh) = dikira dalam julat tarikh dipilih sahaja, bukan jumlah sepanjang hayat video di TikTok.")}
              {" "}{t("\"Spend GMV Max\" = spend video yang ada aktiviti kedai dalam julat ini sahaja; jumlah spend semua video ada di Produk & Video Terbaik.")}
            </Note>
          </>
        );
      }}
    </ShopFrame>
  );
}

/* ── Sambungan: TikTok Shop card ────────────────────────────────── */

/** Why a reconnect is needed — short (data tabs) and full (Sambungan). */
const REAUTH_SHORT: Record<string, string> = {
  app: "aplikasi TikTok Shop NL Affiliate Army telah dikemas kini.",
  token: "TikTok menolak token semasa dibaharu.",
  revoked: "kebenaran ditarik balik oleh penjual.",
  expired: "kebenaran telah tamat.",
};
const REAUTH_FULL: Record<string, string> = {
  app: "Sambungan TikTok Shop kini menggunakan aplikasi rasmi baharu \"NL Affiliate Army\" (TikTok Shop Partner Center, kategori Marketing › Analytics & Reporting). Kebenaran lama diberi kepada aplikasi sebelum ini dan tidak boleh digunakan lagi — klik Sambung semula dan luluskan kebenaran sekali lagi di Seller Center. Kebenaran yang diminta sama: maklumat kedai + TikTok Shop Analytics sahaja.",
  token: "TikTok menolak token sambungan ini semasa cuba membaharuinya, jadi kemas kini dihentikan. Sambung semula dan luluskan kebenaran sekali lagi di Seller Center.",
  revoked: "Penjual telah menarik balik kebenaran aplikasi di Seller Center. Sambung semula untuk meneruskan kemas kini.",
  expired: "Tempoh kebenaran TikTok Shop telah tamat. Sambung semula untuk meneruskan kemas kini.",
};

const SHOP_ERR: Record<string, string> = {
  denied: "Kebenaran TikTok Shop dibatalkan. Jika app masih menunggu kelulusan TikTok, kedai sebenar belum boleh disambung.",
  state: "Pautan sambungan TikTok Shop tamat tempoh atau tidak sah. Sila cuba lagi.",
  session: "Sesi log masuk tidak sepadan. Log masuk sebagai brand ini dan cuba lagi.",
  config: "App TikTok Shop belum dikonfigurasi di server.",
  token: "TikTok Shop menolak kod kebenaran. Sila cuba sambung semula.",
  shops: "Tidak dapat membaca senarai kedai yang dibenarkan. Sila cuba lagi.",
  noshop: "Akaun ini tidak membenarkan sebarang kedai kepada app.",
};
/** Plain-Malay names for the Seller Center permissions (TikTok's id shown small beside it). */
const SHOP_SCOPE_NAME: Record<string, string> = {
  "seller.authorization.info": "Maklumat kedai",
  "data.shop_analytics.public.read": "Analytics kedai",
  "seller.promotion.info": "Promosi (baca)",
  "seller.promotion.write": "Promosi (urus)",
  "seller.growth.read": "Growth (baca)",
  "seller.growth.write": "Growth (urus)",
  "data.bestselling.public.read": "Pasaran — produk terlaris",
  "creator.data.live.read.public": "Pasaran — LIVE kreator",
  "seller.shoppable.carousel": "Karusel boleh beli",
};

type ShopPick = { shop_id: string; shop_name: string | null; region: string | null; seller_type: string | null; selected: boolean };

export function ShopConnectCard() {
  const t = useT();
  const tx = useText();
  const params = useSearchParams();
  const res = useShop<ShopBase>("base");
  const [busy, setBusy] = useState<string | null>(null);
  const [shops, setShops] = useState<ShopPick[] | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<{ ok: boolean; text: string; at: string } | null>(null);
  const d = res.data;
  const conn = d?.shop ?? null;
  const many = (conn?.shops ?? 0) > 1;
  // Some endpoints failed but others landed data (sync stays ok): amber, not red.
  const partial = !!conn && conn.last_sync_ok !== false && !!conn.last_error && !conn.needs_reauth;

  // Visible progress while "Kemas kini sekarang" runs (it can take up to ~45 s).
  useEffect(() => {
    if (busy !== "sync") return;
    setElapsed(0);
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [busy]);
  const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" });

  useEffect(() => {
    if (!many) return;
    let live = true;
    fetch("/api/tiktok-shop/shops", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { if (live) setShops(Array.isArray(j.shops) ? j.shops : []); })
      .catch(() => { if (live) setShops([]); });
    return () => { live = false; };
  }, [many, conn?.shop_id]);

  async function call(kind: string, url: string, body?: unknown) {
    setBusy(kind);
    try {
      const r = await fetch(url, {
        method: "POST", headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(tx(j.error) || t("Gagal."));
      return j;
    } finally {
      setBusy(null);
    }
  }
  async function connect() {
    try {
      const j = await call("connect", "/api/tiktok-shop/connect");
      if (j.url) { window.location.href = j.url; return; }
      toast(t("Kedai DEMO disambung"));
      res.reload();
    } catch (e: any) {
      await alertDialog({ title: t("Tidak berjaya"), text: e?.message || t("Ralat."), variant: "warning" });
    }
  }
  async function syncNow() {
    setResult(null);
    try {
      const j = await call("sync", "/api/tiktok-shop/sync");
      const text = tx(j.note) || t("Kemas kini selesai");
      setResult({ ok: !j.partial && !j.busy, text, at: clock() });
      toast(text);
      res.reload();
    } catch (e: any) {
      setResult({ ok: false, text: e?.message || t("Kemas kini gagal."), at: clock() });
      res.reload();
      await alertDialog({ title: t("Kemas kini gagal"), text: e?.message || t("Ralat."), variant: "warning" });
    }
  }
  async function disconnect() {
    const ok = await confirmDialog({
      title: t("Putuskan TikTok Shop?"),
      text: t("Token akan dipadam dan SEMUA data TikTok Shop yang disimpan untuk brand ini akan dipadam. Tindakan ini tidak boleh dibatalkan."),
      confirmText: t("Putuskan & padam"), danger: true,
    });
    if (!ok) return;
    try {
      await call("disconnect", "/api/tiktok-shop/disconnect");
      toast(t("TikTok Shop diputuskan, data dipadam"));
      setShops(null);
      res.reload();
    } catch (e: any) {
      await alertDialog({ title: t("Tidak berjaya"), text: e?.message || t("Ralat."), variant: "warning" });
    }
  }
  async function pick(id: string) {
    try {
      await call(`pick:${id}`, "/api/tiktok-shop/shops", { shop_id: id });
      toast(t("Kedai dipilih — sejarah 90 hari ditarik semula"));
      res.reload();
    } catch (e: any) {
      await alertDialog({ title: t("Tidak berjaya"), text: e?.message || t("Ralat."), variant: "warning" });
    }
  }

  const err = params.get("shop_err");
  return (
    <div className="glass min-w-0 rounded-2xl p-5">
      <div className="mb-3 flex items-center gap-2">
        <Store className="h-5 w-5 text-primary" aria-hidden="true" />
        <h2 className="text-base font-extrabold text-ink">TikTok Shop (Seller Center)</h2>
        <span className="chip shrink-0 whitespace-nowrap bg-primary/10 text-primary">{t("Langkah 1")}</span>
      </div>
      {params.get("shop") === "reconnected" && (
        <p className="mb-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />{t("TikTok Shop disambung semula — token baharu digunakan, semua data dan sejarah dikekalkan.")}
        </p>
      )}
      {params.get("shop") === "connected" && (
        <p className="mb-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />{t("TikTok Shop disambung — sejarah 90 hari sedang ditarik.")}
        </p>
      )}
      {err && (
        <p className="mb-3 flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{SHOP_ERR[err] ? t(SHOP_ERR[err]) : t("Sambungan TikTok Shop gagal.")}{params.get("shop_code") ? ` ${t("(kod TikTok {c})", { c: params.get("shop_code") })}` : ""}
        </p>
      )}
      {res.loading && !d ? (
        <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Memuatkan…")}</p>
      ) : res.error && !d ? (
        <ErrorBox text={res.error} retry={res.reload} />
      ) : !conn ? (
        <>
          <p className="mb-4 text-sm text-muted-fg">
            {t("Sambung kedai TikTok Shop anda untuk data")} <b>{t("organik")}</b>{t(": setiap LIVE (rasmi, marketing, affiliate — beg kuning), video, kad produk & GMV seluruh kedai.")}
            {" "}{t("Hanya")} <b>{t("analitik")}</b> {t("dibaca — tiada pesanan, kewangan atau data pembeli.")}
          </p>
          {pendingApp(d) ? (
            <>
              <p className="mb-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Menunggu konfigurasi app TikTok Shop — sambungan akan dibuka sebaik siap.")}
              </p>
              <button className="btn" disabled title={t("Menunggu konfigurasi app TikTok Shop")}>
                <Link2 className="h-4 w-4" aria-hidden="true" />{t("Sambung TikTok Shop")}
              </button>
            </>
          ) : (
            <>
              <button className="btn" onClick={connect} disabled={busy === "connect"}>
                {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
                {d?.shop_configured ? t("Sambung TikTok Shop") : t("Sambung TikTok Shop (MOD DEMO)")}
              </button>
              {!d?.shop_configured && (
                <p className="mt-2 text-xs text-muted-fg">{t("App TikTok Shop belum dikonfigurasi — butang ini menyambung kedai DEMO dengan data contoh.")}</p>
              )}
            </>
          )}
          <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-fg">
            <li>{t("Log masuk Seller Center sebagai pemilik kedai (atau pengguna dengan akses kebenaran app).")}</li>
            <li>{t("Kebenaran yang diminta: maklumat kedai, Analytics, Promosi, Growth dan Pasaran (produk & LIVE terlaris). Tiada pesanan, kewangan atau data pembeli.")}</li>
          </ul>
        </>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {conn.demo
              ? <span className="chip bg-amber-100 text-amber-800"><FlaskConical className="h-3 w-3" aria-hidden="true" />{t("DEMO")}</span>
              : conn.needs_reauth
                ? <span className="chip bg-amber-100 text-amber-900"><AlertTriangle className="h-3 w-3" aria-hidden="true" />{t("Perlu sambung semula")}</span>
                : <span className="chip bg-emerald-100 text-emerald-800"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />{t("Bersambung")}</span>}
            {conn.last_sync_ok === false && !conn.needs_reauth && <span className="chip bg-danger/10 text-danger">{t("Kemas kini ada ralat")}</span>}
            {partial && <span className="chip bg-amber-100 text-amber-800"><AlertTriangle className="h-3 w-3" aria-hidden="true" />{t("Sebahagian data gagal")}</span>}
          </div>
          <dl className="mb-3 grid grid-cols-2 gap-2 text-sm [&_dd]:break-words">
            <div><dt className="text-xs text-muted-fg">{t("Kedai")}</dt><dd className="font-semibold"><span className="pv">{conn.shop_name || "—"}</span>{conn.shop_region ? ` (${conn.shop_region})` : ""}</dd></div>
            <div><dt className="text-xs text-muted-fg">{t("Penjual")}</dt><dd className="pv font-semibold">{conn.seller_name || "—"}</dd></div>
            <div><dt className="text-xs text-muted-fg">{t("Dikemas kini pada")}</dt><dd className="font-semibold">{conn.last_sync_at ? `${fmtDate(conn.last_sync_at.slice(0, 10))} ${conn.last_sync_at.slice(11, 16)}` : "—"}</dd></div>
            <div><dt className="text-xs text-muted-fg">{t("Data sehingga (T+1)")}</dt><dd className="font-semibold">{conn.latest_available_date ? fmtDate(conn.latest_available_date) : "—"}</dd></div>
            <div><dt className="text-xs text-muted-fg">{t("Data bermula")}</dt><dd className="font-semibold">{conn.data_from ? fmtDate(conn.data_from) : "—"}</dd></div>
            {conn.expiring && <div><dt className="text-xs text-muted-fg">{t("Kebenaran tamat")}</dt><dd className="font-semibold text-amber-700">{fmtDate(conn.expiring)}</dd></div>}
          </dl>
          {!conn.demo && conn.shop_id && !conn.needs_reauth && <SyncBars sources={["shop"]} />}
          {conn.needs_reauth && !conn.demo && (
            <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
              <p className="flex items-center gap-2 font-extrabold"><RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />{t("Sila sambung semula TikTok Shop")}</p>
              <p className="mt-1">{t(REAUTH_FULL[conn.reauth ?? "expired"])}</p>
              {conn.reauth === "token" && conn.reauth_detail && <p className="mt-1 break-words text-xs">{t("Jawapan TikTok:")} {tx(conn.reauth_detail)}</p>}
              <p className="mt-1 text-xs">{t("Kedai yang sama: semua data dikekalkan dan hari yang tertinggal ditarik semula secara automatik.")}</p>
              {d?.shop_configured && (
                <button className="btn mt-2 !py-2" onClick={connect} disabled={!!busy}>
                  {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}{t("Sambung semula TikTok Shop")}
                </button>
              )}
            </div>
          )}
          {!conn.demo && !conn.needs_reauth && !!conn.missing_scopes?.length && d?.shop_configured && (
            <div id="shop-upgrade" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
              <p className="flex items-start gap-2 font-extrabold">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {conn.scopes_retry
                  ? t("TikTok belum memberi semua kebenaran kepada token ini")
                  : t("Kebenaran baharu tersedia — sambung semula untuk aktifkan Promosi & Pasaran")}
              </p>
              <p className="mt-1 text-xs">
                {conn.scopes_retry
                  ? t("Semasa sambung semula, log masuk sebagai pemilik kedai dan benarkan semua kebenaran yang diminta.")
                  : t("Data dan sejarah kedai dikekalkan — hanya token ditukar.")}
              </p>
              <p className="mt-1.5 text-xs">
                <b>{t("Belum diberi:")}</b> {conn.missing_scopes.map((s) => t(SHOP_SCOPE_NAME[s] ?? s)).join(", ")}
              </p>
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer text-muted-fg">{t("Lihat {n} ID kebenaran TikTok", { n: conn.missing_scopes.length })}</summary>
                <ul className="mt-1 space-y-0.5 break-all text-[11px] text-muted-fg">
                  {conn.missing_scopes.map((s) => <li key={s}>{t(SHOP_SCOPE_NAME[s] ?? s)} — {s}</li>)}
                </ul>
              </details>
              <button className="btn mt-2 !py-2" onClick={connect} disabled={!!busy}>
                {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}{t("Sambung semula")}
              </button>
            </div>
          )}
          {conn.last_error && !conn.needs_reauth && (
            <p className={`mb-3 break-words rounded-lg px-3 py-2 text-xs ${partial ? "border border-amber-300 bg-amber-50 text-amber-900" : "bg-danger/10 text-danger"}`}>
              {partial && <b>{t("Data lain berjaya dikemas kini; yang gagal:")} </b>}{tx(conn.last_error)}
            </p>
          )}
          {!conn.shop_id && (
            <p className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {t("Pilih kedai yang mahu dipaparkan di bawah untuk mula kemas kini.")}
            </p>
          )}
          {many && (
            <div className="mb-3 space-y-1">
              <p className="text-xs font-semibold text-muted-fg">{t("Kedai dibenarkan ({n}) — pilih satu:", { n: conn.shops })}</p>
              {shops === null ? (
                <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Memuatkan kedai…")}</p>
              ) : shops.map((s) => (
                <label key={s.shop_id} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input type="radio" name="tts-shop" checked={s.selected} disabled={!!busy} onChange={() => pick(s.shop_id)} />
                  <span className="min-w-0 truncate"><span className="pv">{s.shop_name || s.shop_id}</span> <span className="text-xs text-muted-fg">{s.region}</span></span>
                </label>
              ))}
            </div>
          )}
          {busy === "sync" && (
            <p className="mb-3 flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900" role="status" aria-live="polite">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
              <span>
                <b>{t("Sedang mengemas kini data TikTok Shop… {n}s", { n: elapsed })}</b>
                <span className="block text-xs">
                  {elapsed < 4 ? t("Menyemak kebenaran & token…") : elapsed < 12 ? t("Menarik LIVE hari ini & GMV kedai ikut jam…") : t("Menarik senarai harian LIVE, produk & video (T+1)…")}
                  {" "}{t("Boleh ambil masa sehingga 45 saat.")}
                </span>
              </span>
            </p>
          )}
          {result && busy !== "sync" && (
            <p className={`mb-3 flex items-start gap-2 rounded-xl px-3 py-2 text-sm ${result.ok ? "border border-emerald-200 bg-emerald-50 text-emerald-900" : "border border-amber-300 bg-amber-50 text-amber-900"}`} role="status" aria-live="polite">
              {result.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
              <span><b>{result.at}</b> · {result.text}</span>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button className="btn !py-2" onClick={syncNow} disabled={!!busy || conn.needs_reauth}>
              <RefreshCw className={`h-4 w-4 ${busy === "sync" ? "animate-spin" : ""}`} aria-hidden="true" />{busy === "sync" ? t("Refreshing…") : t("Refresh")}
            </button>
            {d?.shop_configured && (conn.demo || conn.expiring) && !conn.needs_reauth && (
              <button className="btn-ghost !py-2" onClick={connect} disabled={!!busy}>
                <Link2 className="h-4 w-4" aria-hidden="true" />{conn.demo ? t("Sambung kedai sebenar") : t("Sambung semula")}
              </button>
            )}
            <button className="btn-ghost !py-2 text-danger" onClick={disconnect} disabled={!!busy}>
              <Unplug className="h-4 w-4" aria-hidden="true" />{t("Putuskan")}
            </button>
          </div>
          <p className="mt-2 text-xs text-muted-fg">
            {t("Kemas kini automatik setiap ~10 minit: jumlah LIVE hari ini (masa nyata) setiap kali; senarai harian (T+1) setiap 3 jam; sambungan pertama menarik sejarah 90 hari (ikut jam & seminit: 7 hari terakhir — had TikTok; selepas itu disimpan setiap hari). Token dibaharu automatik sebelum tamat (7 hari).")}
          </p>
        </>
      )}
      <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-fg">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{t("Data dari TikTok Shop Analytics —")} <TrendingUp className="inline h-3 w-3" aria-hidden="true" /> {t("GMV, LIVE, video, produk;")} <Users className="inline h-3 w-3" aria-hidden="true" /> {t("tiada maklumat pembeli disimpan.")}</span>
      </p>
    </div>
  );
}

/* ── Sales · LIVE / Product from shop data (no GMV Max yet) ─────── */

export function ShopSalesDaily({ kind, goTab }: { kind: "LIVE" | "PRODUCT"; goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const live = kind === "LIVE";
  const res = useShop<SummaryResp>("summary", from, to);
  const lv = useJson<LivesResp>(live ? `/api/brand/shop?view=lives&from=${from}&to=${to}` : null);
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} uses={live ? ["shop", "live AFFILIATE"] : ["shop"]}
      what={live ? "jualan LIVE seluruh kedai" : "jualan video & kad produk seluruh kedai"}>
      {(d) => {
        const rows = d.rows ?? [];
        const p = d.prev;
        const shopGmv = sum(rows, (r) => r.gmv);
        if (live) {
          const per = new Map<string, { n: number; views: number; viewers: number; orders: number }>();
          for (const l of lv.data?.rows ?? []) {
            const a = per.get(l.date) ?? { n: 0, views: 0, viewers: 0, orders: 0 };
            a.n += 1; a.views += l.views; a.viewers += l.viewers; a.orders += l.orders;
            per.set(l.date, a);
          }
          type Line = DayRow & { n: number; views: number; viewers: number; lorders: number };
          const lines: Line[] = rows.map((r) => { const a = per.get(r.date); return { ...r, n: a?.n ?? 0, views: a?.views ?? 0, viewers: a?.viewers ?? 0, lorders: a?.orders ?? 0 }; });
          const gmv = sum(rows, (r) => r.live_gmv);
          const cols: Col<Line>[] = [
            { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
            { key: "gmv", label: "GMV LIVE", get: (r) => r.live_gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
            { key: "creator", label: t("LIVE creator"), get: (r) => r.creator_live_gmv, fmt: "rm", right: true, total: true },
            { key: "seller", label: t("LIVE kedai"), get: (r) => r.seller_live_gmv, fmt: "rm", right: true, total: true },
            { key: "share", label: t("% GMV kedai"), get: (r) => pct(r.live_gmv, r.gmv), render: (r) => fmtPct(pct(r.live_gmv, r.gmv)), right: true },
            { key: "n", label: "LIVE", get: (r) => r.n, fmt: "num", right: true, total: true },
            { key: "views", label: "Views", get: (r) => r.views, fmt: "num", right: true, total: true },
            { key: "viewers", label: t("Penonton"), get: (r) => r.viewers, fmt: "num", right: true, total: true },
            { key: "orders", label: t("Pesanan LIVE"), get: (r) => r.lorders, fmt: "num", right: true, total: true },
          ];
          return (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                <Kpi Icon={Radio} label="GMV LIVE" value={fmtRM(gmv)} cur={gmv} prev={p.live_gmv} sub={t("{p} daripada GMV kedai", { p: fmtPct(pct(gmv, shopGmv)) })} />
                <Kpi Icon={Users} label={t("LIVE creator")} value={fmtRM(sum(rows, (r) => r.creator_live_gmv))} />
                <Kpi Icon={Store} label={t("LIVE kedai")} value={fmtRM(sum(rows, (r) => r.seller_live_gmv))} />
                <Kpi Icon={Radio} label="LIVE" value={fmtNum(sum(lines, (r) => r.n))} />
                <Kpi Icon={Eye} label="Views" value={fmtNum(sum(lines, (r) => r.views))} />
              </div>
              <SpendGmvChart gmvOnly title={t("GMV LIVE harian — seluruh kedai (RM)")}
                periods={daysIn(d.shop?.data_from && d.shop.data_from > from ? d.shop.data_from : from, to).map((day) => {
                  const r = lines.find((x) => x.date === day);
                  return { key: day, label: dayLabel(day), spend: 0, gmv: r?.live_gmv ?? 0, note: r ? `${r.n} LIVE` : undefined };
                })} />
              <DataTable title={t("Sales · LIVE — ikut hari (TikTok Shop)")} rows={lines} cols={cols} csvName={`sales-live-kedai-${from}_${to}.csv`}
                minWidth={980} rowKey={(r) => r.date} defaultSort={{ key: "date", dir: -1 }}
                empty={t("Tiada data kedai dalam julat ini (analitik TikTok Shop ialah T+1).")} />
              <Note>
                {t("Sumber: TikTok Shop Analytics — GMV LIVE seluruh kedai sehari (semua sumber, organik + iklan; LIVE creator = affiliate, LIVE kedai = akaun rasmi / marketing). Bilangan LIVE, views, penonton & pesanan dari senarai LIVE kedai.")}
              </Note>
            </>
          );
        }
        type PLine = DayRow & { prod: number };
        const lines: PLine[] = rows.map((r) => ({ ...r, prod: r.video_gmv + r.card_gmv }));
        const prod = sum(lines, (r) => r.prod);
        const cols: Col<PLine>[] = [
          { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
          { key: "prod", label: t("Video + kad produk"), get: (r) => r.prod, fmt: "rm", right: true, total: true, className: "font-semibold" },
          { key: "video", label: t("GMV video"), get: (r) => r.video_gmv, fmt: "rm", right: true, total: true },
          { key: "cv", label: t("Video creator"), get: (r) => r.creator_video_gmv, fmt: "rm", right: true, total: true },
          { key: "sv", label: t("Video kedai"), get: (r) => r.seller_video_gmv, fmt: "rm", right: true, total: true },
          { key: "card", label: t("Kad produk"), get: (r) => r.card_gmv, fmt: "rm", right: true, total: true },
          { key: "share", label: t("% GMV kedai"), get: (r) => pct(r.prod, r.gmv), render: (r) => fmtPct(pct(r.prod, r.gmv)), right: true },
          { key: "orders", label: t("Pesanan kedai"), get: (r) => r.orders, fmt: "num", right: true, total: true },
        ];
        return (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi Icon={PackageSearch} label={t("Video + kad produk")} value={fmtRM(prod)} sub={t("{p} daripada GMV kedai", { p: fmtPct(pct(prod, shopGmv)) })} />
              <Kpi Icon={Video} label={t("GMV video")} value={fmtRM(sum(rows, (r) => r.video_gmv))} />
              <Kpi Icon={CreditCard} label={t("Kad produk")} value={fmtRM(sum(rows, (r) => r.card_gmv))} />
              <Kpi Icon={Store} label={t("GMV kedai")} value={fmtRM(shopGmv)} cur={shopGmv} prev={p.gmv} />
            </div>
            <SpendGmvChart gmvOnly title={t("GMV video + kad produk harian — seluruh kedai (RM)")}
              periods={daysIn(d.shop?.data_from && d.shop.data_from > from ? d.shop.data_from : from, to).map((day) => {
                const r = lines.find((x) => x.date === day);
                return { key: day, label: dayLabel(day), spend: 0, gmv: r?.prod ?? 0 };
              })} />
            <DataTable title={t("Sales · Product — ikut hari (TikTok Shop)")} rows={lines} cols={cols} csvName={`sales-product-kedai-${from}_${to}.csv`}
              minWidth={980} rowKey={(r) => r.date} defaultSort={{ key: "date", dir: -1 }}
              empty={t("Tiada data kedai dalam julat ini (analitik TikTok Shop ialah T+1).")} />
            <Note>
              {t("Sumber: TikTok Shop Analytics — GMV video & kad produk seluruh kedai sehari (semua sumber, organik + iklan), setara Sales · Product GMV Max (video + kad produk). Jualan LIVE tidak termasuk.")}
            </Note>
          </>
        );
      }}
    </ShopFrame>
  );
}

/* ── Produk & Video Terbaik from shop data (no GMV Max yet) ─────── */

export function ShopTopPV({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const range = useRange();
  const { res, from, to, fallback, dataTo } = useT1Shop<ShopBase & { rows: ProductRow[]; totals?: ProductTotals; prev: { gmv: number; orders: number } }>("products", range.from, range.to);
  // Videos can end a day earlier than products (T+1): they fall back to their own last day.
  const v1 = useT1Shop<VideosResp>("videos", range.from, range.to);
  const vr = v1.res;
  const [open, setOpen] = useState<VideoRow | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const demo = !!res.data?.shop?.demo;
  const pCols: Col<ProductRow>[] = [
    { key: "title", label: t("Produk"), get: (r) => r.title, render: (r) => (
      <span className="block max-w-[300px]">
        <span className="pv block truncate font-semibold text-ink" title={r.title ?? ""}>{r.title || r.product_id}</span>
        <span className="block font-mono text-xs text-muted-fg">{r.product_id}</span>
      </span>
    ) },
    { key: "gmv", label: t("GMV kedai"), get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "orders", label: t("Pesanan"), get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "items", label: t("Item terjual"), get: (r) => r.items_sold, fmt: "num", right: true, total: true },
    { key: "ctr", label: "CTR", get: (r) => pct(r.clicks, r.impressions), render: (r) => fmtPct(pct(r.clicks, r.impressions)), right: true },
  ];
  const vCols: Col<VideoRow>[] = [
    { key: "title", label: "Video", get: (r) => r.title, render: (r) => (
      <span className="block max-w-[280px]">
        <span className="block truncate font-semibold text-ink" title={r.title ?? ""}>{r.title || r.video_id}</span>
        <span className="block truncate text-xs text-muted-fg"><span className="pv">@{r.creator || "—"}</span>{r.author_type ? ` · ${accLabel(t, r.author_type)}` : ""}</span>
      </span>
    ) },
    { key: "prod", label: t("Produk"), get: (r) => r.product_name, render: (r) => <span className="pv block max-w-[180px] truncate text-xs" title={r.product_name ?? ""}>{r.product_name || "—"}</span> },
    { key: "gmv", label: "GMV", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "sku", label: t("Pesanan SKU"), get: (r) => r.sku_orders, fmt: "num", right: true, total: true },
    { key: "views", label: "Views", get: (r) => r.views, fmt: "num", right: true, total: true },
  ];
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} dataTo={dataTo} fallback={fallback} uses={["products", "videos"]} what="produk & video terbaik seluruh kedai">
      {(d) => {
        const products = [...(d.rows ?? [])].sort((a, b) => b.gmv - a.gmv);
        const videos = [...(vr.data?.rows ?? [])].sort((a, b) => b.gmv - a.gmv);
        // Video count and GMV over every video of the range (the list is the top by GMV).
        const vAll = vr.data?.totals?.all ?? null;
        const vN = vAll ? vAll.n : videos.length;
        // Product count and GMV over every product of the range (the list is the top by GMV).
        const pTot = d.totals ?? null;
        const pGmv = pTot ? pTot.gmv : sum(products, (r) => r.gmv);
        const pN = pTot ? pTot.n : products.length;
        return (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi Icon={PackageSearch} label={t("Produk terjual")} value={fmtNum(pTot ? pTot.sold : products.filter((r) => r.gmv > 0).length)} sub={t("{n} produk ada trafik", { n: pN })} />
              <Kpi Icon={Store} label={t("GMV produk (kedai)")} value={fmtRM(pGmv)} cur={pGmv} prev={d.prev.gmv} />
              <Kpi Icon={Video} label={t("Video ada jualan/views")} value={fmtNum(vAll ? vAll.n : videos.length)} />
              <Kpi Icon={TrendingUp} label={t("GMV video")} value={fmtRM(vAll ? vAll.gmv : sum(videos, (r) => r.gmv))} />
            </div>
            <DataTable title={t("Produk terbaik (ikut GMV)")} subtitle={t("10 teratas daripada {n}", { n: pN })} rows={products.slice(0, 10)} cols={pCols}
              csvName={`produk-terbaik-kedai-${from}_${to}.csv`} minWidth={760} rowKey={(r) => r.product_id} />
            {vr.loading && !vr.data ? <Loading /> : (
              <VideoGrid rows={videos.slice(0, 10)} demo={demo} n={10} onOpen={setOpen} title={t("Video terbaik (ikut GMV)")}
                subtitle={v1.fallback && v1.dataTo && !fallback
                  ? `${t("10 teratas daripada {n}", { n: vN })} · ${t("Data video/produk TikTok tersedia selepas tengah malam (T+1) — paparan data terkini ({d}):", { d: fmtDate(v1.dataTo) }).replace(/:$/, "")}`
                  : t("10 teratas daripada {n}", { n: vN })}
                csv={() => downloadCsv(`video-terbaik-kedai-${v1.from}_${v1.to}.csv`, vCols.map((c) => c.label).concat("URL"),
                  videos.slice(0, 10).map((r) => [...vCols.map((c) => c.get(r)), demo ? "" : ttUrl({ id: r.video_id, creator: r.creator })]))} />
            )}
            <VideoDialog row={open} demo={demo} onClose={close} />
            <Note>
              {t("Sumber: TikTok Shop Analytics — prestasi produk dan video seluruh kedai (semua sumber, organik + iklan, termasuk affiliate). Senarai penuh di Produk Kedai & Video Kedai.")}
            </Note>
            <ShopLinks goTab={goTab} />
          </>
        );
      }}
    </ShopFrame>
  );
}
