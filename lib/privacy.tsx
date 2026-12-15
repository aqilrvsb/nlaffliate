"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { PRIVACY_CLASS, PRIVACY_KEY } from "@/lib/privacyBoot";

/**
 * Privacy blur for screenshots: hides brand names, staff IDs, @accounts, nicknames, affiliate
 * names, ad-account and campaign names (every element marked `pv`). Figures stay readable.
 * The choice is kept in localStorage; app/layout.tsx re-applies it before first paint.
 */

function setBlur(on: boolean) {
  document.documentElement.classList.toggle(PRIVACY_CLASS, on);
  try { if (on) localStorage.setItem(PRIVACY_KEY, "1"); else localStorage.removeItem(PRIVACY_KEY); } catch {}
}

/** Blur on/off button (beside BM | EN). */
export function PrivacyToggle({ label, className = "" }: { label: string; className?: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => { setOn(document.documentElement.classList.contains(PRIVACY_CLASS)); }, []);
  const Icon = on ? EyeOff : Eye;
  return (
    <button type="button" onClick={() => { setBlur(!on); setOn(!on); }} aria-pressed={on} title={label} aria-label={label}
      className={`inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-bold transition ${
        on ? "border-primary bg-primary text-primary-fg" : "border-line bg-white/80 text-muted-fg hover:text-ink"} ${className}`}>
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="hidden sm:inline">Blur</span>
    </button>
  );
}
