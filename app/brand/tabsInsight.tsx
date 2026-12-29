"use client";

import { useCallback, useMemo, useState } from "react";
import {
  AlertOctagon, AlertTriangle, Rocket, Star, GraduationCap, Target, Radio, Wallet, TrendingUp, Gauge, ShoppingBag,
  Eye, Film, Package, Users, Layers, Trophy, Link2, ClipboardList, BadgeCheck,
} from "lucide-react";
import { fmtRM, fmtNum, fmtDate, durationToSeconds } from "@/lib/format";
import { useT, useText, useLang } from "@/lib/lang";
import {
  type AdsLink, type Base, type Col, type Prev, AdsHint, adsLink, DataTable, Frame, Kpi, KpiRow, Loading, Note, roas, fmtRoas, shopMain, shopMode, sum, useJson, useRange,
  hourInWindow, inWindow, useWindow,
} from "./kit";
import { BADGE } from "./shellBits";
import {
  type LivesResp, type ShopLive, ShopBaseHint, ShopFrame, ShopLinks, ShopHourSection, SheetSessions, ShopCreatorRanking, ShopTopPV,
  accLabel, liveSecs, useShop,
} from "./tabsShop";
import { CreatorAvatar } from "./avatar";
import { LiveSheetSection } from "./liveSheet";
import { type PlayableVideo, VideoModal, VideoStats, VideoThumb, ttUrl } from "./videoPlayer";
import type { TFn } from "@/lib/i18n";
import { PERF } from "@/lib/perfRules";

const ICONS = { spend: Wallet, gmv: TrendingUp, roas: Gauge, orders: ShoppingBag };
const roasTotal = <T,>(gmv: (r: T) => number, cost: (r: T) => number) => (rows: T[]) => roas(sum(rows, gmv), sum(rows, cost));

export type Room = {
  id: number; advertiser_id: string; advertiser_name: string | null; store_id: string | null;
  campaign_id: string; campaign_name: string | null; room_id: string; tt_account_name: string | null;
  live_name: string | null; live_status: string | null; duration: string | null; demo: boolean;
  launched_at: string | null; ended_at: string | null; synced_at: string | null;
  live_views: number; cost: number; gross_revenue: number; roi: number; orders: number;
  /** When the spend last went up (Malaysia time; set by a DB trigger on every sync that raises it). */
  cost_changed_at?: string | null;
  /** "Name (AFL-…)" of the registered affiliate linked to tt_account_name (display only). */
  aff?: string | null;
};
type RoomsResp = Base & { rooms: Room[]; prev?: Prev & { lives: number; views: number }; targets?: Record<string, number> };

const HARI = ["Isnin", "Selasa", "Rabu", "Khamis", "Jumaat", "Sabtu", "Ahad"];
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

/* ── Tindakan Hari Ini ────────────────────────────────────────────── */

export type Action = {
  severity: "tinggi" | "sederhana" | "peluang"; kind: string; date: string; subject: string; detail: string; action: string; spend: number;
  /** LIVE-account actions: the TikTok account + the badge on its LIVE Sekarang card. */
  acc?: string | null; badge?: string;
};
export const SEV = {
  tinggi: { label: "Tinggi", Icon: AlertOctagon, chip: "bg-red-100 text-red-800", bar: "border-l-red-500" },
  sederhana: { label: "Sederhana", Icon: AlertTriangle, chip: "bg-amber-100 text-amber-900", bar: "border-l-amber-500" },
  peluang: { label: "Peluang", Icon: Rocket, chip: "bg-emerald-100 text-emerald-800", bar: "border-l-emerald-500" },
} as const;

/**
 * Today's actions (counts + list + rules) — shown under the LIVE Sekarang wall.
 * shop = no GMV Max yet: the actions come from TikTok Shop data alone (lib/shopActions).
 */
