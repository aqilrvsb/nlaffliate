"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Calculator, Check, Loader2 } from "lucide-react";
import { fmtNum, fmtRM } from "@/lib/format";
import { useT } from "@/lib/lang";
import { commissionFor, feePct, takePct, priceFor, productLine, type CostSetup, type Margin } from "@/lib/margin";
import { toast } from "@/lib/swal";
import type { CostRow } from "@/lib/productCosts";

/**
 * Profile → "Modal produk & untung sebenar": the brand types the cost of one unit of each product once, plus the cost of
 * one order. Price, units, orders and ad spend come from our own data; the Summary tab then shows the profit.
 */
type Resp = { days: number; rows: CostRow[]; setup: CostSetup; fee: Margin; ads_pct: number; order_scale: number };
const SHOW = 15;
const num = (s: string) => { const n = Number(s.trim().replace(",", ".")); return s.trim() !== "" && Number.isFinite(n) ? n : null; };
const str = (n: number | null | undefined) => (n ? String(n) : "");

export default function ProductCostCard() {
  const t = useT();
  const [d, setD] = useState<Resp | null>(null);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState("");
  const [cost, setCost] = useState<Record<string, string>>({});
  const [s, setS] = useState({ packaging_rm: "", shipping_rm: "", other_rm: "", extra_pct: "", paylater_pct: "", target_pct: "", ads_sst: false });
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState("");

  const fill = useCallback((r: Resp) => {
    setD(r);
    setCost(Object.fromEntries(r.rows.map((x) => [x.id, x.cost == null ? "" : String(x.cost)])));
    setS({ packaging_rm: str(r.setup.packaging_rm), shipping_rm: str(r.setup.shipping_rm), other_rm: str(r.setup.other_rm), extra_pct: str(r.setup.extra_pct), paylater_pct: str(r.setup.paylater_pct), target_pct: str(r.setup.target_pct), ads_sst: r.setup.ads_sst });
  }, []);
  const load = useCallback(async () => {
    setError("");
    try {
      const r = await fetch("/api/brand/product-costs", { cache: "no-store" });
      if (r.status === 403) return setHidden(true);
      if (!r.ok) throw new Error();
      fill(await r.json());
    } catch { setError(t("Gagal memuatkan data.")); }
  }, [fill, t]);
  useEffect(() => { load(); }, [load]);

  if (hidden) return null;

  const setup: CostSetup = { packaging_rm: num(s.packaging_rm) ?? 0, shipping_rm: num(s.shipping_rm) ?? 0, other_rm: num(s.other_rm) ?? 0, extra_pct: num(s.extra_pct) ?? 0, paylater_pct: num(s.paylater_pct) ?? 0, ads_sst: s.ads_sst, target_pct: num(s.target_pct) };
  const fee: Margin | null = d && { ...d.fee, extra_pct: setup.extra_pct, paylater_pct: setup.paylater_pct };
  const auto = fee?.actual_pct != null;
  const rows = d?.rows ?? [], filled = rows.filter((r) => num(cost[r.id] ?? "") != null);
  const gmvAll = rows.reduce((a, r) => a + r.gmv, 0), gmvOk = filled.reduce((a, r) => a + r.gmv, 0);
  const cogs = filled.reduce((a, r) => a + r.units * num(cost[r.id])!, 0);
  const margin = gmvOk > 0 ? ((gmvOk - cogs) / gmvOk) * 100 : null;

  async function save() {
    if (!d) return;
    setBusy("save"); setError("");
    try {
      // Send only what changed, so an emptied box removes that product's cost.
      const costs = Object.fromEntries(rows.filter((r) => (cost[r.id] ?? "") !== (r.cost == null ? "" : String(r.cost))).map((r) => [r.id, cost[r.id] ?? ""]));
      const r = await fetch("/api/brand/product-costs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ costs, setup: s }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || t("Gagal menyimpan."));
      fill(j);
      toast(t("Disimpan. Untung rugi kini ada di tab Summary."));
    } catch (e: any) { setError(e?.message || t("Gagal menyimpan.")); }
    finally { setBusy(""); }
  }
  async function applyMargin() {
    if (!d || margin == null) return;
    setBusy("margin"); setError("");
    try {
      const f = d.fee;
      const r = await fetch("/api/brand/margin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ margin_pct: margin, affiliate_pct: f.affiliate_pct || "", fee_category: f.fee_category ?? "", shop_type: f.shop_type ?? "MARKETPLACE", bxp: !!f.bxp, coupon_pct: f.coupon_pct || "" }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || t("Gagal menyimpan."));
      window.dispatchEvent(new Event("nl-margin"));
      toast(t("Margin kasar dikemas kini."));
    } catch (e: any) { setError(e?.message || t("Gagal menyimpan.")); }
    finally { setBusy(""); }
  }

  const field = (k: "packaging_rm" | "shipping_rm" | "other_rm" | "extra_pct" | "paylater_pct" | "target_pct", label: string, hint: string) => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="input" inputMode="decimal" placeholder="0" value={s[k]} disabled={!!busy} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
      <span className="mt-1 block text-xs text-muted-fg">{hint}</span>
    </label>
  );

  return (
    <section className="card scroll-mt-24" id="modal">
      <h2 className="mb-1 flex items-center gap-2 font-bold text-ink"><Calculator className="h-4 w-4 text-primary" aria-hidden="true" />{t("Modal produk & untung sebenar")}</h2>
      <p className="mb-4 text-sm text-muted-fg">{t("Di sini hanya kos yang TikTok tak tahu. Harga, unit, order dan spend iklan diambil sendiri. Hasilnya keluar di tab Summary.")}</p>
      {!d ? (error
        ? <p className="flex items-center gap-2 text-sm text-danger"><AlertCircle className="h-4 w-4" aria-hidden="true" />{error}<button type="button" className="btn-ghost !py-1" onClick={load}>{t("Cuba lagi")}</button></p>
        : <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Memuatkan…")}</p>
      ) : (
        <>
          <p className={`mb-4 rounded-lg px-3 py-2 text-sm ${auto ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
            {auto ? t("Automatik: fee TikTok, komisen affiliate, caj program dan pos = {p}% jualan, daripada penyata bayaran 90 hari.", { p: takePct(fee!) })
              : <>{t("Sambung semula TikTok Shop sekali supaya fee, komisen affiliate dan pos diambil sendiri. Selepas itu ruangnya hilang daripada sini.")} <a href="/brand?tab=sambungan" className="font-semibold underline">{t("Buka Sambungan")}</a></>}
          </p>
          <h3 className="mb-2 text-sm font-bold text-ink">{t("1. Kos setiap order")}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {field("packaging_rm", t("Packaging setiap order (RM)"), t("Kotak, bubble wrap, pita."))}
            {!auto && field("shipping_rm", t("Pos ditanggung kedai (RM)"), t("Baki kos pos selepas subsidi dan bayaran pembeli."))}
            {field("other_rm", t("Kos lain setiap order (RM)"), t("Contoh: upah packing atau handling."))}
            {!auto && field("extra_pct", t("Caj program lain (%)"), t("Program TikTok lain yang anda sertai, selain BXP."))}
            {!auto && field("paylater_pct", t("Order guna TikTok PayLater (%)"), t("Fee transaksi PayLater 4.86%, berbanding 3.78% bayaran biasa."))}
            {field("target_pct", t("Margin bersih sasaran (%)"), t("Untuk cadangan harga jual di bawah."))}
          </div>
          <label className="mt-3 flex items-start gap-2 text-sm text-ink">
            <input type="checkbox" className="mt-1" checked={s.ads_sst} disabled={!!busy} onChange={(e) => setS({ ...s, ads_sst: e.target.checked })} />
            <span>{t("Tambah SST 8% pada spend iklan")}<span className="block text-xs text-muted-fg">{t("Tandakan jika invois iklan TikTok anda ada SST di atas spend.")}</span></span>
          </label>

          <h3 className="mb-1 mt-5 text-sm font-bold text-ink">{t("2. Modal seunit setiap produk")}</h3>
          <p className="mb-2 text-xs text-muted-fg">{t("Produk yang ada jualan {n} hari ini. Jika satu produk ada beberapa pilihan bundle, isi purata modal bagi satu unit terjual.", { n: d.days })}</p>
          {rows.length === 0 ? <p className="text-sm text-muted-fg">{t("Tiada jualan produk lagi.")}</p> : (
            <ul className="divide-y divide-black/5 rounded-lg border border-line">
              {(all ? rows : rows.slice(0, SHOW)).map((r) => {
                const c = num(cost[r.id] ?? "");
                // Below RM1 it is a free gift, not a product to price.
                const real = r.price >= 1, orders = r.orders * d.order_scale;
                const l = c != null && fee && real && r.units > 0 ? productLine(fee, setup, r.gmv, orders, r.units, c).before_ads / r.units : null;
                const want = c != null && fee && real && setup.target_pct ? priceFor(fee, setup, c, orders > 0 ? r.units / orders : 1, d.ads_pct * (setup.ads_sst ? 1.08 : 1), setup.target_pct) : null;
                return (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="line-clamp-2 text-sm font-semibold text-ink">{r.title}</p>
                      <p className="text-xs text-muted-fg">{t("Harga purata {p} · {u} unit", { p: fmtRM(r.price), u: fmtNum(r.units) })}</p>
                      {l != null && <p className={`text-xs font-semibold ${l < 0 ? "text-danger" : "text-emerald-700"}`}>{t("Untung sebelum iklan {v} seunit ({p}%)", { v: fmtRM(l), p: r.price > 0 ? ((l / r.price) * 100).toFixed(0) : "0" })}</p>}
                      {want != null && <p className="text-xs text-muted-fg">{t("Harga untuk margin {m}% selepas iklan: {v}", { m: setup.target_pct!, v: fmtRM(want) })}</p>}
                    </div>
                    <label className="flex items-center gap-1.5 text-sm text-muted-fg">RM
                      <input className="input !w-24 text-right" inputMode="decimal" aria-label={t("Modal seunit {p}", { p: r.title })} placeholder={t("modal")} value={cost[r.id] ?? ""} disabled={!!busy} onChange={(e) => setCost({ ...cost, [r.id]: e.target.value })} />
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {rows.length > SHOW && <button type="button" className="btn-ghost mt-2 text-sm" onClick={() => setAll(!all)}>{all ? t("Tunjuk kurang") : t("Tunjuk semua ({n})", { n: rows.length })}</button>}

          {margin != null && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">
              <span className="min-w-0 flex-1">{t("{n} produk sudah diisi, meliputi {c}% jualan. Margin kasar purata {m}%.", { n: filled.length, c: ((gmvOk / gmvAll) * 100).toFixed(0), m: margin.toFixed(1) })}</span>
              {margin > 0 && <button type="button" className="btn-ghost !py-1.5 text-xs" disabled={!!busy} onClick={applyMargin}>{t("Guna sebagai margin kasar")}</button>}
            </div>
          )}
          {fee && !auto && <p className="mt-3 text-xs text-muted-fg">{t("Fee TikTok yang dikira: {f}% dan RM0.54 setiap order, tidak termasuk komisen affiliate {a}%.", { f: feePct(fee).toFixed(2), a: fee.affiliate_pct || 0 })}{!commissionFor(fee).picked && ` ${t("Kategori produk belum dipilih, jadi kadar Skincare digunakan. Pilih kategori di kad Margin kasar.")}`}</p>}
          <button type="button" className="btn mt-3 !py-2" disabled={!!busy} onClick={save}>{busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}{t("Simpan modal")}</button>
          {error && <p className="mt-2 flex items-center gap-1.5 text-sm text-danger"><AlertCircle className="h-4 w-4" aria-hidden="true" />{error}</p>}
        </>
      )}
    </section>
  );
}
