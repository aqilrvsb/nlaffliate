"use client";

/**
 * IKLAN → Ads → Cipta Iklan (key ads-create): AdRate's Create Ad wizard, 5 steps —
 *   1 Type Selection (authorization, ad account, Manual / Smart+, objective) → 2 Campaign → 3 Ad Group (11 sections)
 *   → 4 Ad Creative (Standard / Smart Creative ACO; Spark posts, videos, carousels, ad content) → 5 Confirm.
 * Every option list lives in lib/adsWizardSpec.ts (shared with the server). "Hantar" makes one task (Tasks & Logs):
 * campaign → ad group → (Dynamic CTA) → (video covers) → ads → (start), through lib/adsBatch.ts → lib/adsWrite.ts.
 * TikTok is read only when a person opens the page, picks an account or opens a picker.
 */
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, FileDown, Film, FileText, Globe,
  Image as ImageIcon, Info, Layers, Loader2, Lock, Music, Plug, Plus, RefreshCw, RotateCcw, Save, Search, Smartphone, Sparkles, Trash2, Users, X, XCircle,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import type {
  WizContext, WizIdentity, WizImageRow, WizInterest, WizLanguage, WizMusicRow, WizPostRow, WizRegion, WizVideoRow,
} from "@/lib/adsWizard";
import {
  ACO_IDENTITY_MODES, AGE_GROUPS, AG_BUDGET_DEFAULT, AG_BUDGET_MODES, AG_SECTIONS, ALL_HOURS, CAMP_BUDGET_MODES, CLICK_WINDOWS,
  CONVERSION_EVENTS, DEFAULT_AGES, GENDERS, LANDINGS, LIMITS, NAME_MAX, NETWORKS, OBJ, OBJECTIVES, OSES, PIXEL_FALLBACK_EVENTS, PIXEL_NO_EVENTS, PLACEMENTS, PRICE_MAX,
  PRICE_MIN, PRICE_TOP, ROAS_MAX, ROAS_MIN, SPECIAL_INDUSTRIES, SPENDING_POWER, SP_BUDGET_MODES, STANDARD_IDENTITY_MODES, TIKTOK_OPTIONAL,
  VALUE_STRATEGIES, VIEW_WINDOWS, WIZ_CTAS, WIZ_TIMEZONES, displayNameOk, goalOptions, minRoasBudgetError, ttLen,
  type AdType, type IdentityMode, type Landing, type ObjKey, type VboCheck, type WizCarousel, type WizImage, type WizPost, type WizValue,
  type WizVideo,
  SEARCH_OBJ, searchOk,
} from "@/lib/adsWizardSpec";
import { ErrorBox, Loading, useJson, useEscClose } from "./kit";
import { ModeBanner } from "./tabsAds";
import { AccessNote, commitText, useGateText, type AccessInfo } from "./adsAccessUi";
import { InfoTip, JobDrawer, acctLabel, type ScopeAccount } from "./iklan";
import { Switch } from "./gmvCreatePage";
import { getJson } from "./gmvCreate";
import { confirmDialog, toast } from "@/lib/swal";
import { dailyBudgetError, lifetimeBudgetError, money, scheduleDays } from "@/lib/adsBudgetMin";
import { BatchAccountsStep, BatchConfirm, batchIssues, emptySel, type BatchMatchState, type BatchOvDraft, type BatchSel } from "./adsBatchCreate";
import type { BatchDistribute } from "@/lib/adsBatchCreate";

type ScopeResp = { bid: number; auths: { id: string; demo: boolean; connected: string | null }[]; accounts: ScopeAccount[] };
type Ctx = WizContext & { gate: Gate; gates?: { SMART_PLUS: Gate; MANUAL: Gate }; rid: { campaign: string; adgroup: string }; sunset?: { passed: boolean; days: number; test: boolean } };
type Req = { step: string; kind: string; name: string; path: string; body: unknown; note: string | null };
type Preview = {
  after: Record<string, unknown>; warnings: string[]; access: AccessInfo; gate: Gate; requests: Req[];
  value: WizValue; currency: string; source: string; tz: string;
};
type Item = { seq: number; object_type: string; object_id: string | null; object_name: string | null; status: string; error: string | null; result: any };
type Done = { job_id: number; reused: boolean; items: Item[]; mode?: string; demo?: boolean };
export type Tpl = { id: number; kind: "full" | "targeting"; name: string; payload: any; created_by_name: string | null; created_at: string };

const API = "/api/brand/ads/wizard";
/** Log Aktiviti → "Laras & cipta semula": the task's form, read once by Cipta Iklan / Batch Cipta (sessionStorage). */
export const RECREATE_KEY = "nl.iklan.recreate";
/** Templat → "Guna": the template to fill in, read once by Cipta Iklan (sessionStorage). */
export const USE_TPL_KEY = "nl.iklan.usetpl";
export type Recreate = {
  job: number; adv: string; batch: boolean; value: any;
  accounts: { advertiser_id: string; copies: number; ov?: BatchOvDraft }[] | null; distribute: BatchDistribute;
  /** Same account as the form: its identity and posts / videos are still valid there, so they stay. */
  keep?: boolean;
  /** Batch Cipta: the one copy being re-created — its campaign name and account (the banner names it). */
  copy?: string;
  /** Salin Iklan → "Salin sebagai Smart+" (WP-19): the Manual campaign this Smart+ form was filled from, and what didn't carry. */
  smart?: { name: string; adgroup: string; notes: { code: string; n?: number; name?: string }[] };
};
/** What "Salin sebagai Smart+" (lib/adsToSmart.ts) couldn't carry from the Manual campaign. */
function smartNote(x: { code: string; n?: number; name?: string }, t: (s: string, p?: Record<string, string | number>) => string): string {
  const n = x.n ?? 0, name = x.name ?? "";
  switch (x.code) {
    case "groups": return t("Kempen sumber ada {n} ad group — Smart+ ini dibina daripada “{name}”. Salin lagi untuk ad group lain.", { n, name });
    case "aco": return t("Ad group Smart Creative dibina semula sebagai Smart+ daripada bahannya (video, siaran, teks, CTA).");
    case "aco_unread": return t("Bahan Smart Creative tidak dapat dibaca dari TikTok — video dan teks diambil daripada iklannya; semak di Kreatif Iklan.");
    case "roas": return t("Sasaran ROAS sumber tidak disalin — pilih strategi bida di Ad Group.");
    case "schedule_end": return t("Tarikh tamat sumber tidak disalin — tetapkan jadual di Ad Group jika perlu.");
    case "auth_code": return t("{n} siaran kod kebenaran (Spark) tidak disalin — tambah kod semula di Kreatif Iklan.", { n });
    case "images": return t("{n} iklan imej tidak disalin — Smart+ di sini guna video dan siaran TikTok.", { n });
    case "custom_identity": return t("Identiti iklan sumber tidak boleh digunakan dalam Smart+ — akaun TikTok pertama yang boleh menyiarkan video dipilih; semak di Kreatif Iklan.");
    case "no_media": return t("Tiada video atau siaran untuk disalin — pilih kreatif di Kreatif Iklan.");
    case "camp_cap": return t("Had bajet peringkat kempen sumber (bukan CBO) tidak disalin — bajet ditetapkan di Ad Group.");
    default: return x.code;
  }
}
const STEPS = ["Pilihan Jenis", "Kempen", "Ad Group", "Kreatif Iklan", "Sahkan"];
const EMOJI = /\p{Extended_Pictographic}/u;
const HTTPS = /^https?:\/\/[^\s/$.?#][^\s]*$/i;
const DAYS = ["Isn", "Sel", "Rab", "Kha", "Jum", "Sab", "Ahd"];
const OBJ_LABEL: Record<string, string> = { campaign: "Kempen", adgroup: "Ad group", asset: "Aset", ad: "Iklan" };
/** A Pustaka Video pick not yet in the ad account (lib/adsVideos LIB_PH): the task uploads it before the ad. */
const LIB_PH = "VCOPY_LIB";
const newRid = () => `${Date.now()}${String(Math.floor(Math.random() * 1e5)).padStart(5, "0")}`;
const ddmm = () => {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const num = (s: string): number | null => {
  const n = Number(String(s).replace(",", ".").trim());
  return String(s).trim() && Number.isFinite(n) ? n : null;
};
const cboOf = (v: WizValue) => (v.ad_type === "SMART_PLUS" ? v.campaign.sp_strategy === "CAMPAIGN" : v.campaign.cbo);
const mmss = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);
const dmy = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : s ?? "");

async function postJson<T>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : `HTTP ${r.status}`);
  return j as T;
}

/** Targeting block of a "Save Targeting" template. */
const TARGETING_KEYS = [
  "locations", "languages", "gender", "ages", "spending_power", "os", "network", "price_min", "price_max",
  "aud_include", "aud_exclude", "interests", "auto_targeting",
] as const;

/** The first identity of a mode (BC-authorized first for Standard, business account for ACO). */
function firstIdentity(ctx: Ctx, mode: IdentityMode) {
  return ctx.identities.find((i) => i.identity_type === mode && (mode === "CUSTOMIZED_USER" ? i.can_push : i.can_pull || i.can_push)) ?? null;
}
function identFields(i: WizIdentity | null) {
  return { identity_id: i?.identity_id ?? "", identity_bc_id: i?.bc_id ?? null, identity_name: i ? i.username || i.name : "" };
}

/** "Laras & cipta semula" into the account the form was made in: keep its identity and posts / videos / carousels. */
function keepCreative(next: WizValue, from: WizValue, ctx: Ctx): WizValue {
  const k = from.creative;
  const id = ctx.identities.find((i) => i.identity_id === k.identity_id && i.identity_type === k.identity_mode);
  if (!id || next.creative.mode !== k.mode) return next;
  return {
    ...next,
    creative: {
      ...next.creative, identity_mode: k.identity_mode, ...identFields(id),
      posts: k.posts ?? [], auth_items: k.auth_items ?? [], videos: k.videos ?? [], carousels: k.carousels ?? [], also_post: !!k.also_post,
    },
  };
}

/** A fresh value for an account (keeps the non-account parts of `prev` — a template or the form before the account changed). */
/** After TikTok's Manual cut-off (1 Jan 2027) Sales / App / Lead can only be Smart+: such a form (a template, "Cipta semula") becomes Smart+. */
function rebase(prev: WizValue | null, adv: string, ctx: Ctx, t: (s: string) => string): WizValue {
  let out = rebaseRaw(prev, adv, ctx, t);
  // A live brand whose Smart+ create isn't open yet (write allowlist) starts a fresh form on Manual.
  if (!prev && ctx.gates?.SMART_PLUS.notOpen && ctx.gates.MANUAL.allowed) out = applyAdType(out, "MANUAL", ctx);
  return ctx.sunset?.passed && out.ad_type === "MANUAL" && OBJ[out.objective].sunset ? applyAdType(out, "SMART_PLUS", ctx) : out;
}

/** The form switched to Manual / Smart+, keeping what both share. After the cut-off Manual can't keep Sales / App / Lead. */
function applyAdType(v: WizValue, a: AdType, ctx: Ctx): WizValue {
  let objective: ObjKey = a === "SMART_PLUS" && !OBJ[v.objective].smart ? "SALES_WEB" : v.objective;
  if (a === "MANUAL" && ctx.sunset?.passed && OBJ[objective].sunset)
    objective = OBJECTIVES.find((o) => o.manual && !o.blocked && !o.sunset)?.key ?? objective;
  const landing = LANDINGS[objective].some((l) => l.key === v.adgroup.landing) ? v.adgroup.landing : LANDINGS[objective][0].key;
  return {
    ...v, ad_type: a, objective,
    adgroup: {
      ...v.adgroup, landing, goal: goalOptions(objective, landing, a)[0]?.goal ?? "",
      budget_mode: a === "SMART_PLUS" ? (v.adgroup.budget_mode === "BUDGET_MODE_TOTAL" ? "BUDGET_MODE_TOTAL" : "BUDGET_MODE_DYNAMIC_DAILY_BUDGET") : v.adgroup.budget_mode === "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" ? "BUDGET_MODE_DAY" : v.adgroup.budget_mode,
      auto_targeting: a === "SMART_PLUS",
    },
    creative: {
      ...v.creative, mode: a === "SMART_PLUS" ? "STANDARD" : v.creative.mode, dynamic_cta: a === "SMART_PLUS" ? true : v.creative.dynamic_cta,
      ...(a === "SMART_PLUS" && v.creative.mode === "ACO"
        ? { identity_mode: "TT_USER" as IdentityMode, ...identFields(firstIdentity(ctx, "TT_USER")) } : {}),
    },
  };
}

function rebaseRaw(prev: WizValue | null, adv: string, ctx: Ctx, t: (s: string) => string): WizValue {
  const d = ddmm();
  const objective: ObjKey = prev?.objective ?? "SALES_WEB";
  // A fresh form opens on Smart+ (owner, 19 Dec 2026); a template / "Cipta semula" keeps its own type.
  const ad_type: AdType = prev?.ad_type ?? "SMART_PLUS";
  const landing = prev && LANDINGS[objective].some((l) => l.key === prev.adgroup.landing) ? prev.adgroup.landing : LANDINGS[objective][0]?.key ?? "WEBSITE";
  const goal = goalOptions(objective, landing, ad_type)[0]?.goal ?? "";
  const pixel = ctx.pixels[0] ?? null;
  const mode = prev?.creative.mode ?? "STANDARD";
  const idMode: IdentityMode = prev?.creative.identity_mode
    ?? (mode === "ACO" ? "TT_USER" : ctx.identities.some((i) => i.identity_type === "BC_AUTH_TT") ? "BC_AUTH_TT" : "TT_USER");
  const ident = firstIdentity(ctx, idMode);
  const base: WizValue = {
    advertiser_id: adv, ad_type, objective,
    campaign: {
      name: `${t(OBJ[objective].label)} ${d}`, enable: false, cbo: false, budget_mode: "BUDGET_MODE_INFINITE", budget: null, special_industries: [],
      sp_strategy: "ADGROUP", sp_budget_mode: "BUDGET_MODE_DYNAMIC_DAILY_BUDGET",
    },
    adgroup: {
      name: `Ad group ${d}`, enable: false, landing, goal, pixel_id: pixel?.pixel_id ?? "", event: pixel?.events[0] ?? (pixel ? "" : "SHOPPING"),
      app_id: ctx.apps[0]?.app_id ?? "", app_platform: ctx.apps[0]?.platform ?? "",
      bid: "AUTO", bid_price: null, pacing: "PACING_MODE_SMOOTH", deep_bid: "VO_HIGHEST_VALUE", roas_bid: null,
      placement: "AUTO", placements: ["PLACEMENT_TIKTOK"],
      locations: ctx.currency === "MYR" ? ["1733045"] : [], languages: [], gender: "GENDER_UNLIMITED", ages: [...DEFAULT_AGES],
      spending_power: "ALL", os: "", network: [], price_min: null, price_max: null, aud_include: [], aud_exclude: [], interests: [],
      auto_targeting: ad_type === "SMART_PLUS",
      budget_mode: ad_type === "SMART_PLUS" ? "BUDGET_MODE_DYNAMIC_DAILY_BUDGET" : "BUDGET_MODE_DAY", budget: AG_BUDGET_DEFAULT,
      schedule: "SCHEDULE_FROM_NOW", tz: WIZ_TIMEZONES.some((z) => z.key === ctx.tz) ? ctx.tz : "Asia/Kuala_Lumpur", start: "", end: "",
      dayparting: false, hours: ALL_HOURS, click_window: "", view_window: "", comments: true, download: true, share: true, search: true,
    },
    creative: {
      mode, identity_mode: idMode, ...identFields(ident), posts: [], auth_items: [], videos: [], also_post: false, carousels: [],
      ad_name: `${t("Iklan")} ${d}`, texts: [""], dynamic_cta: ad_type === "SMART_PLUS", ctas: ["LEARN_MORE"], landing_url: "", display_name: "",
      page_id: ctx.pages[0]?.page_id ?? "",
    },
    cleanup: true, rid: { campaign: ctx.rid.campaign || newRid(), adgroup: ctx.rid.adgroup || newRid() },
  };
  if (!prev) return base;
  // Keep what isn't tied to the account; IDs that belong to the old account start again.
  return {
    ...base,
    campaign: { ...prev.campaign },
    adgroup: {
      ...prev.adgroup, landing, goal: goalOptions(objective, landing, ad_type).some((g) => g.goal === prev.adgroup.goal) ? prev.adgroup.goal : goal,
      pixel_id: ctx.pixels.some((p) => p.pixel_id === prev.adgroup.pixel_id) ? prev.adgroup.pixel_id : base.adgroup.pixel_id,
      event: prev.adgroup.event || base.adgroup.event,
      app_id: ctx.apps.some((a) => a.app_id === prev.adgroup.app_id) ? prev.adgroup.app_id : base.adgroup.app_id,
      app_platform: ctx.apps.find((a) => a.app_id === prev.adgroup.app_id)?.platform ?? base.adgroup.app_platform,
      aud_include: prev.adgroup.aud_include.filter((a) => ctx.audiences.some((x) => x.id === a)),
      aud_exclude: prev.adgroup.aud_exclude.filter((a) => ctx.audiences.some((x) => x.id === a)),
    },
    creative: {
      ...prev.creative, ...identFields(ident), identity_mode: idMode, posts: [], auth_items: [], videos: [], carousels: [],
      page_id: ctx.pages.some((p) => p.page_id === prev.creative.page_id) ? prev.creative.page_id : base.creative.page_id,
    },
    cleanup: prev.cleanup,
  };
}

