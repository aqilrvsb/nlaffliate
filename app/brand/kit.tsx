"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Loader2, AlertCircle, Plug, Link2, Clock, Download, ChevronDown, CalendarRange, History, Info,
} from "lucide-react";
import { fmtRM, fmtNum, fmtDate } from "@/lib/format";
import { useT, useText, useLang } from "@/lib/lang";
import { useSyncProgress } from "./syncProgress";
import type { Lang } from "@/lib/i18n";
import { snapCreativeRange } from "@/lib/creativeWindow";

/* ── Shared types ───────────────────────────────────────────────── */

export type Connection = {
  demo: boolean; scope: string | null; connected_at: string | null; last_sync_at: string | null;
  last_sync_ok: boolean | null; last_error: string | null; history_status?: string;
  links_total?: number; links_selected?: number; links_ttam?: number;
  accounts_checked_at?: string | null; accounts_info?: string | null; accounts_error?: string | null;
  /** New TikTok permissions available → "Sambung semula" (retry = still refused after reconnecting). */
  upgrade?: { needed: boolean; retry: boolean } | null;
  /** "Putuskan" that kept the data — sync + WhatsApp report paused until "Sambung semula". */
  disconnected_at?: string | null;
};
export type Base = {
  configured: boolean; demo_allowed?: boolean; connection: Connection | null; data_from?: string | null;
  /** First day of the creative / LIVE-by-hour / status tables (data_from = the campaign table's). */
  data_from_by?: { creative: string | null; hourly: string | null; status: string | null } | null;
  /** An active TikTok Shop connection with a shop picked (with or without GMV Max). */
  shop_active?: boolean;
  /** GMV Max has data to show (demo, or an ad account picked + synced). */
  ads_ready?: boolean;
  /** An ad account + shop is picked and synced, but there is no GMV Max data yet (no campaign). */
  ads_picked?: boolean;
  /** Currencies of ad accounts with no rate set (not counted). */
  ads_no_rate?: string[];
  /** Ad accounts in another currency (lib/fx.ts). */
  fx?: { converted: { currency: string; per_myr: number }[]; missing: string[]; in_range: boolean } | null;
};
/** RM figures in this view include ad spend converted from another currency → shown "≈" with this tooltip. */
export const Approx = createContext<string | null>(null);
/** No GMV Max data (not linked, or linked with no ad account picked yet) but an active TikTok Shop: shop data. */
export const shopMode = (d: Base | null | undefined) => !!d && !!d.shop_active && !d.ads_ready;
/**
 * Seller Center is the main LIVE source (Report LIVE, Ranking): a TikTok Shop is connected and the GMV Max
 * side is not the seeded demo (demo logins keep their GMV Max demo rooms, unchanged).
 */
export const shopMain = (d: Base | null | undefined) => !!d && !!d.shop_active && !d.connection?.demo;
/** GMV Max link state for the ads hint: linked, an ad account picked (no campaign yet), currencies needing a rate. */
export type AdsLink = { linked: boolean; picked?: boolean; no_rate?: string[] };
/** GMV Max is linked but has no ad data yet — the ads hint says what to do. */
export const AdsLinked = createContext<AdsLink>({ linked: false });
/** The ads-hint state from a brand base (its connection = the GMV Max authorisation). */
export const adsLink = (d: Base | null | undefined): AdsLink =>
  ({ linked: !!d?.connection, picked: !!d?.ads_picked, no_rate: d?.ads_no_rate ?? [] });
/** The brand has TTAM (non-GMV-Max) spend in the last 90 days, or is a demo login; else TTAM is hidden. */
export const TtamOn = createContext(true);
/** The login is a demo brand: the shell already shows one "DEMO · Mod ujian" line on IKLAN pages. */
export const DemoOn = createContext(false);
/**
 * "Mod pemula" (Profile; ON by default): simpler action rows, bigger (?) help, the "Langkah seterusnya"
 * checklist and extra confirmations. can_edit = the brand itself (a granted marketer only sees it).
 * No provider = expert layout.
 */
export type BrandPrefsCtx = { beginner: boolean; checklist_hidden: boolean; can_edit: boolean };
export const Beginner = createContext<BrandPrefsCtx>({ beginner: false, checklist_hidden: true, can_edit: false });
/** The brand's catalogue name(s) — the marketer tables' "Brand" column. */
export const BrandName = createContext("");
export const useBrandName = () => useContext(BrandName);
export type Prev = { spend: number; gmv: number; orders: number; views?: number; lives?: number };

/* ── Dates (Malaysia) ───────────────────────────────────────────── */

/**
 * Today's date in Malaysia (Asia/Kuala_Lumpur, UTC+8, no DST) from the UTC
 * epoch, so it is right whatever the browser's or server's timezone — incl.
 * 00:00–08:00 MYT, when a naive UTC date would still say yesterday.
 */
export function todayMY(offsetDays = 0): string {
  return new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
}
export function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
const isDate = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
/** Default range = "Hari ini" (MYT) when the URL has no ?from=&to=. */
export const DEFAULT_FROM = () => todayMY();

/**
 * The one date range every data tab follows, kept in the URL (?from=&to=)
 * so it survives switching tabs and reloads. No range in the URL → today (MYT).
 */
export function useRange() {
  const router = useRouter();
  const params = useSearchParams();
  const pf = params.get("from"), pt = params.get("to");
  const from = isDate(pf) ? pf : DEFAULT_FROM();
  const to = isDate(pt) && pt >= from ? pt : isDate(pf) && pf > todayMY() ? pf : todayMY();
  const setRange = useCallback((f: string, t: string) => {
    const q = new URLSearchParams(params.toString());
    q.set("from", f);
    q.set("to", t < f ? f : t);
    router.replace(`/brand?${q.toString()}`, { scroll: false });
  }, [params, router]);
  return { from, to, setRange };
}

function presets(): [string, string, string][] {
  const t = todayMY();
  const firstThis = `${t.slice(0, 8)}01`;
  const lastPrev = addDays(firstThis, -1);
  return [
    ["Hari ini", t, t],
    ["Semalam", todayMY(-1), todayMY(-1)],
    ["7 hari", todayMY(-6), t],
    ["30 hari", todayMY(-29), t],
    ["Bulan ini", firstThis, t],
    ["Bulan lepas", `${lastPrev.slice(0, 8)}01`, lastPrev],
  ];
}

