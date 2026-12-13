"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import {
  Store, ShoppingBag, Radio, Video, CreditCard, Wallet, TrendingUp, Gauge, Users, Eye, Link2, Clock, Info,
  Loader2, RefreshCw, Unplug, CheckCircle2, XCircle, FlaskConical, History, AlertTriangle, Sprout, Megaphone,
  PackageSearch, Percent,
} from "lucide-react";
import { fmtRM, fmtNum, fmtDate } from "@/lib/format";
import { alertDialog, confirmDialog, toast } from "@/lib/swal";
import {
  type Col, DataTable, ErrorBox, Kpi, Loading, Note, daysIn, dayLabel, fmtRoas, roas, sum, todayMY, useJson, useRange,
} from "./kit";

/* ── Types ──────────────────────────────────────────────────────── */

export type ShopConn = {
  demo: boolean; seller_name: string | null; connected_at: string | null;
  last_sync_at: string | null; last_sync_ok: boolean | null; last_error: string | null;
  history_status: string; latest_available_date: string | null; data_from: string | null;
  shop_id: string | null; shop_name: string | null; shop_region: string | null; shops: number;
  today_live: { gmv: number; sku_orders: number; items_sold: number; views: number; updated_at: string | null; date: string } | null;
  needs_reauth: boolean; expiring: string | null;
  reauth?: "app" | "token" | "revoked" | "expired" | null; reauth_detail?: string | null;
  today_shop: {
    date: string; gmv: number; items_sold: number; customers: number; visitors: number; ready_at: string | null;
    hours: { hour: number; gmv: number; items_sold: number; visitors: number }[];
  } | null;
};
export type ShopBase = { shop_configured: boolean; shop_demo_allowed: boolean; shop: ShopConn | null };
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
  creator_username: string | null; gmv: number; direct_gmv: number; orders: number; customers: number; items_sold: number;
  products_sold: number; views: number; viewers: number; pcu: number; avg_view_secs: number;
  product_impressions: number; product_clicks: number; likes: number | null; comments: number | null;
  shares: number | null; new_followers: number | null; ad_cost: number; ad_gmv: number; ad_match: string | null;
  campaign_name: string | null; source: "Iklan" | "Organik"; organic_est: number; gap_hours: string[];
  gap_note: string | null; reasons: string[];
};
type LivesResp = ShopBase & { rows: ShopLive[]; prev: { lives: number; gmv: number } };
type ProductRow = {
  product_id: string; title: string | null; image_url: string | null; status: string | null; gmv: number; orders: number;
  sku_orders: number; items_sold: number; impressions: number; clicks: number; customers: number; days: number;
  ad_cost: number; ad_gmv: number; ad_orders: number;
};
type VideoRow = {
  video_id: string; title: string | null; creator: string | null; author_type: string | null; posted_at: string | null;
  product_name: string | null; duration_secs: number | null; gmv: number; direct_gmv: number; sku_orders: number;
  items_sold: number; views: number; impressions: number; clicks: number; likes: number; comments: number; shares: number;
  new_followers: number; ad_cost: number; ad_gmv: number;
};
type CardRow = { date: string; shop_card_gmv: number; affiliate_card_gmv: number; seller_card_gmv: number; ad_cost: number; ad_gmv: number; organic_est: number };

/* ── Fetch + shared states ──────────────────────────────────────── */

function useShop<T extends ShopBase>(view: string, from?: string, to?: string): Res<T> {
  const q = from && to ? `&from=${from}&to=${to}` : "";
  return useJson<T>(`/api/brand/shop?view=${view}${q}`);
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
  const { from, to, setRange } = useRange();
  const today = todayMY();
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 basis-[15rem]">
          {lead && <b>{lead} </b>}
          {from >= today
            ? "Data harian TikTok Shop dikemas kini esok (T+1) — pilih Semalam atau 7 hari."
            : `Data harian TikTok Shop untuk julat ini belum siap (T+1) — data terkini sehingga ${fmtDate(readyTo(shop))}. Pilih 7 hari.`}
        </span>
        <span className="flex gap-2">
          {from >= today && (
            <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setRange(todayMY(-1), todayMY(-1))}>Semalam</button>
          )}
          <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setRange(todayMY(-6), today)}>7 hari</button>
        </span>
      </p>
      {live && to >= today && <TodayShopCard shop={shop} spend={from >= today ? spend : undefined} />}
      {live && to >= today && <TodayLiveCard shop={shop} />}
    </div>
  );
}

