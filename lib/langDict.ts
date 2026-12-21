"use client";

import { createContext } from "react";
import type { Dict, Patterns } from "@/lib/i18nCore";

/** The English dictionary, provided by lib/langEn (loaded only in EN mode). */
export const DictContext = createContext<{ dict: Dict; patterns: Patterns } | null>(null);
