"use client";

import { useEffect, useReducer, useState } from "react";

/**
 * Creator avatar from the brand's TikTok identities (/api/brand/avatars, filled by the sync).
 * The map is read once per page — not on the LIVE refresh — and shared by every avatar on it.
 * No avatar, or a link that fails to load (they expire), shows the username's initials instead.
 */
let map: Record<string, string> = {};
let at = 0;
let inflight: Promise<void> | null = null;
const subs = new Set<() => void>();
const TTL = 30 * 60_000;

function load() {
  if (inflight || (at && Date.now() - at < TTL)) return;
  inflight = fetch("/api/brand/avatars", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j && typeof j.map === "object" && j.map) map = j.map; })
    .catch(() => undefined)
    .finally(() => {
      at = Date.now();
      inflight = null;
      subs.forEach((f) => f());
    });
}

const key = (u?: string | null) => String(u ?? "").trim().replace(/^@/, "").toLowerCase();

/** "bonda_puteri2" → "BP", "ruziyani92" → "RU". */
export function initials(u?: string | null): string {
  const s = key(u).replace(/[^a-z0-9._\-]/g, "");
  const parts = s.split(/[._\-\d]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  const w = parts[0] || s;
  return (w.slice(0, 2) || "?").toUpperCase();
}

const SIZES = { sm: "h-6 w-6 text-[10px]", md: "h-8 w-8 text-xs", lg: "h-9 w-9 text-xs" } as const;

export function CreatorAvatar({ username, size = "sm", className = "" }: {
  username?: string | null; size?: keyof typeof SIZES; className?: string;
}) {
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    subs.add(rerender);
    load();
    return () => { subs.delete(rerender); };
  }, []);
  const k = key(username);
  const url = k && k !== "—" ? map[k] ?? null : null;
  const [bad, setBad] = useState<string | null>(null);
  const box = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ${SIZES[size]} ${className}`;
  if (url && bad !== url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- TikTok CDN link, shown as is (never proxied or stored)
      <img src={url} alt="" aria-hidden="true" loading="lazy" decoding="async" referrerPolicy="no-referrer"
        onError={() => setBad(url)} className={`${box} bg-slate-200 object-cover`} />
    );
  }
  return (
    <span aria-hidden="true" className={`${box} bg-slate-200 font-bold leading-none text-slate-600`}>
      {initials(username)}
    </span>
  );
}

/**
 * Account label, owner's format: an account linked to a registered affiliate shows
 * "Name (AFL-…)" in bold with the @username under it; any other account shows the @username
 * (+ `sub`, e.g. nickname / account type) — no name mapping beyond that link.
 */
export function AccLabel({ username, aff, sub, className = "font-semibold", extra }: {
  username: string | null | undefined; aff?: string | null; sub?: string | null; className?: string; extra?: React.ReactNode;
}) {
  const at = `@${username || "—"}`;
  const second = aff ? at : sub;
  return (
    <span className="block min-w-0">
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={`pv truncate text-ink ${className}`} title={aff ?? at}>{aff ?? at}</span>
        {extra}
      </span>
      {second && <span className="pv block truncate text-xs text-muted-fg" title={second}>{second}</span>}
    </span>
  );
}
