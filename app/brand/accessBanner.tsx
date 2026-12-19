"use client";

/**
 * Sambungan → "Akses TikTok terputus" (WP-02): the brand's open lost-access incidents (lib/accessAlerts.ts),
 * with the reconnect buttons. Anchor #akses (the bell link).
 */
import { useEffect } from "react";
import { AlertTriangle } from "lucide-react";
import { useT } from "@/lib/lang";
import { ReconnectAdsButton } from "./tabsAds";

export type AccessAlert = {
  id: number; source: "gmvmax" | "shop"; kind: "token" | "scope" | "account";
  subject: string; subject_name: string | null; code: number | null; rules_off: number; opened_at: string;
};

export function AccessBanner({ alerts }: { alerts: AccessAlert[] }) {
  const t = useT();
  useEffect(() => {
    if (!alerts.length || typeof window === "undefined" || window.location.hash !== "#akses") return;
    const el = document.getElementById("akses");
    if (el) setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }, [alerts.length]);
  if (!alerts.length) return null;
  const ads = alerts.some((a) => a.source === "gmvmax");
  const shop = alerts.some((a) => a.source === "shop");
  const rules = alerts.reduce((n, a) => n + (a.rules_off || 0), 0);
  const acct = (a: AccessAlert) => (a.subject_name && a.subject_name !== a.subject ? `${a.subject_name} (${a.subject})` : a.subject);
  const line = (a: AccessAlert) => {
    const at = { at: a.opened_at };
    if (a.kind === "token") return a.source === "gmvmax"
      ? t("Token iklan TikTok ditolak sejak {at} — data iklan tidak dikemas kini.", at)
      : t("Token TikTok Shop ditolak sejak {at} — data kedai tidak dikemas kini.", at);
    if (a.kind === "scope") return a.source === "shop"
      ? t("TikTok Shop menolak kebenaran sejak {at}.", at)
      : a.subject ? t("TikTok menolak kebenaran untuk akaun {a} sejak {at}.", { ...at, a: acct(a) })
        : t("TikTok menolak kebenaran akaun iklan sejak {at}.", at);
    return t("Akaun {a} tiada lagi dalam senarai TikTok sejak {at} — data lama dikekalkan.", { ...at, a: acct(a) });
  };
  return (
    <div id="akses" role="alert" className="scroll-mt-20 rounded-2xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">
      <p className="flex items-center gap-2 font-bold"><AlertTriangle className="h-4 w-4" aria-hidden="true" />{t("Akses TikTok terputus")}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {alerts.map((a) => <li key={a.id} className="pv">{line(a)}</li>)}
      </ul>
      {rules > 0 && (
        <p className="mt-2 font-semibold">{rules === 1
          ? t("1 peraturan automatik telah dimatikan. Hidupkan semula di tab Peraturan Auto selepas sambung semula.")
          : t("{n} peraturan automatik telah dimatikan. Hidupkan semula di tab Peraturan Auto selepas sambung semula.", { n: rules })}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {ads && <ReconnectAdsButton className="btn" />}
        {shop && <span className="text-xs">{t("TikTok Shop: guna butang sambung semula pada kad TikTok Shop di bawah.")}</span>}
        <span className="text-xs text-red-800">{t("Amaran ini hilang sendiri selepas data berjaya ditarik semula.")}</span>
      </div>
    </div>
  );
}
