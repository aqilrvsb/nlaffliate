"use client";

/**
 * WP-04 — "ROI pulang modal" next to the ROI target on GMV Max Create and Batch.
 * From the Profile margin (lib/margin.ts breakEvenRoi), with the products' price as the order value (PRODUCT) or
 * the brand's 30-day average LIVE order value (LIVE).
 * Brand logins only: /api/brand/margin refuses a granted marketer (the margin reveals product cost), so the
 * helper doesn't show for them. MYR stores only (the fees are TikTok Shop Malaysia's). Everything is an estimate.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { useT } from "@/lib/lang";
import { fmtRM } from "@/lib/format";
import { breakEvenRoi, type Margin } from "@/lib/margin";

export type BrandMargin = { state: "loading" | "hidden" | "none" | "set"; margin: Margin | null; live_aov?: number | null };

// One read per minute across the Create / Batch pages (a margin changed in Profile shows on the next visit).
let cached: { at: number; p: Promise<BrandMargin> } | null = null;
function readMargin(): Promise<BrandMargin> {
  if (!cached || Date.now() - cached.at > 60_000)
    cached = {
      at: Date.now(),
      p: fetch("/api/brand/margin", { cache: "no-store" })
        .then(async (r): Promise<BrandMargin> => {
          if (!r.ok) return { state: "hidden", margin: null };
          const j = await r.json().catch(() => null);
          const live = typeof j?.live_aov === "number" && j.live_aov > 0 ? j.live_aov : null;
          return j?.margin ? { state: "set", margin: j.margin as Margin, live_aov: live } : { state: "none", margin: null };
        })
        .catch((): BrandMargin => ({ state: "hidden", margin: null })),
    };
  return cached.p;
}

export function useBrandMargin(): BrandMargin {
  const [m, setM] = useState<BrandMargin>({ state: "loading", margin: null });
  useEffect(() => {
    let alive = true;
    void readMargin().then((x) => { if (alive) setM(x); });
    return () => { alive = false; };
  }, []);
  return m;
}

/** "39.90" or "29.90–49.90" → a typical price (the midpoint of a range), or null. */
export function priceOf(s: string | null | undefined): number | null {
  const n = String(s ?? "").split(/[–-]/).map((x) => Number(x.replace(/[^\d.]/g, ""))).filter((x) => Number.isFinite(x) && x > 0);
  return n.length ? n.reduce((a, b) => a + b, 0) / n.length : null;
}

/** The average typical price of some products (the order value for break-even), or null. */
export function avgPrice(prices: (string | null | undefined)[]): number | null {
  const n = prices.map(priceOf).filter((x): x is number => x != null);
  return n.length ? n.reduce((a, b) => a + b, 0) / n.length : null;
}

const up2 = (n: number) => Math.ceil(n * 100 - 1e-9) / 100;
const up1 = (n: number) => Math.ceil(n * 10 - 1e-9) / 10;

/**
 * Under an ROI target: the break-even ROI, a one-click "pulang modal + 20%" chip, and a red warning when the
 * typed target is below break-even. aov null → the per-order platform fee is left out (said in the note).
 */
export function BreakEvenHint({ m, cur, aov, roas, onSet, live = false }: {
  m: BrandMargin; cur: string; aov: number | null; roas: string; onSet: (v: string) => void;
  /** LIVE campaign: aov is the 30-day average LIVE order value, not a product price. */
  live?: boolean;
}) {
  const t = useT();
  if (cur !== "MYR" || m.state === "loading" || m.state === "hidden") return null;
  if (m.state === "none" || !m.margin)
    return (
      <p className="mt-1 text-[11px] text-muted-fg">
        {t("Isi margin di Profil untuk lihat ROI pulang modal.")}{" "}
        <Link href="/profile" className="font-semibold text-primary hover:underline">{t("Profil")}</Link>
      </p>
    );
  const mg = m.margin;
  const be = breakEvenRoi(mg, aov);
  if (be == null)
    return (
      <p className="mt-1 flex items-start gap-1.5 rounded-lg border border-red-300 bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-900">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t("Margin {m}% tidak cukup untuk tampung yuran TikTok — tiada ROI yang pulang modal (anggaran).", { m: mg.margin_pct })}
      </p>
    );
  const beR = up2(be);
  const buf = up1(be * 1.2);
  const r = Number(String(roas).replace(",", "."));
  const under = r > 0 && r < be;
  return (
    <div className="mt-1 space-y-1">
      <div className="flex flex-wrap items-center gap-1">
        <span className="chip bg-slate-100 text-slate-800">{t("Pulang modal ≈ {v}", { v: beR })}</span>
        <button type="button" className="chip bg-emerald-100 text-emerald-800 hover:bg-emerald-200" onClick={() => onSet(String(buf))}>
          {t("Pulang modal +20%: {v}", { v: buf })}
        </button>
      </div>
      <p className="text-[10px] leading-snug text-muted-fg">
        {aov != null
          ? live
            ? t("Anggaran: margin {m}%, yuran TikTok Shop MY, nilai pesanan purata LIVE 30 hari {p}.", { m: mg.margin_pct, p: fmtRM(aov) })
            : t("Anggaran: margin {m}%, yuran TikTok Shop MY, harga purata produk {p}.", { m: mg.margin_pct, p: fmtRM(aov) })
          : live
          ? t("Anggaran: margin {m}%, yuran TikTok Shop MY (belum ada pesanan LIVE 30 hari — yuran setiap pesanan tidak dikira).", { m: mg.margin_pct })
          : t("Anggaran: margin {m}%, yuran TikTok Shop MY (tiada harga produk — yuran setiap pesanan tidak dikira).", { m: mg.margin_pct })}
        {" "}{t("Pulang modal = ROI minimum supaya tidak rugi; Disyorkan = sasaran TikTok untuk skala.")}
      </p>
      {under && (
        <p className="flex items-start gap-1.5 rounded-lg border border-red-300 bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-900" role="alert">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t("ROI {v} bawah pulang modal ≈ {b} — setiap jualan iklan dijangka rugi (anggaran, margin {m}%).", { v: r, b: beR, m: mg.margin_pct })}
        </p>
      )}
    </div>
  );
}