/** "Sambung TikTok Shop untuk data organik" — shown wherever organic data would go. */
export function ShopHint({ base, goTab, what = "data organik" }: { base: ShopBase | null; goTab: (k: string) => void; what?: string }) {
  if (!base) return null;
  if (base.shop && !base.shop.shop_id)
    return (
      <p className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line bg-white/60 px-4 py-2 text-sm text-muted-fg">
        <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        TikTok Shop disambung tetapi tiada kedai dipilih — pilih kedai di tab Sambungan untuk {what}.
        <button className="btn-ghost ml-auto !px-3 !py-1 text-xs" onClick={() => goTab("sambungan")}>Sambungan</button>
      </p>
    );
  if (base.shop) return null;
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line bg-white/60 px-4 py-2 text-sm text-muted-fg">
      <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      {pendingApp(base)
        ? `TikTok Shop: menunggu konfigurasi app — ${what} akan muncul di sini secara automatik selepas kedai disambung.`
        : `Sambung TikTok Shop untuk ${what}.`}
      {!pendingApp(base) && (
        <button className="btn-ghost ml-auto !px-3 !py-1 text-xs" onClick={() => goTab("sambungan")}>
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />Sambung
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
function ShopStamp({ shop, to, uses }: { shop: ShopConn; to?: string; uses?: string[] }) {
  const latest = shop.latest_available_date;
  const failed = failedFor(shop, uses);
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-fg">
        <Store className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
        <span>TikTok Shop{shop.shop_name ? ` · ${shop.shop_name}` : ""}</span>
        {shop.demo && <span className="chip bg-amber-100 text-amber-800"><FlaskConical className="h-3 w-3" aria-hidden="true" />DEMO</span>}
        <span>· data sehingga <b className="text-ink">{latest ? fmtDate(latest) : "—"}</b> (T+1)</span>
        {shop.last_sync_at && <span>· dikemas kini {shop.last_sync_at.slice(11, 16)}</span>}
        {shop.last_sync_ok === false && <span className="text-danger">· segerak terakhir ada ralat</span>}
        {failed.length > 0 && (
          <span className="text-amber-700" title={shop.last_error ?? ""}>
            · data {failed.map((l) => LABEL_MS[l] ?? l).join(", ")} gagal disegerak (lihat Sambungan)
          </span>
        )}
      </p>
      {shop.needs_reauth && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span><b>Sila sambung semula TikTok Shop</b> — {REAUTH_SHORT[shop.reauth ?? "expired"]} Data di bawah ialah data terakhir yang disegerak; sambung semula di tab Sambungan.</span>
        </p>
      )}
      {!shop.demo && shop.history_status !== "done" && (
        <p className="flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          Sedang tarik sejarah data kedai… (90 hari terakhir, 7 hari setiap ~10 minit)
        </p>
      )}
      {to && latest && to > latest && (
        <p className="text-xs text-muted-fg">Analitik kedai TikTok ialah T+1 — hari selepas {fmtDate(latest)} belum tersedia.</p>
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
  /** Sync step labels this section reads (scopes the "gagal disegerak" note). */
  uses?: string[];
  /** Today's ad spend, for the real-time blended ROAS on a "today" range. */
  spend?: (d: T) => number | undefined;
  children: (d: T) => ReactNode;
}) {
  const { data, loading, error, reload } = res;
  if (loading && !data)
    return (
      <p className="flex items-center gap-2 text-sm text-muted-fg">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Memuatkan data TikTok Shop…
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
        {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-fg" aria-label="Memuatkan" />}
      </div>
      <ShopStamp shop={data!.shop!} uses={uses} />
      {!realtime && t1Pending(data!.shop!, from)
        ? <T1Pending shop={data!.shop!} live={live} spend={spend?.(data!)} />
        : children(data!)}
    </section>
  );
}

/** Full Phase 2 tab frame. */
function ShopFrame<T extends ShopBase>({
  res, goTab, from, to, what, uses, children,
}: {
  res: Res<T>; goTab: (k: string) => void; from: string; to: string; what: string; uses?: string[];
  children: (d: T) => ReactNode;
}) {
  const { data, loading, error, reload } = res;
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!ready(data)) {
    const pend = pendingApp(data);
    return (
      <div className="glass rounded-2xl p-8 text-center">
        <Store className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
        <p className="font-semibold text-ink">{data?.shop ? "Pilih kedai" : "TikTok Shop belum disambung"}</p>
        <p className="mx-auto mb-4 max-w-xl text-sm text-muted-fg">
          {pend
            ? `Menunggu konfigurasi app TikTok Shop — ${what} akan muncul di sini secara automatik selepas kedai disambung.`
            : data?.shop
              ? "Pilih kedai TikTok Shop anda di tab Sambungan."
              : `Sambung TikTok Shop (Seller Center) untuk ${what}. Hanya analitik dibaca — tiada data pembeli.`}
        </p>
        <button className="btn" onClick={() => goTab("sambungan")}>
          <Link2 className="h-4 w-4" aria-hidden="true" />Pergi ke Sambungan
        </button>
      </div>
    );
  }
  const shop = data!.shop!;
  const blocked = !!shop.data_from && to < shop.data_from;
  const pending = !blocked && t1Pending(shop, from);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <ShopStamp shop={shop} to={pending ? undefined : to} uses={uses} />
        {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-fg" aria-label="Memuatkan" />}
      </div>
      {shop.data_from && (
        <p className="text-xs text-muted-fg">Data kedai bermula {fmtDate(shop.data_from)}.</p>
      )}
      {blocked ? null : pending ? <T1Pending shop={shop} /> : children(data!)}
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
  const [hover, setHover] = useState<number | null>(null);
  const byDate = useMemo(() => new Map(rows.map((r) => [r.date, r])), [rows]);
  const last = rows.reduce((m, r) => (r.date > m ? r.date : m), "");
  if (!rows.length || !last) return null;
  const first = rows.reduce((m, r) => (r.date < m ? r.date : m), last);
  const days = daysIn(from < first ? first : from, to > last ? last : to);
  const W = 720, H = 240, L = 56, R = 8, T = 12, B = 28;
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
  const every = Math.ceil(days.length / 10);
  const hv = hover != null ? vals[hover] : null;
  return (
    <div className="glass rounded-2xl p-4">
      <p className="mb-1 text-sm font-bold text-ink">GMV kedai ikut sumber — harian (RM)</p>
      <div className="relative">
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
          {SRC.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden="true" />{s.label}
            </span>
          ))}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="GMV kedai ikut sumber, harian"
          onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={H - B - t * scale} y2={H - B - t * scale} stroke="#e2e8f0" strokeWidth={1} />
              <text x={L - 6} y={H - B - t * scale + 4} textAnchor="end" fontSize={10} fill="#64748b">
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
                {i % every === 0 && <text x={L + pw * i + pw / 2} y={H - 10} textAnchor="middle" fontSize={10} fill="#64748b">{dayLabel(d)}</text>}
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
                {s.label}: <b>{fmtRM(hv[j])}</b>
              </p>
            ))}
            <p className="mt-1 border-t border-line pt-1 text-ink">Jumlah: <b>{fmtRM(hv.reduce((a, b) => a + b, 0))}</b></p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Overall: whole-shop GMV vs ad spend ────────────────────────── */

export function ShopOverallSection({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<SummaryResp>("summary", from, to);
  return (
    <ShopSection res={res} goTab={goTab} from={from} live uses={["shop", "hourly"]}
      spend={(d) => { const a = (d.ads ?? []).find((x) => x.date === todayMY()); return a ? a.gmvmax_cost + a.ttam_cost : 0; }}
      what="GMV seluruh kedai (termasuk organik) & ROAS gabungan" title="Seluruh kedai — organik + iklan (TikTok Shop)">
      {(d) => {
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
        type Line = DayRow & { spend: number; ad_gmv: number };
        const lines: Line[] = rows.map((r) => ({ ...r, spend: spendOf(r.date), ad_gmv: adGmvOf(r.date) }));
        const cols: Col<Line>[] = [
          { key: "date", label: "Tarikh", get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
          { key: "gmv", label: "GMV kedai", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
          { key: "live", label: "LIVE", get: (r) => r.live_gmv, fmt: "rm", right: true, total: true },
          { key: "video", label: "Video", get: (r) => r.video_gmv, fmt: "rm", right: true, total: true },
          { key: "card", label: "Kad produk", get: (r) => r.card_gmv, fmt: "rm", right: true, total: true },
          { key: "other", label: "Lain-lain", get: (r) => r.other_gmv, fmt: "rm", right: true, total: true },
          { key: "spend", label: "Spend iklan", get: (r) => r.spend, fmt: "rm", right: true, total: true },
          { key: "adg", label: "GMV iklan", get: (r) => r.ad_gmv, fmt: "rm", right: true, total: true },
          { key: "org", label: "Organik (anggaran)", get: (r) => Math.max(0, r.gmv - r.ad_gmv), fmt: "rm", right: true, total: true },
          { key: "broas", label: "ROAS gabungan", get: (r) => roas(r.gmv, r.spend), fmt: "roas", right: true,
            total: (rs) => roas(sum(rs, (x) => x.gmv), sum(rs, (x) => x.spend)) },
          { key: "orders", label: "Pesanan", get: (r) => r.orders, fmt: "num", right: true, total: true },
        ];
        return (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
              <Kpi Icon={Store} label="GMV kedai" value={fmtRM(gmv)} cur={gmv} prev={p.gmv} />
              <Kpi Icon={Wallet} label="Spend iklan" value={fmtRM(spend)} cur={spend} prev={p.spend} neutral sub="GMV Max + TTAM" />
              <Kpi Icon={Gauge} label="ROAS gabungan" value={fmtRoas(roas(gmv, spend))} cur={roas(gmv, spend)} prev={roas(p.gmv, p.spend)} sub="GMV kedai ÷ spend" />
              <Kpi Icon={Megaphone} label="GMV dari iklan" value={fmtPct(Math.min(100, pct(adGmv, gmv)))} sub={fmtRM(adGmv)} />
              <Kpi Icon={Sprout} label="Organik (anggaran)" value={fmtRM(organic)} sub={`${fmtPct(pct(organic, gmv))} daripada GMV kedai`} />
              <Kpi Icon={Percent} label="TACoS" value={fmtPct(pct(spend, gmv))} sub="Spend ÷ GMV kedai" />
            </div>
            <SourceChart rows={rows} from={from} to={to} />
            <div className="grid gap-3 md:grid-cols-4">
              {parts.map((s) => (
                <div key={s.key} className="glass min-w-0 rounded-2xl p-3">
                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-fg">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden="true" />{s.label}
                  </p>
                  <p className="text-lg font-extrabold tabular-nums text-ink">{fmtRM(s.v)}</p>
                  <p className="text-xs text-muted-fg">
                    {fmtPct(pct(s.v, gmv))} daripada GMV kedai
                    {s.key === "live_gmv" && ` · creator ${fmtRM(sum(rows, (r) => r.creator_live_gmv))} · kedai ${fmtRM(sum(rows, (r) => r.seller_live_gmv))}`}
                    {s.key === "video_gmv" && ` · creator ${fmtRM(sum(rows, (r) => r.creator_video_gmv))} · kedai ${fmtRM(sum(rows, (r) => r.seller_video_gmv))}`}
                  </p>
                </div>
              ))}
            </div>
            <DataTable title="Seluruh kedai — ikut hari" rows={lines} cols={cols} csvName={`kedai-overall-${from}_${to}.csv`}
              minWidth={1180} rowKey={(r) => r.date} defaultSort={{ key: "date", dir: -1 }}
              empty="Tiada data kedai dalam julat ini (analitik TikTok Shop ialah T+1)." />
            <Note>
              GMV kedai, pecahan LIVE / Video / Kad produk dan pesanan dari TikTok Shop Analytics (Get Shop Performance).
              Spend & GMV iklan = GMV Max (LIVE + Product) + TTAM pada hari yang sama. Organik (anggaran) = GMV kedai − GMV iklan
              (minimum 0) — atribusi TikTok Shop dan iklan berbeza, jadi ia anggaran. Dikira hanya untuk hari yang ada data kedai.
            </Note>
          </>
        );
      }}
    </ShopSection>
  );
}

/* ── Product Card: shop card GMV vs GMV Max product card ────────── */

export function ShopCardSection({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: CardRow[] }>("card", from, to);
  const cols: Col<CardRow>[] = [
    { key: "date", label: "Tarikh", get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "shop", label: "GMV kad produk (kedai)", get: (r) => r.shop_card_gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "seller", label: "Kad kedai", get: (r) => r.seller_card_gmv, fmt: "rm", right: true, total: true },
    { key: "aff", label: "Kad affiliate", get: (r) => r.affiliate_card_gmv, fmt: "rm", right: true, total: true },
    { key: "ac", label: "Spend iklan kad", get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
    { key: "ag", label: "GMV iklan kad", get: (r) => r.ad_gmv, fmt: "rm", right: true, total: true },
    { key: "org", label: "Organik (anggaran)", get: (r) => r.organic_est, fmt: "rm", right: true, total: true },
  ];
  return (
    <ShopSection res={res} goTab={goTab} from={from} uses={["shop"]} what="GMV kad produk organik" title="Kad produk — seluruh kedai (organik + iklan)">
      {(d) => {
        const rows = d.rows ?? [];
        const shop = sum(rows, (r) => r.shop_card_gmv), ad = sum(rows, (r) => r.ad_gmv), org = sum(rows, (r) => r.organic_est);
        return (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi Icon={CreditCard} label="GMV kad (kedai)" value={fmtRM(shop)} />
              <Kpi Icon={Megaphone} label="GMV kad dari iklan" value={fmtRM(ad)} sub={`${fmtPct(Math.min(100, pct(ad, shop)))} daripada kad`} />
              <Kpi Icon={Sprout} label="Organik (anggaran)" value={fmtRM(org)} />
              <Kpi Icon={Wallet} label="Spend iklan kad" value={fmtRM(sum(rows, (r) => r.ad_cost))} />
            </div>
            <DataTable rows={rows} cols={cols} csvName={`kedai-kad-produk-${from}_${to}.csv`} minWidth={900} rowKey={(r) => r.date}
              empty="Tiada data kedai dalam julat ini (T+1)." />
            <Note>
              GMV kad produk kedai (product_card_attributed_gmv) dari TikTok Shop Analytics; iklan kad = kreatif &quot;product card&quot;
              GMV Max (item -1). Organik = kedai − iklan, minimum 0 (anggaran).
            </Note>
          </>
        );
      }}
    </ShopSection>
  );
}

/* ── LIVE Sekarang: real-time shop LIVE total for today ─────────── */

export function ShopTodayCard({ goTab, quiet }: { goTab: (k: string) => void; quiet?: boolean }) {
  const res = useShop<ShopBase>("base");
  useEffect(() => {
    const t = setInterval(res.reload, 5 * 60_000);
    return () => clearInterval(t);
  }, [res.reload]);
  const d = res.data;
  if (res.loading && !d) return null;
  if (res.error && !d) return null; // the ads view above still works on its own
  if (!ready(d)) return quiet ? null : <ShopHint base={d} goTab={goTab} what="jumlah LIVE seluruh kedai hari ini (termasuk LIVE organik)" />;
  return <TodayLiveCard shop={d!.shop!} />;
}

/** Today's real-time shop LIVE total (MYT day); "no reading yet" rather than yesterday's figures. */
function TodayLiveCard({ shop }: { shop: ShopConn }) {
  const t = liveToday(shop);
  return (
    <div className="glass min-w-0 rounded-2xl border border-primary/15 p-4">
      <p className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-ink">
        <ShoppingBag className="h-4 w-4 text-yellow-600" aria-hidden="true" />
        Semua LIVE kedai hari ini (termasuk organik)
        <span className="chip bg-red-100 text-red-700"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden="true" />masa nyata</span>
        {shop.demo && <span className="chip bg-amber-100 text-amber-800">DEMO</span>}
      </p>
      {t ? (
        <>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            <div><dt className="text-[11px] uppercase text-muted-fg">GMV LIVE</dt><dd className="text-lg font-extrabold tabular-nums">{fmtRM(t.gmv)}</dd></div>
            <div><dt className="text-[11px] uppercase text-muted-fg">Pesanan SKU</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.sku_orders)}</dd></div>
            <div><dt className="text-[11px] uppercase text-muted-fg">Item terjual</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.items_sold)}</dd></div>
            <div><dt className="text-[11px] uppercase text-muted-fg">Views</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.views)}</dd></div>
          </dl>
          <p className="mt-1 text-xs text-muted-fg">
            TikTok Shop Analytics (overview hari ini, semua akaun){t.updated_at ? ` · dikemas kini ${String(t.updated_at).slice(11, 16)}` : ""}.
            Senarai setiap LIVE (termasuk organik) muncul esok (T+1) di LIVE → LIVE Organik &amp; Iklan.
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted-fg">Belum ada bacaan hari ini — dikemas kini setiap ~10 minit.</p>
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
  const raw = shop.today_shop?.date === todayMY() ? shop.today_shop : null;
  // TikTok's latest_available_timestamp (stored as MYT wall clock) must fall on today, or the
  // reading is not today's data (a stale stamp from an earlier day — seen on sandbox shops).
  const t = raw?.ready_at && raw.ready_at.slice(0, 10) === raw.date ? raw : null;
  const stale = raw && !t ? raw.ready_at : null;
  const lastH = t ? Math.min(hourMY(), Number(t.ready_at!.slice(11, 13))) : -1;
  const [hover, setHover] = useState<number | null>(null);
  const hours = t ? Array.from({ length: 24 }, (_, h) => (h <= lastH ? t.hours.find((x) => x.hour === h) ?? null : null)) : [];
  const max = Math.max(1, ...hours.map((x) => x?.gmv ?? 0));
  const hv = hover != null ? hours[hover] : null;
  const W = 480, H = 64, pw = W / 24, bw = pw - 4;
  return (
    <div className="glass min-w-0 rounded-2xl border border-primary/15 p-4">
      <p className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-ink">
        <Store className="h-4 w-4 text-primary" aria-hidden="true" />
        Seluruh kedai hari ini (semua sumber)
        <span className="chip bg-red-100 text-red-700"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden="true" />masa nyata</span>
        {shop.demo && <span className="chip bg-amber-100 text-amber-800">DEMO</span>}
      </p>
      {t ? (
        <>
          <dl className={`mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm ${spend !== undefined ? "sm:grid-cols-3 xl:grid-cols-6" : "sm:grid-cols-4"}`}>
            <div><dt className="text-[11px] uppercase text-muted-fg">GMV kedai</dt><dd className="text-lg font-extrabold tabular-nums">{fmtRM(t.gmv)}</dd></div>
            <div><dt className="text-[11px] uppercase text-muted-fg">Pelanggan</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.customers)}</dd></div>
            <div><dt className="text-[11px] uppercase text-muted-fg">Item terjual</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.items_sold)}</dd></div>
            <div><dt className="text-[11px] uppercase text-muted-fg">Pelawat</dt><dd className="text-lg font-extrabold tabular-nums">{fmtNum(t.visitors)}</dd></div>
            {spend !== undefined && <>
              <div><dt className="text-[11px] uppercase text-muted-fg">Spend iklan</dt><dd className="text-lg font-extrabold tabular-nums">{fmtRM(spend)}</dd></div>
              <div><dt className="text-[11px] uppercase text-muted-fg">ROAS gabungan</dt><dd className="text-lg font-extrabold tabular-nums">{spend > 0 ? fmtRoas(roas(t.gmv, spend)) : "—"}</dd></div>
            </>}
          </dl>
          <div className="mt-3">
            <svg viewBox={`0 0 ${W} ${H + 14}`} className="h-auto w-full max-w-xl" role="img"
              aria-label="GMV kedai hari ini ikut jam" onMouseLeave={() => setHover(null)}>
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
                    {h % 6 === 0 && <text x={h ? h * pw + pw / 2 : 0} y={H + 11} textAnchor={h ? "middle" : "start"} fontSize={9} fill="#64748b">{hh2(h)}</text>}
                    <rect x={h * pw} y={0} width={pw} height={H + 14} fill="transparent" tabIndex={0}
                      onMouseEnter={() => setHover(h)} onFocus={() => setHover(h)} aria-label={`${hh2(h)}: ${fmtRM(v)}`} />
                  </g>
                );
              })}
            </svg>
            <p className="min-h-[1rem] text-xs text-ink">
              {hover != null
                ? <><b>{hh2(hover)}–{String(hover).padStart(2, "0")}:59</b> · GMV {fmtRM(hv?.gmv ?? 0)} · {fmtNum(hv?.items_sold ?? 0)} item · {fmtNum(hv?.visitors ?? 0)} pelawat</>
                : <span className="text-muted-fg">GMV kedai ikut jam — hala tetikus / tab ke bar untuk butiran.</span>}
            </p>
          </div>
          <p className="mt-1 text-xs text-muted-fg">
            TikTok Shop Analytics (prestasi kedai ikut jam) · data sehingga {t.ready_at!.slice(11, 16)} (waktu Malaysia).
            Pecahan LIVE / Video / Kad produk, produk & video muncul esok (T+1).
          </p>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted-fg">
          {stale
            ? `Belum ada data hari ini daripada TikTok — data ikut jam terkini: ${fmtStamp(stale)}.`
            : "Belum ada bacaan hari ini — dikemas kini setiap ~10 minit."}
        </p>
      )}
    </div>
  );
}

