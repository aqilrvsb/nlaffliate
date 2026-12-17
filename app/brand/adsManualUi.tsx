"use client";

import { useT } from "@/lib/lang";
import type { SpAdgroupInfo } from "@/lib/adsSmart";
import { money } from "./tabsAds";

/**
 * Ads → Campaigns drawer, Manual campaigns: an ad group's delivery settings in plain words
 * (placement, schedule, bid, targeting summary) — read from /adgroup/get/, nothing editable here.
 */

/** TikTok location ids are GeoNames ids: the markets brands here target, by name. */
const COUNTRY: Record<string, string> = {
  "1733045": "Malaysia", "1880251": "Singapura", "1643084": "Indonesia", "1605651": "Thailand",
  "1820814": "Brunei", "1694008": "Filipina", "1562822": "Vietnam",
};
const PLACEMENT: Record<string, string> = {
  PLACEMENT_TIKTOK: "TikTok", PLACEMENT_PANGLE: "Pangle", PLACEMENT_GLOBAL_APP_BUNDLE: "Global App Bundle",
};
const age = (a: string) => {
  const m = a.match(/^AGE_(\d+)_(\d+)$/);
  if (m) return `${m[1]}–${m[2]}`;
  const p = a.match(/^AGE_(\d+)_MORE$/);
  return p ? `${p[1]}+` : a;
};

const SUB = "text-[10px] font-semibold uppercase tracking-wide text-muted-fg";

export function AdgroupSettings({ info, bidType, cur }: { info: SpAdgroupInfo; bidType: string | null; cur: string }) {
  const t = useT();
  const placement = info.placement_type === "PLACEMENT_TYPE_AUTOMATIC" || !info.placements.length
    ? t("Automatik (TikTok pilih)")
    : info.placements.map((p) => PLACEMENT[p] ?? p).join(", ");
  const schedule = info.end
    ? `${info.start ?? "—"} → ${info.end}`
    : info.start ? t("Mula {d}, tiada tarikh tamat", { d: info.start }) : "—";
  const bid = bidType === "BID_TYPE_CUSTOM" && info.bid != null ? t("Bida sendiri {v}", { v: money(info.bid, cur) }) : t("Kos terendah (tiada bida)");
  const where = info.locations.length
    ? info.locations.slice(0, 4).map((l) => (COUNTRY[l] ? t(COUNTRY[l]) : `ID ${l}`)).join(", ") + (info.locations.length > 4 ? ` +${info.locations.length - 4}` : "")
    : "—";
  const gender = info.gender === "GENDER_MALE" ? t("Lelaki") : info.gender === "GENDER_FEMALE" ? t("Perempuan") : t("Semua jantina");
  const ages = info.age_groups.length ? info.age_groups.map(age).join(", ") : t("Semua umur");
  const extra: string[] = [];
  if (info.auto_targeting) extra.push(t("Sasaran automatik"));
  if (info.audiences) extra.push(t("{n} audiens tersuai", { n: info.audiences }));
  if (info.excluded_audiences) extra.push(t("{n} audiens dikecualikan", { n: info.excluded_audiences }));
  if (info.interests) extra.push(t("{n} minat", { n: info.interests }));
  if (info.languages.length) extra.push(t("{n} bahasa", { n: info.languages.length }));
  const items: [string, string][] = [
    [t("Penempatan"), placement],
    [t("Jadual"), schedule + (info.dayparting ? ` · ${t("waktu tertentu sahaja")}` : "")],
    [t("Bida"), bid + (info.billing_event ? ` · ${info.billing_event}` : "")],
    [t("Lokasi"), where],
    [t("Umur & jantina"), `${ages} · ${gender}`],
  ];
  if (extra.length) items.push([t("Sasaran lain"), extra.join(" · ")]);
  if (info.scheduled_budget != null) items.push([t("Bajet mulai esok"), money(info.scheduled_budget, cur)]);
  return (
    <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-lg bg-white p-2 text-xs ring-1 ring-line sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className={SUB}>{k}</dt>
          <dd className="break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
