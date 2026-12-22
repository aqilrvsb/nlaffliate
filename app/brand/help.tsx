"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HelpCircle } from "lucide-react";
import { useT } from "@/lib/lang";
import { Beginner } from "./kit";

/**
 * Small "(?)" next to an ads term: 1–2 plain-Malay sentences with an RM example. Shown in both
 * modes; beginner mode makes the icon bigger and coloured. The popover is portalled to <body>
 * (a .glass card's backdrop-filter would otherwise make "fixed" relative to the card) and clamped
 * to the viewport, so it is always on screen and never widens the page on a phone.
 */
export type HelpKey =
  | "roas" | "roi_target" | "max_delivery" | "roi_protection" | "break_even" | "take_rate" | "learning" | "promotion_days";

export const HELP: Record<HelpKey, { title: string; text: string }> = {
  roas: {
    title: "ROI / ROAS",
    text: "Jualan ÷ belanja iklan. Contoh: belanja iklan RM100, jualan RM400 → ROI 4. Lebih tinggi = setiap RM1 iklan bawa lebih banyak jualan.",
  },
  roi_target: {
    title: "ROI target",
    text: "Sasaran yang TikTok cuba capai. Contoh: ROI target 4 → TikTok cuba dapat RM4 jualan untuk setiap RM1 iklan. Target lebih tinggi = belanja lebih perlahan.",
  },
  max_delivery: {
    title: "Max Delivery",
    text: "Tiada ROI target: TikTok cuba habiskan bajet untuk dapat seberapa banyak jualan. Contoh: bajet RM200 sehari → TikTok cuba belanja RM200 walaupun ROI rendah.",
  },
  roi_protection: {
    title: "ROI protection",
    text: "Jika ROI sehari jatuh bawah 90% daripada ROI target (dan lebih 20 pesanan), TikTok pulangkan kredit iklan. Contoh: target 4, dapat 3 → mungkin dapat kredit. Hilang jika ROI target diubah terlalu kerap atau kempen dihentikan sementara.",
  },
  break_even: {
    title: "Pulang modal",
    text: "ROI paling rendah sebelum iklan mula rugi, selepas kos produk & yuran TikTok. Contoh: margin 70%, pesanan RM100 → pulang modal ≈ 1.9; ROI 1.5 bermakna rugi.",
  },
  take_rate: {
    title: "Kadar iklan (take rate)",
    text: "Belanja iklan GMV Max ÷ GMV kedai. Contoh: iklan RM500, jualan kedai RM10,000 → kadar iklan 5%.",
  },
  learning: {
    title: "Fasa belajar",
    text: "Selepas kempen baharu atau ROI target diubah, TikTok perlukan ~3 hari untuk belajar semula. Elak ubah ROI lagi dalam tempoh ini — prestasi naik turun adalah biasa.",
  },
  promotion_days: {
    title: "Hari promosi",
    text: "Hari jualan besar (cth. 12.12): TikTok boleh naikkan bajet dan longgarkan ROI target secara automatik. Contoh: bajet RM200 + 50% → RM300 pada hari itu.",
  },
};

export function Help({ k, className = "" }: { k: HelpKey; className?: string }) {
  const t = useT();
  const { beginner } = useContext(Beginner);
  const btn = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; w: number } | null>(null);

  useEffect(() => {
    if (!pos) return;
    const close = () => setPos(null);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setPos(null); };
    const outside = (e: Event) => {
      const el = e.target as HTMLElement | null;
      if (btn.current?.contains(el) || el?.closest?.("[data-help-pop]")) return;
      setPos(null);
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
    };
  }, [pos]);

  const open = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(288, vw - 16);
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, vw - w - 8));
    // Below the icon, or above it when it sits low on the screen.
    setPos(r.bottom + 180 > vh ? { left, bottom: vh - r.top + 6, w } : { left, top: r.bottom + 6, w });
  };
  const h = HELP[k];
  return (
    <>
      <button ref={btn} type="button" aria-label={t("Apa itu {x}?", { x: t(h.title) })} aria-expanded={!!pos}
        className={`inline-flex shrink-0 items-center justify-center rounded-full align-middle normal-case transition-colors ${
          beginner ? "h-5 w-5 text-primary hover:bg-primary/10" : "h-4 w-4 text-muted-fg/60 hover:text-primary"} ${className}`}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); if (pos) setPos(null); else open(); }}>
        <HelpCircle className={beginner ? "h-4 w-4" : "h-3 w-3"} aria-hidden="true" />
      </button>
      {pos && createPortal(
        <span data-help-pop role="tooltip"
          className="fixed z-[70] block rounded-xl border border-line bg-white p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-ink shadow-xl"
          style={{ left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.w }}
          onClick={(e) => e.stopPropagation()}>
          <span className="mb-0.5 block font-bold">{t(h.title)}</span>
          <span className="block text-muted-fg">{t(h.text)}</span>
        </span>,
        document.body,
      )}
    </>
  );
}
