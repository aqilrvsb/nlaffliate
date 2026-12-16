"use client";

/**
 * Run Iklan GMV → "Butiran" of one campaign: a plain-Malay "Apa patut saya buat?" checklist
 * (rules on the campaign's own numbers — no AI), the LIVE account + recent rooms (LIVE GMV Max),
 * the products (Product GMV Max) and every video with its status, results and a Buang / Pulihkan
 * button. All from stored data; a video plays in-page with the same player as Video Kedai.
 */

import { useMemo, useState } from "react";
import {
  AlertTriangle, CheckCircle2, Clock, ExternalLink, Film, Info, Lightbulb, Package, Radio, RotateCcw, Trash2, XCircle,
} from "lucide-react";
import { fmtNum, fmtRM } from "@/lib/format";
import { useT } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { GmvAccount, GmvCampaign } from "@/lib/adsControl";
import type { DetailCreative, GmvDetail } from "@/lib/adsGmvDetail";
import { ErrorBox, Loading, fmtRoas, useJson } from "./kit";
import { type PlayableVideo, VideoModal, VideoStats, VideoThumb, ttUrl } from "./videoPlayer";

const RUNNING = new Set(["DELIVERING", "LEARNING", "IN_QUEUE"]);
const roi1 = (n: number | null | undefined) => (n == null ? "—" : String(Math.round(Number(n) * 100) / 100));
const pct = (n: number | null) => (n == null ? "—" : `${(n * 100).toFixed(2)}%`);

/** ROAS colour against the ROI target (green = on/above target, amber = close, red = far below). */
export function roasTone(r: number | null, target: number | null) {
  if (r == null) return "text-muted-fg";
  if (target) return r >= target ? "text-emerald-700" : r >= target * 0.8 ? "text-amber-700" : "text-red-700";
  return r >= 1 ? "text-ink" : "text-red-700";
}

/** Creative status in plain Malay + what it means; TikTok's own term stays visible in grey. */
function useCreativeStatus() {
  const t = useT();
  return (s: string | null): { label: string; tone: string; help: string } => {
    switch (s) {
      case "DELIVERING": return { label: t("Sedang berjalan"), tone: "bg-emerald-100 text-emerald-800", help: t("TikTok sedang menayangkan video ini.") };
      case "LEARNING": return { label: t("Sedang belajar"), tone: "bg-sky-100 text-sky-800", help: t("Video baharu — TikTok sedang menguji siapa yang berminat.") };
      case "IN_QUEUE": return { label: t("Dalam giliran"), tone: "bg-slate-100 text-slate-700", help: t("Menunggu giliran untuk ditayangkan.") };
      case "NOT_DELIVERYING": return { label: t("Tidak ditayang"), tone: "bg-slate-100 text-slate-700", help: t("TikTok tidak menayangkannya sekarang (prestasi rendah atau video lain lebih baik).") };
      case "NOT_ACTIVE": return { label: t("Tidak aktif"), tone: "bg-slate-100 text-slate-600", help: t("Video tidak aktif dalam kempen ini.") };
      case "AUTHORIZATION_NEEDED": return { label: t("Perlu kebenaran"), tone: "bg-amber-100 text-amber-900", help: t("Kreator perlu beri kebenaran (kod Spark) sebelum video boleh diiklankan.") };
      case "EXCLUDED": return { label: t("Dibuang"), tone: "bg-slate-200 text-slate-800", help: t("Video dibuang dari kempen — boleh dipulihkan.") };
      case "UNAVAILABLE": return { label: t("Tidak tersedia"), tone: "bg-slate-100 text-slate-600", help: t("Video dipadam atau disembunyikan oleh kreator.") };
      case "REJECTED": return { label: t("Ditolak"), tone: "bg-red-100 text-red-800", help: t("Ditolak semakan TikTok — tidak akan ditayangkan.") };
      default: return { label: t("Belum diketahui"), tone: "bg-slate-100 text-slate-600", help: t("Status akan muncul selepas kemas kini seterusnya.") };
    }
  };
}

/* ── "Apa patut saya buat?" ─────────────────────────────────────── */

type Tip = { tone: "good" | "info" | "warn" | "bad"; text: string };

