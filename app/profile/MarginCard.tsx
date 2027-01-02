"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Check, Loader2, Percent, Trash2 } from "lucide-react";
import { confirmDialog } from "@/lib/swal";
import { MY_FEES, breakEvenRoi, commissionFor, type Margin } from "@/lib/margin";
import { SHOP_FEES, type ShopType } from "@/lib/shopFees";

/**
 * Profile → "Margin kasar anggaran (%)" (brand logins, and admin editing as a brand). Optional and
 * empty by default; once set, Kempen GMV Max shows "ROI pulang modal" and "untung anggaran" per
 * campaign (hidden until then). Never shown to a granted marketer: it reveals product cost.
 */

type Resp = { margin: Margin | null; fees: typeof MY_FEES; actual_pct?: number | null };

const num = (s: string) => Number(s.trim().replace(",", "."));
const r2 = (n: number) => String(Math.round(n * 100) / 100);
const dmy = (d: string) => d.split("-").reverse().join("/");

export default function MarginCard() {
  const [d, setD] = useState<Resp | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [m, setM] = useState("");
  const [a, setA] = useState("");
  const [cat, setCat] = useState("");
  const [shop, setShop] = useState<ShopType>("MARKETPLACE");
  const [bxp, setBxp] = useState(false);
  const [c, setC] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const fill = (r: Resp) => {
    setD(r);
    setM(r.margin ? r2(r.margin.margin_pct) : "");
    setCat(r.margin?.fee_category ?? "");
    setShop(r.margin?.shop_type ?? "MARKETPLACE");
    setBxp(!!r.margin?.bxp);
    setC(r.margin?.coupon_pct ? r2(r.margin.coupon_pct) : "");
    setA(r.margin && r.margin.affiliate_pct > 0 ? r2(r.margin.affiliate_pct) : "");
  };
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/margin", { cache: "no-store" });
      if (r.status === 403) { setHidden(true); return; }
      if (!r.ok) throw new Error();
      fill(await r.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    load();
    // "Modal produk" below can set the margin from real costs.
    window.addEventListener("nl-margin", load);
    return () => window.removeEventListener("nl-margin", load);
  }, [load]);

  if (hidden) return null;
  if (failed && !d) {
    return (
      <section className="card flex flex-wrap items-center gap-3 text-sm text-danger" id="margin">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <span className="flex-1">Tidak dapat memuatkan tetapan margin.</span>
        <button type="button" className="btn-ghost !py-1" onClick={load}>Cuba lagi</button>
      </section>
    );
  }

  const mN = num(m), aN = a.trim() === "" ? 0 : num(a), cN = c.trim() === "" ? 0 : num(c);
  const valid = Number.isFinite(mN) && mN > 0 && mN <= 100 && Number.isFinite(aN) && aN >= 0 && aN < 100 && Number.isFinite(cN) && cN >= 0 && cN < 100;
  const cur: Margin = { margin_pct: mN, affiliate_pct: aN, fee_category: cat || null, shop_type: shop, bxp, coupon_pct: cN, actual_pct: d?.actual_pct ?? null, order_rm: d?.margin?.order_rm };
  // TikTok's statements already give every charge: the boxes that only served to work them out are not shown.
  const auto = d?.actual_pct != null;
  const com = commissionFor(cur);
  // Worked example at a RM100 order, so the brand sees what the number means before saving.
  const example = valid ? breakEvenRoi(cur, 100) : null;
  const fees = d?.fees ?? MY_FEES;

  async function save() {
    if (!valid) return setMsg({ ok: false, text: "Margin mesti antara 0 dan 100; komisen affiliate dan diskaun antara 0 dan 99 (boleh kosong)." });
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/brand/margin", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ margin_pct: mN, affiliate_pct: aN, fee_category: cat, shop_type: shop, bxp, coupon_pct: cN }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Gagal simpan");
      fill(j);
      setMsg({ ok: true, text: "Disimpan — tab Kempen GMV Max kini tunjuk ROI pulang modal & untung anggaran." });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Gagal simpan" });
    } finally {
      setBusy(false);
    }
  }
  async function clear() {
    if (!(await confirmDialog({
      title: "Kosongkan margin?",
      text: "ROI pulang modal & untung anggaran akan disembunyikan semula di tab Kempen GMV Max.",
      danger: true,
    }))) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/brand/margin", { method: "DELETE" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Gagal padam");
      fill(j);
      setMsg({ ok: true, text: "Margin dikosongkan." });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Gagal padam" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card scroll-mt-24" id="margin">
      <h2 className="mb-1 flex items-center gap-2 font-bold text-ink">
        <Percent className="h-4 w-4 text-primary" aria-hidden="true" />
        Margin kasar anggaran
        <span className="text-xs font-normal text-muted-fg">ROI pulang modal</span>
      </h2>
      <p className="mb-4 text-sm text-muted-fg">
        Pilihan. Bila diisi, tab Kempen GMV Max tunjuk <b className="text-ink">ROI pulang modal</b> dan{" "}
        <b className="text-ink">untung anggaran</b> setiap kempen. Kosong = tidak ditunjukkan.
      </p>
      {!d ? (
        <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Memuatkan…</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="label">Margin kasar anggaran (%)</span>
              <input className="input" inputMode="decimal" placeholder="cth. 70" value={m} disabled={busy}
                onChange={(e) => setM(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
              <span className="mt-1 block text-xs text-muted-fg">(harga jual − kos produk) ÷ harga jual</span>
            </label>
            {!auto && <label className="block">
              <span className="label">Komisen affiliate purata (%) <span className="font-normal text-muted-fg">· pilihan</span></span>
              <input className="input" inputMode="decimal" placeholder="0" value={a} disabled={busy}
                onChange={(e) => setA(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
              <span className="mt-1 block text-xs text-muted-fg">Isi jika kebanyakan jualan iklan melalui akaun affiliate.</span>
            </label>}
            {!auto && <label className="block">
              <span className="label">Kategori produk utama</span>
              <select className="input" value={cat} disabled={busy} onChange={(e) => setCat(e.target.value)}>
                <option value="">Pilih kategori</option>
                {Object.entries(SHOP_FEES).map(([g, l]) => (
                  <optgroup key={g} label={g}>
                    {Object.keys(l).map((k) => <option key={k} value={`${g}/${k}`}>{k}</option>)}
                  </optgroup>
                ))}
              </select>
              <span className="mt-1 block text-xs text-muted-fg">Nama sama seperti di Seller Center. Komisen TikTok ikut kategori.</span>
            </label>}
            <label className="block">
              <span className="label">Diskaun / kupon ditanggung kedai (%) <span className="font-normal text-muted-fg">· pilihan</span></span>
              <input className="input" inputMode="decimal" placeholder="0" value={c} disabled={busy}
                onChange={(e) => setC(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
              <span className="mt-1 block text-xs text-muted-fg">Purata potongan daripada harga jual. Kupon yang TikTok bayar tidak dikira.</span>
            </label>
            {!auto && <label className="block">
              <span className="label">Jenis kedai</span>
              <select className="input" value={shop} disabled={busy} onChange={(e) => setShop(e.target.value as ShopType)}>
                <option value="MARKETPLACE">Marketplace (kedai biasa)</option>
                <option value="MALL">Mall</option>
              </select>
            </label>}
            {!auto && <label className="flex items-start gap-2 self-center text-sm text-ink">
              <input type="checkbox" className="mt-1" checked={bxp} disabled={busy} onChange={(e) => setBxp(e.target.checked)} />
              <span>Kedai menyertai program BXP<span className="block text-xs text-muted-fg">Komisen lebih rendah, tetapi ada yuran BXP {fees.bxp_pct}%.</span></span>
            </label>}
          </div>

          {valid && (
            <p className={`mt-3 rounded-lg px-3 py-2 text-sm ${example == null ? "bg-red-50 font-semibold text-red-800" : "bg-sky-50 text-sky-900"}`}>
              {example == null
                ? "Pada margin ini yuran TikTok melebihi untung — tiada ROI yang pulang modal."
                : <>Contoh: pesanan RM100 → <b>ROI pulang modal ≈ {r2(example)}</b>. ROI target di bawah angka ini dijangka rugi.</>}
            </p>
          )}

          {auto ? <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">Automatik: semua caj TikTok, komisen affiliate dan pos = {d!.actual_pct}% jualan, daripada penyata bayaran 90 hari.</p>
          : <div className="mt-3 rounded-lg border border-line bg-muted/40 px-3 py-2 text-xs text-muted-fg">
            <p className="font-semibold text-ink">Yuran TikTok Shop Malaysia yang digunakan <span className="font-normal">(anggaran, disemak {dmy(fees.reviewed)})</span></p>
            <p className="mt-0.5">
              Komisen {com.pct}%{com.picked ? "" : " (kadar Skincare, sebab kategori belum dipilih)"} · Transaksi {fees.transaction_pct}%{bxp ? ` · BXP ${fees.bxp_pct}%` : ""} · Yuran platform RM{fees.platform_fee_base_rm.toFixed(2)} + SST
              (≈ RM{fees.platform_fee_rm.toFixed(2)}) setiap pesanan. SST sudah termasuk dalam peratus. Dikira atas harga selepas diskaun kedai. Sumber: TikTok Shop Seller Center Malaysia.
            </p>
          </div>}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="btn !py-2" disabled={busy || !valid} onClick={save}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}Simpan
            </button>
            {d.margin && (
              <button type="button" className="btn-ghost !py-2 text-danger" disabled={busy} onClick={clear}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />Kosongkan
              </button>
            )}
            {d.margin?.updated_at && (
              <span className="text-xs text-muted-fg">Dikemas kini {dmy(d.margin.updated_at.slice(0, 10))} {d.margin.updated_at.slice(11)}</span>
            )}
          </div>
          {msg && (
            <p className={`mt-2 flex items-center gap-1.5 text-sm ${msg.ok ? "text-emerald-700" : "text-danger"}`}>
              {msg.ok ? <Check className="h-4 w-4" aria-hidden="true" /> : <AlertCircle className="h-4 w-4" aria-hidden="true" />}{msg.text}
            </p>
          )}
        </>
      )}
    </section>
  );
}
