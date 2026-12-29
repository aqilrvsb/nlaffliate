"use client";

/**
 * IKLAN pages built like AdRate's Ads / GMV Max / Assets menus (layout and fields only; our own
 * wording and design). This file: the scope cascade (ScopeBar), the "next phase" placeholder and
 * Tasks & Logs. Every write still goes through lib/adsWrite.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Search, RefreshCw, Zap, Layers, Copy, History, Inbox, Package, X, Hourglass, ArrowRight, CalendarRange,
  ChevronLeft, ChevronRight, Info, Play, Ban, RotateCcw, Undo2, Loader2, Plug,
} from "lucide-react";
import { useLang, useT, useText } from "@/lib/lang";
import { Loading, ErrorBox, addDays, todayMY, useJson, useEscClose } from "./kit";
import { BeforeAfter, HistorySection } from "./tabsAds";
import { confirmDialog, toast } from "@/lib/swal";
import { OLD_RULES, RULE_PREFILL_KEY, RuleExecPanel, type RulePrefill } from "./gmvRules";
import { RECREATE_KEY, type Recreate } from "./adsCreatePage";

/* ── Date range button: one button, a two-month calendar (one month on phones), MYT dates ── */

const pad2 = (n: number) => String(n).padStart(2, "0");
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
/** "YYYY-MM" + n months. */
const addMonths = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
};
/** 6 weeks × 7 days of a month, weeks starting Monday; null = outside the month. */
function monthCells(ym: string): (string | null)[] {
  const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) - 1;
  const first = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const out: (string | null)[] = [];
  for (let i = 0; i < 42; i++) {
    const d = i - first + 1;
    out.push(d >= 1 && d <= days ? `${ym}-${pad2(d)}` : null);
  }
  while (out.length > 35 && out.slice(-7).every((x) => x == null)) out.splice(-7);
  return out;
}

/**
 * One "date range" button that opens a calendar: click the start day, then the end day. Two months side by
 * side on a wide screen, one on a phone. Dates are MYT calendar days ("YYYY-MM-DD"); `max` (default today MYT)
 * greys out later days. With `clearable`, an empty range is allowed (shows the placeholder).
 */
