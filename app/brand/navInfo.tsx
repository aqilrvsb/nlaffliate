"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { useT } from "@/lib/lang";

/**
 * Sidebar ⓘ beside a tab: hover (desktop) or tap (phone) shows one sentence on what the tab is for.
 * The bubble is portalled to <body> with position: fixed, so the sidebar's scroll box cannot clip it:
 * right of the sidebar on desktop, under the row on a phone (the sidebar fills the screen there).
 * One bubble at a time; Esc, scrolling, resizing or a tap elsewhere closes it.
 */
const OPEN_EVENT = "nl-navinfo-open";

export function NavInfo({ label, text, on }: { label: string; text: string; on: boolean }) {
  const t = useT();
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; below: boolean } | null>(null);
  const [pinned, setPinned] = useState(false);

  const show = useCallback(() => {
    const el = btn.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const W = 260;
    const phone = window.innerWidth < 768;
    setPos(phone
      ? { top: r.bottom + 6, left: Math.max(8, Math.min(r.right - W, window.innerWidth - W - 8)), below: true }
      : { top: Math.min(Math.max(r.top + r.height / 2, 40), window.innerHeight - 40), left: Math.min(r.right + 12, window.innerWidth - W - 8), below: false });
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
  }, [id]);
  const hide = useCallback(() => { setPos(null); setPinned(false); }, []);

  useEffect(() => {
    const other = (e: Event) => { if ((e as CustomEvent).detail !== id) hide(); };
    window.addEventListener(OPEN_EVENT, other);
    return () => window.removeEventListener(OPEN_EVENT, other);
  }, [id, hide]);

  useEffect(() => {
    if (!pos) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    const away = (e: PointerEvent) => { if (!btn.current?.contains(e.target as Node)) hide(); };
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("pointerdown", away);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("pointerdown", away);
    };
  }, [pos, hide]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={t("Tentang {x}", { x: label })}
        aria-describedby={pos ? id : undefined}
        aria-expanded={!!pos}
        className={`absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1 transition-colors duration-150 ${on ? "text-primary-fg/80 hover:bg-white/20 hover:text-primary-fg" : "text-muted-fg/70 hover:bg-primary/10 hover:text-ink"}`}
        onMouseEnter={() => { if (!pinned) show(); }}
        onMouseLeave={() => { if (!pinned) setPos(null); }}
        onFocus={show}
        onBlur={() => { if (!pinned) setPos(null); }}
        onClick={(e) => {
          e.stopPropagation();
          if (pinned) hide();
          else { setPinned(true); show(); }
        }}
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {pos && typeof document !== "undefined" && createPortal(
        <div
          id={id}
          role="tooltip"
          style={{ top: pos.top, left: pos.left, width: 260 }}
          className={`pointer-events-none fixed z-[70] rounded-xl bg-slate-900 px-3 py-2 text-xs leading-relaxed text-white shadow-lift ${pos.below ? "" : "-translate-y-1/2"}`}
        >
          <p className="mb-0.5 font-semibold">{label}</p>
          <p className="text-white/85">{text}</p>
        </div>,
        document.body,
      )}
    </>
  );
}
