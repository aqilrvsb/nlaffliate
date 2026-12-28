"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, FlaskConical, Layers, ListChecks, Loader2, Lock, Package, Plug, Plus, Radio,
  Search, ShoppingBag, Trash2, X, XCircle, Zap,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { IdentityOpt, ProductOpt, Recommend, StoreOpt, Usage } from "@/lib/adsCreate";
import { confirmDialog } from "@/lib/swal";
import { ErrorBox, Loading, useJson } from "./kit";
import { BeforeAfter, money } from "./tabsAds";
import { useGateText } from "./adsAccessUi";
import { GmvNoAccount, InfoTip, JobDrawer, acctLabel, pickCreateAccount, type ScopeAccount } from "./iklan";
import { at, ddmm, getJson, storeReason } from "./gmvCreate";
import { Choice, Section, Switch } from "./gmvCreatePage";
import { BreakEvenHint, avgPrice, useBrandMargin } from "./breakEven";
import { ShopProductsMore, useShopProducts } from "./useShopProducts";

/**
 * IKLAN → GMV Max → Batch Cipta (key gmv-batch), as AdRate's 3-step wizard:
 *   1. Bina Pelan — authorization, ad account, shop; pick products (search, status filter, multi-select) and add them
 *      as one plan each or grouped into one plan.
 *   2. Tetapan — global settings (type, video accounts, affiliate posts, schedule, promotion days) + each plan's
 *      daily budget and ROI target (TikTok's suggestion per plan).
 *   3. Semak & Hantar — every plan checked against TikTok now (POST /api/brand/ads/gmv/batch "preview"); Submit
 *      makes ONE task (Tasks & Logs → Batch Tasks) that runs the plans one at a time in the background through
 *      lib/adsWrite.ts (dry_run = logged only). A failed plan doesn't stop the others and can be retried alone.
 * Product GMV Max only: a LIVE campaign is one TikTok account, made on Cipta Kempen.
 */

type ScopeResp = { bid: number; auths: { id: string; demo: boolean; connected: string | null }[]; accounts: ScopeAccount[] };
type Gate = { allowed: boolean; reason: string | null; reasonKey?: string | null; mode: string; demo: boolean };
type Info = { source: "tiktok" | "demo" | "none"; note: string | null; currency: string; tz: string; advertiser_name: string; gate: Gate };
type StoresPayload = Info & { stores: StoreOpt[]; gates?: { PRODUCT?: Gate & { notOpen?: boolean } } };
type StorePayload = Info & {
  store: StoreOpt; identities: IdentityOpt[]; products?: ProductOpt[]; products_total_page?: number; products_total?: number | null;
  usage?: Usage; recommend?: Recommend;
};
type Plan = { key: string; spus: string[]; name: string; nameAuto: boolean; budget: string; budgetSet: boolean; roas: string; roasSet: boolean };
type Range = { start: string; end: string };
type PlanResult = {
  key: string; name: string; ok: boolean; error: string | null; after: Record<string, unknown> | null; warnings: string[];
  request: { path: string; body: unknown } | null;
};
type Review = { results: PlanResult[]; gate: Gate; currency: string; tz: string | null; source: string | null };
type Filter = "all" | "usable" | "occupied" | "unavailable";

const MAX_PLANS = 100; // = lib/adsBatch.ts MAX_PLANS
const MAX_PER_PLAN = 400; // TikTok: ≤400 products per Product GMV Max campaign (6 Mar 2026)
const MAX_BATCH_PRODUCTS = 300; // = lib/adsBatch.ts MAX_BATCH_PRODUCTS

