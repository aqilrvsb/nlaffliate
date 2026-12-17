"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, ExternalLink, Eye, ImageIcon, Loader2, Play, X } from "lucide-react";
import { fmtNum } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import { toast } from "@/lib/swal";
import { createPortal } from "react-dom";
import type { SpAd, SpCreative } from "@/lib/adsSmart";
import type { SpCrMetric, SpCreativeExtra } from "@/lib/adsSmartCreative";
import { VideoModal, VideoStats, mmss, type PlayableVideo } from "./videoPlayer";
import { money } from "./tabsAds";

/**
 * Run Iklan TTAM: what an ad actually shows — creatives you can play (uploaded videos via
 * /file/video/ad/info/, TikTok posts via the post player), ad text, CTA, identity, landing page
 * with its full UTM URL, Instant Form name (never lead data), TikTok's official preview link and
 * 7-day metrics per creative. Read only; turning a creative on/off still goes through SmartModal.
 */

/** Generic Ads Manager link for the ad account (deep links per object are not documented). */
export const ttamUrl = (adv: string) => `https://ads.tiktok.com/i18n/dashboard?aadvid=${encodeURIComponent(adv)}`;

export function TtamLink({ adv }: { adv: string }) {
  const t = useT();
  if (adv.startsWith("DEMO-")) {
    return <span className="inline-flex items-center gap-1 text-xs text-muted-fg"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka di TikTok Ads Manager (tiada untuk akaun demo)")}</span>;
  }
  return (
    <a className="touch-link inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
      href={ttamUrl(adv)} target="_blank" rel="noopener noreferrer">
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka di TikTok Ads Manager")}
    </a>
  );
}