function adviceFor(c: GmvCampaign, a: GmvAccount | undefined, d: GmvDetail | null, t: TFn): Tip[] {
  const tips: Tip[] = [];
  const target = c.bid_type === "NO_BID" ? null : c.roas_bid;
  const r7 = c.d7.roas;
  const maxCuts = c.type === "PRODUCT" ? 1 : 2;
  if (a?.days_left != null && a.days_left < 3)
    tips.push({ tone: "bad", text: t("Baki akaun iklan cukup untuk ~{d} hari sahaja → tambah baki supaya iklan tidak berhenti.", { d: fmtNum(Math.max(0, Math.floor(a.days_left))) }) });
  if (c.status !== "ENABLE") {
    tips.push({ tone: "info", text: t("Kempen dijeda — tiada perbelanjaan. Aktifkan jika mahu jualan dari kempen ini.") });
    return tips;
  }
  if (c.roi_changes_today >= maxCuts)
    tips.push({ tone: "warn", text: t("ROI sudah diubah {n}× hari ini → jangan ubah lagi hari ini supaya perlindungan ROI kekal.", { n: c.roi_changes_today }) });
  const budget = c.budget_rm;
  const usedToday = budget ? c.today.spend / budget : null;
  const usedYday = budget ? c.yesterday.spend / budget : null;
  if (c.d7.spend === 0) {
    tips.push({
      tone: "warn",
      text: target
        ? t("Tiada perbelanjaan 7 hari walaupun aktif → ROI target {r} mungkin terlalu tinggi. Pertimbang turunkan 0.3–0.5, sekali sahaja hari ini.", { r: roi1(target) })
        : t("Tiada perbelanjaan 7 hari walaupun aktif → semak video dan produk kempen ini."),
    });
  } else if (target && r7 != null) {
    if (r7 < target * 0.8)
      tips.push({ tone: "bad", text: t("ROAS 7 hari {r} jauh di bawah ROI target {t} → jangan naikkan bajet. Buang video yang rugi (senarai di bawah) dan tunggu 3 hari sebelum ubah ROI.", { r: fmtRoas(r7), t: roi1(target) }) });
    else if (r7 >= target * 1.2 && usedToday != null && usedToday >= 0.9)
      tips.push({ tone: "good", text: t("ROAS {r} melepasi target dan bajet hari ini hampir habis → pertimbang naikkan bajet 20–30% (bukan lebih 2×) atau hidupkan Auto bajet.", { r: fmtRoas(r7) }) });
    else if (r7 >= target * 1.2 && usedToday != null && usedToday < 0.5 && usedYday != null && usedYday < 0.5)
      tips.push({ tone: "info", text: t("ROAS {r} bagus tetapi bajet tidak habis → TikTok sukar mencari pembeli pada ROI {t}. Pertimbang turunkan ROI 0.3 untuk lebih jualan (sekali sahaja hari ini).", { r: fmtRoas(r7), t: roi1(target) }) });
  } else if (!target && r7 != null && r7 < 1) {
    tips.push({ tone: "bad", text: t("Max Delivery: ROAS 7 hari {r} di bawah 1 → kempen rugi. Pertimbang kurangkan bajet atau guna ROI target.", { r: fmtRoas(r7) }) });
  }
  if (d && c.type === "PRODUCT") {
    const live = d.creatives.filter((x) => x.status !== "EXCLUDED" && x.pending?.op !== "REMOVE");
    const running = live.filter((x) => RUNNING.has(x.status ?? "")).length;
    const losers = target ? live.filter((x) => x.d7.spend >= 30 && (x.d7.roas ?? 0) < target * 0.5).length : 0;
    const rejected = live.filter((x) => x.status === "REJECTED").length;
    const auth = live.filter((x) => x.status === "AUTHORIZATION_NEEDED").length;
    if (d.creatives.length && running === 0)
      tips.push({ tone: "bad", text: t("Tiada video sedang berjalan → kempen sukar berbelanja. Tambah video produk baharu atau pulihkan video yang dibuang.") });
    if (losers)
      tips.push({ tone: "warn", text: t("{n} video berbelanja ≥ RM30 dengan ROAS kurang separuh ROI target → pertimbang buang (butang Buang di bawah).", { n: losers }) });
    if (rejected) tips.push({ tone: "warn", text: t("{n} video ditolak TikTok → ia tidak akan ditayangkan; ganti dengan video lain.", { n: rejected }) });
    if (auth) tips.push({ tone: "warn", text: t("{n} video perlu kebenaran kreator (kod Spark) → minta kreator beri kebenaran supaya boleh diiklankan.", { n: auth }) });
  }
  if (!tips.length) tips.push({ tone: "good", text: t("Kempen berjalan baik — tiada tindakan diperlukan. Biarkan TikTok terus belajar.") });
  return tips;
}

