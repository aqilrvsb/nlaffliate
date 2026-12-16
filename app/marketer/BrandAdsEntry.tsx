"use client";

import { useEffect, useState } from "react";
import { Loader2, Rocket } from "lucide-react";
import { toast } from "@/lib/swal";

/**
 * Marketer sidebar → "Iklan Brand": brands that granted this marketer access to their ads
 * (brand Profile → "Akses Iklan Marketer"). Opening one shows only that brand's Run Iklan GMV /
 * Run Iklan TTAM tabs. Hidden when no brand has granted access (or the list can't load).
 */
type B = { id: number; name: string; staff_id: string | null };

export default function BrandAdsEntry() {
  const [brands, setBrands] = useState<B[]>([]);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/marketer/brand-ads", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (alive && Array.isArray(j?.brands)) setBrands(j.brands); })
      .catch(() => null);
    return () => { alive = false; };
  }, []);

  if (!brands.length) return null;

  async function open(b: B) {
    setBusy(b.id);
    try {
      const r = await fetch("/api/marketer/brand-ads", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand_user_id: b.id }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        toast(typeof j.error === "string" ? j.error : "Tidak dapat membuka iklan brand.", "error");
        return;
      }
      window.location.href = "/brand?tab=run-gmv";
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mb-3 rounded-xl border border-primary/20 bg-primary/5 p-2">
      <p className="mb-1 flex items-center gap-1.5 px-1 text-xs font-bold uppercase tracking-widest text-primary">
        <Rocket className="h-3.5 w-3.5" aria-hidden="true" />Iklan Brand
      </p>
      <div className="flex flex-col gap-1">
        {brands.map((b) => (
          <button key={b.id} type="button" disabled={busy != null} onClick={() => open(b)}
            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-semibold text-ink transition-colors duration-200 hover:bg-primary/10 disabled:opacity-60">
            <span className="min-w-0 truncate">{b.name}</span>
            {busy === b.id ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" /> : <span className="shrink-0 text-xs font-medium text-primary">Buka</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