const pct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : `${fmtNum(v * 100, 2)}%`);
const ratio = (a: number | null, b: number | null) => (a == null || !b ? null : a / b);
const safeHref = (u: string) => (/^https?:\/\//i.test(u) ? u : null);
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/** Landing URL + the ad's UTM parameters (ones already in the URL are kept as they are). */
export function withUtm(url: string, utm: { key: string; value: string }[]) {
  if (!utm.length) return url;
  try {
    const u = new URL(url);
    for (const p of utm) if (!u.searchParams.has(p.key)) u.searchParams.set(p.key, p.value);
    return u.toString();
  } catch {
    const q = utm.map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`).join("&");
    return `${url}${url.includes("?") ? "&" : "?"}${q}`;
  }
}

async function copyText(s: string, done: string) {
  try { await navigator.clipboard.writeText(s); } catch { /* nothing to copy with */ }
  toast(done);
}

/** Plain-Malay label of a TikTok call to action (the TikTok term is shown small beside it). */
const CTA: Record<string, string> = {
  LEARN_MORE: "Ketahui lebih lanjut", SHOP_NOW: "Beli sekarang", SIGN_UP: "Daftar", WATCH_NOW: "Tonton sekarang",
  VIEW_PROFILE: "Lihat profil", CONTACT_US: "Hubungi kami", APPLY_NOW: "Mohon sekarang", BOOK_NOW: "Tempah sekarang",
  ORDER_NOW: "Pesan sekarang", DOWNLOAD_NOW: "Muat turun sekarang", GET_QUOTE: "Dapatkan sebut harga", SEND_MESSAGE: "Hantar mesej",
  SUBSCRIBE: "Langgan", CALL_NOW: "Hubungi sekarang", INTERESTED: "Berminat", READ_MORE: "Baca lagi", VISIT_STORE: "Lawati kedai",
  WATCH_LIVE: "Tonton LIVE", INSTALL_NOW: "Pasang sekarang", PLAY_GAME: "Main permainan", GET_TICKETS_NOW: "Dapatkan tiket",
  PREORDER_NOW: "Pra-pesan sekarang", CHECK_AVAILABLILITY: "Semak kekosongan", LISTEN_NOW: "Dengar sekarang",
  EXPERIENCE_NOW: "Cuba sekarang", VIEW_NOW: "Lihat sekarang", GET_SHOWTIMES: "Lihat waktu tayangan",
};
const ctaTerm = (c: string) => c.charAt(0) + c.slice(1).toLowerCase().replace(/_/g, " ");

const SUB = "text-[11px] font-semibold uppercase tracking-wide text-muted-fg";

/** Ad text, CTA, identity, landing page (+ full UTM URL), Instant Form name. */
function AdFacts({ a, extra }: { a: SpAd; extra: SpCreativeExtra | null }) {
  const t = useT();
  const id = a.identity ? extra?.identities[a.identity.id] : null;
  const texts = a.texts ?? [];
  const ctas = a.ctas ?? [];
  const landing = (a.landing ?? []).filter(Boolean);
  const utm = a.utm ?? [];
  const forms = a.page_ids ?? [];
  if (!a.identity && !texts.length && !ctas.length && !a.cta_dynamic && !landing.length && !forms.length && !a.disclaimer) return null;
  return (
    <div className="mt-2 grid grid-cols-1 gap-2.5 rounded-lg bg-slate-50 p-2.5 text-xs sm:grid-cols-2">
      {a.identity && (
        <div className="min-w-0">
          <p className={SUB}>{t("Dipaparkan sebagai")} <span className="font-normal normal-case text-muted-fg">· Identity</span></p>
          <div className="mt-1 flex min-w-0 items-center gap-2">
            {id?.avatar
              ? <img src={id.avatar} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover ring-1 ring-black/10" loading="lazy" />
              : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[11px] font-bold text-slate-600">{(id?.name || "?").slice(0, 1).toUpperCase()}</span>}
            <div className="min-w-0">
              <p className="pv truncate font-semibold text-ink">{id?.name || (extra ? t("Identiti tidak dijumpai") : "…")}</p>
              {id?.username && <p className="pv truncate text-muted-fg">@{id.username}</p>}
            </div>
          </div>
        </div>
      )}
      {(ctas.length > 0 || a.cta_dynamic) && (
        <div className="min-w-0">
          <p className={SUB}>{t("Butang")} <span className="font-normal normal-case text-muted-fg">· CTA</span></p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {ctas.map((c) => (
              <span key={c} className="chip bg-white text-ink ring-1 ring-line">
                {CTA[c] ? t(CTA[c]) : ctaTerm(c)}{CTA[c] && <span className="ml-1 font-normal text-muted-fg">{ctaTerm(c)}</span>}
              </span>
            ))}
            {!ctas.length && a.cta_dynamic && <span className="chip bg-white text-ink ring-1 ring-line">{t("Dinamik — TikTok pilih automatik")}</span>}
          </div>
        </div>
      )}
      {texts.length > 0 && (
        <div className="min-w-0 sm:col-span-2">
          <p className={SUB}>{t("Teks iklan ({n})", { n: texts.length })} <span className="font-normal normal-case text-muted-fg">· Ad text</span></p>
          <ul className="mt-1 space-y-1">
            {texts.map((s, i) => <li key={i} className="whitespace-pre-wrap break-words rounded-md bg-white px-2 py-1.5 text-ink ring-1 ring-line">{s}</li>)}
          </ul>
        </div>
      )}
      {landing.map((u) => {
        const full = withUtm(u, utm);
        const href = safeHref(full);
        return (
          <div key={u} className="min-w-0 sm:col-span-2">
            <p className={SUB}>{t("Laman destinasi")} <span className="font-normal normal-case text-muted-fg">· Landing page</span></p>
            {href
              ? <a className="touch-link mt-1 inline-flex max-w-full items-center gap-1 font-semibold text-primary hover:underline" href={href} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{u}</span>
                </a>
              : <p className="mt-1 break-all text-ink">{u}</p>}
            {utm.length > 0 && (
              <>
                <p className="mt-1.5 text-muted-fg">{t("URL penuh dengan UTM")}</p>
                <div className="mt-0.5 flex items-start gap-1.5">
                  <p className="min-w-0 flex-1 break-all rounded-md bg-white px-2 py-1.5 font-mono text-[11px] text-ink ring-1 ring-line">{full}</p>
                  <button type="button" className="btn-ghost shrink-0 !p-1.5" aria-label={t("Salin URL")} onClick={() => copyText(full, t("Disalin ke clipboard"))}>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </>
            )}
          </div>
        );
      })}
      {forms.length > 0 && (
        <div className="min-w-0 sm:col-span-2">
          <p className={SUB}>{t("Borang")} <span className="font-normal normal-case text-muted-fg">· Instant Form</span></p>
          {forms.map((f) => <p key={f} className="mt-1 break-words font-semibold text-ink">{extra?.forms[f] || (extra ? `ID ${f}` : "…")}</p>)}
          <p className="mt-0.5 text-muted-fg">{t("Nama borang sahaja — data lead tidak dibaca oleh app ini.")}</p>
        </div>
      )}
      {a.disclaimer && (
        <div className="min-w-0 sm:col-span-2">
          <p className={SUB}>{t("Penafian")} <span className="font-normal normal-case text-muted-fg">· Disclaimer</span></p>
          <p className="mt-1 break-words text-ink">{a.disclaimer}</p>
        </div>
      )}
    </div>
  );
}

/** TikTok's official preview link (asked for on click; valid 30 days). */
function OfficialPreview({ adv, adId, manual }: { adv: string; adId: string; manual?: boolean }) {
  const t = useT();
  const tx = useText();
  const [st, setSt] = useState<{ busy: boolean; link: string | null; note: string | null }>({ busy: false, link: null, note: null });
  const ask = async () => {
    setSt({ busy: true, link: null, note: null });
    try {
      const r = await fetch("/api/brand/ads/smart/creatives", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ advertiser_id: adv, ad_id: adId, ...(manual ? { ctype: "MANUAL" } : {}) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof j.error === "string" ? tx(j.error) : t("Gagal memuatkan data."));
      setSt({ busy: false, link: j.link ?? null, note: j.note ?? null });
    } catch (e: any) {
      setSt({ busy: false, link: null, note: e?.message || t("Gagal memuatkan data.") });
    }
  };
  return (
    <div className="min-w-0">
      {!st.link && (
        <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs" disabled={st.busy} onClick={ask}>
          {st.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
          {t("Pratonton rasmi TikTok")}
        </button>
      )}
      {st.note && !st.link && <p className="mt-1 text-xs text-muted-fg">{st.note}</p>}
      {st.link && (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-1.5">
            <a className="btn !px-2.5 !py-1 text-xs" href={st.link} target="_blank" rel="noopener noreferrer">
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka pratonton rasmi")}
            </a>
            <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs" onClick={() => copyText(st.link!, t("Disalin ke clipboard"))}>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin pautan")}
            </button>
          </div>
          <p className="text-xs text-muted-fg">{t("Pautan pratonton TikTok, sah 30 hari — boleh dibuka di telefon.")}</p>
        </div>
      )}
    </div>
  );
}

/** The ids one creative can appear under in TikTok's creative report. */
const idsOf = (cr: SpCreative) => [cr.material_id, cr.video_id, cr.tiktok_item_id, ...(cr.images ?? [])].filter(Boolean) as string[];

const pct1 = (v: number | null) => (v == null || !Number.isFinite(v) ? "—" : `${fmtNum(v * 100, 1)}%`);

/** In a card: one "label … value" row each on phones, a 2-column grid from sm up. In the player: VideoStats. */
function MetricList({ m, cur, card }: { m: SpCrMetric | undefined; cur: string; card?: boolean }) {
  const t = useT();
  if (!m) return <p className="text-xs text-muted-fg">{t("Tiada data 7 hari.")}</p>;
  const items: [string, string][] = [
    ["Spend", money(m.spend, cur)],
    [t("Paparan"), fmtNum(m.impressions)],
    [t("Klik"), fmtNum(m.clicks)],
    ["CTR", pct(m.ctr)],
    [t("Penukaran"), fmtNum(m.conversions)],
    [t("Kos/penukaran"), m.cpa == null ? "—" : money(m.cpa, cur)],
  ];
  if (m.plays) {
    items.push([t("Tonton 2s"), pct1(ratio(m.v2s, m.plays))]);
    items.push([t("Tonton 6s"), pct1(ratio(m.v6s, m.plays))]);
    items.push([t("Tonton habis"), pct1(ratio(m.p100, m.plays))]);
  }
  if (!card) return <VideoStats items={items} />;
  // Cards can be ~200px wide on a phone (nested in campaign + ad group): small labels, short values.
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="truncate text-[10px] uppercase text-muted-fg">{k}</dt>
          <dd className="truncate font-semibold tabular-nums text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

type Opened = { v: PlayableVideo; m: SpCrMetric | undefined; note: string } | { images: string[]; title: string; m: SpCrMetric | undefined } | null;

function ImageModal({ images, title, onClose, children }: { images: string[]; title: string; onClose: () => void; children?: ReactNode }) {
  const t = useT();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 p-3">
          <p className="min-w-0 break-words text-sm font-bold text-ink">{title}</p>
          <button ref={closeRef} type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex snap-x gap-2 overflow-x-auto bg-slate-900 p-2">
          {images.map((src) => <img key={src} src={src} alt="" className="max-h-[60vh] w-auto max-w-full shrink-0 snap-center rounded-lg object-contain" />)}
        </div>
        <div className="overflow-y-auto p-3">{children}</div>
      </div>
    </div>,
    document.body
  );
}

/**
 * An ad's creatives as playable cards + the ad's text / CTA / links. `onToggle` opens the usual
 * preview → confirm flow for turning one creative on or off.
 */
export function AdCreatives({ a, adv, cur, extra, extraLoading, can, onToggle }: {
  a: SpAd; adv: string; cur: string; extra: SpCreativeExtra | null; extraLoading: boolean; can: boolean;
  onToggle: (cr: SpCreative, on: boolean) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState<Opened>(null);
  const enabled = a.creatives.filter((x) => x.status === "ENABLE").length;
  const metrics = (extra?.metrics ?? []).filter((m) => m.ad_id === a.ad_id);
  const used = new Set<SpCrMetric>();
  const metricOf = (cr: SpCreative) => {
    const ids = idsOf(cr);
    const m = metrics.find((x) => ids.includes(x.material_id));
    if (m) used.add(m);
    return m;
  };
  const cards = a.creatives.map((cr) => ({ cr, m: metricOf(cr) }));
  const others = metrics.filter((m) => !used.has(m));
  const identity = a.identity ? extra?.identities[a.identity.id] : null;

  const playOf = (cr: SpCreative): { v: PlayableVideo; note: string } | null => {
    const creator = (cr.identity ? extra?.identities[cr.identity.id]?.username : null) ?? identity?.username ?? null;
    if (extra?.demo) return { v: { id: cr.material_id, creator: null, title: cr.label, duration_secs: null, demo: true }, note: "" };
    if (cr.tiktok_item_id)
      return { v: { id: cr.tiktok_item_id, creator, title: cr.label, duration_secs: null }, note: t("Post TikTok (Spark Ads). Jika tiada pratonton di sini, buka post di TikTok.") };
    if (cr.video_id) {
      const info = extra?.videos[cr.video_id];
      return {
        v: {
          id: cr.video_id, creator: null, title: cr.label, duration_secs: info?.duration ?? null, thumb: info?.cover ?? null,
          src: info?.url ? { url: info.url, cover: info.cover } : null, playable: info?.url ? undefined : false, external: null,
        },
        note: t("Video iklan dari perpustakaan aset TikTok Ads Manager (pautan pratonton sah ~6 jam)."),
      };
    }
    return null;
  };

  return (
    <div className="mt-2">
      <AdFacts a={a} extra={extra} />
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <OfficialPreview adv={adv} adId={a.ad_id} manual={a.manual} />
        <TtamLink adv={adv} />
      </div>
      {a.creatives.length > 0 && (
        <div className="mt-2.5">
          <p className={SUB}>
            {a.manual ? t("Kreatif") : t("Kreatif ({on}/{n} hidup)", { on: enabled, n: a.creatives.length })}
            {extra && <span className="font-normal normal-case"> · {t("metrik 7 hari ({from}–{to})", { from: dm(extra.from), to: dm(extra.to) })}</span>}
          </p>
          <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {cards.map(({ cr, m }) => {
              const on = cr.status === "ENABLE";
              const last = on && enabled <= 1;
              const play = playOf(cr);
              const imgs = !play ? (cr.images ?? []).map((id) => extra?.images[id]).filter(Boolean) as string[] : [];
              const cover = play?.v.thumb ?? imgs[0] ?? null;
              const kind = cr.tiktok_item_id ? t("Post TikTok") : cr.video_id ? t("Video") : (cr.images?.length ?? 0) > 1 ? t("Karusel") : t("Gambar");
              const openIt = () => (play ? setOpen({ v: play.v, m, note: play.note }) : imgs.length ? setOpen({ images: imgs, title: cr.label, m }) : null);
              return (
                <div key={cr.material_id || cr.label} className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-white">
                  <button type="button" onClick={openIt} disabled={!play && !imgs.length}
                    className="group relative flex h-44 w-full shrink-0 items-center justify-center overflow-hidden bg-gradient-to-b from-slate-700 to-slate-900 text-white disabled:cursor-default sm:aspect-[9/16] sm:h-auto sm:max-h-64">
                    {cover && <img src={cover} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />}
                    {!cover && extra?.demo && (
                      <span aria-hidden="true" className="absolute inset-0 flex items-end bg-gradient-to-br from-primary/80 via-fuchsia-600/70 to-slate-900 p-2">
                        <span className="line-clamp-3 break-words text-left text-[10px] font-semibold leading-tight">{cr.label}</span>
                      </span>
                    )}
                    {extraLoading && !cover && !extra?.demo
                      ? <Loader2 className="relative h-5 w-5 animate-spin" aria-hidden="true" />
                      : play
                        ? <span className="relative flex h-10 w-10 items-center justify-center rounded-full bg-black/55 transition-colors group-hover:bg-primary"><Play className="h-5 w-5 fill-white" aria-hidden="true" /></span>
                        : imgs.length ? <span className="relative flex h-10 w-10 items-center justify-center rounded-full bg-black/55"><ImageIcon className="h-5 w-5" aria-hidden="true" /></span>
                          : <span className="relative px-2 text-center text-[11px] opacity-80">{t("Tiada pratonton")}</span>}
                    <span className="sr-only">{play ? t("Main video") : t("Lihat gambar")}</span>
                    <span className={`chip absolute left-1.5 top-1.5 ${on ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"}`}>{on ? t("Hidup") : t("Mati")}</span>
                    {play?.v.duration_secs != null && (
                      <span className="absolute bottom-1.5 right-1.5 rounded bg-black/60 px-1 text-[11px] font-semibold tabular-nums">{mmss(play.v.duration_secs)}</span>
                    )}
                  </button>
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
                    <p className="pv line-clamp-2 break-words text-xs font-semibold text-ink" title={cr.label}>{cr.label}</p>
                    <p className="text-[11px] text-muted-fg">{kind}</p>
                    {extra ? <MetricList m={m} cur={cur} card /> : extraLoading ? <p className="text-xs text-muted-fg">{t("Memuatkan metrik…")}</p> : null}
                    {!a.manual && (
                      <button type="button" className="btn-ghost mt-auto !px-2 !py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
                        disabled={!can || !cr.material_id || last} onClick={() => onToggle(cr, on)}>
                        {on ? t("Matikan") : t("Hidupkan")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {!a.manual && can && enabled <= 1 && a.creatives.length > 1 && (
            <p className="mt-1.5 text-xs text-muted-fg">{t("Sekurang-kurangnya satu kreatif mesti kekal hidup dalam iklan ini.")}</p>
          )}
          {others.length > 0 && (
            <div className="mt-2 rounded-lg bg-slate-50 p-2 text-xs">
              <p className={SUB}>{t("Kreatif lain dalam laporan TikTok")}</p>
              <p className="text-muted-fg">{t("Termasuk kreatif yang TikTok tambah semasa penghantaran.")}</p>
              <ul className="mt-1 space-y-1">
                {others.map((m) => (
                  <li key={m.material_id} className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums text-ink">
                    <span className="break-all text-muted-fg">ID {m.material_id}</span>
                    <span>Spend {money(m.spend, cur)}</span><span>{t("Paparan")} {fmtNum(m.impressions)}</span><span>CTR {pct(m.ctr)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {open && "v" in open && (
        <VideoModal v={open.v} onClose={() => setOpen(null)} note={open.note}>
          {extra && <MetricList m={open.m} cur={cur} />}
        </VideoModal>
      )}
      {open && "images" in open && (
        <ImageModal images={open.images} title={open.title} onClose={() => setOpen(null)}>
          {extra && <MetricList m={open.m} cur={cur} />}
        </ImageModal>
      )}
    </div>
  );
}
