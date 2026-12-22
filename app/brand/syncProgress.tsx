"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, History } from "lucide-react";
import { fmtDate } from "@/lib/format";
import { useT, useText } from "@/lib/lang";

/**
 * First-sync progress (how much of the 90-day history is pulled): one provider per Brand page
 * polls /api/brand/sync-progress — every 30 s while anything is still running, then stops.
 * Shown as a slim banner above every tab and as one bar per source on the Sambungan cards.
 */

type Acc = { name: string; done: number; need: number; pct: number; cursor: string | null; finished: boolean; slow: boolean };
export type SyncSource = {
  source: "shop" | "ads" | "creatives";
  status: "running" | "done" | "stalled";
  done: number; need: number; pct: number; unit: "days" | "items";
  eta: string | null; step: string | null;
  stall: "rate" | "error" | "slow" | "queued" | "wa" | "cap" | null; stall_text: string | null;
  /** Place in the back-fill queue when stall = queued. */
  queue_pos?: number | null;
  accounts?: Acc[];
};
type Resp = { running: boolean; sources: SyncSource[] };

const Ctx = createContext<{ data: Resp | null; refresh: () => void } | null>(null);
export const useSyncProgress = () => useContext(Ctx);

const POLL_MS = 30_000;

export function SyncProgressProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Resp | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  const lastRun = useRef(false);

  const load = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    let running = false;
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 12_000);
      const r = await fetch("/api/brand/sync-progress", { cache: "no-store", signal: ctl.signal }).finally(() => clearTimeout(to));
      if (r.ok) {
        const j = (await r.json()) as Resp;
        if (alive.current && Array.isArray(j.sources)) { setData(j); running = !!j.running; lastRun.current = running; }
      } else running = r.status >= 500 && lastRun.current;
    } catch {
      // Network hiccup: keep the last numbers and try again on the next tick.
      running = lastRun.current;
    } finally {
      if (alive.current && running) timer.current = setTimeout(load, POLL_MS);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; if (timer.current) clearTimeout(timer.current); };
  }, [load]);

  return <Ctx.Provider value={{ data, refresh: load }}>{children}</Ctx.Provider>;
}

const todayMYT = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

function useEta() {
  const t = useT();
  return (eta: string | null) => {
    if (!eta) return null;
    const [d, hm] = eta.split(" ");
    return t("anggaran siap ~{w} (MYT)", { w: d === todayMYT() ? hm : `${fmtDate(d)} ${hm}` });
  };
}

const NAME: Record<SyncSource["source"], string> = {
  shop: "Sejarah TikTok Shop",
  ads: "Sejarah iklan GMV Max",
  creatives: "Semakan kreatif (Data Quality)",
};

function Bar({ pct, status, label }: { pct: number; status: SyncSource["status"]; label: string }) {
  const tone = status === "done" ? "bg-emerald-500" : status === "stalled" ? "bg-amber-500" : "bg-sky-500";
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-label={label}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <div className={`h-full rounded-full ${tone} transition-[width] duration-700`} style={{ width: `${Math.max(pct, status === "done" ? 100 : 2)}%` }} />
    </div>
  );
}

function stallText(t: ReturnType<typeof useT>, tx: ReturnType<typeof useText>, s: SyncSource) {
  if (s.stall === "rate") return t("Tertangguh — TikTok hadkan permintaan, cuba semula 10 minit");
  if (s.stall === "slow") return t("Tertangguh — tiada kemajuan 30 minit; sistem akan cuba semula secara automatik");
  if (s.stall === "error") return `${t("Tertangguh —")} ${tx(s.stall_text)}`;
  if (s.stall === "queued") return t("Dalam giliran (#{n}) — sejarah 90 hari bermula bila tiba giliran; data hari ini sudah ditarik", { n: s.queue_pos ?? 1 });
  if (s.stall === "wa") return t("Dihentikan sementara sebentar semasa slot report WhatsApp — bersambung dalam beberapa minit");
  if (s.stall === "cap") return t("Dihentikan sementara — had harian TikTok hampir penuh; bersambung selepas 08:00 MYT");
  if (s.stall === "db") return t("Dihentikan sementara — sistem sedang sibuk; bersambung secara automatik bila reda (data hari ini tetap dikemas kini)");
  return null;
}