/* ── Small pieces ───────────────────────────────────────────────── */

/** A step's problems by field id (check()), shown on the field itself. */
type Issue = { f: string; m: string };
const BadFields = createContext<Map<string, string[]>>(new Map());
function FieldErrors({ fid, id }: { fid?: string; id?: string }) {
  const msgs = useContext(BadFields).get(fid ?? "");
  return fid && msgs?.length ? <div id={id}>{msgs.map((m) => <p key={m} className="text-xs font-semibold text-danger">{m}</p>)}</div> : null;
}
const badRing = "-m-1.5 rounded-xl bg-danger/5 p-1.5 ring-2 ring-danger/50";

export function Field({ label, req, hint, count, fid, children }: { label: string; req?: boolean; hint?: ReactNode; count?: string; fid?: string; children: ReactNode }) {
  const badMap = useContext(BadFields);
  const bad = !!fid && badMap.has(fid);
  // Screen readers: the field's own input is marked invalid and described by the message under it.
  const box = useRef<HTMLDivElement>(null);
  const errId = fid ? `wf-err-${fid}` : undefined;
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea");
    if (!el || !errId) return;
    if (bad) { el.setAttribute("aria-invalid", "true"); el.setAttribute("aria-describedby", errId); }
    else if (el.getAttribute("aria-describedby") === errId) { el.removeAttribute("aria-invalid"); el.removeAttribute("aria-describedby"); }
  }, [bad, errId]);
  // The visible label names the field's control for screen readers (unless the control is already named).
  const lid = useId();
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>("select, textarea, input:not([type=hidden]):not([type=radio]):not([type=checkbox])");
    if (!el || el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")) return;
    if (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) return;
    el.setAttribute("aria-labelledby", lid);
  });
  return (
    <div ref={box} data-wf={fid} className={`flex scroll-mt-28 flex-col gap-1 ${bad ? badRing : ""}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span id={lid} className="text-xs font-semibold text-muted-fg">{label}{req && <span className="text-danger"> *</span>}</span>
        {count && <span className="text-[11px] tabular-nums text-muted-fg">{count}</span>}
      </div>
      {children}
      <FieldErrors fid={fid} id={errId} />
      {hint && <p className="text-[11px] text-muted-fg">{hint}</p>}
    </div>
  );
}

export function Card({ id, fid, title, hint, right, children }: { id?: string; fid?: string; title: string; hint?: ReactNode; right?: ReactNode; children: ReactNode }) {
  const badMap = useContext(BadFields);
  const bad = !!fid && badMap.has(fid);
  return (
    <section id={id} data-wf={fid} className={`glass scroll-mt-24 rounded-2xl p-4 ${bad ? "ring-2 ring-danger/50" : ""}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-bold text-ink">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-muted-fg">{hint}</p>}
        </div>
        {right}
      </div>
      <div className="space-y-3"><FieldErrors fid={fid} />{children}</div>
    </section>
  );
}

function Seg<K extends string>({ value, options, onChange, disabled }: {
  value: K; options: { key: K; label: string; disabled?: boolean }[]; onChange: (k: K) => void; disabled?: boolean;
}) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup">
      {options.map((o) => (
        <button key={o.key} type="button" role="radio" aria-checked={value === o.key} disabled={disabled || o.disabled}
          onClick={() => onChange(o.key)}
          className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${value === o.key ? "bg-primary text-primary-fg" : "bg-slate-100 text-ink hover:bg-slate-200"}`}>
          {t(o.label)}
        </button>
      ))}
    </div>
  );
}

function Chips({ value, options, onChange, max, disabled }: {
  value: string[]; options: { key: string; label: string; disabled?: boolean }[]; onChange: (v: string[]) => void; max?: number; disabled?: boolean;
}) {
  const t = useT();
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o.key);
        // Single choice (max 1) swaps on click; a multi choice stops at the limit.
        const full = !on && max != null && max > 1 && value.length >= max;
        return (
          <button key={o.key} type="button" aria-pressed={on} disabled={disabled || o.disabled || full}
            onClick={() => onChange(on ? value.filter((x) => x !== o.key) : max === 1 ? [o.key] : [...value, o.key])}
            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${on ? "border-primary bg-primary/10 text-primary" : "border-line bg-white text-ink hover:bg-slate-50"}`}>
            {on && <Check className="h-3 w-3" aria-hidden="true" />}{t(o.label)}
          </button>
        );
      })}
    </div>
  );
}

function NumInput({ value, onChange, placeholder, disabled, label }: {
  value: number | null; onChange: (n: number | null) => void; placeholder?: string; disabled?: boolean; label: string;
}) {
  const [s, setS] = useState(value == null ? "" : String(value));
  useEffect(() => {
    if (num(s) !== value) setS(value == null ? "" : String(value));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input className="input" inputMode="decimal" value={s} placeholder={placeholder} disabled={disabled} aria-label={label}
      onChange={(e) => { setS(e.target.value); onChange(num(e.target.value)); }} />
  );
}

export function Modal({ title, sub, onClose, footer, wide, children }: {
  title: string; sub?: ReactNode; onClose: () => void; footer?: ReactNode; wide?: boolean; children: ReactNode;
}) {
  const t = useT();
  useEscClose(onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-3" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[92vh] w-full ${wide ? "max-w-4xl" : "max-w-2xl"} flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl`}>
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            <p className="font-extrabold text-ink">{title}</p>
            {sub && <p className="text-xs text-muted-fg">{sub}</p>}
          </div>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-3 text-sm">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

function Poster({ src, wide }: { src: string | null; wide?: boolean }) {
  const [bad, setBad] = useState(false);
  const cls = wide ? "h-20 w-full" : "h-16 w-12";
  return src && !bad
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={src} alt="" className={`${cls} shrink-0 rounded-md bg-slate-100 object-cover`} referrerPolicy="no-referrer" onError={() => setBad(true)} />
    : <span className={`${cls} flex shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-400`}><Film className="h-4 w-4" aria-hidden="true" /></span>;
}

/** Searchable multi-select (regions, languages, interests). */
function PickList({ items, value, onChange, loading, error, retry, max, placeholder, empty }: {
  items: { id: string; label: string; sub?: string }[]; value: string[]; onChange: (v: string[]) => void;
  loading?: boolean; error?: string; retry?: () => void; max?: number; placeholder: string; empty?: string;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (k ? items.filter((i) => i.label.toLowerCase().includes(k) || i.id.includes(k) || (i.sub ?? "").toLowerCase().includes(k)) : items).slice(0, 300);
  }, [items, q]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
              {byId.get(id)?.label ?? id}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== id))} aria-label={t("Buang")}><X className="h-3 w-3" aria-hidden="true" /></button>
            </span>
          ))}
          <button type="button" className="text-xs font-semibold text-muted-fg hover:text-ink" onClick={() => onChange([])}>{t("Kosongkan")}</button>
        </div>
      )}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
        <input className="input !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
      </div>
      <div className="max-h-56 overflow-y-auto rounded-xl border border-line">
        {loading ? (
          <p className="flex items-center gap-2 px-3 py-3 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Memuatkan…")}</p>
        ) : error ? (
          <p className="flex items-center justify-between gap-2 px-3 py-3 text-xs text-danger">{error}{retry && <button type="button" className="btn-ghost !py-0.5 text-xs" onClick={retry}>{t("Cuba lagi")}</button>}</p>
        ) : !shown.length ? (
          <p className="px-3 py-3 text-xs text-muted-fg">{empty ?? t("Tiada padanan.")}</p>
        ) : shown.map((i) => {
          const on = value.includes(i.id);
          const full = !on && max != null && value.length >= max;
          return (
            <label key={i.id} className={`flex cursor-pointer items-center gap-2 border-b border-line/60 px-3 py-1.5 text-xs last:border-0 hover:bg-slate-50 ${full ? "opacity-40" : ""}`}>
              <input type="checkbox" checked={on} disabled={full} onChange={() => onChange(on ? value.filter((x) => x !== i.id) : [...value, i.id])} />
              <span className="flex-1 text-ink">{i.label}</span>
              {i.sub && <span className="text-[11px] text-muted-fg">{i.sub}</span>}
            </label>
          );
        })}
      </div>
    </div>
  );
}

