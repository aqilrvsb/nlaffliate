"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, CheckCircle2, FlaskConical, Loader2, Lock, Package, Radio, Search, X, XCircle, Zap,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { GmvAccount } from "@/lib/adsControl";
import type { CreateType, IdentityOpt, ProductOpt, Recommend, StoreOpt, Usage } from "@/lib/adsCreate";
import { BeforeAfter, money } from "./tabsAds";
import { AccessNote, ProposedNote, commitText, useGateText, type AccessInfo } from "./adsAccessUi";
import { useEscClose } from "./kit";
import { ShopProductsMore, useShopProducts } from "./useShopProducts";

/**
 * "Kempen baharu" — GMV Max create wizard: 1 jenis + akaun + kedai → 2 apa dipromosi →
 * 3 bajet, ROI target, nama, jadual → semak → sahkan (lib/adsWrite.ts; dry_run = log sahaja).
 * Every TikTok read happens when the person opens a step; nothing is created without "Sahkan".
 */

type Gate = { allowed: boolean; reason: string; reasonKey?: string | null; mode: string; demo: boolean };
type Info = { source: "tiktok" | "demo" | "none"; note: string | null; currency: string; tz: string; advertiser_name: string; gate: Gate };
type StoresPayload = Info & { stores: StoreOpt[]; request_id?: string };
type StorePayload = Info & {
  store: StoreOpt; identities: IdentityOpt[]; products?: ProductOpt[]; products_total_page?: number; products_total?: number | null;
  usage?: Usage; recommend?: Recommend;
};
type Preview = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  request: { path: string; body: unknown }; gate: Gate; recommend: Recommend; currency: string; tz: string; source: string; access?: AccessInfo;
};
type Result = { status: "dry_run" | "ok" | "error" | "blocked" | "proposed"; code: number | null; message: string | null; requestId: string | null; verified: unknown };

export const ddmm = () => {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
};
export const at = (id: IdentityOpt) => (id.user_name ? `@${id.user_name}` : id.display_name ?? id.identity_id);

export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: "no-store" });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof d.error === "string" ? d.error : "");
  return d as T;
}

export function storeReason(s: StoreOpt, t: TFn) {
  if (s.reason === "not_available") return t("Kedai ini tidak layak untuk GMV Max.");
  if (s.reason === "other_exclusive") return t("Hanya akaun iklan {a} boleh cipta kempen GMV Max untuk kedai ini.", { a: s.exclusive_name ?? "—" });
  if (s.reason === "no_exclusive") return t("Akaun iklan ini belum diberi kebenaran eksklusif GMV Max untuk kedai ini — urus di TikTok Ads Manager.");
  return null;
}

export function Avatar({ src, name }: { src: string | null; name: string }) {
  const [bad, setBad] = useState(false);
  return src && !bad ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" className="pv h-8 w-8 shrink-0 rounded-full object-cover" onError={() => setBad(true)} referrerPolicy="no-referrer" />
  ) : (
    <span className="pv flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary" aria-hidden="true">
      {name.replace(/^@/, "").slice(0, 1).toUpperCase()}
    </span>
  );
}

