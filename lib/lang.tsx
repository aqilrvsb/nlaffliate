"use client";

import { createContext, useCallback, useContext, useEffect } from "react";
import dynamic from "next/dynamic";
import { LANG_COOKIE, parseLang, translateIn, translateTextIn, type Lang, type TFn, type Vars } from "@/lib/i18nCore";
import { DictContext } from "@/lib/langDict";

/** The English dictionary is its own chunk, fetched only when the page is in EN. */
const EnDict = dynamic(() => import("./langEn"));

const LangContext = createContext<Lang>("bm");

function readCookie(): Lang | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`));
  return parseLang(m?.[1]);
}

/** Remember the choice: cookie (server + API texts) and localStorage (survives a cleared cookie). */
export function persistLang(l: Lang) {
  try { localStorage.setItem(LANG_COOKIE, l); } catch {}
  document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
}

/** Switch language: persist, drop any ?lang= from the URL, reload so page + API texts agree. */
export function switchLang(l: Lang) {
  persistLang(l);
  const u = new URL(window.location.href);
  u.searchParams.delete("lang");
  window.location.replace(u.toString());
}

/**
 * Provides the language the server rendered with. Keeps cookie + localStorage
 * in step with it; if only localStorage remembers EN (cookie cleared), restores
 * the cookie and reloads once so the server renders English too.
 */
export function LangProvider({ lang, children }: { lang: Lang; children: React.ReactNode }) {
  // Before any child effect fetches an API (children's effects run first):
  // the cookie must already say what this page was rendered in.
  if (typeof document !== "undefined" && readCookie() !== lang) {
    const stored = (() => { try { return parseLang(localStorage.getItem(LANG_COOKIE)); } catch { return null; } })();
    const fromUrl = parseLang(new URLSearchParams(window.location.search).get("lang"));
    if (fromUrl || readCookie() || !stored || stored === lang) persistLang(lang);
  }
  useEffect(() => {
    document.documentElement.lang = lang === "en" ? "en" : "ms";
    const url = parseLang(new URLSearchParams(window.location.search).get("lang"));
    let stored: Lang | null = null;
    try { stored = parseLang(localStorage.getItem(LANG_COOKIE)); } catch {}
    if (!url && stored && stored !== lang && readCookie() !== lang) {
      persistLang(stored);
      window.location.reload();
    }
  }, [lang]);
  return <LangContext.Provider value={lang}>{lang === "en" ? <EnDict>{children}</EnDict> : children}</LangContext.Provider>;
}

export function useLang(): Lang {
  return useContext(LangContext);
}

/** t("Malay text", vars) → the text in the current language. */
export function useT(): TFn {
  const lang = useLang();
  const d = useContext(DictContext);
  const dict = lang === "en" ? d?.dict ?? null : null;
  return useCallback((bm: string, vars?: Vars) => translateIn(dict, bm, vars), [dict]);
}

/** For texts that arrive whole from the server / DB (sync errors, notes). */
export function useText(): (text: string | null | undefined) => string {
  const lang = useLang();
  const d = useContext(DictContext);
  const dict = lang === "en" ? d?.dict ?? null : null;
  const patterns = d?.patterns;
  return useCallback((text: string | null | undefined) => translateTextIn(dict, patterns ?? [], text), [dict, patterns]);
}

/** "BM | EN" switch. */
export function LangToggle({ className = "" }: { className?: string }) {
  const lang = useLang();
  const btn = (l: Lang, label: string) => (
    <button
      type="button"
      onClick={() => l !== lang && switchLang(l)}
      aria-pressed={lang === l}
      className={`inline-flex min-h-[40px] min-w-[40px] cursor-pointer items-center justify-center rounded-md px-2 text-xs font-bold transition ${lang === l ? "bg-primary text-primary-fg" : "text-muted-fg hover:text-ink"}`}
    >
      {label}
    </button>
  );
  return (
    <div className={`inline-flex items-center gap-0.5 rounded-lg border border-line bg-white/80 p-0.5 ${className}`} role="group" aria-label="Language / Bahasa">
      {btn("bm", "BM")}
      <span className="text-xs text-muted-fg" aria-hidden="true">|</span>
      {btn("en", "EN")}
    </div>
  );
}