/** One source's bar with its numbers, ETA, current step and (GMV Max) per-account breakdown. */
export function SyncSourceBar({ s }: { s: SyncSource }) {
  const t = useT();
  const tx = useText();
  const eta = useEta();
  const [open, setOpen] = useState(false);
  const name = t(NAME[s.source]);
  const days = s.accounts?.[0]?.need ?? s.need;
  const count = s.unit === "items"
    ? t("{d} / {n} kempen produk", { d: s.done, n: s.need })
    : s.accounts && s.accounts.length > 1
      ? t("{d} / {n} hari ({a} akaun iklan)", { d: s.done, n: s.need, a: s.accounts.length })
      : t("{d} / {n} hari", { d: s.done, n: s.need });
  const stall = stallText(t, tx, s);
  return (
    <div className="rounded-xl border border-line bg-white/70 p-3 text-sm">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="font-semibold text-ink">{name}</span>
        {s.status === "done" ? (
          <span className="flex items-center gap-1 text-xs font-semibold text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            {s.unit === "items" ? t("Lengkap ✓ ({n} kempen produk)", { n: s.need }) : t("Sejarah lengkap ✓ ({n} hari)", { n: days })}
          </span>
        ) : (
          <span className="text-xs font-semibold tabular-nums text-ink">{s.pct}% · {count}</span>
        )}
      </div>
      <Bar pct={s.pct} status={s.status} label={name} />
      {s.status !== "done" && (
        <div className="mt-1.5 space-y-0.5 text-xs text-muted-fg">
          {stall ? (
            <p className="flex items-start gap-1 break-words text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{stall}</p>
          ) : eta(s.eta) ? <p>{eta(s.eta)}</p> : null}
          {s.step && (
            <p className="break-words">
              {s.source === "shop" ? t("Menarik TikTok Shop: {s}", { s: s.step }) : t("Menarik GMV Max: {s}", { s: s.step })}
            </p>
          )}
          {s.source === "creatives" && <p>{t("Menyemak status kreatif kempen produk 30 hari terakhir.")}</p>}
        </div>
      )}
      {s.accounts && s.accounts.length > 1 && (
        <div className="mt-2">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
            className="flex min-h-[40px] cursor-pointer items-center gap-1 rounded-lg px-1 text-xs font-semibold text-primary hover:underline">
            <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
            {open ? t("Sembunyi pecahan akaun iklan") : t("Lihat ikut akaun iklan ({n})", { n: s.accounts.length })}
          </button>
          {open && (
            <ul className="mt-1 space-y-2">
              {s.accounts.map((a, i) => (
                <li key={`${a.name}-${i}`} className="text-xs">
                  <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2">
                    <span className="pv min-w-0 break-all font-semibold text-ink">{a.name}</span>
                    <span className="tabular-nums text-muted-fg">
                      {a.finished ? <span className="font-semibold text-emerald-700">✓ {t("{n} hari", { n: a.need })}</span>
                        : <>{a.pct}% · {t("{d} / {n} hari", { d: a.done, n: a.need })}{a.cursor ? ` · ${t("sehingga {d}", { d: fmtDate(a.cursor) })}` : ""}</>}
                      {a.slow && !a.finished && <span className="ml-1 text-amber-700">· {t("perlahan")}</span>}
                    </span>
                  </div>
                  <Bar pct={a.pct} status={a.finished ? "done" : "running"} label={a.name} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** The Sambungan card bars for one card (shop, or ads + creatives). Renders nothing for demo / not connected. */
export function SyncBars({ sources }: { sources: SyncSource["source"][] }) {
  const sp = useSyncProgress();
  const refresh = sp?.refresh;
  // Opening Sambungan always shows fresh numbers (polling stops once nothing runs).
  useEffect(() => { refresh?.(); }, [refresh]);
  const list = (sp?.data?.sources ?? []).filter((s) => sources.includes(s.source));
  if (!list.length) return null;
  return <div className="mb-3 space-y-2">{list.map((s) => <SyncSourceBar key={s.source} s={s} />)}</div>;
}

/** Slim banner above every tab while any first sync still runs. */
export function SyncBanner({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const eta = useEta();
  const sp = useSyncProgress();
  const run = (sp?.data?.sources ?? []).filter((s) => s.status !== "done");
  if (!sp?.data?.running || !run.length) return null;
  const done = run.reduce((a, s) => a + (s.unit === "days" ? s.done : 0), 0);
  const need = run.reduce((a, s) => a + (s.unit === "days" ? s.need : 0), 0);
  const pct = need ? Math.min(99, Math.floor((done / need) * 100)) : Math.min(...run.map((s) => s.pct));
  const stalled = run.some((s) => s.status === "stalled");
  const rate = run.some((s) => s.stall === "rate");
  const queued = run.some((s) => s.stall === "queued");
  const cap = run.some((s) => s.stall === "cap");
  // Latest ETA among the running sources = when everything is in.
  const last = run.map((s) => s.eta).filter((x): x is string => !!x).sort().pop() ?? null;
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 text-sm ${stalled ? "border-amber-300 bg-amber-50 text-amber-900" : "border-sky-200 bg-sky-50 text-sky-900"}`}
      role="status">
      <History className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <b>{t("Sedang tarik sejarah data TikTok")}</b>{" "}
        <span className="tabular-nums">{pct}%</span>
        {" · "}
        {rate ? t("Tertangguh — TikTok hadkan permintaan, cuba semula 10 minit")
          : queued ? t("Dalam giliran — sejarah bermula bila tiba giliran; data hari ini sudah ditarik")
          : cap ? t("Dihentikan sementara — had harian TikTok hampir penuh; bersambung selepas 08:00 MYT")
          : stalled ? t("Tertangguh — sistem akan cuba semula secara automatik")
          : eta(last) ?? t("data lama muncul sedikit demi sedikit")}
      </span>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/80 sm:w-40" aria-hidden="true">
        <div className={`h-full rounded-full ${stalled ? "bg-amber-500" : "bg-sky-500"}`} style={{ width: `${Math.max(pct, 2)}%` }} />
      </div>
      <button type="button" className="min-h-[40px] cursor-pointer rounded-lg px-2 text-xs font-semibold underline-offset-2 hover:underline"
        onClick={() => goTab("sambungan")}>
        {t("Butiran di Sambungan")}
      </button>
    </div>
  );
}

/* ── "Dikemas kini X minit lalu" (every tab, next to the date filter) ── */

type FreshSrc = {
  source: "gmvmax" | "shop"; full_ok: string | null; live_ok: string | null;
  full_fails: number; live_fails: number; last_kind: string | null; reauth: boolean; paused?: boolean;
};
const SRC_NAME: Record<FreshSrc["source"], string> = { gmvmax: "GMV Max", shop: "Seller Center" };
/** ISO → "2026-12-17 01:12" Malaysia time. */
const mytStamp = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");

/**
 * Freshness of the brand's data: the oldest last SUCCESSFUL sync among its connected sources
 * (GMV Max, Seller Center). LIVE Sekarang also counts the 2-minute LIVE pull. Green / amber /
 * red: LIVE ≤3 / ≤10 / >10 min, other tabs ≤30 min / ≤2 h / >2 h — and always red when a
 * connection needs a reconnect or its last 3 runs failed, with the reason on one line.
 */
export function FreshnessTag({ live, goTab }: { live: boolean; goTab: (k: string) => void }) {
  const t = useT();
  const [d, setD] = useState<{ sources: FreshSrc[]; fails_red: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/brand/freshness", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (alive && j && Array.isArray(j.sources)) setD(j); })
        .catch(() => null);
    load();
    const poll = setInterval(load, live ? 30_000 : 60_000);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => { alive = false; clearInterval(poll); clearInterval(tick); };
  }, [live]);
  if (!d?.sources?.length) return null;
  // A source the brand disconnected on purpose (data kept) is frozen, not late: it is left out of
  // the colour and said once, in amber.
  const paused = d.sources.filter((s) => s.paused);
  const active = d.sources.filter((s) => !s.paused);

  const lastOk = (s: FreshSrc) => {
    const a = s.full_ok ? Date.parse(s.full_ok) : NaN;
    const b = live && s.live_ok ? Date.parse(s.live_ok) : NaN;
    const m = Math.max(Number.isFinite(a) ? a : -Infinity, Number.isFinite(b) ? b : -Infinity);
    return Number.isFinite(m) ? m : null;
  };
  const fails = (s: FreshSrc) => (live ? Math.max(s.live_fails, s.full_fails) : s.full_fails);
  const oldest = Math.min(...(active.length ? active : d.sources).map((s) => lastOk(s) ?? -Infinity));
  const mins = Number.isFinite(oldest) ? Math.max(0, (now - oldest) / 60_000) : Infinity;
  const [green, amber] = live ? [3, 10] : [30, 120];
  const reauth = active.some((s) => s.reauth);
  const failing = active.filter((s) => fails(s) >= (d.fails_red || 3));
  const red = active.length > 0 && (reauth || failing.length > 0 || mins > amber);
  const level = red ? "red" : mins <= green && active.length ? "green" : "amber";
  const cls = level === "red" ? "bg-danger/10 text-danger" : level === "amber" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700";
  const dot = level === "red" ? "bg-danger" : level === "amber" ? "bg-amber-500" : "bg-emerald-500";

  const ago = !Number.isFinite(mins) ? t("Belum pernah dikemas kini")
    : mins < 1 ? t("Dikemas kini baru tadi")
    : mins < 60 ? t("Dikemas kini {n} minit lalu", { n: Math.floor(mins) })
    : mins < 48 * 60 ? t("Dikemas kini {n} jam lalu", { n: Math.floor(mins / 60) })
    : t("Dikemas kini {n} hari lalu", { n: Math.floor(mins / 1440) });
  const tokenFail = failing.some((s) => s.last_kind === "token" || s.last_kind === "scope");
  const reason = !red ? null
    : reauth || tokenFail ? t("Perlu sambung semula TikTok — buka tab Sambungan")
    : failing.some((s) => s.last_kind === "rate") ? t("Tertangguh — TikTok hadkan permintaan, cuba semula 10 minit")
    : t("Tertangguh — sistem akan cuba semula secara automatik");
  const lines = d.sources.flatMap((s) => {
    const out = [`${SRC_NAME[s.source]}: ${s.full_ok ? `${mytStamp(s.full_ok)} MYT` : "—"}${s.paused ? ` (${t("diputuskan")})` : ""}`];
    if (live && !s.paused) out.push(`${SRC_NAME[s.source]} · LIVE: ${s.live_ok ? `${mytStamp(s.live_ok)} MYT` : "—"}`);
    return out;
  });

  return (
    <span className="relative flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
      {paused.length > 0 && (
        <button type="button" className="min-w-0 cursor-pointer text-left text-xs font-semibold text-amber-700 underline-offset-2 hover:underline"
          onClick={() => goTab("sambungan")}>{t("TikTok Ads diputuskan — data iklan dibekukan, sambung semula di Sambungan")}</button>
      )}
      {reason && (
        reauth || tokenFail ? (
          <button type="button" className="min-w-0 cursor-pointer text-left text-xs font-semibold text-danger underline-offset-2 hover:underline"
            onClick={() => goTab("sambungan")}>{reason}</button>
        ) : <span className="min-w-0 text-xs text-danger">{reason}</span>
      )}
      <button type="button" onClick={() => setOpen((v) => !v)} title={lines.join("\n")} aria-expanded={open}
        className={`chip min-h-[32px] cursor-pointer whitespace-nowrap ${cls}`}>
        <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
        {ago}
        <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <span className="absolute right-0 top-full z-30 mt-1 block w-max max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-white px-3 py-2 text-xs text-ink shadow-lg">
          <b className="mb-1 block">{t("Kemas kini terakhir")}</b>
          {lines.map((l) => <span key={l} className="block font-mono tabular-nums">{l}</span>)}
        </span>
      )}
    </span>
  );
}