/**
 * Hari ini / Semalam / 7 hari / 30 hari / Bulan ini / Bulan lepas / custom. extra: shown at the end (freshness tag).
 * minFrom: the earliest From the custom picker allows (data kept N days, lib/retentionWindows.ts); note: shown
 * beside the picker, amber when the range starts before minFrom.
 * snapBefore: creative tabs read whole months before this date (data diet step 4, lib/creativeWindow.ts) — a range
 * that starts before it is snapped to whole months there, with a short note. Inside it nothing changes.
 */
export function DateBar({ from, to, onChange: onChange0, extra, minFrom, note, snapBefore }: {
  from: string; to: string; onChange: (f: string, t: string) => void; extra?: ReactNode; minFrom?: string; note?: string; snapBefore?: string;
}) {
  const tr = useT();
  const onChange = (f: string, t: string) => {
    if (!snapBefore) return onChange0(f, t);
    const s = snapCreativeRange(f, t < f ? f : t, snapBefore);
    onChange0(s.from, s.to);
  };
  return (
    // relative z-10: its own stacking context (backdrop-filter) must sit above the cards below,
    // or the freshness dropdown opens underneath them.
    <div className="glass relative z-10 flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2.5">
      <CalendarRange className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      {presets().map(([label, f, t]) => (
        <button key={label} onClick={() => onChange(f, t)}
          className={`min-h-[40px] cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors duration-200 ${
            from === f && to === t ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"
          }`}>
          {tr(label)}
        </button>
      ))}
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={from} min={minFrom} max={to}
          onChange={(e) => e.target.value && onChange(minFrom && e.target.value < minFrom ? minFrom : e.target.value, to)}
          aria-label={tr("Dari tarikh")} />
        <span className="text-xs text-muted-fg">–</span>
        <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={to} min={from}
          onChange={(e) => e.target.value && onChange(from, e.target.value)} aria-label={tr("Hingga tarikh")} />
      </span>
      {note && (
        <span className={`text-[11px] ${minFrom && from < minFrom ? "font-semibold text-amber-700" : "text-muted-fg"}`}>{note}</span>
      )}
      {snapBefore && from < snapBefore && !snapCreativeRange(from, to, snapBefore).snapped && (
        <span className="text-[11px] font-semibold text-sky-800">{tr("Sebelum {d}: data kreatif ikut bulan penuh", { d: fmtDate(snapBefore) })}</span>
      )}
      {extra && <span className="ml-auto flex min-w-0 max-w-full justify-end">{extra}</span>}
    </div>
  );
}

/* ── Time-of-day window (MYT), kept in the URL (?wf=HH:MM&wt=HH:MM&ws=1) ── */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minsOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const p2 = (n: number) => String(n).padStart(2, "0");
const wallOf = (w: string) => Date.parse(`${w.replace(" ", "T").slice(0, 19)}Z`);

/** A clock window on every day of the range. to ≤ from = runs past midnight. */
export type TimeWin = { on: boolean; from: string; to: string; started: boolean };
export const NO_WIN: TimeWin = { on: false, from: "", to: "", started: false };

export function useWindow() {
  const router = useRouter();
  const params = useSearchParams();
  const wf = params.get("wf"), wt = params.get("wt");
  const on = !!wf && HHMM.test(wf) && !!wt && (HHMM.test(wt) || wt === "24:00") && wt !== wf;
  const win: TimeWin = on ? { on, from: wf!, to: wt!, started: params.get("ws") === "1" } : NO_WIN;
  const setWin = useCallback((f: string | null, to: string | null, started = false) => {
    const q = new URLSearchParams(params.toString());
    q.delete("wf"); q.delete("wt"); q.delete("ws");
    if (f && to) {
      q.set("wf", f); q.set("wt", to);
      if (started) q.set("ws", "1");
    }
    router.replace(`/brand?${q.toString()}`, { scroll: false });
  }, [params, router]);
  return { win, setWin };
}

/**
 * Does a LIVE (wall-clock MYT start / end; end null = still on air → now) fall in the window?
 * Overlap: start < window end and end > window start. win.started: it must START inside the
 * window. The window is tried on the LIVE's start date and the days either side, so a LIVE
 * that crosses midnight still counts (it stays on its MYT start date).
 */
export function inWindow(win: TimeWin, start: string | null | undefined, end: string | null | undefined, overlapOnly = false): boolean {
  if (!win.on) return true;
  if (!start) return false;
  const s = wallOf(start);
  if (!Number.isFinite(s)) return false;
  const e = end ? wallOf(end) : Date.now() + 8 * 3600_000;
  const f = minsOf(win.from), t0 = minsOf(win.to);
  const t = t0 <= f ? t0 + 1440 : t0;
  const day0 = Date.parse(`${start.slice(0, 10)}T00:00:00Z`);
  for (const k of [-1, 0, 1]) {
    const ws = day0 + (k * 1440 + f) * 60_000, we = day0 + (k * 1440 + t) * 60_000;
    if (win.started && !overlapOnly ? s >= ws && s < we : s < we && e > ws) return true;
  }
  return false;
}

/** A block of the day (date + minute of day + length in minutes) overlapping the window. */
export function spanInWindow(win: TimeWin, date: string, startMin: number, lenMin: number) {
  if (!win.on) return true;
  const s = Date.parse(`${date.slice(0, 10)}T00:00:00Z`) + startMin * 60_000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  return inWindow(win, iso(s), iso(s + lenMin * 60_000), true);
}
/** An hour row ("YYYY-MM-DDTHH…", hourly GMV Max) overlapping the window. */
export const hourInWindow = (win: TimeWin, hour: string) =>
  spanInWindow(win, hour.slice(0, 10), Number(hour.slice(11, 13)) * 60, 60);

/** "2:00 PTG" / "2:00 PM". */
export function clock12(hhmm: string, en: boolean) {
  const m = minsOf(hhmm) % 1440, h = Math.floor(m / 60);
  const suf = en ? (h < 12 ? "AM" : "PM") : h === 0 ? "MLM" : h < 12 ? "PG" : h < 19 ? "PTG" : "MLM";
  return { time: `${h % 12 || 12}:${p2(m % 60)}`, suf };
}
/** "12:00–2:00 PTG" (one suffix when both ends share it). */
export function winLabel(win: TimeWin, en: boolean) {
  const a = clock12(win.from, en), b = clock12(win.to, en);
  return a.suf === b.suf ? `${a.time}–${b.time} ${b.suf}` : `${a.time} ${a.suf}–${b.time} ${b.suf}`;
}

