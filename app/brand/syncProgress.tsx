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
  stall: "rate" | "error" | "slow" | null; stall_text: string | null;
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
