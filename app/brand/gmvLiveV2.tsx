"use client";

import { useCallback, useState } from "react";
import { ChevronDown, Film, Loader2, RefreshCw } from "lucide-react";
import { fmtNum, fmtRM } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import type { LiveV2 } from "@/lib/adsGmvLiveV2";
import { ErrorBox, Loading, Note } from "./kit";
import { getJson } from "./gmvCreate";
import { VideoModal, type PlayableVideo } from "./videoPlayer";

/**
 * GMV Max → Butiran kempen LIVE → "Video promosi & mod spend" (lib/adsGmvLiveV2.ts, v2.0 report). Opens on click (the
 * v2.0 report has a lower daily quota); READ only.
 */

const MODE: Record<string, string> = { CUSTOM: "Target ROI", NO_BID: "Max Delivery", CREATIVE_NO_BID: "Creative Boost", BOOST: "Viewer Boost" };
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "—");
const roi = (gmv: number, cost: number) => (cost > 0 ? (Math.round((gmv / cost) * 100) / 100).toFixed(2) : "—");

export function LivePromoSection({ advertiserId, campaignId }: { advertiserId: string; campaignId: string }) {
  const t = useT();
  const tx = useText();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<LiveV2 | null>(null);
  const [busy, setBusy] = useState(false);
  const [play, setPlay] = useState<PlayableVideo | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async (fresh = false) => {
    setBusy(true); setErr("");
    try {
      setData(await getJson<LiveV2>(`/api/brand/ads/gmv/live-v2?campaign_id=${encodeURIComponent(campaignId)}&advertiser_id=${encodeURIComponent(advertiserId)}${fresh ? "&fresh=1" : ""}`));
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      setBusy(false);
    }
  }, [advertiserId, campaignId, t, tx]);
  const toggle = () => { const o = !open; setOpen(o); if (o && !data && !busy) load(); };

  return (
    <div className="rounded-xl border border-line bg-white/70">
      <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-semibold text-ink" aria-expanded={open} onClick={toggle}>
        <Film className="h-4 w-4 text-primary" aria-hidden="true" />
        <span className="flex-1">{t("Video promosi LIVE & mod spend (7 hari)")}</span>
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="space-y-3 border-t border-line px-3 py-3">
          {busy && !data ? <Loading /> : err ? <ErrorBox text={err} retry={() => load(true)} /> : data && (
            <>
              {data.demo && <Note>{t("Data demo — bukan angka sebenar.")}</Note>}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-fg">
                <span>{t("{from} – {to} · dibaca {at}", { from: data.from, to: data.to, at: data.fetched })}</span>
                <button type="button" className="btn-ghost !px-2 !py-1 text-xs" disabled={busy} onClick={() => load(true)}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}{t("Muat semula")}
                </button>
              </div>

              <div>
                <p className="mb-1 text-xs font-semibold text-muted-fg">{t("Spend ikut mod")}</p>
                {data.modes_error ? <p className="text-xs text-muted-fg">{data.modes_error}</p>
                  : !data.modes.length ? <p className="text-xs text-muted-fg">{t("Tiada LIVE dengan spend dalam 7 hari lalu.")}</p>
                  : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {data.modes.map((m) => (
                        <div key={m.bid_type} className="rounded-lg border border-line bg-white px-3 py-2 text-xs">
                          <p className="font-semibold text-ink">{MODE[m.bid_type] ?? m.bid_type}<span className="ml-1 font-normal text-muted-fg">· {t("{n} LIVE", { n: m.lives })}</span></p>
                          <p className="mt-1 flex flex-wrap gap-x-3 tabular-nums">
                            <span><span className="text-muted-fg">Spend</span> <b className="text-ink">{fmtRM(m.cost)}</b></span>
                            <span><span className="text-muted-fg">GMV</span> <b className="text-ink">{fmtRM(m.gmv)}</b></span>
                            <span><span className="text-muted-fg">ROI</span> <b className="text-ink">{roi(m.gmv, m.cost)}</b></span>
                            <span><span className="text-muted-fg">{t("Pesanan")}</span> <b className="text-ink">{fmtNum(m.orders)}</b></span>
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                <p className="mt-1 text-[11px] text-muted-fg">{t("Viewer Boost ialah tambahan yang dihidupkan dari Seller Center atau aplikasi TikTok semasa LIVE — tidak kelihatan dalam tetapan kempen.")}</p>
              </div>

              <div>
                <p className="mb-1 text-xs font-semibold text-muted-fg">
                  {t("Video yang membawa penonton ke LIVE ({n} digunakan, {a} ada spend)", { n: data.video_count, a: data.videos.length })}
                </p>
                <p className="mb-2 text-xs text-ink">
                  {t("Spend melalui video: {v} daripada {c} spend kempen ({p}). Selebihnya ialah strim LIVE yang dipaparkan terus.", {
                    v: fmtRM(data.video_cost), c: fmtRM(data.campaign_cost), p: pct(data.video_cost, data.campaign_cost),
                  })}
                </p>
                {!data.videos.length ? <p className="text-xs text-muted-fg">{t("Tiada video dengan tera atau spend dalam 7 hari lalu.")}</p> : (
                  <div className="overflow-x-auto rounded-lg border border-line bg-white">
                    <table className="w-full min-w-[640px] text-left text-xs">
                      <thead className="bg-slate-50 text-muted-fg">
                        <tr>
                          <th className="px-2 py-1.5">{t("Video")}</th>
                          <th className="px-2 py-1.5 text-right">Spend</th>
                          <th className="px-2 py-1.5 text-right">{t("Tera")}</th>
                          <th className="px-2 py-1.5 text-right" title={t("Klik dari iklan video ke LIVE")}>{t("Klik ke LIVE")}</th>
                          <th className="px-2 py-1.5 text-right" title={t("Tonton 2 saat ÷ tera")}>{t("Hook")}</th>
                          <th className="px-2 py-1.5 text-right">GMV</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {data.videos.map((v) => (
                          <tr key={v.item_id}>
                            <td className="px-2 py-1.5">
                              <button type="button" title={t("Main video")} onClick={() => setPlay({ id: v.item_id, creator: null, title: v.title, duration_secs: null, external: `https://www.tiktok.com/@_/video/${v.item_id}`, demo: !/^\d{10,}$/.test(v.item_id) })}
                                className="pv line-clamp-2 max-w-[280px] cursor-pointer text-left font-semibold text-ink hover:underline">
                                {v.title || v.item_id}
                              </button>
                              {v.account && <p className="pv text-muted-fg">@{v.account}</p>}
                            </td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{fmtRM(v.cost)}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{fmtNum(v.impressions)}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{fmtNum(v.clicks)}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{pct(v.view2s, v.impressions)}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{fmtRM(v.gmv)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
      <VideoModal v={play} onClose={() => setPlay(null)} />
    </div>
  );
}
