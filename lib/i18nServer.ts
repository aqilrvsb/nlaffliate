import { cookies } from "next/headers";
import { LANG_COOKIE, makeT, parseLang, translateText, type Lang, type TFn } from "@/lib/i18n";

/**
 * The viewer's language on the server: an explicit ?lang= (pages pass their
 * searchParams) wins, else the nl_lang cookie, else BM. API routes are fetched
 * by the dashboard on the same origin, so they get the cookie automatically.
 */
export function serverLang(searchLang?: unknown): Lang {
  const v = Array.isArray(searchLang) ? searchLang[0] : searchLang;
  const asked = parseLang(v);
  if (asked) return asked;
  try {
    return parseLang(cookies().get(LANG_COOKIE)?.value) ?? "bm";
  } catch {
    return "bm"; // outside a request (cron / background work): default language
  }
}

/** t() for route handlers / server components. */
export function serverT(searchLang?: unknown): TFn {
  return makeT(serverLang(searchLang));
}

/** Translate a stored / composed message (sync errors etc.) for the current viewer. */
export function serverText(text: string | null | undefined, searchLang?: unknown): string | null {
  if (text == null) return null;
  return translateText(serverLang(searchLang), text);
}
