"use client";

/**
 * TikTok video preview + player, in-page (no jump to TikTok).
 * The TikTok Shop video id IS the TikTok post id. Playback uses TikTok's official Business API:
 * /api/brand/video-preview → /gmv_max/video/get/ preview_url (MP4) + cover, read fresh when a
 * player opens, played in a plain <video>. TikTok's embed iframe (player/v1) is no longer used: it
 * could load its UI and stay black. A video with no official preview (not a GMV Max post, or the
 * URL fails) shows a clear "Main di TikTok" tile instead — never a dead player.
 * Demo shops have made-up ids → placeholder only.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, ExternalLink, Loader2, Play, X, VideoOff } from "lucide-react";
import { useT } from "@/lib/lang";
import { toast } from "@/lib/swal";
import { createPortal } from "react-dom";

export type PlayableVideo = {
  id: string; creator: string | null; title: string | null; duration_secs: number | null;
  /** Demo / sample row: never embed (its id is not a real TikTok post). */
  demo?: boolean;
  /** Stored cover (lib/videoCovers.ts): shown at once, before the live preview is asked for. */
  thumb?: string | null;
  /** false = TikTok has no in-page preview for this post (not a GMV Max post): no lookup, TikTok tile. */
  playable?: boolean;
  /** Preview URL already known (an uploaded ad video from /file/video/ad/info/): played as is, no lookup. */
  src?: { url: string; cover: string | null } | null;
  /** Link to open outside the app. Default: the TikTok post. null = none (the video is not a TikTok post). */
  external?: string | null;
};

/** Public TikTok link of a post. */
export const ttUrl = (v: { id: string; creator: string | null }) =>
  v.creator ? `https://www.tiktok.com/@${v.creator.replace(/^@/, "")}/video/${v.id}` : `https://www.tiktok.com/player/v1/${v.id}`;
/** Where "open outside" goes: the caller's link, else the TikTok post; null = nowhere. */
const linkOf = (v: PlayableVideo) => (v.external === undefined ? ttUrl(v) : v.external);
/** 34 → "0:34", 75 → "1:15". */
export const mmss = (secs: number | null | undefined) =>
  secs == null || !Number.isFinite(Number(secs)) ? "" : `${Math.floor(Number(secs) / 60)}:${String(Math.round(Number(secs)) % 60).padStart(2, "0")}`;

async function copyUrl(url: string, done: string) {
  try { await navigator.clipboard.writeText(url); } catch { /* old browsers: nothing to copy with */ }
  toast(done);
}

/** Small 9:16 play tile for table rows (~48×85). */
export function VideoThumb({ v, onOpen }: { v: PlayableVideo; onOpen: () => void }) {
  const t = useT();
  return (
    <button type="button" onClick={onOpen} title={t("Main video")}
      className="relative flex h-[85px] w-[48px] shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-gradient-to-b from-slate-700 to-slate-900 text-white ring-1 ring-black/10 hover:from-primary/80 hover:to-slate-900">
      {v.thumb && <img src={v.thumb} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />}
      {!v.thumb && v.demo && (
        <span aria-hidden="true" className="absolute inset-0 flex items-end bg-gradient-to-br from-primary/80 via-fuchsia-600/70 to-slate-900 p-1">
          <span className="line-clamp-3 break-words text-left text-[8px] font-semibold leading-tight">{v.title || "Demo"}</span>
        </span>
      )}
      <Play className="relative h-5 w-5 fill-white drop-shadow" aria-hidden="true" />
      <span className="sr-only">{t("Main video")}</span>
      {v.duration_secs != null && (
        <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1 text-xs lg:text-[9px] font-semibold tabular-nums">{mmss(v.duration_secs)}</span>
      )}
    </button>
  );
}

/** Demo rows have made-up ids: a cover with the title and a clear note instead of a player. */
function DemoStage({ v }: { v: PlayableVideo }) {
  const t = useT();
  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center gap-3 overflow-hidden bg-gradient-to-br from-primary/80 via-fuchsia-600/70 to-slate-900 p-4 text-center text-white">
      {v.thumb && <img src={v.thumb} alt="" className="absolute inset-0 h-full w-full object-cover opacity-40" />}
      <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-black/40">
        <VideoOff className="h-6 w-6" aria-hidden="true" />
      </span>
      {v.title && <p className="relative line-clamp-4 break-words text-sm font-semibold">{v.title}</p>}
      <p className="relative rounded-full bg-black/45 px-3 py-1 text-xs font-semibold">{t("Video demo — tiada fail sebenar")}</p>
    </div>
  );
}

type PreviewState = { s: "loading" } | { s: "ok"; url: string; cover: string | null } | { s: "none" };

/**
 * At most MAX_PREVIEWS preview requests in flight per page (each one is a TikTok API call on the
 * server). Waiting requests queue; a click / the modal (`urgent`) goes to the front. A finished
 * request hands its slot straight to the next one.
 */
