"use client";

/**
 * IKLAN → Ads → Kempen (key run-smart), laid out like AdRate's Ads Campaigns page (fields and flow only; our own
 * wording and design): Authorization → Ad Account multi-select (max 10) → Refresh / Search; Type / Status / search
 * filters; summary chips; sort Name / Budget / Created; table [cb] | Campaign | Ad Account | Type | Status | Budget |
 * Created | Actions with an inline status switch and inline budget edit; a bulk bar (enable / pause / budget, preview →
 * batch job → undo); a right-hand drawer per campaign (metrics, last change, and for Smart+ the ad groups, ads,
 * creatives, review / appeal). Every write: review → confirm → lib/adsWrite.ts (dry_run = log only).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, Check, ChevronDown, Copy, ExternalLink, Info, Layers, Loader2, Lock, Pause, Pencil, Play, RefreshCw, Search,
  Plus, SlidersHorizontal, Tag, Trash2, X,
} from "lucide-react";
import { fmtRM } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { AdsCampaign, AdsPayload } from "@/lib/adsCampaigns";
import type { SpCampaign } from "@/lib/adsSmart";
import { ErrorBox, Loading, Note, useJson, useEscClose } from "./kit";
import { BillingLinks } from "./billingLinks";
import { BeforeAfter, GateCard, HistorySection, ModeBanner, ReconnectAdsButton, StatusChip, money } from "./tabsAds";
import { CampaignDetail, LastChange, MetricBlock, OBJECTIVE, ReviewModal, SmartModal, type ReviewTarget, type Target } from "./tabsSmart";
import { TtamLink } from "./smartCreatives";
import { ProposalsPanel, useAdsRole } from "./adsAccessUi";
import { JobDrawer, acctLabel } from "./iklan";
import { TtamCreateDialog } from "./adsTtamCreateUi";
import { LabelQuickPick, useAdsLabels, type AdsLabelLite } from "./adsLabelPick";
import { BindDialog } from "./adsLabels";
import { COPY_PREFILL_KEY } from "./adsCopy";
import { toast } from "@/lib/swal";

type ScopeResp = {
  bid: number;
  auths: { id: string; demo: boolean; connected: string | null; checked: string | null }[];
  accounts: { id: string; name: string | null; currency: string }[];
  mode?: string;
};
type SortKey = "name" | "budget" | "created";
type BulkKind = "enable" | "pause" | "budget";

const MAX_ACC = 10;
/** Salin Pantas copies up to 20 campaigns of one account at once (COPY_LIMITS.campaigns in lib/adsCopy.ts). */
const COPY_MAX = 20;
const keyOf = (c: { advertiser_id: string; campaign_id: string }) => `${c.advertiser_id}:${c.campaign_id}`;
/** TTAM pages remember their own accounts (GMV Max pages use nl.iklan.scope.<bid>). */
const scopeKey = (bid: number) => `nl.iklan.ttam.${bid}`;
const isDemoAdv = (adv: string) => adv.startsWith("DEMO-");
/** Opens the campaign in TikTok Ads Manager (the account's campaign list, filtered to this ID). */
const campaignUrl = (adv: string, cid: string) =>
  `https://ads.tiktok.com/i18n/perf/campaign?aadvid=${encodeURIComponent(adv)}&keyword=${encodeURIComponent(cid)}`;

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}

function TypeChip({ c }: { c: AdsCampaign }) {
  return c.ctype === "SMART"
    ? <span className="chip bg-violet-100 text-violet-900">Smart+</span>
    : <span className="chip bg-slate-100 text-slate-800">Manual</span>;
}

/* ── Ad Account multi-select (search, checkboxes, All (n), max 10) ── */

