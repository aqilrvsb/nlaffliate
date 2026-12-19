"use client";

/* Label shortcuts for an ad-account picker (WP-05): click a label to tick its accounts (up to the picker's cap),
   click it again to untick them. Labels come from Iklan TTAM → Label; marketers may read them. Nothing here
   writes to TikTok. */

import { Check, Tag } from "lucide-react";
import { useT } from "@/lib/lang";
import { toast } from "@/lib/swal";
import { useJson } from "./kit";

export type AdsLabelLite = { id: number; name: string; advertiser_ids: string[] };

export function useAdsLabels() {
  return useJson<{ labels: AdsLabelLite[]; can_edit: boolean }>("/api/brand/ads/labels");
}

export function LabelQuickPick({ labels, available, sel, max, onChange, className = "" }: {
  labels: AdsLabelLite[]; available: string[]; sel: string[]; max: number; onChange: (s: string[]) => void; className?: string;
}) {
  const t = useT();
  const avail = new Set(available);
  // Only labels with at least one account this picker can show; the count is those accounts.
  const rows = labels.map((l) => ({ l, ids: l.advertiser_ids.filter((a) => avail.has(a)) })).filter((x) => x.ids.length > 0);
  if (!rows.length) return null;
  const toggle = (name: string, ids: string[]) => {
    if (ids.every((a) => sel.includes(a))) { onChange(sel.filter((a) => !ids.includes(a))); return; }
    const add = ids.filter((a) => !sel.includes(a));
    const room = Math.max(0, max - sel.length);
    if (add.length > room) {
      toast(t("Maksimum {m} akaun — {n} akaun label \"{l}\" tidak ditanda.", { m: max, n: add.length - room, l: name }), "error");
    }
    onChange([...sel, ...add.slice(0, room)]);
  };
  return (
    <div className={className}>
      <p className="mb-1 text-xs font-semibold text-muted-fg">{t("Pilih ikut label")}</p>
      <div className="flex flex-wrap gap-1.5">
        {rows.map(({ l, ids }) => {
          const on = ids.every((a) => sel.includes(a));
          return (
            <button key={l.id} type="button" aria-pressed={on} onClick={() => toggle(l.name, ids)}
              title={on ? t("Nyahtanda akaun label ini") : t("Tanda akaun label ini")}
              className={`inline-flex min-h-[32px] items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${on ? "border-violet-400 bg-violet-100 text-violet-900" : "border-line bg-white text-ink hover:bg-slate-50"}`}>
              {on ? <Check className="h-3 w-3" aria-hidden="true" /> : <Tag className="h-3 w-3" aria-hidden="true" />}{l.name}
              <span className="tabular-nums text-muted-fg">{ids.length}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
