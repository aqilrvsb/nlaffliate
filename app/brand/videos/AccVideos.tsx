"use client";

/**
 * Beg Kuning gallery: one TikTok account's shop videos over a date range, as cards
 * (same look as LIVE Sekarang). Totals are the same rows as the Affiliate tab's
 * SALES BEG KUNING / TOTAL ORDER / BIL CONTENT for that account.
 * GMV Max posts show their cover and play in the card; other posts open on TikTok.
 */

import { useCallback, useMemo, useState } from "react";
import {
  ArrowLeft, CalendarPlus, ExternalLink, Eye, Megaphone, PlayCircle, ShoppingBag, Sprout, Store, Video,
} from "lucide-react";
import { fmtDate, fmtNum, fmtRM } from "@/lib/format";
import { useT } from "@/lib/lang";
import { PrivacyToggle } from "@/lib/privacy";
import { creativeBoundary } from "@/lib/creativeWindow";
import { type CutData, CutWarn, DateBar, ErrorBox, Kpi, Loading, Note, fmtRoas, roas, sum, todayMY, useJson } from "../kit";
import { AccLabel, CreatorAvatar } from "../avatar";
import { type ShopBase, accLabel } from "../tabsShop";
import { type PlayableVideo, VideoCard, VideoModal, VideoStats, mmss, useMore } from "../videoPlayer";

type Row = {
  video_id: string; title: string | null; creator: string | null; author_type: string | null;
  posted_at: string | null; posted_in_range: boolean; product_name: string | null; duration_secs: number | null;
  demo: boolean; gmv: number; sku_orders: number; items_sold: number; views: number; clicks: number; likes: number;
  ad_cost: number; ad_gmv: number;
  /** TikTok has an in-page preview (a GMV Max post of this brand). */
  playable: boolean;
  /** Stored cover URL (lib/videoCovers.ts), if one was kept already. */
  thumb: string | null;
};
type Resp = ShopBase & { rows: Row[]; data_to?: string | null; acc?: { username: string; aff: string | null; types: string[] } };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
type Only = "" | "sales" | "new" | "ads";
type Sort = "gmv" | "views" | "new";