export function ActionsPanel({ d, shop, goTab, from }: { d: Base & { rows: Action[] }; shop: boolean; goTab: (k: string) => void; from: string }) {
  const t = useT();
  const [only, setOnly] = useState<Action["severity"] | "">("");
  const all = d.rows ?? [];
  const rows = only ? all.filter((a) => a.severity === only) : all;
  const count = (s: Action["severity"]) => all.filter((a) => a.severity === s).length;
  return (
    <>
      <div className="grid grid-cols-3 gap-3">
        {(Object.keys(SEV) as Action["severity"][]).map((s) => {
          const v = SEV[s];
          const on = only === s;
          return (
            <button key={s} onClick={() => setOnly(on ? "" : s)} aria-pressed={on}
              className={`glass min-w-0 cursor-pointer rounded-2xl p-3 text-left transition ${on ? "ring-2 ring-primary" : ""}`}>
              <span className={`chip ${v.chip}`}><v.Icon className="h-3 w-3" aria-hidden="true" />{t(v.label)}</span>
              <p className="mt-1 text-2xl font-extrabold tabular-nums text-ink">{count(s)}</p>
            </button>
          );
        })}
      </div>
      {rows.length === 0 ? (
        <div className="glass rounded-2xl p-8 text-center text-sm text-muted-fg">
          {t("Tiada tindakan diperlukan hari ini menurut data TikTok.")}
        </div>
      ) : (
        <ul className="space-y-2">
          {rows.map((a, i) => {
            const v = SEV[a.severity];
            return (
              <li key={i} className={`glass min-w-0 rounded-2xl border-l-4 p-4 ${v.bar}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`chip ${v.chip}`}><v.Icon className="h-3 w-3" aria-hidden="true" />{t(v.label)}</span>
                  <span className="text-xs font-bold uppercase tracking-wide text-muted-fg">{a.kind}</span>
                  <span className="ml-auto text-xs tabular-nums text-muted-fg">{fmtDate(a.date)}</span>
                </div>
                <p className="mt-1 break-words font-extrabold text-ink">{a.subject}</p>
                <p className="break-words text-sm text-muted-fg">{a.detail}</p>
                <p className="mt-1 break-words text-sm text-ink"><b>{t("Cadangan:")}</b> {a.action}</p>
              </li>
            );
          })}
        </ul>
      )}
      <Note>
        {shop
          ? t("Peraturan (data TikTok Shop sahaja): LIVE tanpa jualan = akaun LIVE ≥ 2 jam dalam julat dengan GMV kedai RM0 · Akaun LIVE terbaik = GMV sejam tertinggi (≥ 2 LIVE, ≥ 2 jam, GMV ≥ RM300) · Jam laku tanpa LIVE = antara 6 jam paling laku (GMV kedai ikut jam) tanpa LIVE kedai berjalan · Produk laris = 3 produk teratas ikut GMV · Video laku = video dengan GMV ≥ RM200 (5 teratas). Amaran iklan (spend tanpa GMV, ROI bawah sasaran, jurang iklan) muncul selepas GMV Max disambung.")
          : t("Peraturan (semua dari data TikTok): spend ≥ RM50 dengan GMV RM0 · ROI di bawah sasaran ROI TikTok (roas_bid) selepas spend ≥ RM100 · ROI ≥ 1.3× sasaran dengan ≥ 80% bajet harian digunakan · kreatif berstatus Authorization needed / Rejected / Not delivering / Unavailable. Dengan TikTok Shop disambung: Jurang iklan (LIVE masih berjalan selepas spend GMV Max berhenti) & LIVE organik laku (akaun tanpa kempen GMV Max LIVE, GMV kedai ≥ RM300 dalam julat).")}
      </Note>
      {!shop && <ShopBaseHint goTab={goTab} what={t("amaran Jurang iklan & LIVE organik laku")} from={from} />}
    </>
  );
}

/* ── Ranking Akaun LIVE ───────────────────────────────────────────── */

/** One TikTok account over the range — the marketer's "Reporting Live User" columns. */
type Rank = {
  /** @account (without "@"); aff = linked affiliate's "Name (AFL-…)". */
  acc: string; aff: string | null; sub: string | null; types: string | null; lives: number; secs: number;
  sales: number | null; viewers: number | null; items: number | null;
  spend: number | null; gross: number | null; target: number | null; label: RankLabel;
};
type RankLabel = "Bintang" | "Atas sasaran" | "Perlu coaching" | "";
const rankRoi = (r: Rank) => (r.spend && r.gross != null ? r.gross / r.spend : null);

export function RankingTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<RoomsResp>(`/api/brand/data?view=report&from=${from}&to=${to}`);
  const { win } = useWindow();
  // A connected TikTok Shop is the main source (every LIVE, ads or not); GMV Max adds Spend / Gross / ROI.
  if (shopMain(res.data))
    return <ShopRanking goTab={goTab} targets={res.data?.targets ?? {}} linked={adsLink(res.data)} />;
  return (
    <Frame res={res} from={from} to={to} goTab={goTab}>
      {(d) => {
        const rooms = (d.rooms ?? []).filter((r) => inWindow(win, r.launched_at?.replace("T", " "),
          r.live_status === "END" && r.ended_at ? r.ended_at.replace("T", " ") : null));
        const ranks = rankRooms(rooms, d.targets ?? {});
        return (
          <>
            <RankKpis ranks={ranks} prev={win.on ? undefined : d.prev} ads />
            <RankTable ranks={ranks} from={from} to={to} />
            <Note>
              {t("Tiada TikTok Shop disambung: setiap akaun dari room LIVE GMV Max (tempoh = live_duration). Sambung TikTok Shop untuk Jenis, Total Sales, Viewers & Items.")}{" "}
              <RankLegend by="Gross Revenue" />
            </Note>
          </>
        );
      }}
    </Frame>
  );
}

/** Ranking from the Seller Center LIVE list (same matched rows as Report LIVE, so the totals agree). */
function ShopRanking({ goTab, targets, linked }: { goTab: (k: string) => void; targets: Record<string, number>; linked: AdsLink }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useShop<LivesResp>("lives", from, to);
  const { win } = useWindow();
  const ads = !!res.data?.ads_ready;
  const ranks = useMemo(
    () => rankLives((res.data?.rows ?? []).filter((l) => inWindow(win, l.started_at, l.ended_at)), ads, targets, t),
    [res.data, ads, targets, t, win]);
  return (
    <div className="space-y-4">
      {res.data && !ads && <AdsHint goTab={goTab} linked={linked} />}
      <ShopFrame res={res} goTab={goTab} from={from} to={to} lives uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE"]}
        what="ranking akaun LIVE kedai">
        {(d) => (
          <>
            <RankKpis ranks={ranks} prev={win.on ? undefined : d.prev} ads={ads} />
            <RankTable ranks={ranks} from={from} to={to} />
            <Note>
              {t("Total Sales, Items & Tempoh = Seller Center (setiap LIVE kedai, ikut @akaun). Spend, Gross Revenue & ROI = GMV Max yang dipadankan pada LIVE yang sama (seperti Report LIVE); Viewers = LIVE views GMV Max bila ada iklan, jika tidak views Seller Center. ROI = Gross Revenue ÷ Spend.")}{" "}
              {ads && <RankLegend by="Total Sales" />}
            </Note>
          </>
        )}
      </ShopFrame>
    </div>
  );
}

function RankLegend({ by }: { by: string }) {
  const t = useT();
  return (
    <>
      {t("Sasaran = sasaran ROI TikTok akaun itu (jika tiada sasaran: 1).")}{" "}
      <b>{t("Bintang")}</b> {t("= {by} dalam suku teratas dan ROI ≥ sasaran.", { by })}{" "}
      <b>{t("Atas sasaran")}</b> {t("= ROI ≥ sasaran tetapi {by} bukan suku teratas.", { by })}{" "}
      <b>{t("Perlu coaching")}</b> {t("= ada spend dan ROI < 0.7 × sasaran, atau ROI < 1.")}
    </>
  );
}

function RankKpis({ ranks, prev, ads }: { ranks: Rank[]; prev?: { lives?: number; gmv?: number; spend?: number }; ads: boolean }) {
  const t = useT();
  const shop = ranks.some((r) => r.sales != null);
  const lives = sum(ranks, (r) => r.lives), sales = sum(ranks, (r) => r.sales ?? 0);
  const spend = sum(ranks, (r) => r.spend ?? 0), gross = sum(ranks, (r) => r.gross ?? 0);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Kpi Icon={Users} label={t("Akaun LIVE")} value={fmtNum(ranks.length)} sub={ads
        ? t("{a} Bintang · {b} atas sasaran · {c} perlu coaching", { a: count(ranks, "Bintang"), b: count(ranks, "Atas sasaran"), c: count(ranks, "Perlu coaching") })
        : undefined} />
      <Kpi Icon={Radio} label="Total Live" value={fmtNum(lives)} cur={prev?.lives != null ? lives : undefined} prev={prev?.lives} />
      {shop && <Kpi Icon={TrendingUp} label="Total Sales" value={fmtRM(sales)} cur={prev?.gmv != null ? sales : undefined} prev={prev?.gmv} />}
      {ads && <Kpi Icon={Wallet} label="Spend" value={fmtRM(spend)} neutral />}
      {ads && <Kpi Icon={Gauge} label="ROI" value={spend > 0 ? fmtRoas(roas(gross, spend)) : "—"} sub={`Gross Revenue ${fmtRM(gross)}`} />}
    </div>
  );
}

function RankTable({ ranks, from, to }: { ranks: Rank[]; from: string; to: string }) {
  const t = useT();
  const cols: Col<Rank>[] = [
    { key: "acc", label: "Live User", get: (r) => r.acc, render: (r) => (
      <span className="flex max-w-[260px] items-center gap-2">
        <CreatorAvatar username={r.acc} />
        <span className="block min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="pv truncate font-semibold text-ink" title={r.aff ?? `@${r.acc}`}>{r.aff ?? `@${r.acc}`}</span>
            {r.label === "Bintang" && <Star className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-label={t("Bintang")} />}
          </span>
          {(r.aff ? `@${r.acc}` : r.sub) && (
            <span className="pv block truncate text-xs text-muted-fg" title={r.aff ? `@${r.acc}` : r.sub!}>{r.aff ? `@${r.acc}` : r.sub}</span>
          )}
          {r.label && r.label !== "Bintang" && (
            <span className={`chip mt-0.5 !py-0 text-xs lg:text-[10px] ${r.label === "Atas sasaran" ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800"}`}>
              {r.label === "Atas sasaran" ? <Target className="h-3 w-3" aria-hidden="true" /> : <GraduationCap className="h-3 w-3" aria-hidden="true" />}{t(r.label)}
            </span>
          )}
        </span>
      </span>
    ) },
    { key: "types", label: t("Jenis"), get: (r) => r.types, className: "whitespace-nowrap text-xs" },
    { key: "lives", label: "Total Live", get: (r) => r.lives, fmt: "num", right: true, total: true },
    { key: "sales", label: "Total Sales", get: (r) => r.sales, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "viewers", label: "Viewers", get: (r) => r.viewers, fmt: "num", right: true, total: true },
    { key: "items", label: "Items", get: (r) => r.items, fmt: "num", right: true, total: true },
    { key: "secs", label: t("Tempoh"), get: (r) => r.secs, fmt: "dur", right: true, total: true },
    { key: "spend", label: "Spend", get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "gross", label: "Gross Revenue", get: (r) => r.gross, fmt: "rm", right: true, total: true },
    { key: "roi", label: "ROI", get: rankRoi, fmt: "roas", right: true,
      total: (rows) => { const s = sum(rows, (r) => r.spend ?? 0); return s > 0 ? roas(sum(rows, (r) => r.gross ?? 0), s) : null; } },
  ];
  const hasSales = ranks.some((r) => r.sales != null);
  return (
    <DataTable title={t("Ranking akaun LIVE (klik tajuk lajur untuk susun)")} rows={ranks} cols={cols}
      csvName={`ranking-akaun-live-${from}_${to}.csv`} minWidth={1180}
      defaultSort={{ key: hasSales ? "sales" : "gross", dir: -1 }}
      rowKey={(r) => r.acc} empty={t("Tiada LIVE dalam julat tarikh ini.")} />
  );
}

/** Seller Center LIVEs (with their GMV Max match) → one row per @account. */
function rankLives(rows: ShopLive[], ads: boolean, targets: Record<string, number>, t: TFn): Rank[] {
  const m = new Map<string, Rank & { typeSet: Set<string> }>();
  for (const l of rows) {
    const acc = l.creator_username || l.creator_nickname || "—";
    const k = acc.toLowerCase();
    const a = m.get(k) ?? {
      acc, aff: l.aff ?? null,
      sub: null, types: null, typeSet: new Set<string>(), lives: 0, secs: 0, sales: 0, viewers: 0, items: 0,
      spend: ads ? 0 : null, gross: ads ? 0 : null,
      target: targets[l.creator_nickname ?? ""] ?? targets[acc] ?? null, label: "" as RankLabel,
    };
    a.lives += 1; a.secs += liveSecs(l);
    // Viewers: same source as Report LIVE — GMV Max LIVE views when matched, else Seller Center views.
    a.sales! += l.gmv; a.viewers! += ads && l.ad_match && (l.ad_views ?? 0) > 0 ? l.ad_views! : l.views; a.items! += l.items_sold;
    if (ads && l.ad_match) { a.spend! += l.ad_cost; a.gross! += l.ad_gmv; }
    if (l.account_type) a.typeSet.add(l.account_type);
    a.sub = a.sub ?? (l.creator_nickname && l.creator_nickname !== acc ? l.creator_nickname : null);
    a.aff = a.aff ?? l.aff ?? null;
    m.set(k, a);
  }
  const list = [...m.values()].map(({ typeSet, ...a }) => ({
    ...a, types: [...typeSet].map((x) => accLabel(t, x)).join(", ") || null,
  }));
  return withLabels(list, (a) => a.sales ?? 0);
}

/** GMV Max rooms (no TikTok Shop connected) → one row per account. */
function rankRooms(rooms: Room[], targets: Record<string, number>): Rank[] {
  const m = new Map<string, Rank>();
  for (const r of rooms) {
    const acc = r.tt_account_name || "—";
    const a = m.get(acc) ?? {
      acc, aff: r.aff ?? null, sub: null, types: null, lives: 0, secs: 0,
      sales: null, viewers: null, items: null, spend: 0, gross: 0, target: targets[acc] ?? null, label: "" as RankLabel,
    };
    a.lives += 1; a.secs += durationToSeconds(r.duration);
    a.spend! += r.cost; a.gross! += r.gross_revenue;
    m.set(acc, a);
  }
  return withLabels([...m.values()], (a) => a.gross ?? 0);
}

/** Star / on-target / needs-coaching: ROI against the account's own TikTok target ROI (1 when none). */
function withLabels(list: Rank[], size: (a: Rank) => number): Rank[] {
  const sizes = list.map(size).sort((x, y) => y - x);
  const q = sizes.length ? sizes[Math.max(0, Math.ceil(sizes.length / 4) - 1)] : 0;
  return list.map((a) => ({ ...a, label: rankLabel(a, size(a), q) }));
}

function rankLabel(a: Rank, size: number, topQuartile: number): RankLabel {
  const roi = rankRoi(a);
  if (!a.spend || a.spend <= 0 || roi == null) return "";
  const target = a.target ?? 1;
  if (roi >= target) return size > 0 && size >= topQuartile ? "Bintang" : "Atas sasaran";
  if (roi < 1 || roi < 0.7 * target) return "Perlu coaching";
  return "";
}

const count = (ranks: Rank[], label: RankLabel) => ranks.filter((r) => r.label === label).length;

/* ── Masa Terbaik LIVE (heatmap) ──────────────────────────────────── */

type HourRow = { hour: string; campaign_id: string; campaign_name: string | null; tt_account_name: string | null; cost: number; gmv: number; orders: number; views: number };
type Cell = { gmv: number; cost: number; orders: number; views: number; days: Set<string> };
// Sequential single hue (rose, light → dark) — magnitude only.
const RAMP = ["#fff1f2", "#ffe4e6", "#fecdd3", "#fda4af", "#fb7185", "#f43f5e", "#e11d48", "#be123c", "#9f1239"];

export function BestTimeTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: HourRow[]; prev: Prev }>(`/api/brand/stats?view=hourly&from=${from}&to=${to}`);
  const [metric, setMetric] = useState<"gmv" | "roas">("gmv");
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null);
  return (
    <div className="space-y-4">
    <Frame res={res} from={from} to={to} goTab={goTab} src="hourly" shop={() => <><ShopHeatmap /><ShopHourSection goTab={goTab} /></>}>
      {(d) => {
        const rows = d.rows ?? [];
        const grid: Cell[][] = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ gmv: 0, cost: 0, orders: 0, views: 0, days: new Set<string>() })));
        for (const r of rows) {
          const dt = new Date(`${r.hour}Z`);
          const dow = (dt.getUTCDay() + 6) % 7;
          const c = grid[dow][dt.getUTCHours()];
          c.gmv += r.gmv; c.cost += r.cost; c.orders += r.orders; c.views += r.views; c.days.add(r.hour.slice(0, 10));
        }
        const MIN_COST = 10; // ROAS of a near-zero-spend cell is noise.
        const val = (c: Cell) => (metric === "gmv" ? c.gmv : c.cost >= MIN_COST ? roas(c.gmv, c.cost) : 0);
        const max = Math.max(0, ...grid.flat().map(val));
        const color = (c: Cell) => {
          const v = val(c);
          if (!v || !max) return "#f8fafc";
          return RAMP[Math.min(RAMP.length - 1, 1 + Math.floor((v / max) * (RAMP.length - 1)))];
        };
        const slots = grid.flatMap((row, di) => row.map((c, h) => ({ di, h, ...c, roas: roas(c.gmv, c.cost) })))
          .filter((s) => s.gmv > 0).sort((a, b) => b.gmv - a.gmv);
        const top3 = slots.slice(0, 3);
        const hc = hover ? grid[hover.d][hover.h] : null;
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.cost)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.orders)} prev={d.prev} icons={ICONS}
              extra={[{ Icon: Eye, label: "LIVE views", value: fmtNum(sum(rows, (r) => r.views)) }]} />

            <div className="glass rounded-2xl p-4">
              <p className="mb-2 flex items-center gap-2 text-sm font-bold text-ink"><Trophy className="h-4 w-4 text-amber-600" aria-hidden="true" />{t("Top 3 slot (ikut GMV)")}</p>
              {top3.length === 0 ? <p className="text-sm text-muted-fg">{t("Tiada data LIVE ikut jam dalam julat ini.")}</p> : (
                <ol className="grid gap-2 md:grid-cols-3">
                  {top3.map((s, i) => (
                    <li key={`${s.di}-${s.h}`} className="min-w-0 rounded-xl border border-line bg-white/70 p-3">
                      <p className="text-xs font-bold text-muted-fg">#{i + 1}</p>
                      <p className="font-extrabold text-ink">{t(HARI[s.di])} · {hh(s.h)}–{hh((s.h + 1) % 24)}</p>
                      <p className="text-sm tabular-nums text-ink">GMV {fmtRM(s.gmv)} · ROAS {fmtRoas(s.roas)}</p>
                      <p className="text-xs text-muted-fg">{t("{n} hari berdata · {o} orders", { n: s.days.size, o: fmtNum(s.orders) })}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="glass rounded-2xl p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-bold text-ink">{t("Peta haba: hari × jam ({m})", { m: metric === "gmv" ? "GMV" : "ROAS" })}</p>
                <div className="flex rounded-xl bg-white/70 p-1">
                  {([["gmv", "GMV"], ["roas", "ROAS"]] as const).map(([k, l]) => (
                    <button key={k} onClick={() => setMetric(k)} aria-pressed={metric === k}
                      className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold ${metric === k ? "bg-primary text-primary-fg" : "text-ink hover:bg-primary/10"}`}>{l}</button>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="border-separate text-xs lg:text-[10px]" style={{ borderSpacing: 2, minWidth: 700 }} onMouseLeave={() => setHover(null)}>
                  <thead>
                    <tr>
                      <th className="w-14" />
                      {Array.from({ length: 24 }, (_, h) => (
                        <th key={h} className="font-normal text-muted-fg">{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {grid.map((row, di) => (
                      <tr key={di}>
                        <th className="pr-1 text-right text-xs font-semibold text-ink">{t(HARI[di])}</th>
                        {row.map((c, h) => (
                          <td key={h} tabIndex={0} onMouseEnter={() => setHover({ d: di, h })} onFocus={() => setHover({ d: di, h })}
                            className={`h-6 w-6 cursor-default rounded ${hover?.d === di && hover?.h === h ? "outline outline-2 outline-ink" : ""}`}
                            style={{ background: color(c) }}
                            aria-label={`${t(HARI[di])} ${hh(h)}: GMV ${fmtRM(c.gmv)}, ROAS ${fmtRoas(roas(c.gmv, c.cost))}`} />
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-fg">
                <span className="flex items-center gap-1">{t("Rendah")}
                  <span className="flex">{RAMP.slice(1).map((c) => <span key={c} className="h-2.5 w-4" style={{ background: c }} />)}</span>
                  {t("Tinggi")} ({metric === "gmv" ? fmtRM(max) : fmtRoas(max)})
                </span>
                <span className="min-h-[1rem] text-ink">
                  {hover && hc ? <>
                    <b>{t(HARI[hover.d])} {hh(hover.h)}–{hh((hover.h + 1) % 24)}</b> · GMV {fmtRM(hc.gmv)} · Spend {fmtRM(hc.cost)} ·
                    ROAS {fmtRoas(roas(hc.gmv, hc.cost))} · {fmtNum(hc.orders)} orders · {hc.days.size === 1 ? t("1 hari") : t("{n} hari", { n: hc.days.size })}
                  </> : t("Hala tetikus / tab ke petak untuk butiran.")}
                </span>
              </div>
            </div>
            <Note>
              {t("Sumber: TikTok GMV Max, kempen LIVE ikut jam (stat_time_hour), dijumlahkan mengikut hari-dalam-minggu × jam untuk julat yang dipilih (cadangan: 30 hari). Mod ROAS hanya mewarnakan petak dengan spend ≥ RM{min}.", { min: MIN_COST })}
            </Note>
          </>
        );
      }}
    </Frame>
    {!shopMode(res.data) && <ShopHourSection goTab={goTab} />}
    </div>
  );
}

/**
 * Masa Terbaik from TikTok Shop data alone: whole-shop GMV per day-of-week × hour
 * (Get Shop Performance Per Hour) with the number of shop LIVEs that started in each slot.
 */
function ShopHeatmap() {
  const t = useT();
  const { from, to } = useRange();
  const hr = useJson<{ rows?: { date: string; hour: number; gmv: number; items_sold: number }[] }>(`/api/brand/shop?view=hourly&from=${from}&to=${to}`);
  const lv = useJson<LivesResp>(`/api/brand/shop?view=lives&from=${from}&to=${to}`);
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null);
  if ((hr.loading && !hr.data) || (lv.loading && !lv.data)) return <Loading />;
  const rows = (hr.data?.rows ?? []).filter((r) => r.hour >= 0 && r.hour < 24);
  if (!rows.length) return null; // the per-hour section below explains TikTok's 7-day limit
  type C = { gmv: number; items: number; starts: number; days: Set<string> };
  const grid: C[][] = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ gmv: 0, items: 0, starts: 0, days: new Set<string>() })));
  const dow = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  for (const r of rows) {
    const c = grid[dow(r.date)][r.hour];
    c.gmv += r.gmv; c.items += r.items_sold; c.days.add(r.date);
  }
  for (const l of lv.data?.rows ?? []) {
    const h = Number(l.started_at.slice(11, 13));
    if (Number.isInteger(h) && h >= 0 && h < 24) grid[dow(l.started_at.slice(0, 10))][h].starts += 1;
  }
  const max = Math.max(0, ...grid.flat().map((c) => c.gmv));
  const color = (c: C) => (!c.gmv || !max ? "#f8fafc" : RAMP[Math.min(RAMP.length - 1, 1 + Math.floor((c.gmv / max) * (RAMP.length - 1)))]);
  const top3 = grid.flatMap((row, di) => row.map((c, h) => ({ di, h, ...c }))).filter((s) => s.gmv > 0).sort((a, b) => b.gmv - a.gmv).slice(0, 3);
  const hc = hover ? grid[hover.d][hover.h] : null;
  return (
    <>
      <div className="glass rounded-2xl p-4">
        <p className="mb-2 flex items-center gap-2 text-sm font-bold text-ink"><Trophy className="h-4 w-4 text-amber-600" aria-hidden="true" />{t("Top 3 slot kedai (ikut GMV kedai)")}</p>
        <ol className="grid gap-2 md:grid-cols-3">
          {top3.map((s, i) => (
            <li key={`${s.di}-${s.h}`} className="min-w-0 rounded-xl border border-line bg-white/70 p-3">
              <p className="text-xs font-bold text-muted-fg">#{i + 1}</p>
              <p className="font-extrabold text-ink">{t(HARI[s.di])} · {hh(s.h)}–{hh((s.h + 1) % 24)}</p>
              <p className="text-sm tabular-nums text-ink">{t("GMV kedai {g} · {n} item", { g: fmtRM(s.gmv), n: fmtNum(s.items) })}</p>
              <p className="text-xs text-muted-fg">{t("{n} LIVE bermula · {d} hari berdata", { n: s.starts, d: s.days.size })}</p>
            </li>
          ))}
        </ol>
      </div>
      <div className="glass rounded-2xl p-4">
        <p className="mb-3 text-sm font-bold text-ink">{t("Peta haba kedai: hari × jam (GMV kedai, semua sumber)")}</p>
        <div className="overflow-x-auto">
          <table className="border-separate text-xs lg:text-[10px]" style={{ borderSpacing: 2, minWidth: 700 }} onMouseLeave={() => setHover(null)}>
            <thead>
              <tr>
                <th className="w-14" />
                {Array.from({ length: 24 }, (_, h) => (
                  <th key={h} className="font-normal text-muted-fg">{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.map((row, di) => (
                <tr key={di}>
                  <th className="pr-1 text-right text-xs font-semibold text-ink">{t(HARI[di])}</th>
                  {row.map((c, h) => (
                    <td key={h} tabIndex={0} onMouseEnter={() => setHover({ d: di, h })} onFocus={() => setHover({ d: di, h })}
                      className={`h-6 w-6 cursor-default rounded text-center align-middle font-bold ${c.gmv > max * 0.55 ? "text-white" : "text-ink"} ${hover?.d === di && hover?.h === h ? "outline outline-2 outline-ink" : ""}`}
                      style={{ background: color(c) }}
                      aria-label={`${t(HARI[di])} ${hh(h)}: ${t("GMV kedai {g}", { g: fmtRM(c.gmv) })}, ${t("{n} LIVE bermula", { n: c.starts })}`}>
                      {c.starts > 0 ? c.starts : ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-fg">
          <span className="flex items-center gap-1">{t("Rendah")}
            <span className="flex">{RAMP.slice(1).map((c) => <span key={c} className="h-2.5 w-4" style={{ background: c }} />)}</span>
            {t("Tinggi")} ({fmtRM(max)})
          </span>
          <span className="min-h-[1rem] text-ink">
            {hover && hc ? <>
              <b>{t(HARI[hover.d])} {hh(hover.h)}–{hh((hover.h + 1) % 24)}</b> · {t("GMV kedai {g} · {n} item", { g: fmtRM(hc.gmv), n: fmtNum(hc.items) })} ·
              {" "}{t("{n} LIVE bermula", { n: hc.starts })} · {hc.days.size === 1 ? t("1 hari") : t("{n} hari", { n: hc.days.size })}
            </> : t("Hala tetikus / tab ke petak untuk butiran.")}
          </span>
        </div>
      </div>
      <Note>
        {t("Sumber: TikTok Shop Analytics — GMV seluruh kedai ikut jam (semua sumber, organik + iklan; TikTok beri 7 hari terakhir, sistem simpan setiap hari sejak sambungan), dijumlah ikut hari-dalam-minggu × jam. Nombor dalam petak = bilangan LIVE kedai yang bermula pada jam itu.")}
      </Note>
    </>
  );
}

/* ── Reporting Sheet (LIVE per jam) ───────────────────────────────── */

export function ReportingSheetTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: HourRow[]; prev: Prev }>(`/api/brand/stats?view=hourly&from=${from}&to=${to}`);
  const { win } = useWindow();
  const cols: Col<HourRow>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.hour.slice(0, 10), fmt: "date", className: "whitespace-nowrap" },
    { key: "hour", label: t("Jam"), get: (r) => r.hour.slice(11, 13),
      render: (r) => { const h = Number(r.hour.slice(11, 13)); return <span className="whitespace-nowrap tabular-nums">{hh(h)}–{hh((h + 1) % 24)}</span>; } },
    { key: "acc", label: t("Akaun TikTok"), get: (r) => r.tt_account_name, render: (r) => <span className="pv font-semibold text-ink">{r.tt_account_name ? `@${r.tt_account_name}` : "—"}</span> },
    { key: "camp", label: t("Kempen"), get: (r) => r.campaign_name || r.campaign_id, className: "pv max-w-[240px] truncate text-xs text-muted-fg" },
    { key: "views", label: "Views", get: (r) => r.views, fmt: "num", right: true, total: true },
    { key: "cost", label: "Spend", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "gmv", label: "GMV", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roas", label: "ROAS", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
    { key: "orders", label: "Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
  ];
  return (
    <div className="space-y-4">
    <LiveSheetSection />
    {!shopMode(res.data) && <SheetSessions from={from} to={to} />}
    <Frame res={res} from={from} to={to} goTab={goTab} src="hourly" shop={() => <SheetSessions from={from} to={to} />}>
      {(d) => {
        const rows = (d.rows ?? []).filter((r) => hourInWindow(win, r.hour));
        return (
          <>
            <KpiRow spend={sum(rows, (r) => r.cost)} gmv={sum(rows, (r) => r.gmv)} orders={sum(rows, (r) => r.orders)} prev={win.on ? null : d.prev} icons={ICONS}
              extra={[{ Icon: Eye, label: "LIVE views", value: fmtNum(sum(rows, (r) => r.views)) }]} />
            <DataTable title={t("Reporting Sheet — LIVE ikut jam & akaun")} rows={rows} cols={cols}
              csvName={`reporting-sheet-${from}_${to}.csv`} minWidth={1000} rowKey={(r) => `${r.campaign_id}:${r.hour}`} />
            <Note>
              {t("Sumber: TikTok GMV Max, kempen LIVE ikut jam (stat_time_hour) — setiap kempen LIVE terikat pada satu akaun TikTok. Slot 10–30 minit ada di bahagian atas.")}
            </Note>
          </>
        );
      }}
    </Frame>
    </div>
  );
}

/* ── Produk & Video Terbaik ───────────────────────────────────────── */

type ProductAgg = { item_group_id: string; product_name: string | null; product_status: string | null; campaigns: number; cost: number; gmv: number; orders: number };
type CreativeAgg = {
  campaign_id: string; campaign_name: string | null; item_group_id: string; product_name: string | null; item_id: string;
  title: string | null; tt_account_name: string | null; authorization_type: string | null; delivery_status: string | null;
  cost: number; gmv: number; orders: number; impressions: number | null; clicks: number | null;
  /** Stored cover (lib/videoCovers.ts), if one was kept already. */
  thumb?: string | null;
};
/** view=products totals over ALL creatives of the range (the lists are capped at creative_cap). */
type CreativeTotals = {
  creatives: number; spend: number; gmv: number; orders: number;
  weak: number; weak_spend: number; weak_gmv: number; weak_orders: number;
};

/* ── GMV Max creatives as playable videos (same player as Video Kedai) ── */

type CreativeLike = { item_id: string; tt_account_name: string | null; title: string | null; thumb?: string | null };
/** item_id is the TikTok post id; Product Card ("-1") has no video. Demo ids are made up → placeholder. */
const creativeVideo = (r: CreativeLike, demo: boolean): PlayableVideo | null =>
  !r.item_id || r.item_id === "-1"
    ? null
    : { id: r.item_id, creator: r.tt_account_name, title: r.title, duration_secs: null, demo, thumb: r.thumb ?? null };
/** 9:16 play tile (opens the player); screen only, not in the CSV. */
function playCol<T extends CreativeLike>(t: TFn, demo: boolean, open: (r: T) => void): Col<T> {
  return {
    key: "play", label: t("Main video"), get: () => null, csv: false,
    render: (r) => {
      const v = creativeVideo(r, demo);
      return v ? <VideoThumb v={v} onOpen={() => open(r)} /> : <span className="text-muted-fg">—</span>;
    },
  };
}
/** TikTok link of the post (CSV gets the URL, like Video Kedai). */
function urlCol<T extends CreativeLike>(demo: boolean): Col<T> {
  return {
    key: "url", label: "URL", get: (r) => { const v = creativeVideo(r, demo); return v && !demo ? ttUrl(v) : ""; },
    render: (r) => {
      const v = creativeVideo(r, demo);
      if (!v || demo) return <span className="text-muted-fg">—</span>;
      const u = ttUrl(v);
      return <a className="touch-link inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold text-primary hover:underline" target="_blank" rel="noopener noreferrer" href={u} title={u}>TikTok ↗</a>;
    },
  };
}
/** Title + id cell; the title opens the player when the creative is a video. */
function CreativeTitle({ r, demo, onOpen, sub }: { r: CreativeLike; demo: boolean; onOpen: () => void; sub: string }) {
  const v = creativeVideo(r, demo);
  return (
    <div className="max-w-[260px]">
      {v ? (
        <button type="button" onClick={onOpen} title={r.title ?? ""}
          className="block max-w-full cursor-pointer truncate text-left font-semibold text-ink hover:text-primary hover:underline">{r.title || "—"}</button>
      ) : (
        <p className="truncate font-semibold text-ink" title={r.title ?? ""}>{r.title || "—"}</p>
      )}
      <p className="font-mono text-xs text-muted-fg">{sub}</p>
    </div>
  );
}
const statusText = (s: string | null) => (s ? STATUS_LABEL[s]?.label ?? s : "—");

export const STATUS_LABEL: Record<string, { label: string; chip: string }> = {
  IN_QUEUE: { label: "In queue", chip: "bg-slate-100 text-slate-700" },
  LEARNING: { label: "Learning", chip: "bg-sky-100 text-sky-800" },
  DELIVERING: { label: "Delivering", chip: "bg-emerald-100 text-emerald-800" },
  NOT_DELIVERYING: { label: "Not delivering", chip: "bg-amber-100 text-amber-900" },
  AUTHORIZATION_NEEDED: { label: "Authorization needed", chip: "bg-amber-100 text-amber-900" },
  EXCLUDED: { label: "Excluded", chip: "bg-slate-200 text-slate-700" },
  UNAVAILABLE: { label: "Unavailable", chip: "bg-red-100 text-red-800" },
  REJECTED: { label: "Rejected", chip: "bg-red-100 text-red-800" },
  NOT_ACTIVE: { label: "Not active", chip: "bg-slate-200 text-slate-700" },
};
function StatusChip({ s }: { s: string | null }) {
  if (!s) return <span className="text-muted-fg">—</span>;
  const v = STATUS_LABEL[s] ?? { label: s, chip: "bg-muted text-muted-fg" };
  return <span className={`chip whitespace-nowrap ${v.chip}`}>{v.label}</span>;
}
function PerfChip({ kind }: { kind: "best" | "weak" | null }) {
  const t = useT();
  if (kind === "best") return <span className="chip bg-amber-100 text-amber-900"><Star className="h-3 w-3" aria-hidden="true" />{t("Terbaik")}</span>;
  if (kind === "weak") return <span className="chip bg-red-100 text-red-800"><AlertTriangle className="h-3 w-3" aria-hidden="true" />{t("Lemah")}</span>;
  return <span className="text-muted-fg">—</span>;
}

export function ProductsVideosTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const en = useLang() === "en";
  const { from, to } = useRange();
  const res = useJson<Base & {
    products: ProductAgg[]; creatives: CreativeAgg[]; weak_creatives?: CreativeAgg[]; creative_totals?: CreativeTotals; creative_cap?: number;
  }>(`/api/brand/stats?view=products&from=${from}&to=${to}`);
  const [weakOnly, setWeakOnly] = useState(false);
  const [openC, setOpenC] = useState<CreativeAgg | null>(null);
  const closeC = useCallback(() => setOpenC(null), []);
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} src="creative" shop={() => <ShopTopPV goTab={goTab} />}>
      {(d) => {
        const products = d.products ?? [];
        const creatives = d.creatives ?? [];
        const bestP = new Set([...products].sort((a, b) => b.gmv - a.gmv).filter((p) => p.gmv > 0).slice(0, PERF.best.product).map((p) => p.item_group_id));
        const pKind = (p: ProductAgg) => (bestP.has(p.item_group_id) ? "best" : p.cost >= PERF.weakMinSpend.product && roas(p.gmv, p.cost) < 1 ? "weak" : null);
        // The server's list is the best by GMV (cut at creative_cap), so its top 5 are the brand's top 5.
        const bestC = new Set([...creatives].sort((a, b) => b.gmv - a.gmv).filter((c) => c.gmv > 0).slice(0, PERF.best.creative).map((c) => `${c.campaign_id}:${c.item_group_id}:${c.item_id}`));
        const cKind = (c: CreativeAgg) => (bestC.has(`${c.campaign_id}:${c.item_group_id}:${c.item_id}`) ? "best" : c.cost >= PERF.weakMinSpend.creative && roas(c.gmv, c.cost) < 1 ? "weak" : null);
        const demo = !!d.connection?.demo;
        const pRows = weakOnly ? products.filter((p) => pKind(p) === "weak") : products;
        // Weak-only: the server's own list of "Lemah" creatives (most spend first), not a filter of the GMV list.
        const ct = d.creative_totals ?? null;
        const cRows = weakOnly ? (d.weak_creatives ?? creatives.filter((c) => cKind(c) === "weak")) : creatives;
        const cAll = ct ? (weakOnly ? ct.weak : ct.creatives) : cRows.length;
        const cTot = ct
          ? weakOnly
            ? { cost: ct.weak_spend, gmv: ct.weak_gmv, roas: roas(ct.weak_gmv, ct.weak_spend), orders: ct.weak_orders }
            : { cost: ct.spend, gmv: ct.gmv, roas: roas(ct.gmv, ct.spend), orders: ct.orders }
          : undefined;
        const weakN = products.filter((p) => pKind(p) === "weak").length + (ct ? ct.weak : creatives.filter((c) => cKind(c) === "weak").length);

        const pCols: Col<ProductAgg>[] = [
          { key: "label", label: t("Prestasi"), get: (p) => pKind(p), render: (p) => <PerfChip kind={pKind(p)} /> },
          { key: "name", label: t("Produk"), get: (p) => p.product_name || p.item_group_id,
            render: (p) => (<div className="max-w-[280px]"><p className="pv truncate font-semibold text-ink" title={p.product_name ?? ""}>{p.product_name || "—"}</p><p className="font-mono text-xs text-muted-fg">{p.item_group_id}{p.product_status === "unavailable" ? " · unavailable" : ""}</p></div>) },
          // A count of campaigns (t("Kempen") = "Campaign" names one campaign elsewhere).
          { key: "camps", label: en ? "Campaigns" : "Kempen", get: (p) => p.campaigns, fmt: "num", right: true },
          { key: "cost", label: "Spend", get: (p) => p.cost, fmt: "rm", right: true, total: true },
          { key: "gmv", label: "GMV", get: (p) => p.gmv, fmt: "rm", right: true, total: true },
          { key: "roas", label: "ROAS", get: (p) => roas(p.gmv, p.cost), fmt: "roas", right: true, total: roasTotal((p) => p.gmv, (p) => p.cost) },
          { key: "orders", label: "Orders", get: (p) => p.orders, fmt: "num", right: true, total: true },
        ];
        const cCols: Col<CreativeAgg>[] = [
          { key: "label", label: t("Prestasi"), get: (c) => cKind(c), render: (c) => <PerfChip kind={cKind(c)} /> },
          playCol<CreativeAgg>(t, demo, setOpenC),
          { key: "video", label: "Video", get: (c) => c.title || c.item_id,
            render: (c) => <CreativeTitle r={c} demo={demo} onOpen={() => setOpenC(c)} sub={c.item_id} /> },
          { key: "creator", label: "Creator", get: (c) => c.tt_account_name, render: (c) => (c.tt_account_name ? `@${c.tt_account_name}` : "—"), className: "pv" },
          { key: "product", label: t("Produk"), get: (c) => c.product_name, className: "pv max-w-[200px] truncate text-xs" },
          { key: "status", label: "Status", get: (c) => c.delivery_status, render: (c) => <StatusChip s={c.delivery_status} /> },
          { key: "cost", label: "Spend", get: (c) => c.cost, fmt: "rm", right: true, total: true },
          { key: "gmv", label: "GMV", get: (c) => c.gmv, fmt: "rm", right: true, total: true },
          { key: "roas", label: "ROAS", get: (c) => roas(c.gmv, c.cost), fmt: "roas", right: true, total: roasTotal((c) => c.gmv, (c) => c.cost) },
          { key: "orders", label: "Orders", get: (c) => c.orders, fmt: "num", right: true, total: true },
          { key: "ctr", label: t("Klik produk %"), get: (c) => (c.impressions ? ((c.clicks ?? 0) / c.impressions) * 100 : null), fmt: "dec", right: true },
          urlCol<CreativeAgg>(demo),
        ];
        const ov = openC ? creativeVideo(openC, demo) : null;
        return (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi Icon={Package} label={en ? "Products" : "Produk"} value={fmtNum(products.length)} />
              <Kpi Icon={Film} label={t("Video berbelanja")} value={fmtNum(ct ? ct.creatives : creatives.length)} />
              <Kpi Icon={TrendingUp} label={t("GMV produk")} value={fmtRM(sum(products, (p) => p.gmv))} />
              <Kpi Icon={AlertTriangle} label={t("Lemah (perlu semak)")} value={fmtNum(weakN)} />
            </div>
            <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={weakOnly} onChange={(e) => setWeakOnly(e.target.checked)} />{t("Tunjuk yang lemah sahaja")}
            </label>
            <DataTable title={t("Produk terbaik (ikut GMV)")} rows={pRows} cols={pCols} csvName={`produk-terbaik-${from}_${to}.csv`}
              subtitle={t("Laporan peringkat produk TikTok mengira spend sedikit kurang daripada laporan kempen (biasanya bawah 1%). Angka kempen ialah rujukan.")} csvNote
              minWidth={820} defaultSort={{ key: "gmv", dir: -1 }} rowKey={(p) => p.item_group_id} />
            <DataTable title={t("Video terbaik (ikut GMV)")} rows={cRows} cols={cCols} csvName={`video-terbaik-${from}_${to}.csv`}
              totals={cTot}
              subtitle={cRows.length < cAll
                ? weakOnly
                  ? t("{a} teratas (ikut spend) daripada {b} yang lemah; jumlah dikira dari semua.", { a: fmtNum(cRows.length), b: fmtNum(cAll) })
                  : t("{a} teratas (ikut GMV) daripada {b}; jumlah dikira dari semua.", { a: fmtNum(cRows.length), b: fmtNum(cAll) })
                : undefined}
              csvNote
              minWidth={1400} defaultSort={{ key: "gmv", dir: -1 }} rowKey={(c) => `${c.campaign_id}:${c.item_group_id}:${c.item_id}`} />
            <VideoModal v={ov} onClose={closeC}>
              {openC && (
                <VideoStats items={[
                  ["Spend", fmtRM(openC.cost)], ["GMV", fmtRM(openC.gmv)],
                  ["ROAS", fmtRoas(roas(openC.gmv, openC.cost))], ["Orders", fmtNum(openC.orders)],
                  ["Status", statusText(openC.delivery_status)], ["Creator", openC.tt_account_name ? `@${openC.tt_account_name}` : "—", true],
                  [t("Produk"), openC.product_name || "—", true],
                  [t("Klik produk %"), openC.impressions ? (((openC.clicks ?? 0) / openC.impressions) * 100).toFixed(2) : "—"],
                ]} />
              )}
            </VideoModal>
            <Note>
              {t("Sumber: TikTok GMV Max peringkat produk (item_group_id, product_name) dan kreatif (item_id, title, tt_account_name, creative_delivery_status).")}{" "}
              <b>{t("Terbaik")}</b> {t("= 3 produk / 5 video teratas ikut GMV.")}{" "}
              <b>{t("Lemah")}</b> {t("= ROAS < 1 selepas spend ≥ RM50 (produk) atau ≥ RM30 (video). Product Card ada di tab sendiri.")}
            </Note>
            <ShopLinks goTab={goTab} />
          </>
        );
      }}
    </Frame>
  );
}

/* ── Data Quality (creative delivery status) ──────────────────────── */

type QualityRow = {
  campaign_id: string; campaign_name: string | null; item_group_id: string; product_name: string | null; item_id: string;
  title: string | null; tt_account_name: string | null; authorization_type: string | null; shop_content_type: string | null;
  delivery_status: string | null; last_seen: string; status_date?: string | null; synced_at: string;
  /** Stored cover (lib/videoCovers.ts), if one was kept already. */
  thumb?: string | null;
};
const STATUS_ORDER = Object.keys(STATUS_LABEL);
type StatusDay = { date: string; item_group_id: string; product_name: string | null; delivery_status: string | null; n: number };
type Coverage = { pairs: number; checked_today: number; since: string | null };

export function DataQualityTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & { rows: QualityRow[]; daily?: StatusDay[]; coverage?: Coverage | null }>(`/api/brand/stats?view=quality&from=${from}&to=${to}`);
  const [openQ, setOpenQ] = useState<QualityRow | null>(null);
  const closeQ = useCallback(() => setOpenQ(null), []);
  return (
    <Frame res={res} from={from} to={to} goTab={goTab} src="status">
      {(d) => {
        const rows = d.rows ?? [];
        const demo = !!d.connection?.demo;
        type P = { key: string; product: string; total: number } & Record<string, number | string>;
        const byProduct = new Map<string, P>();
        for (const r of rows) {
          const k = r.item_group_id;
          const p = byProduct.get(k) ?? ({ key: k, product: r.product_name || k, total: 0 } as P);
          p.total = Number(p.total) + 1;
          const s = r.delivery_status || "—";
          p[s] = (Number(p[s]) || 0) + 1;
          byProduct.set(k, p);
        }
        const pCols: Col<P>[] = [
          { key: "product", label: t("Produk"), get: (p) => p.product, className: "pv max-w-[260px] truncate font-semibold text-ink" },
          ...STATUS_ORDER.map((s) => ({ key: s, label: STATUS_LABEL[s].label, get: (p: P) => Number(p[s]) || 0, fmt: "num" as const, right: true, total: true })),
          // Marketer layout: statuses first, then the creative count as "Total" in the last column.
          { key: "total", label: "Total", get: (p) => p.total, fmt: "num", right: true, total: true, className: "font-bold text-ink" },
        ];
        const dCols: Col<QualityRow>[] = [
          playCol<QualityRow>(t, demo, setOpenQ),
          { key: "product", label: t("Produk"), get: (r) => r.product_name, className: "pv max-w-[200px] truncate text-xs" },
          { key: "title", label: t("Kreatif"), get: (r) => r.title || r.item_id,
            render: (r) => <CreativeTitle r={r} demo={demo} onOpen={() => setOpenQ(r)} sub={r.item_id === "-1" ? "Product Card" : r.item_id} /> },
          { key: "type", label: t("Jenis"), get: (r) => (r.shop_content_type === "PRODUCT_CARD" ? "Product Card" : r.shop_content_type === "VIDEO" ? "Video" : r.shop_content_type) },
          { key: "creator", label: "Creator", get: (r) => r.tt_account_name, render: (r) => (r.tt_account_name ? `@${r.tt_account_name}` : "—"), className: "pv" },
          { key: "status", label: "Status", get: (r) => r.delivery_status, render: (r) => <StatusChip s={r.delivery_status} /> },
          { key: "seen", label: t("Terakhir dilihat"), get: (r) => r.last_seen, fmt: "date", className: "whitespace-nowrap" },
          urlCol<QualityRow>(demo),
        ];
        const oq = openQ ? creativeVideo(openQ, demo) : null;
        type DP = { key: string; date: string; product: string; total: number } & Record<string, number | string>;
        const byDay = new Map<string, DP>();
        for (const r of d.daily ?? []) {
          const k = `${r.date}|${r.item_group_id}`;
          const p = byDay.get(k) ?? ({ key: k, date: r.date, product: r.product_name || r.item_group_id, total: 0 } as DP);
          p.total = Number(p.total) + r.n;
          const st = r.delivery_status || "—";
          p[st] = (Number(p[st]) || 0) + r.n;
          byDay.set(k, p);
        }
        const dayCols: Col<DP>[] = [
          { key: "date", label: t("Tarikh"), get: (p) => p.date, fmt: "date", className: "whitespace-nowrap" },
          { key: "product", label: t("Produk"), get: (p) => p.product, className: "pv max-w-[240px] truncate font-semibold text-ink" },
          ...STATUS_ORDER.map((st) => ({ key: st, label: STATUS_LABEL[st].label, get: (p: DP) => Number(p[st]) || 0, fmt: "num" as const, right: true, total: true })),
          { key: "total", label: "Total", get: (p) => p.total, fmt: "num", right: true, total: true, className: "font-bold text-ink" },
        ];
        const cov = d.coverage;
        const count = (s: string) => rows.filter((r) => r.delivery_status === s).length;
        const snap = rows.reduce((m, r) => (r.synced_at > m ? r.synced_at : m), "");
        return (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
              {STATUS_ORDER.map((s) => (
                <div key={s} className="glass min-w-0 rounded-2xl p-3">
                  <StatusChip s={s} />
                  <p className="mt-1 text-2xl font-extrabold tabular-nums text-ink">{count(s)}</p>
                </div>
              ))}
            </div>
            {cov && cov.pairs > 0 && (
              <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-xs text-ink">
                {t("Liputan semakan status hari ini:")} <b className="tabular-nums">{fmtNum(cov.checked_today)} / {fmtNum(cov.pairs)}</b>{" "}
                {t("pasangan kempen × produk yang berbelanja dalam julat ini (semua pasangan yang berbelanja dalam 30 hari disemak sekali sehari, yang belum disemak hari ini didahulukan setiap jam).")}
              </p>
            )}
            <DataTable title={t("Status kreatif ikut produk")} rows={[...byProduct.values()]} cols={pCols}
              csvName={`data-quality-${from}_${to}.csv`} minWidth={1200} rowKey={(p) => p.key} />
            {byDay.size > 0 ? (
              <DataTable title={t("Status kreatif ikut hari × produk (snapshot harian)")} rows={[...byDay.values()]} cols={dayCols}
                csvName={`data-quality-harian-${from}_${to}.csv`} minWidth={1300} rowKey={(p) => p.key} />
            ) : (
              <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
                {cov?.since
                  ? t("Tiada snapshot status harian dalam julat ini — snapshot bermula {d}.", { d: fmtDate(cov.since) })
                  : t("Tiada snapshot status harian dalam julat ini — snapshot pertama diambil pada kemas kini seterusnya.")}
              </p>
            )}
            <DataTable title={t("Butiran kreatif")} rows={rows} cols={dCols} csvName={`data-quality-butiran-${from}_${to}.csv`}
              minWidth={1160} rowKey={(r) => `${r.campaign_id}:${r.item_group_id}:${r.item_id}`} />
            <VideoModal v={oq} onClose={closeQ}>
              {openQ && (
                <VideoStats items={[
                  ["Status", statusText(openQ.delivery_status)], ["Creator", openQ.tt_account_name ? `@${openQ.tt_account_name}` : "—", true],
                  [t("Produk"), openQ.product_name || "—", true], [t("Kempen"), openQ.campaign_name || openQ.campaign_id, true],
                  [t("Terakhir dilihat"), openQ.last_seen ? fmtDate(openQ.last_seen) : "—"],
                ]} />
              )}
            </VideoModal>
            <Note>
              {t("Sumber: TikTok GMV Max peringkat kreatif — creative_delivery_status (label rasmi TikTok). API hanya beri status semasa, jadi kami rekod snapshot setiap hari (semakan terakhir {last}).", { last: snap ? `${snap.slice(11, 16)} ${fmtDate(snap.slice(0, 10))}` : "—" })}{" "}
              {t("Kad & jadual produk = set kreatif yang sama dengan jadual ikut hari, pada status terkini dalam julat (julat 1 hari = sama dengan baris hari itu). Julat sebelum snapshot pertama: kreatif yang dilihat dalam julat, status semasa.")}{" "}
              {t("Exploring / Explored / Outstanding / Performing: tidak disediakan oleh API TikTok.")}
            </Note>
          </>
        );
      }}
    </Frame>
  );
}

/* ── Creator Quantity ─────────────────────────────────────────────── */

type CreatorDay = { date: string; creators: number; affiliates: number; official: number; others: number; videos: number; unmapped: number; cost: number; gmv: number; orders: number };
type CreatorAgg = { tt_account_name: string; authorization_type: string | null; videos: number; days: number; cost: number; gmv: number; orders: number };
type PostDay = {
  date: string; posts: number; posts_with_links: number; creators: number; mass_auth_creators: number | null;
  post_mass?: number | null; identities?: number | null; creator_gmv?: number; has_meta?: boolean;
  errors: number; partial: number; skipped?: number; stores?: number; error: string | null; gmv: number;
};
const allSkipped = (r: PostDay) => !!r.skipped && r.skipped === r.stores;
type PostCreator = {
  user_name: string | null; display_name: string | null; identity_id?: string | null; identity_type: string | null; posts: number; posts_with_links: number;
  mass_auth: boolean | null; gmv: number; cost: number; first_seen: string | null;
};

/** "Beg Kuning" — the marketer's Post + Creator panels, from GMV Max authorized posts (per day). */
function BegKuning({ days, creators, snap }: { days: PostDay[]; creators: PostCreator[]; snap: { last: string | null; first: string | null } | null }) {
  const t = useT();
  const tx = useText();
  const { from, to } = useRange();
  const cur = days[0], prev = days[1];
  const head = (
    <h2 className="flex items-center gap-2 text-sm font-extrabold text-ink">
      <ClipboardList className="h-4 w-4 text-primary" aria-hidden="true" />{t("Beg Kuning — post dibenarkan GMV Max (Post & Creator)")}
    </h2>
  );
  if (!cur)
    return (
      <section className="space-y-2" aria-label={t("Beg Kuning")}>
        {head}
        <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
          {snap?.last
            ? t("Tiada snapshot Beg Kuning dalam julat ini — snapshot terkini {d}.", { d: fmtDate(snap.last) })
            : t("Belum ada snapshot Beg Kuning — diambil sekali sehari semasa kemas kini untuk setiap akaun iklan × kedai yang dipilih.")}
        </p>
      </section>
    );
  const k = (key: keyof PostDay) => ({ cur: Number(cur[key]) || 0, prev: prev ? Number(prev[key]) || 0 : undefined });
  const dCols: Col<PostDay>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    // Marketer "Creator Quantity" columns, in the marketer's order.
    { key: "gmv", label: "Post Gross Rev", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "links", label: "Posts w/ Links", get: (r) => r.posts_with_links, fmt: "num", right: true },
    { key: "posts", label: "Post Authorized", get: (r) => r.posts, fmt: "num", right: true },
    { key: "pmass", label: "Post Mass Auth", get: (r) => (r.has_meta === false ? null : r.post_mass ?? null), fmt: "num", right: true },
    { key: "cgmv", label: "Creator Gross Rev", get: (r) => (r.has_meta === false ? null : r.creator_gmv ?? null), fmt: "rm", right: true, total: true },
    { key: "cauth", label: "Creator Authorized", get: (r) => r.identities ?? null, fmt: "num", right: true },
    { key: "creators", label: "Total Creators", get: (r) => r.creators, fmt: "num", right: true },
    { key: "mass", label: "Creator Mass Auth", get: (r) => (r.has_meta === false ? null : r.mass_auth_creators), fmt: "num", right: true },
    { key: "st", label: "Status", get: (r) => t(r.errors ? "Gagal" : r.partial ? "Separa" : allSkipped(r) ? "Dilangkau" : "OK"),
      render: (r) => r.errors
        ? <span className="chip bg-red-100 text-red-800" title={tx(r.error)}>{t("Gagal")}</span>
        : r.partial ? <span className="chip bg-amber-100 text-amber-900" title={r.error == null ? t("Had halaman dicapai — sebahagian post sahaja") : tx(r.error)}>{t("Separa")}</span>
        : allSkipped(r) ? <span className="chip bg-slate-100 text-slate-700" title={t("Kedai tidak layak GMV Max (store/list) — tiada permintaan dihantar")}>{t("Dilangkau")}</span>
        : <span className="chip bg-emerald-100 text-emerald-800">OK</span> },
  ];
  const cCols: Col<PostCreator>[] = [
    // Business Center / non-TikTok identities have no username: show the display name, never an ID.
    { key: "acc", label: "Creator", get: (r) => r.user_name ?? r.display_name,
      render: (r) => (<div className="max-w-[220px]">
        <p className="pv truncate font-semibold text-ink">{r.user_name ? `@${r.user_name}` : r.display_name || t("(tanpa nama)")}</p>
        {r.user_name && r.display_name && r.display_name !== r.user_name && <p className="pv truncate text-xs text-muted-fg">{r.display_name}</p>}</div>) },
    { key: "type", label: t("Jenis identiti"), get: (r) => (r.identity_type ?? "").split(", ").map((a) => (AUTH_LABEL[a] !== undefined ? t(AUTH_LABEL[a]) : a)).join(", ") || "—" },
    { key: "posts", label: "Post", get: (r) => r.posts, fmt: "num", right: true, total: true },
    { key: "links", label: t("Post berpautan"), get: (r) => r.posts_with_links, fmt: "num", right: true, total: true },
    { key: "mass", label: "Mass authorization", get: (r) => (r.mass_auth == null ? null : r.mass_auth ? t("Ya") : "—"),
      render: (r) => (r.mass_auth ? <span className="chip bg-amber-100 text-amber-900"><BadgeCheck className="h-3 w-3" aria-hidden="true" />{t("Ya")}</span> : <span className="text-muted-fg">—</span>) },
    { key: "gmv", label: t("GMV (julat)"), get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "cost", label: t("Spend (julat)"), get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "first", label: t("Mula dilihat"), get: (r) => r.first_seen, fmt: "date", className: "whitespace-nowrap" },
  ];
  return (
    <section className="space-y-3" aria-label={t("Beg Kuning")}>
      {head}
      {cur.errors > 0 && (
        <p className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/10 px-4 py-2 text-sm text-danger">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("TikTok menolak permintaan post dibenarkan GMV Max pada {d}: {e}. Dicuba semula setiap 3 jam.", { d: fmtDate(cur.date), e: cur.error == null ? "—" : tx(cur.error) })}</span>
        </p>
      )}
      {!cur.errors && !cur.partial && allSkipped(cur) && (
        <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
          {t("Snapshot {d} dilangkau — TikTok (store/list) menyatakan kedai yang dipilih tidak layak GMV Max, jadi tiada post diminta.", { d: fmtDate(cur.date) })}
        </p>
      )}
      {!cur.errors && cur.partial > 0 && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{cur.error
            ? t("Snapshot {d} separa — TikTok menolak sebahagian permintaan: {e}.", { d: fmtDate(cur.date), e: tx(cur.error) })
            : t("Snapshot {d} separa — had halaman dicapai, sebahagian post sahaja.", { d: fmtDate(cur.date) })}</span>
        </p>
      )}
      <p className="text-xs text-muted-fg">{prev
        ? t("Snapshot {d} · perbandingan dengan {p}", { d: fmtDate(cur.date), p: fmtDate(prev.date) })
        : t("Snapshot {d}", { d: fmtDate(cur.date) })}</p>
      <div className="grid gap-3 lg:grid-cols-2">
        <div className="glass min-w-0 space-y-2 rounded-2xl p-3">
          <p className="text-xs font-bold uppercase tracking-wide text-muted-fg">Post</p>
          <div className="grid grid-cols-2 gap-2">
            <Kpi Icon={TrendingUp} label="Gross revenue" value={fmtRM(cur.gmv)} {...k("gmv")} />
            <Kpi Icon={Link2} label="Posts with links" value={fmtNum(cur.posts_with_links)} {...k("posts_with_links")} />
            <Kpi Icon={ClipboardList} label="Total authorized posts" value={fmtNum(cur.posts)} {...k("posts")} />
            {cur.has_meta !== false && cur.mass_auth_creators != null && <Kpi Icon={BadgeCheck} label="Creators with mass authorization" value={fmtNum(cur.mass_auth_creators)} {...k("mass_auth_creators")} />}
          </div>
        </div>
        <div className="glass min-w-0 space-y-2 rounded-2xl p-3">
          <p className="text-xs font-bold uppercase tracking-wide text-muted-fg">Creator</p>
          <div className="grid grid-cols-2 gap-2">
            <Kpi Icon={TrendingUp} label="Gross revenue" value={fmtRM(cur.gmv)} {...k("gmv")} />
            <Kpi Icon={ClipboardList} label="Total authorized posts" value={fmtNum(cur.posts)} {...k("posts")} />
            <Kpi Icon={Users} label="Total creators" value={fmtNum(cur.creators)} {...k("creators")} />
            {cur.has_meta !== false && cur.mass_auth_creators != null && <Kpi Icon={BadgeCheck} label="Creators with mass authorization" value={fmtNum(cur.mass_auth_creators)} {...k("mass_auth_creators")} />}
          </div>
        </div>
      </div>
      {snap?.first && snap.first > from && (
        <p className="rounded-xl border border-line bg-white/70 px-4 py-2 text-xs text-ink">
          {t("Data kreator bermula {d} — TikTok tidak memberi sejarah (snapshot diambil sekali sehari sejak itu).", { d: fmtDate(snap.first) })}
        </p>
      )}
      <DataTable title={t("Beg Kuning — ikut hari")} rows={days} cols={dCols} csvName={`beg-kuning-${from}_${to}.csv`} dropEmpty={["pmass", "cgmv", "mass"]}
        minWidth={1180} rowKey={(r) => r.date} />
      <DataTable title={t("Creator post dibenarkan (snapshot terkini)")} rows={creators} cols={cCols}
        csvName={`beg-kuning-creator-${from}_${to}.csv`} minWidth={980} defaultSort={{ key: "posts", dir: -1 }} dropEmpty={["mass"]}
        rowKey={(r) => `${r.user_name ?? r.identity_id ?? "?"}:${r.identity_type ?? ""}`} />
      <Note>
        {t("Sumber: TikTok GMV Max — /gmv_max/identity/get/ dan /gmv_max/video/get/, sekali sehari setiap akaun iklan × kedai, unik ikut item_id. Post Gross Rev = GMV semua video GMV Max hari itu; Posts w/ Links = post yang ada spu_id_list; Post Authorized = bilangan post dibenarkan; Post Mass Auth = post daripada creator yang kreatifnya berjenis AFFILIATE; Creator Gross Rev = GMV video berjenis AFFILIATE sahaja; Creator Authorized = identiti dengan product_gmv_max_available (snapshot hari itu); Total Creators = akaun TikTok berbeza; Creator Mass Auth = creator berjenis AFFILIATE. Kiraan unik merentas semua akaun iklan × kedai. Lajur yang sumbernya tiada untuk kedai ini tidak ditunjukkan (cth. Mass Auth bila post datang dari identiti Business Center tanpa username, atau tiada metadata kreatif).")}
      </Note>
    </section>
  );
}
const AUTH_LABEL: Record<string, string> = {
  TTS_TT: "Akaun rasmi TikTok Shop", AFFILIATE: "Affiliate", TT_USER: "Business Account",
  BC_AUTH_TT: "Business Center", AUTH_CODE: "Kod video", UNSET: "—",
};

export function CreatorsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<Base & {
    rows: CreatorDay[]; creators: CreatorAgg[]; post_days?: PostDay[]; post_creators?: PostCreator[];
    post_snap?: { last: string | null; first: string | null } | null;
  }>(`/api/brand/stats?view=creators&from=${from}&to=${to}`);
  const shopRanking = <ShopCreatorRanking goTab={goTab} />;
  // No video of that day has creative metadata yet → the creator split is unknown ("—"), not 0.
  const known = (r: CreatorDay, v: number) => (r.videos > 0 && r.unmapped >= r.videos ? null : v);
  const dCols: Col<CreatorDay>[] = [
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap" },
    { key: "creators", label: t("Creator aktif"), get: (r) => known(r, r.creators), fmt: "num", right: true },
    { key: "aff", label: "Affiliate", get: (r) => known(r, r.affiliates), fmt: "num", right: true },
    { key: "off", label: t("Akaun rasmi"), get: (r) => known(r, r.official), fmt: "num", right: true },
    { key: "oth", label: t("Lain-lain"), get: (r) => known(r, r.others), fmt: "num", right: true },
    { key: "videos", label: t("Video berbelanja"), get: (r) => r.videos, fmt: "num", right: true },
    { key: "cost", label: "Spend", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "gmv", label: "GMV", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roas", label: "ROAS", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
    { key: "orders", label: "Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
  ];
  const cCols: Col<CreatorAgg>[] = [
    { key: "acc", label: "Creator", get: (r) => r.tt_account_name || null, render: (r) => <span className="pv font-semibold text-ink">{r.tt_account_name ? `@${r.tt_account_name}` : t("(belum diketahui)")}</span> },
    { key: "auth", label: t("Jenis kebenaran"), get: (r) => { const l = AUTH_LABEL[r.authorization_type ?? ""]; return l !== undefined ? t(l) : r.authorization_type; } },
    { key: "videos", label: "Video", get: (r) => r.videos, fmt: "num", right: true, total: true },
    { key: "days", label: t("Hari aktif"), get: (r) => r.days, fmt: "num", right: true },
    { key: "cost", label: "Spend", get: (r) => r.cost, fmt: "rm", right: true, total: true },
    { key: "gmv", label: "GMV", get: (r) => r.gmv, fmt: "rm", right: true, total: true },
    { key: "roas", label: "ROAS", get: (r) => roas(r.gmv, r.cost), fmt: "roas", right: true, total: roasTotal((r) => r.gmv, (r) => r.cost) },
    { key: "orders", label: "Orders", get: (r) => r.orders, fmt: "num", right: true, total: true },
  ];
  return (
    <div className="space-y-4">
    <Frame res={res} from={from} to={to} goTab={goTab} src="creative" shop={() => <ShopCreatorRanking goTab={goTab} counts />}>
      {(d) => {
        const days = d.rows ?? [];
        const creators = d.creators ?? [];
        const known = creators.filter((c) => c.tt_account_name);
        const unmapped = sum(days, (r) => r.unmapped);
        return (
          <>
            <BegKuning days={d.post_days ?? []} creators={d.post_creators ?? []} snap={d.post_snap ?? null} />
            <h2 className="flex items-center gap-2 pt-2 text-sm font-extrabold text-ink">
              <Film className="h-4 w-4 text-primary" aria-hidden="true" />{t("Creator Quantity — video yang berbelanja")}
            </h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Kpi Icon={Users} label={t("Creator (julat)")} value={fmtNum(known.length)} />
              <Kpi Icon={Layers} label="Affiliate" value={fmtNum(known.filter((c) => c.authorization_type === "AFFILIATE").length)} />
              <Kpi Icon={Film} label={t("Video berbelanja")} value={fmtNum(sum(creators, (c) => c.videos))} />
              <Kpi Icon={TrendingUp} label={t("GMV dari video")} value={fmtRM(sum(creators, (c) => c.gmv))} />
            </div>
            <DataTable title={t("Creator Quantity — ikut hari")} rows={days} cols={dCols} csvName={`creator-quantity-${from}_${to}.csv`}
              minWidth={1000} rowKey={(r) => r.date} />
            <DataTable title={t("Creator — ikut GMV")} rows={creators} cols={cCols} csvName={`creator-${from}_${to}.csv`}
              minWidth={860} defaultSort={{ key: "gmv", dir: -1 }} rowKey={(r) => r.tt_account_name || "?"} />
            <Note>
              {unmapped > 0
                ? t("Sumber: TikTok GMV Max peringkat kreatif — video yang ada spend (item_id) dipadankan dengan tt_account_name & tt_account_authorization_type kreatif itu. Butiran creator dikemas kini setiap ~2.5 jam untuk produk yang aktif; {n} video-hari belum ada butiran creator. Product Card tidak dikira.", { n: unmapped })
                : t("Sumber: TikTok GMV Max peringkat kreatif — video yang ada spend (item_id) dipadankan dengan tt_account_name & tt_account_authorization_type kreatif itu. Butiran creator dikemas kini setiap ~2.5 jam untuk produk yang aktif. Product Card tidak dikira.")}
            </Note>
          </>
        );
      }}
    </Frame>
    {!shopMode(res.data) && shopRanking}
    </div>
  );
}


export { BADGE };