function Advice({ tips }: { tips: Tip[] }) {
  const t = useT();
  const icon = { good: CheckCircle2, info: Info, warn: AlertTriangle, bad: XCircle };
  const tone = {
    good: "border-emerald-200 bg-emerald-50 text-emerald-900", info: "border-sky-200 bg-sky-50 text-sky-900",
    warn: "border-amber-300 bg-amber-50 text-amber-900", bad: "border-red-200 bg-red-50 text-red-900",
  };
  return (
    <div className="space-y-1.5">
      <p className="flex items-center gap-1.5 text-sm font-extrabold text-ink">
        <Lightbulb className="h-4 w-4 text-amber-500" aria-hidden="true" />{t("Apa patut saya buat?")}
      </p>
      <ul className="space-y-1.5">
        {tips.map((x) => {
          const I = icon[x.tone];
          return (
            <li key={x.text} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${tone[x.tone]}`}>
              <I className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{x.text}</span>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-fg">{t("Panduan automatik dari angka kempen ini — keputusan tetap di tangan anda.")}</p>
    </div>
  );
}

/* ── LIVE account + rooms ───────────────────────────────────────── */

function LiveSection({ d }: { d: GmvDetail }) {
  const t = useT();
  const handle = d.handle?.replace(/^@/, "") || null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white/70 px-3 py-2">
        <Radio className="h-4 w-4 text-primary" aria-hidden="true" />
        <span className="text-sm text-ink">{t("Akaun LIVE")}: <b className="pv">{handle ? `@${handle}` : "—"}</b></span>
        {handle && !d.demo && (
          <a className="btn-ghost ml-auto !px-2.5 !py-1 text-xs" href={`https://www.tiktok.com/@${handle}/live`} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka LIVE di TikTok")}
          </a>
        )}
      </div>
      {d.rooms.length ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-muted-fg">{t("LIVE 7 hari lalu ({n})", { n: d.rooms.length })}</p>
          {d.rooms.map((r) => (
            <div key={r.room_id} className="rounded-lg border border-line bg-white/60 px-3 py-2 text-xs">
              <p className="flex flex-wrap items-center gap-1.5">
                {r.status === "ONGOING" && <span className="chip bg-red-100 text-red-700">{t("LIVE sekarang")}</span>}
                <b className="text-ink">{r.launched_at ? `${r.launched_at.slice(8, 10)}/${r.launched_at.slice(5, 7)} ${r.launched_at.slice(11, 16)}` : "—"}</b>
                {r.duration && <span className="text-muted-fg">· {r.duration}</span>}
                {r.live_name && <span className="pv min-w-0 truncate text-muted-fg">· {r.live_name}</span>}
              </p>
              <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
                <span><span className="text-muted-fg">Spend</span> <b className="text-ink">{fmtRM(r.spend)}</b></span>
                <span><span className="text-muted-fg">GMV</span> <b className="text-ink">{fmtRM(r.gmv)}</b></span>
                <span><span className="text-muted-fg">ROAS</span> <b className={roasTone(r.roas, null)}>{fmtRoas(r.roas)}</b></span>
                <span><span className="text-muted-fg">{t("Pesanan")}</span> <b className="text-ink">{fmtNum(r.orders)}</b></span>
                {r.views != null && <span><span className="text-muted-fg">{t("Tontonan")}</span> <b className="text-ink">{fmtNum(r.views)}</b></span>}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-fg">{t("Tiada LIVE dengan iklan ini dalam 7 hari lalu.")}</p>
      )}
    </div>
  );
}

/* ── Products (Product GMV Max) ─────────────────────────────────── */

function ProductsSection({ d, target }: { d: GmvDetail; target: number | null }) {
  const t = useT();
  const [all, setAll] = useState(false);
  if (!d.products.length) return null;
  const list = all ? d.products : d.products.slice(0, 5);
  return (
    <div className="space-y-1.5">
      <p className="flex items-center gap-1.5 text-sm font-extrabold text-ink"><Package className="h-4 w-4" aria-hidden="true" />{t("Produk ({n})", { n: d.products.length })}</p>
      {list.map((p) => (
        <div key={p.spu} className="flex items-center gap-2 rounded-lg border border-line bg-white/60 px-2.5 py-2 text-xs">
          {p.image ? <img src={p.image} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-md object-cover" /> : <div className="h-9 w-9 shrink-0 rounded-md bg-slate-100" />}
          <div className="min-w-0 flex-1">
            <p className="pv truncate font-semibold text-ink">{p.name || p.spu}</p>
            <p className="flex flex-wrap gap-x-3 tabular-nums">
              <span><span className="text-muted-fg">{t("Spend 7h")}</span> <b className="text-ink">{fmtRM(p.d7.spend)}</b></span>
              <span><span className="text-muted-fg">GMV</span> <b className="text-ink">{fmtRM(p.d7.gmv)}</b></span>
              <span><span className="text-muted-fg">ROAS</span> <b className={roasTone(p.d7.roas, target)}>{fmtRoas(p.d7.roas)}</b></span>
              <span><span className="text-muted-fg">{t("Pesanan")}</span> <b className="text-ink">{fmtNum(p.d7.orders)}</b></span>
            </p>
          </div>
        </div>
      ))}
      {d.products.length > 5 && (
        <button type="button" className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setAll((v) => !v)}>
          {all ? t("Tunjuk 5 sahaja") : t("Tunjuk semua {n} produk", { n: d.products.length })}
        </button>
      )}
    </div>
  );
}

/* ── Videos ─────────────────────────────────────────────────────── */

const isRemoved = (c: DetailCreative) => (c.pending ? c.pending.op === "REMOVE" : c.status === "EXCLUDED");

function CreativesSection({ d, c, can, onCreative }: {
  d: GmvDetail; c: GmvCampaign; can: boolean;
  onCreative: (item: { item_id: string; title: string | null; op: "REMOVE" | "ADD" }) => void;
}) {
  const t = useT();
  const cs = useCreativeStatus();
  const [view, setView] = useState<"active" | "removed" | "all">("active");
  const [n, setN] = useState(8);
  const [play, setPlay] = useState<DetailCreative | null>(null);
  const target = c.bid_type === "NO_BID" ? null : c.roas_bid;
  const counts = useMemo(() => ({
    active: d.creatives.filter((x) => !isRemoved(x)).length,
    removed: d.creatives.filter(isRemoved).length,
    all: d.creatives.length,
  }), [d]);
  const list = d.creatives.filter((x) => view === "all" || (view === "removed" ? isRemoved(x) : !isRemoved(x)));
  const video = (x: DetailCreative): PlayableVideo => ({ id: x.item_id, creator: x.handle, title: x.title, duration_secs: null, demo: d.demo, thumb: x.thumb });
  const canEdit = can && c.status === "ENABLE";

  if (!d.creatives.length) {
    return c.type === "PRODUCT"
      ? <p className="text-sm text-muted-fg">{t("Belum ada video direkodkan untuk kempen ini.")}</p>
      : null;
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-sm font-extrabold text-ink"><Film className="h-4 w-4" aria-hidden="true" />{t("Video dalam kempen")}</p>
        <div className="ml-auto flex rounded-xl border border-line bg-white/70 p-0.5" role="group" aria-label={t("Tapis video")}>
          {(["active", "removed", "all"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={view === k} onClick={() => { setView(k); setN(8); }}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${view === k ? "bg-primary text-primary-fg" : "text-ink"}`}>
              {k === "active" ? t("Aktif") : k === "removed" ? t("Dibuang") : t("Semua")} ({counts[k]})
            </button>
          ))}
        </div>
      </div>
      <p className="text-xs text-muted-fg">{t("Disusun ikut belanja 7 hari (tertinggi dahulu).")}</p>
      {!list.length && <p className="text-sm text-muted-fg">{t("Tiada video dalam paparan ini.")}</p>}
      {list.slice(0, n).map((x) => {
        const st = cs(x.pending ? (x.pending.op === "REMOVE" ? "EXCLUDED" : x.status === "EXCLUDED" ? "IN_QUEUE" : x.status) : x.status);
        const removed = isRemoved(x);
        return (
          <div key={x.item_id} className="flex gap-3 rounded-xl border border-line bg-white/60 p-2.5">
            <VideoThumb v={video(x)} onOpen={() => setPlay(x)} />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="pv line-clamp-2 break-words text-sm font-semibold text-ink">{x.title || x.item_id}</p>
              <p className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className={`chip ${st.tone}`} title={st.help}>{st.label}</span>
                {x.status && <span className="text-[10px] text-muted-fg">{x.status}</span>}
                {x.handle && <span className="pv text-muted-fg">@{x.handle.replace(/^@/, "")}</span>}
              </p>
              {x.pending && (
                <p className="flex items-center gap-1 text-xs text-amber-800">
                  <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  {x.pending.op === "REMOVE"
                    ? t("Dibuang pada {at} — TikTok kemas kini dalam ~20 minit", { at: x.pending.at })
                    : t("Dipulihkan pada {at} — TikTok kemas kini dalam ~20 minit", { at: x.pending.at })}
                  {x.pending.mode !== "live" && <span>({t("ujian")})</span>}
                </p>
              )}
              <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums">
                <span><span className="text-muted-fg">{t("Spend 7h")}</span> <b className="text-ink">{fmtRM(x.d7.spend)}</b></span>
                <span><span className="text-muted-fg">GMV</span> <b className="text-ink">{fmtRM(x.d7.gmv)}</b></span>
                <span><span className="text-muted-fg">ROAS</span> <b className={roasTone(x.d7.roas, target)}>{fmtRoas(x.d7.roas)}</b></span>
                <span><span className="text-muted-fg">{t("Pesanan")}</span> <b className="text-ink">{fmtNum(x.d7.orders)}</b></span>
                <span><span className="text-muted-fg">CTR</span> <b className="text-ink">{pct(x.d7.ctr)}</b></span>
                <span className="text-muted-fg">{t("Hari ini")}: {fmtRM(x.today.spend)}</span>
              </p>
              {x.products.length > 0 && (
                <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-fg">
                  {x.products.slice(0, 2).map((p) => (
                    <span key={p.spu} className="flex min-w-0 max-w-full items-center gap-1">
                      {p.image && <img src={p.image} alt="" loading="lazy" className="h-5 w-5 shrink-0 rounded object-cover" />}
                      <span className="pv truncate">{p.name || p.spu}</span>
                    </span>
                  ))}
                  {x.products.length > 2 && <span>+{x.products.length - 2}</span>}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {c.type === "PRODUCT" && (
                  <button type="button" disabled={!canEdit}
                    className={`btn-ghost !px-2.5 !py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${removed ? "" : "!text-red-700"}`}
                    title={!canEdit ? (c.status !== "ENABLE" ? t("Kempen mesti aktif untuk buang atau pulihkan video.") : t("Kawalan iklan dikunci")) : undefined}
                    onClick={() => onCreative({ item_id: x.item_id, title: x.title, op: removed ? "ADD" : "REMOVE" })}>
                    {removed ? <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                    {removed ? t("Pulihkan") : t("Buang")}
                  </button>
                )}
                {!d.demo && (
                  <a className="btn-ghost !px-2.5 !py-1 text-xs" href={ttUrl({ id: x.item_id, creator: x.handle })} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka di TikTok")}
                  </a>
                )}
              </div>
            </div>
          </div>
        );
      })}
      {list.length > n && (
        <button type="button" className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setN((v) => v + 8)}>
          {t("Tunjuk {n} lagi", { n: Math.min(8, list.length - n) })}
        </button>
      )}
      <VideoModal v={play ? video(play) : null} onClose={() => setPlay(null)}>
        {play && (
          <VideoStats items={[
            [t("Spend 7h"), fmtRM(play.d7.spend)], ["GMV", fmtRM(play.d7.gmv)], ["ROAS", fmtRoas(play.d7.roas)],
            [t("Pesanan"), fmtNum(play.d7.orders)], ["Status", cs(play.status).label], ["CTR", pct(play.d7.ctr)],
            [t("Produk"), play.products.map((p) => p.name || p.spu).join(", ") || "—", true],
          ]} />
        )}
      </VideoModal>
    </div>
  );
}

/* ── Panel ──────────────────────────────────────────────────────── */

export function CampaignDetail({ c, account, can, reloadKey, onCreative }: {
  c: GmvCampaign; account: GmvAccount | undefined; can: boolean; reloadKey: number;
  onCreative: (item: { item_id: string; title: string | null; op: "REMOVE" | "ADD" }) => void;
}) {
  const t = useT();
  const url = `/api/brand/ads/gmv/detail?advertiser_id=${encodeURIComponent(c.advertiser_id)}&campaign_id=${encodeURIComponent(c.campaign_id)}&k=${reloadKey}`;
  const { data, loading, error, reload } = useJson<GmvDetail>(url);
  const tips = useMemo(() => adviceFor(c, account, data, t), [c, account, data, t]);
  const target = c.bid_type === "NO_BID" ? null : c.roas_bid;
  return (
    <div className="mt-3 space-y-4 border-t border-line pt-3">
      <Advice tips={tips} />
      {loading && !data && <Loading />}
      {error && !data && <ErrorBox text={error} retry={reload} />}
      {data && (
        <>
          {data.type === "LIVE" && <LiveSection d={data} />}
          {data.type === "PRODUCT" && <ProductsSection d={data} target={target} />}
          <CreativesSection d={data} c={c} can={can} onCreative={onCreative} />
          {data.synced_at && (
            <p className="text-xs text-muted-fg">{t("Data video dikemas kini {d}.", { d: `${data.synced_at.slice(8, 10)}/${data.synced_at.slice(5, 7)} ${data.synced_at.slice(11, 16)}` })}</p>
          )}
        </>
      )}
    </div>
  );
}
