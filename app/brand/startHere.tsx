"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, Circle, EyeOff, Hourglass, MessageCircle, Plug, RefreshCw, AlertTriangle } from "lucide-react";
import { useT } from "@/lib/lang";
import type { Onboarding, Step } from "@/lib/onboarding";
import { useJson } from "./kit";

const HIDE_KEY = "nl-start-here-hidden";
const WAITING = "Menunggu segerak pertama (10–15 min)";

/**
 * "Mula di sini" — the onboarding checklist at the top of the brand dashboard, from the same steps as
 * Admin → List Brand (lib/onboarding.ts). Shown until every required step is done; the WhatsApp report
 * is optional. Each step says what is wrong and has a button to fix it; "Semak semula" re-reads the
 * state. On a failed read the card hides — it never blocks the dashboard or spins forever.
 * "Sembunyi" hides it until the next unfinished step changes.
 */
export function StartHere({ goTab, here }: { goTab: (k: string) => void; here: string }) {
  const t = useT();
  const { data, loading, reload } = useJson<{ onboarding: Onboarding | null }>("/api/brand/onboarding");
  const o = data?.onboarding ?? null;
  const waiting = !!o && !o.complete && o.steps.some((s) => s.key === "data" && s.state === "todo" && s.note === WAITING);
  // While the first sync is pending, re-read every minute (only while the tab is visible).
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => { if (document.visibilityState === "visible") reload(); }, 60_000);
    return () => clearInterval(id);
  }, [waiting, reload]);
  const sig = o ? `${o.next}:${o.steps.map((s) => s.state).join("")}` : "";
  const [hiddenSig, setHiddenSig] = useState<string | null>(() => {
    try { return localStorage.getItem(HIDE_KEY); } catch { return null; }
  });
  const blocking = !!o && o.steps.some((s) => !s.optional && s.state !== "ok" && (s.key === "shop" || s.key === "ads"));
  const [open, setOpen] = useState<boolean | null>(null);
  if (!o || o.complete || hiddenSig === sig) return null;
  const isOpen = open ?? blocking;
  const left = o.steps.filter((s) => !s.optional && s.state !== "ok").length;
  const hide = () => {
    setHiddenSig(sig);
    try { localStorage.setItem(HIDE_KEY, sig); } catch { /* private mode */ }
  };
  const small = "btn-ghost !px-2.5 !py-1 text-xs";
  const LABEL: Record<Step["key"], string> = {
    shop: t("Sambung TikTok Seller Center dan pilih kedai"),
    ads: t("Sambung TikTok Ads — tanda SEMUA akaun iklan"),
    gmv: t("Semak GMV Max tersedia untuk kedai"),
    wa: t("Report WhatsApp automatik (pilihan)"),
    data: t("Data pertama masuk"),
  };
  const action = (s: Step) => {
    if (s.state === "ok") return null;
    if (s.key === "wa") {
      return <a href="/profile#report-whatsapp" className={small}><MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />{t("Profil")}</a>;
    }
    // waiting for the first sync, or for an earlier step: nothing to click here
    if ((s.key === "data" || s.key === "gmv") && s.state === "todo") return null;
    if (here === "sambungan") return null;
    return (
      <button type="button" className={small} onClick={() => goTab("sambungan")}>
        <Plug className="h-3.5 w-3.5" aria-hidden="true" />{t("Sambungan")}
      </button>
    );
  };
  return (
    <section className={`rounded-2xl border px-3 py-2 ${blocking ? "border-amber-300 bg-amber-50" : "glass"}`} aria-label={t("Mula di sini")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="flex min-h-[32px] cursor-pointer items-center gap-1.5 text-left text-sm font-extrabold text-ink"
          aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          {t("Mula di sini")} <span className="font-normal text-muted-fg">· {t("{n} lagi", { n: left })}</span>
          <ChevronDown className={`h-4 w-4 text-muted-fg transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
        <div className="flex items-center gap-1">
          <button type="button" className={small} onClick={reload} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Semak semula")}
          </button>
          <button type="button" className={small} onClick={hide}>
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />{t("Sembunyi")}
          </button>
        </div>
      </div>
      {isOpen && (
        <ol className="mt-1 space-y-1.5 pb-1">
          {o.steps.map((s, i) => {
            const note = s.note ? t(s.note, s.vars) : s.detail ?? null;
            return (
              <li key={s.key} className="flex flex-wrap items-center gap-2 text-sm">
                {s.state === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-label={t("Selesai")} />
                  : s.state === "warn" ? <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                  : s.note === WAITING ? <Hourglass className="h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
                  : <Circle className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />}
                <span className={`min-w-0 flex-1 basis-48 ${s.state === "ok" ? "text-muted-fg" : "text-ink"}`}>
                  {i + 1}. {LABEL[s.key]}
                  {note && <span className={`block text-xs ${s.state === "warn" ? "text-amber-900" : "text-muted-fg"}`}>{note}</span>}
                </span>
                {action(s)}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
