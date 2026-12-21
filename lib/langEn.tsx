"use client";

import type { ReactNode } from "react";
import { EN_DICT, EN_PATTERNS } from "@/lib/i18n";
import { DictContext } from "@/lib/langDict";

const VALUE = { dict: EN_DICT, patterns: EN_PATTERNS };

/** Loaded lazily by LangProvider in EN mode only: this chunk carries the whole English dictionary. */
export default function EnDict({ children }: { children: ReactNode }) {
  return <DictContext.Provider value={VALUE}>{children}</DictContext.Provider>;
}