/* ── Masa Terbaik: whole-shop GMV per hour vs GMV Max LIVE spend ── */

type HourShopRow = { date: string; hour: number; gmv: number; items_sold: number; customers: number; visitors: number };
type HourSpendRow = { date: string; hour: number; cost: number; ad_gmv: number };

export function ShopHourSection({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: HourShopRow[]; spend: HourSpendRow[]; hourly_from: string | null; hourly_ready: string | null }>("hourly", from, to);
  const [hover, setHover] = useState<number | null>(null);
  return (
    <ShopSection res={res} goTab={goTab} from={from} realtime uses={["hourly"]}
      what="GMV seluruh kedai ikut jam (termasuk organik)" title="Seluruh kedai ikut jam — GMV kedai vs spend GMV Max LIVE">
      {(d) => {
        const rows = d.rows ?? [], spend = d.spend ?? [];
        const today = todayMY();
        // TikTok has nothing for today yet when its latest-ready stamp is from an earlier day.
        const notToday = to >= today && (!d.hourly_ready || d.hourly_ready.slice(0, 10) < today);
        const lag = notToday && (
          <p className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
            Belum ada data kedai ikut jam untuk hari ini daripada TikTok
            {d.hourly_ready ? ` — data terkini: ${fmtStamp(d.hourly_ready)}` : ""}.
            {from < today ? " Hari-hari sebelumnya dipaparkan di bawah." : " Pilih Semalam atau 7 hari."}
          </p>
        );
        if (!rows.length)
          return lag || (
            <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
              Tiada data kedai ikut jam dalam julat ini. TikTok hanya memberi prestasi kedai ikut jam untuk 7 hari terakhir —
              sistem menyimpannya setiap hari sejak kedai disambung
              {d.hourly_from ? ` — data bermula ${fmtDate(d.hourly_from)}` : ""}.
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
        const W = 720, H = 220, L = 52, R = 8, T = 10, B = 24;
        const pw = (W - L - R) / 24, bw = Math.max(3, (pw - 6) / 2);
        const sc = (H - T - B) / top2;
        const a = hover != null ? agg[hover] : null;
        const SER = [
          { k: "gmv" as const, label: "GMV kedai", color: "#257de0" },
          { k: "cost" as const, label: "Spend GMV Max LIVE", color: "#f47230" },
        ];
        return (
          <>
            {lag}
            <div className="grid gap-2 md:grid-cols-3">
              {top.map((s, i) => (
                <div key={s.h} className="min-w-0 rounded-xl border border-line bg-white/70 p-3">
                  <p className="text-xs font-bold text-muted-fg">#{i + 1} jam kedai</p>
                  <p className="font-extrabold text-ink">{hh2(s.h)}–{String(s.h).padStart(2, "0")}:59</p>
                  <p className="text-sm tabular-nums text-ink">GMV kedai {fmtRM(s.gmv)} · spend LIVE {fmtRM(s.cost)}</p>
                </div>
              ))}
            </div>
            <div className="glass rounded-2xl p-4">
              <p className="mb-1 text-sm font-bold text-ink">GMV kedai vs spend GMV Max LIVE — ikut jam (RM, {days} hari)</p>
              <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
                {SER.map((s) => (
                  <span key={s.k} className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden="true" />{s.label}
                  </span>
                ))}
              </div>
              <div className="overflow-x-auto">
              <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[600px]" role="img" aria-label="GMV kedai dan spend GMV Max LIVE ikut jam"
                onMouseLeave={() => setHover(null)}>
                {ticks.map((t) => (
                  <g key={t}>
                    <line x1={L} x2={W - R} y1={H - B - t * sc} y2={H - B - t * sc} stroke="#e2e8f0" strokeWidth={1} />
                    <text x={L - 6} y={H - B - t * sc + 4} textAnchor="end" fontSize={10} fill="#64748b">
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
                    {x.h % 3 === 0 && <text x={L + pw * x.h + pw / 2} y={H - 8} textAnchor="middle" fontSize={10} fill="#64748b">{hh2(x.h)}</text>}
                    <rect x={L + pw * x.h} y={T} width={pw} height={H - T} fill="transparent" tabIndex={0}
                      onMouseEnter={() => setHover(x.h)} onFocus={() => setHover(x.h)} aria-label={`${hh2(x.h)}: GMV kedai ${fmtRM(x.gmv)}, spend ${fmtRM(x.cost)}`} />
                  </g>
                ))}
              </svg>
              </div>
              <p className="min-h-[1rem] text-xs text-ink">
                {a ? <><b>{hh2(a.h)}–{String(a.h).padStart(2, "0")}:59</b> · GMV kedai {fmtRM(a.gmv)} · spend GMV Max LIVE {fmtRM(a.cost)} ·
                  GMV iklan LIVE {fmtRM(a.adGmv)} · ROAS gabungan {a.cost > 0 ? fmtRoas(roas(a.gmv, a.cost)) : "—"} · {fmtNum(a.items)} item</>
                  : <span className="text-muted-fg">Hala tetikus / tab ke jam untuk butiran.</span>}
              </p>
            </div>
            <Note>
              GMV kedai ikut jam = TikTok Shop Analytics (Get Shop Performance Per Hour — semua sumber, termasuk organik, masa nyata
              untuk hari ini; TikTok beri 7 hari terakhir, sistem simpan setiap hari sejak sambungan). Spend = laporan GMV Max LIVE ikut jam (stat_time_hour); kempen Product GMV Max
              tiada laporan ikut jam. Dijumlah ikut jam-dalam-hari untuk julat yang dipilih.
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
  video_views: number; spend: number; ad_gmv: number;
};
/** LIVE account_type (OFFICIAL_ACCOUNTS…) and video author_type (OFFICIAL / AFFILIATE…) → one label set. */
const accLabel = (t: string) => {
  const k = t.trim().toUpperCase();
  const full = k.endsWith("_ACCOUNTS") ? k : `${k}_ACCOUNTS`;
  return ACC[full] ?? (k ? k.charAt(0) + k.slice(1).toLowerCase().replace(/_/g, " ") : "—");
};
const roasOf = <T,>(gmv: (r: T) => number, cost: (r: T) => number) => (rows: T[]) => roas(sum(rows, gmv), sum(rows, cost));

export function ShopCreatorRanking({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: ShopCreator[] }>("creators", from, to);
  const cols: Col<ShopCreator>[] = [
    { key: "acc", label: "Creator", get: (r) => r.username,
      render: (r) => (<div className="max-w-[200px]"><p className="truncate font-semibold text-ink">@{r.username}</p>
        {r.nickname && r.nickname !== r.username && <p className="truncate text-xs text-muted-fg">{r.nickname}</p>}</div>) },
    { key: "type", label: "Jenis", get: (r) => (r.types ? r.types.split(",").map(accLabel).join(", ") : r.author_type ? accLabel(r.author_type) : "—") },
    { key: "lives", label: "LIVE", get: (r) => r.lives, fmt: "num", right: true, total: true },
    { key: "hours", label: "Jam LIVE", get: (r) => r.secs, fmt: "dur", right: true, total: true },
    { key: "gmv", label: "GMV LIVE", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "items", label: "Item terjual", get: (r) => r.items_sold, fmt: "num", right: true, total: true },
    { key: "viewers", label: "Penonton", get: (r) => r.viewers, fmt: "num", right: true, total: true },
    { key: "spend", label: "Spend iklan LIVE", get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "roas", label: "ROAS iklan", get: (r) => (r.spend > 0 ? roas(r.ad_gmv, r.spend) : null),
      render: (r) => (r.spend > 0 ? fmtRoas(roas(r.ad_gmv, r.spend)) : <span className="text-muted-fg">—</span>), fmt: "roas", right: true,
      total: roasOf((r) => r.ad_gmv, (r) => r.spend) },
    { key: "roi", label: "GMV LIVE ÷ spend", get: (r) => (r.spend > 0 ? roas(r.gmv, r.spend) : null),
      render: (r) => (r.spend > 0 ? fmtRoas(roas(r.gmv, r.spend)) : <span className="text-muted-fg">—</span>), fmt: "roas", right: true,
      total: roasOf((r) => r.gmv, (r) => r.spend) },
    { key: "posts", label: "Post video", get: (r) => r.posts, fmt: "num", right: true, total: true },
    { key: "vgmv", label: "GMV video", get: (r) => r.video_gmv, fmt: "rm", right: true, total: true },
  ];
  return (
    <ShopSection res={res} goTab={goTab} from={from} uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE", "videos"]}
      what="ranking creator seluruh kedai (LIVE + video, organik + iklan)" title="Ranking creator — seluruh kedai (TikTok Shop)">
      {(d) => (
        <>
          <DataTable title="Creator — LIVE & video (organik + iklan)" rows={d.rows ?? []} cols={cols}
            csvName={`ranking-creator-kedai-${from}_${to}.csv`} minWidth={1300} defaultSort={{ key: "gmv", dir: -1 }}
            rowKey={(r) => r.username} empty="Tiada LIVE atau video kedai dalam julat ini." />
          <Note>
            Sumber: TikTok Shop Analytics — setiap LIVE (akaun rasmi, marketing &amp; affiliate) dan setiap video kedai, ikut
            creator_username. Jam LIVE = tamat − mula. Penonton = jumlah penonton unik setiap LIVE. Spend iklan LIVE &amp; ROAS iklan =
            room GMV Max LIVE pada akaun TikTok yang sama; GMV LIVE ÷ spend = semua GMV LIVE (organik + iklan) berbanding spend
            itu. Post video = bilangan video kedai creator itu yang ada data dalam julat.
          </Note>
        </>
      )}
    </ShopSection>
  );
}

/* ── Reporting Sheet: 20-minute slots from per-minute LIVE curves ── */

type SheetSlot = { slot: number; viewers: number; peak: number; gmv: number; orders: number; views: number; minutes: number; lives: number };
type SheetHour = { hour: number; cost: number; cost_all: number; ad_gmv: number; bids: number[] | null };
type SheetLive = {
  live_id: string; account_type: string; title: string | null; creator_username: string | null;
  start: string; end: string | null; running: boolean; gmv: number; minutes_status: string | null;
};
type SheetResp = ShopBase & { date: string; days: { date: string; lives: number }[]; slots: SheetSlot[]; hours: SheetHour[]; lives: SheetLive[] };

const pad2 = (n: number) => String(n).padStart(2, "0");
const h12 = (h: number) => `${h % 12 || 12}.00 ${h < 12 || h === 24 ? "AM" : "PM"}`;
/** Same 12 sessions × 6 slots as the marketer's Reporting Sheet ("8.00 PM - 10.00 PM", slots 8.1 … 8.6). */
const SHEET = Array.from({ length: 12 }, (_, i) => ({ i, label: `${h12(2 * i)} - ${h12(2 * i + 2)}` }));
const MIN_STATUS: Record<string, string> = { done: "", empty: "TikTok tiada data seminit", error: "gagal — cuba semula dalam 6 jam" };

export function ShopSheetSection({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const [day, setDay] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const pick = day && day >= from && day <= to ? `&date=${day}` : "";
  const res = useJson<SheetResp>(`/api/brand/shop?view=sheet&from=${from}&to=${to}${pick}`);
  return (
    <ShopSection res={res} goTab={goTab} from={from} realtime uses={["live minutes", "live OFFICIAL", "live MARKETING"]}
      what="Reporting Sheet 20 minit (LIVE rasmi & marketing)" title="Reporting Sheet — slot 20 minit (LIVE rasmi & marketing)">
      {(d) => {
        const slots = new Map((d.slots ?? []).map((s) => [s.slot, s]));
        const hours = new Map((d.hours ?? []).filter((h) => h.cost > 0).map((h) => [h.hour, h]));
        const otherCost = sum(d.hours ?? [], (h) => h.cost_all - h.cost);
        const lives = d.lives ?? [];
        const days = d.days ?? [];
        const used = SHEET.filter((ss) => all
          || [0, 1, 2, 3, 4, 5].some((j) => slots.has(ss.i * 6 + j)) || [0, 1].some((k) => hours.has(ss.i * 2 + k)));
        const tGmv = sum(d.slots ?? [], (s) => s.gmv), tCost = sum(d.hours ?? [], (h) => h.cost);
        const tMin = sum(d.slots ?? [], (s) => s.minutes);
        const peak = Math.max(0, ...(d.slots ?? []).map((s) => s.peak));
        const pending = lives.filter((l) => l.running || !l.minutes_status).length;
        const opts = days.some((x) => x.date === d.date) ? days : [{ date: d.date, lives: 0 }, ...days];
        const R = "px-2 py-1 text-right tabular-nums";
        return (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs font-semibold text-ink">
                Tarikh
                <select className="input mt-1 block !py-1.5 text-sm" value={d.date} onChange={(e) => setDay(e.target.value)}>
                  {opts.map((x) => (
                    <option key={x.date} value={x.date}>{fmtDate(x.date)}{x.lives ? ` · ${x.lives} LIVE` : " · tiada data seminit"}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 pb-1.5 text-xs text-ink">
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Tunjuk semua 12 sesi
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Kpi Icon={TrendingUp} label="G.Revenue (LIVE)" value={fmtRM(tGmv)} neutral />
              <Kpi Icon={Wallet} label="Cost (GMV Max LIVE)" value={fmtRM(tCost)} neutral />
              <Kpi Icon={Gauge} label="ROI" value={tCost > 0 && slots.size ? fmtRoas(roas(tGmv, tCost)) : "—"} neutral />
              <Kpi Icon={Users} label="Puncak penonton" value={fmtNum(peak)} neutral />
              <Kpi Icon={Clock} label="D.Time" value={`${Math.floor(tMin / 60)}j ${tMin % 60}m`} neutral />
              <Kpi Icon={Radio} label="LIVE" value={fmtNum(lives.length)} neutral />
            </div>
            {!slots.size && (
              <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
                {lives.length === 0
                  ? `Tiada LIVE akaun rasmi / marketing pada ${fmtDate(d.date)}.`
                  : pending
                    ? `${pending} LIVE pada ${fmtDate(d.date)} belum ada data seminit — TikTok hanya beri selepas LIVE tamat; disegerak dalam ~10 minit.`
                    : `TikTok tiada data seminit untuk LIVE pada ${fmtDate(d.date)}.`}
              </p>
            )}
            {used.length > 0 && (
              <div className="overflow-x-auto rounded-2xl border border-line bg-white/70">
                <table className="w-full min-w-[820px] text-sm">
                  <caption className="sr-only">Reporting Sheet {fmtDate(d.date)} — slot 20 minit</caption>
                  <thead className="bg-primary/[0.06] text-xs text-ink">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">Sesi</th>
                      <th className="px-2 py-2 text-left font-bold">Masa</th>
                      <th className="px-2 py-2 text-right font-bold" title="Purata penonton seminit dalam slot">C.Viewers</th>
                      <th className="px-2 py-2 text-right font-bold" title="Sasaran ROAS kempen GMV Max LIVE (ikut jam)">R.Target</th>
                      <th className="px-2 py-2 text-right font-bold">G.Revenue</th>
                      <th className="px-2 py-2 text-right font-bold" title="Spend GMV Max LIVE ikut jam">Cost</th>
                      <th className="px-2 py-2 text-right font-bold" title="Tiada dalam API TikTok">V.Boost</th>
                      <th className="px-2 py-2 text-right font-bold" title="Tiada dalam API TikTok">C.V.Boost</th>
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
                          <td className={R} title={sl ? `Puncak ${fmtNum(sl.peak)} · ${fmtNum(sl.views)} views` : undefined}>{sl ? fmtNum(sl.viewers) : "—"}</td>
                          {s % 3 === 0 && (
                            <td rowSpan={3} className={`${R} border-l border-line/40 align-middle`}>
                              {!hr?.bids?.length ? "—" : hr.bids.length > 2
                                ? `${Math.min(...hr.bids).toFixed(2)}–${Math.max(...hr.bids).toFixed(2)}`
                                : hr.bids.map((b) => b.toFixed(2)).join(" / ")}
                            </td>
                          )}
                          <td className={`${R} font-semibold text-ink`} title={sl ? `${fmtNum(sl.orders)} SKU orders` : undefined}>{sl ? fmtRM(sl.gmv) : "—"}</td>
                          {s % 3 === 0 && (
                            <td rowSpan={3} className={`${R} border-x border-line/40 align-middle`}
                              title={hr ? `GMV iklan LIVE ${fmtRM(hr.ad_gmv)}` : undefined}>{hr ? fmtRM(hr.cost) : "—"}</td>
                          )}
                          <td className={`${R} text-muted-fg`}>—</td>
                          <td className={`${R} text-muted-fg`}>—</td>
                          <td className={R}>{sl ? `${sl.minutes} min` : "—"}</td>
                        </tr>
                      );
                    }))}
                  </tbody>
                  <tfoot className="border-t-2 border-line bg-primary/[0.04] text-xs font-bold text-ink">
                    <tr>
                      <td className="px-3 py-2" colSpan={2}>Jumlah</td>
                      <td className={R}>puncak {fmtNum(peak)}</td>
                      <td className={R} />
                      <td className={R}>{fmtRM(tGmv)}</td>
                      <td className={R}>{fmtRM(tCost)}</td>
                      <td className={R} colSpan={2} />
                      <td className={R}>{tMin} min</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            {otherCost > 0.005 && (
              <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-xs text-ink">
                GMV Max LIVE juga berbelanja {fmtRM(otherCost)} pada {fmtDate(d.date)} untuk akaun lain (bukan akaun
                LIVE rasmi / marketing kedai, cth. affiliate) — tidak dikira dalam Cost & ROI di atas. Lihat jadual ikut jam di bawah.
              </p>
            )}
            {lives.length > 0 && (
              <ul className="flex flex-wrap gap-2 text-xs">
                {lives.map((l) => (
                  <li key={l.live_id} className="rounded-lg border border-line bg-white/70 px-2.5 py-1 text-ink">
                    <b>@{l.creator_username ?? "—"}</b> · {ACC[l.account_type] ?? l.account_type} · {l.start}–{l.end ?? "sedang LIVE"} · {fmtRM(l.gmv)}
                    {l.running ? " · belum tamat" : !l.minutes_status ? " · menunggu data seminit"
                      : MIN_STATUS[l.minutes_status] ? ` · ${MIN_STATUS[l.minutes_status]}` : ""}
                  </li>
                ))}
              </ul>
            )}
            <Note>
              Sumber: TikTok Shop Analytics (LIVE Performance Per Minute) — hanya LIVE akaun rasmi & marketing yang sudah
              tamat (7 hari terakhir semasa disambung, kemudian setiap LIVE baharu); LIVE affiliate tiada data seminit. C.Viewers = purata penonton seminit dalam slot
              (LIVE serentak dijumlahkan; puncak dalam tooltip). G.Revenue = GMV LIVE semua sumber (organik + iklan).
              D.Time = minit LIVE dalam slot. Cost & R.Target ikut jam (GMV Max LIVE, stat_time_hour) bagi kempen pada akaun
              LIVE rasmi / marketing kedai sahaja — satu nilai untuk 3 slot jam itu; R.Target = sasaran ROAS kempen (roas_bid).
              V.Boost / C.V.Boost: tiada dalam API TikTok.
            </Note>
          </>
        );
      }}
    </ShopSection>
  );
}

/* ── Hint / links for tabs that only gain organic context ───────── */

/**
 * Not connected: the "Sambung TikTok Shop" hint. Connected: nothing — unless
 * `from` is given and the range has no T+1 shop data yet, then the T+1 note
 * (so missing shop-based alerts don't read as "all clear").
 */
export function ShopBaseHint({ goTab, what, from }: { goTab: (k: string) => void; what: string; from?: string }) {
  const res = useShop<ShopBase>("base");
  if (!res.data) return null;
  if (!ready(res.data)) return <ShopHint base={res.data} goTab={goTab} what={what} />;
  const shop = res.data.shop!;
  if (!from || !t1Pending(shop, from)) return null;
  const cap = what.charAt(0).toUpperCase() + what.slice(1);
  return <T1Pending shop={shop} lead={`${cap}:`} />;
}

/** Links to the whole-shop product / video tabs (or the hint). */
export function ShopLinks({ goTab }: { goTab: (k: string) => void }) {
  const res = useShop<ShopBase>("base");
  if (!res.data) return null;
  if (!ready(res.data)) return <ShopHint base={res.data} goTab={goTab} what="produk & video seluruh kedai (organik + affiliate)" />;
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/15 bg-primary/[0.03] px-4 py-2 text-sm text-ink">
      <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      Termasuk jualan organik & affiliate (TikTok Shop):
      <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => goTab("kedai-produk")}>
        <PackageSearch className="h-3.5 w-3.5" aria-hidden="true" />Produk Kedai
      </button>
      <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => goTab("kedai-video")}>
        <Video className="h-3.5 w-3.5" aria-hidden="true" />Video Kedai
      </button>
    </p>
  );
}

/* ── Ringkasan: organic share of LIVE ───────────────────────────── */

export function ShopLiveShare({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<LivesResp>("lives", from, to);
  return (
    <ShopSection res={res} goTab={goTab} from={from} live uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE", "hourly"]} what="bahagian LIVE organik vs iklan" title="LIVE seluruh kedai — organik vs iklan">
      {(d) => <LiveSplit rows={d.rows ?? []} goTab={goTab} />}
    </ShopSection>
  );
}

function LiveSplit({ rows, goTab }: { rows: ShopLive[]; goTab?: (k: string) => void }) {
  const gmv = sum(rows, (r) => r.gmv);
  const ads = rows.filter((r) => r.source === "Iklan");
  const org = rows.filter((r) => r.source === "Organik");
  const organicEst = sum(rows, (r) => r.organic_est);
  const adGmv = sum(ads, (r) => r.ad_gmv);
  const gaps = rows.filter((r) => r.gap_hours.length > 0).length;
  const share = pct(organicEst, gmv);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Kpi Icon={Radio} label="LIVE kedai" value={fmtNum(rows.length)} sub={`GMV ${fmtRM(gmv)}`} />
        <Kpi Icon={Megaphone} label="LIVE dengan iklan" value={fmtNum(ads.length)} sub={`GMV kedai ${fmtRM(sum(ads, (r) => r.gmv))} · iklan ${fmtRM(adGmv)}`} />
        <Kpi Icon={ShoppingBag} label="LIVE organik" value={fmtNum(org.length)} sub={`GMV ${fmtRM(sum(org, (r) => r.gmv))}`} />
        <Kpi Icon={Sprout} label="GMV organik (anggaran)" value={fmtRM(organicEst)} sub={`${fmtPct(share)} daripada GMV LIVE kedai`} />
        <Kpi Icon={AlertTriangle} label="Jurang iklan" value={fmtNum(gaps)} sub="LIVE berjalan tanpa spend iklan" />
      </div>
      {gmv > 0 && (
        <div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img"
            aria-label={`Iklan ${fmtPct(100 - share)}, organik ${fmtPct(share)}`}>
            <span style={{ width: `${100 - share}%`, background: "#257de0" }} />
            <span style={{ width: `${share}%`, background: "#f2a600", borderLeft: share > 0 && share < 100 ? "2px solid white" : undefined }} />
          </div>
          <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-ink">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#257de0" }} aria-hidden="true" />Dari iklan GMV Max {fmtPct(100 - share)}</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#f2a600" }} aria-hidden="true" />Organik (anggaran) {fmtPct(share)}</span>
            {goTab && (
              <button className="ml-auto cursor-pointer text-primary underline-offset-2 hover:underline" onClick={() => goTab("live-organik")}>
                Lihat setiap LIVE →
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
  const { from, to } = useRange();
  const res = useShop<LivesResp>("lives", from, to);
  const [acc, setAcc] = useState("");
  const [src, setSrc] = useState<"" | "Iklan" | "Organik" | "gap">("");
  const cols: Col<ShopLive>[] = [
    { key: "date", label: "Tarikh", get: (r) => r.started_at, render: (r) => (
      <span className="whitespace-nowrap tabular-nums">{fmtDate(r.date)}<br />
        <span className="text-xs text-muted-fg">{r.started_at.slice(11, 16)}–{r.ended_at ? r.ended_at.slice(11, 16) : "?"}</span></span>
    ) },
    { key: "acc", label: "Akaun", get: (r) => r.creator_username, render: (r) => (
      <span className="block max-w-[200px]">
        <span className="block truncate font-semibold text-ink">@{r.creator_username || "—"}</span>
        <span className="text-xs text-muted-fg">{ACC[r.account_type] ?? r.account_type}</span>
      </span>
    ) },
    { key: "src", label: "Sumber", get: (r) => r.source, render: (r) => r.source === "Iklan"
      ? <span className="chip bg-sky-100 text-sky-800" title={r.campaign_name ?? ""}><Megaphone className="h-3 w-3" aria-hidden="true" />Iklan</span>
      : <span className="chip bg-yellow-100 text-yellow-800"><ShoppingBag className="h-3 w-3" aria-hidden="true" />Organik</span> },
    { key: "gmv", label: "GMV kedai", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "adg", label: "GMV iklan", get: (r) => r.ad_gmv, fmt: "rm", right: true, total: true },
    { key: "adc", label: "Spend iklan", get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
    { key: "org", label: "Organik (anggaran)", get: (r) => r.organic_est, fmt: "rm", right: true, total: true },
    { key: "orders", label: "Pesanan", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "views", label: "Views", get: (r) => r.views, fmt: "num", right: true, total: true },
    { key: "pcu", label: "PCU", get: (r) => r.pcu, fmt: "num", right: true },
    { key: "gap", label: "Jurang iklan", get: (r) => r.gap_hours.length, render: (r) => r.gap_hours.length ? (
      <span className="block max-w-[260px] text-xs">
        <span className="chip bg-red-100 text-red-700">Tiada spend {r.gap_hours.join(", ")}</span>
        {r.reasons.length > 0 && <span className="mt-0.5 block text-muted-fg">{r.reasons.join(" · ")}</span>}
      </span>
    ) : r.source === "Organik" && r.reasons.length ? (
      <span className="block max-w-[260px] text-xs text-muted-fg">{r.reasons.join(" · ")}</span>
    ) : r.gap_note ? <span className="text-xs text-muted-fg">{r.gap_note}</span> : <span className="text-muted-fg">—</span> },
    { key: "match", label: "Padanan iklan", get: (r) => r.ad_match ?? "", render: (r) => (
      <span className="text-xs text-muted-fg">{r.ad_match === "id" ? "ID LIVE sama" : r.ad_match ? "akaun + masa" : "—"}</span>
    ) },
  ];
  return (
    <div className="space-y-4">
      <ShopTodayCard goTab={goTab} quiet />
      <ShopFrame res={res} goTab={goTab} from={from} to={to} uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE"]} what="setiap LIVE (rasmi, marketing & affiliate) dengan tanda Iklan / Organik">
        {(d) => {
          const all = d.rows ?? [];
          const rows = all.filter((r) =>
            (!acc || r.account_type === acc) &&
            (!src || (src === "gap" ? r.gap_hours.length > 0 : r.source === src)));
          const byAcc = Object.keys(ACC).map((k) => {
            const xs = all.filter((r) => r.account_type === k);
            return { k, n: xs.length, gmv: sum(xs, (r) => r.gmv), ads: xs.filter((r) => r.source === "Iklan").length };
          });
          return (
            <>
              <LiveSplit rows={all} />
              <div className="grid gap-3 md:grid-cols-3">
                {byAcc.map((a) => (
                  <div key={a.k} className="glass min-w-0 rounded-2xl p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-fg">Akaun {ACC[a.k]}</p>
                    <p className="text-lg font-extrabold tabular-nums text-ink">{fmtRM(a.gmv)}</p>
                    <p className="text-xs text-muted-fg">{a.n} LIVE · {a.ads} dengan iklan · {a.n - a.ads} organik</p>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {[["", "Semua akaun"], ...Object.entries(ACC)].map(([k, l]) => (
                  <button key={k || "all"} onClick={() => setAcc(k)} aria-pressed={acc === k}
                    className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${acc === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
                    {l}
                  </button>
                ))}
                <span className="mx-1 w-px self-stretch bg-line" aria-hidden="true" />
                {([["", "Semua"], ["Iklan", "Iklan"], ["Organik", "Organik (beg kuning)"], ["gap", "Jurang iklan"]] as const).map(([k, l]) => (
                  <button key={k || "all-src"} onClick={() => setSrc(k)} aria-pressed={src === k}
                    className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${src === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
                    {l}
                  </button>
                ))}
              </div>
              <DataTable title="Setiap LIVE kedai" subtitle={`${rows.length} daripada ${all.length} LIVE`} rows={rows} cols={cols}
                csvName={`kedai-live-${from}_${to}.csv`} minWidth={1320} rowKey={(r) => r.live_id}
                defaultSort={{ key: "date", dir: -1 }}
                rowClass={(r) => (r.gap_hours.length ? "bg-red-50/40" : "")}
                empty="Tiada LIVE kedai dalam julat ini (senarai LIVE TikTok Shop ialah T+1)." />
              <Note>
                Senarai LIVE dari TikTok Shop Analytics (Get Shop LIVE Performance List) untuk akaun rasmi, marketing & affiliate.
                Dipadankan dengan LIVE GMV Max ikut ID LIVE, atau akaun TikTok + masa bertindih. Tiada spend GMV Max = Organik.
                Organik (anggaran) = GMV kedai − GMV iklan (minimum 0). Jurang iklan = jam dalam LIVE tanpa spend kempen selepas
                iklan sudah berjalan (laporan GMV Max ikut jam); sebab hanya dinyatakan jika ada dalam data (bajet harian habis /
                kempen DISABLE / tiada kempen).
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
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: ProductRow[]; prev: { gmv: number; orders: number; spend: number; ad_gmv: number } }>("products", from, to);
  const cols: Col<ProductRow>[] = [
    { key: "title", label: "Produk", get: (r) => r.title, render: (r) => (
      <span className="flex min-w-0 max-w-[280px] items-center gap-2">
        {r.image_url
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={r.image_url} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" loading="lazy" />
          : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted"><PackageSearch className="h-4 w-4 text-muted-fg" aria-hidden="true" /></span>}
        <span className="min-w-0">
          <span className="block truncate font-semibold text-ink" title={r.title ?? ""}>{r.title || r.product_id}</span>
          <span className="block font-mono text-[11px] text-muted-fg">{r.product_id}{r.status && r.status !== "LIVE" ? ` · ${r.status}` : ""}</span>
        </span>
      </span>
    ) },
    { key: "gmv", label: "GMV kedai", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "orders", label: "Pesanan", get: (r) => r.orders, fmt: "num", right: true, total: true },
    { key: "items", label: "Item terjual", get: (r) => r.items_sold, fmt: "num", right: true, total: true },
    { key: "imp", label: "Impressions", get: (r) => r.impressions, fmt: "num", right: true, total: true },
    { key: "clk", label: "Klik", get: (r) => r.clicks, fmt: "num", right: true, total: true },
    { key: "ctr", label: "CTR", get: (r) => pct(r.clicks, r.impressions), render: (r) => fmtPct(pct(r.clicks, r.impressions)), right: true },
    { key: "cr", label: "Klik→pesanan", get: (r) => pct(r.orders, r.clicks), render: (r) => fmtPct(pct(r.orders, r.clicks)), right: true },
    { key: "ac", label: "Spend GMV Max", get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
    { key: "ag", label: "GMV iklan", get: (r) => r.ad_gmv, fmt: "rm", right: true, total: true },
    { key: "aroas", label: "ROAS iklan", get: (r) => roas(r.ad_gmv, r.ad_cost), fmt: "roas", right: true },
    { key: "org", label: "Organik (anggaran)", get: (r) => Math.max(0, r.gmv - r.ad_gmv), fmt: "rm", right: true, total: true },
  ];
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} uses={["products"]} what="prestasi setiap produk (organik + iklan)">
      {(d) => {
        const rows = d.rows ?? [];
        const gmv = sum(rows, (r) => r.gmv), spend = sum(rows, (r) => r.ad_cost), adGmv = sum(rows, (r) => r.ad_gmv);
        return (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
              <Kpi Icon={PackageSearch} label="Produk terjual" value={fmtNum(rows.filter((r) => r.gmv > 0).length)} sub={`${rows.length} produk ada trafik`} />
              <Kpi Icon={Store} label="GMV produk (kedai)" value={fmtRM(gmv)} cur={gmv} prev={d.prev.gmv} />
              <Kpi Icon={Wallet} label="Spend GMV Max" value={fmtRM(spend)} cur={spend} prev={d.prev.spend} neutral />
              <Kpi Icon={Megaphone} label="GMV dari iklan" value={fmtRM(adGmv)} sub={`${fmtPct(Math.min(100, pct(adGmv, gmv)))} daripada GMV produk`} />
              <Kpi Icon={Sprout} label="Organik (anggaran)" value={fmtRM(Math.max(0, gmv - adGmv))} />
            </div>
            <DataTable title="Produk — seluruh kedai" rows={rows} cols={cols} csvName={`kedai-produk-${from}_${to}.csv`}
              minWidth={1300} rowKey={(r) => r.product_id} defaultSort={{ key: "gmv", dir: -1 }} />
            <Note>
              Prestasi produk dari TikTok Shop Analytics (Get Shop Product Performance List, semua sumber trafik — top 200 produk sehari).
              Spend & GMV iklan = laporan produk GMV Max untuk ID produk yang sama. Organik = GMV kedai − GMV iklan, minimum 0 (anggaran).
            </Note>
          </>
        );
      }}
    </ShopFrame>
  );
}

export function ShopVideosTab({ goTab }: { goTab: (k: string) => void }) {
  const { from, to } = useRange();
  const res = useShop<ShopBase & { rows: VideoRow[] }>("videos", from, to);
  const [only, setOnly] = useState<"" | "ads" | "organic">("");
  const cols: Col<VideoRow>[] = [
    { key: "title", label: "Video", get: (r) => r.title, render: (r) => (
      <span className="block max-w-[260px]">
        <span className="block truncate font-semibold text-ink" title={r.title ?? ""}>{r.title || r.video_id}</span>
        <span className="block truncate text-xs text-muted-fg">@{r.creator || "—"}{r.author_type ? ` · ${accLabel(r.author_type)}` : ""}</span>
      </span>
    ) },
    { key: "src", label: "Sumber", get: (r) => (r.ad_cost > 0 ? "Iklan" : "Organik"), render: (r) => r.ad_cost > 0
      ? <span className="chip bg-sky-100 text-sky-800"><Megaphone className="h-3 w-3" aria-hidden="true" />Iklan</span>
      : <span className="chip bg-yellow-100 text-yellow-800"><Sprout className="h-3 w-3" aria-hidden="true" />Organik</span> },
    { key: "posted", label: "Dipos", get: (r) => r.posted_at, render: (r) => <span className="whitespace-nowrap text-xs tabular-nums">{r.posted_at ? fmtDate(r.posted_at.slice(0, 10)) : "—"}</span> },
    { key: "prod", label: "Produk", get: (r) => r.product_name, render: (r) => <span className="block max-w-[160px] truncate text-xs" title={r.product_name ?? ""}>{r.product_name || "—"}</span> },
    { key: "gmv", label: "GMV", get: (r) => r.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "sku", label: "Pesanan SKU", get: (r) => r.sku_orders, fmt: "num", right: true, total: true },
    { key: "views", label: "Views", get: (r) => r.views, fmt: "num", right: true, total: true },
    { key: "clk", label: "Klik produk", get: (r) => r.clicks, fmt: "num", right: true, total: true },
    { key: "likes", label: "Likes", get: (r) => r.likes, fmt: "num", right: true, total: true },
    { key: "comments", label: "Komen", get: (r) => r.comments, fmt: "num", right: true, total: true },
    { key: "shares", label: "Share", get: (r) => r.shares, fmt: "num", right: true, total: true },
    { key: "ac", label: "Spend GMV Max", get: (r) => r.ad_cost, fmt: "rm", right: true, total: true },
  ];
  return (
    <ShopFrame res={res} goTab={goTab} from={from} to={to} uses={["videos"]} what="prestasi setiap video (organik + iklan, termasuk affiliate)">
      {(d) => {
        const all = d.rows ?? [];
        const rows = all.filter((r) => !only || (only === "ads" ? r.ad_cost > 0 : r.ad_cost <= 0));
        const promoted = all.filter((r) => r.ad_cost > 0);
        return (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi Icon={Video} label="Video ada jualan/views" value={fmtNum(all.length)} />
              <Kpi Icon={Store} label="GMV video" value={fmtRM(sum(all, (r) => r.gmv))} />
              <Kpi Icon={Megaphone} label="Diiklankan (GMV Max)" value={fmtNum(promoted.length)} sub={`GMV ${fmtRM(sum(promoted, (r) => r.gmv))}`} />
              <Kpi Icon={Eye} label="Views" value={fmtNum(sum(all, (r) => r.views))} />
            </div>
            <div className="flex flex-wrap gap-2">
              {([["", "Semua"], ["ads", "Diiklankan"], ["organic", "Organik"]] as const).map(([k, l]) => (
                <button key={k || "all"} onClick={() => setOnly(k)} aria-pressed={only === k}
                  className={`cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${only === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
                  {l}
                </button>
              ))}
            </div>
            <DataTable title="Video — seluruh kedai" subtitle={`${rows.length} video`} rows={rows} cols={cols}
              csvName={`kedai-video-${from}_${to}.csv`} minWidth={1320} rowKey={(r) => r.video_id}
              defaultSort={{ key: "gmv", dir: -1 }} />
            <Note>
              Video dari TikTok Shop Analytics (Get Shop Video Performance List, semua jenis akaun termasuk affiliate — top 200 sehari).
              &quot;Iklan&quot; = video yang sama ada spend dalam laporan kreatif GMV Max pada julat ini.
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
  token: "TikTok menolak token sambungan ini semasa cuba membaharuinya, jadi segerak dihentikan. Sambung semula dan luluskan kebenaran sekali lagi di Seller Center.",
  revoked: "Penjual telah menarik balik kebenaran aplikasi di Seller Center. Sambung semula untuk meneruskan segerak.",
  expired: "Tempoh kebenaran TikTok Shop telah tamat. Sambung semula untuk meneruskan segerak.",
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

type ShopPick = { shop_id: string; shop_name: string | null; region: string | null; seller_type: string | null; selected: boolean };

export function ShopConnectCard() {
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

  // Visible progress while "Segerak sekarang" runs (it can take up to ~45 s).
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
      if (!r.ok) throw new Error(j.error || "Gagal.");
      return j;
    } finally {
      setBusy(null);
    }
  }
  async function connect() {
    try {
      const j = await call("connect", "/api/tiktok-shop/connect");
      if (j.url) { window.location.href = j.url; return; }
      toast("Kedai DEMO disambung");
      res.reload();
    } catch (e: any) {
      await alertDialog({ title: "Tidak berjaya", text: e?.message || "Ralat.", variant: "warning" });
    }
  }
  async function syncNow() {
    setResult(null);
    try {
      const j = await call("sync", "/api/tiktok-shop/sync");
      const text = j.note || "Segerak selesai";
      setResult({ ok: !j.partial && !j.busy, text, at: clock() });
      toast(text);
      res.reload();
    } catch (e: any) {
      setResult({ ok: false, text: e?.message || "Segerak gagal.", at: clock() });
      res.reload();
      await alertDialog({ title: "Segerak gagal", text: e?.message || "Ralat.", variant: "warning" });
    }
  }
  async function disconnect() {
    const ok = await confirmDialog({
      title: "Putuskan TikTok Shop?",
      text: "Token akan dipadam dan SEMUA data TikTok Shop yang disegerak untuk brand ini akan dipadam. Tindakan ini tidak boleh dibatalkan.",
      confirmText: "Putuskan & padam", danger: true,
    });
    if (!ok) return;
    try {
      await call("disconnect", "/api/tiktok-shop/disconnect");
      toast("TikTok Shop diputuskan, data dipadam");
      setShops(null);
      res.reload();
    } catch (e: any) {
      await alertDialog({ title: "Tidak berjaya", text: e?.message || "Ralat.", variant: "warning" });
    }
  }
  async function pick(id: string) {
    try {
      await call(`pick:${id}`, "/api/tiktok-shop/shops", { shop_id: id });
      toast("Kedai dipilih — sejarah 90 hari ditarik semula");
      res.reload();
    } catch (e: any) {
      await alertDialog({ title: "Tidak berjaya", text: e?.message || "Ralat.", variant: "warning" });
    }
  }

  const err = params.get("shop_err");
  return (
    <div className="glass min-w-0 rounded-2xl p-5">
      <div className="mb-3 flex items-center gap-2">
        <Store className="h-5 w-5 text-primary" aria-hidden="true" />
        <h2 className="text-base font-extrabold text-ink">TikTok Shop (Seller Center)</h2>
      </div>
      {params.get("shop") === "connected" && (
        <p className="mb-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />TikTok Shop disambung — sejarah 90 hari sedang ditarik.
        </p>
      )}
      {err && (
        <p className="mb-3 flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{SHOP_ERR[err] || "Sambungan TikTok Shop gagal."}{params.get("shop_code") ? ` (kod TikTok ${params.get("shop_code")})` : ""}
        </p>
      )}
      {res.loading && !d ? (
        <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Memuatkan…</p>
      ) : res.error && !d ? (
        <ErrorBox text={res.error} retry={res.reload} />
      ) : !conn ? (
        <>
          <p className="mb-4 text-sm text-muted-fg">
            Sambung kedai TikTok Shop anda untuk data <b>organik</b>: setiap LIVE (rasmi, marketing, affiliate — beg kuning),
            video, kad produk & GMV seluruh kedai. Hanya <b>analitik</b> dibaca — tiada pesanan, kewangan atau data pembeli.
          </p>
          {pendingApp(d) ? (
            <>
              <p className="mb-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                Menunggu konfigurasi app TikTok Shop — sambungan akan dibuka sebaik siap.
              </p>
              <button className="btn" disabled title="Menunggu konfigurasi app TikTok Shop">
                <Link2 className="h-4 w-4" aria-hidden="true" />Sambung TikTok Shop
              </button>
            </>
          ) : (
            <>
              <button className="btn" onClick={connect} disabled={busy === "connect"}>
                {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
                {d?.shop_configured ? "Sambung TikTok Shop" : "Sambung TikTok Shop (MOD DEMO)"}
              </button>
              {!d?.shop_configured && (
                <p className="mt-2 text-xs text-muted-fg">App TikTok Shop belum dikonfigurasi — butang ini menyambung kedai DEMO dengan data contoh.</p>
              )}
            </>
          )}
          <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-fg">
            <li>Log masuk Seller Center sebagai pemilik kedai (atau pengguna dengan akses kebenaran app).</li>
            <li>Kebenaran yang diminta: maklumat kedai yang dibenarkan + TikTok Shop Analytics sahaja.</li>
          </ul>
        </>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {conn.demo
              ? <span className="chip bg-amber-100 text-amber-800"><FlaskConical className="h-3 w-3" aria-hidden="true" />DEMO</span>
              : conn.needs_reauth
                ? <span className="chip bg-amber-100 text-amber-900"><AlertTriangle className="h-3 w-3" aria-hidden="true" />Perlu sambung semula</span>
                : <span className="chip bg-emerald-100 text-emerald-800"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />Bersambung</span>}
            {conn.last_sync_ok === false && !conn.needs_reauth && <span className="chip bg-danger/10 text-danger">Segerak ada ralat</span>}
            {partial && <span className="chip bg-amber-100 text-amber-800"><AlertTriangle className="h-3 w-3" aria-hidden="true" />Sebahagian data gagal</span>}
            {!conn.demo && conn.shop_id && conn.history_status !== "done" && (
              <span className="chip bg-sky-100 text-sky-800"><History className="h-3 w-3" aria-hidden="true" />Sedang tarik sejarah…</span>
            )}
          </div>
          <dl className="mb-3 grid grid-cols-2 gap-2 text-sm [&_dd]:break-words">
            <div><dt className="text-xs text-muted-fg">Kedai</dt><dd className="font-semibold">{conn.shop_name || "—"}{conn.shop_region ? ` (${conn.shop_region})` : ""}</dd></div>
            <div><dt className="text-xs text-muted-fg">Penjual</dt><dd className="font-semibold">{conn.seller_name || "—"}</dd></div>
            <div><dt className="text-xs text-muted-fg">Segerak terakhir</dt><dd className="font-semibold">{conn.last_sync_at ? `${fmtDate(conn.last_sync_at.slice(0, 10))} ${conn.last_sync_at.slice(11, 16)}` : "—"}</dd></div>
            <div><dt className="text-xs text-muted-fg">Data sehingga (T+1)</dt><dd className="font-semibold">{conn.latest_available_date ? fmtDate(conn.latest_available_date) : "—"}</dd></div>
            <div><dt className="text-xs text-muted-fg">Data bermula</dt><dd className="font-semibold">{conn.data_from ? fmtDate(conn.data_from) : "—"}</dd></div>
            {conn.expiring && <div><dt className="text-xs text-muted-fg">Kebenaran tamat</dt><dd className="font-semibold text-amber-700">{fmtDate(conn.expiring)}</dd></div>}
          </dl>
          {conn.needs_reauth && !conn.demo && (
            <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
              <p className="flex items-center gap-2 font-extrabold"><RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />Sila sambung semula TikTok Shop</p>
              <p className="mt-1">{REAUTH_FULL[conn.reauth ?? "expired"]}</p>
              {conn.reauth === "token" && conn.reauth_detail && <p className="mt-1 break-words text-xs">Jawapan TikTok: {conn.reauth_detail}</p>}
              <p className="mt-1 text-xs">Selepas disambung semula, sejarah 90 hari ditarik semula secara automatik.</p>
              {d?.shop_configured && (
                <button className="btn mt-2 !py-2" onClick={connect} disabled={!!busy}>
                  {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}Sambung semula TikTok Shop
                </button>
              )}
            </div>
          )}
          {conn.last_error && !conn.needs_reauth && (
            <p className={`mb-3 break-words rounded-lg px-3 py-2 text-xs ${partial ? "border border-amber-300 bg-amber-50 text-amber-900" : "bg-danger/10 text-danger"}`}>
              {partial && <b>Data lain berjaya disegerak; yang gagal: </b>}{conn.last_error}
            </p>
          )}
          {!conn.shop_id && (
            <p className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Pilih kedai yang mahu dipaparkan di bawah untuk mula segerak.
            </p>
          )}
          {many && (
            <div className="mb-3 space-y-1">
              <p className="text-xs font-semibold text-muted-fg">Kedai dibenarkan ({conn.shops}) — pilih satu:</p>
              {shops === null ? (
                <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />Memuatkan kedai…</p>
              ) : shops.map((s) => (
                <label key={s.shop_id} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input type="radio" name="tts-shop" checked={s.selected} disabled={!!busy} onChange={() => pick(s.shop_id)} />
                  <span className="min-w-0 truncate">{s.shop_name || s.shop_id} <span className="text-xs text-muted-fg">{s.region}</span></span>
                </label>
              ))}
            </div>
          )}
          {busy === "sync" && (
            <p className="mb-3 flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900" role="status" aria-live="polite">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
              <span>
                <b>Sedang segerak dengan TikTok Shop… {elapsed}s</b>
                <span className="block text-xs">
                  {elapsed < 4 ? "Menyemak kebenaran & token…" : elapsed < 12 ? "Menarik LIVE hari ini & GMV kedai ikut jam…" : "Menarik senarai harian LIVE, produk & video (T+1)…"}
                  {" "}Boleh ambil masa sehingga 45 saat.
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
              <RefreshCw className={`h-4 w-4 ${busy === "sync" ? "animate-spin" : ""}`} aria-hidden="true" />{busy === "sync" ? "Sedang segerak…" : "Segerak sekarang"}
            </button>
            {d?.shop_configured && (conn.demo || conn.expiring) && !conn.needs_reauth && (
              <button className="btn-ghost !py-2" onClick={connect} disabled={!!busy}>
                <Link2 className="h-4 w-4" aria-hidden="true" />{conn.demo ? "Sambung kedai sebenar" : "Sambung semula"}
              </button>
            )}
            <button className="btn-ghost !py-2 text-danger" onClick={disconnect} disabled={!!busy}>
              <Unplug className="h-4 w-4" aria-hidden="true" />Putuskan
            </button>
          </div>
          <p className="mt-2 text-xs text-muted-fg">
            Segerak automatik setiap ~10 minit: jumlah LIVE hari ini (masa nyata) setiap kali; senarai harian (T+1) setiap 3 jam;
            sambungan pertama menarik sejarah 90 hari (ikut jam & seminit: 7 hari terakhir — had TikTok; selepas itu disimpan
            setiap hari). Token dibaharu automatik sebelum tamat (7 hari).
          </p>
        </>
      )}
      <p className="mt-3 flex items-start gap-1.5 text-xs text-muted-fg">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Data dari TikTok Shop Analytics — <TrendingUp className="inline h-3 w-3" aria-hidden="true" /> GMV, LIVE, video, produk; <Users className="inline h-3 w-3" aria-hidden="true" /> tiada maklumat pembeli disimpan.</span>
      </p>
    </div>
  );
}
