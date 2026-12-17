/**
 * Brand dashboard language: BM (default) | EN.
 *
 * The Malay source text IS the key: t("Segerak sekarang") → "Sync now" in EN,
 * and any text without an English entry simply stays in Malay (never blank).
 * Interpolation uses {name}: t("Snapshot {d}", { d }) — the key keeps the
 * placeholder, the dictionary entry places it: "Snapshot {d}" → "Snapshot {d}".
 *
 * Where it is chosen: ?lang=en|bm (middleware turns it into the cookie), else
 * the nl_lang cookie (+ localStorage on the client). Only the Brand role, the
 * login page and the TikTok Shop install-claim page are translated.
 *
 * Dictionaries live in lib/i18n/en-*.ts, one per area, merged below.
 * Keep TikTok metric names (GMV, ROAS, CPO, LIVE, GMV Max, TTAM, T+1), RM and
 * dd-mm-yyyy dates unchanged in English.
 */
import { EN_SHELL } from "@/lib/i18n/en-shell";
import { EN_KIT } from "@/lib/i18n/en-kit";
import { EN_SALES } from "@/lib/i18n/en-sales";
import { EN_INSIGHT } from "@/lib/i18n/en-insight";
import { EN_SHOP } from "@/lib/i18n/en-shop";
import { EN_ADS } from "@/lib/i18n/en-ads";
import { EN_IKLAN } from "@/lib/i18n/en-iklan";
import { EN_SERVER, EN_SERVER_PATTERNS } from "@/lib/i18n/en-server";
import { EN_RULES } from "@/lib/i18n/en-rules";

export type Lang = "bm" | "en";
export const LANG_COOKIE = "nl_lang";
export const parseLang = (v: unknown): Lang | null => (v === "en" ? "en" : v === "bm" ? "bm" : null);

export type Vars = Record<string, string | number | null | undefined>;
export type TFn = (bm: string, vars?: Vars) => string;

const EN: Record<string, string> = { ...EN_SHELL, ...EN_KIT, ...EN_SALES, ...EN_INSIGHT, ...EN_SHOP, ...EN_ADS, ...EN_IKLAN, ...EN_RULES, ...EN_SERVER };

const fill = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? "") : m)) : s;

/** One UI text in the chosen language ({name} placeholders filled from vars). */
export function translate(lang: Lang, bm: string, vars?: Vars): string {
  return fill(lang === "en" ? EN[bm] ?? bm : bm, vars);
}

/**
 * Text that was composed elsewhere and stored / sent as a whole (sync errors
 * saved in the DB, server notes): exact dictionary entry first, then the
 * regex patterns ($1… = the captured parts, e.g. TikTok's own English message).
 * Multi-part sync errors are joined with " · " — each part is translated.
 */
export function translateText(lang: Lang, text: string | null | undefined): string {
  if (!text || lang !== "en") return text ?? "";
  const one = (s: string) => {
    if (EN[s]) return EN[s];
    for (const [re, to] of EN_SERVER_PATTERNS) if (re.test(s)) return s.replace(re, to);
    return s;
  };
  if (EN[text]) return EN[text];
  return text.split(" · ").map(one).join(" · ");
}

export const makeT = (lang: Lang): TFn => (bm, vars) => translate(lang, bm, vars);