/** Dayparting: 7 days × 24 hours (each hour = TikTok's two half-hour slots), Monday first. */
function Dayparting({ hours, onChange }: { hours: string; onChange: (h: string) => void }) {
  const t = useT();
  const on = (d: number, h: number) => hours[d * 48 + h * 2] === "1" && hours[d * 48 + h * 2 + 1] === "1";
  const set = (cells: [number, number][], val: boolean) => {
    const a = hours.split("");
    for (const [d, h] of cells) { a[d * 48 + h * 2] = val ? "1" : "0"; a[d * 48 + h * 2 + 1] = val ? "1" : "0"; }
    onChange(a.join(""));
  };
  const row = (d: number) => Array.from({ length: 24 }, (_, h) => [d, h] as [number, number]);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => onChange(ALL_HOURS)}>{t("Semua masa")}</button>
        <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => onChange("0".repeat(336))}>{t("Kosongkan")}</button>
      </div>
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-0.5 text-[10px]">
          <thead>
            <tr>
              <th />
              {Array.from({ length: 24 }, (_, h) => <th key={h} className="w-5 font-normal text-muted-fg">{h % 3 === 0 ? h : ""}</th>)}
            </tr>
          </thead>
          <tbody>
            {DAYS.map((dn, d) => (
              <tr key={dn}>
                <th className="pr-1 text-left font-semibold text-muted-fg">
                  <button type="button" onClick={() => set(row(d), !row(d).every(([a, b]) => on(a, b)))}>{t(dn)}</button>
                </th>
                {Array.from({ length: 24 }, (_, h) => (
                  <td key={h}>
                    <button type="button" aria-label={`${t(dn)} ${h}:00`} aria-pressed={on(d, h)} onClick={() => set([[d, h]], !on(d, h))}
                      className={`block h-5 w-5 rounded ${on(d, h) ? "bg-primary" : "bg-slate-200 hover:bg-slate-300"}`} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-fg">{t("Waktu ikut zon masa ad group. Klik nama hari untuk pilih/buang sehari penuh.")}</p>
    </div>
  );
}

/* ── Pickers ─────────────────────────────────────────────────────── */

function PostPicker({ adv, ident, max, initial, onDone, onClose }: {
  adv: string; ident: WizIdentity; max: number; initial: WizPost[]; onDone: (p: WizPost[]) => void; onClose: () => void;
}) {
  const t = useT();
  const tx = useText();
  const [rows, setRows] = useState<WizPostRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [organic, setOrganic] = useState(false);
  const [sel, setSel] = useState<WizPost[]>(initial);
  const seq = useRef(0);
  const load = useCallback(async (next: string | null) => {
    const my = ++seq.current;
    setBusy(true); setErr("");
    try {
      const q = new URLSearchParams({ part: "posts", advertiser_id: adv, identity_id: ident.identity_id, identity_type: ident.identity_type });
      if (next) q.set("cursor", next);
      if (organic) q.set("organic", "1");
      const d = await getJson<{ posts: WizPostRow[]; cursor: string | null; has_more: boolean }>(`${API}?${q}`);
      if (my !== seq.current) return;
      setRows((r) => (next ? [...r, ...d.posts.filter((x) => !r.some((y) => y.item_id === x.item_id))] : d.posts));
      setCursor(d.cursor); setMore(d.has_more);
    } catch (e: any) {
      if (my === seq.current) setErr(e?.message ? tx(e.message) : t("Gagal memuatkan data."));
    }
    if (my === seq.current) setBusy(false);
  }, [adv, ident, organic, t, tx]);
  useEffect(() => { void load(null); }, [load]);
  const toggle = (p: WizPostRow) => setSel((s) => (s.some((x) => x.item_id === p.item_id)
    ? s.filter((x) => x.item_id !== p.item_id)
    : s.length >= max ? s : [...s, { item_id: p.item_id, text: p.text.slice(0, 160), poster: p.poster }]));
  return (
    <Modal wide title={t("Pilih siaran TikTok")} sub={`@${ident.username || ident.name} · ${t("setiap siaran menjadi satu iklan")}`} onClose={onClose}
      footer={<>
        <span className="mr-auto text-xs text-muted-fg">{t("{n}/{m} dipilih", { n: sel.length, m: max })}</span>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" onClick={() => { onDone(sel); onClose(); }}>{t("Pilih")}</button>
      </>}>
      <label className="mb-3 inline-flex items-center gap-2 text-xs font-semibold text-ink">
        <input type="checkbox" checked={organic} onChange={(e) => setOrganic(e.target.checked)} />{t("Siaran organik sahaja")}
      </label>
      {err && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
      {!rows.length && busy ? <Loading /> : !rows.length && !err ? (
        <p className="py-8 text-center text-xs text-muted-fg">{t("Tiada siaran untuk akaun TikTok ini.")}</p>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {rows.map((p) => {
            const on = sel.some((x) => x.item_id === p.item_id);
            return (
              <button key={p.item_id} type="button" onClick={() => toggle(p)} aria-pressed={on}
                className={`flex gap-2 rounded-xl border p-2 text-left transition ${on ? "border-primary bg-primary/5" : "border-line hover:bg-slate-50"}`}>
                <Poster src={p.poster} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-xs text-ink">{p.text || t("(tiada kapsyen)")}</span>
                  <span className="mt-1 block text-[11px] text-muted-fg">{[mmss(p.duration), dmy(p.created), p.organic ? t("Organik") : null].filter(Boolean).join(" · ")}</span>
                  <span className="block font-mono text-[10px] text-muted-fg">{p.item_id}</span>
                </span>
                {on && <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
      {more && (
        <button type="button" className="btn-ghost mt-3 w-full" disabled={busy} onClick={() => load(cursor)}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : t("Muat lagi")}
        </button>
      )}
    </Modal>
  );
}

export function VideoPicker({ adv, max, initial, onDone, onClose }: {
  adv: string; max: number; initial: WizVideo[]; onDone: (v: WizVideo[]) => void; onClose: () => void;
}) {
  const t = useT();
  const tx = useText();
  const [tab, setTab] = useState<"tiktok" | "library">("tiktok");
  const [rows, setRows] = useState<WizVideoRow[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sort, setSort] = useState<"CREATE_TIME" | "MODIFY_TIME">("CREATE_TIME");
  const [kw, setKw] = useState("");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<WizVideo[]>(initial);
  const seq = useRef(0);
  const load = useCallback(async (pg: number) => {
    const my = ++seq.current;
    setBusy(true); setErr("");
    try {
      const qs = new URLSearchParams({ part: tab === "library" ? "library" : "videos", advertiser_id: adv, page: String(pg), sort });
      if (kw) qs.set("keyword", kw);
      const d = await getJson<{ videos: WizVideoRow[]; has_more: boolean }>(`${API}?${qs}`);
      if (my !== seq.current) return;
      setRows((r) => (pg > 1 ? [...r, ...d.videos.filter((x) => !r.some((y) => y.video_id === x.video_id))] : d.videos));
      setPage(pg); setMore(d.has_more);
    } catch (e: any) {
      if (my === seq.current) setErr(e?.message ? tx(e.message) : t("Gagal memuatkan data."));
    }
    if (my === seq.current) setBusy(false);
  }, [adv, sort, kw, tab, t, tx]);
  useEffect(() => { void load(1); }, [load]);
  const toggle = (v: WizVideoRow) => setSel((s) => (s.some((x) => x.video_id === v.video_id)
    ? s.filter((x) => x.video_id !== v.video_id)
    : s.length >= max ? s : [...s, { video_id: v.video_id, name: v.name, poster: v.poster,
        ...(v.compliance === "non_compliant" ? { spec_note: v.compliance_note ?? "" } : {}) }]));
  return (
    <Modal wide title={t("Pilih Video")} sub={t("Sehingga {n} video", { n: max })} onClose={onClose}
      footer={<>
        <span className="mr-auto text-xs text-muted-fg">{t("{n}/{m} dipilih", { n: sel.length, m: max })}</span>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" onClick={() => { onDone(sel); onClose(); }}>{t("Pilih")}</button>
      </>}>
      <div className="mb-3 flex gap-1 border-b border-line">
        {([["tiktok", "Pustaka Kreatif TikTok"], ["library", "Pustaka Video"]] as const).map(([k, l]) => (
          <button key={k} type="button" onClick={() => { if (tab !== k) { setRows([]); setMore(false); setTab(k); } }}
            className={`-mb-px border-b-2 px-3 py-2 text-xs font-semibold ${tab === k ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>{t(l)}</button>
        ))}
      </div>
      {(
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            <form className="relative min-w-[180px] flex-1" onSubmit={(e) => { e.preventDefault(); setKw(q.trim()); }}>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
              <input className="input !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari nama video")} aria-label={t("Cari nama video")} />
            </form>
            {tab === "tiktok" && <select className="input !w-auto" value={sort} onChange={(e) => setSort(e.target.value as "CREATE_TIME" | "MODIFY_TIME")} aria-label={t("Susun")}>
              <option value="CREATE_TIME">{t("Terbaru dicipta")}</option>
              <option value="MODIFY_TIME">{t("Terbaru diubah")}</option>
            </select>}
          </div>
          {err && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
          {!rows.length && busy ? <Loading /> : !rows.length && !err ? (
            tab === "library" ? (
              <div className="py-8 text-center text-xs text-muted-fg">
                <Film className="mx-auto mb-2 h-6 w-6" aria-hidden="true" />
                {t("Belum ada video dalam Pustaka Video. Muat naik video di Aset → Pustaka Video.")}
              </div>
            ) : <p className="py-8 text-center text-xs text-muted-fg">{t("Tiada video dalam akaun iklan ini.")}</p>
          ) : (
            <>
            {tab === "library" && rows.some((r) => r.pending) && (
              <p className="mb-2 rounded-lg bg-sky-50 px-3 py-2 text-[11px] text-sky-900">
                {t("Video bertanda \"Akan dimuat naik\" belum ada dalam akaun iklan ini — ia dimuat naik dahulu semasa iklan dicipta, kemudian iklan menggunakannya.")}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {rows.map((v) => {
                const on = sel.some((x) => x.video_id === v.video_id);
                const bad = v.compliance === "non_compliant";
                return (
                  <button key={v.video_id} type="button" onClick={() => toggle(v)} aria-pressed={on}
                    className={`relative flex flex-col justify-start rounded-xl border p-1.5 text-left transition ${on ? "border-primary bg-primary/5" : "border-line hover:bg-slate-50"}`}>
                    <Poster src={v.poster} wide />
                    {(v.pending || bad) && (
                      <span className="mt-1 flex flex-wrap gap-0.5">
                        {v.pending && <span className="chip bg-sky-100 !text-[10px] text-sky-800">{t("Akan dimuat naik")}</span>}
                        {bad && <span className="chip bg-red-100 !text-[10px] text-red-800">{t("Tidak patuh")}</span>}
                      </span>
                    )}
                    <span className="mt-1 block truncate text-[11px] font-semibold text-ink" title={v.name}>{v.name || v.video_id}</span>
                    <span className="block text-[10px] text-muted-fg">{[mmss(v.duration), v.width && v.height ? `${v.width}×${v.height}` : null, dmy(v.created)].filter(Boolean).join(" · ")}</span>
                    {bad && v.compliance_note && <span className="line-clamp-2 block text-[10px] text-red-700" title={tx(v.compliance_note)}>{tx(v.compliance_note)}</span>}
                    {on && <CheckCircle2 className="absolute right-2 top-2 h-4 w-4 rounded-full bg-white text-primary" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            </>
          )}
          {more && (
            <button type="button" className="btn-ghost mt-3 w-full" disabled={busy} onClick={() => load(page + 1)}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : t("Muat lagi")}
            </button>
          )}
        </>
      )}
    </Modal>
  );
}

function ImagePicker({ adv, max, initial, onDone, onClose }: {
  adv: string; max: number; initial: WizImage[]; onDone: (v: WizImage[]) => void; onClose: () => void;
}) {
  const t = useT();
  const tx = useText();
  const [rows, setRows] = useState<WizImageRow[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sel, setSel] = useState<WizImage[]>(initial);
  const load = useCallback(async (pg: number) => {
    setBusy(true); setErr("");
    try {
      const d = await getJson<{ images: WizImageRow[]; has_more: boolean }>(`${API}?part=images&page=${pg}&advertiser_id=${encodeURIComponent(adv)}`);
      setRows((r) => (pg > 1 ? [...r, ...d.images.filter((x) => !r.some((y) => y.image_id === x.image_id))] : d.images));
      setPage(pg); setMore(d.has_more);
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Gagal memuatkan data."));
    }
    setBusy(false);
  }, [adv, t, tx]);
  useEffect(() => { void load(1); }, [load]);
  const toggle = (i: WizImageRow) => setSel((s) => (s.some((x) => x.image_id === i.image_id)
    ? s.filter((x) => x.image_id !== i.image_id)
    : s.length >= max ? s : [...s, { image_id: i.image_id, url: i.url }]));
  return (
    <Modal wide title={t("Pilih imej")} sub={t("Imej akaun iklan · maks {w}×{h}, nisbah dalam 9:20, ≤ {mb} MB", { w: LIMITS.imageMaxW, h: LIMITS.imageMaxH, mb: LIMITS.imageMb })} onClose={onClose}
      footer={<>
        <span className="mr-auto text-xs text-muted-fg">{t("{n}/{m} dipilih", { n: sel.length, m: max })}</span>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" onClick={() => { onDone(sel); onClose(); }}>{t("Pilih")}</button>
      </>}>
      {err && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
      {!rows.length && busy ? <Loading /> : !rows.length && !err ? (
        <p className="py-8 text-center text-xs text-muted-fg">{t("Tiada imej dalam akaun iklan ini. Muat naik imej di TikTok Ads Manager dahulu.")}</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {rows.map((i) => {
            const on = sel.some((x) => x.image_id === i.image_id);
            return (
              <button key={i.image_id} type="button" onClick={() => toggle(i)} aria-pressed={on}
                className={`relative rounded-xl border p-1 transition ${on ? "border-primary bg-primary/5" : "border-line hover:bg-slate-50"}`}>
                <Poster src={i.url} wide />
                <span className="block text-[10px] text-muted-fg">{i.width && i.height ? `${i.width}×${i.height}` : ""}</span>
                {on && <CheckCircle2 className="absolute right-1.5 top-1.5 h-4 w-4 rounded-full bg-white text-primary" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
      {more && (
        <button type="button" className="btn-ghost mt-3 w-full" disabled={busy} onClick={() => load(page + 1)}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : t("Muat lagi")}
        </button>
      )}
    </Modal>
  );
}

function MusicPicker({ adv, onPick, onClose }: { adv: string; onPick: (m: WizMusicRow) => void; onClose: () => void }) {
  const t = useT();
  const tx = useText();
  const [q, setQ] = useState("");
  const [kw, setKw] = useState("");
  const [rows, setRows] = useState<WizMusicRow[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let gone = false;
    setRows(null); setErr("");
    getJson<{ music: WizMusicRow[] }>(`${API}?part=music&advertiser_id=${encodeURIComponent(adv)}${kw ? `&keyword=${encodeURIComponent(kw)}` : ""}`)
      .then((d) => { if (!gone) setRows(d.music); })
      .catch((e) => { if (!gone) setErr(e?.message ? tx(e.message) : t("Gagal memuatkan data.")); });
    return () => { gone = true; };
  }, [adv, kw, t, tx]);
  return (
    <Modal title={t("Pilih muzik")} sub={t("Setiap karusel perlukan satu muzik")} onClose={onClose}>
      <form className="relative mb-3" onSubmit={(e) => { e.preventDefault(); setKw(q.trim()); }}>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
        <input className="input !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari muzik (Enter)")} aria-label={t("Cari muzik (Enter)")} />
      </form>
      {err ? <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p> : !rows ? <Loading /> : !rows.length ? (
        <p className="py-8 text-center text-xs text-muted-fg">{t("Tiada muzik dijumpai.")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {rows.map((m) => (
            <li key={m.music_id}>
              <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-slate-50" onClick={() => { onPick(m); onClose(); }}>
                <Music className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-ink">{m.name}</span>
                  <span className="block text-[11px] text-muted-fg">{[m.author, mmss(m.duration)].filter(Boolean).join(" · ")}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function TemplatesModal({ kind, onLoad, onClose }: { kind: "full" | "targeting"; onLoad: (t: Tpl) => void; onClose: () => void }) {
  const t = useT();
  const tx = useText();
  const list = useJson<{ templates: Tpl[] }>(`${API}?part=templates&kind=${kind}`);
  const [busy, setBusy] = useState(0);
  const [err, setErr] = useState("");
  async function del(id: number, name: string) {
    const ok = await confirmDialog({
      title: t("Padam templat \"{n}\"?", { n: name }),
      text: t("Templat ini akan dipadam untuk semua pengguna brand ini."),
      confirmText: t("Padam"), cancelText: t("Batal"),
    });
    if (!ok) return;
    setBusy(id); setErr("");
    try { await postJson({ step: "delete_template", id }); await list.reload(); } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(0);
  }
  return (
    <Modal title={kind === "full" ? t("Import Templat") : t("Import Sasaran")} sub={kind === "full" ? t("Isi semua langkah dari templat yang disimpan") : t("Isi wilayah dan audiens dari sasaran yang disimpan")} onClose={onClose}>
      {err && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
      {kind === "full" && <p className="mb-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-muted-fg">{t("Siaran/video tidak disimpan dalam templat — pilih semula di langkah 4.")}</p>}
      {list.loading && !list.data ? <Loading /> : list.error ? <ErrorBox text={list.error} retry={list.reload} /> : !list.data?.templates.length ? (
        <p className="py-8 text-center text-xs text-muted-fg">{kind === "full" ? t("Belum ada templat. Simpan satu selepas mencipta iklan.") : t("Belum ada sasaran disimpan. Klik Simpan Sasaran di langkah Ad Group.")}</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {list.data.templates.map((x) => (
            <li key={x.id} className="flex items-center gap-2 px-3 py-2">
              <FileText className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-ink">{x.name}</span>
                <span className="block text-[11px] text-muted-fg">{[x.created_by_name, dmy(x.created_at)].filter(Boolean).join(" · ")}</span>
              </span>
              <button type="button" className="btn !py-1 text-xs" onClick={() => { onLoad(x); onClose(); }}>{t("Guna")}</button>
              <button type="button" className="btn-ghost !p-1.5" disabled={busy === x.id} onClick={() => void del(x.id, x.name)} aria-label={t("Padam")} title={t("Padam")}>
                {busy === x.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function SaveTemplate({ kind, payload, onClose }: { kind: "full" | "targeting"; payload: unknown; onClose: () => void }) {
  const t = useT();
  const tx = useText();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(false);
  async function save() {
    setBusy(true); setErr("");
    try { await postJson({ step: "save_template", kind, name, payload }); setOk(true); } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }
  return (
    <Modal title={kind === "full" ? t("Simpan sebagai templat") : t("Simpan Sasaran")} onClose={onClose}
      footer={ok ? <button type="button" className="btn" onClick={onClose}>{t("Tutup")}</button> : <>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy || !name.trim()} onClick={save}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}{t("Simpan")}
        </button>
      </>}>
      {ok ? (
        <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="h-4 w-4" aria-hidden="true" />{t("Disimpan.")}</p>
      ) : (
        <Field label={t("Nama templat")} req>
          <input className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
      )}
      {err && <p className="mt-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
    </Modal>
  );
}

/** Spark post IDs typed one per line (spaces/commas also split): unique numeric IDs, and the lines that aren't. */
function parseAuth(text: string): { valid: string[]; bad: string[] } {
  const tokens = text.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  return { valid: [...new Set(tokens.filter((x) => /^\d{10,25}$/.test(x)))], bad: [...new Set(tokens.filter((x) => !/^\d{10,25}$/.test(x)))] };
}

/* ── The page ────────────────────────────────────────────────────── */

export function AdsCreateTab({ goTab, batch = false }: { goTab: (k: string) => void; batch?: boolean }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope");
  const [auth, setAuth] = useState("");
  const [adv, setAdv] = useState("");
  const [accQ, setAccQ] = useState("");
  const [fresh, setFresh] = useState(0);
  const ctxRes = useJson<Ctx>(adv ? `${API}?${fresh ? `fresh=1&n=${fresh}` : "ctx=1"}&advertiser_id=${encodeURIComponent(adv)}` : null);
  const ctx = ctxRes.data;
  const [v, setV] = useState<WizValue | null>(null);
  const [step, setStep] = useState(0);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [authText, setAuthText] = useState<string | null>(null);
  // Pickers / dialogs
  const [picker, setPicker] = useState<"" | "posts" | "videos" | "tpl" | "tpl-t" | "save-t" | "save-full" | { kind: "images" | "music" | "bulk"; i: number }>("");
  // Lookups
  const [regions, setRegions] = useState<{ obj: string; rows: WizRegion[] } | null>(null);
  const [langs, setLangs] = useState<WizLanguage[] | null>(null);
  const [ints, setInts] = useState<WizInterest[] | null>(null);
  const [lookErr, setLookErr] = useState<Record<string, string>>({});
  // WP-22: TikTok's Value optimization answer for the chosen Pixel + event (key = account|pixel|event|smart|cbo).
  const [vbo, setVbo] = useState<{ key: string; res: VboCheck | null; err: string } | null>(null);
  const [goalReset, setGoalReset] = useState(false);
  /** The schedule was switched to start/end only because a lifetime budget needs it (undone when the budget changes back). */
  const lifeForced = useRef(false);
  // Confirm
  const [pv, setPv] = useState<Preview | null>(null);
  const [pvBusy, setPvBusy] = useState(false);
  const [pvErr, setPvErr] = useState("");
  const [showReq, setShowReq] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [jobOpen, setJobOpen] = useState<number | null>(null);
  const [special, setSpecial] = useState(false);
  // Batch Cipta (key ads-batch): steps 5 Akaun + 6 Sahkan replace step 5.
  const STEPS_ = batch ? [...STEPS.slice(0, 4), "Akaun", "Sahkan"] : STEPS;
  const LAST = STEPS_.length - 1;
  const [bsel, setBsel] = useState<BatchSel>(() => emptySel(""));
  const [bmatch, setBmatch] = useState<BatchMatchState | null>(null);
  const [bdone, setBdone] = useState(false);
  useEffect(() => { if (batch) { setBsel(emptySel(adv)); setBmatch(null); } }, [adv, batch]);

  const data = scope.data;
  const account = data?.accounts.find((a) => a.id === adv);
  const cur = ctx?.currency ?? account?.currency ?? "MYR";

  // Prefill: the only authorization; the remembered (or only) ad account.
  useEffect(() => {
    if (!data) return;
    if (data.auths.length === 1) setAuth(data.auths[0].id);
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.ttam.${data.bid}`) || localStorage.getItem(`nl.iklan.scope.${data.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = data.accounts.find((x) => x.id === saved.adv) ?? (data.accounts.length === 1 ? data.accounts[0] : undefined);
    if (a) setAdv(a.id);
  }, [data]);

  // "Laras & cipta semula" from Log Aktiviti: that task's account and form (loaded once the account's context is read).
  const [redo, setRedo] = useState<Recreate | null>(null);
  const [againFrom, setAgainFrom] = useState<number | null>(null);
  const [againCopy, setAgainCopy] = useState<string | null>(null);
  const [fromSmart, setFromSmart] = useState<Recreate["smart"] | null>(null);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(RECREATE_KEY);
      if (!raw) return;
      const r = JSON.parse(raw) as Recreate;
      if (!!r?.batch !== batch) return;
      sessionStorage.removeItem(RECREATE_KEY);
      setRedo(r);
    } catch { /* private mode */ }
  }, [batch]);
  useEffect(() => {
    if (redo && data?.accounts.some((a) => a.id === redo.adv)) setAdv(redo.adv);
  }, [redo, data]);

  // "Guna" on the Templat page: that template, filled in once an ad account's form is ready.
  const [useTpl, setUseTpl] = useState<Tpl | null>(null);
  useEffect(() => {
    if (batch) return;
    try {
      const raw = sessionStorage.getItem(USE_TPL_KEY);
      if (!raw) return;
      sessionStorage.removeItem(USE_TPL_KEY);
      const x = JSON.parse(raw) as Tpl;
      if (x && (x.kind === "full" || x.kind === "targeting") && x.payload) setUseTpl(x);
    } catch { /* private mode */ }
  }, [batch]);

  // A new account (or a fresh read) → the form for that account, keeping what isn't tied to it.
  const ctxKey = ctx ? `${adv}:${ctx.rid.campaign}` : "";
  useEffect(() => {
    if (!ctx || ctxRes.loading) return;
    setV((prev) => {
      const base = prev && prev.advertiser_id === adv ? null : prev;
      if (prev && prev.advertiser_id === adv && !base) {
        // Same account, re-read (Refresh identities): keep everything, drop a vanished identity.
        const still = ctx.identities.find((i) => i.identity_id === prev.creative.identity_id && i.identity_type === prev.creative.identity_mode);
        return still ? prev : { ...prev, creative: { ...prev.creative, ...identFields(firstIdentity(ctx, prev.creative.identity_mode)) } };
      }
      return rebase(base, adv, ctx, t);
    });
    setRegions(null); setPv(null);
  }, [ctxKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!redo || !ctx || ctxRes.loading || adv !== redo.adv || !v || v.advertiser_id !== adv) return;
    const { rid: _r, advertiser_id: _a, ...payload } = redo.value ?? {}; // eslint-disable-line @typescript-eslint/no-unused-vars
    loadTemplate({ id: 0, kind: "full", name: "", payload, created_by_name: null, created_at: "" }, !!redo.keep);
    if (batch && redo.accounts?.length) {
      const ok = redo.accounts.filter((a) => data?.accounts.some((x) => x.id === a.advertiser_id));
      setBsel({
        picked: [adv, ...ok.map((a) => a.advertiser_id).filter((id) => id !== adv)],
        copies: Object.fromEntries(ok.map((a) => [a.advertiser_id, Math.max(1, Math.min(10, Number(a.copies) || 1))])),
        ov: Object.fromEntries(ok.filter((a) => a.ov && typeof a.ov === "object").map((a) => [a.advertiser_id, a.ov!])), distribute: redo.distribute,
      });
    }
    if (redo.smart) setFromSmart(redo.smart);
    else { setAgainFrom(redo.job); setAgainCopy(typeof redo.copy === "string" ? redo.copy : null); }
    setRedo(null);
  }, [redo, ctx, ctxRes.loading, adv, v]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!useTpl || redo || !ctx || ctxRes.loading || !v || v.advertiser_id !== adv) return;
    if (!loadTemplate(useTpl)) toast(useTpl.kind === "full"
      ? t("Templat \"{n}\" diisi — pilih semula video, kemudian semak setiap langkah sebelum cipta.", { n: useTpl.name })
      : t("Templat \"{n}\" diisi — semak setiap langkah sebelum cipta.", { n: useTpl.name }));
    setUseTpl(null);
  }, [useTpl, redo, ctx, ctxRes.loading, adv, v]); // eslint-disable-line react-hooks/exhaustive-deps

  const setTop = (p: Partial<WizValue>) => setV((o) => (o ? { ...o, ...p } : o));
  const setC = (p: Partial<WizValue["campaign"]>) => setV((o) => (o ? { ...o, campaign: { ...o.campaign, ...p } } : o));
  const setG = (p: Partial<WizValue["adgroup"]>) => setV((o) => (o ? { ...o, adgroup: { ...o.adgroup, ...p } } : o));
  const setK = (p: Partial<WizValue["creative"]>) => setV((o) => (o ? { ...o, creative: { ...o.creative, ...p } } : o));

  // Lookups for step 3, read once per account (regions per objective).
  const loadRegions = useCallback(() => {
    if (!v) return;
    const obj = OBJ[v.objective][v.ad_type === "SMART_PLUS" ? "smart" : "manual"]?.objective_type ?? "TRAFFIC";
    setLookErr((e) => ({ ...e, regions: "" }));
    getJson<{ regions: WizRegion[] }>(`${API}?part=regions&objective=${obj}&advertiser_id=${encodeURIComponent(adv)}`)
      .then((d) => setRegions({ obj, rows: d.regions }))
      .catch((e) => setLookErr((x) => ({ ...x, regions: e?.message ? tx(e.message) : t("Gagal memuatkan data.") })));
  }, [v?.objective, v?.ad_type, adv, t, tx]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadPart = useCallback((part: "languages" | "interests") => {
    setLookErr((e) => ({ ...e, [part]: "" }));
    getJson<any>(`${API}?part=${part}&advertiser_id=${encodeURIComponent(adv)}`)
      .then((d) => (part === "languages" ? setLangs(d.languages) : setInts(d.interests)))
      .catch((e) => setLookErr((x) => ({ ...x, [part]: e?.message ? tx(e.message) : t("Gagal memuatkan data.") })));
  }, [adv, t, tx]);
  useEffect(() => { setLangs(null); setInts(null); setRegions(null); }, [adv]);
  useEffect(() => {
    if (step !== 2 || !v) return;
    const obj = OBJ[v.objective][v.ad_type === "SMART_PLUS" ? "smart" : "manual"]?.objective_type ?? "TRAFFIC";
    if (!regions || regions.obj !== obj) loadRegions();
    if (!langs) loadPart("languages");
    if (!ints) loadPart("interests");
  }, [step, v?.objective, v?.ad_type, adv]); // eslint-disable-line react-hooks/exhaustive-deps

  // Value optimization (Sales-Website): ask TikTok whether this Pixel + event qualifies; the option shows only then.
  const vboKey = v && step === 2 && v.objective === "SALES_WEB" && v.adgroup.landing === "WEBSITE" && v.adgroup.pixel_id && v.adgroup.event
    ? [adv, v.adgroup.pixel_id, v.adgroup.event, v.ad_type === "SMART_PLUS" ? 1 : 0, cboOf(v) ? 1 : 0].join("|") : "";
  const loadVbo = useCallback((key: string) => {
    const [, pixel, event, sp, cb] = key.split("|");
    setVbo({ key, res: null, err: "" });
    getJson<VboCheck>(`${API}?part=vbo&advertiser_id=${encodeURIComponent(adv)}&pixel_id=${encodeURIComponent(pixel)}&event=${encodeURIComponent(event)}&smart=${sp}&cbo=${cb}`)
      .then((d) => setVbo((o) => (o?.key === key ? { key, res: d, err: "" } : o)))
      .catch((e) => setVbo((o) => (o?.key === key ? { key, res: null, err: e?.message ? tx(e.message) : t("Gagal memuatkan data.") } : o)));
  }, [adv, t, tx]);
  useEffect(() => { if (vboKey && vbo?.key !== vboKey) loadVbo(vboKey); }, [vboKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const vboRes = vboKey && vbo?.key === vboKey ? vbo.res : null;
  // A Value goal that no longer qualifies (or lost its Pixel / Sales-Website) goes back to Conversion.
  useEffect(() => {
    if (!v || v.adgroup.goal !== "VALUE" || step !== 2) return;
    if (!vboKey || (vboRes && !vboRes.eligible)) { setG({ goal: "CONVERT" }); setGoalReset(true); }
    else if (vboRes && !vboRes.strategies.includes(v.adgroup.deep_bid)) setG({ deep_bid: vboRes.strategies[0] });
  }, [vboKey, vboRes]); // eslint-disable-line react-hooks/exhaustive-deps

  const lifeOn = !!v && (cboOf(v) ? (v.ad_type === "SMART_PLUS" ? v.campaign.sp_budget_mode : v.campaign.budget_mode) : v.adgroup.budget_mode) === "BUDGET_MODE_TOTAL";
  useEffect(() => {
    if (lifeOn) {
      setV((o) => {
        if (!o || o.adgroup.schedule === "SCHEDULE_START_END") return o;
        lifeForced.current = true;
        return { ...o, adgroup: { ...o.adgroup, schedule: "SCHEDULE_START_END" } };
      });
    } else if (lifeForced.current) {
      lifeForced.current = false;
      setV((o) => (o && o.adgroup.schedule === "SCHEDULE_START_END" ? { ...o, adgroup: { ...o.adgroup, schedule: "SCHEDULE_FROM_NOW" } } : o));
    }
  }, [lifeOn]);

  if (scope.loading && !data) return <Loading />;
  if (scope.error) return <ErrorBox text={scope.error} retry={scope.reload} />;
  if (!data) return null;
  if (!data.auths.length || !data.accounts.length) {
    return (
      <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm">
        <Plug className="h-5 w-5 text-primary" aria-hidden="true" />
        <p className="flex-1 text-ink">{t("Sambung TikTok For Business dan pilih akaun iklan di tab Sambungan untuk mencipta iklan.")}</p>
        <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>
      </div>
    );
  }

  const smart = v?.ad_type === "SMART_PLUS";
  const o = v ? OBJ[v.objective] : null;
  const cbo = v ? cboOf(v) : false;
  /** TikTok's ad group budget minimum, same rule as the server planner (lib/adsBudgetMin) — caught on step 3, not step 5. */
  const agLow = v && !cbo && v.adgroup.budget != null && v.adgroup.budget > 0
    ? (v.adgroup.budget_mode === "BUDGET_MODE_TOTAL"
      ? lifetimeBudgetError(cur, v.adgroup.budget, scheduleDays(
          v.adgroup.start ? v.adgroup.start.replace("T", " ") + ":00" : new Date().toISOString().slice(0, 19).replace("T", " "),
          v.adgroup.end ? v.adgroup.end.replace("T", " ") + ":00" : null))
      : dailyBudgetError(cur, v.adgroup.budget))
    : null;
  const goals = v ? goalOptions(v.objective, v.adgroup.landing, v.ad_type).filter((g) => g.goal !== "VALUE" || vboRes?.eligible || v.adgroup.goal === "VALUE") : [];
  const goal = goals.find((g) => g.goal === v?.adgroup.goal) ?? goals[0];
  const valueGoal = goal?.goal === "VALUE";
  const valueOffered = !!v && v.objective === "SALES_WEB" && v.adgroup.landing === "WEBSITE";
  const pixel = ctx?.pixels.find((p) => p.pixel_id === v?.adgroup.pixel_id) ?? null;
  // The chosen Pixel's own events; when TikTok lists none, the fallback list with a warning (TikTok has the last word).
  const pxUnverified = !!pixel && !pixel.events.length;
  const events = (pixel ? (pxUnverified ? PIXEL_FALLBACK_EVENTS : pixel.events) : []).map((e) => ({ key: e, label: CONVERSION_EVENTS.find((c) => c.key === e)?.label ?? e }));
  const idModes = v?.creative.mode === "ACO" ? ACO_IDENTITY_MODES : STANDARD_IDENTITY_MODES;
  const idents = ctx?.identities.filter((i) => i.identity_type === v?.creative.identity_mode) ?? [];
  const ident = idents.find((i) => i.identity_id === v?.creative.identity_id) ?? null;
  const forcedTikTok = !!v && (v.adgroup.landing === "INSTANT_FORM" || v.adgroup.landing === "PROFILE"
    || (smart && (v.adgroup.landing === "WEBSITE" || v.adgroup.landing === "INSTANT_PAGE")));
  // Spark post IDs: keep what the person typed (so Enter starts a new line); the value holds only unique valid IDs.
  const authParsed = parseAuth(authText ?? "");
  const authStale = authText == null || authParsed.valid.join(",") !== (v?.creative.auth_items ?? []).join(",");
  const authShown = authStale ? (v?.creative.auth_items ?? []).join("\n") : authText ?? "";
  const authBad = authStale ? [] : authParsed.bad;
  const assetCount = v ? v.creative.posts.length + v.creative.auth_items.length + v.creative.videos.length + v.creative.carousels.length : 0;
  const manyTexts = !!v && (v.creative.mode === "ACO" || smart);
  const pages = ctx?.pages.filter((p) => p.kind === (v?.adgroup.landing === "INSTANT_FORM" ? "INSTANT_FORM" : "INSTANT_PAGE")) ?? [];
  const accounts = data.accounts.filter((a) => {
    const k = accQ.trim().toLowerCase();
    return !k || a.id.includes(k) || (a.name ?? "").toLowerCase().includes(k) || a.id === adv;
  });

  /** Each problem names the field it belongs to (Field/Card fid), so the step can ring and scroll to it. */
  function check(s: number): Issue[] {
    const out: Issue[] = [];
    const add = (f: string, m: string) => { out.push({ f, m }); };
    if (!v || !ctx) return [{ f: "adv", m: t("Pilih akaun iklan dahulu.") }];
    if (s === 0) {
      if (!auth) add("auth", t("Pilih kebenaran."));
      if (o?.blocked) add("objective", t(o.blocked));
      if (smart && !o?.smart) add("objective", t("Objektif ini tiada dalam Smart+ — pilih Manual."));
    }
    if (s === 1) {
      if (!v.campaign.name.trim()) add("c-name", t("Masukkan nama kempen."));
      if (EMOJI.test(v.campaign.name)) add("c-name", t("Nama kempen tidak boleh mengandungi emoji."));
      const needs = smart ? cbo : v.campaign.budget_mode !== "BUDGET_MODE_INFINITE";
      if (needs && !(v.campaign.budget != null && v.campaign.budget > 0)) add("c-budget", t("Masukkan bajet kempen."));
      if (!smart && v.campaign.cbo && v.campaign.budget_mode === "BUDGET_MODE_INFINITE") add("c-mode", t("Tiada Had tidak boleh digunakan dengan CBO — pilih Bajet Harian atau Sepanjang Hayat."));
    }
    if (s === 2) {
      const g = v.adgroup;
      if (!g.name.trim()) add("g-name", t("Masukkan nama ad group."));
      if (EMOJI.test(g.name)) add("g-name", t("Nama ad group tidak boleh mengandungi emoji."));
      if (goal?.pixel && !g.pixel_id) add("g-pixel", t("Pilih Pixel."));
      if (goal?.pixel && (!g.event || (pixel && !events.some((x) => x.key === g.event)))) add("g-event", t("Pilih acara penukaran."));
      if (v.objective === "APP" && !g.app_id) add("g-app", t("Pilih aplikasi."));
      if (valueGoal) {
        if (g.deep_bid === "VO_MIN_ROAS" && !(g.roas_bid != null && g.roas_bid >= ROAS_MIN && g.roas_bid <= ROAS_MAX))
          add("g-roas", t("Masukkan sasaran ROAS antara 0.01 dan 1000."));
        const budgetErr = minRoasBudgetError(v);
        if (budgetErr) add("g-roas", t(budgetErr));
      } else if (g.bid === "MANUAL" && !(g.bid_price != null && g.bid_price > 0)) add("g-bid", t("Masukkan harga bida."));
      if (g.placement === "MANUAL" && !g.placements.length) add("g-place", t("Pilih sekurang-kurangnya satu penempatan."));
      if (!g.locations.length) add("g-region", t("Pilih sekurang-kurangnya satu wilayah."));
      if (g.price_min != null && g.price_max != null && g.price_min >= g.price_max) add("g-price", t("Harga peranti minimum mesti lebih rendah daripada maksimum."));
      if (g.aud_include.some((a) => g.aud_exclude.includes(a))) add("g-aud", t("Audiens yang sama tidak boleh disertakan dan dikecualikan."));
      if (!cbo && !(g.budget != null && g.budget > 0)) add("g-budget", t("Masukkan bajet ad group."));
      if (agLow) add("g-budget", tx(agLow));
      if (g.schedule === "SCHEDULE_START_END" && !g.end) add("g-end", t("Pilih masa tamat."));
      if (lifeOn && g.schedule !== "SCHEDULE_START_END") add("g-schedule", t("Bajet sepanjang hayat perlukan tarikh mula dan tamat."));
      if (g.dayparting && !g.hours.includes("1")) add("g-hours", t("Pilih sekurang-kurangnya satu slot waktu tayangan."));
    }
    if (s === 3) {
      const k = v.creative;
      if (!k.identity_id) add("k-ident", t("Pilih identiti."));
      // Same rule as the server (lib/adsWizard.ts): caught here, not only at Sahkan.
      if (k.mode === "ACO" && k.identity_mode === "CUSTOMIZED_USER" && (v.adgroup.placement === "AUTO" || v.adgroup.placements.includes("PLACEMENT_TIKTOK")))
        add("k-ident", t("Identiti tersuai tidak lagi diterima TikTok untuk penempatan TikTok/Automatik — pilih Pangle sahaja, atau guna akaun TikTok (Spark Ads)."));
      if (k.identity_mode === "AUTH_CODE" && authBad.length) add("k-auth", t("ID siaran mesti nombor sahaja: {ids}", { ids: authBad.slice(0, 5).join(", ") }));
      if (k.identity_mode === "AUTH_CODE" && k.auth_items.length > LIMITS.posts) add("k-auth", t("Maksimum {n} siaran.", { n: LIMITS.posts }));
      if (!assetCount) add("k-assets", t("Pilih sekurang-kurangnya satu siaran TikTok, video atau karusel."));
      if (k.mode === "ACO" && k.videos.length + k.posts.length > LIMITS.acoAssets) add("k-assets", t("Kreatif Pintar: maksimum {n} video.", { n: LIMITS.acoAssets }));
      k.carousels.forEach((c, i) => {
        if (!c.images.length) add("k-carousel", `${t("Karusel {n}", { n: i + 1 })}: ${t("Tambah sekurang-kurangnya satu imej")}`);
        if (!c.music_id) add("k-carousel", `${t("Karusel {n}", { n: i + 1 })}: ${t("Tiada muzik dipilih (wajib)")}`);
      });
      const texts = k.texts.map((x) => x.trim()).filter(Boolean);
      const needText = k.videos.length > 0 || k.carousels.length > 0 || k.mode === "ACO" || (smart && !k.posts.length && !k.auth_items.length);
      if (needText && !texts.length) add("k-text", t("Masukkan teks iklan."));
      if (texts.some((x) => ttLen(x) > LIMITS.adText)) add("k-text", t("Teks iklan melebihi {n} aksara (aksara CJK dikira 2).", { n: LIMITS.adText }));
      if (texts.some((x) => EMOJI.test(x))) add("k-text", t("Teks iklan tidak boleh mengandungi emoji."));
      if (v.adgroup.landing === "WEBSITE" && !HTTPS.test(k.landing_url.trim())) add("k-url", t("Masukkan URL laman web penuh (bermula dengan https://)."));
      if ((v.adgroup.landing === "INSTANT_PAGE" || v.adgroup.landing === "INSTANT_FORM") && !k.page_id) add("k-page", v.adgroup.landing === "INSTANT_FORM" ? t("Pilih Instant Form.") : t("Pilih Instant Page."));
      if (v.adgroup.landing !== "PROFILE" && !k.dynamic_cta && !k.ctas.length) add("k-cta", t("Pilih CTA."));
      if (!displayNameOk(k.display_name)) add("k-display", t("Nama paparan: 1–40 aksara Inggeris atau 1–20 aksara CJK."));
    }
    if (s === 4 && batch) out.push(...batchIssues(bsel, bmatch, t, tx, v).map((m) => ({ f: "", m })));
    return out;
  }

  async function preview(value: WizValue) {
    setPvBusy(true); setPvErr(""); setPv(null); setErr("");
    try { setPv(await postJson<Preview>({ step: "preview", value })); } catch (e: any) { setPvErr(tx(String(e?.message || e))); }
    setPvBusy(false);
  }
  /** Scroll to (and focus) the first field with a problem, once the step has rendered. */
  function jumpTo(f: string) {
    if (!f || typeof window === "undefined") return;
    window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-wf="${f}"]`);
      if (!el) { window.scrollTo({ top: 0, behavior: "smooth" }); return; }
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea, button")?.focus({ preventScroll: true });
    }, 80);
  }
  function go(to: number) {
    if (!v) return;
    if (to > step) {
      for (let s = step; s < to; s++) {
        const bad = check(s);
        if (bad.length) { setIssues(bad); setStep(s); jumpTo(bad[0].f); return; }
      }
    }
    setIssues([]); setStep(to);
    if (to === 4 && !batch) void preview(v);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function submit() {
    if (!pv) return;
    setBusy(true); setErr("");
    try {
      const r = await postJson<Done>({ step: "commit", value: { ...pv.value, cleanup: v?.cleanup ?? true } });
      setDone(r);
    } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }
  function again() {
    setDone(null); setPv(null); setIssues([]); setStep(0); setBdone(false);
    if (batch) {
      // Batch Cipta starts from a blank form: re-using the last batch's accounts, copies and videos risks duplicate ads
      // ("Simpan sebagai templat" is the way to re-use settings).
      setBsel(emptySel(adv)); setBmatch(null);
      if (ctx) { setV(rebase(null, adv, { ...ctx, rid: { campaign: newRid(), adgroup: newRid() } }, t)); return; }
    }
    setV((o2) => (o2 ? { ...o2, rid: { campaign: newRid(), adgroup: newRid() }, campaign: { ...o2.campaign, name: `${t(OBJ[o2.objective].label)} ${ddmm()}` } } : o2));
  }
  /** Fills the form from a template / "Cipta semula". true = it was Manual Sales / App / Lead and became Smart+ (already told). */
  function loadTemplate(x: Tpl, keep = false): boolean {
    if (!ctx) return false;
    const { _names: _n, ...p } = x.payload ?? {}; // eslint-disable-line @typescript-eslint/no-unused-vars
    if (x.kind === "targeting") {
      const tg: Record<string, unknown> = {};
      for (const k of TARGETING_KEYS) if (k in p) tg[k] = p[k];
      setG({ ...(tg as Partial<WizValue["adgroup"]>), aud_include: (p.aud_include ?? []).filter((a: string) => ctx.audiences.some((y) => y.id === a)),
        aud_exclude: (p.aud_exclude ?? []).filter((a: string) => ctx.audiences.some((y) => y.id === a)) });
      return false;
    }
    const merged = { ...p, advertiser_id: adv, rid: { campaign: newRid(), adgroup: newRid() } } as WizValue;
    if (!merged.campaign || !merged.adgroup || !merged.creative) return false;
    const next = keep ? keepCreative(rebase(merged, adv, { ...ctx, rid: merged.rid }, t), merged, ctx) : rebase(merged, adv, { ...ctx, rid: merged.rid }, t);
    setV(next);
    setIssues([]); setPv(null); setStep(1);
    const converted = (merged.ad_type ?? "MANUAL") === "MANUAL" && next.ad_type === "SMART_PLUS";
    if (converted) toast(t("Tetapan ini guna Manual untuk Jualan/Aplikasi/Prospek — TikTok tidak lagi menerimanya mulai 1 Jan 2027, jadi ditukar ke Smart+. Semak setiap langkah sebelum cipta."));
    return converted;
  }
  const tplNames = () => v ? {
    locations: v.adgroup.locations.map((id) => regions?.rows.find((r) => r.id === id)?.name ?? "").filter(Boolean),
    languages: v.adgroup.languages.map((c) => langs?.find((l) => l.code === c)?.name ?? "").filter(Boolean),
  } : {};
  const targetingPayload = () => {
    const out: Record<string, unknown> = {};
    if (v) for (const k of TARGETING_KEYS) out[k] = v.adgroup[k];
    out._names = tplNames();
    return out;
  };
  const fullPayload = () => {
    if (!v) return {};
    const { rid: _r, advertiser_id: _a, ...rest } = v; // eslint-disable-line @typescript-eslint/no-unused-vars
    return { ...rest, _names: tplNames() };
  };

  const changeAdType = (a: AdType) => {
    if (!v || !ctx) return;
    setV(applyAdType(v, a, ctx));
  };
  const changeObjective = (k: ObjKey) => {
    if (!v) return;
    const landing = LANDINGS[k][0]?.key ?? "WEBSITE";
    const aco = v.creative.mode === "ACO" && !OBJ[k].aco;
    setV({
      ...v, objective: k,
      campaign: { ...v.campaign, name: v.campaign.name.startsWith(`${t(OBJ[v.objective].label)} `) ? `${t(OBJ[k].label)} ${ddmm()}` : v.campaign.name },
      adgroup: { ...v.adgroup, landing, goal: goalOptions(k, landing, v.ad_type)[0]?.goal ?? "" },
      creative: aco && ctx ? { ...v.creative, mode: "STANDARD", identity_mode: "TT_USER", ...identFields(firstIdentity(ctx, "TT_USER")) } : v.creative,
    });
  };
  const changeLanding = (l: Landing) => setG({ landing: l, goal: goalOptions(v!.objective, l, v!.ad_type)[0]?.goal ?? "" });
  const changeMode = (m: "STANDARD" | "ACO") => {
    if (!v || !ctx) return;
    const im: IdentityMode = m === "ACO" ? "TT_USER" : ctx.identities.some((i) => i.identity_type === "BC_AUTH_TT") ? "BC_AUTH_TT" : "TT_USER";
    setK({
      mode: m, identity_mode: im, ...identFields(firstIdentity(ctx, im)), carousels: m === "ACO" ? [] : v.creative.carousels,
      ctas: v.creative.ctas.slice(0, m === "ACO" ? LIMITS.acoCtas : 1), texts: m === "ACO" ? v.creative.texts : v.creative.texts.slice(0, 1),
    });
  };
  const changeIdMode = (m: IdentityMode) => {
    if (!ctx) return;
    setK({
      identity_mode: m, ...identFields(firstIdentity(ctx, m)), posts: [], auth_items: [],
      ...(m === "AUTH_CODE" ? { videos: [], carousels: [] } : {}), ...(m === "CUSTOMIZED_USER" ? { posts: [] } : {}),
    });
  };
  const setCarousel = (i: number, p: Partial<WizCarousel>) =>
    setK({ carousels: v!.creative.carousels.map((c, j) => (j === i ? { ...c, ...p } : c)) });

  const lab = "text-xs font-semibold text-muted-fg";
  const stepper = (
    <ol className="flex flex-wrap items-center gap-1 text-xs">
      {STEPS_.map((s, i) => (
        <li key={s} className="flex items-center gap-1">
          <button type="button" disabled={!v || busy || !!done || bdone || i > step} onClick={() => go(i)}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold transition ${i === step ? "bg-primary text-primary-fg" : i < step ? "bg-primary/10 text-primary hover:bg-primary/20" : "bg-slate-100 text-muted-fg"}`}>
            <span className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${i === step ? "bg-white/25" : i < step ? "bg-primary text-primary-fg" : "bg-slate-300 text-white"}`}>
              {i < step ? <Check className="h-2.5 w-2.5" aria-hidden="true" /> : i + 1}
            </span>
            {t(s)}
          </button>
          {i < STEPS_.length - 1 && <ChevronRight className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );

  const objIcon = (k: string) => {
    const cls = "h-5 w-5";
    if (k === "form") return <FileText className={cls} aria-hidden="true" />;
    if (k === "users") return <Users className={cls} aria-hidden="true" />;
    if (k === "phone") return <Smartphone className={cls} aria-hidden="true" />;
    if (k === "clapper") return <Clapperboard className={cls} aria-hidden="true" />;
    return <Globe className={cls} aria-hidden="true" />;
  };

  // Once a step was checked, re-read its problems on every change: a fixed field clears at once.
  const live: Issue[] = issues.length ? check(step) : [];
  const badMap = new Map<string, string[]>();
  for (const x of live) if (x.f) badMap.set(x.f, [...(badMap.get(x.f) ?? []), x.m]);

  return (
    <BadFields.Provider value={badMap}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-extrabold text-ink">{batch ? t("Batch Cipta") : t("Cipta Iklan")}</h1>
          <p className="text-xs text-muted-fg">{batch
            ? t("Satu borang iklan disalin ke satu atau lebih akaun iklan — 1–10 salinan setiap akaun, dijalankan satu demi satu.")
            : t("Kempen, ad group dan iklan TikTok dalam satu aliran — disemak sebelum dihantar.")}</p>
        </div>
        <button type="button" className="btn-ghost" disabled={!v || !!done || bdone} onClick={() => setPicker("tpl")}>
          <FileDown className="h-4 w-4" aria-hidden="true" />{t("Import Templat")}
        </button>
      </div>
      {stepper}
      {ctx?.gate && <ModeBanner mode={ctx.gate.mode} demo={ctx.gate.demo} gate={ctx.gate} />}
      {useTpl && data && !adv && (
        <p className="flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900" role="status">
          <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="flex-1">{t("Templat \"{n}\" akan diisi sebaik anda pilih akaun iklan.", { n: useTpl.name })}</span>
          <button type="button" className="font-semibold underline" onClick={() => setUseTpl(null)}>{t("Batal")}</button>
        </p>
      )}
      {againFrom != null && (
        <p className="flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900" role="status">
          <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{againCopy != null
            ? t("Borang salinan “{c}” dimuat dari Tugasan #{n} — laras apa yang gagal, kemudian cipta semula salinan ini sahaja. Tiada apa dihantar sehingga anda sahkan.", { c: againCopy, n: againFrom })
            : t("Borang dimuat dari Tugasan #{n} — laras apa yang perlu, kemudian cipta semula. Tiada apa dihantar sehingga anda sahkan.", { n: againFrom })}</span>
        </p>
      )}
      {fromSmart && (
        <div className="flex items-start gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-900" role="status">
          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="[overflow-wrap:anywhere]">{t("Borang Smart+ diisi daripada kempen Manual “{c}” (ad group “{g}”) — kempen baharu dihentikan sementara; semak setiap langkah, kemudian cipta. Tiada apa dihantar sehingga anda sahkan.", { c: fromSmart.name, g: fromSmart.adgroup })}</p>
            {fromSmart.notes.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {fromSmart.notes.map((x) => <li key={x.code} className="[overflow-wrap:anywhere]">{smartNote(x, t)}</li>)}
              </ul>
            )}
          </div>
          <button type="button" className="shrink-0 font-semibold underline" onClick={() => setFromSmart(null)}>{t("Tutup")}</button>
        </div>
      )}
      {(() => {
        // The lock for the ad type on the form (Manual and Smart+ open separately on a live brand).
        const g = ctx ? (v && ctx.gates ? ctx.gates[v.ad_type] : ctx.gate) : null;
        return g && !g.allowed ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {v?.ad_type === "SMART_PLUS" && g.notOpen ? t("Smart+ akan dibuka selepas ujian — pilih Manual untuk cipta iklan sekarang.") : gateText(g.reasonKey, g.reason)}
          </p>
        ) : null;
      })()}
      {ctx?.errors.length ? (
        <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t("Sebahagian data akaun tidak dapat dibaca dari TikTok:")} {ctx.errors.join(" · ")}</span>
        </p>
      ) : null}
      {live.length > 0 && (
        <div className="rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger" role="alert">
          <p className="font-semibold">{t("Sesetengah medan perlu dibetulkan.")}</p>
          <ul className="mt-1 list-disc pl-4">
            {live.map((x) => (
              <li key={x.f + x.m}>
                {x.f ? <button type="button" className="text-left underline decoration-dotted underline-offset-2 hover:decoration-solid" onClick={() => jumpTo(x.f)}>{x.m}</button> : x.m}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Step 1: type selection ── */}
      {step === 0 && (
        <>
          <Card title={t("Akaun")}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("Pilih Identiti")} req fid="auth">
                <select className="input" value={auth} onChange={(e) => setAuth(e.target.value)}>
                  {data.auths.length > 1 && <option value="">{t("Pilih kebenaran")}</option>}
                  {data.auths.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.demo ? t("TikTok For Business (demo)") : t("TikTok For Business · disambung {d}", { d: a.connected ?? "—" })}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("Pilih Akaun Iklan")} req fid="adv">
                {data.accounts.length > 8 && (
                  <input className="input mb-1" value={accQ} onChange={(e) => setAccQ(e.target.value)} placeholder={t("Cari nama atau ID")} aria-label={t("Cari nama atau ID")} />
                )}
                <select className="input" value={adv} onChange={(e) => {
                  setAdv(e.target.value); setFresh(0); setPv(null);
                  try { localStorage.setItem(`nl.iklan.ttam.${data.bid}`, JSON.stringify({ adv: e.target.value })); } catch { /* private mode */ }
                }}>
                  {!adv && <option value="">{t("Pilih akaun iklan")}</option>}
                  {accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
                </select>
              </Field>
            </div>
            {adv && ctxRes.loading && <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Membaca akaun iklan dari TikTok…")}</p>}
            {adv && ctxRes.error && <ErrorBox text={ctxRes.error} retry={ctxRes.reload} />}
          </Card>
          {v && ctx && (
            <>
              <Card title={t("Jenis Iklan")} hint={ctx.sunset?.passed
                ? <span className="text-amber-700">{t("Mulai 1 Jan 2027 TikTok hanya terima Manual untuk Trafik dan Interaksi Komuniti — Jualan, Aplikasi dan Prospek guna Smart+.")}{ctx.sunset.test ? ` (${t("jam ujian demo")})` : ""}</span>
                : undefined}>
                <div className="grid gap-2 sm:grid-cols-2">
                  {([["MANUAL", "Manual", "Kawalan manual penuh", Layers], ["SMART_PLUS", "Smart+", "Penghantaran dioptimumkan automatik", Sparkles]] as const).map(([k, l, h, Icon]) => {
                    // Not proven live with TikTok yet (write allowlist) → locked for this brand, with the reason.
                    const locked = !!ctx.gates?.[k].notOpen && v.ad_type !== k;
                    return (
                      <button key={k} type="button" onClick={() => changeAdType(k)} aria-pressed={v.ad_type === k} disabled={locked}
                        title={locked ? t("Akan dibuka selepas ujian — tindakan ini belum diuji secara langsung dengan TikTok.") : undefined}
                        className={`flex items-start gap-3 rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${v.ad_type === k ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-line hover:bg-slate-50"}`}>
                        {locked ? <Lock className="mt-0.5 h-5 w-5 text-muted-fg" aria-hidden="true" /> : <Icon className="mt-0.5 h-5 w-5 text-primary" aria-hidden="true" />}
                        <span>
                          <span className="block font-bold text-ink">{l}</span>
                          <span className="block text-xs text-muted-fg">{t(h)}</span>
                          {ctx.gates?.[k].notOpen && (
                            <span className="mt-1 block text-xs font-semibold text-amber-800">{t("Akan dibuka selepas ujian")}
                              <span className="block font-normal text-amber-700">{t("Cipta {t} belum diuji secara langsung dengan TikTok.", { t: l })}</span>
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Card>
              <Card title={t("Objektif")} fid="objective">
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {OBJECTIVES.map((x) => {
                    const gone = !smart && x.sunset && !!ctx.sunset?.passed;
                    const off = !!x.blocked || (smart && !x.smart) || gone;
                    return (
                      <button key={x.key} type="button" disabled={off} onClick={() => changeObjective(x.key)} aria-pressed={v.objective === x.key}
                        title={x.blocked ? t(x.blocked) : smart && !x.smart ? t("Objektif ini tiada dalam Smart+ — pilih Manual.") : gone ? t("TikTok tidak lagi menerima kempen Manual untuk objektif ini mulai 1 Jan 2027 — pilih Smart+.") : undefined}
                        className={`flex items-start gap-3 rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${v.objective === x.key ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-line hover:bg-slate-50"}`}>
                        <span className="mt-0.5 text-primary">{objIcon(x.icon)}</span>
                        <span className="min-w-0">
                          <span className="block font-bold text-ink">{t(x.label)}</span>
                          <span className="block text-xs text-muted-fg">{t(x.hint)}</span>
                          {x.blocked && <span className="mt-1 block text-[11px] text-amber-700">{t("Belum disokong di sini")}</span>}
                          {!smart && x.sunset && !x.blocked && (
                            <span className="mt-1 block text-[11px] text-amber-700">
                              {gone ? t("Manual ditamatkan TikTok — guna Smart+")
                                : ctx.sunset?.days ? t("Manual tamat 1 Jan 2027 ({n} hari lagi) — guna Smart+", { n: ctx.sunset.days })
                                : t("Manual tamat 1 Jan 2027 — guna Smart+")}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Card>
            </>
          )}
        </>
      )}

      {/* ── Step 2: campaign ── */}
      {step === 1 && v && ctx && (
        <>
          <Card title={t("Tetapan Asas")}>
            <Field label={t("Nama Kempen")} req fid="c-name" count={`${[...v.campaign.name].length}/${NAME_MAX}`}>
              <input className="input" value={v.campaign.name} maxLength={NAME_MAX} onChange={(e) => setC({ name: e.target.value })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("Objektif")}><p className="input bg-slate-50">{t(OBJ[v.objective].label)}</p></Field>
              <Field label={t("Jenis Iklan")}><p className="input bg-slate-50">{smart ? "Smart+" : "Manual"}</p></Field>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className={lab}>{t("Hidupkan selepas dicipta")}</span>
              <Switch on={v.campaign.enable} onChange={(x) => setC({ enable: x })} label={t("Hidupkan selepas dicipta")} />
            </div>
          </Card>
          <Card title={t("Tetapan Bajet")}>
            {smart ? (
              <>
                <Field label={t("Strategi Bajet")}>
                  <Seg value={v.campaign.sp_strategy} onChange={(x) => setC({ sp_strategy: x })}
                    options={[{ key: "CAMPAIGN", label: "Bajet kempen" }, { key: "ADGROUP", label: "Bajet ad group" }]} />
                </Field>
                {v.campaign.sp_strategy === "CAMPAIGN" && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("Mod Bajet")} req>
                      <select className="input" value={v.campaign.sp_budget_mode} onChange={(e) => setC({ sp_budget_mode: e.target.value as WizValue["campaign"]["sp_budget_mode"] })}>
                        {SP_BUDGET_MODES.map((m) => <option key={m.key} value={m.key}>{t(m.label)}</option>)}
                      </select>
                    </Field>
                    <Field label={t("Jumlah Bajet")} req fid="c-budget" hint={t("Mata wang ikut tetapan akaun iklan ({c})", { c: cur })}>
                      <NumInput value={v.campaign.budget} onChange={(n) => setC({ budget: n })} placeholder="0.00" label={t("Jumlah Bajet")} />
                    </Field>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <span className={lab}>
                    {t("Pengoptimuman Bajet Kempen (CBO)")}{" "}
                    <InfoTip label="CBO" text={t("TikTok agihkan bajet kempen ke ad group yang paling berprestasi. Bajet ad group tidak digunakan.")} />
                  </span>
                  <Switch on={v.campaign.cbo} label="CBO"
                    onChange={(x) => setC({ cbo: x, budget_mode: x && v.campaign.budget_mode === "BUDGET_MODE_INFINITE" ? "BUDGET_MODE_DAY" : v.campaign.budget_mode })} />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t("Mod Bajet")} req fid="c-mode">
                    <select className="input" value={v.campaign.budget_mode} onChange={(e) => setC({ budget_mode: e.target.value as WizValue["campaign"]["budget_mode"] })}>
                      {CAMP_BUDGET_MODES.map((m) => <option key={m.key} value={m.key} disabled={v.campaign.cbo && m.key === "BUDGET_MODE_INFINITE"}>{t(m.label)}</option>)}
                    </select>
                  </Field>
                  {v.campaign.budget_mode !== "BUDGET_MODE_INFINITE" && (
                    <Field label={t("Jumlah Bajet")} req fid="c-budget" hint={t("Mata wang ikut tetapan akaun iklan ({c})", { c: cur })}>
                      <NumInput value={v.campaign.budget} onChange={(n) => setC({ budget: n })} placeholder="0.00" label={t("Jumlah Bajet")} />
                    </Field>
                  )}
                </div>
              </>
            )}
            {ctx.min_budget && <p className="text-[11px] text-muted-fg">{t("Bajet harian minimum akaun ini: {m}", { m: money(ctx.min_budget.currency, ctx.min_budget.amount) })}</p>}
          </Card>
          <section className="glass rounded-2xl p-4">
            <button type="button" className="flex w-full items-center justify-between text-left" onClick={() => setSpecial((x) => !x)} aria-expanded={special}>
              <span className="font-bold text-ink">{t("Pengisytiharan Industri Khas")}</span>
              <ChevronDown className={`h-4 w-4 transition ${special ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
            {special && (
              <div className="mt-3 space-y-2">
                <Chips value={v.campaign.special_industries} options={SPECIAL_INDUSTRIES} onChange={(x) => setC({ special_industries: x })} />
                <p className="text-[11px] text-muted-fg">{t("Wajib untuk iklan perumahan, pekerjaan atau kredit yang menyasar AS/Kanada (peraturan HEC) — sasaran umur, jantina dan lokasi dihadkan.")}</p>
              </div>
            )}
          </section>
        </>
      )}

      {/* ── Step 3: ad group ── */}
      {step === 2 && v && ctx && (
        <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
          <nav className="hidden lg:block" aria-label={t("Bahagian ad group")}>
            <ul className="sticky top-20 space-y-0.5 text-xs">
              {AG_SECTIONS.map((s) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} className="block rounded-lg px-3 py-1.5 font-semibold text-muted-fg hover:bg-slate-100 hover:text-ink">{t(s.label)}</a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="space-y-4">
            <Card id="ag-basics" title={t("Asas Ad Group")}>
              <Field label={t("Nama Ad Group")} req fid="g-name" count={`${[...v.adgroup.name].length}/${NAME_MAX}`}>
                <input className="input" value={v.adgroup.name} maxLength={NAME_MAX} onChange={(e) => setG({ name: e.target.value })} />
              </Field>
              <div className="flex items-center justify-between gap-3">
                <span className={lab}>{t("Hidupkan selepas dicipta")}</span>
                <Switch on={v.adgroup.enable} onChange={(x) => setG({ enable: x })} label={t("Hidupkan ad group selepas dicipta")} />
              </div>
            </Card>

            <Card id="ag-conversion" title={t("Tetapan Penukaran")}>
              <Field label={t("Jenis Pendaratan")} req hint={t(LANDINGS[v.objective].find((l) => l.key === v.adgroup.landing)?.hint ?? "")}>
                <Seg value={v.adgroup.landing} onChange={changeLanding} options={LANDINGS[v.objective]} />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("Matlamat Pengoptimuman")} req>
                  <select className="input" value={v.adgroup.goal} onChange={(e) => { setGoalReset(false); setG({ goal: e.target.value }); }}>
                    {goals.map((g) => <option key={g.goal} value={g.goal}>{t(g.label)} ({g.goal})</option>)}
                  </select>
                </Field>
                <Field label={t("Acara Pengebilan")}><p className="input bg-slate-50">{goal?.billing === "OCPM" ? "oCPM" : goal?.billing ?? "—"}</p></Field>
              </div>
              {goal?.goal === "REACH" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t("Had kekerapan (kali)")} hint={t("Paling banyak berapa kali seorang melihat iklan ini. Kosong = 3.")}>
                    <input className="input" inputMode="numeric" value={v.adgroup.frequency ?? ""} placeholder="3"
                      onChange={(e) => setG({ frequency: e.target.value.trim() === "" ? null : Math.round(Number(e.target.value)) || null })} />
                  </Field>
                  <Field label={t("Setiap (hari)")} hint={t("Tempoh had kekerapan, 1–30 hari. Kosong = 7.")}>
                    <input className="input" inputMode="numeric" value={v.adgroup.frequency_days ?? ""} placeholder="7"
                      onChange={(e) => setG({ frequency_days: e.target.value.trim() === "" ? null : Math.round(Number(e.target.value)) || null })} />
                  </Field>
                </div>
              )}
              {goal?.pixel && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Pixel" req fid="g-pixel">
                    {ctx.pixels.length ? (
                      <select className="input" value={v.adgroup.pixel_id} onChange={(e) => {
                        const p = ctx.pixels.find((x) => x.pixel_id === e.target.value);
                        const ev = p ? (p.events.length ? p.events : PIXEL_FALLBACK_EVENTS) : null;
                        setG({ pixel_id: e.target.value, event: !ev || ev.includes(v.adgroup.event) ? v.adgroup.event : p?.events[0] ?? "" });
                      }}>
                        <option value="">{t("Pilih Pixel")}</option>
                        {ctx.pixels.map((p) => <option key={p.pixel_id} value={p.pixel_id}>{p.name} ({p.pixel_id})</option>)}
                      </select>
                    ) : ctx.bc_pixels?.length ? (
                      // The owner BC has a Pixel this account can't use yet (BC admins only). Muat semula = a fresh read (the context is cached).
                      <div className="space-y-1.5">
                        {ctx.bc_pixels.map((p) => (
                          <p key={p.pixel_id} className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                            {t("Pixel BC '{name}' belum dikongsi ke akaun iklan ini — kongsi di Business Center › Aset › Pixel, kemudian muat semula.", { name: p.name })}
                          </p>
                        ))}
                        <button type="button" className="btn-ghost !py-1 text-xs" disabled={ctxRes.loading} onClick={() => setFresh((n) => n + 1)}>
                          <RefreshCw className={`h-3.5 w-3.5 ${ctxRes.loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}
                        </button>
                      </div>
                    ) : <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("Tiada Pixel. Cipta satu di TikTok Ads Manager dahulu.")}</p>}
                  </Field>
                  <Field label={t("Acara Penukaran")} req fid="g-event">
                    {!pixel ? (
                      <p className="input bg-slate-50 text-muted-fg">{t("Pilih Pixel dahulu.")}</p>
                    ) : (
                      <>
                        <select className="input" value={events.some((x) => x.key === v.adgroup.event) ? v.adgroup.event : ""} onChange={(e) => setG({ event: e.target.value })}>
                          {!events.some((x) => x.key === v.adgroup.event) && <option value="">{t("Pilih acara")}</option>}
                          {events.map((x) => <option key={x.key} value={x.key}>{x.label} ({x.key})</option>)}
                        </select>
                        {pxUnverified && <p className="mt-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t(PIXEL_NO_EVENTS)}</p>}
                      </>
                    )}
                  </Field>
                </div>
              )}
              {valueOffered && v.adgroup.pixel_id && (
                vboKey && vbo?.key === vboKey && !vbo.res && !vbo.err ? (
                  <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Menyemak kelayakan Nilai (ROAS)…")}</p>
                ) : vbo?.key === vboKey && vbo.err ? (
                  <p className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <span className="flex-1">{vbo.err}</span>
                    <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => loadVbo(vboKey)}>{t("Cuba lagi")}</button>
                  </p>
                ) : vboRes?.eligible ? (
                  <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900">{t("Pixel ini layak untuk Nilai (ROAS) — pilih dalam Matlamat Pengoptimuman untuk mengoptimumkan nilai pembelian.")}</p>
                ) : vboRes ? (
                  <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-muted-fg">
                    {goalReset && <strong className="block text-amber-900">{t("Matlamat ditukar semula ke Penukaran — Nilai (ROAS) tidak tersedia untuk pilihan ini.")}</strong>}
                    {vboRes.reason ? tx(vboRes.reason) : null}
                  </p>
                ) : null
              )}
              {v.objective === "APP" && (
                <Field label={t("Aplikasi")} req fid="g-app">
                  {ctx.apps.length ? (
                    <select className="input" value={v.adgroup.app_id} onChange={(e) => setG({ app_id: e.target.value, app_platform: ctx.apps.find((a) => a.app_id === e.target.value)?.platform ?? "" })}>
                      <option value="">{t("Pilih aplikasi")}</option>
                      {ctx.apps.map((a) => <option key={a.app_id} value={a.app_id}>{a.name} · {a.platform}</option>)}
                    </select>
                  ) : <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("Tiada aplikasi dalam akaun iklan ini. Tambah aplikasi di TikTok Ads Manager dahulu.")}</p>}
                </Field>
              )}
            </Card>

            <Card id="ag-bidding" title={t("Strategi Bida")}>
              {valueGoal ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={t("Strategi Bida")} req>
                      <Seg value={v.adgroup.deep_bid} onChange={(x) => setG({ deep_bid: x })}
                        options={VALUE_STRATEGIES.map((s) => ({ ...s, disabled: !!vboRes && !vboRes.strategies.includes(s.key) }))} />
                    </Field>
                    {v.adgroup.deep_bid === "VO_MIN_ROAS" && (
                      <Field label={t("Sasaran ROAS")} req fid="g-roas" hint={t("Contoh: 2 = jualan {c} 2 bagi setiap {c} 1 belanja. Julat 0.01–1000.", { c: cur })}>
                        <NumInput value={v.adgroup.roas_bid} onChange={(n) => setG({ roas_bid: n })} placeholder="2.00" label={t("Sasaran ROAS")} />
                      </Field>
                    )}
                  </div>
                  <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-ink">
                    {v.adgroup.deep_bid === "VO_MIN_ROAS"
                      ? t("ROAS Minimum: TikTok cuba kekalkan purata ROAS pada atau melebihi sasaran. Sasaran terlalu tinggi boleh menghentikan penghantaran. Perlukan Bajet Harian Dinamik.")
                      : t("Nilai Tertinggi: TikTok membelanjakan bajet sepenuhnya untuk mendapatkan nilai pembelian paling tinggi. Tiada sasaran ROAS diperlukan.")}
                  </p>
                </>
              ) : (
              <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("Strategi Bida")} req>
                  <Seg value={v.adgroup.bid} onChange={(x) => setG({ bid: x })} options={[{ key: "AUTO", label: "Bida Automatik" }, { key: "MANUAL", label: "Bida Manual" }]} />
                </Field>
                {v.adgroup.bid === "MANUAL" && (
                  <Field label={goal?.billing === "OCPM" ? t("Bida Penukaran") : t("Bida")} req fid="g-bid" hint={t("Mata wang ikut tetapan akaun iklan ({c})", { c: cur })}>
                    <NumInput value={v.adgroup.bid_price} onChange={(n) => setG({ bid_price: n })} placeholder="0.00" label={t("Bida")} />
                  </Field>
                )}
              </div>
              {!smart && (
                <Field label={t("Kadar Penghantaran")}>
                  <Seg value={v.adgroup.pacing} onChange={(x) => setG({ pacing: x })}
                    options={[{ key: "PACING_MODE_SMOOTH", label: "Standard" }, { key: "PACING_MODE_FAST", label: "Dipercepat", disabled: v.adgroup.bid === "AUTO" || cbo }]} />
                </Field>
              )}
              </>
              )}
            </Card>

            <Card id="ag-placement" title={t("Tetapan Penempatan")}>
              {forcedTikTok ? (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-ink">{t("Pilihan ini hanya ditayang di TikTok — penempatan ditetapkan kepada TikTok.")}</p>
              ) : (
                <>
                  <Seg value={v.adgroup.placement} onChange={(x) => setG({ placement: x })} options={[{ key: "AUTO", label: "Automatik" }, { key: "MANUAL", label: "Manual" }]} />
                  {v.adgroup.placement === "MANUAL" && (
                    <Field label={t("Penempatan Khusus")} req fid="g-place" hint={t("Tidak boleh diubah selepas dicipta.")}>
                      <Chips value={v.adgroup.placements} onChange={(x) => setG({ placements: x })}
                        options={PLACEMENTS.map((p) => ({ ...p, disabled: p.key === "PLACEMENT_TIKTOK" && v.adgroup.placements.includes(p.key) && !TIKTOK_OPTIONAL.includes(v.objective) }))} />
                    </Field>
                  )}
                </>
              )}
              {(searchOk(v) || (forcedTikTok && !smart && SEARCH_OBJ.includes(v.objective))) && (
                <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2">
                  <span className="text-xs text-ink">
                    <b>{t("Tunjuk dalam hasil carian TikTok")}</b> — {t("TikTok padankan iklan dengan carian orang secara automatik. Kata kunci tidak boleh dipilih di Malaysia.")}
                  </span>
                  <Switch on={v.adgroup.search !== false} onChange={(x) => setG({ search: x })} label={t("Tunjuk dalam hasil carian TikTok")} />
                </div>
              )}
            </Card>

            <Card id="ag-region" title={t("Wilayah Penghantaran")} right={
              <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setPicker("tpl-t")}><FileDown className="h-3.5 w-3.5" aria-hidden="true" />{t("Import Sasaran")}</button>
            }>
              <Field label={t("Wilayah")} req fid="g-region">
                <PickList placeholder={t("Cari negara")} value={v.adgroup.locations} onChange={(x) => setG({ locations: x })} max={50}
                  items={(regions?.rows ?? []).map((r) => ({ id: r.id, label: r.name }))} loading={!regions && !lookErr.regions}
                  error={lookErr.regions} retry={loadRegions} />
              </Field>
            </Card>

            <Card id="ag-audience" title={t("Sasaran Audiens")}>
              {smart && (
                <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2">
                  <span className="text-xs text-ink">
                    <b>{t("Sasaran automatik")}</b> — {t("TikTok cari audiens; hanya wilayah, bahasa, OS dan audiens dikecualikan digunakan.")}
                  </span>
                  <Switch on={v.adgroup.auto_targeting} onChange={(x) => setG({ auto_targeting: x })} label={t("Sasaran automatik")} />
                </div>
              )}
              <Field label={t("Bahasa")} hint={t("Biarkan kosong untuk semua bahasa.")}>
                <PickList placeholder={t("Cari bahasa")} value={v.adgroup.languages} onChange={(x) => setG({ languages: x })} max={30}
                  items={(langs ?? []).map((l) => ({ id: l.code, label: l.name, sub: l.code }))} loading={!langs && !lookErr.languages}
                  error={lookErr.languages} retry={() => loadPart("languages")} />
              </Field>
              <fieldset disabled={smart && v.adgroup.auto_targeting} className="space-y-3 disabled:opacity-50">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t("Jantina")}><Seg value={v.adgroup.gender} onChange={(x) => setG({ gender: x })} options={GENDERS} /></Field>
                  <Field label={t("Kuasa Belanja")}><Seg value={v.adgroup.spending_power} onChange={(x) => setG({ spending_power: x })} options={SPENDING_POWER} /></Field>
                </div>
                <Field label={t("Kumpulan Umur")} hint={t("Bawah 18 dikecualikan secara lalai.")}>
                  <Chips value={v.adgroup.ages} onChange={(x) => setG({ ages: x.length ? x : [...DEFAULT_AGES] })} options={AGE_GROUPS} />
                </Field>
                <Field label={t("Rangkaian")}>
                  <Chips value={v.adgroup.network} onChange={(x) => setG({ network: x })} options={NETWORKS} />
                </Field>
                <Field label={t("Julat Harga Peranti")} fid="g-price" hint={t("Tidak boleh digabung dengan sasaran model peranti.")}>
                  <div className="flex flex-wrap items-center gap-2">
                    <select className="input !w-auto" value={v.adgroup.price_min ?? ""} onChange={(e) => setG({ price_min: e.target.value === "" ? null : Number(e.target.value) })} aria-label={t("Minimum")}>
                      <option value="">{t("Tiada had")}</option>
                      {PRICE_MIN.map((p) => <option key={p} value={p}>${p}</option>)}
                    </select>
                    <span className="text-muted-fg">—</span>
                    <select className="input !w-auto" value={v.adgroup.price_max ?? ""} onChange={(e) => setG({ price_max: e.target.value === "" ? null : Number(e.target.value) })} aria-label={t("Maksimum")}>
                      <option value="">{t("Tiada had")}</option>
                      {PRICE_MAX.map((p) => <option key={p} value={p}>${p}</option>)}
                      <option value={PRICE_TOP}>$1000+</option>
                    </select>
                  </div>
                </Field>
              </fieldset>
              <Field label="OS" hint={v.objective === "APP" ? t("Ikut platform aplikasi yang dipilih.") : undefined}>
                <Seg value={v.adgroup.os} onChange={(x) => setG({ os: x })} disabled={v.objective === "APP"}
                  options={[{ key: "", label: "Semua" }, ...OSES]} />
              </Field>
            </Card>

            <Card id="ag-incl" fid="g-aud" title={t("Sertakan & Kecualikan Audiens")} hint={t("Audiens tersuai (DMP) akaun iklan ini.")}>
              {!ctx.audiences.length ? (
                <p className="text-xs text-muted-fg">{t("Tiada audiens tersuai dalam akaun iklan ini.")}</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {(["aud_include", "aud_exclude"] as const).map((k) => (
                    <Field key={k} label={k === "aud_include" ? t("Sertakan") : t("Kecualikan")}>
                      <fieldset disabled={k === "aud_include" && smart && v.adgroup.auto_targeting} className="max-h-48 overflow-y-auto rounded-xl border border-line disabled:opacity-50">
                        {ctx.audiences.map((a) => {
                          const on = v.adgroup[k].includes(a.id);
                          const other = (k === "aud_include" ? v.adgroup.aud_exclude : v.adgroup.aud_include).includes(a.id);
                          return (
                            <label key={a.id} className={`flex items-center gap-2 border-b border-line/60 px-3 py-1.5 text-xs last:border-0 ${other ? "opacity-40" : ""}`}>
                              <input type="checkbox" checked={on} disabled={other} onChange={() => setG({ [k]: on ? v.adgroup[k].filter((x) => x !== a.id) : [...v.adgroup[k], a.id] })} />
                              <span className="flex-1 text-ink">{a.name}</span>
                              {a.size != null && <span className="text-[11px] text-muted-fg">{a.size.toLocaleString()}</span>}
                            </label>
                          );
                        })}
                      </fieldset>
                    </Field>
                  ))}
                </div>
              )}
            </Card>

            <Card id="ag-interests" title={t("Minat & Tingkah Laku")}>
              <fieldset disabled={smart && v.adgroup.auto_targeting} className="disabled:opacity-50">
                <PickList placeholder={t("Cari minat")} value={v.adgroup.interests} onChange={(x) => setG({ interests: x })} max={100}
                  items={(ints ?? []).map((i) => ({ id: i.id, label: i.name, sub: i.parent ? ints?.find((p) => p.id === i.parent)?.name : undefined }))}
                  loading={!ints && !lookErr.interests} error={lookErr.interests} retry={() => loadPart("interests")} />
              </fieldset>
            </Card>

            <Card id="ag-budget" title={t("Bajet Ad Group")}>
              {cbo ? (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-ink">{t("Bajet diurus di peringkat kempen — tiada bajet ad group.")}</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t("Jenis Bajet")} req>
                    <select className="input" value={v.adgroup.budget_mode} onChange={(e) => setG({ budget_mode: e.target.value as WizValue["adgroup"]["budget_mode"] })}>
                      {AG_BUDGET_MODES.filter((m) => (smart ? m.key !== "BUDGET_MODE_DAY" : m.key !== "BUDGET_MODE_DYNAMIC_DAILY_BUDGET")).map((m) => <option key={m.key} value={m.key}>{t(m.label)}</option>)}
                    </select>
                  </Field>
                  <Field label={t("Jumlah Bajet")} req fid="g-budget" hint={t("Mata wang ikut tetapan akaun iklan ({c})", { c: cur })}>
                    <NumInput value={v.adgroup.budget} onChange={(n) => setG({ budget: n })} placeholder={String(AG_BUDGET_DEFAULT)} label={t("Jumlah Bajet")} />
                    {agLow && <p className="mt-1 text-xs font-semibold text-danger" role="alert">{tx(agLow)}</p>}
                  </Field>
                </div>
              )}
            </Card>

            <Card id="ag-schedule" title={t("Jadual & Waktu Tayangan")}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("Jenis Jadual")} fid="g-schedule" hint={lifeOn ? t("Bajet sepanjang hayat perlukan tarikh mula dan tamat.") : undefined}>
                  <Seg value={v.adgroup.schedule} onChange={(x) => setG({ schedule: x })}
                    options={[{ key: "SCHEDULE_FROM_NOW", label: "Penghantaran Berterusan", disabled: lifeOn }, { key: "SCHEDULE_START_END", label: "Tetapkan Tarikh Mula & Tamat" }]} />
                </Field>
                <Field label={t("Zon Masa")} hint={t("Ditukar automatik ke UTC+0 semasa dihantar.")}>
                  <select className="input" value={v.adgroup.tz} onChange={(e) => setG({ tz: e.target.value })}>
                    {WIZ_TIMEZONES.map((z) => <option key={z.key} value={z.key}>{z.label}</option>)}
                  </select>
                </Field>
                <Field label={t("Masa mula")} hint={t("Pilihan — kosong = mula sekarang (TikTok tetap perlukan masa mula).")}>
                  <input type="datetime-local" className="input" value={v.adgroup.start} onChange={(e) => setG({ start: e.target.value })} />
                </Field>
                {v.adgroup.schedule === "SCHEDULE_START_END" && (
                  <Field label={t("Masa tamat")} req fid="g-end">
                    <input type="datetime-local" className="input" value={v.adgroup.end} min={v.adgroup.start || undefined} onChange={(e) => setG({ end: e.target.value })} />
                  </Field>
                )}
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className={lab}>{t("Waktu Tayangan")}</span>
                <Switch on={v.adgroup.dayparting} onChange={(x) => setG({ dayparting: x })} label={t("Waktu Tayangan")} />
              </div>
              {v.adgroup.dayparting && (
                <div data-wf="g-hours" className={`scroll-mt-28 ${badMap.has("g-hours") ? badRing : ""}`}>
                  <Dayparting hours={v.adgroup.hours} onChange={(h) => setG({ hours: h })} />
                  <FieldErrors fid="g-hours" />
                </div>
              )}
            </Card>

            <Card id="ag-advanced" title={t("Tetapan Lanjutan")}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("Tetingkap Atribusi Klik")} hint={t("Tidak boleh diubah selepas dicipta.")}>
                  <select className="input" value={v.adgroup.click_window} onChange={(e) => setG({ click_window: e.target.value })}>
                    {CLICK_WINDOWS.map((w) => <option key={w.key} value={w.key}>{t(w.label)}</option>)}
                  </select>
                </Field>
                <Field label={t("Tetingkap Atribusi Tontonan")} hint={t("Tidak boleh diubah selepas dicipta.")}>
                  <select className="input" value={v.adgroup.view_window} onChange={(e) => setG({ view_window: e.target.value })}>
                    {VIEW_WINDOWS.map((w) => <option key={w.key} value={w.key}>{t(w.label)}</option>)}
                  </select>
                </Field>
              </div>
              <div className="space-y-2">
                <p className={lab}>{t("Kawalan Interaksi Iklan")}</p>
                {([["comments", "Benarkan komen", null], ["download", "Benarkan muat turun", "Tidak boleh diubah selepas dicipta."], ["share", "Benarkan kongsi", null]] as const).map(([k, l, h]) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <span className="text-xs text-ink">{t(l)}{h && <span className="ml-1 text-[11px] text-muted-fg">({t(h)})</span>}</span>
                    <Switch on={v.adgroup[k]} onChange={(x) => setG({ [k]: x })} label={t(l)} />
                  </div>
                ))}
              </div>
            </Card>
            <div className="flex justify-end">
              <button type="button" className="btn-ghost" onClick={() => setPicker("save-t")}><Save className="h-4 w-4" aria-hidden="true" />{t("Simpan Sasaran")}</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Step 4: ad creative ── */}
      {step === 3 && v && ctx && (
        <>
          {!smart && (
            <Card title={t("Mod Cipta")}>
              <div className="grid gap-2 sm:grid-cols-2">
                {([["STANDARD", "Iklan Standard", "Satu iklan bagi setiap siaran, video atau karusel"], ["ACO", "Kreatif Pintar (ACO)", "TikTok gabungkan video, teks dan CTA terbaik secara automatik"]] as const).map(([k, l, h]) => {
                  const off = k === "ACO" && !OBJ[v.objective].aco;
                  return (
                    <button key={k} type="button" disabled={off} onClick={() => changeMode(k)} aria-pressed={v.creative.mode === k}
                      className={`rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${v.creative.mode === k ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-line hover:bg-slate-50"}`}>
                      <span className="block font-bold text-ink">{t(l)}</span>
                      <span className="block text-xs text-muted-fg">{off ? t("Tidak tersedia untuk objektif ini.") : t(h)}</span>
                    </button>
                  );
                })}
              </div>
            </Card>
          )}

          <Card title={t("Identiti")} hint={v.creative.mode === "STANDARD" ? t("Identiti tersuai sudah dihentikan TikTok untuk iklan Standard.") : undefined}>
            <div className="grid gap-2 sm:grid-cols-3">
              {idModes.map((m) => (
                <button key={m.key} type="button" onClick={() => changeIdMode(m.key)} aria-pressed={v.creative.identity_mode === m.key}
                  className={`rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${v.creative.identity_mode === m.key ? "border-primary bg-primary/5 text-primary ring-1 ring-primary" : "border-line text-ink hover:bg-slate-50"}`}>
                  {t(m.label)}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[220px] flex-1">
                <Field label={t("Identiti")} req fid="k-ident">
                  {idents.length ? (
                    <select className="input" value={v.creative.identity_id} onChange={(e) => setK({ ...identFields(idents.find((i) => i.identity_id === e.target.value) ?? null), posts: [] })}>
                      {idents.map((i) => <option key={i.identity_id} value={i.identity_id}>{i.username ? `@${i.username}` : i.name}{i.username && i.name && i.name !== i.username ? ` · ${i.name}` : ""}</option>)}
                    </select>
                  ) : <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("Tiada identiti jenis ini dalam akaun iklan ini.")}</p>}
                </Field>
              </div>
              <button type="button" className="btn-ghost" disabled={ctxRes.loading} onClick={() => setFresh((n) => n + 1)}>
                <RefreshCw className={`h-4 w-4 ${ctxRes.loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}
              </button>
              {v.creative.identity_mode === "CUSTOMIZED_USER" && (
                <InfoTip label={t("Baharu")} text={t("Identiti tersuai baharu dicipta di TikTok Ads Manager buat masa ini, kemudian klik Muat semula.")} />
              )}
            </div>
            {ident && v.creative.identity_mode !== "CUSTOMIZED_USER" && !ident.can_pull && (
              <p className="text-[11px] text-amber-700">{t("Identiti ini tidak membenarkan siaran sedia ada digunakan (Spark).")}</p>
            )}
          </Card>

          {v.creative.identity_mode === "AUTH_CODE" ? (
            <Card title={t("Siaran TikTok")} fid="k-auth" hint={t("Masukkan ID siaran yang dibenarkan dengan kod kebenaran — satu ID setiap baris.")}>
              <textarea className="input min-h-[96px] font-mono text-xs" value={authShown}
                onChange={(e) => { setAuthText(e.target.value); setK({ auth_items: parseAuth(e.target.value).valid }); }}
                placeholder="7400000000000000000" aria-label={t("ID siaran")} aria-invalid={authBad.length > 0} />
              {authBad.length > 0 && <p className="text-xs font-semibold text-danger" role="alert">{t("ID siaran mesti nombor sahaja: {ids}", { ids: authBad.slice(0, 5).join(", ") })}</p>}
              <p className={`text-[11px] ${v.creative.auth_items.length > LIMITS.posts ? "font-semibold text-danger" : "text-muted-fg"}`}>{t("{n}/{m} siaran", { n: v.creative.auth_items.length, m: LIMITS.posts })}</p>
            </Card>
          ) : (
            <>
              {v.creative.identity_mode !== "CUSTOMIZED_USER" && (
                <Card title={t("Siaran TikTok")} fid="k-assets" hint={v.creative.mode === "ACO" ? t("Siaran digabung ke dalam satu iklan Kreatif Pintar.") : t("Setiap siaran menjadi satu iklan.")}
                  right={<button type="button" className="btn-ghost !py-1 text-xs" disabled={!ident} onClick={() => setPicker("posts")}><Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Pilih siaran")}</button>}>
                  {!v.creative.posts.length ? <p className="text-xs text-muted-fg">{t("Belum ada siaran dipilih.")}</p> : (
                    <ul className="grid gap-2 sm:grid-cols-2">
                      {v.creative.posts.map((p) => (
                        <li key={p.item_id} className="flex items-center gap-2 rounded-xl border border-line p-2">
                          <Poster src={p.poster} />
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 text-xs text-ink">{p.text || t("(tiada kapsyen)")}</span>
                            <span className="block font-mono text-[10px] text-muted-fg">{p.item_id}</span>
                          </span>
                          <button type="button" className="btn-ghost !p-1" onClick={() => setK({ posts: v.creative.posts.filter((x) => x.item_id !== p.item_id) })} aria-label={t("Buang")}><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              )}
              <Card title={t("Kreatif")} fid="k-assets" hint={t("Video dari akaun iklan atau Pustaka Video — kulit video dimuat naik automatik.")}
                right={<button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setPicker("videos")}><Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Pilih video")}</button>}>
                {!v.creative.videos.length ? <p className="text-xs text-muted-fg">{t("Belum ada video dipilih.")}</p> : (
                  <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {v.creative.videos.map((x) => (
                      <li key={x.video_id} className="relative rounded-xl border border-line p-1.5">
                        <Poster src={x.poster} wide />
                        <span className="mt-1 block truncate text-[11px] text-ink" title={x.name}>{x.name || x.video_id}</span>
                        {(x.video_id.startsWith(LIB_PH) || x.spec_note != null) && (
                          <span className="mt-0.5 flex flex-wrap gap-0.5">
                            {x.video_id.startsWith(LIB_PH) && <span className="chip bg-sky-100 !text-[10px] text-sky-800">{t("Akan dimuat naik")}</span>}
                            {x.spec_note != null && <span className="chip bg-red-100 !text-[10px] text-red-800" title={tx(x.spec_note) || undefined}>{t("Tidak patuh")}</span>}
                          </span>
                        )}
                        {x.spec_note && <span className="line-clamp-2 block text-[10px] text-red-700">{tx(x.spec_note)}</span>}
                        <button type="button" className="absolute right-2 top-2 rounded-full bg-white/90 p-0.5 shadow" onClick={() => setK({ videos: v.creative.videos.filter((y) => y.video_id !== x.video_id) })} aria-label={t("Buang")}><X className="h-3 w-3" aria-hidden="true" /></button>
                      </li>
                    ))}
                  </ul>
                )}
                {v.creative.videos.length > 0 && v.creative.identity_mode !== "CUSTOMIZED_USER" && (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-ink">{t("Siar juga ke profil TikTok")}</span>
                    <Switch on={v.creative.also_post} onChange={(x) => setK({ also_post: x })} label={t("Siar juga ke profil TikTok")} />
                  </div>
                )}
              </Card>
              {v.creative.mode === "STANDARD" && (
                <Card title={t("Karusel")} fid="k-carousel" hint={t("1–35 imej + satu muzik bagi setiap karusel.")} right={
                  <div className="flex gap-1">
                    <button type="button" className="btn-ghost !py-1 text-xs" disabled={v.creative.carousels.length >= LIMITS.carousels}
                      onClick={() => setK({ carousels: [...v.creative.carousels, { images: [], music_id: null, music_name: null }] })}>
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah karusel")}
                    </button>
                    <button type="button" className="btn-ghost !py-1 text-xs" disabled={v.creative.carousels.length >= LIMITS.carousels}
                      onClick={() => setPicker({ kind: "bulk", i: -1 })}>
                      <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah pukal")}
                    </button>
                  </div>
                }>
                  {!v.creative.carousels.length ? <p className="text-xs text-muted-fg">{t("Tiada karusel.")}</p> : v.creative.carousels.map((c, i) => (
                    <div key={i} className="rounded-xl border border-line p-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-ink">{t("Karusel {n}", { n: i + 1 })} · {c.images.length}/{LIMITS.carouselImages}</span>
                        <button type="button" className="btn-ghost !p-1" onClick={() => setK({ carousels: v.creative.carousels.filter((_, j) => j !== i) })} aria-label={t("Padam")}><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /></button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {c.images.map((im) => (
                          <span key={im.image_id} className="relative">
                            <Poster src={im.url} />
                            <button type="button" className="absolute -right-1 -top-1 rounded-full bg-white p-0.5 shadow" onClick={() => setCarousel(i, { images: c.images.filter((x) => x.image_id !== im.image_id) })} aria-label={t("Buang")}><X className="h-2.5 w-2.5" aria-hidden="true" /></button>
                          </span>
                        ))}
                        <button type="button" className="flex h-16 w-12 items-center justify-center rounded-md border border-dashed border-line text-muted-fg hover:bg-slate-50" onClick={() => setPicker({ kind: "images", i })} aria-label={t("Tambah imej")}>
                          <Plus className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                      <button type="button" className={`mt-2 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold ${c.music_id ? "bg-primary/10 text-primary" : "bg-amber-50 text-amber-800"}`} onClick={() => setPicker({ kind: "music", i })}>
                        <Music className="h-3.5 w-3.5" aria-hidden="true" />{c.music_name ?? t("Pilih muzik (wajib)")}
                      </button>
                    </div>
                  ))}
                </Card>
              )}
            </>
          )}

          <Card title={t("Kandungan Iklan")}>
            <Field label={t("Nama Iklan")} count={`${[...v.creative.ad_name].length}/${NAME_MAX}`}>
              <input className="input" value={v.creative.ad_name} maxLength={NAME_MAX} onChange={(e) => setK({ ad_name: e.target.value })} />
            </Field>
            <Field label={manyTexts ? t("Teks Iklan (1–5 baris)") : t("Teks Iklan")} fid="k-text" req={assetCount > v.creative.posts.length + v.creative.auth_items.length || v.creative.mode === "ACO"}
              hint={v.creative.posts.length && !manyTexts ? t("Iklan dari siaran TikTok guna kapsyen siaran itu.") : undefined}>
              <div className="space-y-1.5">
                {v.creative.texts.map((x, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <input className="input" value={x} onChange={(e) => setK({ texts: v.creative.texts.map((y, j) => (j === i ? e.target.value : y)) })} aria-label={t("Teks Iklan")} />
                    <span className={`w-12 shrink-0 text-right text-[11px] tabular-nums ${ttLen(x) > LIMITS.adText ? "text-danger" : "text-muted-fg"}`}>{ttLen(x)}/{LIMITS.adText}</span>
                    {manyTexts && v.creative.texts.length > 1 && (
                      <button type="button" className="btn-ghost !p-1" onClick={() => setK({ texts: v.creative.texts.filter((_, j) => j !== i) })} aria-label={t("Buang")}><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
                    )}
                  </div>
                ))}
                {manyTexts && v.creative.texts.length < LIMITS.acoTexts && (
                  <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setK({ texts: [...v.creative.texts, ""] })}><Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah teks")}</button>
                )}
              </div>
            </Field>
            {v.adgroup.landing !== "PROFILE" && (
              <Field label="CTA" req fid="k-cta" hint={v.creative.mode === "ACO" ? t("Sehingga {n} CTA.", { n: LIMITS.acoCtas }) : undefined}>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" aria-pressed={v.creative.dynamic_cta} disabled={smart}
                    onClick={() => setK({ dynamic_cta: !v.creative.dynamic_cta })}
                    className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold ${v.creative.dynamic_cta ? "border-primary bg-primary text-primary-fg" : "border-line bg-white text-ink hover:bg-slate-50"} disabled:cursor-not-allowed`}>
                    <Sparkles className="h-3 w-3" aria-hidden="true" />{t("CTA Dinamik")}
                  </button>
                  {!v.creative.dynamic_cta && (
                    <Chips value={v.creative.ctas} onChange={(x) => setK({ ctas: x })} options={WIZ_CTAS} max={v.creative.mode === "ACO" ? LIMITS.acoCtas : 1} />
                  )}
                </div>
                {v.creative.dynamic_cta && <p className="text-[11px] text-muted-fg">{t("TikTok pilih CTA terbaik bagi setiap penonton.")}</p>}
              </Field>
            )}
            {v.creative.mode === "ACO" && (() => {
              const a = v.creative.videos.length + v.creative.posts.length + v.creative.auth_items.length;
              const x = Math.max(1, v.creative.texts.filter((y) => y.trim()).length);
              const c = v.creative.dynamic_cta || v.adgroup.landing === "PROFILE" ? 1 : Math.max(1, v.creative.ctas.length);
              const n = a * x * c;
              return a > 0 ? (
                <div className={`rounded-lg px-3 py-2 text-xs ${n > 10 ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-ink"}`} aria-live="polite">
                  <p className="font-semibold tabular-nums">{t("Kombinasi: {a} aset × {x} teks × {c} CTA = {n}", { a, x, c, n })}</p>
                  {n > 10 && <p className="mt-0.5">{t("Lebih 10 kombinasi — pertimbang kurangkan CTA atau guna CTA Dinamik supaya TikTok cepat jumpa gabungan terbaik.")}</p>}
                </div>
              ) : null;
            })()}
            {v.adgroup.landing === "WEBSITE" && (
              <Field label={t("URL Laman Web")} req fid="k-url">
                <input className="input" type="url" value={v.creative.landing_url} onChange={(e) => setK({ landing_url: e.target.value })} placeholder="https://" />
              </Field>
            )}
            {(v.adgroup.landing === "INSTANT_PAGE" || v.adgroup.landing === "INSTANT_FORM") && (
              <Field label={v.adgroup.landing === "INSTANT_FORM" ? "Instant Form" : "Instant Page"} req fid="k-page">
                {pages.length ? (
                  <select className="input" value={v.creative.page_id} onChange={(e) => setK({ page_id: e.target.value })}>
                    <option value="">{t("Pilih")}</option>
                    {pages.map((p) => <option key={p.page_id} value={p.page_id}>{p.name} ({p.page_id})</option>)}
                  </select>
                ) : <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("Tiada Instant Page diterbitkan. Cipta dan terbitkan satu di TikTok Ads Manager dahulu.")}</p>}
              </Field>
            )}
            <Field label={t("Nama Paparan")} fid="k-display" count={`${[...v.creative.display_name].length}/${LIMITS.displayNameEn}`} hint={t("1–40 aksara Inggeris atau 1–20 aksara CJK.")}>
              <input className="input" value={v.creative.display_name} maxLength={LIMITS.displayNameEn} onChange={(e) => setK({ display_name: e.target.value })} />
            </Field>
          </Card>
        </>
      )}

      {/* ── Step 5: confirm ── */}
      {batch && step === 4 && v && ctx && (
        <BatchAccountsStep v={v} primary={adv} accounts={data.accounts} sel={bsel} setSel={setBsel} match={bmatch} setMatch={setBmatch} />
      )}
      {batch && step === 5 && v && ctx && (
        <BatchConfirm v={v} sel={bsel} cleanup={v.cleanup} setCleanup={(b) => setTop({ cleanup: b })} onBack={() => go(4)}
          onDone={setBdone} onAgain={again} onSaveTemplate={() => setPicker("save-full")}
          regionName={(id) => regions?.rows.find((r) => r.id === id)?.name ?? id} />
      )}
      {step === 4 && !batch && v && ctx && (
        done ? (
          <Card title={done.reused ? t("Tugasan ini sudah dihantar") : t("Tugasan dicipta")}
            hint={done.mode === "live" && !done.demo ? t("Dihantar ke TikTok.") : t("Mod ujian — direkod dalam log sahaja, tiada apa dihantar ke TikTok.")}>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {done.items.map((i) => (
                <li key={i.seq} className="flex items-start gap-2 px-3 py-2 text-xs">
                  {i.status === "success" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                    : i.status === "failed" ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                      : i.status === "pending" || i.status === "processing" ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-muted-fg" aria-hidden="true" />
                        : <span className="mt-0.5 h-4 w-4 shrink-0 rounded-full bg-slate-200" aria-hidden="true" />}
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-ink">{i.object_name ?? i.object_type}</span>
                    <span className="block text-muted-fg">{[t(OBJ_LABEL[i.object_type] ?? i.object_type), i.result?.id ?? i.object_id, i.error].filter(Boolean).join(" · ")}</span>
                  </span>
                </li>
              ))}
            </ul>
            {done.items.some((i) => i.result?.step === "cleanup" && i.result?.status === "ok") && (
              <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
                <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Kempen dipadam semula kerana langkah seterusnya gagal — tiada belanja.")}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn" onClick={() => setJobOpen(done.job_id)}>{t("Buka tugasan")}</button>
              <button type="button" className="btn-ghost" onClick={again}><Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta lagi")}</button>
              <button type="button" className="btn-ghost" onClick={() => setPicker("save-full")}><Save className="h-4 w-4" aria-hidden="true" />{t("Simpan sebagai templat")}</button>
            </div>
          </Card>
        ) : (
          <>
            <Card title={t("Ringkasan")}>
              <dl className="grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
                {([
                  ["Akaun iklan", account ? acctLabel(account) : adv],
                  ["Jenis Iklan", smart ? "Smart+" : "Manual"],
                  ["Objektif", t(OBJ[v.objective].label)],
                  ["Nama Kempen", v.campaign.name],
                  ["Bajet", cbo ? `${v.campaign.budget != null ? money(cur, v.campaign.budget) : "—"} · ${t("kempen")}` : `${v.adgroup.budget != null ? money(cur, v.adgroup.budget) : "—"} · ${t("ad group")}`],
                  ["Nama Ad Group", v.adgroup.name],
                  ["Matlamat Pengoptimuman", goal ? `${t(goal.label)} (${goal.goal})` : "—"],
                  ...(valueGoal ? [["Strategi Bida", v.adgroup.deep_bid === "VO_MIN_ROAS"
                    ? `${t("ROAS Minimum")} · ${t("Sasaran ROAS")} ${v.adgroup.roas_bid ?? "—"}` : t("Nilai Tertinggi")]] : []),
                  ["Wilayah", v.adgroup.locations.map((id) => regions?.rows.find((r) => r.id === id)?.name ?? id).join(", ")],
                  ["Identiti", v.creative.identity_name || v.creative.identity_id],
                  ["Kreatif", t("{p} siaran · {v} video · {c} karusel", { p: v.creative.posts.length + v.creative.auth_items.length, v: v.creative.videos.length, c: v.creative.carousels.length })],
                  ["Selepas dicipta", v.campaign.enable ? t("Dihidupkan") : t("Kekal dihentikan sementara")],
                ] as [string, string][]).map(([k, x]) => (
                  <div key={k} className="flex justify-between gap-3 border-b border-line/60 pb-1.5">
                    <dt className="text-muted-fg">{t(k)}</dt><dd className="text-right font-semibold text-ink">{x}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            {pvBusy && <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Menyemak dengan TikTok…")}</p>}
            {pvErr && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger" role="alert">
                <XCircle className="h-4 w-4" aria-hidden="true" /><span className="flex-1">{pvErr}</span>
                <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => preview(v)}>{t("Semak semula")}</button>
              </div>
            )}
            {pv && (
              <>
                <ModeBanner mode={pv.gate.mode} demo={pv.gate.demo} inline />
                <AccessNote access={pv.access} />
                <Card title={t("Amaran")}>
                  <ul className="space-y-1.5 text-xs text-ink">
                    {pv.warnings.map((w) => <li key={w} className="flex gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />{w}</li>)}
                  </ul>
                </Card>
                <section className="glass rounded-2xl p-4">
                  <button type="button" className="flex w-full items-center justify-between text-left" onClick={() => setShowReq((x) => !x)} aria-expanded={showReq}>
                    <span className="font-bold text-ink">{t("Permintaan tepat ke TikTok ({n})", { n: pv.requests.length })}</span>
                    <ChevronDown className={`h-4 w-4 transition ${showReq ? "rotate-180" : ""}`} aria-hidden="true" />
                  </button>
                  {showReq && (
                    <div className="mt-3 space-y-2">
                      {pv.requests.map((r) => (
                        <div key={r.step} className="rounded-xl border border-line">
                          <p className="border-b border-line bg-slate-50 px-3 py-1.5 text-xs"><b>{r.name}</b> · <span className="font-mono">POST {r.path}</span></p>
                          {r.note && <p className="px-3 pt-1.5 text-[11px] text-muted-fg">{r.note}</p>}
                          <pre className="max-h-64 overflow-auto px-3 py-2 text-[11px] leading-snug text-ink">{JSON.stringify(r.body, null, 2)}</pre>
                        </div>
                      ))}
                      <p className="text-[11px] text-muted-fg">{t("ID kempen, ad group, CTA dan kulit video baharu diisi semasa setiap langkah dijalankan.")}</p>
                    </div>
                  )}
                </section>
                <label className="flex items-start gap-2 rounded-xl border border-line bg-white px-3 py-2 text-xs text-ink">
                  <input type="checkbox" className="mt-0.5" checked={v.cleanup} onChange={(e) => setTop({ cleanup: e.target.checked })} />
                  <span>{t("Padam kempen jika ad group atau iklan gagal")}<span className="block text-[11px] text-muted-fg">{t("Mod sebenar sahaja. Tanpa ini, kempen yang separuh siap kekal dihentikan sementara — tiada belanja.")}</span></span>
                </label>
                {!pv.gate.allowed && <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{gateText(pv.gate.reasonKey, pv.gate.reason)}</p>}
                {err && <p className="rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">{err}</p>}
              </>
            )}
          </>
        )
      )}

      {/* ── Footer ── */}
      {v && ctx && !done && !(batch && step === LAST) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <button type="button" className="btn-ghost" disabled={step === 0 || busy} onClick={() => go(step - 1)}><ChevronLeft className="h-4 w-4" aria-hidden="true" />{t("Sebelumnya")}</button>
          {step < LAST ? (
            <button type="button" className="btn" disabled={ctxRes.loading} onClick={() => go(step + 1)}>{t("Seterusnya")}<ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
          ) : (
            <button type="button" className="btn" disabled={!pv || busy || pvBusy || !pv.gate.allowed || pv.access?.decision === "deny"} onClick={submit}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{commitText(pv?.access, t("Hantar"), t)}
            </button>
          )}
        </div>
      )}

      {/* ── Dialogs ── */}
      {picker === "posts" && v && ident && (
        <PostPicker adv={adv} ident={ident} max={LIMITS.posts} initial={v.creative.posts} onDone={(p) => setK({ posts: p })} onClose={() => setPicker("")} />
      )}
      {picker === "videos" && v && (
        <VideoPicker adv={adv} max={v.creative.mode === "ACO" ? LIMITS.acoAssets : LIMITS.videos} initial={v.creative.videos} onDone={(x) => setK({ videos: x })} onClose={() => setPicker("")} />
      )}
      {typeof picker === "object" && picker.kind === "images" && v && (
        <ImagePicker adv={adv} max={LIMITS.carouselImages} initial={v.creative.carousels[picker.i]?.images ?? []}
          onDone={(x) => setCarousel(picker.i, { images: x })} onClose={() => setPicker("")} />
      )}
      {typeof picker === "object" && picker.kind === "bulk" && v && (
        <ImagePicker adv={adv} max={LIMITS.bulkImages} initial={[]} onClose={() => setPicker("")}
          onDone={(x) => {
            const chunks: WizCarousel[] = [];
            for (let i = 0; i < x.length; i += LIMITS.carouselImages) chunks.push({ images: x.slice(i, i + LIMITS.carouselImages), music_id: null, music_name: null });
            setK({ carousels: [...v.creative.carousels, ...chunks].slice(0, LIMITS.carousels) });
          }} />
      )}
      {typeof picker === "object" && picker.kind === "music" && v && (
        <MusicPicker adv={adv} onClose={() => setPicker("")} onPick={(m) => setCarousel(picker.i, { music_id: m.music_id, music_name: m.name })} />
      )}
      {(picker === "tpl" || picker === "tpl-t") && <TemplatesModal kind={picker === "tpl" ? "full" : "targeting"} onLoad={loadTemplate} onClose={() => setPicker("")} />}
      {picker === "save-t" && <SaveTemplate kind="targeting" payload={targetingPayload()} onClose={() => setPicker("")} />}
      {picker === "save-full" && <SaveTemplate kind="full" payload={fullPayload()} onClose={() => setPicker("")} />}
      {jobOpen != null && <JobDrawer id={jobOpen} onClose={() => setJobOpen(null)} autoRun />}
    </div>
    </BadFields.Provider>
  );
}