const MAX_PREVIEWS = 2;
let activePreviews = 0;
const previewQueue: (() => void)[] = [];
function previewSlot(urgent: boolean): Promise<() => void> {
  return new Promise((resolve) => {
    const grant = () => {
      let done = false;
      resolve(() => {
        if (done) return;
        done = true;
        const next = previewQueue.shift();
        if (next) next(); else activePreviews--;
      });
    };
    if (activePreviews < MAX_PREVIEWS) { activePreviews++; grant(); }
    else if (urgent) previewQueue.unshift(grant);
    else previewQueue.push(grant);
  });
}

/** The post's official preview (fetched once `on`); `fail` = the URL did not play → fall back. */
function usePreview(v: PlayableVideo, on: boolean, urgent: boolean): [PreviewState, () => void] {
  const [st, setSt] = useState<PreviewState>(v.src ? { s: "ok", url: v.src.url, cover: v.src.cover } : { s: "loading" });
  useEffect(() => {
    if (v.src) { setSt({ s: "ok", url: v.src.url, cover: v.src.cover }); return; }
    if (v.demo || !on || v.playable === false) return;
    let alive = true;
    const ctrl = new AbortController();
    setSt({ s: "loading" });
    (async () => {
      const release = await previewSlot(urgent);
      if (!alive) return release(); // scrolled away / closed while queued
      try {
        const r = await fetch(`/api/brand/video-preview?id=${encodeURIComponent(v.id)}`, { signal: ctrl.signal });
        const j = r.ok ? await r.json() : null;
        if (alive) setSt(j?.ok && j.url ? { s: "ok", url: j.url, cover: j.cover ?? null } : { s: "none" });
      } catch {
        if (alive) setSt({ s: "none" });
      } finally {
        release();
      }
    })();
    return () => { alive = false; ctrl.abort(); };
    // `urgent` only orders the queue when the request starts; it isn't a reason to refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.id, v.demo, v.playable, v.src?.url, on]);
  return [st, useCallback(() => setSt({ s: "none" }), [])];
}

/** True once the element has scrolled near the viewport (cards fetch their preview only then). */
function useSeen<T extends Element>(): [(el: T | null) => void, boolean] {
  const [seen, setSeen] = useState(false);
  const io = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    io.current?.disconnect();
    io.current = null;
    if (!el || seen) return;
    io.current = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) { setSeen(true); io.current?.disconnect(); }
    }, { rootMargin: "200px" });
    io.current.observe(el);
  }, [seen]);
  useEffect(() => () => io.current?.disconnect(), []);
  return [ref, seen];
}

/** No official preview for this post: say so and offer TikTok itself. */
function OpenOnTikTok({ v }: { v: PlayableVideo }) {
  const t = useT();
  const url = linkOf(v);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-b from-slate-700 to-slate-900 p-4 text-center text-white">
      <VideoOff className="h-7 w-7 opacity-80" aria-hidden="true" />
      <p className="text-xs leading-snug opacity-90">{t("Video ini tidak boleh dimainkan di sini.")}</p>
      {url && (
        <a className="btn !py-1.5 text-xs" href={url} target="_blank" rel="noopener noreferrer">
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t("Main di TikTok")}
        </a>
      )}
    </div>
  );
}

/**
 * 9:16 stage: loading → cover with a play button (or straight into playback when `autoplay`)
 * → the official MP4 in a native player. Anything that can't play shows OpenOnTikTok.
 */
function Stage({ v, autoplay, on }: { v: PlayableVideo; autoplay: boolean; on: boolean }) {
  const t = useT();
  const [playing, setPlaying] = useState(autoplay);
  // With a stored cover there is nothing to fetch until the viewer presses play.
  const [st, fail] = usePreview(v, on && (!v.thumb || playing), playing);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || st.s !== "ok" || !playing) return;
    // With sound when the browser allows it, else muted (the controls can unmute).
    el.play().catch(() => { el.muted = true; el.play().catch(() => {}); });
  }, [st, playing]);
  if (v.demo) return <DemoStage v={v} />;
  if (v.playable === false || st.s === "none") return <OpenOnTikTok v={v} />;
  const cover = (st.s === "ok" ? st.cover : null) ?? v.thumb ?? null;
  // Stored cover: show it straight away; a click plays as soon as the preview URL is in.
  if (st.s === "loading" && v.thumb)
    return (
      <button type="button" onClick={() => setPlaying(true)} title={t("Main video")}
        className="group relative flex h-full w-full cursor-pointer items-center justify-center bg-slate-800">
        <img src={v.thumb} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
        <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-black/55 text-white transition-colors group-hover:bg-primary">
          {on && playing ? <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" /> : <Play className="h-6 w-6 fill-white" aria-hidden="true" />}
        </span>
        <span className="sr-only">{t("Main video")}</span>
      </button>
    );
  if (st.s === "loading")
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-b from-slate-700 to-slate-900 text-xs text-white/80">
        {on ? (
          <><Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />{t("Memuatkan video…")}</>
        ) : (
          <Play className="h-6 w-6 fill-white/70 text-white/70" aria-hidden="true" /> // not scrolled into view yet
        )}
      </div>
    );
  if (!playing)
    return (
      <button type="button" onClick={() => setPlaying(true)} title={t("Main video")}
        className="group relative flex h-full w-full cursor-pointer items-center justify-center bg-slate-800">
        {cover && <img src={cover} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />}
        <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-black/55 text-white transition-colors group-hover:bg-primary">
          <Play className="h-6 w-6 fill-white" aria-hidden="true" />
        </span>
        <span className="sr-only">{t("Main video")}</span>
      </button>
    );
  return (
    <video ref={ref} src={st.url} poster={cover ?? undefined} controls playsInline preload="auto" onError={fail}
      aria-label={v.title || t("Video TikTok")} className="h-full w-full bg-black object-contain" />
  );
}

