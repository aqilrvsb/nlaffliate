"use client";

/**
 * Sambungan → "Akses TikTok terputus" (WP-02): the brand's open lost-access incidents (lib/accessAlerts.ts),
 * with the reconnect buttons. Anchor #akses (the bell link).
 */
import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { useT } from "@/lib/lang";
import { fmtDmHm } from "@/lib/format";
import { ReconnectAdsButton } from "./shellBits";

export type AccessAlert = {
  id: number; source: "gmvmax" | "shop"; kind: "token" | "scope" | "account" | "unauthorized";
  subject: string; subject_name: string | null; code: number | null; rules_off: number; opened_at: string;
};

export function AccessBanner({ alerts, rulesOff }: { alerts: AccessAlert[]; rulesOff: { gmv_max: number; ads: number } | null }) {
  const t = useT();
  useEffect(() => {
    if (!alerts.length || typeof window === "undefined" || window.location.hash !== "#akses") return;
    const el = document.getElementById("akses");
    if (el) setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }, [alerts.length]);
  if (!alerts.length) return null;
  const ads = alerts.some((a) => a.source === "gmvmax");
  const shop = alerts.some((a) => a.source === "shop");
  const gmvOff = rulesOff?.gmv_max ?? 0, adsOff = rulesOff?.ads ?? 0;
  const acct = (a: AccessAlert) => (a.subject_name && a.subject_name !== a.subject ? `${a.subject_name} (${a.subject})` : a.subject);
  const line = (a: AccessAlert) => {
    const at = { at: fmtDmHm(a.opened_at) };
    if (a.kind === "token") return a.source === "gmvmax"
      ? t("Token iklan TikTok ditolak sejak {at} — data iklan tidak dikemas kini.", at)
      : t("Token TikTok Shop ditolak sejak {at} — data kedai tidak dikemas kini.", at);
    if (a.kind === "scope") return a.source === "shop"
      ? t("TikTok Shop menolak kebenaran sejak {at}.", at)
      : a.subject ? t("TikTok menolak kebenaran untuk akaun {a} sejak {at}.", { ...at, a: acct(a) })
        : t("TikTok menolak kebenaran akaun iklan sejak {at}.", at);
    if (a.kind === "unauthorized")
      return t("Akaun iklan baru {a} dalam Business Center belum dibenarkan (dikesan {at}) — belanja iklannya belum masuk laporan.", { ...at, a: acct(a) });
    return t("Akaun {a} tiada lagi dalam senarai TikTok sejak {at} — data lama dikekalkan.", { ...at, a: acct(a) });
  };
  return (
    <div id="akses" role="alert" className="scroll-mt-20 rounded-2xl border border-red-300 bg-red-50 p-4 text-sm text-red-900">
      <p className="flex items-center gap-2 font-bold"><AlertTriangle className="h-4 w-4" aria-hidden="true" />{alerts.every((a) => a.kind === "unauthorized") ? t("Akaun iklan baru perlu dibenarkan") : t("Akses TikTok terputus")}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {alerts.map((a) => <li key={a.id} className="pv">{line(a)}</li>)}
      </ul>
      {(gmvOff > 0 || adsOff > 0) && (
        <p className="mt-2 font-semibold">
          {t("Peraturan automatik yang dimatikan — hidupkan semula selepas sambung semula:")}{" "}
          {gmvOff > 0 && <Link href="/brand?tab=gmv-rules" className="underline hover:text-red-700">{t("Peraturan Auto GMV Max ({n})", { n: gmvOff })}</Link>}
          {gmvOff > 0 && adsOff > 0 && " · "}
          {adsOff > 0 && <Link href="/brand?tab=ads-rules" className="underline hover:text-red-700">{t("Peraturan Auto Iklan TTAM ({n})", { n: adsOff })}</Link>}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {ads && <ReconnectAdsButton className="btn" />}
        {shop && <span className="text-xs">{t("TikTok Shop: guna butang sambung semula pada kad TikTok Shop di bawah.")}</span>}
        <span className="text-xs text-red-800">{t("Amaran ini hilang sendiri selepas data berjaya ditarik semula.")}</span>
      </div>
    </div>
  );
}
