"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, FlaskConical, ListChecks, Loader2, Lock, Package, Plug, Plus, Radio, Search,
  Store, X, XCircle, Zap,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { CreateType, IdentityOpt, PostOpt, ProductOpt, Recommend, StoreOpt, Usage } from "@/lib/adsCreate";
import { ErrorBox, Loading, Note, useJson, useEscClose } from "./kit";
import { BeforeAfter, money } from "./tabsAds";
import { AccessNote, ProposedNote, commitText, useGateText, type AccessInfo } from "./adsAccessUi";
import { GmvNoAccount, InfoTip, JobDrawer, acctLabel, type ScopeAccount } from "./iklan";
import { Avatar, at, ddmm, getJson, storeReason } from "./gmvCreate";
import { BreakEvenHint, avgPrice, useBrandMargin } from "./breakEven";
import { ShopProductsMore, useShopProducts } from "./useShopProducts";

/**
 * IKLAN → GMV Max → Cipta Kempen (key gmv-create). One page, as AdRate: Authorization & ad account → TikTok
 * Shop (GMV Max-eligible only) → one form for Product and LIVE. "Semak & cipta" shows the exact request and
 * every warning; "Sahkan & cipta" makes a single-item task (Tasks & Logs → Batch Tasks) that runs through
 * lib/adsWrite.ts (dry_run = logged only). Every TikTok read is triggered by the person on this page.
 */

type ScopeResp = { bid: number; auths: { id: string; demo: boolean; connected: string | null }[]; accounts: ScopeAccount[] };
type Gate = { allowed: boolean; reason: string; reasonKey?: string | null; mode: string; demo: boolean };
type Info = { source: "tiktok" | "demo" | "none"; note: string | null; currency: string; tz: string; advertiser_name: string; gate: Gate };
type StoresPayload = Info & { stores: StoreOpt[]; request_id?: string; today?: { n: number; tests: number }; gates?: { LIVE?: Gate & { notOpen?: boolean }; PRODUCT?: Gate & { notOpen?: boolean } } };
type StorePayload = Info & {
  store: StoreOpt; identities: IdentityOpt[]; products?: ProductOpt[]; products_total_page?: number; products_total?: number | null;
  usage?: Usage; recommend?: Recommend;
};
type Preview = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  request: { path: string; body: unknown }; gate: Gate; recommend: Recommend; currency: string; tz: string; source: string; access?: AccessInfo;
};
type Result = {
  status: "dry_run" | "ok" | "error" | "blocked" | "proposed" | "pending";
  code: number | null; message: string | null; requestId: string | null; verified: unknown;
};
type Committed = { result: Result; job_id?: number; pause?: { status: string; error: string | null } | null };
/** Product scope: all products / specific product groups / custom products + creatives (manual, per product). */
type PScope = "ALL" | "GROUPS" | "CUSTOM";
type Range = { start: string; end: string };

const newRequestId = () => `${Date.now()}${String(Math.floor(Math.random() * 1e5)).padStart(5, "0")}`;
const MAX_POSTS = 50;