/**
 * A video card: the official preview inline (cover first, plays in place on click), with
 * the caption, creator, link and the caller's metrics under it. The preview is only asked
 * for once the card scrolls into view.
 */
export function VideoCard({ v, children, onExpand }: { v: PlayableVideo; children?: ReactNode; onExpand?: () => void }) {
  const t = useT();
  const url = linkOf(v);
  const [seenRef, seen] = useSeen<HTMLDivElement>();
  return (
    <div className="glass flex min-w-0 flex-col overflow-hidden rounded-2xl">
      <div ref={seenRef} className="relative aspect-[9/16] w-full overflow-hidden bg-slate-800">
        <Stage v={v} autoplay={false} on={seen} />
        {v.duration_secs != null && (
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-1.5 text-xs lg:text-[10px] font-semibold tabular-nums text-white">{mmss(v.duration_secs)}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
        <p className="line-clamp-2 text-xs font-semibold text-ink" title={v.title ?? ""}>{v.title || v.id}</p>
        <p className="pv truncate text-xs text-muted-fg">@{v.creator || "—"}</p>
        {children}
        <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
          {onExpand && (
            <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={onExpand}>
              <Play className="h-3 w-3" aria-hidden="true" />{t("Besarkan")}
            </button>
          )}
          {!v.demo && url && (
            <a className="touch-link btn-ghost !px-2 !py-1 text-xs" href={url} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3 w-3" aria-hidden="true" />TikTok
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/** Full player in a dialog, next to the video's numbers. */
export function VideoModal({ v, onClose, children, note }: {
  v: PlayableVideo | null; onClose: () => void; children?: ReactNode;
  /** Footnote on where the video comes from (default: the GMV Max post preview note). */
  note?: string;
}) {
  const t = useT();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!v) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [v, onClose]);
  if (!v || typeof document === "undefined") return null;
  const url = linkOf(v);
  // Portalled to <body>: a .glass card's backdrop-filter makes it the containing block of
  // position:fixed children, which trapped the overlay inside the card instead of the screen.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={v.title || t("Video TikTok")}
        className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl md:flex-row"
        onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto aspect-[9/16] h-[60vh] max-h-[640px] shrink-0 bg-slate-800 md:h-[80vh]">
          <Stage key={v.id} v={v} autoplay on />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              {v.creator && <p className="pv text-sm font-extrabold text-ink">@{v.creator}</p>}
              <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-fg">{v.title || v.id}</p>
            </div>
            <button ref={closeRef} type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {children}
          {!v.demo && url && (
            <div className="space-y-2">
              <p className="break-all rounded-lg bg-slate-50 px-2 py-1.5 font-mono text-xs text-ink">{url}</p>
              <div className="flex flex-wrap gap-2">
                <a className="btn !py-1.5 text-xs" href={url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka di TikTok")}
                </a>
                <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => copyUrl(url, t("Disalin ke clipboard"))}>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin URL")}
                </button>
              </div>
            </div>
          )}
          {note !== "" && <p className="text-xs text-muted-fg">{note ?? t("Pratonton rasmi TikTok (GMV Max). Video yang bukan post GMV Max dibuka di TikTok.")}</p>}
        </div>
      </div>
    </div>,
    document.body
  );
}

/** Label / value list for the modal and cards. */
/** [label, value, private?] — private values (creator, campaign) blur with the privacy toggle. */
export function VideoStats({ items }: { items: [string, string, boolean?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
      {items.map(([k, val, pv]) => (
        <div key={k} className="min-w-0">
          <dt className="truncate text-xs lg:text-[10px] uppercase text-muted-fg">{k}</dt>
          <dd className={`${pv ? "pv " : ""}truncate font-semibold tabular-nums text-ink`}>{val}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Paged card grid (12 more per click) so a long list doesn't load dozens of players at once. */
export function useMore(step = 12) {
  const [n, setN] = useState(step);
  return { n, more: () => setN((x) => x + step), reset: () => setN(step) };
}
