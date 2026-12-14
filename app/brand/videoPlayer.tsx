"use client";

/**
 * TikTok video preview + player, in-page (no jump to TikTok).
 * The TikTok Shop video id IS the TikTok post id (verified against tiktok.com/@user/video/{id}),
 * so TikTok's official embed player (www.tiktok.com/player/v1/{id}) plays it right here.
 * TikTok's oEmbed no longer returns covers, so the in-card player itself is the preview
 * (it shows the post's cover until played). Demo shops have made-up ids → placeholder only.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, ExternalLink, Play, X, VideoOff } from "lucide-react";
import { useT } from "@/lib/lang";
import { toast } from "@/lib/swal";

export type PlayableVideo = {
  id: string; creator: string | null; title: string | null; duration_secs: number | null;
  /** Demo / sample row: never embed (its id is not a real TikTok post). */
  demo?: boolean;
};

/** Public TikTok link of a post. */
export const ttUrl = (v: { id: string; creator: string | null }) =>
  v.creator ? `https://www.tiktok.com/@${v.creator.replace(/^@/, "")}/video/${v.id}` : `https://www.tiktok.com/player/v1/${v.id}`;
/** TikTok's official embed player. */
const playerSrc = (id: string, autoplay: boolean) =>
  `https://www.tiktok.com/player/v1/${id}?autoplay=${autoplay ? 1 : 0}&rel=0&music_info=0&description=0&closed_caption=0`;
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
      <Play className="h-5 w-5 fill-white" aria-hidden="true" />
      <span className="sr-only">{t("Main video")}</span>
      {v.duration_secs != null && (
        <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1 text-xs lg:text-[9px] font-semibold tabular-nums">{mmss(v.duration_secs)}</span>
      )}
    </button>
  );
}

/** Grey stand-in when a video can't be embedded (demo rows). */
function Unavailable({ demo }: { demo?: boolean }) {
  const t = useT();
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-200 p-3 text-center text-xs text-slate-600">
      <VideoOff className="h-6 w-6" aria-hidden="true" />
      {demo ? t("Video contoh (demo) — tiada video sebenar") : t("Video tidak tersedia")}
    </div>
  );
}

/** 9:16 frame holding the TikTok player. `lazy` = only loads when scrolled into view. */
function Player({ v, autoplay }: { v: PlayableVideo; autoplay: boolean }) {
  const t = useT();
  if (v.demo) return <Unavailable demo />;
  return (
    <iframe src={playerSrc(v.id, autoplay)} title={v.title || t("Video TikTok")} loading="lazy"
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen
      className="h-full w-full border-0 bg-black" />
  );
}

/**
 * A video card: the TikTok player inline (shows the cover, plays in place on click), with
 * the caption, creator, link and the caller's metrics under it.
 */
export function VideoCard({ v, children, onExpand }: { v: PlayableVideo; children?: ReactNode; onExpand?: () => void }) {
  const t = useT();
  const url = ttUrl(v);
  return (
    <div className="glass flex min-w-0 flex-col overflow-hidden rounded-2xl">
      <div className="relative aspect-[9/16] w-full overflow-hidden bg-black">
        <Player v={v} autoplay={false} />
        {v.duration_secs != null && (
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-1.5 text-xs lg:text-[10px] font-semibold tabular-nums text-white">{mmss(v.duration_secs)}</span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
        <p className="line-clamp-2 text-xs font-semibold text-ink" title={v.title ?? ""}>{v.title || v.id}</p>
        <p className="truncate text-xs text-muted-fg">@{v.creator || "—"}</p>
        {children}
        <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
          {onExpand && (
            <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={onExpand}>
              <Play className="h-3 w-3" aria-hidden="true" />{t("Besarkan")}
            </button>
          )}
          {!v.demo && (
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
export function VideoModal({ v, onClose, children }: { v: PlayableVideo | null; onClose: () => void; children?: ReactNode }) {
  const t = useT();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!v) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [v, onClose]);
  if (!v) return null;
  const url = ttUrl(v);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={v.title || t("Video TikTok")}
        className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl md:flex-row"
        onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto aspect-[9/16] h-[60vh] max-h-[640px] shrink-0 bg-black md:h-[80vh]">
          <Player v={v} autoplay />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-extrabold text-ink">@{v.creator || "—"}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-fg">{v.title || v.id}</p>
            </div>
            <button ref={closeRef} type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}>
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {children}
          {!v.demo && (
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
          <p className="text-xs text-muted-fg">{t("Dimainkan dengan pemain rasmi TikTok. Video peribadi atau dipadam tidak boleh dimainkan.")}</p>
        </div>
      </div>
    </div>
  );
}

/** Label / value list for the modal and cards. */
export function VideoStats({ items }: { items: [string, string][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
      {items.map(([k, val]) => (
        <div key={k} className="min-w-0">
          <dt className="truncate text-xs lg:text-[10px] uppercase text-muted-fg">{k}</dt>
          <dd className="truncate font-semibold tabular-nums text-ink">{val}</dd>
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