type Ap = "AM" | "PM";
/** "17:30" → { text "5:30", PM }; "08:00" → { "8", AM }; "00:00" / "24:00" → { "12", AM }. */
function to12(hhmm: string): { text: string; ap: Ap } {
  const m = minsOf(hhmm) % 1440, h = Math.floor(m / 60), mm = m % 60;
  return { text: mm ? `${h % 12 || 12}:${p2(mm)}` : String(h % 12 || 12), ap: h < 12 ? "AM" : "PM" };
}
/**
 * Typed time + AM/PM → "HH:MM", or null when it isn't a time. Takes "5", "5:30" or "5.30";
 * 13–23 and 0 are read as 24-hour (AM/PM ignored). On the Hingga side 12 AM is the end of the
 * day ("24:00"). "" → "" (empty field).
 */
function from12(text: string, ap: Ap, end: boolean): string | null {
  if (!text.trim()) return "";
  const m = /^\s*(\d{1,2})(?:\s*[:.]\s*(\d{2}))?\s*$/.exec(text);
  if (!m) return null;
  const h = Number(m[1]), mm = m[2] == null ? 0 : Number(m[2]);
  if (h > 23 || mm > 59) return null;
  const h24 = h >= 13 || h === 0 ? h : (h % 12) + (ap === "PM" ? 12 : 0);
  if (end && h24 === 0 && mm === 0) return "24:00";
  return `${p2(h24)}:${p2(mm)}`;
}