export function CreateWizard({ accounts, onClose, onDone, initialType }: {
  accounts: GmvAccount[]; onClose: () => void; onDone: () => void;
  /** Pre-picked campaign type (the beginner checklist's "Kempen baharu" → PRODUCT). */
  initialType?: CreateType;
}) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const [step, setStep] = useState<1 | 2 | 3 | "review" | "done">(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Step 1
  const [type, setType] = useState<CreateType>(initialType ?? "LIVE");
  const [adv, setAdv] = useState(accounts[0]?.advertiser_id ?? "");
  const [stores, setStores] = useState<StoresPayload | null>(null);
  const [storeId, setStoreId] = useState("");
  // Step 2
  const [sp, setSp] = useState<StorePayload | null>(null);
  const [liveId, setLiveId] = useState("");
  const [vidIds, setVidIds] = useState<string[]>([]);
  const [pmode, setPmode] = useState<"ALL" | "CUSTOM">("CUSTOM");
  const [spus, setSpus] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const shop = useShopProducts(adv, storeId, type === "PRODUCT" ? sp : null, q);
  const [aff, setAff] = useState(true);
  // Step 3
  const [rec, setRec] = useState<Recommend>(null);
  const [budget, setBudget] = useState("");
  const [roas, setRoas] = useState("");
  const [name, setName] = useState("");
  const [nameAuto, setNameAuto] = useState(true);
  const [startOn, setStartOn] = useState(false);
  const [start, setStart] = useState("");
  const [endOn, setEndOn] = useState(false);
  const [end, setEnd] = useState("");
  // Review / done
  const [pv, setPv] = useState<Preview | null>(null);
  const [res, setRes] = useState<Result | null>(null);

  const cur = stores?.currency ?? accounts.find((a) => a.advertiser_id === adv)?.currency ?? "MYR";

  // Step 1: the account's shops.
  useEffect(() => {
    if (!adv) return;
    let gone = false;
    setStores(null); setStoreId(""); setErr(""); setBusy(true);
    getJson<StoresPayload>(`/api/brand/ads/gmv/create?part=stores&advertiser_id=${encodeURIComponent(adv)}`)
      .then((d) => {
        if (gone) return;
        setStores(d);
        const ok = d.stores.filter((s) => s.usable);
        if (ok.length === 1) setStoreId(ok[0].store_id);
      })
      .catch((e) => { if (!gone) setErr(e?.message ? tx(e.message) : t("Gagal memuatkan data.")); })
      .finally(() => { if (!gone) setBusy(false); });
    return () => { gone = true; };
  }, [adv, t, tx]);

  useEscClose(onClose, busy);

  const goStep2 = async () => {
    setBusy(true); setErr("");
    try {
      const d = await getJson<StorePayload>(`/api/brand/ads/gmv/create?part=store&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=${type}`);
      setSp(d);
      setLiveId("");
      setVidIds(d.identities.filter((i) => i.product_ok).slice(0, 20).map((i) => i.identity_id));
      setPmode(d.usage?.promote_all ? "ALL" : "CUSTOM");
      setSpus([]); setQ("");
      setStep(2);
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Gagal memuatkan data."));
    } finally {
      setBusy(false);
    }
  };

  const autoName = () => {
    if (type === "LIVE") {
      const id = sp?.identities.find((i) => i.identity_id === liveId);
      return `LIVE GMV Max · ${id ? at(id) : ""} · ${ddmm()}`;
    }
    return `Product GMV Max · ${pmode === "ALL" ? t("Semua produk") : t("{n} produk", { n: spus.length })} · ${ddmm()}`;
  };

  const goStep3 = async () => {
    setBusy(true); setErr("");
    try {
      let r: Recommend = null;
      if (type === "PRODUCT" && pmode === "ALL") r = sp?.recommend ?? null;
      else {
        const qs = type === "LIVE" ? `identity_id=${encodeURIComponent(liveId)}` : `spus=${encodeURIComponent(spus.join(","))}`;
        r = (await getJson<{ recommend: Recommend }>(`/api/brand/ads/gmv/create?part=recommend&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=${type}&${qs}`)).recommend;
      }
      setRec(r);
      if (!budget && r?.budget != null) setBudget(String(r.budget));
      if (!roas && r?.roas_bid != null) setRoas(String(r.roas_bid));
      if (nameAuto || !name) { setName(autoName()); setNameAuto(true); }
      setStep(3);
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Gagal memuatkan data."));
    } finally {
      setBusy(false);
    }
  };

  const value = () => ({
    advertiser_id: adv, store_id: storeId, type, campaign_name: name, budget: Number(budget), roas_bid: Number(roas),
    identity_ids: type === "LIVE" ? [liveId] : vidIds, product_mode: pmode, spus, affiliate_posts: aff,
    start_local: startOn ? start : "", end_local: endOn ? end : "", request_id: stores?.request_id ?? "",
  });

  const post = async (stepName: "preview" | "commit") => {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/brand/ads/gmv/create", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step: stepName, value: value() }),
      });
      const d = await r.json().catch(() => ({}));
      if (stepName === "preview") {
        if (!r.ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menyemak perubahan."));
        setPv(d); setStep("review");
      } else {
        if (!d.result) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menghantar perubahan."));
        setRes(d.result); setStep("done"); onDone();
      }
    } catch (e: any) {
      setErr(e?.message || t("Gagal menyemak perubahan."));
    } finally {
      setBusy(false);
    }
  };

  // Why "Seterusnya" / "Semak" is greyed (beginner hint under the button).
  const block = useMemo(() => {
    if (step === 1) {
      if (!adv) return t("Pilih akaun iklan untuk teruskan.");
      if (stores?.source === "none") return stores.note ?? t("Sambung semula akaun iklan TikTok untuk mencipta kempen GMV Max.");
      if (!storeId) return t("Pilih kedai untuk teruskan.");
    }
    if (step === 2 && sp) {
      if (type === "LIVE" && !liveId) return t("Pilih satu akaun TikTok untuk LIVE untuk teruskan.");
      if (type === "PRODUCT" && pmode === "CUSTOM" && !spus.length) return t("Pilih sekurang-kurangnya satu produk untuk teruskan.");
    }
    if (step === 3) {
      if (!(Number(budget) > 0)) return t("Isi bajet harian untuk teruskan.");
      if (!(Number(roas) > 0)) return t("Isi ROI target untuk teruskan.");
      if (!name.trim()) return t("Isi nama kempen untuk teruskan.");
      if (startOn && !start) return t("Pilih masa mula, atau tutup pilihan masa mula.");
      if (endOn && !end) return t("Pilih masa tamat, atau tutup pilihan masa tamat.");
    }
    return "";
  }, [step, adv, stores, storeId, sp, type, liveId, pmode, spus, budget, roas, name, startOn, start, endOn, end, t]);

  const prods = useMemo(() => shop.products.filter(shop.match).sort((a, b) => Number(b.usable) - Number(a.usable)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [shop.products, shop.match]);
  const liveList = useMemo(() => [...(sp?.identities ?? [])].sort((a, b) => Number(b.live_ok) - Number(a.live_ok)), [sp]);
  const vidList = useMemo(() => (sp?.identities ?? []).filter((i) => i.product_ok), [sp]);

  const title = t("Kempen GMV Max baharu");
  const stepNo = step === 1 ? 1 : step === 2 ? 2 : step === 3 ? 3 : 4;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="flex max-h-[94vh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-extrabold text-ink">{title}</p>
            {step !== "done" && (
              <p className="text-xs text-muted-fg">
                {t("Langkah {n} daripada 4", { n: stepNo })} · {stepNo === 1 ? t("Jenis & kedai") : stepNo === 2 ? (type === "LIVE" ? t("Akaun LIVE") : t("Produk & video")) : stepNo === 3 ? t("Bajet & ROI") : t("Semak")}
              </p>
            )}
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} disabled={busy} aria-label={t("Tutup")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800">{err}</p>}

          {step === 1 && (
            <>
              <fieldset>
                <legend className="label">{t("Jenis kempen")}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(["LIVE", "PRODUCT"] as const).map((k) => (
                    <button key={k} type="button" aria-pressed={type === k} onClick={() => setType(k)}
                      className={`rounded-xl border-2 px-3 py-2 text-left ${type === k ? "border-primary bg-primary/5" : "border-line bg-white"}`}>
                      <span className="flex items-center gap-2 font-bold text-ink">
                        {k === "LIVE" ? <Radio className="h-4 w-4 text-primary" aria-hidden="true" /> : <Package className="h-4 w-4 text-primary" aria-hidden="true" />}
                        {k === "LIVE" ? t("Iklan LIVE") : t("Iklan produk")}
                      </span>
                      <span className="block text-xs text-muted-fg">
                        {k === "LIVE" ? t("Tolak penonton ke LIVE satu akaun TikTok.") : t("TikTok pilih video dan produk terbaik untuk dijual.")}
                      </span>
                      <span className="block text-[11px] text-muted-fg/80">{k === "LIVE" ? "LIVE GMV Max" : "Product GMV Max"}</span>
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="block">
                <span className="label">{t("Akaun iklan")}</span>
                <select className="input pv" value={adv} onChange={(e) => setAdv(e.target.value)}>
                  {accounts.map((a) => <option key={a.advertiser_id} value={a.advertiser_id}>{a.advertiser_name}</option>)}
                </select>
              </label>
              <fieldset>
                <legend className="label">{t("Kedai")}</legend>
                {busy && !stores && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kedai…")}</p>}
                {stores?.source === "none" && <p className="rounded-lg bg-slate-100 px-3 py-2 text-slate-800">{stores.note}</p>}
                {stores && stores.source !== "none" && !stores.stores.length && <p className="text-muted-fg">{t("Tiada kedai TikTok untuk akaun iklan ini.")}</p>}
                <div className="space-y-1.5">
                  {stores?.stores.map((s) => (
                    <label key={s.store_id} className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${s.usable ? "cursor-pointer border-line" : "cursor-not-allowed border-line bg-slate-50 opacity-80"} ${storeId === s.store_id ? "border-primary bg-primary/5" : ""}`}>
                      <input type="radio" name="store" className="mt-1 h-4 w-4" disabled={!s.usable} checked={storeId === s.store_id} onChange={() => setStoreId(s.store_id)} />
                      <span className="min-w-0">
                        <span className="pv block font-semibold text-ink">{s.store_name}</span>
                        <span className="block text-xs text-muted-fg">ID {s.store_id}</span>
                        {!s.usable && <span className="block text-xs text-amber-800">{storeReason(s, t)}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}

          {step === 2 && sp && type === "LIVE" && (
            <fieldset>
              <legend className="label">{t("Akaun TikTok untuk LIVE")}</legend>
              <p className="mb-2 text-xs text-muted-fg">{t("Satu kempen LIVE untuk satu akaun. Akaun yang sudah ada kempen LIVE aktif tidak boleh dipilih.")}</p>
              {!liveList.length && <p className="text-muted-fg">{t("Tiada akaun TikTok untuk kedai ini.")}</p>}
              <div className="space-y-1.5">
                {liveList.map((i) => (
                  <label key={i.identity_id} className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${i.live_ok ? "cursor-pointer" : "cursor-not-allowed bg-slate-50 opacity-80"} ${liveId === i.identity_id ? "border-primary bg-primary/5" : "border-line"}`}>
                    <input type="radio" name="live" className="h-4 w-4" disabled={!i.live_ok} checked={liveId === i.identity_id} onChange={() => setLiveId(i.identity_id)} />
                    <Avatar src={i.avatar} name={at(i)} />
                    <span className="min-w-0 flex-1">
                      <span className="pv block truncate font-semibold text-ink">{at(i)}</span>
                      {i.display_name && i.display_name !== i.user_name && <span className="pv block truncate text-xs text-muted-fg">{i.display_name}</span>}
                      {i.shop_ads && <span className="block text-xs text-amber-800">{t("Juga digunakan oleh Shopping Ads lain")}</span>}
                    </span>
                    <span className={`chip shrink-0 ${i.live_ok ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>
                      {i.live_ok ? t("Tersedia") : i.live_reason === "OCCUPIED" ? t("Sudah ada kempen LIVE") : i.live_reason === "UNAUTHORIZED" ? t("Belum dibenarkan") : t("Tidak tersedia")}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {step === 2 && sp && type === "PRODUCT" && (
            <>
              <fieldset className="space-y-1.5">
                <legend className="label">{t("Produk untuk dipromosi")}</legend>
                <label className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${sp.usage?.promote_all ? "cursor-pointer" : "cursor-not-allowed bg-slate-50 opacity-80"} ${pmode === "ALL" ? "border-primary bg-primary/5" : "border-line"}`}>
                  <input type="radio" name="pmode" className="mt-1 h-4 w-4" disabled={!sp.usage?.promote_all} checked={pmode === "ALL"} onChange={() => setPmode("ALL")} />
                  <span>
                    <span className="block font-semibold text-ink">{t("Semua produk")}</span>
                    <span className="block text-xs text-muted-fg">{sp.usage?.promote_all ? t("TikTok pilih produk terbaik dari seluruh kedai.") : t("TikTok tidak membenarkan \"Semua produk\" untuk kedai ini sekarang — pilih produk tertentu.")}</span>
                  </span>
                </label>
                <label className={`flex items-start gap-2 rounded-xl border px-3 py-2 cursor-pointer ${pmode === "CUSTOM" ? "border-primary bg-primary/5" : "border-line"}`}>
                  <input type="radio" name="pmode" className="mt-1 h-4 w-4" checked={pmode === "CUSTOM"} onChange={() => setPmode("CUSTOM")} />
                  <span>
                    <span className="block font-semibold text-ink">{t("Pilih produk")}</span>
                    <span className="block text-xs text-muted-fg">{t("Maksimum 400 produk. Produk dalam kempen GMV Max lain tidak boleh dipilih.")}</span>
                  </span>
                </label>
              </fieldset>
              {pmode === "CUSTOM" && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <label className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
                      <input className="input !py-1.5 !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari produk")} aria-label={t("Cari produk")} />
                    </label>
                    <span className="shrink-0 text-xs font-semibold text-muted-fg">{t("{n}/400 dipilih", { n: spus.length })}</span>
                  </div>
                  {!prods.length && !shop.searchBusy && <p className="text-muted-fg">{t("Tiada produk dijumpai.")}</p>}
                  <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
                    {prods.map((p) => {
                      const on = spus.includes(p.spu);
                      return (
                        <label key={p.spu} className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${p.usable ? "cursor-pointer" : "cursor-not-allowed bg-slate-50 opacity-75"} ${on ? "border-primary bg-primary/5" : "border-line"}`}>
                          <input type="checkbox" className="h-4 w-4" disabled={!p.usable || (!on && spus.length >= 400)} checked={on}
                            onChange={(e) => setSpus((s) => (e.target.checked ? [...s, p.spu] : s.filter((x) => x !== p.spu)))} />
                          {p.image
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={p.image} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" referrerPolicy="no-referrer" />
                            : <span className="h-9 w-9 shrink-0 rounded-md bg-slate-100" aria-hidden="true" />}
                          <span className="min-w-0 flex-1">
                            <span className="pv line-clamp-2 text-xs font-semibold text-ink">{p.title}</span>
                            <span className="block text-[11px] text-muted-fg">
                              {p.price ? `${p.currency ?? ""} ${p.price}` : ""}{p.sales != null ? ` · ${t("{n} terjual", { n: p.sales })}` : ""}
                            </span>
                            {p.shop_ads && p.usable && <span className="block text-[11px] text-amber-800">{t("Juga digunakan oleh Shopping Ads lain")}</span>}
                          </span>
                          {!p.usable && (
                            <span className="chip shrink-0 bg-slate-100 text-slate-700">{p.reason === "OCCUPIED" ? t("Dalam kempen lain") : t("Tidak tersedia")}</span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                  <ShopProductsMore shop={shop} />
                </div>
              )}
              <fieldset>
                <legend className="label">{t("Video dari akaun TikTok")}</legend>
                <p className="mb-1.5 text-xs text-muted-fg">{t("TikTok pilih video terbaik dari akaun ini (maksimum 20). Tiada pilihan = gambar produk sahaja.")}</p>
                {!vidList.length && <p className="text-muted-fg">{t("Tiada akaun TikTok yang tersedia untuk Product GMV Max.")}</p>}
                <div className="flex flex-wrap gap-1.5">
                  {vidList.map((i) => {
                    const on = vidIds.includes(i.identity_id);
                    return (
                      <button key={i.identity_id} type="button" aria-pressed={on} disabled={!on && vidIds.length >= 20}
                        onClick={() => setVidIds((s) => (on ? s.filter((x) => x !== i.identity_id) : [...s, i.identity_id]))}
                        className={`pv rounded-full border px-2.5 py-1 text-xs font-semibold ${on ? "border-primary bg-primary text-primary-fg" : "border-line bg-white text-ink"}`}>
                        {at(i)}
                      </button>
                    );
                  })}
                </div>
                <label className="mt-2 flex items-center gap-2 text-xs font-semibold text-ink">
                  <input type="checkbox" className="h-4 w-4" checked={aff} onChange={(e) => setAff(e.target.checked)} />
                  {t("Benarkan video affiliate juga")}
                </label>
              </fieldset>
            </>
          )}

          {step === 3 && (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block">
                  <span className="label">{t("Bajet harian ({c})", { c: cur })}</span>
                  <input className="input text-lg font-bold tabular-nums" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} />
                  {rec?.budget != null && (
                    <button type="button" className="mt-1 text-xs font-semibold text-primary underline" onClick={() => setBudget(String(rec.budget))}>
                      {t("Disyorkan TikTok: {v} — guna", { v: money(rec.budget, cur) })}
                    </button>
                  )}
                </label>
                <label className="block">
                  <span className="label">{t("ROI target")}</span>
                  <input className="input text-lg font-bold tabular-nums" inputMode="decimal" value={roas} onChange={(e) => setRoas(e.target.value)} />
                  {rec?.roas_bid != null && (
                    <button type="button" className="mt-1 text-xs font-semibold text-primary underline" onClick={() => setRoas(String(rec.roas_bid))}>
                      {t("Disyorkan TikTok: {v} — guna", { v: rec.roas_bid })}
                    </button>
                  )}
                  <span className="block text-[11px] text-muted-fg">{t("Contoh: 3 = sasaran jualan RM3 untuk setiap RM1 iklan.")}</span>
                </label>
              </div>
              {rec == null && <p className="text-xs text-muted-fg">{t("Tiada cadangan TikTok untuk pilihan ini — isi sendiri.")}</p>}
              <label className="block">
                <span className="label">{t("Nama kempen")}</span>
                <input className="input pv" value={name} maxLength={512} onChange={(e) => { setName(e.target.value); setNameAuto(false); }} />
              </label>
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <p className="text-xs font-semibold text-muted-fg">{t("Jadual kempen")}</p>
                <p className="font-semibold text-ink">
                  {startOn ? t("Mula pada masa dipilih") : t("Mula serta-merta")} · {endOn ? t("tamat pada masa dipilih") : t("berterusan")}
                </p>
              </div>
              <details className="rounded-lg border border-line px-3 py-2">
                <summary className="cursor-pointer text-xs font-semibold text-muted-fg">{t("Tetapan lanjutan")}</summary>
                <div className="mt-2 space-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4" checked={startOn} onChange={(e) => setStartOn(e.target.checked)} />{t("Mula pada tarikh & masa")}
                  </label>
                  {startOn && <input type="datetime-local" className="input" value={start} onChange={(e) => setStart(e.target.value)} aria-label={t("Masa mula")} />}
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="h-4 w-4" checked={endOn} onChange={(e) => setEndOn(e.target.checked)} />{t("Tamat pada tarikh & masa")}
                  </label>
                  {endOn && <input type="datetime-local" className="input" value={end} onChange={(e) => setEnd(e.target.value)} aria-label={t("Masa tamat")} />}
                  <p className="text-[11px] text-muted-fg">{t("Masa ikut zon waktu akaun iklan ({tz}).", { tz: stores?.tz ?? "—" })}</p>
                </div>
              </details>
              {!startOn && (
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Kempen akan aktif serta-merta selepas disahkan dan mula berbelanja.")}
                </p>
              )}
            </>
          )}

          {step === "review" && pv && (
            <>
              <p className="font-semibold text-ink">{t("Semak kempen sebelum sahkan")}</p>
              <BeforeAfter before={pv.before} after={pv.after} cur={pv.currency} />
              {pv.warnings.length > 0 && (
                <ul className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  {pv.warnings.map((w) => (
                    <li key={w} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{w}</li>
                  ))}
                </ul>
              )}
              <details className="rounded-lg border border-line px-3 py-2 text-xs">
                <summary className="cursor-pointer font-semibold text-muted-fg">{t("Permintaan tepat ke TikTok")}</summary>
                <p className="mt-2 font-mono text-ink">POST {pv.request.path}</p>
                <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-2 font-mono text-[11px] text-ink">{JSON.stringify(pv.request.body, null, 2)}</pre>
              </details>
              <AccessNote access={pv.access} />
              {!pv.gate.allowed ? (
                <p className="rounded-lg bg-slate-100 px-3 py-2 text-slate-800">{gateText(pv.gate.reasonKey, pv.gate.reason)}</p>
              ) : pv.access?.decision === "proposal" ? null : pv.gate.mode !== "live" || pv.gate.demo ? (
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("Mod ujian — tiada kempen dicipta di TikTok. Tindakan ini hanya direkod dalam log.")}
                </p>
              ) : (
                <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                  <Zap className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("Selepas disahkan, kempen ini dicipta terus di TikTok dan mula berbelanja.")}
                </p>
              )}
            </>
          )}

          {step === "done" && res && (
            <div className="space-y-2">
              {res.status === "proposed" && <ProposedNote />}
              {res.status === "dry_run" && (
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("Direkod dalam log (mod ujian). Tiada kempen dicipta di TikTok.")}
                </p>
              )}
              {res.status === "ok" && (
                <p className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Kempen dicipta di TikTok.")}
                </p>
              )}
              {res.status === "error" && (
                <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t("TikTok menolak kempen ini.")} {res.code != null && `(${res.code}) `}{res.message}</span>
                </p>
              )}
              {res.status === "blocked" && (
                <p className="flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-slate-800">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{tx(res.message)}
                </p>
              )}
              {res.requestId && <p className="text-xs text-muted-fg">request_id: <span className="font-mono">{res.requestId}</span></p>}
              {res.verified != null && (
                <details className="rounded-lg border border-line px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-semibold text-muted-fg">{t("Bacaan semula dari TikTok")}</summary>
                  <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink">{JSON.stringify(res.verified, null, 2)}</pre>
                </details>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-line px-4 py-3">
          <div className="flex flex-wrap justify-end gap-2">
            {step === "done" ? (
              <button type="button" className="btn" onClick={onClose}>{t("Tutup")}</button>
            ) : (
              <>
                {step === 1
                  ? <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>
                  : <button type="button" className="btn-ghost" disabled={busy} onClick={() => { setErr(""); setStep(step === 2 ? 1 : step === 3 ? 2 : 3); }}>{t("Kembali")}</button>}
                {step === "review" ? (
                  <button type="button" className="btn" disabled={busy || !pv?.gate.allowed || pv?.access?.decision === "deny"} onClick={() => post("commit")}>
                    {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{commitText(pv?.access, t("Sahkan & cipta"), t)}
                  </button>
                ) : (
                  <button type="button" className="btn" disabled={busy || !!block}
                    onClick={() => (step === 1 ? goStep2() : step === 2 ? goStep3() : post("preview"))}>
                    {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{step === 3 ? t("Semak kempen") : t("Seterusnya")}
                  </button>
                )}
              </>
            )}
          </div>
          {block && step !== "review" && step !== "done" && !busy && <p className="mt-1.5 text-right text-xs text-muted-fg">{block}</p>}
        </div>
      </div>
    </div>
  );
}