export function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="glass rounded-2xl p-4">
      <h2 className="font-bold text-ink">{title}</h2>
      {hint && <p className="mt-0.5 text-sm text-muted-fg">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50 ${on ? "bg-primary" : "bg-slate-300"}`}>
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition ${on ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}

export function Choice<K extends string>({ name, value, options, onChange }: {
  name: string; value: K; onChange: (k: K) => void;
  options: { key: K; label: string; hint?: string; disabled?: boolean; icon?: ReactNode }[];
}) {
  return (
    <div className={`grid gap-2 ${options.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`} role="radiogroup">
      {options.map((o) => (
        <label key={o.key} className={`flex min-w-0 items-start gap-2 rounded-xl border-2 px-3 py-2 ${o.disabled ? "cursor-not-allowed bg-slate-50 opacity-70" : "cursor-pointer"} ${value === o.key ? "border-primary bg-primary/5" : "border-line bg-white"}`}>
          <input type="radio" name={name} className="mt-0.5 h-4 w-4" checked={value === o.key} disabled={o.disabled} onChange={() => onChange(o.key)} />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 font-semibold text-ink">{o.icon}{o.label}</span>
            {o.hint && <span className="block text-xs text-muted-fg">{o.hint}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

export function Thumb({ src }: { src: string | null }) {
  const [bad, setBad] = useState(false);
  return src && !bad
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={src} alt="" className="h-12 w-9 shrink-0 rounded-md object-cover" referrerPolicy="no-referrer" onError={() => setBad(true)} />
    : <span className="h-12 w-9 shrink-0 rounded-md bg-slate-100" aria-hidden="true" />;
}

export function GmvCreateTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope?for=gmv");
  const margin = useBrandMargin();

  // Authorization & account
  const [auth, setAuth] = useState("");
  const [adv, setAdv] = useState("");
  // Shop
  const [stores, setStores] = useState<StoresPayload | null>(null);
  const [storesErr, setStoresErr] = useState("");
  const [storesBusy, setStoresBusy] = useState(false);
  const [storeId, setStoreId] = useState("");
  // What the shop allows for the type
  const [type, setType] = useState<CreateType>("PRODUCT");
  const [sp, setSp] = useState<StorePayload | null>(null);
  const [spErr, setSpErr] = useState("");
  const [spBusy, setSpBusy] = useState(false);
  // Form
  const [name, setName] = useState("");
  const [nameAuto, setNameAuto] = useState(true);
  const [budget, setBudget] = useState("");
  const [budgetSet, setBudgetSet] = useState(false);
  const [roas, setRoas] = useState("");
  const [roasSet, setRoasSet] = useState(false);
  const [statusAfter, setStatusAfter] = useState<"ENABLE" | "DISABLE">("ENABLE");
  const [pscope, setPscope] = useState<PScope>("GROUPS");
  const [spus, setSpus] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const shop = useShopProducts(adv, storeId, type === "PRODUCT" ? sp : null, q);
  const [creative, setCreative] = useState<"AUTO" | "MANUAL">("AUTO");
  const [vidIds, setVidIds] = useState<string[]>([]);
  const [aff, setAff] = useState(true);
  const [liveId, setLiveId] = useState("");
  const [sched, setSched] = useState<"continuous" | "window">("continuous");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [pdOn, setPdOn] = useState(false);
  const [pdAuto, setPdAuto] = useState(true);
  const [pdRanges, setPdRanges] = useState<Range[]>([]);
  const [pdMult, setPdMult] = useState("90");
  const [pdPct, setPdPct] = useState("100");
  const [pdLim, setPdLim] = useState("3");
  // Recommendation
  const [rec, setRec] = useState<Recommend>(null);
  const [recBusy, setRecBusy] = useState(false);
  // Manual creatives: item_id → products it is assigned to (null = every campaign product it features)
  const [picked, setPicked] = useState<Record<string, string[] | null>>({});
  const [posts, setPosts] = useState<PostOpt[] | null>(null);
  const [postsBusy, setPostsBusy] = useState(false);
  const [postsErr, setPostsErr] = useState("");
  const [postQ, setPostQ] = useState("");
  const [postKw, setPostKw] = useState("");
  const [bySpu, setBySpu] = useState<Record<string, PostOpt[] | "busy" | "error">>({});
  const [openSpu, setOpenSpu] = useState("");
  // Submit
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pv, setPv] = useState<Preview | null>(null);
  const [done, setDone] = useState<Committed | null>(null);
  const [jobOpen, setJobOpen] = useState<number | null>(null);

  const data = scope.data;
  const account = data?.accounts.find((a) => a.id === adv);
  const cur = stores?.currency ?? account?.currency ?? "MYR";
  const manual = type === "PRODUCT" && (pscope === "CUSTOM" || creative === "MANUAL");
  const spusKey = spus.join(",");

  // Prefill: the only authorization; the remembered (or only) ad account.
  useEffect(() => {
    if (!data) return;
    if (data.auths.length === 1) setAuth(data.auths[0].id);
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.scope.${data.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = data.accounts.find((x) => x.id === saved.adv) ?? (data.accounts.length === 1 ? data.accounts[0] : undefined);
    if (a) setAdv(a.id);
  }, [data]);

  // The account's shops.
  useEffect(() => {
    setStores(null); setStoreId(""); setSp(null); setStoresErr("");
    if (!adv || !auth) return;
    let gone = false;
    setStoresBusy(true);
    getJson<StoresPayload>(`/api/brand/ads/gmv/create?part=stores&advertiser_id=${encodeURIComponent(adv)}`)
      .then((d) => {
        if (gone) return;
        setStores(d);
        if (d.gates?.PRODUCT?.notOpen && !d.gates?.LIVE?.notOpen) setType("LIVE");
        const ok = d.stores.filter((s) => s.usable);
        if (ok.length === 1) setStoreId(ok[0].store_id);
      })
      .catch((e) => { if (!gone) setStoresErr(e?.message ? tx(e.message) : t("Gagal memuatkan data.")); })
      .finally(() => { if (!gone) setStoresBusy(false); });
    return () => { gone = true; };
  }, [adv, auth, t, tx]);
  const productLocked = !!stores?.gates?.PRODUCT?.notOpen;

  // Identities, products and shop usage for the type.
  useEffect(() => {
    setSp(null); setSpErr(""); setLiveId(""); setSpus([]); setPicked({}); setPosts(null); setBySpu({}); setOpenSpu("");
    setRec(null);
    if (!adv || !storeId) return;
    let gone = false;
    setSpBusy(true);
    getJson<StorePayload>(`/api/brand/ads/gmv/create?part=store&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=${type}`)
      .then((d) => {
        if (gone) return;
        setSp(d);
        setVidIds(d.identities.filter((i) => i.product_ok).slice(0, 20).map((i) => i.identity_id));
        setPscope(type === "PRODUCT" && d.usage?.promote_all ? "ALL" : "GROUPS");
        setCreative("AUTO");
      })
      .catch((e) => { if (!gone) setSpErr(e?.message ? tx(e.message) : t("Gagal memuatkan data.")); })
      .finally(() => { if (!gone) setSpBusy(false); });
    return () => { gone = true; };
  }, [adv, storeId, type, t, tx]);

  // TikTok's suggestion for the current choice (Product "all" comes with the shop; others are read on change).
  useEffect(() => {
    if (!sp) return;
    let gone = false;
    const apply = (r: Recommend) => {
      setRec(r);
      if (r?.budget != null && !budgetSet) setBudget(String(r.budget));
      if (r?.roas_bid != null && !roasSet) setRoas(String(r.roas_bid));
    };
    if (type === "PRODUCT" && pscope === "ALL") { apply(sp.recommend ?? null); return; }
    const qs = type === "LIVE" ? (liveId ? `identity_id=${encodeURIComponent(liveId)}` : "") : (spusKey ? `spus=${encodeURIComponent(spusKey)}` : "");
    if (!qs) { setRec(null); return; }
    const h = setTimeout(() => {
      setRecBusy(true);
      getJson<{ recommend: Recommend }>(`/api/brand/ads/gmv/create?part=recommend&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=${type}&${qs}`)
        .then((d) => { if (!gone) apply(d.recommend); })
        .catch(() => { if (!gone) setRec(null); })
        .finally(() => { if (!gone) setRecBusy(false); });
    }, 500);
    return () => { gone = true; clearTimeout(h); };
  }, [sp, type, pscope, liveId, spusKey, adv, storeId, budgetSet, roasSet]);

  // Manual selection (all products / product groups): the posts, read when the mode or the products change.
  useEffect(() => {
    if (!sp || !manual || pscope === "CUSTOM") return;
    if (pscope === "GROUPS" && !spusKey) { setPosts([]); return; }
    let gone = false;
    const h = setTimeout(() => {
      setPostsBusy(true); setPostsErr("");
      const qs = `${pscope === "GROUPS" ? `&spus=${encodeURIComponent(spusKey)}` : ""}${postKw ? `&keyword=${encodeURIComponent(postKw)}` : ""}`;
      getJson<{ posts: PostOpt[] }>(`/api/brand/ads/gmv/create?part=posts&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=PRODUCT${qs}`)
        .then((d) => { if (!gone) setPosts(d.posts); })
        .catch((e) => { if (!gone) setPostsErr(e?.message ? tx(e.message) : t("Gagal memuatkan data.")); })
        .finally(() => { if (!gone) setPostsBusy(false); });
    }, 400);
    return () => { gone = true; clearTimeout(h); };
  }, [sp, manual, pscope, spusKey, postKw, adv, storeId, t, tx]);

  // Changing the product scope starts the creative choice afresh.
  const changeScope = (k: PScope) => {
    setPscope(k); setPicked({}); setPosts(null); setBySpu({}); setOpenSpu("");
    if (k === "ALL") setSpus([]);
  };

  const loadSpuPosts = (spu: string) => {
    setOpenSpu((o) => (o === spu ? "" : spu));
    if (bySpu[spu] && bySpu[spu] !== "error") return;
    setBySpu((m) => ({ ...m, [spu]: "busy" }));
    getJson<{ posts: PostOpt[] }>(`/api/brand/ads/gmv/create?part=posts&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=PRODUCT&spus=${encodeURIComponent(spu)}`)
      .then((d) => setBySpu((m) => ({ ...m, [spu]: d.posts })))
      .catch(() => setBySpu((m) => ({ ...m, [spu]: "error" })));
  };

  const pickCount = Object.keys(picked).length;
  const togglePost = (id: string, forSpu: string | null) => {
    setPicked((m) => {
      const n = { ...m };
      if (forSpu == null) {
        if (id in n) delete n[id];
        else if (Object.keys(n).length < MAX_POSTS) n[id] = null;
        return n;
      }
      const list = n[id] ?? [];
      if (list.includes(forSpu)) {
        const rest = list.filter((s) => s !== forSpu);
        if (rest.length) n[id] = rest; else delete n[id];
      } else if (id in n || Object.keys(n).length < MAX_POSTS) {
        n[id] = [...list, forSpu];
      }
      return n;
    });
  };
  const toggleSpu = (spu: string, on: boolean) => {
    setSpus((s) => (on ? [...s, spu] : s.filter((x) => x !== spu)));
    if (!on) {
      // Its creatives go with it.
      setPicked((m) => {
        const n: Record<string, string[] | null> = {};
        for (const [k, v] of Object.entries(m)) {
          if (v == null) { n[k] = v; continue; }
          const rest = v.filter((x) => x !== spu);
          if (rest.length) n[k] = rest;
        }
        return n;
      });
    }
  };

  // Suggested name, until the person edits it.
  const prodTitle = useMemo(() => new Map(shop.products.map((p) => [p.spu, p.title])), [shop.products]);
  useEffect(() => {
    if (!nameAuto || !sp) return;
    if (type === "LIVE") {
      const id = sp.identities.find((i) => i.identity_id === liveId);
      setName(`LIVE GMV Max · ${id ? at(id) : ""} · ${ddmm()}`);
    } else {
      setName(`Product GMV Max · ${pscope === "ALL" ? t("Semua produk") : t("{n} produk", { n: spus.length })} · ${ddmm()}`);
    }
  }, [nameAuto, sp, type, liveId, pscope, spus.length, t]);

  const value = () => ({
    advertiser_id: adv, store_id: storeId, type, campaign_name: name, budget: Number(budget), roas_bid: Number(roas),
    identity_ids: type === "LIVE" ? [liveId] : vidIds,
    product_mode: pscope === "ALL" ? "ALL" : "CUSTOM", spus,
    creative_mode: manual ? "MANUAL" : "AUTO",
    items: Object.entries(picked).map(([item_id, s]) => ({ item_id, spus: s })),
    affiliate_posts: aff,
    schedule: sched, start_local: sched === "window" ? start : "", end_local: sched === "window" ? end : "",
    status_after: statusAfter,
    promotion_days: pdOn
      ? { is_enabled: true, auto_schedule_enabled: pdAuto, roas_bid_multiplier: Number(pdMult), budget_increase_percentage: Number(pdPct),
          increase_limit: Number(pdLim), custom: pdRanges.filter((r) => r.start || r.end) }
      : { is_enabled: false },
    request_id: stores?.request_id ?? "",
  });

  // Why "Semak & cipta" is greyed (shown under the button).
  const block = useMemo(() => {
    if (!auth || !adv) return t("Pilih akaun iklan untuk teruskan.");
    if (stores?.source === "none") return stores.note ?? t("Sambung semula akaun iklan TikTok untuk mencipta kempen GMV Max.");
    if (!storeId) return t("Pilih kedai untuk teruskan.");
    if (!sp) return t("Membaca kedai…");
    if (type === "LIVE" && !liveId) return t("Pilih satu akaun TikTok untuk LIVE untuk teruskan.");
    if (type === "PRODUCT" && pscope !== "ALL" && !spus.length) return t("Pilih sekurang-kurangnya satu produk untuk teruskan.");
    if (manual && !pickCount) return t("Pilih sekurang-kurangnya satu video untuk teruskan.");
    if (!name.trim()) return t("Isi nama kempen untuk teruskan.");
    if (!(Number(budget) > 0)) return t("Isi bajet harian untuk teruskan.");
    if (!(Number(roas) > 0)) return t("Isi ROI target untuk teruskan.");
    if (sched === "window" && (!start || !end)) return t("Pilih masa mula dan masa tamat untuk tetingkap tetap.");
    if (pdOn && !pdAuto && !pdRanges.some((r) => r.start && r.end)) return t("Tambah sekurang-kurangnya satu tarikh promosi, atau guna hari promosi TikTok Shop.");
    return "";
  }, [auth, adv, stores, storeId, sp, type, liveId, pscope, spus, manual, pickCount, name, budget, roas, sched, start, end, pdOn, pdAuto, pdRanges, t]);

  const preview = async () => {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/brand/ads/gmv/create", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step: "preview", value: value() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menyemak perubahan."));
      setDone(null); setPv(d);
      try { if (data) localStorage.setItem(`nl.iklan.scope.${data.bid}`, JSON.stringify({ adv, store: storeId })); } catch { /* private mode */ }
    } catch (e: any) {
      setErr(e?.message || t("Gagal menyemak perubahan."));
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/brand/ads/gmv/create", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step: "commit", value: value() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!d.result) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menghantar perubahan."));
      setDone(d);
      const st = d.result.status;
      if (st === "ok" || st === "dry_run") {
        setStores((s) => s && {
          ...s, request_id: newRequestId(),
          today: { n: (s.today?.n ?? 0) + 1, tests: (s.today?.tests ?? 0) + (st === "dry_run" ? 1 : 0) },
        });
      }
    } catch (e: any) {
      setErr(e?.message || t("Gagal menghantar perubahan."));
    } finally {
      setBusy(false);
    }
  };

  const closeModal = () => { if (!busy) { setPv(null); setDone(null); } };
  useEscClose(closeModal, false, !!pv);

  const prods = useMemo(() => shop.products.filter(shop.match).sort((a, b) => Number(b.usable) - Number(a.usable)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [shop.products, shop.match]);
  const liveList = useMemo(() => [...(sp?.identities ?? [])].sort((a, b) => Number(b.live_ok) - Number(a.live_ok)), [sp]);
  // Order value for "ROI pulang modal": the chosen products' price (all available products when none are picked);
  // for LIVE, the brand's 30-day average LIVE order value.
  const aov = useMemo(() => {
    if (type !== "PRODUCT") return margin.live_aov ?? null;
    const list = shop.products;
    const chosen = spus.length ? list.filter((p) => spus.includes(p.spu)) : list.filter((p) => p.usable);
    return avgPrice(chosen.map((p) => p.price));
  }, [type, shop.products, spus, margin.live_aov]);
  const vidList = useMemo(() => (sp?.identities ?? []).filter((i) => i.product_ok), [sp]);
  const okStores = (stores?.stores ?? []).filter((s) => s.usable);
  const hiddenStores = (stores?.stores ?? []).filter((s) => !s.usable);
  const today = stores?.today;
  const sel = "input min-h-[40px] w-full !py-1.5 text-sm";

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

  const postRow = (p: PostOpt, forSpu: string | null) => {
    const on = forSpu == null ? p.item_id in picked : (picked[p.item_id] ?? []).includes(forSpu);
    const full = !on && pickCount >= MAX_POSTS && !(p.item_id in picked);
    const names = p.spus.map((s) => prodTitle.get(s) ?? s);
    return (
      <label key={`${forSpu ?? "all"}-${p.item_id}`} className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 py-1.5 ${full ? "cursor-not-allowed opacity-60" : "cursor-pointer"} ${on ? "border-primary bg-primary/5" : "border-line bg-white"}`}>
        <input type="checkbox" className="h-4 w-4" checked={on} disabled={full} onChange={() => togglePost(p.item_id, forSpu)} />
        <Thumb src={p.cover} />
        <span className="min-w-0 flex-1">
          <span className="pv line-clamp-2 text-xs font-semibold text-ink">{p.text || t("(tiada kapsyen)")}</span>
          <span className="block truncate text-[11px] text-muted-fg">
            {p.user_name ? <span className="pv">@{p.user_name}</span> : null}{p.user_name ? " · " : ""}ID {p.item_id}
          </span>
          {forSpu == null && names.length > 0 && (
            <span className="pv block truncate text-[11px] text-muted-fg">{t("Produk")}: {names.join(", ")}</span>
          )}
        </span>
      </label>
    );
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-fg">
        {t("{n} kempen dicipta hari ini", { n: today?.n ?? 0 })}
        {today && today.tests > 0 && <> · {t("{n} daripadanya mod ujian (tiada di TikTok)", { n: today.tests })}</>}
      </p>

      <Section title={t("Pilih Kebenaran & Akaun")} hint={t("Pilih kebenaran TikTok dahulu, kemudian pilih akaun iklan yang berkaitan")}>
        <div className="grid gap-3 sm:grid-cols-2 lg:max-w-3xl">
          <label className="block">
            <span className="label">{t("Kebenaran TikTok")}</span>
            <select className={sel} value={auth} onChange={(e) => setAuth(e.target.value)}>
              {data.auths.length > 1 && <option value="">{t("Pilih kebenaran")}</option>}
              {data.auths.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.demo ? t("TikTok For Business (demo)") : t("TikTok For Business · disambung {d}", { d: a.connected ?? "—" })}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">{t("Akaun Iklan")}</span>
            <select className={`${sel} pv`} value={adv} onChange={(e) => setAdv(e.target.value)} disabled={!auth}>
              <option value="">{data.accounts.length ? t("Pilih akaun iklan") : t("Tiada akaun iklan dipilih")}</option>
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
            </select>
          </label>
        </div>
        {!data.accounts.length && <GmvNoAccount compact goTab={goTab} />}
      </Section>

      <Section title={t("Pilih Kedai TikTok")} hint={t("Pilih kedai untuk dipromosi. Hanya kedai yang layak GMV Max ditunjukkan")}>
        {!adv ? (
          <p className="py-4 text-center text-sm text-muted-fg">{t("Pilih akaun iklan dahulu.")}</p>
        ) : storesBusy && !stores ? (
          <p className="flex items-center justify-center gap-2 py-4 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kedai…")}</p>
        ) : storesErr ? (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{storesErr}</p>
        ) : stores?.source === "none" ? (
          <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-800">{stores.note}</p>
        ) : !okStores.length ? (
          <p className="py-4 text-center text-sm text-muted-fg">{t("Tiada kedai tersedia untuk akaun ini")}</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {okStores.map((s) => (
              <label key={s.store_id} className={`flex min-w-0 cursor-pointer items-center gap-3 rounded-xl border-2 px-3 py-2 ${storeId === s.store_id ? "border-primary bg-primary/5" : "border-line bg-white"}`}>
                <input type="radio" name="store" className="h-4 w-4" checked={storeId === s.store_id} onChange={() => setStoreId(s.store_id)} />
                <Store className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="pv block truncate font-semibold text-ink">{s.store_name}</span>
                  <span className="block text-xs text-muted-fg">ID {s.store_id}</span>
                </span>
              </label>
            ))}
          </div>
        )}
        {stores && stores.source !== "none" && hiddenStores.length > 0 && (
          <p className="mt-2 flex items-center gap-1 text-xs text-muted-fg">
            {t("{n} kedai lain tidak layak dan disembunyikan.", { n: hiddenStores.length })}
            <InfoTip label={t("Kenapa?")} text={
              <ul className="space-y-1">
                {hiddenStores.map((s) => <li key={s.store_id}><b className="pv">{s.store_name}</b>: {storeReason(s, t)}</li>)}
              </ul>
            } />
          </p>
        )}
      </Section>

      {storeId && (spBusy && !sp ? (
        <div className="glass rounded-2xl p-4"><Loading /></div>
      ) : spErr ? (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">{spErr}</p>
      ) : sp ? (
        <>
          <Section title={t("Tetapan kempen")}>
            <div className="space-y-4">
              <fieldset>
                <legend className="label">{t("Jenis promosi")}</legend>
                <Choice name="ptype" value={type} onChange={(k) => { if (k === type) return; setSp(null); setSpBusy(true); setType(k); setBudgetSet(false); setRoasSet(false); }}
                  options={[
                    productLocked
                      ? { key: "PRODUCT", label: t("Produk"), disabled: true, hint: t("Akan dibuka selepas ujian — cipta kempen Produk belum diuji secara langsung dengan TikTok."), icon: <Lock className="h-4 w-4 text-muted-fg" aria-hidden="true" /> }
                      : { key: "PRODUCT", label: t("Produk"), hint: t("TikTok pilih video dan produk terbaik untuk dijual."), icon: <Package className="h-4 w-4 text-primary" aria-hidden="true" /> },
                    { key: "LIVE", label: "LIVE", hint: t("Tolak penonton ke LIVE satu akaun TikTok."), icon: <Radio className="h-4 w-4 text-primary" aria-hidden="true" /> },
                  ]} />
              </fieldset>

              <label className="block">
                <span className="label">{t("Nama kempen")}</span>
                <input className="input pv" value={name} maxLength={512} onChange={(e) => { setName(e.target.value); setNameAuto(false); }} />
              </label>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="label">{t("Bajet harian ({c})", { c: cur })}</span>
                  <input className="input font-bold tabular-nums" inputMode="decimal" value={budget}
                    onChange={(e) => { setBudget(e.target.value); setBudgetSet(true); }} />
                  {rec?.budget != null && (
                    <button type="button" className="chip mt-1 bg-primary/10 text-primary" onClick={() => { setBudget(String(rec.budget)); setBudgetSet(true); }}>
                      {t("Disyorkan: {v}", { v: money(rec.budget, cur) })}
                    </button>
                  )}
                </label>
                <label className="block">
                  <span className="label">{t("ROI target")}</span>
                  <input className="input font-bold tabular-nums" inputMode="decimal" value={roas}
                    onChange={(e) => { setRoas(e.target.value); setRoasSet(true); }} />
                  {rec?.roas_bid != null && (
                    <button type="button" className="chip mt-1 bg-primary/10 text-primary" onClick={() => { setRoas(String(rec.roas_bid)); setRoasSet(true); }}>
                      {t("Disyorkan: {v}", { v: rec.roas_bid })}
                    </button>
                  )}
                  <BreakEvenHint m={margin} cur={cur} aov={aov} live={type !== "PRODUCT"} roas={roas} onSet={(v) => { setRoas(v); setRoasSet(true); }} />
                  <span className="block text-[11px] text-muted-fg">{t("Contoh: 3 = sasaran jualan RM3 untuk setiap RM1 iklan.")}</span>
                </label>
              </div>
              {recBusy ? (
                <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Membaca cadangan TikTok…")}</p>
              ) : rec == null && (type === "LIVE" ? !!liveId : pscope === "ALL" || spus.length > 0) ? (
                <p className="text-xs text-muted-fg">{t("Tiada cadangan TikTok untuk pilihan ini — isi sendiri.")}</p>
              ) : null}

              <fieldset>
                <legend className="label">{t("Status selepas dicipta")}</legend>
                <Choice name="status-after" value={statusAfter} onChange={setStatusAfter}
                  options={[
                    { key: "ENABLE", label: t("Aktif"), hint: t("Kempen mula berbelanja mengikut jadual.") },
                    { key: "DISABLE", label: t("Berhenti"), hint: t("Kempen dicipta, kemudian dihentikan sementara serta-merta. Aktifkan bila sedia.") },
                  ]} />
              </fieldset>
            </div>
          </Section>

          {type === "PRODUCT" ? (
            <Section title={t("Produk & kreatif")}>
              <div className="space-y-4">
                <fieldset>
                  <legend className="label">{t("Skop produk")}</legend>
                  <Choice name="pscope" value={pscope} onChange={changeScope}
                    options={[
                      { key: "ALL", label: t("Semua produk"), disabled: !sp.usage?.promote_all,
                        hint: sp.usage?.promote_all ? t("TikTok pilih produk terbaik dari seluruh kedai.") : t("TikTok tidak membenarkan \"Semua produk\" untuk kedai ini sekarang — pilih produk tertentu.") },
                      { key: "GROUPS", label: t("Kumpulan produk tertentu"), hint: t("Pilih produk (maksimum 50).") },
                      { key: "CUSTOM", label: t("Produk + kreatif tersuai"), hint: t("Pilih produk, kemudian video untuk setiap produk.") },
                    ]} />
                </fieldset>

                {pscope !== "ALL" && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <label className="relative min-w-0 flex-1">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
                        <input className="input !py-1.5 !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari produk")} aria-label={t("Cari produk")} />
                      </label>
                      <span className="shrink-0 text-xs font-semibold text-muted-fg">{t("{n}/50 dipilih", { n: spus.length })}</span>
                    </div>
                    {!prods.length && !shop.searchBusy && <p className="text-sm text-muted-fg">{t("Tiada produk dijumpai.")}</p>}
                    <div className="grid max-h-80 gap-1 overflow-y-auto pr-1 md:grid-cols-2">
                      {prods.map((p) => {
                        const on = spus.includes(p.spu);
                        return (
                          <label key={p.spu} className={`flex min-w-0 items-center gap-2 rounded-lg border px-2 py-1.5 ${p.usable ? "cursor-pointer" : "cursor-not-allowed bg-slate-50 opacity-75"} ${on ? "border-primary bg-primary/5" : "border-line bg-white"}`}>
                            <input type="checkbox" className="h-4 w-4" disabled={!p.usable || (!on && spus.length >= 50)} checked={on}
                              onChange={(e) => toggleSpu(p.spu, e.target.checked)} />
                            {p.image
                              // eslint-disable-next-line @next/next/no-img-element
                              ? <img src={p.image} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" referrerPolicy="no-referrer" />
                              : <span className="h-9 w-9 shrink-0 rounded-md bg-slate-100" aria-hidden="true" />}
                            <span className="min-w-0 flex-1">
                              <span className="pv line-clamp-2 text-xs font-semibold text-ink">{p.title}</span>
                              <span className="block text-[11px] text-muted-fg">
                                {p.price ? `${p.currency ?? ""} ${p.price}` : ""}{p.sales != null ? ` · ${t("{n} terjual", { n: p.sales })}` : ""}
                              </span>
                            </span>
                            {!p.usable && <span className="chip shrink-0 bg-slate-100 text-slate-700">{p.reason === "OCCUPIED" ? t("Dalam kempen lain") : t("Tidak tersedia")}</span>}
                          </label>
                        );
                      })}
                    </div>
                    <ShopProductsMore shop={shop} />
                  </div>
                )}

                <fieldset>
                  <legend className="label">{t("Mod kreatif")}</legend>
                  {pscope === "CUSTOM" ? (
                    <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-ink">{t("Pilihan manual — pilih video untuk setiap produk di bawah.")}</p>
                  ) : (
                    <Choice name="creative" value={creative} onChange={(k) => { setCreative(k); setPicked({}); }}
                      options={[
                        { key: "AUTO", label: t("Pilihan automatik"), hint: t("TikTok pilih video terbaik dari akaun yang dipilih.") },
                        { key: "MANUAL", label: t("Pilihan manual"), hint: t("Anda pilih video sendiri (maksimum 50).") },
                      ]} />
                  )}
                </fieldset>

                {!manual && (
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
                )}

                {manual && pscope !== "CUSTOM" && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <form className="relative min-w-0 flex-1" onSubmit={(e) => { e.preventDefault(); setPostKw(postQ.trim()); }}>
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
                        <input className="input !py-1.5 !pl-9" value={postQ} onChange={(e) => setPostQ(e.target.value)}
                          placeholder={t("Cari kapsyen atau ID video, tekan Enter")} aria-label={t("Cari video")} />
                      </form>
                      <span className="shrink-0 text-xs font-semibold text-muted-fg">{t("{n}/50 video dipilih", { n: pickCount })}</span>
                    </div>
                    {pscope === "GROUPS" && !spus.length ? (
                      <p className="text-sm text-muted-fg">{t("Pilih produk dahulu untuk melihat videonya.")}</p>
                    ) : postsBusy && !posts ? (
                      <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca video…")}</p>
                    ) : postsErr ? (
                      <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{postsErr}</p>
                    ) : posts && !posts.length ? (
                      <p className="text-sm text-muted-fg">{t("Tiada video yang boleh digunakan untuk pilihan ini.")}</p>
                    ) : (
                      <div className={`grid max-h-96 gap-1 overflow-y-auto pr-1 md:grid-cols-2 ${postsBusy ? "opacity-60" : ""}`}>
                        {(posts ?? []).map((p) => postRow(p, null))}
                      </div>
                    )}
                  </div>
                )}

                {pscope === "CUSTOM" && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-muted-fg">{t("{n}/50 video dipilih", { n: pickCount })}</p>
                    {!spus.length && <p className="text-sm text-muted-fg">{t("Pilih produk dahulu untuk melihat videonya.")}</p>}
                    {spus.map((s) => {
                      const list = bySpu[s];
                      const n = Object.values(picked).filter((v) => v?.includes(s)).length;
                      const open = openSpu === s;
                      return (
                        <div key={s} className="rounded-xl border border-line bg-white">
                          <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" aria-expanded={open} onClick={() => loadSpuPosts(s)}>
                            {open ? <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />}
                            <span className="pv min-w-0 flex-1 truncate text-sm font-semibold text-ink">{prodTitle.get(s) ?? s}</span>
                            <span className={`chip shrink-0 ${n ? "bg-primary/10 text-primary" : "bg-slate-100 text-slate-700"}`}>{t("{n} video", { n })}</span>
                          </button>
                          {open && (
                            <div className="border-t border-line p-2">
                              {list === "busy" || list === undefined ? (
                                <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca video…")}</p>
                              ) : list === "error" ? (
                                <p className="text-sm text-red-800">{t("Gagal memuatkan data.")}</p>
                              ) : !list.length ? (
                                <p className="text-sm text-muted-fg">{t("Tiada video yang boleh digunakan untuk produk ini.")}</p>
                              ) : (
                                <div className="grid max-h-80 gap-1 overflow-y-auto pr-1 md:grid-cols-2">{list.map((p) => postRow(p, s))}</div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </Section>
          ) : (
            <Section title={t("Akaun TikTok untuk LIVE")} hint={t("Satu kempen LIVE untuk satu akaun. Akaun yang sudah ada kempen LIVE aktif tidak boleh dipilih.")}>
              {!liveList.length && <p className="text-sm text-muted-fg">{t("Tiada akaun TikTok untuk kedai ini.")}</p>}
              <div className="grid gap-1.5 md:grid-cols-2">
                {liveList.map((i) => (
                  <label key={i.identity_id} className={`flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2 ${i.live_ok ? "cursor-pointer" : "cursor-not-allowed bg-slate-50 opacity-80"} ${liveId === i.identity_id ? "border-primary bg-primary/5" : "border-line bg-white"}`}>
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
            </Section>
          )}

          <Section title={t("Jadual kempen")}>
            <Choice name="sched" value={sched} onChange={setSched}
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
          </Section>

          <Section title={t("Hari promosi")} hint={t("Pada hari promosi TikTok turunkan ROI target dan naikkan bajet secara automatik; bajet kembali ke asal setiap hari.")}>
            <div className="flex items-center gap-3">
              <Switch on={pdOn} onChange={setPdOn} label={t("Hari promosi")} />
              <span className="text-sm font-semibold text-ink">{pdOn ? t("Hidup") : t("Mati")}</span>
            </div>
            {pdOn && (
              <div className="mt-3 space-y-3 lg:max-w-3xl">
                <Choice name="pd-when" value={pdAuto ? "auto" : "manual"} onChange={(k) => setPdAuto(k === "auto")}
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
                      {["90", "80", "70"].map((m) => (
                        <option key={m} value={m}>
                          {t("Turun {r}%", { r: 100 - Number(m) })}{Number(roas) > 0 ? ` (${roas} → ${(Math.round(Number(roas) * Number(m)) / 100).toFixed(1)})` : ""}
                        </option>
                      ))}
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
          </Section>

          {type === "PRODUCT" && (
            <Section title={t("Kandungan affiliate")}>
              <div className="space-y-3">
                <div className="flex items-start gap-3">
                  <Switch on={aff && !manual} onChange={setAff} label={t("Siaran affiliate")} disabled={manual} />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-ink">{t("Siaran affiliate")}</span>
                    <span className="block text-xs text-muted-fg">
                      {manual ? t("Hanya untuk mod kreatif automatik.") : t("Benarkan video creator affiliate yang mempromosi produk anda digunakan sebagai iklan.")}
                    </span>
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
            </Section>
          )}

          <div className="glass sticky bottom-2 z-10 rounded-2xl p-3">
            {err && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{err}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {block && !busy && <p className="mr-auto text-xs text-muted-fg">{block}</p>}
              <button type="button" className="btn min-h-[40px]" disabled={busy || !!block} onClick={preview}>
                {busy && !pv ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ListChecks className="h-4 w-4" aria-hidden="true" />}
                {t("Semak & cipta")}
              </button>
            </div>
          </div>
        </>
      ) : null)}

      {!storeId && adv && okStores.length > 0 && <Note>{t("Pilih kedai untuk teruskan.")}</Note>}

      {pv && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={closeModal}>
          <div role="dialog" aria-modal="true" aria-label={t("Semak kempen sebelum sahkan")}
            className="flex max-h-[94vh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
              <p className="font-extrabold text-ink">{done ? t("Keputusan") : t("Semak kempen sebelum sahkan")}</p>
              <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={closeModal} disabled={busy} aria-label={t("Tutup")}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
              {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800">{err}</p>}
              {!done ? (
                <>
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
                  <p className="text-xs text-muted-fg">{t("Satu tugasan akan direkod di Tugasan & Log → Tugasan Batch.")}</p>
                </>
              ) : (
                <div className="space-y-2">
                  {done.result.status === "proposed" && <ProposedNote />}
                  {done.result.status === "dry_run" && (
                    <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                      <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      {t("Direkod dalam log (mod ujian). Tiada kempen dicipta di TikTok.")}
                    </p>
                  )}
                  {done.result.status === "ok" && (
                    <p className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Kempen dicipta di TikTok.")}
                    </p>
                  )}
                  {done.result.status === "error" && (
                    <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{t("TikTok menolak kempen ini.")} {done.result.code != null && `(${done.result.code}) `}{done.result.message}</span>
                    </p>
                  )}
                  {done.result.status === "blocked" && (
                    <p className="flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-slate-800">
                      <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{tx(done.result.message)}
                    </p>
                  )}
                  {done.result.status === "pending" && (
                    <p className="flex items-start gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sky-900">
                      <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />{t("Tugasan masih berjalan — buka tugasan untuk melihat kemajuan.")}
                    </p>
                  )}
                  {done.pause && (
                    <p className="text-xs text-muted-fg">
                      {t("Langkah henti sementara")}: <b className="text-ink">{done.pause.status === "success" ? t("Kempen dihentikan sementara.") : done.pause.error ?? done.pause.status}</b>
                    </p>
                  )}
                  {done.result.requestId && <p className="text-xs text-muted-fg">request_id: <span className="font-mono">{done.result.requestId}</span></p>}
                </div>
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
              {!done ? (
                <>
                  <button type="button" className="btn-ghost" disabled={busy} onClick={closeModal}>{t("Batal")}</button>
                  <button type="button" className="btn" disabled={busy || !pv.gate.allowed || pv.access?.decision === "deny"} onClick={commit}>
                    {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{commitText(pv.access, t("Sahkan & cipta"), t)}
                  </button>
                </>
              ) : (
                <>
                  {done.job_id != null && (
                    <button type="button" className="btn-ghost" onClick={() => setJobOpen(done.job_id!)}>
                      <ListChecks className="h-4 w-4" aria-hidden="true" />{t("Lihat tugasan #{id}", { id: done.job_id })}
                    </button>
                  )}
                  <button type="button" className="btn" onClick={closeModal}>{t("Tutup")}</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {jobOpen != null && <JobDrawer id={jobOpen} onClose={() => setJobOpen(null)} />}
    </div>
  );
}