function Steps({ step }: { step: 1 | 2 | 3 }) {
  const t = useT();
  const items: [string, string][] = [
    [t("Bina Pelan"), t("Pilih produk dan kumpulkan")],
    [t("Konfigurasikan"), t("Tetapkan parameter global dan pelan")],
    [t("Semak & Hantar"), t("Semak dan hantar tugasan")],
  ];
  return (
    <ol className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
      {items.map(([a, b], i) => {
        const n = (i + 1) as 1 | 2 | 3;
        return (
          <li key={a} className="flex items-center gap-3" aria-current={n === step ? "step" : undefined}>
            {i > 0 && <span className="hidden h-px w-8 bg-line sm:block lg:w-16" aria-hidden="true" />}
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold ${
              n < step ? "border-primary bg-primary text-primary-fg" : n === step ? "border-primary text-primary" : "border-line text-muted-fg"}`}>
              {n < step ? <Check className="h-4 w-4" aria-hidden="true" /> : n}
            </span>
            <span className="min-w-0">
              <span className={`block text-sm font-semibold ${n === step ? "text-ink" : "text-muted-fg"}`}>{a}</span>
              <span className="hidden text-xs text-muted-fg sm:block">{b}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function ProdImg({ src }: { src: string | null }) {
  const [bad, setBad] = useState(false);
  return src && !bad
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={src} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" referrerPolicy="no-referrer" onError={() => setBad(true)} />
    : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100" aria-hidden="true"><Package className="h-4 w-4 text-muted-fg" /></span>;
}

export function GmvBatchTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope?for=gmv");
  const margin = useBrandMargin();
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Authorization, account, shop
  const [auth, setAuth] = useState("");
  const [adv, setAdv] = useState("");
  const [stores, setStores] = useState<StoresPayload | null>(null);
  const [storesErr, setStoresErr] = useState("");
  const [storesBusy, setStoresBusy] = useState(false);
  const [storeId, setStoreId] = useState("");
  const [sp, setSp] = useState<StorePayload | null>(null);
  const [spErr, setSpErr] = useState("");
  const [spBusy, setSpBusy] = useState(false);
  // Step 1
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState<string[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const seq = useRef(0);
  // Step 2: global settings
  const [vidIds, setVidIds] = useState<string[]>([]);
  const [aff, setAff] = useState(true);
  const [sched, setSched] = useState<"continuous" | "window">("continuous");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [pdOn, setPdOn] = useState(false);
  const [pdAuto, setPdAuto] = useState(true);
  const [pdRanges, setPdRanges] = useState<Range[]>([]);
  const [pdMult, setPdMult] = useState("90");
  const [pdPct, setPdPct] = useState("100");
  const [pdLim, setPdLim] = useState("3");
  const [allBudget, setAllBudget] = useState("");
  const [allRoas, setAllRoas] = useState("");
  // TikTok's suggestion per plan (by its products)
  const [recs, setRecs] = useState<Record<string, Recommend | "busy">>({});
  // Step 3
  const [rv, setRv] = useState<Review | null>(null);
  const [rvBusy, setRvBusy] = useState(false);
  const [rvErr, setRvErr] = useState("");
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<{ job_id: number; total: number } | null>(null);
  const [jobOpen, setJobOpen] = useState<number | null>(null);

  const data = scope.data;
  const account = data?.accounts.find((a) => a.id === adv);
  const cur = stores?.currency ?? account?.currency ?? "MYR";
  const sel2 = "input min-h-[40px] w-full !py-1.5 text-sm";

  // Prefill: the only authorization; the remembered (or only) ad account.
  useEffect(() => {
    if (!data) return;
    if (data.auths.length === 1) setAuth(data.auths[0].id);
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.scope.${data.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = pickCreateAccount(data.accounts, saved.adv);
    if (a) setAdv(a.id);
  }, [data]);

  // The account's shops (GMV Max-eligible only).
  useEffect(() => {
    setStores(null); setStoreId(""); setStoresErr("");
    if (!adv || !auth) return;
    let gone = false;
    setStoresBusy(true);
    getJson<StoresPayload>(`/api/brand/ads/gmv/create?part=stores&advertiser_id=${encodeURIComponent(adv)}`)
      .then((d) => {
        if (gone) return;
        setStores(d);
        const ok = d.stores.filter((s) => s.usable);
        if (ok.length === 1) setStoreId(ok[0].store_id);
      })
      .catch((e) => { if (!gone) setStoresErr(e?.message ? tx(e.message) : t("Gagal memuatkan data.")); })
      .finally(() => { if (!gone) setStoresBusy(false); });
    return () => { gone = true; };
  }, [adv, auth, t, tx]);

  // The shop's products and TikTok accounts. A new shop starts the plans afresh.
  useEffect(() => {
    setSp(null); setSpErr(""); setSel([]); setPlans([]); setRecs({}); setRv(null); setDone(null); setStep(1);
    if (!adv || !storeId) return;
    let gone = false;
    setSpBusy(true);
    getJson<StorePayload>(`/api/brand/ads/gmv/create?part=store&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=PRODUCT`)
      .then((d) => {
        if (gone) return;
        setSp(d);
        setVidIds(d.identities.filter((i) => i.product_ok).slice(0, 20).map((i) => i.identity_id));
      })
      .catch((e) => { if (!gone) setSpErr(e?.message ? tx(e.message) : t("Gagal memuatkan data.")); })
      .finally(() => { if (!gone) setSpBusy(false); });
    return () => { gone = true; };
  }, [adv, storeId, t, tx]);

  const shop = useShopProducts(adv, storeId, sp, q);
  const products = shop.products;
  const byspu = useMemo(() => new Map(products.map((p) => [p.spu, p])), [products]);
  const inPlan = useMemo(() => new Set(plans.flatMap((p) => p.spus)), [plans]);
  const status = (p: ProductOpt): Exclude<Filter, "all"> => (p.usable ? "usable" : p.reason === "OCCUPIED" ? "occupied" : "unavailable");
  const shown = useMemo(() => products
    .filter((p) => shop.match(p) && (filter === "all" || status(p) === filter))
    .sort((a, b) => Number(b.usable) - Number(a.usable)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [products, shop.match, filter]);
  const batchProducts = useMemo(() => new Set(plans.flatMap((p) => p.spus)).size, [plans]);
  const pickable = shown.filter((p) => p.usable && !inPlan.has(p.spu));
  const allShownPicked = pickable.length > 0 && pickable.every((p) => sel.includes(p.spu));

  // Suggested plan name, until the person edits it: the product (or first product +n) and today's date.
  const autoName = (spus: string[], taken: Set<string>) => {
    const first = byspu.get(spus[0])?.title ?? spus[0];
    const short = first.length > 60 ? `${first.slice(0, 57)}…` : first;
    let base = `GMV Max · ${short}${spus.length > 1 ? ` +${spus.length - 1}` : ""} · ${ddmm()}`;
    for (let i = 2; taken.has(base.toLowerCase()); i++) base = `GMV Max · ${short}${spus.length > 1 ? ` +${spus.length - 1}` : ""} · ${ddmm()} (${i})`;
    taken.add(base.toLowerCase());
    return base;
  };
  const newPlan = (spus: string[], taken: Set<string>): Plan => ({
    key: `p${++seq.current}`, spus, name: autoName(spus, taken), nameAuto: true, budget: "", budgetSet: false, roas: "", roasSet: false,
  });
  const takenNames = (list: Plan[]) => new Set(list.map((p) => p.name.trim().toLowerCase()));
  const addSeparate = () => {
    setPlans((ps) => {
      const taken = takenNames(ps);
      return [...ps, ...sel.slice(0, MAX_PLANS - ps.length).map((s) => newPlan([s], taken))];
    });
    setSel([]);
  };
  const addGroup = () => {
    setPlans((ps) => [...ps, newPlan(sel.slice(0, MAX_PER_PLAN), takenNames(ps))]);
    setSel([]);
  };
  const dropProduct = (key: string, spu: string) =>
    setPlans((ps) => ps.flatMap((p) => {
      if (p.key !== key) return [p];
      const spus = p.spus.filter((s) => s !== spu);
      if (!spus.length) return [];
      const taken = takenNames(ps.filter((x) => x.key !== key));
      return [{ ...p, spus, ...(p.nameAuto ? { name: autoName(spus, taken) } : {}) }];
    }));
  const dropPlan = (key: string) => setPlans((ps) => ps.filter((p) => p.key !== key));
  const setPlan = (key: string, patch: Partial<Plan>) => setPlans((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  // Step 2: TikTok's suggestion for each plan, read one plan at a time.
  const recKey = (p: Plan) => p.spus.join(",");
  const recBusy = useRef(false);
  const [recTick, setRecTick] = useState(0);
  useEffect(() => {
    if (step !== 2 || !sp || recBusy.current) return;
    const next = plans.find((p) => recs[recKey(p)] === undefined);
    if (!next) return;
    const k = recKey(next);
    recBusy.current = true;
    setRecs((m) => ({ ...m, [k]: "busy" }));
    getJson<{ recommend: Recommend }>(`/api/brand/ads/gmv/create?part=recommend&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=PRODUCT&spus=${encodeURIComponent(k)}`)
      .then((d) => setRecs((m) => ({ ...m, [k]: d.recommend })))
      .catch(() => setRecs((m) => ({ ...m, [k]: null })))
      .finally(() => { recBusy.current = false; setRecTick((x) => x + 1); });
  }, [step, sp, plans, recs, adv, storeId, recTick]);
  // Fill a plan's budget / ROI target with the suggestion until the person types their own.
  useEffect(() => {
    setPlans((ps) => {
      let changed = false;
      const out = ps.map((p) => {
        const r = recs[recKey(p)];
        if (!r || r === "busy") return p;
        const patch: Partial<Plan> = {};
        if (!p.budgetSet && r.budget != null && p.budget !== String(r.budget)) patch.budget = String(r.budget);
        if (!p.roasSet && r.roas_bid != null && p.roas !== String(r.roas_bid)) patch.roas = String(r.roas_bid);
        if (!Object.keys(patch).length) return p;
        changed = true;
        return { ...p, ...patch };
      });
      return changed ? out : ps;
    });
  }, [recs]);

  const promo = () => (pdOn
    ? { is_enabled: true, auto_schedule_enabled: pdAuto, roas_bid_multiplier: Number(pdMult), budget_increase_percentage: Number(pdPct),
        increase_limit: Number(pdLim), custom: pdRanges.filter((r) => r.start || r.end) }
    : { is_enabled: false });
  const body = (stepName: "preview" | "commit") => ({
    step: stepName, advertiser_id: adv, store_id: storeId,
    global: { identity_ids: vidIds, affiliate_posts: aff, schedule: sched, start_local: start, end_local: end, promotion_days: promo() },
    plans: plans.map((p) => ({ key: p.key, name: p.name.trim(), spus: p.spus, budget: Number(p.budget), roas_bid: Number(p.roas) })),
  });

  // Why "Seterusnya" is greyed (shown beside the button).
  const block1 = !auth || !adv ? t("Pilih akaun iklan untuk teruskan.")
    : stores?.source === "none" ? (stores.note ?? t("Sambung semula akaun iklan TikTok untuk mencipta kempen GMV Max."))
    : !storeId ? t("Pilih kedai untuk teruskan.")
    : !plans.length ? t("Tambah sekurang-kurangnya satu pelan untuk teruskan.") : "";
  const block2 = useMemo(() => {
    if (plans.some((p) => !p.name.trim())) return t("Isi nama kempen setiap pelan untuk teruskan.");
    if (plans.some((p) => !(Number(p.budget) > 0))) return t("Isi bajet harian setiap pelan untuk teruskan.");
    if (plans.some((p) => !(Number(p.roas) > 0))) return t("Isi ROI target setiap pelan untuk teruskan.");
    const names = plans.map((p) => p.name.trim().toLowerCase());
    if (new Set(names).size !== names.length) return t("Nama kempen berulang dalam batch ini.");
    if (sched === "window" && (!start || !end)) return t("Pilih masa mula dan masa tamat untuk tetingkap tetap.");
    if (pdOn && !pdAuto && !pdRanges.some((r) => r.start && r.end)) return t("Tambah sekurang-kurangnya satu tarikh promosi, atau guna hari promosi TikTok Shop.");
    return "";
  }, [plans, sched, start, end, pdOn, pdAuto, pdRanges, t]);

  const review = async () => {
    setStep(3); setRv(null); setRvErr(""); setRvBusy(true); setDone(null);
    try {
      const r = await fetch("/api/brand/ads/gmv/batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body("preview")) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(d.results)) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menyemak perubahan."));
      setRv(d);
      try { if (data) localStorage.setItem(`nl.iklan.scope.${data.bid}`, JSON.stringify({ adv, store: storeId })); } catch { /* private mode */ }
    } catch (e: any) {
      setRvErr(e?.message || t("Gagal menyemak perubahan."));
    } finally {
      setRvBusy(false);
    }
  };

  const submit = async () => {
    if (!rv) return;
    const live = rv.gate.mode === "live" && !rv.gate.demo;
    const ok = await confirmDialog({
      title: t("Hantar {n} pelan?", { n: plans.length }),
      text: live
        ? t("{n} kempen akan dicipta terus di TikTok, satu demi satu, dan mula berbelanja mengikut jadual.", { n: plans.length })
        : t("Mod ujian — tiada kempen dicipta di TikTok. Setiap pelan hanya direkod dalam log."),
      confirmText: t("Sahkan & hantar"), cancelText: t("Batal"), danger: live,
    });
    if (!ok) return;
    setSending(true); setRvErr("");
    try {
      const r = await fetch("/api/brand/ads/gmv/batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body("commit")) });
      const d = await r.json().catch(() => ({}));
      if (Array.isArray(d.results)) setRv((v) => (v ? { ...v, results: d.results, gate: d.gate ?? v.gate } : v));
      if (!r.ok || !d.job_id) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menghantar perubahan."));
      setDone({ job_id: d.job_id, total: d.total });
      setJobOpen(d.job_id);
    } catch (e: any) {
      setRvErr(e?.message || t("Gagal menghantar perubahan."));
    } finally {
      setSending(false);
    }
  };

  // Warnings every ready plan shares are shown once (summary); the rest under their plan.
  const common = useMemo(() => {
    const ok = (rv?.results ?? []).filter((r) => r.ok);
    if (ok.length < 2) return [] as string[];
    return ok[0].warnings.filter((w) => ok.every((r) => r.warnings.includes(w)));
  }, [rv]);

  // A new ad account or shop empties the plan list: ask first when there are plans.
  const keepPlans = async (changing: boolean) => !changing || !plans.length || confirmDialog({
    title: t("Tukar akaun atau kedai?"), text: t("Semua pelan dalam senarai akan dibuang."), confirmText: t("Tukar"), cancelText: t("Batal"), danger: true,
  });

  const restart = () => { setPlans([]); setSel([]); setRecs({}); setRv(null); setDone(null); setStep(1); };
  const dropBad = () => {
    if (!rv) return;
    const bad = new Set(rv.results.filter((r) => !r.ok).map((r) => r.key));
    setPlans((ps) => ps.filter((p) => !bad.has(p.key)));
    setRv(null);
    setStep(plans.length > bad.size ? 2 : 1);
  };

  if (scope.loading && !data) return <Loading />;
  if (scope.error && !data) return <ErrorBox text={scope.error} retry={scope.reload} />;
  if (!data) return null;
  if (!data.auths.length) {
    return (
      <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm">
        <Plug className="h-5 w-5 text-primary" aria-hidden="true" />
        <p className="flex-1 text-ink">{t("Sambungkan TikTok For Business dahulu di tab Sambungan.")}</p>
        <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>
      </div>
    );
  }

  const okStores = (stores?.stores ?? []).filter((s) => s.usable);
  const hiddenStores = (stores?.stores ?? []).filter((s) => !s.usable);
  const vidList = (sp?.identities ?? []).filter((i) => i.product_ok);
  const storeName = okStores.find((s) => s.store_id === storeId)?.store_name ?? "";
  const totalBudget = plans.reduce((a, p) => a + (Number(p.budget) > 0 ? Number(p.budget) : 0), 0);

  /* ── Step 1 ── */
  const stepBuild = (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="glass min-w-0 rounded-2xl p-4">
        <h2 className="font-bold text-ink">{t("Senarai Produk")}</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block min-w-0">
            <span className="label">{t("Kebenaran TikTok")}</span>
            <select className={sel2} value={auth} onChange={(e) => setAuth(e.target.value)}>
              {data.auths.length > 1 && <option value="">{t("Pilih kebenaran")}</option>}
              {data.auths.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.demo ? t("TikTok For Business (demo)") : t("TikTok For Business · disambung {d}", { d: a.connected ?? "—" })}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0">
            <span className="label">{t("Akaun Iklan")}</span>
            <select className={`${sel2} pv`} value={adv} onChange={(e) => { const v = e.target.value; void keepPlans(v !== adv).then((ok) => { if (ok) setAdv(v); }); }} disabled={!auth}>
              <option value="">{data.accounts.length ? t("Pilih akaun iklan") : t("Tiada akaun iklan dipilih")}</option>
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
            </select>
          </label>
        </div>
        {!data.accounts.length && <GmvNoAccount compact goTab={goTab} />}
        {adv && (
          <div className="mt-3">
            {storesBusy && !stores ? (
              <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kedai…")}</p>
            ) : storesErr ? (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{storesErr}</p>
            ) : stores?.source === "none" ? (
              <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-800">{stores.note}</p>
            ) : (
              <>
              {stores?.gates?.PRODUCT?.notOpen && (
                <p className="mb-3 flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-800">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("Akan dibuka selepas ujian — Batch Cipta mencipta kempen Produk, yang belum diuji secara langsung dengan TikTok. Anda boleh susun dan semak pelan, tetapi belum boleh hantar.")}
                </p>
              )}
              <label className="block">
                <span className="label">{t("Pilih Kedai")}</span>
                <select className={`${sel2} pv`} value={storeId}
                  onChange={(e) => { const v = e.target.value; void keepPlans(v !== storeId).then((ok) => { if (ok) setStoreId(v); }); }}>
                  <option value="">{okStores.length ? t("Pilih kedai") : t("Tiada kedai tersedia untuk akaun ini")}</option>
                  {okStores.map((s) => <option key={s.store_id} value={s.store_id}>{s.store_name} ({s.store_id})</option>)}
                </select>
                {stores && hiddenStores.length > 0 && (
                  <span className="mt-1 flex items-center gap-1 text-xs text-muted-fg">
                    {t("{n} kedai lain tidak layak dan disembunyikan.", { n: hiddenStores.length })}
                    <InfoTip label={t("Kenapa?")} text={
                      <ul className="space-y-1">
                        {hiddenStores.map((s) => <li key={s.store_id}><b className="pv">{s.store_name}</b>: {storeReason(s, t)}</li>)}
                      </ul>
                    } />
                  </span>
                )}
              </label>
              </>
            )}
          </div>
        )}

        {storeId && (spBusy && !sp ? (
          <div className="mt-3"><Loading /></div>
        ) : spErr ? (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{spErr}</p>
        ) : sp ? (
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-[10rem] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
                <input className="input !py-1.5 !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari produk")} aria-label={t("Cari produk")} />
              </label>
              <select className="input !w-auto !py-1.5 text-sm" value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label={t("Status produk")}>
                <option value="all">{t("Semua status")}</option>
                <option value="usable">{t("Tersedia")}</option>
                <option value="occupied">{t("Dalam kempen lain")}</option>
                <option value="unavailable">{t("Tidak tersedia")}</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className={`flex items-center gap-2 font-semibold ${pickable.length ? "cursor-pointer text-ink" : "cursor-not-allowed text-muted-fg"}`}>
                <input type="checkbox" className="h-4 w-4" disabled={!pickable.length} checked={allShownPicked}
                  onChange={(e) => setSel((s) => (e.target.checked
                    ? [...new Set([...s, ...pickable.map((p) => p.spu)])]
                    : s.filter((x) => !pickable.some((p) => p.spu === x))))} />
                {t("Pilih semua yang tersedia ({n})", { n: pickable.length })}
              </label>
              <span className="font-semibold text-muted-fg">{t("{n} dipilih", { n: sel.length })}</span>
            </div>
            {!shown.length && !shop.searchBusy && <p className="py-3 text-sm text-muted-fg">{t("Tiada produk dijumpai.")}</p>}
            <div className="max-h-[26rem] space-y-1 overflow-y-auto pr-1">
              {shown.map((p) => {
                const used = inPlan.has(p.spu);
                const on = sel.includes(p.spu);
                const can = p.usable && !used;
                return (
                  <label key={p.spu} className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 py-1.5 ${can ? "cursor-pointer" : "cursor-not-allowed bg-slate-50 opacity-75"} ${on ? "border-primary bg-primary/5" : "border-line bg-white"}`}>
                    <input type="checkbox" className="h-4 w-4" disabled={!can} checked={on}
                      onChange={(e) => setSel((s) => (e.target.checked ? [...s, p.spu] : s.filter((x) => x !== p.spu)))} />
                    <ProdImg src={p.image} />
                    <span className="min-w-0 flex-1">
                      <span className="pv line-clamp-2 text-xs font-semibold text-ink">{p.title}</span>
                      <span className="block text-[11px] text-muted-fg">
                        {p.price ? `${p.currency ?? ""} ${p.price}` : ""}{p.sales != null ? ` · ${t("{n} terjual", { n: p.sales })}` : ""}
                      </span>
                    </span>
                    {used ? <span className="chip shrink-0 bg-primary/10 text-primary">{t("Dalam pelan")}</span>
                      : !p.usable && <span className="chip shrink-0 bg-slate-100 text-slate-700">{p.reason === "OCCUPIED" ? t("Dalam kempen lain") : t("Tidak tersedia")}</span>}
                  </label>
                );
              })}
            </div>
            <ShopProductsMore shop={shop} />
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" className="btn !px-3 !py-1.5 text-sm" disabled={!sel.length || plans.length >= MAX_PLANS || batchProducts + sel.length > MAX_BATCH_PRODUCTS} onClick={addSeparate}>
                <Plus className="h-4 w-4" aria-hidden="true" />{sel.length ? t("Tambah sebagai {n} pelan berasingan", { n: Math.min(sel.length, Math.max(0, MAX_PLANS - plans.length)) }) : t("Tambah sebagai pelan berasingan")}
              </button>
              <button type="button" className="btn-ghost !px-3 !py-1.5 text-sm" disabled={sel.length < 2 || sel.length > MAX_PER_PLAN || plans.length >= MAX_PLANS || batchProducts + sel.length > MAX_BATCH_PRODUCTS} onClick={addGroup}>
                <Layers className="h-4 w-4" aria-hidden="true" />{t("Gabung jadi 1 pelan")}
              </button>
            </div>
            {plans.length >= MAX_PLANS && <p className="text-xs text-amber-900">{t("Maksimum {n} pelan dalam satu batch.", { n: MAX_PLANS })}</p>}
            {plans.length < MAX_PLANS && sel.length > 0 && batchProducts + sel.length > MAX_BATCH_PRODUCTS && (
              <p className="text-xs text-amber-900">{t("Maksimum {n} produk dalam satu batch.", { n: MAX_BATCH_PRODUCTS })}</p>
            )}
            {sel.length > MAX_PER_PLAN && <p className="text-xs text-amber-900">{t("Maksimum 400 produk dalam satu kempen.")}</p>}
          </div>
        ) : null)}
      </section>

      <section className="glass min-w-0 rounded-2xl p-4">
        <h2 className="font-bold text-ink">{t("Senarai Pelan")}</h2>
        {!plans.length ? (
          <div className="flex flex-col items-center justify-center gap-3 px-4 py-14 text-center">
            <ShoppingBag className="h-10 w-10 text-muted-fg" aria-hidden="true" />
            <p className="text-sm text-muted-fg">{t("Belum ada pelan. Pilih produk di sebelah kiri untuk ditambah.")}</p>
          </div>
        ) : (
          <ol className="mt-3 max-h-[34rem] space-y-2 overflow-y-auto pr-1">
            {plans.map((p, i) => (
              <li key={p.key} className="rounded-xl border border-line bg-white p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-muted-fg">{t("Pelan {n}", { n: i + 1 })} · {t("{n} produk", { n: p.spus.length })}</p>
                    <p className="pv truncate text-sm font-semibold text-ink">{p.name}</p>
                  </div>
                  <button type="button" className="btn-ghost shrink-0 !p-1.5 !text-red-700" onClick={() => dropPlan(p.key)} aria-label={t("Buang pelan {n}", { n: i + 1 })}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <ul className="mt-2 space-y-1">
                  {p.spus.map((s) => {
                    const pr = byspu.get(s);
                    return (
                      <li key={s} className="flex min-w-0 items-center gap-2">
                        <ProdImg src={pr?.image ?? null} />
                        <span className="pv min-w-0 flex-1 truncate text-xs text-ink">{pr?.title ?? s}</span>
                        {p.spus.length > 1 && (
                          <button type="button" className="btn-ghost shrink-0 !p-1" onClick={() => dropProduct(p.key, s)} aria-label={t("Buang produk dari pelan")}>
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );

  /* ── Step 2 ── */
  const stepConfig = sp && (
    <div className="space-y-4">
      <Section title={t("Tetapan global")} hint={t("Untuk semua pelan dalam batch ini.")}>
        <div className="space-y-4">
          <fieldset>
            <legend className="label">{t("Jenis promosi")}</legend>
            <Choice name="b-ptype" value="PRODUCT" onChange={() => undefined}
              options={[
                { key: "PRODUCT", label: t("Produk"), hint: t("Satu kempen Product GMV Max bagi setiap pelan."), icon: <Package className="h-4 w-4 text-primary" aria-hidden="true" /> },
                { key: "LIVE", label: "LIVE", disabled: true, hint: t("LIVE GMV Max ialah satu kempen bagi setiap akaun LIVE — guna Cipta Kempen."), icon: <Radio className="h-4 w-4 text-primary" aria-hidden="true" /> },
              ]} />
          </fieldset>

          <div>
            <p className="label">{t("Video dari akaun TikTok")}</p>
            <p className="mb-1.5 text-xs text-muted-fg">{t("TikTok pilih video terbaik dari akaun ini (maksimum 20). Tiada pilihan = gambar produk sahaja.")}</p>
            {!vidList.length && <p className="text-sm text-muted-fg">{t("Tiada akaun TikTok yang tersedia untuk Product GMV Max.")}</p>}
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
          </div>

          <div className="space-y-3">
            <div className="flex items-start gap-3">
              <Switch on={aff} onChange={setAff} label={t("Siaran affiliate")} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-ink">{t("Siaran affiliate")}</span>
                <span className="block text-xs text-muted-fg">{t("Benarkan video creator affiliate yang mempromosi produk anda digunakan sebagai iklan.")}</span>
              </span>
            </div>
            <div className="flex items-start gap-3" title={t("TikTok API belum sokong")}>
              <Switch on={false} onChange={() => undefined} label={t("Ujian dipercepat untuk video baharu")} disabled />
              <span className="min-w-0">
                <span className="flex items-center gap-1 text-sm font-semibold text-ink">
                  {t("Ujian dipercepat untuk video baharu")}
                  <InfoTip label={t("Ujian dipercepat untuk video baharu")} text={t("TikTok API belum sokong")} />
                </span>
                <span className="block text-xs text-muted-fg">{t("TikTok API belum sokong")}</span>
              </span>
            </div>
          </div>

          <fieldset>
            <legend className="label">{t("Jadual kempen")}</legend>
            <Choice name="b-sched" value={sched} onChange={setSched}
              options={[
                { key: "continuous", label: t("Berterusan"), hint: t("Mula sebaik dicipta, tiada tarikh tamat.") },
                { key: "window", label: t("Tetingkap tetap"), hint: t("Mula dan tamat pada masa yang dipilih.") },
              ]} />
            {sched === "window" && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:max-w-2xl">
                <label className="block">
                  <span className="label">{t("Masa mula")}</span>
                  <input type="datetime-local" className="input" value={start} onChange={(e) => setStart(e.target.value)} />
                </label>
                <label className="block">
                  <span className="label">{t("Masa tamat")}</span>
                  <input type="datetime-local" className="input" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
                </label>
              </div>
            )}
            <p className="mt-2 text-xs text-muted-fg">{t("Masa ikut zon waktu akaun iklan ({tz}).", { tz: stores?.tz ?? account?.timezone ?? "—" })}</p>
            {sched === "window" && <p className="text-xs text-muted-fg">{t("Pelan dijalankan satu demi satu; jika masa mula sudah lepas semasa sesuatu pelan dijalankan, kempen itu mula serta-merta.")}</p>}
          </fieldset>

          <div>
            <div className="flex items-center gap-3">
              <Switch on={pdOn} onChange={setPdOn} label={t("Hari promosi")} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-ink">{t("Hari promosi")}</span>
                <span className="block text-xs text-muted-fg">{t("Pada hari promosi TikTok turunkan ROI target dan naikkan bajet secara automatik; bajet kembali ke asal setiap hari.")}</span>
              </span>
            </div>
            {pdOn && (
              <div className="mt-3 space-y-3 lg:max-w-3xl">
                <Choice name="b-pd-when" value={pdAuto ? "auto" : "manual"} onChange={(k) => setPdAuto(k === "auto")}
                  options={[
                    { key: "auto", label: t("Jadual automatik"), hint: t("Hari promosi TikTok Shop (cth 11.11, 12.12) + tarikh sendiri (pilihan)") },
                    { key: "manual", label: t("Tarikh manual"), hint: t("Tarikh sendiri sahaja") },
                  ]} />
                <div className="space-y-1.5">
                  {pdRanges.map((r, i) => (
                    <div key={i} className="rounded-lg border border-line bg-white/60 p-2">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ink">{t("Tarikh promosi {n}", { n: i + 1 })}</span>
                        <button type="button" className="btn-ghost !px-2 !py-1 text-xs" aria-label={t("Buang tarikh")}
                          onClick={() => setPdRanges((l) => l.filter((_, j) => j !== i))}>
                          <X className="h-3.5 w-3.5" aria-hidden="true" />{t("Buang")}
                        </button>
                      </div>
                      <div className="grid grid-cols-2 items-end gap-2">
                        <label className="block min-w-0">
                          <span className="label">{t("Dari")}</span>
                          <input type="date" className="input !px-2" value={r.start}
                            onChange={(e) => setPdRanges((l) => l.map((x, j) => (j === i
                              ? { ...x, start: e.target.value, end: !x.end || (e.target.value && x.end < e.target.value) ? e.target.value : x.end }
                              : x)))} />
                        </label>
                        <label className="block min-w-0">
                          <span className="label">{t("Hingga (termasuk)")}</span>
                          <input type="date" className="input !px-2" value={r.end} min={r.start || undefined}
                            onChange={(e) => setPdRanges((l) => l.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
                        </label>
                      </div>
                    </div>
                  ))}
                  {pdRanges.length < 50 && (
                    <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setPdRanges((l) => [...l, { start: "", end: "" }])}>
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah tarikh sendiri")}
                    </button>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="block">
                    <span className="label">{t("ROI target pada hari promosi")}</span>
                    <select className="input" value={pdMult} onChange={(e) => setPdMult(e.target.value)}>
                      {["90", "80", "70"].map((m) => <option key={m} value={m}>{t("Turun {r}%", { r: 100 - Number(m) })}</option>)}
                    </select>
                  </label>
                  <label className="block">
                    <span className="label">{t("Bajet naik setiap kali (%)")}</span>
                    <input className="input" inputMode="numeric" value={pdPct} onChange={(e) => setPdPct(e.target.value)} />
                    <span className="text-xs text-muted-fg">50–300</span>
                  </label>
                  <label className="block">
                    <span className="label">{t("Maksimum kali sehari")}</span>
                    <input className="input" inputMode="numeric" value={pdLim} onChange={(e) => setPdLim(e.target.value)} />
                    <span className="text-xs text-muted-fg">1–10</span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>
      </Section>

      <Section title={t("Parameter pelan")} hint={t("Bajet harian dan ROI target setiap pelan. Cadangan TikTok diisi sehingga anda menaip sendiri.")}>
        <div className="mb-3 flex flex-wrap items-end gap-2 rounded-xl bg-slate-50 p-2">
          <label className="block w-36">
            <span className="label">{t("Bajet harian ({c})", { c: cur })}</span>
            <input className="input !py-1.5 tabular-nums" inputMode="decimal" value={allBudget} onChange={(e) => setAllBudget(e.target.value)} />
          </label>
          <label className="block w-28">
            <span className="label">{t("ROI target")}</span>
            <input className="input !py-1.5 tabular-nums" inputMode="decimal" value={allRoas} onChange={(e) => setAllRoas(e.target.value)} />
          </label>
          <button type="button" className="btn-ghost !px-3 !py-1.5 text-sm" disabled={!(Number(allBudget) > 0) && !(Number(allRoas) > 0)}
            onClick={() => setPlans((ps) => ps.map((p) => ({
              ...p,
              ...(Number(allBudget) > 0 ? { budget: allBudget, budgetSet: true } : {}),
              ...(Number(allRoas) > 0 ? { roas: allRoas, roasSet: true } : {}),
            })))}>
            {t("Guna untuk semua pelan")}
          </button>
          <button type="button" className="btn-ghost !px-3 !py-1.5 text-sm"
            onClick={() => setPlans((ps) => ps.map((p) => {
              const r = recs[recKey(p)];
              if (!r || r === "busy") return p;
              return { ...p, ...(r.budget != null ? { budget: String(r.budget) } : {}), ...(r.roas_bid != null ? { roas: String(r.roas_bid) } : {}), budgetSet: false, roasSet: false };
            }))}>
            {t("Guna cadangan TikTok untuk semua")}
          </button>
        </div>
        <ol className="space-y-2">
          {plans.map((p, i) => {
            const r = recs[recKey(p)];
            const rec = r && r !== "busy" ? r : null;
            const low = rec?.budget != null && Number(p.budget) > 0 && Number(p.budget) < rec.budget * 0.5;
            const high = rec?.roas_bid != null && Number(p.roas) > rec.roas_bid * 1.5;
            return (
              <li key={p.key} className="rounded-xl border border-line bg-white p-3">
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_9rem_8rem]">
                  <label className="block min-w-0">
                    <span className="label">{t("Pelan {n}", { n: i + 1 })} · {t("{n} produk", { n: p.spus.length })}</span>
                    <input className="input pv !py-1.5" value={p.name} maxLength={512} aria-label={t("Nama kempen pelan {n}", { n: i + 1 })}
                      onChange={(e) => setPlan(p.key, { name: e.target.value, nameAuto: false })} />
                    <span className="pv mt-0.5 block truncate text-[11px] text-muted-fg">{p.spus.map((s) => byspu.get(s)?.title ?? s).join(", ")}</span>
                  </label>
                  <label className="block min-w-0">
                    <span className="label">{t("Bajet harian ({c})", { c: cur })}</span>
                    <input className="input !py-1.5 font-bold tabular-nums" inputMode="decimal" value={p.budget}
                      onChange={(e) => setPlan(p.key, { budget: e.target.value, budgetSet: true })} />
                    {rec?.budget != null && (
                      <button type="button" className="chip mt-1 bg-primary/10 text-primary" onClick={() => setPlan(p.key, { budget: String(rec.budget), budgetSet: true })}>
                        {t("Disyorkan: {v}", { v: money(rec.budget, cur) })}
                      </button>
                    )}
                  </label>
                  <label className="block min-w-0">
                    <span className="label">{t("ROI target")}</span>
                    <input className="input !py-1.5 font-bold tabular-nums" inputMode="decimal" value={p.roas}
                      onChange={(e) => setPlan(p.key, { roas: e.target.value, roasSet: true })} />
                    {rec?.roas_bid != null && (
                      <button type="button" className="chip mt-1 bg-primary/10 text-primary" onClick={() => setPlan(p.key, { roas: String(rec.roas_bid), roasSet: true })}>
                        {t("Disyorkan: {v}", { v: rec.roas_bid })}
                      </button>
                    )}
                  </label>
                </div>
                <BreakEvenHint m={margin} cur={cur} aov={avgPrice(p.spus.map((s) => byspu.get(s)?.price))} roas={p.roas}
                  onSet={(v) => setPlan(p.key, { roas: v, roasSet: true })} />
                {r === "busy" && <p className="mt-1 flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Membaca cadangan TikTok…")}</p>}
                {r === null && <p className="mt-1 text-xs text-muted-fg">{t("Tiada cadangan TikTok untuk pilihan ini — isi sendiri.")}</p>}
                {(low || high) && (
                  <p className="mt-1 text-xs text-amber-900">
                    {low ? t("Bajet jauh lebih rendah daripada cadangan TikTok — kempen mungkin tidak berbelanja penuh.") : t("ROI target jauh lebih tinggi daripada cadangan TikTok — kempen mungkin sukar berbelanja.")}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        <p className="mt-2 text-xs text-muted-fg">{t("Jumlah bajet harian semua pelan: {v}", { v: money(totalBudget, cur) })}</p>
      </Section>
    </div>
  );

  /* ── Step 3 ── */
  const results = rv?.results ?? [];
  const okN = results.filter((r) => r.ok).length;
  const badN = results.length - okN;
  const stepReview = (
    <div className="space-y-4">
      {rvBusy ? (
        <div className="glass flex items-center justify-center gap-2 rounded-2xl p-8 text-sm text-muted-fg">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Menyemak {n} pelan dengan TikTok…", { n: plans.length })}
        </div>
      ) : rv ? (
        <>
          <Section title={t("Ringkasan")}>
            <div className="flex flex-wrap gap-1.5">
              <span className="chip bg-emerald-100 text-emerald-800">{t("{n} pelan sedia", { n: okN })}</span>
              {badN > 0 && <span className="chip bg-red-100 text-red-800">{t("{n} pelan ada ralat", { n: badN })}</span>}
            </div>
            <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2 [&>div]:min-w-0">
              <div className="flex gap-2"><dt className="text-muted-fg">{t("Akaun Iklan")}:</dt><dd className="pv min-w-0 truncate font-semibold text-ink">{account ? acctLabel(account) : adv}</dd></div>
              <div className="flex gap-2"><dt className="text-muted-fg">{t("Kedai")}:</dt><dd className="pv min-w-0 truncate font-semibold text-ink">{storeName}</dd></div>
              <div className="flex gap-2"><dt className="text-muted-fg">{t("Jadual kempen")}:</dt><dd className="font-semibold text-ink">{sched === "window" ? `${start.replace("T", " ")} → ${end.replace("T", " ")}` : t("Berterusan")}</dd></div>
              <div className="flex gap-2"><dt className="text-muted-fg">{t("Hari promosi")}:</dt><dd className="font-semibold text-ink">{pdOn ? t("Hidup") : t("Mati")}</dd></div>
              <div className="flex gap-2"><dt className="text-muted-fg">{t("Video dari akaun TikTok")}:</dt><dd className="font-semibold text-ink">{t("{n} akaun", { n: vidIds.length })}</dd></div>
              <div className="flex gap-2"><dt className="text-muted-fg">{t("Siaran affiliate")}:</dt><dd className="font-semibold text-ink">{aff ? t("Hidup") : t("Mati")}</dd></div>
              <div className="flex gap-2"><dt className="text-muted-fg">{t("Jumlah bajet harian")}:</dt><dd className="font-semibold tabular-nums text-ink">{money(totalBudget, rv.currency)}</dd></div>
            </dl>
            {common.length > 0 && (
              <ul className="mt-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {common.map((w) => <li key={w} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{w}</li>)}
              </ul>
            )}
          </Section>

          <Section title={t("Pelan")}>
            {badN > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">
                <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="flex-1">{t("{n} pelan ada ralat — betulkan atau buang dahulu.", { n: badN })}</span>
                <button type="button" className="btn-ghost !px-3 !py-1 text-xs" onClick={dropBad}>{t("Buang pelan yang ralat")}</button>
              </div>
            )}
            <ol className="space-y-2">
              {results.map((r, i) => {
                const pl = plans.find((p) => p.key === r.key);
                const own = r.warnings.filter((w) => !common.includes(w));
                return (
                  <li key={r.key} className={`rounded-xl border p-3 ${r.ok ? "border-line bg-white" : "border-red-200 bg-red-50/40"}`}>
                    <p className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs text-muted-fg">{i + 1}.</span>
                      <b className="pv min-w-0 text-ink">{r.name}</b>
                      <span className={`chip ${r.ok ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800"}`}>{r.ok ? t("Sedia") : t("Ralat")}</span>
                    </p>
                    {pl && (
                      <p className="mt-0.5 text-xs text-muted-fg">
                        {t("{n} produk", { n: pl.spus.length })} · {t("Bajet harian")}: <b className="tabular-nums text-ink">{money(Number(pl.budget), rv.currency)}</b> · {t("ROI target")}: <b className="tabular-nums text-ink">{pl.roas}</b>
                      </p>
                    )}
                    {r.error && <p className="mt-1 text-sm text-red-800">{r.error}</p>}
                    {own.length > 0 && (
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-amber-900">{own.map((w) => <li key={w}>{w}</li>)}</ul>
                    )}
                    {r.after && (
                      <details className="mt-2 rounded-lg border border-line px-3 py-2 text-xs">
                        <summary className="cursor-pointer font-semibold text-muted-fg">{t("Butiran & permintaan tepat ke TikTok")}</summary>
                        <div className="mt-2"><BeforeAfter before={{}} after={r.after} cur={rv.currency} /></div>
                        {r.request && (
                          <>
                            <p className="mt-2 font-mono text-ink">POST {r.request.path}</p>
                            <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-2 font-mono text-[11px] text-ink">{JSON.stringify(r.request.body, null, 2)}</pre>
                          </>
                        )}
                      </details>
                    )}
                    {!r.ok && (
                      <button type="button" className="btn-ghost mt-2 !px-2 !py-1 text-xs !text-red-700"
                        onClick={() => { dropPlan(r.key); setRv((v) => (v ? { ...v, results: v.results.filter((x) => x.key !== r.key) } : v)); }}>
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Buang pelan ini")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </Section>

          <div className="space-y-2 text-sm">
            {!rv.gate.allowed ? (
              <p className="rounded-lg bg-slate-100 px-3 py-2 text-slate-800">{gateText(rv.gate.reasonKey, rv.gate.reason ?? "")}</p>
            ) : rv.gate.mode !== "live" || rv.gate.demo ? (
              <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Mod ujian — tiada kempen dicipta di TikTok. Setiap pelan hanya direkod dalam log.")}
              </p>
            ) : (
              <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                <Zap className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Selepas disahkan, setiap pelan dicipta terus di TikTok dan mula berbelanja.")}
              </p>
            )}
            <p className="text-xs text-muted-fg">
              {t("Satu tugasan akan direkod di Tugasan & Log → Tugasan Batch. Pelan dijalankan satu demi satu di latar belakang — anda boleh tutup halaman ini. Pelan yang gagal tidak menghalang yang lain dan boleh dicuba semula.")}
            </p>
          </div>
        </>
      ) : null}
      {rvErr && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          <span className="flex-1">{rvErr}</span>
          {!rv && <button type="button" className="btn-ghost !px-3 !py-1 text-xs" onClick={() => void review()}>{t("Cuba lagi")}</button>}
        </div>
      )}
    </div>
  );

  const doneView = done && (
    <div className="glass space-y-3 rounded-2xl p-5">
      <p className="flex items-start gap-2 text-ink">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
        <span>
          <b>{t("Tugasan #{id} dihantar.", { id: done.job_id })}</b>{" "}
          {t("{n} pelan dijalankan satu demi satu di latar belakang — anda boleh tutup halaman ini.", { n: done.total })}
        </span>
      </p>
      <p className="text-xs text-muted-fg">{t("Selepas kempen dicipta, buka tugasan ini dan tekan \"Pasang peraturan\" untuk terus menyasarkan kempen baharu dengan Peraturan Auto.")}</p>
      {rv && (rv.gate.mode !== "live" || rv.gate.demo) && (
        <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Mod ujian — tiada kempen dicipta di TikTok. Setiap pelan hanya direkod dalam log.")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={() => setJobOpen(done.job_id)}>
          <ListChecks className="h-4 w-4" aria-hidden="true" />{t("Lihat tugasan #{id}", { id: done.job_id })}
        </button>
        <button type="button" className="btn-ghost" onClick={() => goTab("gmv-log")}>{t("Buka Tugasan & Log")}</button>
        <button type="button" className="btn-ghost" onClick={restart}><Plus className="h-4 w-4" aria-hidden="true" />{t("Batch baharu")}</button>
      </div>
    </div>
  );

  const next1 = !!block1 || !sp;
  return (
    <div className="space-y-4">
      <div className="glass rounded-2xl px-3 py-4"><Steps step={step} /></div>

      {done ? doneView : step === 1 ? stepBuild : step === 2 ? stepConfig : stepReview}

      {!done && (
        <div className="glass sticky bottom-2 z-10 flex flex-wrap items-center gap-2 rounded-2xl p-3">
          <p className="mr-auto text-sm font-semibold text-ink">{t("{n} pelan semuanya", { n: plans.length })}</p>
          {step === 1 && block1 && <p className="w-full text-xs text-muted-fg sm:order-none sm:w-auto">{block1}</p>}
          {step === 2 && block2 && <p className="w-full text-xs text-muted-fg sm:w-auto">{block2}</p>}
          {step > 1 && (
            <button type="button" className="btn-ghost min-h-[40px]" disabled={rvBusy || sending} onClick={() => { setStep(step === 3 ? 2 : 1); setRvErr(""); }}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali")}
            </button>
          )}
          {step === 1 && (
            <button type="button" className="btn min-h-[40px]" disabled={next1} onClick={() => setStep(2)}>
              {t("Seterusnya")}<ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {step === 2 && (
            <button type="button" className="btn min-h-[40px]" disabled={!!block2} onClick={() => void review()}>
              {t("Seterusnya")}<ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {step === 3 && (
            <button type="button" className="btn min-h-[40px]" disabled={rvBusy || sending || !rv || badN > 0 || !okN || !rv.gate.allowed} onClick={() => void submit()}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ListChecks className="h-4 w-4" aria-hidden="true" />}
              {t("Hantar {n} pelan", { n: okN })}
            </button>
          )}
        </div>
      )}

      {jobOpen != null && <JobDrawer id={jobOpen} autoRun onClose={() => setJobOpen(null)} />}
    </div>
  );
}
