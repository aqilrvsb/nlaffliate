"use client";

import { CirclePlus, ExternalLink } from "lucide-react";
import { useT } from "@/lib/lang";
import { TTAM_SIGNUP_URL, isRealAdv, ttamAccountSettingsUrl, ttamPaymentUrl } from "@/lib/ttamUrls";

const LINK = "inline-flex items-center gap-1 whitespace-nowrap font-semibold text-primary hover:underline";

/**
 * Links into TikTok Ads Manager for one ad account. Nothing for demo accounts.
 *   (default)  "Pengebilan & baki" (billing page) + "Tetapan akaun" (account details & verification)
 *   only=info  "Tetapan bil" → the billing page (a new account's contract is completed there)
 *   only=topup "Tambah baki" → the billing page
 */
export function BillingLinks({ adv, only, className = "" }: { adv: string; only?: "info" | "topup"; className?: string }) {
  const t = useT();
  if (!isRealAdv(adv)) return null;
  const label = only === "info" ? "Tetapan bil" : only === "topup" ? "Tambah baki" : "Pengebilan & baki";
  return (
    <span className={`flex flex-wrap gap-x-3 gap-y-0.5 text-xs ${className}`}>
      <a href={ttamPaymentUrl(adv)} target="_blank" rel="noopener noreferrer" className={LINK}
        title={t("Buka Pengebilan akaun ini di TikTok Ads Manager (kaedah bayaran, maklumat bil, tambah baki)")}>
        {t(label)}<ExternalLink className="h-3 w-3" aria-hidden="true" />
      </a>
      {!only && (
        <a href={ttamAccountSettingsUrl(adv)} target="_blank" rel="noopener noreferrer" className={LINK}
          title={t("Buka Tetapan akaun ini di TikTok Ads Manager (butiran akaun, pengesahan akaun iklan)")}>
          {t("Tetapan akaun")}<ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      )}
    </span>
  );
}

const STEPS = [
  "Daftar di TikTok Ads Manager guna e-mel atau nombor telefon perniagaan.",
  "Isi maklumat perniagaan: nama syarikat, negara Malaysia, mata wang MYR dan zon waktu Kuala Lumpur. Mata wang dan zon waktu tidak boleh ditukar kemudian.",
  "Tetapkan kaedah bayaran (automatik atau manual) dan lengkapkan maklumat bil. Akaun kekal dalam semakan sehingga bil ditetapkan.",
  "Kembali ke sini dan tekan \"Sambung Akaun Iklan TikTok\" — log masuk dengan akaun yang sama.",
];

/** Short guide for brands that have no TikTok ad account yet. */
export function NoAdAccountGuide({ open = false, className = "" }: { open?: boolean; className?: string }) {
  const t = useT();
  return (
    <details open={open} className={`rounded-xl border border-line ${className}`}>
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2.5 text-sm font-bold text-ink">
        <CirclePlus className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        {t("Belum ada akaun iklan TikTok?")}
      </summary>
      <div className="border-t border-line/60 px-3 pb-3 pt-2 text-sm">
        <ol className="space-y-2">
          {STEPS.map((s, i) => (
            <li key={i} className="flex gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary">{i + 1}</span>
              <span className="text-muted-fg">{t(s)}</span>
            </li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-muted-fg">{t("Untuk GMV Max, akaun iklan ini juga perlu dipautkan kepada kedai TikTok Shop anda.")}</p>
        <a href={TTAM_SIGNUP_URL} target="_blank" rel="noopener noreferrer" className="btn-ghost mt-3 inline-flex !py-2">
          {t("Daftar di TikTok Ads Manager")}<ExternalLink className="h-4 w-4" aria-hidden="true" />
        </a>
      </div>
    </details>
  );
}