function AccountMulti({ accounts, sel, onChange, labels }: {
  accounts: ScopeResp["accounts"]; sel: string[]; onChange: (s: string[]) => void; labels: AdsLabelLite[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const needle = q.trim().toLowerCase();
  const list = accounts.filter((a) => !needle || a.id.includes(needle) || (a.name ?? "").toLowerCase().includes(needle));
  const allOn = list.length > 0 && list.slice(0, MAX_ACC).every((a) => sel.includes(a.id)) && (sel.length >= Math.min(MAX_ACC, list.length));
  const toggle = (id: string) => onChange(sel.includes(id) ? sel.filter((s) => s !== id) : sel.length >= MAX_ACC ? sel : [...sel, id]);
  const label = !sel.length ? t("Pilih akaun iklan")
    : sel.length === 1 ? acctLabel(accounts.find((a) => a.id === sel[0]) ?? { id: sel[0], name: null })
    : t("{n} akaun dipilih", { n: sel.length });
  return (
    <div className="relative w-full sm:w-72" ref={box}>
      <button type="button" className="input flex min-h-[40px] w-full items-center justify-between gap-2 !py-1.5 text-left text-sm"
        aria-haspopup="listbox" aria-expanded={open} aria-label={t("Akaun Iklan")} onClick={() => setOpen((o) => !o)} disabled={!accounts.length}>
        <span className="pv min-w-0 flex-1 truncate">{accounts.length ? label : t("Tiada akaun iklan dipilih")}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-full min-w-[18rem] max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-white p-2 shadow-lg">
          <input className="input mb-2 w-full !py-1.5 text-sm" placeholder={t("Cari nama atau ID akaun")} value={q}
            onChange={(e) => setQ(e.target.value)} aria-label={t("Cari nama atau ID akaun")} autoFocus />
          <LabelQuickPick className="mb-2 border-b border-line px-1 pb-2" labels={labels} available={accounts.map((a) => a.id)} sel={sel} max={MAX_ACC} onChange={onChange} />
          <label className="flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border-b border-line px-2 py-1.5 text-sm font-semibold">
            <input type="checkbox" className="h-4 w-4 accent-primary" checked={allOn}
              onChange={() => onChange(allOn ? sel.filter((s) => !list.some((a) => a.id === s)) : list.slice(0, MAX_ACC).map((a) => a.id))} />
            {t("Semua ({n})", { n: list.length })}
          </label>
          <ul role="listbox" aria-multiselectable="true" className="max-h-72 overflow-y-auto">
            {list.map((a) => {
              const on = sel.includes(a.id);
              const full = !on && sel.length >= MAX_ACC;
              return (
                <li key={a.id}>
                  <label className={`flex min-h-[40px] items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${full ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                    <input type="checkbox" className="h-4 w-4 accent-primary" checked={on} disabled={full} onChange={() => toggle(a.id)} />
                    <span className="pv min-w-0 flex-1 truncate" title={acctLabel(a)}>{acctLabel(a)}</span>
                    <span className="text-xs text-muted-fg">{a.currency}</span>
                  </label>
                </li>
              );
            })}
            {!list.length && <li className="px-2 py-2 text-sm text-muted-fg">{t("Tiada padanan.")}</li>}
          </ul>
          <p className="mt-1 border-t border-line px-2 pt-2 text-xs text-muted-fg">{t("Maksimum {n} akaun iklan sekali gus.", { n: MAX_ACC })}</p>
        </div>
      )}
    </div>
  );
}

/* ── Inline cells ───────────────────────────────────────────────── */

/** TikTok's delivery state under the on/off switch — in words, and hidden when it only repeats "on". */
const SECONDARY: Record<string, [string, string]> = {
  CAMPAIGN_STATUS_DISABLE: ["Berhenti", "bg-slate-100 text-slate-700"],
  CAMPAIGN_STATUS_DELETE: ["Dipadam", "bg-red-100 text-red-800"],
  CAMPAIGN_STATUS_BUDGET_EXCEED: ["Bajet kempen habis", "bg-amber-100 text-amber-900"],
  CAMPAIGN_STATUS_ADVERTISER_AUDIT: ["Akaun dalam semakan", "bg-amber-100 text-amber-900"],
  CAMPAIGN_STATUS_ADVERTISER_AUDIT_DENY: ["Akaun ditolak semakan", "bg-red-100 text-red-800"],
  CAMPAIGN_STATUS_ADVERTISER_ACCOUNT_INVALID: ["Akaun iklan tidak sah", "bg-red-100 text-red-800"],
  CAMPAIGN_STATUS_ADVERTISER_ACCOUNT_BALANCE_INSUFFICIENT: ["Baki akaun tidak cukup", "bg-red-100 text-red-800"],
  CAMPAIGN_STATUS_ADVERTISER_CONTRACT_PENDING: ["Kontrak akaun belum lengkap", "bg-amber-100 text-amber-900"],
  CAMPAIGN_STATUS_NOT_DELIVERY: ["Tidak ditayang", "bg-amber-100 text-amber-900"],
};
/** Account states fixed in TikTok's billing pages: which billing link to show under the chip. */
const BILL_FIX: Record<string, "info" | "topup"> = {
  CAMPAIGN_STATUS_ADVERTISER_CONTRACT_PENDING: "info",
  CAMPAIGN_STATUS_ADVERTISER_ACCOUNT_BALANCE_INSUFFICIENT: "topup",
};
function SecondaryChip({ s, adv }: { s: string | null; adv?: string }) {
  const t = useT();
  if (!s || s === "CAMPAIGN_STATUS_ENABLE" || s === "ENABLE") return null;
  const hit = SECONDARY[s];
  const label = hit ? t(hit[0]) : s.replace(/^CAMPAIGN_STATUS_/, "").toLowerCase().replace(/_/g, " ");
  return (
    <span className="mt-1 block">
      <span className={`chip ${hit ? hit[1] : "bg-slate-100 text-slate-700"}`}>{label}</span>
      {adv && BILL_FIX[s] && <BillingLinks adv={adv} only={BILL_FIX[s]} className="mt-1" />}
    </span>
  );
}

/**
 * The delivery state Ads Manager rolls up from the enabled ads of an enabled campaign: every ad still in review,
 * some ads rejected, or nothing delivering. Nothing is shown while some ads are approved and none rejected.
 */
function reviewRollup(c: AdsCampaign): { label: string; n?: number; tone: string; review?: boolean } | null {
  const r = c.ads;
  if (!r || c.status !== "ENABLE") return null;
  if (r.total > 0 && r.review === r.total) return { label: "Dalam semakan", tone: "bg-amber-100 text-amber-900", review: true };
  if (r.rejected > 0) return { label: "{n} iklan ditolak", n: r.rejected, tone: "bg-red-100 text-red-800" };
  if (r.total === 0 && c.secondary_status !== "CAMPAIGN_STATUS_NOT_DELIVERY") return { label: "Tidak ditayang", tone: "bg-amber-100 text-amber-900" };
  return null;
}
const REVIEW_HINT = "TikTok sedang menyemak iklan (biasanya < 24 jam). Belanja bermula selepas lulus.";
function RollupChip({ c, block }: { c: AdsCampaign; block?: boolean }) {
  const t = useT();
  const r = reviewRollup(c);
  if (!r) return null;
  const chip = <span className={`chip ${r.tone}`} title={r.review ? t(REVIEW_HINT) : undefined}>{t(r.label, { n: r.n ?? 0 })}</span>;
  return block ? <span className="mt-1 block">{chip}</span> : chip;
}

function StatusSwitch({ c, disabled, onClick }: { c: AdsCampaign; disabled: boolean; onClick: () => void }) {
  const t = useT();
  const on = c.status === "ENABLE";
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={(e) => { e.stopPropagation(); onClick(); }}
      aria-label={on ? t("Henti sementara kempen {n}", { n: c.name }) : t("Hidupkan kempen {n}", { n: c.name })}
      className="inline-flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50">
      <span className={`relative inline-block h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-emerald-500" : "bg-slate-300"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
      </span>
      <span className="text-xs text-ink">{on ? t("Aktif") : t("Berhenti")}</span>
    </button>
  );
}

function BudgetCell({ c, per, can, onSubmit }: { c: AdsCampaign; per: number | null; can: boolean; onSubmit: (v: number) => void }) {
  const t = useT();
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState("");
  if (c.budget == null) return <span className="text-xs text-muted-fg">{t("Di peringkat ad group")}</span>;
  const rm = c.currency !== "MYR" && per ? c.budget / per : null;
  if (edit) {
    const n = Number(v);
    const ok = v.trim() !== "" && Number.isFinite(n) && n > 0;
    return (
      <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (ok) { setEdit(false); onSubmit(Math.round(n * 100) / 100); } }}>
        <input className="input !w-24 !px-2 !py-1 text-sm tabular-nums" inputMode="decimal" value={v} autoFocus
          onChange={(e) => setV(e.target.value.replace(",", "."))} aria-label={t("Bajet baharu ({c})", { c: c.currency })}
          onKeyDown={(e) => { if (e.key === "Escape") setEdit(false); }} />
        <button type="submit" className="btn-ghost !p-1.5" disabled={!ok} aria-label={t("Semak perubahan")}><Check className="h-3.5 w-3.5" aria-hidden="true" /></button>
        <button type="button" className="btn-ghost !p-1.5" onClick={() => setEdit(false)} aria-label={t("Batal")}><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
      </form>
    );
  }
  return (
    <div className="flex items-start gap-1">
      <div>
        <span className="tabular-nums">{money(c.budget, c.currency)}</span>
        {rm != null && <span className="block text-xs tabular-nums text-muted-fg">≈ {fmtRM(rm)}</span>}
        <span className="block text-[11px] text-muted-fg">{/TOTAL/.test(c.budget_mode ?? "") ? t("Sepanjang hayat") : t("Harian")}</span>
      </div>
      <button type="button" className="btn-ghost !p-1.5" disabled={!can} onClick={(e) => { e.stopPropagation(); setV(String(c.budget)); setEdit(true); }}
        aria-label={t("Ubah bajet {n}", { n: c.name })} title={!can ? t("Dikunci — lihat langkah di atas") : t("Ubah bajet")}>
        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/* ── Page ───────────────────────────────────────────────────────── */

export function AdsCampaignsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const role = useAdsRole();
  const brandOnly = role !== "marketer";
  const sc = useJson<ScopeResp>("/api/brand/ads/scope");
  const [auth, setAuth] = useState("");
  const [advSel, setAdvSel] = useState<string[]>([]);
  const [searched, setSearched] = useState<string[] | null>(null);
  const [k, setK] = useState(0);
  const [fresh, setFresh] = useState(false);
  const [type, setType] = useState<"" | "MANUAL" | "SMART">("");
  const [status, setStatus] = useState<"" | "ENABLE" | "DISABLE">("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<Target | null>(null);
  const [review, setReview] = useState<{ adv: string; ad: ReviewTarget } | null>(null);
  const [drawer, setDrawer] = useState<string | null>(null);
  const [bulk, setBulk] = useState<BulkKind | null>(null);
  const [job, setJob] = useState<number | null>(null);
  const [histKey, setHistKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [binding, setBinding] = useState(false);
  const labelsRes = useAdsLabels();
  const labels = labelsRes.data?.labels ?? [];

  // Prefill: the only authorization; the accounts remembered for this brand (still picked in Sambungan).
  useEffect(() => {
    const d = sc.data;
    if (!d) return;
    if (d.auths.length === 1) setAuth(d.auths[0].id);
    let saved: { ads?: string[]; adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(scopeKey(d.bid)) || localStorage.getItem(`nl.iklan.scope.${d.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const ids = new Set(d.accounts.map((a) => a.id));
    const pick = (saved.ads ?? (saved.adv ? [saved.adv] : [])).filter((x) => ids.has(x)).slice(0, MAX_ACC);
    const first = pick.length ? pick : d.accounts.length === 1 ? [d.accounts[0].id] : [];
    setAdvSel(first);
    // Load straight away (like Kempen GMV Max) — "Cari" is only needed to change the accounts.
    setSearched((cur) => cur ?? (first.length ? first : null));
  }, [sc.data]);

  const url = searched ? `/api/brand/ads/campaigns?advertiser_ids=${searched.map(encodeURIComponent).join(",")}&k=${k}${fresh ? "&fresh=1" : ""}` : null;
  const { data, loading, error, reload } = useJson<AdsPayload>(url);
  const refresh = () => { setHistKey((x) => x + 1); setK((x) => x + 1); };
  useEffect(() => { setSel(new Set()); }, [searched, type, status, q]);

  function search() {
    const d = sc.data;
    if (!d || !auth || !advSel.length) return;
    try {
      const prev = JSON.parse(localStorage.getItem(scopeKey(d.bid)) || "{}") || {};
      localStorage.setItem(scopeKey(d.bid), JSON.stringify({ ...prev, ads: advSel }));
    } catch { /* private mode */ }
    setFresh(false);
    setSearched([...advSel]);
    setK((x) => x + 1);
  }

  const accName = useMemo(() => new Map((data?.accounts ?? []).map((a) => [a.advertiser_id, a])), [data]);
  const all = useMemo(() => (data?.campaigns ?? []).filter((c) => c.status !== "DELETE"), [data]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    const out = all.filter((c) => (!type || c.ctype === type) && (!status || c.status === status)
      && (!s || c.name.toLowerCase().includes(s) || c.campaign_id.includes(s)));
    const per = (c: AdsCampaign) => accName.get(c.advertiser_id)?.per_myr ?? null;
    const rmBudget = (c: AdsCampaign) => (c.budget == null ? -1 : c.currency === "MYR" ? c.budget : per(c) ? c.budget / per(c)! : c.budget);
    if (sort) {
      const d = sort.dir;
      out.sort((a, b) => sort.key === "name" ? d * a.name.localeCompare(b.name)
        : sort.key === "budget" ? d * (rmBudget(a) - rmBudget(b))
        : d * (a.created ?? "").localeCompare(b.created ?? ""));
    } else {
      out.sort((a, b) => (a.status === "ENABLE" ? 0 : 1) - (b.status === "ENABLE" ? 0 : 1) || b.d7.spend - a.d7.spend || a.name.localeCompare(b.name));
    }
    return out;
  }, [all, type, status, q, sort, accName]);

  if (sc.loading && !sc.data) return <Loading />;
  if (sc.error && !sc.data) return <ErrorBox text={sc.error} retry={sc.reload} />;
  if (!sc.data) return null;
  const scope = sc.data;

  const can = !!data?.gate.allowed;
  const lockTip = !can ? t("Dikunci — lihat langkah di atas") : undefined;
  const locked = !!data && !data.demo && !data.scope.ok;
  const counts = {
    manual: all.filter((c) => c.ctype === "MANUAL").length, smart: all.filter((c) => c.ctype === "SMART").length,
    on: all.filter((c) => c.status === "ENABLE").length, off: all.filter((c) => c.status === "DISABLE").length,
  };
  const picked = list.filter((c) => sel.has(keyOf(c)));
  const allOn = list.length > 0 && list.every((c) => sel.has(keyOf(c)));
  const drawerC = drawer ? all.find((c) => keyOf(c) === drawer) ?? null : null;
  const th = "px-3 py-3 font-semibold";
  const sortBtn = (key: SortKey, label: string) => {
    const on = sort?.key === key;
    return (
      <button key={key} type="button" aria-pressed={on}
        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${on ? "bg-primary text-primary-fg" : "text-ink hover:bg-slate-100"}`}
        onClick={() => setSort((s) => (s?.key === key ? (s.dir === 1 ? { key, dir: -1 } : null) : { key, dir: key === "name" ? 1 : -1 }))}>
        {label}{on && (sort!.dir === 1 ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />)}
      </button>
    );
  };
  const act = (c: AdsCampaign, x: Pick<Target, "action"> & Partial<Target>) =>
    setModal({ adv: c.advertiser_id, level: "campaign", id: c.campaign_id, name: c.name, currency: c.currency, ctype: c.ctype, ...x });
  const labelsOf = (adv: string) => labels.filter((l) => l.advertiser_ids.includes(adv));
  const pickedAdvs = [...new Set(picked.map((c) => c.advertiser_id))];
  /** Salin: open Salin Iklan with this account and these campaigns ticked (one source account, up to COPY_MAX). */
  const copyFrom = (cs: AdsCampaign[]) => {
    const advs = [...new Set(cs.map((c) => c.advertiser_id))];
    if (advs.length !== 1) {
      toast(t("Salin Iklan menyalin dari satu akaun iklan sekali gus — pilih kempen dari satu akaun sahaja."), "error");
      return;
    }
    if (cs.length > COPY_MAX) {
      toast(t("Maksimum {n} kempen setiap salinan — kurangkan pilihan.", { n: COPY_MAX }), "error");
      return;
    }
    try { sessionStorage.setItem(COPY_PREFILL_KEY, JSON.stringify({ adv: advs[0], ids: cs.map((c) => c.campaign_id) })); } catch { /* private mode */ }
    goTab("ads-copy");
  };
  const bindLabels = () => {
    if (!labels.length) { toast(t("Belum ada label — cipta label di Iklan TTAM → Label dahulu."), "error"); return; }
    setBinding(true);
  };

  return (
    <div className="space-y-4">
      {(data || sc.data?.mode) && <ModeBanner mode={data?.mode ?? sc.data?.mode ?? "dry_run"} demo={data?.demo ?? !!sc.data?.auths[0]?.demo} gate={data?.gate} quiet />}

      {/* Authorization → Ad Account (multi) → Refresh / Search */}
      {!scope.auths.length ? (
        <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm">
          <p className="flex-1 text-ink">{t("Sambungkan TikTok For Business dahulu di tab Sambungan.")}</p>
          <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>
        </div>
      ) : (
        <div className="glass relative z-20 rounded-2xl p-3">
          <div className="flex flex-wrap items-center gap-2">
            <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-56" value={auth} onChange={(e) => setAuth(e.target.value)} aria-label={t("Kebenaran TikTok")}>
              {scope.auths.length > 1 && <option value="">{t("Pilih kebenaran")}</option>}
              {scope.auths.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.demo ? t("TikTok For Business (demo)") : t("TikTok For Business · disambung {d}", { d: a.connected ?? "—" })}
                </option>
              ))}
            </select>
            <AccountMulti accounts={scope.accounts} sel={advSel} onChange={setAdvSel} labels={labels} />
            <button type="button" className="btn-ghost min-h-[40px]" disabled={!searched || loading}
              onClick={() => { setFresh(true); refresh(); }}>
              <RefreshCw className={`h-4 w-4 ${loading && searched ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}
            </button>
            <button type="button" className="btn min-h-[40px]" onClick={search} disabled={!auth || !advSel.length || (loading && !!searched)}>
              <Search className="h-4 w-4" aria-hidden="true" />{t("Cari")}
            </button>
            <button type="button" className="btn-ghost min-h-[40px] sm:ml-auto" onClick={() => setCreating(true)} disabled={!scope.accounts.length}>
              <Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta kempen")}
            </button>
          </div>
          {!scope.accounts.length && (
            <p className="mt-2 text-xs text-muted-fg">
              {t("Pilih akaun iklan di tab Sambungan dahulu.")}
              <button type="button" className="ml-1 font-semibold text-primary underline" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>
            </p>
          )}
        </div>
      )}

      {data && <GateCard gate={data.gate} goTab={goTab} />}
      <ProposalsPanel platform="smart_plus" onChanged={refresh} />

      {!searched ? (
        <div className="glass flex flex-col items-center gap-2 rounded-2xl px-4 py-12 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Layers className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
          <p className="text-sm font-semibold text-ink">{t("Pilih akaun iklan, kemudian klik Cari")}</p>
          <p className="max-w-md text-xs text-muted-fg">{t("Senarai kempen Manual dan Smart+ untuk sehingga {n} akaun iklan sekali gus.", { n: MAX_ACC })}</p>
        </div>
      ) : loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <ErrorBox text={error} retry={reload} />
      ) : !data ? null : locked ? (
        <div className="glass rounded-2xl p-6 text-center">
          <Lock className="mx-auto mb-3 h-8 w-8 text-amber-600" aria-hidden="true" />
          <p className="font-semibold text-ink">{t("Kempen TTAM belum boleh dibaca")}</p>
          <p className="mx-auto mb-4 max-w-md text-sm text-muted-fg">{t("Token TikTok akaun iklan ini dibuat sebelum kebenaran Smart+ diluluskan. Sambung semula akaun iklan TikTok untuk melihat dan mengurus kempen TTAM.")}</p>
          <div className="flex justify-center"><ReconnectAdsButton /></div>
          <p className="mt-2 text-xs text-muted-fg">{t("Semua data dan sejarah dikekalkan — hanya token ditukar.")}</p>
        </div>
      ) : (
        <>
          {data.accounts.filter((a) => a.error).map((a) => (
            <p key={a.advertiser_id} className="pv rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              {t("Tidak dapat membaca akaun ini")} ({acctLabel({ id: a.advertiser_id, name: a.advertiser_name })}): {tx(a.error)}
            </p>
          ))}

          <div className="glass flex flex-wrap items-center gap-2 rounded-2xl p-3">
            <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-40" value={type} onChange={(e) => setType(e.target.value as typeof type)} aria-label={t("Jenis")}>
              <option value="">{t("Semua jenis")}</option>
              <option value="MANUAL">Manual</option>
              <option value="SMART">Smart+</option>
            </select>
            <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-40" value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label={t("Status")}>
              <option value="">{t("Semua status")}</option>
              <option value="ENABLE">{t("Aktif")}</option>
              <option value="DISABLE">{t("Berhenti")}</option>
            </select>
            <label className="relative min-w-0 flex-1 basis-48">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
              <input className="input min-h-[40px] !py-1.5 !pl-9" value={q} onChange={(e) => setQ(e.target.value)}
                placeholder={t("Cari nama atau ID kempen")} aria-label={t("Cari nama atau ID kempen")} />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-fg" aria-live="polite">
              <span className="chip bg-slate-100 text-ink">{t("{n} kempen", { n: all.length })}</span>
              <span className="chip bg-slate-100 text-slate-800">Manual {counts.manual}</span>
              <span className="chip bg-violet-100 text-violet-900">Smart+ {counts.smart}</span>
              <span className="chip bg-emerald-100 text-emerald-900">{t("Aktif")} {counts.on}</span>
              <span className="chip bg-slate-200 text-slate-800">{t("Berhenti")} {counts.off}</span>
            </p>
            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line bg-white/70 p-0.5" role="group" aria-label={t("Susun")}>
              {sortBtn("name", t("Nama"))}{sortBtn("budget", t("Bajet"))}{sortBtn("created", t("Dicipta"))}
            </div>
          </div>

          {brandOnly && sel.size > 0 && (
            <div className="glass flex flex-wrap items-center gap-2 rounded-2xl border-primary/40 p-3" role="toolbar" aria-label={t("Tindakan pukal")}>
              <span className="text-sm font-semibold text-ink">{t("{n} kempen dipilih", { n: sel.size })}</span>
              <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!can} title={lockTip} onClick={() => setBulk("enable")}><Play className="h-3.5 w-3.5" aria-hidden="true" />{t("Hidupkan")}</button>
              <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!can} title={lockTip} onClick={() => setBulk("pause")}><Pause className="h-3.5 w-3.5" aria-hidden="true" />{t("Henti sementara")}</button>
              <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!can} title={lockTip} onClick={() => setBulk("budget")}><SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet")}</button>
              <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => copyFrom(picked)}
                title={pickedAdvs.length > 1 ? t("Pilih kempen dari satu akaun sahaja untuk disalin") : t("Buka Salin Iklan dengan kempen ini")}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin")}
              </button>
              <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={bindLabels}
                title={t("Ikat label pada {n} akaun iklan kempen dipilih", { n: pickedAdvs.length })}>
                <Tag className="h-3.5 w-3.5" aria-hidden="true" />{t("Ikat Label")}
              </button>
              <button type="button" className="btn-ghost ml-auto !px-3 !py-1.5 text-xs" onClick={() => setSel(new Set())}><X className="h-3.5 w-3.5" aria-hidden="true" />{t("Kosongkan pilihan")}</button>
            </div>
          )}

          <div className="glass overflow-hidden rounded-2xl">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead className="bg-slate-50 text-left text-xs text-muted-fg">
                  <tr>
                    {brandOnly && (
                      <th className="w-10 px-3 py-3">
                        <input type="checkbox" className="h-4 w-4 cursor-pointer accent-primary" checked={allOn} aria-label={t("Pilih semua")}
                          onChange={() => setSel(allOn ? new Set() : new Set(list.slice(0, 50).map(keyOf)))} />
                      </th>
                    )}
                    <th className={th}>{t("Kempen")}</th>
                    <th className={th}>{t("Akaun Iklan")}</th>
                    <th className={th}>{t("Jenis")}</th>
                    <th className={th}>{t("Status")}</th>
                    <th className={th}>{t("Bajet")}</th>
                    <th className={th}>{t("Dicipta")}</th>
                    <th className={th}>{t("Tindakan")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.map((c) => {
                    const a = accName.get(c.advertiser_id);
                    const k2 = keyOf(c);
                    return (
                      <tr key={k2} className="align-top hover:bg-slate-50/70">
                        {brandOnly && (
                          <td className="px-3 py-3">
                            <input type="checkbox" className="h-4 w-4 cursor-pointer accent-primary" checked={sel.has(k2)} aria-label={t("Pilih {n}", { n: c.name })}
                              onChange={() => setSel((x) => { const n = new Set(x); if (n.has(k2)) n.delete(k2); else if (n.size < 50) n.add(k2); return n; })} />
                          </td>
                        )}
                        <td className="max-w-[18rem] px-3 py-3">
                          {isDemoAdv(c.advertiser_id) ? (
                            <span className="pv break-words font-semibold text-ink">{c.name}</span>
                          ) : (
                            <a className="pv inline-flex items-start gap-1 break-words font-semibold text-ink hover:text-primary hover:underline"
                              href={campaignUrl(c.advertiser_id, c.campaign_id)} target="_blank" rel="noopener noreferrer"
                              title={t("Buka di TikTok Ads Manager")}>
                              {c.name}<ExternalLink className="mt-1 h-3 w-3 shrink-0" aria-hidden="true" />
                            </a>
                          )}
                          <span className="block font-mono text-xs text-muted-fg">{c.campaign_id}</span>
                          <span className="block text-xs text-muted-fg">{t(OBJECTIVE[c.objective]?.[0] ?? c.objective)}</span>
                        </td>
                        <td className="max-w-[14rem] px-3 py-3 text-xs">
                          <span className="pv block break-words text-ink">{a?.advertiser_name ?? c.advertiser_id}</span>
                          <span className="block font-mono text-muted-fg">{c.advertiser_id}</span>
                          {labelsOf(c.advertiser_id).length > 0 && (
                            <span className="mt-1 flex flex-wrap gap-1">
                              {labelsOf(c.advertiser_id).map((l) => (
                                <span key={l.id} className="chip max-w-full whitespace-nowrap bg-violet-50 text-violet-900" title={l.name}>
                                  <Tag className="h-3 w-3 shrink-0" aria-hidden="true" /><span className="truncate">{l.name}</span>
                                </span>
                              ))}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3"><TypeChip c={c} /></td>
                        <td className="px-3 py-3" title={lockTip}>
                          <StatusSwitch c={c} disabled={!can}
                            onClick={() => act(c, { action: "status", value: { operation_status: c.status === "ENABLE" ? "DISABLE" : "ENABLE" } })} />
                          {c.status === "ENABLE" && <SecondaryChip s={c.secondary_status} adv={c.advertiser_id} />}
                          <RollupChip c={c} block />
                        </td>
                        <td className="px-3 py-3">
                          <BudgetCell c={c} per={a?.per_myr ?? null} can={can}
                            onSubmit={(v) => act(c, { action: "budget", value: { budget: v }, current: { budget: c.budget } })} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-xs tabular-nums text-muted-fg">{c.created ?? "—"}</td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap gap-1">
                            <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setDrawer(k2)}>
                              <Info className="h-3.5 w-3.5" aria-hidden="true" />{t("Butiran")}
                            </button>
                            <button type="button" className="btn-ghost !px-2 !py-1 text-xs" disabled={!can} title={lockTip}
                              onClick={() => act(c, { action: "rename", current: { name: c.name } })}>
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Nama")}
                            </button>
                            {brandOnly && (
                              <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => copyFrom([c])} title={t("Buka Salin Iklan dengan kempen ini")}>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin")}
                              </button>
                            )}
                            {brandOnly && (
                              <button type="button" className="btn-ghost !px-2 !py-1 text-xs text-red-700" disabled={!can} title={lockTip}
                                onClick={() => act(c, { action: "delete" })}>
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Padam")}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!list.length && (
              <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Layers className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
                <p className="text-sm font-semibold text-ink">{all.length ? t("Tiada kempen yang sepadan dengan penapis.") : t("Tiada kempen dalam akaun yang dipilih")}</p>
                {!all.length && <p className="max-w-md text-xs text-muted-fg">{t("Kempen GMV Max diurus di GMV Max → Kempen.")}</p>}
              </div>
            )}
          </div>
          <Note>{t("Kempen Manual dan Smart+ dibaca terus dari TikTok dan disimpan sementara 3 minit (Muat semula = baca semula). Bajet ikut mata wang akaun iklan. Klik nama kempen untuk membukanya di TikTok Ads Manager; Butiran untuk metrik, ad group dan iklan.")}</Note>
        </>
      )}

      <HistorySection reloadKey={histKey} platform="smart_plus" />

      {drawerC && data && (
        <AdsDrawer c={drawerC} per={accName.get(drawerC.advertiser_id)?.per_myr ?? null} accName={accName.get(drawerC.advertiser_id)?.advertiser_name ?? null}
          can={can} canDelete={brandOnly} reloadKey={histKey} onClose={() => setDrawer(null)}
          onAct={(x) => setModal(x)} onCampaign={(x) => act(drawerC, x)} onReview={(adv, ad) => setReview({ adv, ad })} />
      )}
      {bulk && (
        <AdsBulkDialog kind={bulk} campaigns={picked} onClose={() => setBulk(null)}
          onJob={(id) => { setBulk(null); setSel(new Set()); setJob(id); }} />
      )}
      {modal && <SmartModal x={modal} onClose={() => setModal(null)} onDone={refresh} />}
      {review && <ReviewModal adv={review.adv} ad={review.ad} onClose={() => setReview(null)} />}
      {creating && (
        <TtamCreateDialog accounts={scope.accounts} initial={searched?.[0] ?? advSel[0] ?? null} onClose={() => setCreating(false)}
          onJob={(id) => { setCreating(false); setJob(id); }} />
      )}
      {job != null && <JobDrawer id={job} autoRun onClose={() => { setJob(null); refresh(); }} onOpen={setJob} />}
      {binding && (
        <BindDialog labels={labels} advs={pickedAdvs} onClose={() => setBinding(false)}
          onDone={() => { setBinding(false); labelsRes.reload(); }} />
      )}
    </div>
  );
}

/* ── Right-hand drawer: one campaign ────────────────────────────── */

function AdsDrawer({ c, per, accName, can, canDelete, reloadKey, onClose, onAct, onCampaign, onReview }: {
  c: AdsCampaign; per: number | null; accName: string | null; can: boolean; canDelete?: boolean; reloadKey: number; onClose: () => void;
  onAct: (x: Target) => void; onCampaign: (x: Pick<Target, "action"> & Partial<Target>) => void; onReview: (adv: string, ad: ReviewTarget) => void;
}) {
  const t = useT();
  useEscClose(onClose);
  // CampaignDetail (ad groups / ads / creatives of either type) takes the Smart+ campaign shape.
  const sp: SpCampaign = {
    advertiser_id: c.advertiser_id, campaign_id: c.campaign_id, name: c.name, objective: c.objective, status: c.status,
    secondary_status: c.secondary_status, budget: c.budget, budget_mode: c.budget_mode, cbo: c.cbo, currency: c.currency,
    modify_time: null, today: c.today, d7: c.d7, last_change: c.last_change,
  };
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/40" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={c.name} onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-3xl flex-col overflow-hidden bg-slate-50 shadow-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line bg-white px-4 py-3">
          <div className="min-w-0">
            <p className="pv break-words font-extrabold text-ink">{c.name}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
              <TypeChip c={c} /><StatusChip s={c.status} /><RollupChip c={c} /><span>ID {c.campaign_id}</span>
            </p>
            {reviewRollup(c)?.review && <p className="mt-1 text-xs text-amber-900">{t(REVIEW_HINT)}</p>}
            <p className="pv mt-0.5 text-xs text-muted-fg">{acctLabel({ id: c.advertiser_id, name: accName })} · {c.currency}</p>
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <section className="rounded-2xl border border-line bg-white p-4">
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{t("Bajet")}</p>
                <p className="tabular-nums text-ink">{c.budget != null ? money(c.budget, c.currency) : t("Di peringkat ad group")}</p>
                <p className="text-muted-fg">{t(OBJECTIVE[c.objective]?.[0] ?? c.objective)} · {t("Dicipta")} {c.created ?? "—"}</p>
              </div>
              <MetricBlock label={t("Hari ini")} m={c.today} cur={c.currency} per={per} />
              <MetricBlock label={t("7 hari")} m={c.d7} cur={c.currency} per={per} />
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              <div className="flex min-w-0 flex-col gap-1"><LastChange c={c.last_change} /><TtamLink adv={c.advertiser_id} /></div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="btn-ghost !px-2.5 !py-1.5 text-xs" disabled={!can}
                  onClick={() => onCampaign({ action: "status", value: { operation_status: c.status === "ENABLE" ? "DISABLE" : "ENABLE" } })}>
                  {c.status === "ENABLE" ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                  {c.status === "ENABLE" ? t("Henti sementara") : t("Aktifkan")}
                </button>
                {c.budget != null && (
                  <button type="button" className="btn-ghost !px-2.5 !py-1.5 text-xs" disabled={!can} onClick={() => onCampaign({ action: "budget", current: { budget: c.budget } })}>
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet")}
                  </button>
                )}
                {canDelete && (
                  <button type="button" className="btn-ghost !px-2.5 !py-1.5 text-xs text-red-700" disabled={!can} onClick={() => onCampaign({ action: "delete" })}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Padam")}
                  </button>
                )}
              </div>
            </div>
          </section>
          <section className="rounded-2xl border border-line bg-white p-4">
            <p className="text-sm font-extrabold text-ink">{t("Ad group & iklan")}</p>
            <CampaignDetail c={sp} per={per} can={can} reloadKey={reloadKey} onAct={onAct} onReview={onReview} manual={c.ctype === "MANUAL"} />
          </section>
        </div>
      </div>
    </div>
  );
}

/* ── Bulk bar dialog: preview every campaign → confirm → batch job ── */

type PreviewRow = {
  advertiser_id: string; campaign_id: string; ctype: "MANUAL" | "SMART"; name: string; currency: string | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; warnings: string[]; error: string | null;
};
const MODES = [
  ["set", "Tetapkan kepada"], ["inc$", "Naikkan (nilai tetap)"], ["dec$", "Turunkan (nilai tetap)"], ["inc%", "Naikkan (%)"], ["dec%", "Turunkan (%)"],
] as const;
const bulkTitle = (k: BulkKind, t: TFn) => (k === "enable" ? t("Hidupkan kempen") : k === "pause" ? t("Henti sementara kempen") : t("Ubah bajet"));

function AdsBulkDialog({ kind, campaigns, onClose, onJob }: {
  kind: BulkKind; campaigns: AdsCampaign[]; onClose: () => void; onJob: (id: number) => void;
}) {
  const t = useT();
  const tx = useText();
  const valued = kind === "budget";
  const [mode, setMode] = useState<(typeof MODES)[number][0]>("set");
  const [value, setValue] = useState("");
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "commit">("");
  const [err, setErr] = useState("");
  const op = kind === "enable" ? { kind: "status", value: "ENABLE" } : kind === "pause" ? { kind: "status", value: "DISABLE" }
    : { kind: "budget", mode, value: Number(value) };
  const items = campaigns.map((c) => ({ advertiser_id: c.advertiser_id, campaign_id: c.campaign_id, ctype: c.ctype }));
  const currencies = [...new Set(campaigns.map((c) => c.currency))];

  async function preview() {
    setBusy("preview"); setErr(""); setRows(null);
    try { setRows((await postJson<{ rows: PreviewRow[] }>("/api/brand/ads/campaigns/bulk", { step: "preview", items, op })).rows); }
    catch (e: any) { setErr(String(e?.message || e)); }
    setBusy("");
  }
  async function commit() {
    if (!rows) return;
    setBusy("commit"); setErr("");
    try {
      const ok = rows.filter((x) => !x.error);
      const r = await postJson<{ job_id: number }>("/api/brand/ads/campaigns/bulk", {
        step: "commit", items: ok.map((x) => ({ advertiser_id: x.advertiser_id, campaign_id: x.campaign_id, ctype: x.ctype })), op,
        keep: ok.map((x) => x.campaign_id), names: Object.fromEntries(ok.map((x) => [x.campaign_id, x.name])),
      });
      onJob(r.job_id);
    } catch (e: any) { setErr(String(e?.message || e)); setBusy(""); }
  }
  const once = useRef(false);
  useEffect(() => { if (!valued && !once.current) { once.current = true; void preview(); } });
  useEscClose(onClose, !!busy);

  const ok = rows?.filter((r) => !r.error) ?? [];
  const pct = mode === "inc%" || mode === "dec%";
  const canPreview = !valued || (Number(value) > 0 && Number.isFinite(Number(value)));
  const title = bulkTitle(kind, t);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            <p className="font-extrabold text-ink">{title}</p>
            <p className="text-xs text-muted-fg">{t("{n} kempen dipilih", { n: campaigns.length })}</p>
          </div>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} disabled={!!busy} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {valued && (
            <>
              <div className="flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1 text-xs font-semibold text-muted-fg">
                  {t("Cara")}
                  <select className="input min-h-[40px] !py-1.5 text-sm" value={mode} onChange={(e) => { setMode(e.target.value as typeof mode); setRows(null); }}>
                    {MODES.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-semibold text-muted-fg">
                  {pct ? t("Peratus (%)") : t("Nilai ({c})", { c: currencies.length === 1 ? currencies[0] : t("mata wang akaun") })}
                  <input className="input min-h-[40px] !w-36 !py-1.5 text-sm tabular-nums" inputMode="decimal" value={value}
                    onChange={(e) => { setValue(e.target.value.replace(",", ".")); setRows(null); }} />
                </label>
                <button type="button" className="btn min-h-[40px]" disabled={!canPreview || busy === "preview"} onClick={() => void preview()}>
                  {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}{t("Pratonton")}
                </button>
              </div>
              {currencies.length > 1 && !pct && (
                <p className="text-xs text-amber-800">{t("Kempen dipilih daripada akaun berlainan mata wang — nilai tetap dikira dalam mata wang setiap akaun.")}</p>
              )}
            </>
          )}
          {busy === "preview" && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Menyemak setiap kempen…")}</p>}
          {rows && (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[620px] text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
                  <tr><th className="px-3 py-2">{t("Kempen")}</th><th className="px-3 py-2">{t("Sebelum → selepas")}</th><th className="px-3 py-2">{t("Amaran")}</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => (
                    <tr key={`${r.advertiser_id}:${r.campaign_id}`} className={`align-top ${r.error ? "bg-slate-50 text-muted-fg" : ""}`}>
                      <td className="max-w-[14rem] px-3 py-2">
                        <span className="pv break-words font-semibold">{r.name}</span>
                        <span className="block font-mono text-xs text-muted-fg">{r.campaign_id} · {r.ctype === "SMART" ? "Smart+" : "Manual"}</span>
                      </td>
                      <td className="px-3 py-2">
                        {r.error ? <span className="text-xs text-red-700">{t("Dilangkau")}: {tx(r.error)}</span>
                          : r.after ? <BeforeAfter before={r.before ?? {}} after={r.after} cur={r.currency ?? "MYR"} /> : "—"}
                      </td>
                      <td className="px-3 py-2 text-xs text-amber-900">
                        {r.warnings.length ? <ul className="list-disc space-y-0.5 pl-4">{r.warnings.map((w) => <li key={w}>{tx(w)}</li>)}</ul> : <span className="text-muted-fg">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows && <p className="text-xs text-muted-fg">{t("{a} akan diubah · {b} dilangkau. Setiap kempen dijalankan satu demi satu; selepas selesai, \"Buat asal batch\" memulihkan nilai sebelum.", { a: ok.length, b: rows.length - ok.length })}</p>}
          {err && <p className="text-xs text-red-700">{tx(err)}</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={!!busy}>{t("Batal")}</button>
          <button type="button" className="btn" disabled={!ok.length || !!busy} onClick={() => void commit()}>
            {busy === "commit" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Sahkan untuk {n} kempen", { n: ok.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