/** Dari / Hingga (type the hour, pick AM/PM; MYT) + Sepanjang hari + "started in window only". */
export function WindowBar() {
  const t = useT();
  const en = useLang() === "en";
  const { win, setWin } = useWindow();
  // Drafts: what is typed. The filter applies once both sides are valid times.
  const [f, setF] = useState({ text: "", ap: "AM" as Ap });
  const [to, setTo] = useState({ text: "", ap: "AM" as Ap });
  const [bad, setBad] = useState<"" | "from" | "to">("");
  const keepDrafts = useRef(false); // we just turned the filter off because one side was emptied
  useEffect(() => {
    if (keepDrafts.current) { keepDrafts.current = false; return; }
    setF(win.on ? to12(win.from) : { text: "", ap: "AM" });
    setTo(win.on ? to12(win.to) : { text: "", ap: "AM" });
    setBad("");
  }, [win.on, win.from, win.to]);
  const apply = (nf: { text: string; ap: Ap }, nt: { text: string; ap: Ap }) => {
    const a = from12(nf.text, nf.ap, false), b = from12(nt.text, nt.ap, true);
    if (a === null) return setBad("from");
    if (b === null) return setBad("to");
    if (a && b && a === b) return setBad("to");
    setBad("");
    if (!a && !b) { if (win.on) setWin(null, null); return; } // both cleared → whole day
    if (!a || !b) { if (win.on) { keepDrafts.current = true; setWin(null, null); } return; } // one side empty → whole day until it is filled
    if (!win.on || a !== win.from || b !== win.to) setWin(a, b, win.started);
  };
  const half = f.text.trim() !== "" ? to.text.trim() === "" : to.text.trim() !== "";
  const field = (label: string, side: "from" | "to") => {
    const v = side === "from" ? f : to, set = side === "from" ? setF : setTo;
    const both = (nv: typeof v) => (side === "from" ? apply(nv, to) : apply(f, nv));
    return (
      <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
        <label htmlFor={`win-${side}`}>{label}</label>
        <input id={`win-${side}`} inputMode="decimal" autoComplete="off" placeholder="—" value={v.text}
          aria-invalid={bad === side}
          className={`input min-h-[40px] !w-16 !py-1.5 text-center text-xs ${bad === side ? "!border-red-500 !ring-red-200" : ""}`}
          onChange={(e) => { set({ ...v, text: e.target.value }); if (bad === side) setBad(""); }}
          onBlur={() => both(v)}
          onKeyDown={(e) => { if (e.key === "Enter") both(v); }} />
        <select className="input min-h-[40px] !w-auto !py-1.5 text-xs" value={v.ap} aria-label={`${label} AM/PM`}
          onChange={(e) => { const nv = { ...v, ap: e.target.value as Ap }; set(nv); both(nv); }}>
          <option value="AM">AM</option>
          <option value="PM">PM</option>
        </select>
      </div>
    );
  };
  return (
    <div className="glass flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2.5">
      <Clock className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <button onClick={() => setWin(null, null)} aria-pressed={!win.on}
        className={`min-h-[40px] cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors duration-200 ${
          !win.on ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
        {t("Sepanjang hari")}
      </button>
      {field(t("Dari"), "from")}
      {field(t("Hingga"), "to")}
      <label className={`flex items-center gap-1.5 text-xs text-ink ${win.on ? "" : "opacity-50"}`}>
        <input type="checkbox" checked={win.started} disabled={!win.on} onChange={(e) => setWin(win.from, win.to, e.target.checked)} />
        {t("Mula dalam slot sahaja")}
      </label>
      {bad ? (
        <p className="basis-full text-xs font-semibold text-red-600" role="alert">
          {bad === "to" && from12(f.text, f.ap, false) === from12(to.text, to.ap, true)
            ? t("Masa Hingga mesti lain daripada Dari.")
            : t("Masa tidak sah — tulis jam seperti 5 atau 5:30, kemudian pilih AM / PM.")}
        </p>
      ) : !win.on && half ? (
        <p className="basis-full text-xs text-muted-fg">{t("Isi kedua-dua Dari dan Hingga untuk tapis ikut masa.")}</p>
      ) : null}
      {win.on && (
        <p className="basis-full text-xs text-muted-fg">
          <b className="text-ink">{winLabel(win, en)}</b> · {win.started
            ? t("Hanya LIVE yang bermula dalam slot; angka ialah jumlah penuh setiap sesi LIVE itu.")
            : t("Angka ialah jumlah penuh setiap sesi LIVE yang bertindih dengan slot")}
        </p>
      )}
    </div>
  );
}

/* ── Fetching ───────────────────────────────────────────────────── */

/**
 * Escape closes only the top-most open dialog. Each dialog joins a stack when it opens (mount order = open order, so a
 * modal opened from a drawer is above it); on Escape only the top one reacts — and does nothing while it is busy or a
 * SweetAlert is open, so the dialog underneath never closes by mistake.
 */
const escStack: number[] = [];
let escSeq = 0;
export function useEscClose(onClose: () => void, blocked = false, active = true) {
  const fn = useRef(onClose);
  fn.current = onClose;
  const blk = useRef(blocked);
  blk.current = blocked;
  useEffect(() => {
    if (!active) return;
    const id = ++escSeq;
    escStack.push(id);
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || escStack[escStack.length - 1] !== id) return;
      if (blk.current || document.querySelector(".swal2-container")) return;
      fn.current();
    };
    window.addEventListener("keydown", k);
    return () => {
      window.removeEventListener("keydown", k);
      const i = escStack.indexOf(id);
      if (i >= 0) escStack.splice(i, 1);
    };
  }, [active]);
}

/**
 * Page-level response cache for useJson (stale-while-revalidate): going back to a tab shows its last
 * data at once while a fresh read runs. Brand switch, logout and language change are full page
 * loads, so it never carries one brand's data to another. Same URL asked twice at once → one request;
 * an answer under JSON_FRESH_MS old (a prefetch, a quick remount) is used without asking again.
 */
const JSON_CACHE = new Map<string, { d: unknown; at: number }>();
const JSON_CACHE_MAX = 40;
const JSON_FRESH_MS = 5_000;
function keep(url: string, d: unknown) {
  JSON_CACHE.delete(url);
  JSON_CACHE.set(url, { d, at: Date.now() });
  if (JSON_CACHE.size > JSON_CACHE_MAX) JSON_CACHE.delete(JSON_CACHE.keys().next().value as string);
}
/**
 * Ad blockers: EasyList and AdGuard Base (so uBlock Origin, AdBlock, AdBlock Plus, Brave Shields) carry
 * `?advertiser_id=$domain=~ads.pinterest.com`: any URL whose query STARTS with advertiser_id is dropped in
 * the browser ("Failed to fetch"; it never reaches the server — owner's LIVE-card Kawal iklan, 22-12-2026).
 * Our URLs never put it first; this guard keeps one that slips through (useJson or a direct fetch()) off
 * the wire by moving the pair behind the other parameters. Checked against EasyList, EasyPrivacy, uBO,
 * uBO Privacy, AdGuard Base/Tracking and Peter Lowe: no other path or parameter name of ours is blocked.
 */
export function adblockSafe(url: string): string {
  const m = /\?advertiser_id=([^&#]*)(&[^#]*)?(#.*)?$/.exec(url);
  if (!m) return url;
  return `${url.slice(0, m.index)}?${m[2] ? m[2].slice(1) : "ctx=1"}&advertiser_id=${m[1]}${m[3] ?? ""}`;
}
if (typeof window !== "undefined" && !(window as unknown as { __nlAdSafe?: boolean }).__nlAdSafe) {
  (window as unknown as { __nlAdSafe?: boolean }).__nlAdSafe = true;
  const orig = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    orig(typeof input === "string" ? adblockSafe(input) : input instanceof URL ? new URL(adblockSafe(input.href)) : input, init)) as typeof fetch;
}

/** A read the network dropped (connection blip, a request the browser blocked) — after the retries. */
class NetError extends Error {}
/** The raw browser texts for a dropped request (Chrome, Firefox, Safari). */
export const isNetText = (s: string) => /^(Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed|The network connection was lost\.?|Network request failed)$/i.test(s.trim());
const NET_RETRY_MS = [600, 1800];
/** GET with 2 quiet retries on a network failure (never on an HTTP error: the server answered). */
async function fetchRetry(url: string): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      return await fetch(url, { cache: "no-store" });
    } catch (e) {
      if (i >= NET_RETRY_MS.length) throw new NetError(e instanceof Error ? e.message : String(e));
      await new Promise((r) => setTimeout(r, NET_RETRY_MS[i]));
    }
  }
}

const IN_FLIGHT = new Map<string, Promise<{ ok: boolean; d: any }>>();
function getJson(url: string, fresh: boolean): Promise<{ ok: boolean; d: any }> {
  const cur = IN_FLIGHT.get(url);
  if (cur && !fresh) return cur;
  const p = fetchRetry(url)
    .then(async (res) => ({ ok: res.ok, d: await res.json().catch(() => ({})) }))
    .finally(() => { if (IN_FLIGHT.get(url) === p) IN_FLIGHT.delete(url); });
  IN_FLIGHT.set(url, p);
  return p;
}

/** Start a read before its tab's code has loaded (the tab's useJson then joins the same request). */
export function prefetchJson(url: string) {
  const hit = JSON_CACHE.get(url);
  if ((hit && Date.now() - hit.at < JSON_FRESH_MS) || IN_FLIGHT.has(url)) return;
  void getJson(url, false).then(({ ok, d }) => { if (ok) keep(url, d); }).catch(() => null);
}

export function useJson<T>(url: string | null) {
  const t = useT();
  const tx = useText();
  const cached = url ? (JSON_CACHE.get(url)?.d as T | undefined) : undefined;
  const [data, setData] = useState<T | null>(cached ?? null);
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState("");
  // Only the newest request may write state: an older, slower response must never overwrite a newer one.
  const seq = useRef(0);
  const run = useCallback(async (fresh: boolean) => {
    if (!url) return;
    const my = ++seq.current;
    const hit = JSON_CACHE.get(url);
    const stale = hit?.d as T | undefined;
    if (stale !== undefined) setData(stale); // a new URL (filter change) shows its own last data, if any
    if (!fresh && hit && Date.now() - hit.at < JSON_FRESH_MS) {
      setLoading(false);
      setError("");
      return;
    }
    setLoading(stale === undefined || fresh);
    setError("");
    try {
      const { ok, d } = await getJson(url, fresh);
      if (my !== seq.current) return;
      if (!ok) throw new Error((typeof d.error === "string" ? tx(d.error) : d.error) || t("Gagal memuatkan data."));
      keep(url, d);
      setData(d);
    } catch (e: any) {
      if (my === seq.current) setError(e instanceof NetError || isNetText(String(e?.message ?? ""))
        ? t("Sambungan terputus, atau penyekat iklan pelayar menyekat permintaan ini. Cuba lagi.")
        : e?.message || t("Gagal memuatkan data."));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [url, t, tx]);
  useEffect(() => { void run(false); }, [run]);
  // reload() = after a change or "Muat semula": always a new request, spinner shown.
  const reload = useCallback(() => run(true), [run]);
  return { data, loading, error, reload };
}

/* ── Status blocks ──────────────────────────────────────────────── */

export function Loading() {
  return (
    <div className="flex items-center gap-2 py-10 text-muted-fg">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading…
    </div>
  );
}
export function ErrorBox({ text, retry }: { text: string; retry: () => void }) {
  const t = useT();
  return (
    <div className="flex items-center gap-3 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">
      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="flex-1">{isNetText(text) ? t("Sambungan terputus, atau penyekat iklan pelayar menyekat permintaan ini. Cuba lagi.") : text}</span>
      <button className="btn-ghost !py-1" onClick={retry}>{t("Cuba lagi")}</button>
    </div>
  );
}
export function NotConnected({ goTab }: { goTab: (k: string) => void; pending?: boolean }) {
  const t = useT();
  return (
    <div className="glass rounded-2xl p-8 text-center">
      <Plug className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
      <p className="font-semibold text-ink">{t("Sambung TikTok Shop (Seller Center) dahulu")}</p>
      <p className="mx-auto mb-4 max-w-md text-sm text-muted-fg">
        {t("Data LIVE, jualan, produk & video datang terus dari kedai TikTok anda. GMV Max ialah pilihan — ia menambah Spend & ROAS iklan.")}
      </p>
      <button className="btn" onClick={() => goTab("sambungan")}>
        <Link2 className="h-4 w-4" aria-hidden="true" />{t("Sambung TikTok Shop")}
      </button>
    </div>
  );
}
/** Set by a parent that already shows the "Spend & ROAS" hint, so nested shop sections don't repeat it. */
export const HintShown = createContext(false);

/** The one small, non-blocking hint while GMV Max is not connected (shop data is shown regardless). */
export function AdsHint({ goTab, linked: linkedProp }: { goTab?: (k: string) => void; linked?: boolean | AdsLink }) {
  const t = useT();
  const shown = useContext(HintShown);
  const ctx = useContext(AdsLinked);
  if (shown) return null;
  const s: AdsLink = linkedProp === undefined ? ctx : typeof linkedProp === "boolean" ? { linked: linkedProp } : linkedProp;
  const noRate = s.linked ? s.no_rate ?? [] : [];
  return (
    <p className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line bg-white/60 px-4 py-2 text-sm text-muted-fg">
      <Info className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1 basis-[15rem]">
        {!s.linked
          ? t("Spend & ROAS keluar selepas GMV Max disambung.")
          : s.picked
            ? t("Akaun iklan sudah dipilih tetapi belum ada kempen GMV Max — spend & ROAS akan keluar bila kempen mula berjalan.")
            : t("GMV Max sudah disambung — pilih akaun iklan & kedai di tab Sambungan; spend & ROAS keluar selepas data iklan dikemas kini.")}
        {noRate.length > 0 && <>{" "}{t("Akaun {c} perlukan kadar tukaran di Profil → Tukaran Mata Wang.", { c: noRate.join(", ") })}</>}
      </span>
      {noRate.length > 0 && (
        <a href="/profile#currency" className="btn-ghost !px-3 !py-1 text-xs">{t("Profil")}</a>
      )}
      {goTab && !s.picked && (
        <button className="btn-ghost ml-auto !px-3 !py-1 text-xs" onClick={() => goTab("sambungan")}>
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Sambungan")}
        </button>
      )}
    </p>
  );
}

/** A tab that is GMV Max data only (campaigns, TTAM, creative status…), while the shop is connected. */
export function AdsOnly({ goTab, linked }: { goTab: (k: string) => void; linked?: boolean }) {
  const t = useT();
  return (
    <div className="glass rounded-2xl p-8 text-center">
      <Plug className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
      <p className="font-semibold text-ink">{linked ? t("Tersedia selepas akaun iklan GMV Max dipilih & dikemas kini") : t("Tersedia selepas GMV Max disambung")}</p>
      <p className="mb-4 text-sm text-muted-fg">
        {t("Tab ini ialah data iklan GMV Max (kempen, spend, ROAS). Data TikTok Shop anda ada di tab LIVE, Sales, Produk & Kreatif dan Overall.")}
      </p>
      <button className="btn" onClick={() => goTab("sambungan")}>
        <Link2 className="h-4 w-4" aria-hidden="true" />{linked ? t("Pilih akaun iklan") : t("Sambung GMV Max")}
      </button>
    </div>
  );
}

export function SyncStamp({ c }: { c: Connection | null }) {
  const t = useT();
  if (!c) return null;
  const at = c.last_sync_at;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-fg">
      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
      {t("Data TikTok dikemas kini {at}", { at: at ? `${at.slice(11, 16)} (${fmtDate(at.slice(0, 10))})` : "—" })}
      {c.last_sync_ok === false && <span className="ml-1 text-danger">{t("· kemas kini terakhir ada ralat")}</span>}
    </span>
  );
}

/**
 * History back-fill progress + "Data bermula DD-MM-YYYY". Returns
 * `blocked` when the whole range is before the first synced day, so the tab
 * shows the notice instead of zeros.
 */
/** Which table a page reads, for its "Data bermula" (none = the campaign table). */
export type DataSrc = "creative" | "hourly" | "status";
/** First day a page holds: its own table's when it has rows, else the campaign table's. */
export const dataFromOf = (base: Base | null | undefined, src?: DataSrc) =>
  (src ? base?.data_from_by?.[src] : null) ?? base?.data_from ?? null;
export function rangeState(base: Base | null, from: string, to: string, src?: DataSrc) {
  const dataFrom = dataFromOf(base, src);
  const real = !!base?.connection && !base.connection.demo;
  // A real connection with no ad account ticked (or none found) has nothing to sync.
  const noLinks = real && (base!.connection!.links_selected ?? 0) === 0 && (base!.connection!.links_ttam ?? 0) === 0;
  const backfilling = real && !noLinks && base!.connection!.history_status !== "done";
  return { dataFrom, backfilling, noLinks, blocked: !!dataFrom && to < dataFrom, partial: !!dataFrom && from < dataFrom && to >= dataFrom };
}
export function RangeNotes({ base, from, to, src }: { base: Base | null; from: string; to: string; src?: DataSrc }) {
  const t = useT();
  const s = rangeState(base, from, to, src);
  // The page-wide progress banner (Sambungan bars) replaces the generic note once it has numbers.
  const syncKnown = !!useSyncProgress()?.data;
  return (
    <>
      {s.noLinks && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {(base?.connection?.links_total ?? 0) === 0
            ? t("Akaun TikTok yang disambung tiada akaun iklan GMV Max — tiada data untuk ditarik. Semak tab Sambungan.")
            : t("Tiada akaun iklan dipilih — tandakan akaun iklan & kedai anda di tab Sambungan.")}
        </p>
      )}
      {s.backfilling && !syncKnown && (
        <p className="flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          {t("Sedang tarik sejarah data… (90 hari terakhir, sedikit demi sedikit setiap ~10 minit)")}
        </p>
      )}
      {(s.blocked || s.partial) && s.dataFrom && (
        <p className="flex items-center gap-2 rounded-xl border border-line bg-white/70 px-4 py-2 text-sm text-ink">
          <History className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          {s.partial
            ? t("Data bermula {d} — hari sebelum itu tiada data TikTok.", { d: fmtDate(s.dataFrom) })
            : t("Data bermula {d}.", { d: fmtDate(s.dataFrom) })}
        </p>
      )}
    </>
  );
}

/**
 * The frame every v2 tab sits in: loading / error / not connected /
 * range-before-data, then the tab body.
 */
export function Frame<T extends Base>({
  res, from, to, goTab, children, shop, src,
}: {
  res: { data: T | null; loading: boolean; error: string; reload: () => void };
  from: string; to: string; goTab: (k: string) => void; children: (d: T) => ReactNode;
  /** Shop-data version of the tab when GMV Max is not connected but TikTok Shop is; none = an ads-only tab. */
  shop?: (d: T) => ReactNode;
  /** The table this tab reads, for "Data bermula" (none = campaigns). */
  src?: DataSrc;
}) {
  const t = useT();
  const { data, loading, error, reload } = res;
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (shopMode(data))
    return (
      <div className="space-y-4">
        {shop && <AdsHint goTab={goTab} linked={adsLink(data)} />}
        <HintShown.Provider value={true}>{shop ? shop(data!) : <AdsOnly goTab={goTab} linked={!!data?.connection} />}</HintShown.Provider>
      </div>
    );
  if (!data?.connection) return <NotConnected goTab={goTab} pending={!data?.configured && !data?.demo_allowed} />;
  const s = rangeState(data, from, to, src);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SyncStamp c={data.connection} />
        {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-fg" aria-label={t("Memuatkan")} />}
      </div>
      <RangeNotes base={data} from={from} to={to} src={src} />
      <FxNote fx={data.fx} />
      <CutWarn data={data as CutData} />
      <Approx.Provider value={fxTip(data.fx, t)}>{s.blocked ? null : children(data)}</Approx.Provider>
    </div>
  );
}

const fxRates = (fx: NonNullable<Base["fx"]>) =>
  fx.converted.map((c) => `1 MYR = ${fmtNum(c.per_myr)} ${c.currency}`).join(", ");
function fxTip(fx: Base["fx"], t: ReturnType<typeof useT>): string | null {
  if (!fx?.in_range || !fx.converted.length) return null;
  return t("Termasuk akaun iklan yang ditukar ke RM pada kadar tetap ({rates})", { rates: fxRates(fx) });
}

export type CutData = { rows?: unknown[] | null; rows_all?: number | null } | null | undefined;
/**
 * Guard for a capped list no brand reaches today (card, hourly, creators, account videos): when the server says
 * the list was cut (rows_all > rows), say so, because this page's figures are then sums of the listed rows only.
 */
export function CutWarn({ data }: { data: CutData }) {
  const t = useT();
  const shown = data?.rows?.length ?? 0, all = Number(data?.rows_all ?? 0);
  if (!data || all <= shown) return null;
  return (
    <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900" role="note">
      {t("Senarai dipotong: {a} baris teratas daripada {b}. Angka di halaman ini hanya untuk baris yang dipaparkan — pilih julat tarikh yang lebih pendek.", { a: fmtNum(shown), b: fmtNum(all) })}
    </p>
  );
}

/** Converted / not-counted ad accounts in another currency (Profile → Tukaran Mata Wang). */
export function FxNote({ fx }: { fx: Base["fx"] }) {
  const t = useT();
  if (!fx) return null;
  const conv = fx.in_range && fx.converted.length > 0;
  if (!conv && !fx.missing.length) return null;
  return (
    <div className="space-y-1.5 text-xs">
      {conv && (
        <p className="rounded-lg bg-sky-50 px-3 py-2 text-sky-900">
          {t("≈ Angka iklan dalam RM termasuk akaun bermata wang lain yang ditukar pada kadar tetap: {rates}.", { rates: fxRates(fx) })}{" "}
          <a href="/profile#currency" className="touch-link font-semibold underline">{t("Ubah di Profil → Tukaran Mata Wang")}</a>
        </p>
      )}
      {fx.missing.map((cur) => (
        <p key={cur} className="rounded-lg bg-danger/10 px-3 py-2 font-semibold text-danger">
          {t("Akaun iklan {cur} tidak dikira.", { cur })}{" "}
          <a href="/profile#currency" className="underline">{t("Tetapkan kadar untuk {cur} di Profil → Tukaran Mata Wang", { cur })}</a>
        </p>
      ))}
    </div>
  );
}

/* ── Numbers ────────────────────────────────────────────────────── */

export const roas = (gmv: number, spend: number) => (spend > 0 ? gmv / spend : 0);
export const fmtRoas = (n: number | null | undefined) => (n ? Number(n).toFixed(2) : "0");
export const sum = <T,>(rows: T[], f: (r: T) => number | null | undefined) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0);

/* ── KPI cards with "vs tempoh sebelum" ─────────────────────────── */

export function Kpi({
  Icon, label, value, cur, prev, neutral, sub,
}: {
  Icon: any; label: string; value: string; cur?: number; prev?: number; neutral?: boolean; sub?: string;
}) {
  const t = useT();
  const approx = useContext(Approx);
  if (approx && value.startsWith("RM")) value = `≈ ${value}`;
  let delta: ReactNode = null;
  if (cur !== undefined && prev !== undefined) {
    if (prev > 0) {
      const pct = ((cur - prev) / prev) * 100;
      const up = pct >= 0;
      const tone = neutral || Math.abs(pct) < 0.05 ? "text-muted-fg" : up ? "text-emerald-700" : "text-red-700";
      delta = (
        <span className={`text-xs font-semibold tabular-nums ${tone}`} title={t("Berbanding tempoh sebelum yang sama panjang")}>
          {up ? "▲" : "▼"} {Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}% <span className="font-normal text-muted-fg">{t("vs tempoh sebelum")}</span>
        </span>
      );
    } else {
      delta = <span className="text-xs text-muted-fg">{t("tiada data tempoh sebelum")}</span>;
    }
  }
  return (
    <div className="glass min-w-0 rounded-2xl p-4">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-fg">
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words lg:truncate">{label}</span>
      </p>
      <p className="mt-1 break-words text-lg font-extrabold tabular-nums text-ink xl:text-xl" title={approx && value.startsWith("≈") ? approx : undefined}>{value}</p>
      {sub && <p className="text-xs text-muted-fg">{sub}</p>}
      {delta && <p className="mt-0.5">{delta}</p>}
    </div>
  );
}

/** Spend / GMV / ROAS / Orders with deltas — the standard KPI row. */
export function KpiRow({
  spend, gmv, orders, prev, extra = [], icons, noAds,
}: {
  spend: number; gmv: number; orders: number; prev?: Prev | null;
  extra?: { Icon: any; label: string; value: string; sub?: string }[];
  icons: { spend: any; gmv: any; roas: any; orders: any };
  /** Shop data only (no GMV Max): Spend and ROAS are not shown. */
  noAds?: boolean;
}) {
  const pr = prev ? roas(prev.gmv, prev.spend) : undefined;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {extra.map((e) => <Kpi key={e.label} {...e} />)}
      {!noAds && <Kpi Icon={icons.spend} label="Spend" value={fmtRM(spend)} cur={spend} prev={prev?.spend} neutral />}
      <Kpi Icon={icons.gmv} label="GMV" value={fmtRM(gmv)} cur={gmv} prev={prev?.gmv} />
      {!noAds && <Kpi Icon={icons.roas} label="ROAS" value={fmtRoas(roas(gmv, spend))} cur={roas(gmv, spend)} prev={pr} />}
      <Kpi Icon={icons.orders} label="Orders" value={fmtNum(orders)} cur={orders} prev={prev?.orders} />
    </div>
  );
}

/* ── Table: sortable, totals row, CSV export, own scroll container ─ */

export type Col<T> = {
  key: string;
  label: string;
  get: (r: T) => string | number | null | undefined;
  render?: (r: T) => ReactNode;
  /** "dur" = get() returns seconds, shown "16j 44m" (same as the Reporting Sheet); CSV gets decimal hours. */
  /** "no" = running row number (1, 2, 3…) in the shown order. */
  fmt?: "rm" | "num" | "roas" | "text" | "date" | "dec" | "dur" | "no";
  right?: boolean;
  /** true = sum of get(); a function = custom footer value (e.g. ROAS). */
  total?: boolean | ((rows: T[]) => string | number | null);
  className?: string;
  /** Header tooltip (what the column counts). */
  hint?: string;
  /** false = shown on screen only, left out of the CSV (e.g. a play tile). */
  csv?: false;
};

function show(v: unknown, fmt?: Col<unknown>["fmt"], lang: Lang = "bm"): string {
  if (v === null || v === undefined || v === "") return "—";
  switch (fmt) {
    case "rm": return fmtRM(Number(v));
    case "num": return fmtNum(Number(v));
    case "roas": return fmtRoas(Number(v));
    case "dec": return Number(v).toFixed(2);
    case "dur": { const m = Math.round(Math.max(0, Number(v)) / 60); return `${Math.floor(m / 60)}${lang === "en" ? "h" : "j"} ${String(m % 60).padStart(2, "0")}m`; }
    case "date": return fmtDate(String(v));
    default: return String(v);
  }
}

export function downloadCsv(name: string, head: string[], lines: (string | number | null | undefined)[][]) {
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const body = [head.map(esc).join(","), ...lines.map((l) => l.map(esc).join(","))].join("\r\n");
  const blob = new Blob(["﻿" + body], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function DataTable<T>({
  title, subtitle, rows, cols: colsIn, csvName, minWidth = 760, empty: emptyProp,
  defaultSort, rowKey, rowClass, dropEmpty, totals, csvNote,
}: {
  title?: string; subtitle?: ReactNode; rows: T[]; cols: Col<T>[]; csvName?: string; minWidth?: number;
  empty?: string; defaultSort?: { key: string; dir: 1 | -1 }; rowKey?: (r: T, i: number) => string;
  rowClass?: (r: T) => string;
  /** Column keys to leave out when no row has a value (the source can't supply it for this brand). */
  dropEmpty?: string[];
  /**
   * Footer values by column key, from the server's totals over ALL rows of the range. Use when the
   * list is capped (or may be): a column listed here shows this value instead of the sum of the rows.
   */
  totals?: Partial<Record<string, number | null>>;
  /** A last line for the CSV when the list is cut ("500 teratas daripada N"); `true` = the subtitle, when it is text. */
  csvNote?: string | true;
}) {
  const cols = useMemo(
    () => (dropEmpty?.length && rows.length ? colsIn.filter((c) => !dropEmpty.includes(c.key) || rows.some((r) => c.get(r) != null)) : colsIn),
    [colsIn, rows, dropEmpty]);
  const t = useT();
  const lang = useLang();
  const empty = emptyProp === undefined ? t("Tiada data dalam julat tarikh ini.") : emptyProp;
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(defaultSort ?? null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = cols.find((c) => c.key === sort.key);
    if (!col) return rows;
    return [...rows].sort((a, b) => {
      const x = col.get(a), y = col.get(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [rows, cols, sort]);
  const hasTotals = cols.some((c) => c.total) && (rows.length > 1 || (!!totals && rows.length > 0));
  const toggle = (k: string) =>
    setSort((s) => (s && s.key === k ? (s.dir === -1 ? { key: k, dir: 1 } : null) : { key: k, dir: -1 }));

  function exportCsv() {
    const out = cols.filter((c) => c.csv !== false);
    const note = csvNote === true ? (typeof subtitle === "string" ? subtitle : "") : csvNote ?? "";
    const lines: (string | number | null | undefined)[][] = sorted.map((r, i) => out.map((c) => {
      if (c.fmt === "no") return i + 1;
      const v = c.get(r);
      if (typeof v === "number" && c.fmt === "dur") return Math.round(v / 36) / 100; // seconds → hours, 2dp
      if (typeof v === "string" && c.fmt === "date") return fmtDate(v); // DD-MM-YYYY, as on screen
      return typeof v === "number" ? (c.fmt === "num" ? Math.round(v) : Math.round(v * 100) / 100) : v ?? "";
    }));
    downloadCsv(csvName || "brand.csv", out.map((c) => c.label), note ? [...lines, [], [note]] : lines);
  }

  return (
    <div className="glass min-w-0 overflow-hidden rounded-2xl">
      {(title || csvName) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            {title && <p className="text-sm font-bold text-ink">{title}</p>}
            {subtitle && <p className="text-xs text-muted-fg">{subtitle}</p>}
          </div>
          {csvName && (
            <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={exportCsv} disabled={rows.length === 0}>
              <Download className="h-3.5 w-3.5" aria-hidden="true" />Export CSV
            </button>
          )}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm" style={{ minWidth }}>
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted-fg">
            <tr>
              {cols.map((c) => {
                const on = sort?.key === c.key;
                return (
                  <th key={c.key} className={`whitespace-nowrap px-3 py-2.5 font-semibold ${c.right ? "text-right" : ""}`}
                    aria-sort={on ? (sort!.dir === 1 ? "ascending" : "descending") : "none"}>
                    <button onClick={() => toggle(c.key)} title={c.hint}
                      className={`inline-flex cursor-pointer items-center gap-1 uppercase tracking-wide hover:text-ink ${on ? "text-ink" : ""} ${c.right ? "flex-row-reverse" : ""}`}>
                      {c.label}
                      <ChevronDown aria-hidden="true"
                        className={`h-3 w-3 shrink-0 transition-transform ${on ? (sort!.dir === 1 ? "rotate-180" : "") : "opacity-25"}`} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr><td colSpan={cols.length} className="px-4 py-8 text-center text-muted-fg">{empty}</td></tr>
            ) : sorted.map((r, i) => (
              <tr key={rowKey ? rowKey(r, i) : i} className={`border-b border-line/60 last:border-0 hover:bg-primary/[0.03] ${rowClass?.(r) ?? ""}`}>
                {cols.map((c) => (
                  <td key={c.key} className={`px-3 py-2 ${c.right ? "text-right tabular-nums" : ""} ${c.className ?? ""}`}>
                    {c.fmt === "no" ? i + 1 : c.render ? c.render(r) : show(c.get(r), c.fmt, lang)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {hasTotals && (
            <tfoot className="border-t-2 border-line bg-white/50 font-bold text-ink">
              <tr>
                {cols.map((c, i) => {
                  let v: unknown = null;
                  if (c.total && totals && c.key in totals) v = totals[c.key] ?? null;
                  else if (typeof c.total === "function") v = c.total(sorted);
                  // A column with no value in any row (e.g. Seller Center figures without a shop) totals "—", not 0.
                  else if (c.total) v = sorted.some((r) => c.get(r) != null) ? sum(sorted, (r) => Number(c.get(r) ?? 0)) : null;
                  return (
                    <td key={c.key} className={`px-3 py-2 ${c.right ? "text-right tabular-nums" : ""}`}>
                      {i === 0 && !c.total ? t("Jumlah") : c.total ? show(v, c.fmt, lang) : ""}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

/**
 * Rendered width of a chart box. Charts draw in real pixels (viewBox width = this width), so
 * their 12 px axis labels stay 12 px on a phone instead of shrinking with a scaled-down SVG.
 */
export function useWidth<T extends HTMLElement>(fallback: number): [(el: T | null) => void, number] {
  const [w, setW] = useState(fallback);
  const ro = useRef<ResizeObserver | null>(null);
  // A callback ref, not useRef + mount effect: chart boxes often mount only once their data has
  // loaded, after the component's first render — a mount-time effect would never see them.
  const ref = useCallback((el: T | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    const set = () => { if (el.clientWidth > 0) setW(Math.round(el.clientWidth)); };
    set();
    ro.current = new ResizeObserver(set);
    ro.current.observe(el);
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return [ref, w];
}
/** Every n-th x label so labels keep ≥ px apart. */
export const labelEvery = (n: number, plotW: number, px = 48) => Math.max(1, Math.ceil(n / 10), Math.ceil((n * px) / Math.max(1, plotW)));

/* ── Spend vs GMV chart (one RM axis; validated blue/rose pair) ──── */

export type Period = { key: string; label: string; spend: number; gmv: number; note?: string };

export function SpendGmvChart({ periods, title, gmvOnly }: { periods: Period[]; title: string; gmvOnly?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const [box, boxW] = useWidth<HTMLDivElement>(720);
  if (periods.length === 0) return null;
  const W = Math.max(200, boxW), H = 240, L = 56, R = 8, T = 12, B = 28;
  const max = Math.max(1, ...periods.map((p) => Math.max(p.spend, p.gmv)));
  const raw = max / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const pw = (W - L - R) / periods.length;
  const bw = Math.max(2, Math.min(22, (pw - 6) / 2 - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const bar = (x: number, v: number) => {
    const y0 = H - B, y1 = y(v), h = y0 - y1;
    if (h <= 0) return "";
    const r = Math.min(4, h, bw / 2);
    return `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z`;
  };
  const every = labelEvery(periods.length, W - L - R);
  const hp = hover != null ? periods[hover] : null;
  return (
    <div className="glass rounded-2xl p-4">
      <p className="mb-1 text-sm font-bold text-ink">{title}</p>
      <div className="relative" ref={box}>
        <div className="mb-2 flex gap-4 text-xs text-ink">
          {!gmvOnly && <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#2563eb" }} />Spend</span>}
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#e11d48" }} />GMV</span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth={1} />
              <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize={12} fill="#64748b">
                {t >= 1000 ? `${(t / 1000).toFixed(t % 1000 ? 1 : 0)}k` : Number.isInteger(t) ? t : t.toFixed(1)}
              </text>
            </g>
          ))}
          {periods.map((p, i) => {
            const cx = L + pw * i + pw / 2;
            return (
              <g key={p.key}>
                {hover === i && <rect x={L + pw * i} y={T} width={pw} height={H - T - B} fill="#0f172a" opacity={0.04} />}
                {!gmvOnly && <path d={bar(cx - bw - 1, p.spend)} fill="#2563eb" />}
                <path d={bar(gmvOnly ? cx - bw / 2 : cx + 1, p.gmv)} fill="#e11d48" />
                {i % every === 0 && <text x={cx} y={H - 9} textAnchor="middle" fontSize={12} fill="#64748b">{p.label}</text>}
                <rect x={L + pw * i} y={T} width={pw} height={H - T} fill="transparent"
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} />
              </g>
            );
          })}
        </svg>
        {hp && hover != null && (
          <div className="pointer-events-none absolute top-8 z-10 rounded-xl border border-line bg-white px-3 py-2 text-xs shadow-lift"
            style={{ left: `${Math.min(70, Math.max(0, ((L + pw * hover + pw / 2) / W) * 100 - 8))}%` }}>
            <p className="mb-1 font-bold text-ink">{hp.label}</p>
            {!gmvOnly && <p className="text-ink">Spend: <b>{fmtRM(hp.spend)}</b></p>}
            <p className="text-ink">GMV: <b>{fmtRM(hp.gmv)}</b>{gmvOnly && hp.note ? ` · ${hp.note}` : ""}</p>
            {!gmvOnly && <p className="text-ink">ROAS: <b>{fmtRoas(roas(hp.gmv, hp.spend))}</b>{hp.note ? ` · ${hp.note}` : ""}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

/** "12/12" style label for a YYYY-MM-DD day. */
export const dayLabel = (d: string) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;

/** Days in [from, to] oldest first — gives charts a bar for every day. */
export function daysIn(from: string, to: string, max = 400): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < max; d = addDays(d, 1)) out.push(d);
  return out;
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-xs text-muted-fg">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