export function DateRangeButton({ from, to, onChange, placeholder, max, clearable = false, label }: {
  from: string; to: string; onChange: (from: string, to: string) => void;
  placeholder?: string; max?: string | null; clearable?: boolean; label?: string;
}) {
  const t = useT();
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState(() => (from || todayMY()).slice(0, 7));
  const [alignRight, setAlignRight] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const limit = max === undefined ? todayMY() : max;
  const loc = lang === "en" ? "en-GB" : "ms-MY";
  const monthName = (ym: string) =>
    new Intl.DateTimeFormat(loc, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));
  // 1 Jan 2024 was a Monday.
  const weekdays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(loc, { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, 1 + i)))),
    [loc]
  );

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) { setOpen(false); setPick(null); } };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setPick(null); } };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  function toggle() {
    if (!open) {
      setView((from || to || todayMY()).slice(0, 7));
      const r = wrap.current?.getBoundingClientRect();
      setAlignRight(!!r && r.left + (window.innerWidth >= 640 ? 600 : 300) > window.innerWidth);
    }
    setPick(null);
    setOpen((v) => !v);
  }
  function choose(d: string) {
    if (!pick) { setPick(d); return; }
    const [a, b] = pick <= d ? [pick, d] : [d, pick];
    setPick(null);
    setOpen(false);
    onChange(a, b);
  }
  // While picking: the range from the first click to the hovered day.
  const lo = pick ? (hover && hover < pick ? hover : pick) : from;
  const hi = pick ? (hover && hover > pick ? hover : pick) : to;
  const text = from && to ? `${dmy(from)} – ${dmy(to)}` : placeholder ?? t("Julat tarikh");
  const aria = label ?? placeholder ?? t("Julat tarikh");

  const month = (ym: string, extra = "") => (
    <div className={extra}>
      <div className="grid grid-cols-7 gap-y-0.5 text-center">
        {weekdays.map((w) => <span key={w} className="py-1 text-[11px] font-semibold text-muted-fg">{w}</span>)}
        {monthCells(ym).map((d, i) => {
          if (!d) return <span key={i} />;
          const off = !!limit && d > limit;
          const edge = d === lo || d === hi;
          const inside = !!lo && !!hi && d > lo && d < hi;
          return (
            <button key={d} type="button" disabled={off} onClick={() => choose(d)} onMouseEnter={() => setHover(d)}
              aria-label={dmy(d)} aria-pressed={edge}
              className={`mx-auto h-9 w-9 rounded-lg text-xs tabular-nums transition-colors ${
                edge ? "bg-primary font-bold text-primary-fg" : inside ? "bg-primary/10 text-ink" : "text-ink hover:bg-slate-100"
              } ${d === todayMY() && !edge ? "ring-1 ring-primary/50" : ""} disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent`}>
              {Number(d.slice(8, 10))}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div ref={wrap} className="relative">
      <span className="flex items-center gap-1">
        <button type="button" onClick={toggle} aria-expanded={open} aria-haspopup="dialog" aria-label={aria}
          className={`input flex min-h-[40px] !w-auto items-center gap-2 !py-1.5 text-left text-sm ${from && to ? "text-ink" : "text-muted-fg"}`}>
          <CalendarRange className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="whitespace-nowrap tabular-nums">{text}</span>
        </button>
        {clearable && from && to && (
          <button type="button" className="btn-ghost !p-1.5" onClick={() => onChange("", "")} aria-label={t("Kosongkan tarikh")}>
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </span>
      {open && (
        <div role="dialog" aria-label={aria}
          className={`absolute top-full z-40 mt-1 rounded-2xl border border-line bg-white p-3 shadow-xl ${alignRight ? "right-0" : "left-0"}`}
          onMouseLeave={() => setHover(null)}>
          <div className="mb-1 flex items-center gap-1">
            <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={() => setView((v) => addMonths(v, -1))} aria-label={t("Bulan sebelumnya")}>
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="flex flex-1 justify-around gap-6">
              <p className="text-center text-sm font-bold text-ink">{monthName(view)}</p>
              <p className="hidden text-center text-sm font-bold text-ink sm:block">{monthName(addMonths(view, 1))}</p>
            </div>
            <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={() => setView((v) => addMonths(v, 1))} aria-label={t("Bulan seterusnya")}>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex gap-6">
            {month(view, "w-[252px]")}
            {month(addMonths(view, 1), "hidden w-[252px] sm:block")}
          </div>
          <p className="mt-2 text-center text-xs text-muted-fg">
            {pick ? t("Pilih tarikh akhir") : t("Pilih tarikh mula")} · {t("Waktu Malaysia (MYT)")}
          </p>
        </div>
      )}
    </div>
  );
}

/** ⓘ next to a label: a short explanation on hover, focus or tap (rendered on <body>, so tables never clip it). */
export function InfoTip({ text, label }: { text: ReactNode; label: string }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const show = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const w = Math.min(288, window.innerWidth - 16);
    setPos({ left: Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8)), top: r.bottom + 6 });
  };
  useEffect(() => {
    if (!pos) return;
    const hide = () => setPos(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => { window.removeEventListener("scroll", hide, true); window.removeEventListener("resize", hide); };
  }, [pos]);
  return (
    <>
      <button ref={btn} type="button" aria-label={label} aria-expanded={!!pos}
        onMouseEnter={show} onMouseLeave={() => setPos(null)} onFocus={show} onBlur={() => setPos(null)}
        onClick={() => (pos ? setPos(null) : show())}
        className="inline-flex cursor-help rounded-full p-0.5 align-middle text-muted-fg hover:text-ink">
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {pos && typeof document !== "undefined" && createPortal(
        <span role="tooltip" style={{ left: pos.left, top: pos.top, width: Math.min(288, window.innerWidth - 16) }}
          className="pointer-events-none fixed z-[70] block rounded-xl bg-slate-900 px-3 py-2 text-left text-xs font-normal normal-case leading-relaxed text-white shadow-lg">
          {text}
        </span>,
        document.body
      )}
    </>
  );
}

/* ── Scope cascade: Authorization → Ad Account → Store → date → Search ── */

export type ScopeStore = { id: string; name: string | null; eligible: boolean; spend7?: number };
export type ScopeAccount = { id: string; name: string | null; currency: string; timezone: string; stores: ScopeStore[]; spend7?: number };
/** Why an auto-loading scope bar could not pick: no usable ad account, or the account has no shop. */
export type ScopeMissing = "account" | "store";
type ScopeResp = {
  bid: number;
  auths: { id: string; demo: boolean; connected: string | null; checked: string | null }[];
  accounts: ScopeAccount[];
};
export type IklanScope = { adv: string; store: string | null; from: string; to: string; account: ScopeAccount };

/** GMV Max pages: nl.iklan.scope.<bid>; TTAM pages (stores "none"): nl.iklan.ttam.<bid>. */
const scopeKey = (bid: number, ttam = false) => (ttam ? `nl.iklan.ttam.${bid}` : `nl.iklan.scope.${bid}`);
export const acctLabel = (a: { id: string; name: string | null }) => {
  const n = a.name?.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return n ? `${n} (${a.id})` : a.id;
};

/** Create pages: the saved account if it has a GMV Max-eligible shop (or no account has one); a saved
 *  account without one gives way to the busiest account that has one; with nothing saved, the only account. */
export function pickCreateAccount(accounts: ScopeAccount[], savedAdv?: string): ScopeAccount | undefined {
  const ok = (a: ScopeAccount) => a.stores.some((s) => s.eligible);
  const saved = accounts.find((a) => a.id === savedAdv);
  const withShop = accounts.filter(ok).sort((a, b) => (b.spend7 ?? 0) - (a.spend7 ?? 0));
  if (saved) return ok(saved) || !withShop.length ? saved : withShop[0];
  return accounts.length === 1 ? accounts[0] : undefined;
}

/**
 * The scope bar at the top of every IKLAN page. Data loads only after Search (as in AdRate).
 * stores: "linked" = every shop linked to the account (campaign pages); "eligible" = only shops where
 * a new GMV Max campaign can be created (create pages); "none" = no store select (Ads pages).
 * The last account + store is remembered per brand and section (GMV Max: nl.iklan.scope.<bid>,
 * TTAM: nl.iklan.ttam.<bid>). On an auto GMV page a remembered account with no GMV Max spend in
 * 7 days gives way to the busiest one (a choice saved elsewhere must not open on an idle account).
 * auto: pre-select and search once on open (no click) — the saved choice, else the account (and its
 * store) with the most GMV Max spend in the last 7 days, else the first one with a shop. Only for pages
 * whose search reads our own synced rows (no live TikTok call). onMissing tells the page what is missing
 * when nothing can be picked.
 */
export function ScopeBar({ stores = "linked", dates = true, busy = false, auto = false, onSearch, onMissing, goTab }: {
  stores?: "linked" | "eligible" | "none"; dates?: boolean; busy?: boolean; auto?: boolean;
  onSearch: (s: IklanScope) => void; onMissing?: (m: ScopeMissing | null) => void; goTab?: (k: string) => void;
}) {
  const t = useT();
  const { data, loading, error, reload } = useJson<ScopeResp>(stores === "none" ? "/api/brand/ads/scope" : "/api/brand/ads/scope?for=gmv");
  const [auth, setAuth] = useState("");
  const [adv, setAdv] = useState("");
  const [store, setStore] = useState("");
  const [from, setFrom] = useState(() => addDays(todayMY(), -6));
  const [to, setTo] = useState(() => todayMY());
  const autoDone = useRef(false);

  // Prefill: the only authorization; the remembered account + store (if still picked in Sambungan).
  // With auto: else the busiest account/store of the last 7 days, then search once.
  useEffect(() => {
    if (!data) return;
    const authId = data.auths.length === 1 || (auto && data.auths.length) ? data.auths[0].id : "";
    if (authId) setAuth(authId);
    let saved: { adv?: string; store?: string } = {};
    const ttam = stores === "none";
    try { saved = JSON.parse(localStorage.getItem(scopeKey(data.bid, ttam)) || (ttam ? localStorage.getItem(scopeKey(data.bid)) : null) || "{}") || {}; } catch { /* private mode */ }
    const usable = (a: ScopeAccount) => a.stores.filter((s) => stores !== "eligible" || s.eligible);
    const ranked = [...data.accounts].sort((a, b) =>
      (ttam ? 0 : Number(usable(b).length > 0) - Number(usable(a).length > 0)) || (b.spend7 ?? 0) - (a.spend7 ?? 0));
    const savedAcct = data.accounts.find((a) => a.id === saved.adv);
    const idleSaved = !ttam && auto && !!savedAcct && !(savedAcct.spend7 ?? 0) && (ranked[0]?.spend7 ?? 0) > 0;
    const acct = (idleSaved ? undefined : savedAcct)
      ?? (data.accounts.length === 1 ? data.accounts[0] : auto ? ranked[0] : undefined);
    let st: ScopeStore | undefined;
    if (acct) {
      setAdv(acct.id);
      const list = usable(acct);
      st = list.find((s) => s.id === saved.store) ?? (list.length === 1 ? list[0]
        : auto ? [...list].sort((a, b) => (b.spend7 ?? 0) - (a.spend7 ?? 0))[0] : undefined);
      setStore(st?.id ?? "");
    }
    if (!auto || autoDone.current) return;
    autoDone.current = true;
    if (!acct || !authId) { onMissing?.("account"); return; }
    if (stores !== "none" && !st) { onMissing?.("store"); return; }
    onMissing?.(null);
    onSearch({ adv: acct.id, store: stores === "none" ? null : st!.id, from, to, account: acct });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the scope list arrives
  }, [data, stores]);

  const account = data?.accounts.find((a) => a.id === adv);
  const storeList = useMemo(
    () => (account?.stores ?? []).filter((s) => stores !== "eligible" || s.eligible),
    [account, stores]
  );
  const ready = !!auth && !!account && (stores === "none" || !!storeList.find((s) => s.id === store)) && (!dates || (!!from && !!to && from <= to));

  function search() {
    if (!ready || !account || !data) return;
    try { localStorage.setItem(scopeKey(data.bid, stores === "none"), JSON.stringify({ adv, store: store || undefined })); } catch { /* private mode */ }
    onSearch({ adv, store: stores === "none" ? null : store, from, to, account });
  }

  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  if (!data) return null;
  if (!data.auths.length) {
    return (
      <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm">
        <p className="flex-1 text-ink">{t("Sambungkan TikTok For Business dahulu di tab Sambungan.")}</p>
        {goTab && <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>}
      </div>
    );
  }

  if (stores !== "none" && !data.accounts.length) return <GmvNoAccount goTab={goTab} />;
  const sel = "input min-h-[40px] w-full !py-1.5 text-sm sm:!w-56";
  return (
    <div className="glass relative z-10 rounded-2xl p-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={sel} value={auth} onChange={(e) => setAuth(e.target.value)} aria-label={t("Kebenaran TikTok")}>
          {data.auths.length > 1 && <option value="">{t("Pilih kebenaran")}</option>}
          {data.auths.map((a) => (
            <option key={a.id} value={a.id}>
              {a.demo ? t("TikTok For Business (demo)") : t("TikTok For Business · disambung {d}", { d: a.connected ?? "—" })}
            </option>
          ))}
        </select>
        <select className={`${sel} pv`} value={adv} aria-label={t("Akaun Iklan")}
          onChange={(e) => {
            const a = data.accounts.find((x) => x.id === e.target.value);
            setAdv(e.target.value);
            const list = (a?.stores ?? []).filter((s) => stores !== "eligible" || s.eligible);
            setStore(list.length === 1 ? list[0].id : "");
          }}>
          <option value="">{data.accounts.length ? t("Pilih akaun iklan") : t("Tiada akaun iklan dipilih")}</option>
          {data.accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
        </select>
        {stores !== "none" && (
          <select className={`${sel} pv`} value={store} onChange={(e) => setStore(e.target.value)} aria-label={t("Kedai")}
            disabled={!account || !storeList.length}>
            <option value="">
              {!account ? t("Pilih akaun dahulu") : !storeList.length
                ? (stores === "eligible" ? t("Tiada kedai tersedia untuk akaun ini") : t("Tiada kedai tersedia"))
                : t("Pilih kedai")}
            </option>
            {storeList.map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
          </select>
        )}
        {dates && (
          <DateRangeButton from={from} to={to} label={t("Julat tarikh")} onChange={(a, b) => { setFrom(a); setTo(b); }} />
        )}
        <button type="button" className="btn min-h-[40px]" onClick={search} disabled={!ready || busy}>
          <Search className="h-4 w-4" aria-hidden="true" />{t("Cari")}
        </button>
      </div>
      {stores === "eligible" && <p className="mt-2 text-xs text-muted-fg">{t("Hanya kedai yang layak GMV Max ditunjukkan.")}</p>}
      {!data.accounts.length && (
        <p className="mt-2 text-xs text-muted-fg">
          {t("Pilih akaun iklan di tab Sambungan dahulu.")}
          {goTab && <button type="button" className="ml-1 font-semibold text-primary underline" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>}
        </p>
      )}
    </div>
  );
}

/** GMV Max pages when the brand has no shop-matched ad account (TTAM-only accounts are not GMV Max accounts). */
export function GmvNoAccount({ goTab, compact = false }: { goTab?: (k: string) => void; compact?: boolean }) {
  const t = useT();
  const text = t("Akaun iklan GMV Max dipadankan ikut kedai TikTok Shop. Sambung TikTok Shop di tab Sambungan.");
  if (compact)
    return (
      <p className="mt-2 text-xs text-muted-fg">
        <b className="text-ink">{t("Tiada akaun GMV Max")}</b> — {text}
        {goTab && <button type="button" className="ml-1 font-semibold text-primary underline" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>}
      </p>
    );
  return (
    <div className="glass rounded-2xl p-8 text-center">
      <Plug className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
      <p className="font-semibold text-ink">{t("Tiada akaun GMV Max")}</p>
      <p className="mx-auto mb-4 max-w-md text-sm text-muted-fg">{text}</p>
      {goTab && <button type="button" className="btn" onClick={() => goTab("sambungan")}><Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}</button>}
    </div>
  );
}

/** "Select authorization, ad account, store, then click Search" — the empty state before Search.
 *  missing: an auto-loading bar found nothing to pick — say which part is missing instead. */
export function ScopeEmpty({ stores = true, missing = null, goTab }: { stores?: boolean; missing?: ScopeMissing | null; goTab?: (k: string) => void }) {
  const t = useT();
  if (missing) {
    return (
      <div className="glass flex flex-col items-center justify-center gap-3 rounded-2xl px-4 py-12 text-center">
        <p className="max-w-md text-sm text-ink">
          {missing === "account"
            ? t("Tiada akaun iklan GMV Max untuk dipaparkan — tanda akaun iklan yang dipautkan pada kedai anda di tab Sambungan.")
            : t("Akaun iklan ini belum dipautkan pada kedai TikTok Shop — pautkan kedai di TikTok Ads Manager, kemudian tekan Semak semula di tab Sambungan.")}
        </p>
        {goTab && <button type="button" className="btn" onClick={() => goTab("sambungan")}><Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}</button>}
      </div>
    );
  }
  return (
    <div className="glass flex flex-col items-center justify-center gap-3 rounded-2xl px-4 py-16 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
        <Search className="h-6 w-6 text-primary" aria-hidden="true" />
      </span>
      <p className="text-sm text-ink">
        {stores ? t("Pilih kebenaran, akaun iklan dan kedai, kemudian klik Cari") : t("Pilih kebenaran dan akaun iklan, kemudian klik Cari")}
      </p>
    </div>
  );
}

/* ── Pages of a later phase ─────────────────────────────────────── */

const NEXT: Record<string, { phase: string; text: string; alt?: { label: string; tab: string } }> = {
};
export const NEXT_PHASE_KEYS = Object.keys(NEXT);

export function NextPhase({ k, goTab }: { k: string; goTab: (k: string) => void }) {
  const t = useT();
  const n = NEXT[k];
  if (!n) return null;
  return (
    <div className="glass flex flex-col items-center justify-center gap-3 rounded-2xl px-4 py-14 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
        <Hourglass className="h-6 w-6 text-primary" aria-hidden="true" />
      </span>
      <span className="chip bg-primary/10 text-primary">{t("Fasa seterusnya ({p})", { p: n.phase })}</span>
      <p className="max-w-md text-sm text-ink">{t(n.text)}</p>
      {n.alt && (
        <button type="button" className="btn-ghost" onClick={() => goTab(n.alt!.tab)}>
          {t(n.alt.label)}<ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/* ── Tasks & Logs ───────────────────────────────────────────────── */

export type Job = {
  id: number; kind: "create" | "bulk" | "copy" | "undo"; title: string | null; actor_name: string | null; actor_role: string | null; platform?: string;
  status: JobStatus; mode: string | null; total: number; done: number; failed: number; undo_of: number | null;
  created_at: string; finished_at: string | null;
  first_object_id: string | null; first_object_name: string | null; first_advertiser_id: string | null;
  first_result: { campaign_id?: string; campaign_name?: string } | null;
  config?: { advertiser_id?: string; store_id?: string | null; new_name?: string; new_campaign_id?: string | null; source_name?: string; protect_until?: string; not_copied?: string[]; batch?: boolean; plans?: number; ads_copy?: boolean; material_copy?: boolean; video_push?: boolean } | null;
};
export type JobDetail = { job: Job & { undone_by?: number | null }; items: Item[] };

/** POST /api/brand/ads/tasks — run / cancel / retry / undo one job. */
export async function postTask(body: { op: "run" | "cancel" | "retry" | "undo"; job: number; item?: number }): Promise<JobDetail & { undo_job?: number }> {
  const r = await fetch("/api/brand/ads/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j;
}
const isOpen = (s: string) => s === "pending" || s === "processing";

/**
 * Work a job through: each call runs items for ~20 s on the server; repeat until nothing is pending.
 * Stops when `alive()` turns false (dialog closed). Another tab holding the item → wait 3 s and look again.
 */
export async function driveJob(id: number, onUpdate: (d: JobDetail) => void, alive: () => boolean = () => true): Promise<JobDetail | null> {
  let last: JobDetail | null = null;
  for (let i = 0; i < 120 && alive(); i++) {
    const d = await postTask({ op: "run", job: id });
    if (alive()) onUpdate(d);
    if (!isOpen(d.job.status)) return d;
    if (last && last.job.done === d.job.done && last.job.failed === d.job.failed) await new Promise((r) => setTimeout(r, 3000));
    last = d;
  }
  return last;
}
export type JobStatus = "pending" | "processing" | "completed" | "partial" | "failed" | "cancelled";
type Item = {
  id: number; seq: number; advertiser_id: string | null; object_type: string | null; object_id: string | null; object_name: string | null;
  action: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; warnings: string[] | null;
  status: "pending" | "processing" | "success" | "failed" | "skipped" | "cancelled"; attempts: number;
  result: Record<string, unknown> | null; error: string | null; audit_id: number | null; finished_at: string | null;
  /** Batch Cipta: the item's step ("vcopy:<id>", "campaign", …) and copy index. */
  step?: string | null; copy?: number | null;
};

export const JOB_STATUS: Record<JobStatus, [string, string]> = {
  pending: ["Menunggu", "bg-slate-100 text-slate-700"],
  processing: ["Sedang diproses", "bg-sky-100 text-sky-800"],
  completed: ["Siap", "bg-emerald-100 text-emerald-800"],
  partial: ["Siap sebahagian", "bg-amber-100 text-amber-900"],
  failed: ["Gagal", "bg-red-100 text-red-800"],
  cancelled: ["Dibatalkan", "bg-slate-100 text-slate-700"],
};
const ITEM_STATUS: Record<Item["status"], [string, string]> = {
  pending: ["Menunggu", "bg-slate-100 text-slate-700"],
  processing: ["Sedang diproses", "bg-sky-100 text-sky-800"],
  success: ["Berjaya", "bg-emerald-100 text-emerald-800"],
  failed: ["Gagal", "bg-red-100 text-red-800"],
  skipped: ["Dilangkau", "bg-slate-100 text-slate-700"],
  cancelled: ["Dibatalkan", "bg-slate-100 text-slate-700"],
};
const JOB_KIND: Record<Job["kind"], string> = {
  create: "Cipta kempen", bulk: "Edit pukal", copy: "Salin & Bina Semula", undo: "Buat asal batch",
};
/** Batch Create is a "create" task with many plans. */
export const jobKind = (j: Pick<Job, "kind" | "config">) => (j.kind === "create" && j.config?.batch ? "Batch Cipta" : j.kind === "copy" && j.config?.ads_copy ? "Salin Iklan"
  : j.kind === "copy" && j.config?.material_copy ? "Salin Bahan" : j.kind === "copy" && j.config?.video_push ? "Tolak Video" : JOB_KIND[j.kind] ?? j.kind);

export function Chip({ m, s }: { m: Record<string, [string, string]>; s: string }) {
  const t = useT();
  const [label, tone] = m[s] ?? [s, "bg-slate-100 text-slate-700"];
  return <span className={`chip ${tone}`}>{t(label)}</span>;
}
export function DryRunChip({ mode }: { mode: string | null }) {
  const t = useT();
  return mode === "dry_run" ? <span className="chip bg-amber-100 text-amber-900">{t("Ujian")}</span> : null;
}

type Sub = "rules" | "tasks" | "copy" | "history";
const SUBS: { key: Sub; label: string; icon: typeof Zap }[] = [
  { key: "rules", label: "Pelaksanaan Peraturan", icon: Zap },
  { key: "tasks", label: "Tugasan Batch", icon: Layers },
  { key: "copy", label: "Tugasan Salin", icon: Copy },
  { key: "history", label: "Sejarah perubahan", icon: History },
];

/** GMV Max → Tasks & Logs: Rule Execution (?sub=rules) / Batch Tasks (tasks) / Copy Tasks (copy) + our change history. */
export function TaskLogTab({ platform = "gmv_max" }: { platform?: "gmv_max" | "smart_plus" }) {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const raw = params.get("sub");
  const sub: Sub = raw === "tasks" || raw === "copy" || raw === "history" ? raw : "rules";
  const [reloadKey, setReloadKey] = useState(0);
  const setSub = (s: Sub) => {
    const q = new URLSearchParams(params.toString());
    if (s === "rules") q.delete("sub"); else q.set("sub", s);
    router.replace(`/brand?${q.toString()}`, { scroll: false });
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-muted-fg">{t("Lihat kemajuan tugasan batch dan log pelaksanaan peraturan auto.")}</p>
        <button type="button" className="btn-ghost" onClick={() => setReloadKey((k) => k + 1)}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />{t("Muat semula")}
        </button>
      </div>
      <div role="tablist" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
        {SUBS.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" role="tab" aria-selected={sub === key} onClick={() => setSub(key)}
            className={`flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors duration-200 ${
              sub === key ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
            <Icon className="h-4 w-4" aria-hidden="true" />{t(label)}
          </button>
        ))}
      </div>
      {sub === "rules" && <RuleExecPanel reloadKey={reloadKey} />}
      {sub === "tasks" && <JobsPanel platform={platform} list="batch" reloadKey={reloadKey} />}
      {sub === "copy" && <JobsPanel platform={platform} list="copy" reloadKey={reloadKey} />}
      {sub === "history" && <HistorySection inline reloadKey={reloadKey} platform={platform} />}
    </div>
  );
}

export function Empty({ icon: Icon, text, sub }: { icon: typeof Inbox; text: string; sub?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-14 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100">
        <Icon className="h-6 w-6 text-muted-fg" aria-hidden="true" />
      </span>
      <p className="text-sm font-semibold text-ink">{text}</p>
      {sub && <p className="max-w-md text-xs text-muted-fg">{sub}</p>}
    </div>
  );
}

/** ?job=<id> (a bell item's link) opens that task's drawer; closing it drops the id from the URL. */
export function useJobParam(setOpen: (id: number | null) => void) {
  const params = useSearchParams();
  const router = useRouter();
  const job = Number(params.get("job")) || null;
  useEffect(() => { if (job) setOpen(job); }, [job, setOpen]);
  return () => {
    if (!params.get("job")) return;
    const q = new URLSearchParams(params.toString());
    q.delete("job");
    router.replace(`/brand?${q.toString()}`, { scroll: false });
  };
}

/** Batch Tasks / Copy Tasks: one row per job; View opens every item. */
function JobsPanel({ platform, list, reloadKey }: { platform: "gmv_max" | "smart_plus"; list: "batch" | "copy"; reloadKey: number }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<{ jobs: Job[] }>(`/api/brand/ads/tasks?platform=${platform}&list=${list}&k=${reloadKey}`);
  const [open, setOpen] = useState<number | null>(null);
  const dropJob = useJobParam(setOpen);
  // Jobs still running: refresh every 5 s.
  const running = !!data?.jobs.some((j) => j.status === "pending" || j.status === "processing");
  useEffect(() => {
    if (!running) return;
    const id = setInterval(reload, 5000);
    return () => clearInterval(id);
  }, [running, reload]);

  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  const jobs = data?.jobs ?? [];
  if (!jobs.length) {
    return (
      <div className="glass rounded-2xl">
        {list === "copy"
          ? <Empty icon={Copy} text={t("Belum ada tugasan salin")} sub={t("Guna \"Salin & Bina Semula\" dalam senarai kempen untuk membina semula kempen yang merosot.")} />
          : <Empty icon={Package} text={t("Belum ada tugasan batch")} />}
      </div>
    );
  }
  const heads = list === "copy"
    ? ["ID Tugasan", "Kempen sumber", "Kempen baharu", "Dicipta", "Operator", "Status", "Tindakan"]
    : ["ID Tugasan", "Jenis", "Dicipta", "Operator", "Kemajuan", "Status", "Tindakan"];
  return (
    <>
      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
            <tr>{heads.map((h) => <th key={h} className="px-3 py-3">{t(h)}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {jobs.map((j) => (
              <tr key={j.id} className="align-top">
                <td className="px-3 py-2.5 font-mono text-xs">#{j.id}</td>
                {list === "copy" ? (
                  <>
                    <td className="pv px-3 py-2.5">{j.config?.source_name || j.first_object_name || j.first_object_id || "—"}</td>
                    <td className="pv px-3 py-2.5">
                      {j.config?.new_name || j.first_result?.campaign_name || "—"}
                      {j.config?.new_campaign_id && <span className="block font-mono text-xs text-muted-fg">{j.config.new_campaign_id}</span>}
                      <span className="mt-0.5 flex"><DryRunChip mode={j.mode} /></span>
                    </td>
                  </>
                ) : (
                  <td className="px-3 py-2.5">
                    <span className="flex flex-wrap items-center gap-1.5">{t(jobKind(j))}<DryRunChip mode={j.mode} /></span>
                    {j.title && <span className="pv block text-xs text-muted-fg">{tx(j.title)}</span>}
                  </td>
                )}
                <td className="whitespace-nowrap px-3 py-2.5 text-xs">{j.created_at}</td>
                <td className="pv px-3 py-2.5 text-xs">{j.actor_name || "—"}</td>
                {list === "batch" && (
                  <td className="px-3 py-2.5 text-xs tabular-nums">
                    {t("{d} siap · {f} gagal · {n} jumlah", { d: j.done, f: j.failed, n: j.total })}
                  </td>
                )}
                <td className="px-3 py-2.5"><Chip m={JOB_STATUS} s={j.status} /></td>
                <td className="px-3 py-2.5">
                  <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setOpen(j.id)}>{t("Lihat")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open != null && <JobDrawer id={open} onClose={() => { setOpen(null); dropJob(); reload(); }} onOpen={setOpen} />}
    </>
  );
}

/**
 * One job: every item with before → after, TikTok result or error. While it runs this panel keeps it going
 * ("run" calls) and refreshes; Batal stops the rest, Cuba semula re-runs failed items, "Buat asal batch" makes
 * a new job that puts back the earlier status / budget / ROI target (bulk edits only).
 */
export function JobDrawer({ id, onClose, onOpen, autoRun = false }: {
  id: number; onClose: () => void; onOpen?: (id: number) => void; autoRun?: boolean;
}) {
  const t = useT();
  const tx = useText();
  const { data: fetched, loading, error, reload } = useJson<JobDetail>(`/api/brand/ads/tasks?job=${id}`);
  const [live, setLive] = useState<JobDetail | null>(null);
  const [busy, setBusy] = useState<"" | "run" | "cancel" | "retry" | "undo">("");
  const [err, setErr] = useState("");
  const alive = useRef(true);
  const data = live && live.job.id === id ? live : fetched;
  const running = !!data && isOpen(data.job.status);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { setLive(null); setErr(""); }, [id]);

  const drive = useCallback(async () => {
    setBusy("run"); setErr("");
    try { await driveJob(id, (d) => setLive(d), () => alive.current); } catch (e: any) { if (alive.current) setErr(String(e?.message || e)); }
    if (alive.current) setBusy("");
  }, [id]);

  // Opened right after a confirm (or a job still running): keep it going.
  const started = useRef(false);
  useEffect(() => {
    if (!fetched || started.current) return;
    if (isOpen(fetched.job.status) && (autoRun || fetched.job.status === "processing" || fetched.job.status === "pending")) {
      started.current = true;
      void drive();
    }
  }, [fetched, autoRun, drive]);

  async function act(op: "cancel" | "retry" | "undo", item?: number) {
    if (op === "undo") {
      const ok = await confirmDialog({
        title: t("Buat asal batch?"),
        text: t("Satu tugasan baharu akan memulihkan status, bajet dan ROI target sebelum batch ini. Kempen yang dipadam tidak boleh dipulihkan."),
        confirmText: t("Buat asal"), cancelText: t("Batal"),
      });
      if (!ok) return;
    }
    if (op === "cancel") {
      const ok = await confirmDialog({ title: t("Batalkan tugasan ini?"), text: t("Item yang belum dijalankan tidak akan dihantar. Item yang sudah siap kekal."), confirmText: t("Batalkan"), cancelText: t("Tutup"), danger: true });
      if (!ok) return;
    }
    setBusy(op); setErr("");
    try {
      const d = await postTask({ op, job: id, ...(item != null ? { item } : {}) });
      if (op === "undo" && d.undo_job) {
        setBusy("");
        onOpen?.(d.undo_job);
        return;
      }
      setLive(d);
      setBusy("");
      if (op === "retry") await drive();
    } catch (e: any) {
      setErr(String(e?.message || e));
      setBusy("");
    }
  }

  // Batch Cipta: one failed copy → Cipta Iklan with that copy's form (its account; copied videos/images swapped for their new IDs).
  const router = useRouter();
  const params = useSearchParams();
  function recreateCopy(it: Item) {
    const cfg = (data?.job.config ?? {}) as Record<string, any>;
    const src = it.copy != null && Array.isArray(cfg.values) ? cfg.values[it.copy] : null;
    if (!src?.campaign || !src?.adgroup || !src?.creative) { toast(t("Tugasan ini tiada borang untuk dicipta semula."), "error"); return; }
    const value = JSON.parse(JSON.stringify(src));
    const adv = String(value.advertiser_id || it.advertiser_id || "");
    const got = new Map<string, string>();
    for (const x of data?.items ?? []) {
      const nid = x.result && typeof x.result.id === "string" ? x.result.id : null;
      if (x.advertiser_id === adv && x.status === "success" && nid && x.step && /^[vi]copy:/.test(x.step))
        got.set(`${x.step.startsWith("vcopy:") ? "VCOPY_" : "ICOPY_"}${x.step.slice(6)}`, nid);
      if (x.advertiser_id === adv && x.status === "success" && nid && x.step?.startsWith("idcopy:")) got.set(`IDCOPY_${x.step.slice(7)}`, nid);
    }
    const k = value.creative;
    let lost = 0;
    // A custom identity the task was to recreate here (WP-07): its new ID, else pick one again in Cipta Iklan.
    if (typeof k.identity_id === "string" && k.identity_id.startsWith("IDCOPY_")) {
      const nid = got.get(k.identity_id);
      if (!nid) toast(t("Identiti belum dicipta dalam akaun ini — pilih identiti semula di Kreatif Iklan."), "error");
      k.identity_id = nid ?? "";
    }
    k.videos = (Array.isArray(k.videos) ? k.videos : []).map((x: any) => ({ ...x, video_id: got.get(x.video_id) ?? x.video_id }))
      .filter((x: any) => (String(x.video_id).startsWith("VCOPY_") ? (lost++, false) : true));
    k.carousels = (Array.isArray(k.carousels) ? k.carousels : []).map((cr: any) => ({ ...cr, images: (cr.images ?? []).map((im: any) => ({ ...im, image_id: got.get(im.image_id) ?? im.image_id })) }))
      .filter((cr: any) => (cr.images.some((im: any) => String(im.image_id).startsWith("ICOPY_")) ? (lost++, false) : true));
    const accName = (Array.isArray(cfg.accounts) ? cfg.accounts : []).find((a: any) => String(a?.advertiser_id) === adv)?.name ?? adv;
    const out: Recreate = { job: id, adv, batch: false, value, accounts: null, distribute: false, keep: true, copy: `${value.campaign.name} (${accName})` };
    try { sessionStorage.setItem(RECREATE_KEY, JSON.stringify(out)); } catch { toast(t("Pelayar menyekat storan sesi — cuba lagi."), "error"); return; }
    if (lost) toast(t("{n} video/karusel belum disalin ke akaun ini — pilih semula di Kreatif Iklan.", { n: lost }), "error");
    const q = new URLSearchParams();
    q.set("tab", "ads-create");
    for (const p of ["from", "to", "wf", "wt", "ws"]) { const x = params.get(p); if (x) q.set(p, x); }
    router.push(`/brand?${q.toString()}`);
  }

  // GMV Max Cipta / Batch Cipta: the campaigns this task made → a new rule with them as its targets (WP-18).
  const madeCamps = data && data.job.platform === "gmv_max" && data.job.kind === "create"
    ? data.items.filter((i) => i.status === "success" && i.action === "create" && typeof i.result?.campaign_id === "string")
      .map((i) => String(i.result!.campaign_id))
    : [];
  async function bindRule() {
    const cfg = data?.job.config ?? {};
    const adv = String(cfg.advertiser_id || data?.items[0]?.advertiser_id || "");
    let store = cfg.store_id ? String(cfg.store_id) : "";
    if (!store) {
      // Older tasks: the account's only linked shop.
      const r = await fetch("/api/brand/ads/rules?view=targets").then((x) => (x.ok ? x.json() : null)).catch(() => null);
      const mine = ((r?.links ?? []) as { advertiser_id: string; store_id: string }[]).filter((l) => l.advertiser_id === adv);
      if (mine.length === 1) store = mine[0].store_id;
    }
    if (!adv || !store) { toast(t("Kedai kempen ini tidak dapat dikenal pasti — pilih sasaran sendiri dalam peraturan."), "error"); return; }
    const out: RulePrefill = { advertiser_id: adv, store_id: store, campaign_ids: [...new Set(madeCamps)], job: id, at: Date.now() };
    try { sessionStorage.setItem(RULE_PREFILL_KEY, JSON.stringify(out)); } catch { toast(t("Pelayar menyekat storan sesi — cuba lagi."), "error"); return; }
    router.push("/brand?tab=gmv-rules&edit=new");
  }

  useEscClose(onClose);
  const title = t("Tugasan #{id}", { id });
  const j = data?.job;
  // Finished = anything no longer pending / processing (skipped and cancelled items count as finished).
  const items = data?.items ?? [];
  const finished = items.filter((i) => i.status !== "pending" && i.status !== "processing").length;
  const skipped = items.filter((i) => i.status === "skipped" || i.status === "cancelled").length;
  const pct = items.length ? Math.round((finished / items.length) * 100) : 0;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col overflow-hidden bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-extrabold text-ink">{title}</p>
            {j && (
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
                {t(jobKind(j))} · {j.created_at} · <span className="pv">{j.actor_name}</span>
                <Chip m={JOB_STATUS} s={j.status} /><DryRunChip mode={j.mode} />
              </p>
            )}
            {j?.kind === "undo" && j.undo_of != null && <p className="mt-0.5 text-xs text-muted-fg">{t("Buat asal untuk tugasan #{id}", { id: j.undo_of })}</p>}
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {j && (
          <div className="space-y-2 border-b border-line px-4 py-3">
            <div className="flex items-center gap-2 text-xs">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className={`h-full rounded-full ${j.failed ? "bg-amber-500" : "bg-primary"}`} style={{ width: `${pct}%` }} />
              </div>
              <span className="shrink-0 tabular-nums text-muted-fg">
                {t("{d} siap · {f} gagal · {n} jumlah", { d: j.done, f: j.failed, n: j.total })}{skipped > 0 && ` · ${t("{n} dilangkau", { n: skipped })}`}
              </span>
            </div>
            {j.mode === "dry_run" && (
              <p className="text-xs text-amber-900">{t("Mod ujian (dry run): tiada perubahan dihantar ke TikTok. Setiap item hanya direkod dalam log audit.")}</p>
            )}
            <div className="flex flex-wrap gap-1.5">
              {running && (
                <button type="button" className="btn !px-3 !py-1.5 text-xs" onClick={() => void drive()} disabled={!!busy}>
                  {busy === "run" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                  {busy === "run" ? t("Sedang dijalankan…") : t("Teruskan")}
                </button>
              )}
              {running && !j.config?.ads_copy && (
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs !text-red-700" onClick={() => void act("cancel")} disabled={busy === "cancel"}>
                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />{t("Batal")}
                </button>
              )}
              {!running && j.failed > 0 && (j.kind !== "copy" || j.config?.ads_copy || j.config?.material_copy) && j.status !== "cancelled" && (
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => void act("retry")} disabled={!!busy}>
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />{t("Cuba semula yang gagal")}
                </button>
              )}
              {/* Old rule engine: hidden (owner, 29 Dec 2026) — Auto Ads on LIVE Sekarang replaces it. */}
              {OLD_RULES && !running && madeCamps.length > 0 && (
                <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => void bindRule()} disabled={!!busy}>
                  <Zap className="h-3.5 w-3.5" aria-hidden="true" />{t("Pasang peraturan pada {n} kempen baharu", { n: madeCamps.length })}
                </button>
              )}
              {!running && j.kind === "bulk" && j.done > 0 && (
                j.undone_by ? (
                  <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => onOpen?.(j.undone_by!)}>
                    <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Lihat tugasan buat asal #{id}", { id: j.undone_by })}
                  </button>
                ) : (
                  <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => void act("undo")} disabled={!!busy}>
                    <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Buat asal batch")}
                  </button>
                )
              )}
            </div>
            {err && <p className="text-xs text-red-700">{tx(err)}</p>}
          </div>
        )}
        <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3 text-sm">
          {loading && !data && <Loading />}
          {error && !data && <ErrorBox text={error} retry={reload} />}
          {data?.items.map((i) => (
            <div key={i.id} className="rounded-xl border border-line p-3">
              <p className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-xs text-muted-fg">{i.seq}.</span>
                <b className="pv text-ink">{i.object_name || i.object_id || "—"}</b>
                <Chip m={ITEM_STATUS} s={i.status} />
              </p>
              {i.object_id && i.object_name && <p className="pv mt-0.5 font-mono text-xs text-muted-fg">{i.object_id}</p>}
              {i.after && Object.keys(i.after).length > 0 && (
                <div className="mt-2"><BeforeAfter before={i.before ?? {}} after={i.after} cur={String((i.after as { currency?: string }).currency ?? "MYR")} /></div>
              )}
              {i.warnings?.length ? (
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-amber-900">{i.warnings.map((w) => <li key={w}>{tx(w)}</li>)}</ul>
              ) : null}
              {i.error && <p className={`mt-2 text-xs ${i.status === "failed" ? "text-red-700" : "text-muted-fg"}`}>{tx(i.error)}</p>}
              {i.status === "failed" && !running && j && (j.kind !== "copy" || j.config?.ads_copy || j.config?.material_copy) && j.status !== "cancelled" && (
                <span className="mt-1.5 flex flex-wrap gap-1.5">
                  <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => void act("retry", i.id)} disabled={!!busy}>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />{t("Cuba semula")}
                  </button>
                  {j.kind === "create" && (j.config as Record<string, unknown> | null)?.batch_create === true && i.copy != null && (
                    <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => recreateCopy(i)} disabled={!!busy}>
                      <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Laras & cipta semula salinan ini")}
                    </button>
                  )}
                </span>
              )}
              <p className="mt-1 text-xs text-muted-fg">
                {i.finished_at ?? ""}{i.attempts > 1 && ` · ${t("cubaan {n}", { n: i.attempts })}`}
                {i.audit_id != null && ` · audit #${i.audit_id}`}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