export default function AccVideos({ acc: acc0, from: from0, to: to0, creativeMonthly = false }: { acc: string; from: string; to: string; creativeMonthly?: boolean }) {
  const t = useT();
  const acc = acc0.trim().replace(/^@/, "");
  const today = todayMY();
  const [range, setRange] = useState(() => {
    const f = DAY.test(from0) ? from0 : today, e = DAY.test(to0) ? to0 : f;
    return f <= e ? { from: f, to: e } : { from: e, to: f };
  });
  const { from, to } = range;
  const changeRange = useCallback((f: string, e: string) => {
    setRange({ from: f, to: e });
    const u = new URL(window.location.href);
    u.searchParams.set("from", f);
    u.searchParams.set("to", e);
    window.history.replaceState(null, "", u.toString());
  }, []);

  const url = acc ? `/api/brand/shop?view=accvideos&acc=${encodeURIComponent(acc)}&from=${from}&to=${to}` : null;
  const res = useJson<Resp>(url);
  const [only, setOnly] = useState<Only>("");
  const [sort, setSort] = useState<Sort>("gmv");
  const [open, setOpen] = useState<Row | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const more = useMore(20);

  const d = res.data;
  const all = useMemo(() => d?.rows ?? [], [d]);
  const ads = !!d?.ads_ready;
  const rows = useMemo(() => {
    const list = all.filter((r) =>
      only === "sales" ? r.gmv > 0 : only === "new" ? r.posted_in_range : only === "ads" ? r.ad_cost > 0 : true);
    const by: Record<Sort, (a: Row, b: Row) => number> = {
      gmv: (a, b) => b.gmv - a.gmv || b.views - a.views,
      views: (a, b) => b.views - a.views || b.gmv - a.gmv,
      new: (a, b) => (b.posted_at ?? "").localeCompare(a.posted_at ?? ""),
    };
    return [...list].sort(by[sort]);
  }, [all, only, sort]);

  const username = d?.acc?.username || acc;
  const rangeTxt = from === to ? fmtDate(from) : `${fmtDate(from)} – ${fmtDate(to)}`;
  const v = (r: Row): PlayableVideo => ({
    id: r.video_id, creator: r.creator || username, title: r.title, duration_secs: r.duration_secs,
    demo: r.demo || !!d?.shop?.demo, thumb: r.thumb, playable: r.playable,
  });
  const playableN = all.filter((r) => r.playable && !r.demo).length;
  const adCost = sum(all, (r) => r.ad_cost), adGmv = sum(all, (r) => r.ad_gmv);
  const late = !!d?.data_to && d.data_to < to;

  const chip = (k: Only, label: string, n: number) => (
    <button key={k || "all"} type="button" onClick={() => { setOnly(k); more.reset(); }} aria-pressed={only === k}
      className={`min-h-[36px] cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-semibold ${only === k ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
      {t(label)} <span className="tabular-nums opacity-75">({n})</span>
    </button>
  );
  const stats = (r: Row): [string, string][] => [
    ["Views", fmtNum(r.views)],
    [t("Pesanan SKU"), fmtNum(r.sku_orders)],
    [t("Klik produk"), fmtNum(r.clicks)],
    [t("Item terjual"), fmtNum(r.items_sold)],
    ...(ads && r.ad_cost > 0
      ? ([[t("Spend GMV Max"), fmtRM(r.ad_cost)], ["ROAS", fmtRoas(roas(r.ad_gmv, r.ad_cost))]] as [string, string][])
      : []),
  ];

  return (
    <main className="touch-40 mx-auto min-h-screen max-w-[1500px] space-y-4 p-3 sm:p-6">
      <header className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4">
        <CreatorAvatar username={username} size="lg" className="!h-12 !w-12 !text-sm" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-widest text-primary">{t("Galeri video Beg Kuning")}</p>
          <AccLabel username={username} aff={d?.acc?.aff} className="text-lg font-extrabold"
            sub={(d?.acc?.types ?? []).map((x) => accLabel(t, x)).join(" · ") || null} />
          <p className="mt-0.5 text-xs tabular-nums text-muted-fg">{rangeTxt}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <PrivacyToggle label={t("Kaburkan nama brand & akaun (untuk screenshot)")} />
          {acc && (
            <a className="btn-ghost !py-2 text-xs" href={`https://www.tiktok.com/@${encodeURIComponent(username)}`} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t("Profil TikTok")}
            </a>
          )}
          <a className="btn-ghost !py-2 text-xs" href="/brand?tab=affiliate-report">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />{t("Dashboard Brand")}
          </a>
        </div>
      </header>
      <CutWarn data={d as CutData} />

      <DateBar from={from} to={to} onChange={changeRange} snapBefore={creativeMonthly ? creativeBoundary(today) : undefined} />

      {!acc ? (
        <p className="glass rounded-2xl p-6 text-center text-sm text-muted-fg">{t("Akaun tidak sah.")}</p>
      ) : res.loading && !d ? (
        <Loading />
      ) : res.error && !d ? (
        <ErrorBox text={res.error} retry={res.reload} />
      ) : !d?.shop?.shop_id ? (
        <p className="glass rounded-2xl p-6 text-center text-sm text-muted-fg">{t("Sambung TikTok Shop (Seller Center) dahulu")}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
            <Kpi Icon={Store} label={t("SALES BEG KUNING")} value={fmtRM(sum(all, (r) => r.gmv))} />
            <Kpi Icon={ShoppingBag} label={t("Pesanan SKU")} value={fmtNum(sum(all, (r) => r.sku_orders))} />
            <Kpi Icon={Video} label={t("Video")} value={fmtNum(all.length)}
              sub={t("{n} dipos dalam julat", { n: all.filter((r) => r.posted_in_range).length })} />
            <Kpi Icon={Eye} label="Views" value={fmtNum(sum(all, (r) => r.views))} />
            {ads
              ? <Kpi Icon={Megaphone} label={t("Spend GMV Max")} value={fmtRM(adCost)} sub={`ROAS ${fmtRoas(roas(adGmv, adCost))}`} />
              : <Kpi Icon={PlayCircle} label={t("Boleh dimainkan di sini")} value={`${fmtNum(playableN)} / ${fmtNum(all.length)}`} />}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {chip("", "Semua", all.length)}
            {chip("sales", "Ada jualan", all.filter((r) => r.gmv > 0).length)}
            {chip("new", "Dipos dalam julat", all.filter((r) => r.posted_in_range).length)}
            {ads && chip("ads", "Diiklankan", all.filter((r) => r.ad_cost > 0).length)}
            <label className="ml-auto flex items-center gap-2 text-xs text-muted-fg">
              {t("Susun")}
              <select className="input min-h-[36px] !w-auto !py-1 text-xs" value={sort}
                onChange={(e) => { setSort(e.target.value as Sort); more.reset(); }}>
                <option value="gmv">GMV</option>
                <option value="views">Views</option>
                <option value="new">{t("Terbaru dipos")}</option>
              </select>
            </label>
          </div>

          {rows.length === 0 ? (
            <div className="glass rounded-2xl p-8 text-center">
              <Video className="mx-auto mb-2 h-7 w-7 text-muted-fg" aria-hidden="true" />
              <p className="font-semibold text-ink">{t("Tiada video Beg Kuning untuk akaun ini dalam julat ini.")}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {rows.slice(0, more.n).map((r) => (
                <VideoCard key={r.video_id} v={v(r)} onExpand={r.playable && !r.demo ? () => setOpen(r) : undefined}>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {ads && (r.ad_cost > 0
                      ? <span className="chip bg-sky-100 !px-1.5 !py-0 text-xs lg:text-[10px] text-sky-800"><Megaphone className="h-3 w-3" aria-hidden="true" />{t("Iklan GMV Max")}</span>
                      : <span className="chip bg-yellow-100 !px-1.5 !py-0 text-xs lg:text-[10px] text-yellow-800"><Sprout className="h-3 w-3" aria-hidden="true" />{t("Organik")}</span>)}
                    {r.posted_in_range && (
                      <span className="chip bg-emerald-100 !px-1.5 !py-0 text-xs lg:text-[10px] text-emerald-800"><CalendarPlus className="h-3 w-3" aria-hidden="true" />{t("Baru dipos")}</span>
                    )}
                  </div>
                  <p className="mt-1 text-xl font-extrabold tabular-nums text-ink">{fmtRM(r.gmv)}</p>
                  <p className="text-xs tabular-nums text-muted-fg">
                    {t("Dipos")} {r.posted_at ? fmtDate(r.posted_at.slice(0, 10)) : "—"}
                    {r.duration_secs != null ? ` · ${mmss(r.duration_secs)}` : ""}
                  </p>
                  <div className="mt-1"><VideoStats items={stats(r)} /></div>
                  {r.product_name && <p className="mt-1 truncate text-xs text-muted-fg" title={r.product_name}>{t("Produk")}: <span className="pv">{r.product_name}</span></p>}
                </VideoCard>
              ))}
            </div>
          )}
          {rows.length > more.n && (
            <div className="text-center">
              <button type="button" className="btn-ghost !py-2 text-xs" onClick={more.more}>
                {t("Tunjuk lagi ({n} lagi)", { n: rows.length - more.n })}
              </button>
            </div>
          )}

          <VideoModal v={open ? v(open) : null} onClose={close}>
            {open && (
              <>
                <p className="text-2xl font-extrabold tabular-nums text-ink">{fmtRM(open.gmv)}</p>
                <VideoStats items={[
                  [t("Dipos"), open.posted_at ? fmtDate(open.posted_at.slice(0, 10)) : "—"],
                  [t("Produk"), open.product_name || "—", true],
                  ...stats(open),
                ]} />
              </>
            )}
          </VideoModal>

          <div className="space-y-1">
            <Note>{t("Jumlah di atas sama dengan SALES BEG KUNING, TOTAL ORDER dan BIL CONTENT akaun ini dalam tab Laporan Affiliate (julat tarikh yang sama).")}</Note>
            <Note>{t("{n} daripada {m} video boleh dimainkan terus di kad (post GMV Max, dengan gambar depan). Video lain tiada pratonton rasmi dari TikTok — butang Main di TikTok membukanya di TikTok.", { n: playableN, m: all.length })}</Note>
            {late && <Note>{t("Data video TikTok Shop T+1 — sehingga {d}.", { d: fmtDate(d.data_to) })}</Note>}
          </div>
        </>
      )}
    </main>
  );
}
