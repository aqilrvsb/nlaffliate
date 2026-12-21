/**
 * Language helpers WITHOUT the English dictionary. Client bundles import these
 * (lib/lang); the dictionary itself (lib/i18n) is loaded only in EN mode
 * (lib/langEn), so the default BM page does not download ~440 KB of English.
 */
export type Lang = "bm" | "en";
export const LANG_COOKIE = "nl_lang";
export const parseLang = (v: unknown): Lang | null => (v === "en" ? "en" : v === "bm" ? "bm" : null);

export type Vars = Record<string, string | number | null | undefined>;
export type TFn = (bm: string, vars?: Vars) => string;
export type Dict = Record<string, string>;
export type Patterns = [RegExp, string][];

export const fill = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? "") : m)) : s;

/** One UI text: the English entry when a dictionary is given, else the Malay key ({name} filled). */
export function translateIn(dict: Dict | null, bm: string, vars?: Vars): string {
  return fill(dict ? dict[bm] ?? bm : bm, vars);
}

/**
 * Text composed elsewhere (sync errors saved in the DB, server notes): exact entry first, then the
 * regex patterns; multi-part texts joined with " · " are translated part by part.
 */
export function translateTextIn(dict: Dict | null, patterns: Patterns, text: string | null | undefined): string {
  if (!text || !dict) return text ?? "";
  const one = (s: string) => {
    if (dict[s]) return dict[s];
    for (const [re, to] of patterns) if (re.test(s)) return s.replace(re, to);
    return s;
  };
  if (dict[text]) return dict[text];
  return text.split(" · ").map(one).join(" · ");
}
