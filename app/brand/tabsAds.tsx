"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowRight, CalendarClock, CalendarDays, CheckCircle2, ChevronDown, FlaskConical, History, Loader2, Lock, Pause, Pencil, Play, Plug, Plus,
  RefreshCw, Search, ShieldAlert, ShieldCheck, SlidersHorizontal, Trash2, Wallet, X, XCircle, Zap,
  Circle, EyeOff, Hourglass, Lightbulb, Sparkles, Stethoscope, Info, HelpCircle, Download,
} from "lucide-react";
import Link from "next/link";
import { fmtRM, fmtNum } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { GmvAccount, GmvCampaign, GmvPayload, Metric } from "@/lib/adsControl";
import { MY_FEES, aovOf, breakEvenRoi, estProfit, type Margin } from "@/lib/margin";
import type { SelfChange } from "@/lib/adsSelfChange";
import { CTA_LABEL } from "@/lib/adsCtas";
import { Beginner, ErrorBox, Loading, Note, fmtRoas, useJson, useEscClose } from "./kit";
import { Help } from "./help";
import { AdsBalanceChips, ReconnectAdsButton, daysText, daysTone, money, tickAllFirst } from "./shellBits";
import { advise, fmtMyt, isLearning, lowSpend, noLive7, safeRoi, type Advice } from "./beginner";
import type { DiagFix, DiagKey, DiagResult, DiagRow } from "@/lib/adsDiagnose";
import { alertDialog, confirmDialog } from "@/lib/swal";
import { CampaignDetail, roasTone, type SessionPick } from "./gmvDetail";
import { CreateWizard } from "./gmvCreate";
import { AccessNote, ProposalsPanel, ProposedNote, commitText, useAdsRole, useGateText, type AccessInfo } from "./adsAccessUi";
import { lostReasons, protectionHint, protectionImpact, type ProtCounts, type ProtStatus } from "@/lib/roiProtectionRules";
import { AUDIT_ACTION, AUDIT_GROUPS, AUDIT_RETENTION_NOTE, AUDIT_STATUS } from "@/lib/auditLabels";

/**
 * "Run Iklan GMV": GMV Max campaigns of the brand's ad accounts, with human-click actions
 * (pause / enable, budget & ROI target, auto budget, rename, delete). Every action is
 * preview → confirm (before → after, warnings, the exact TikTok request) → commit through
 * lib/adsWrite.ts, which in dry_run only writes the audit log. No automation here.
 */

/** now + 2h in the ad account timezone, rounded up to 15 min, as datetime-local "YYYY-MM-DDTHH:mm". */
function plus2hLocal(tz?: string): string {
  const q = 15 * 60_000;
  const at = new Date(Math.ceil((Date.now() + 2 * 3600_000) / q) * q);
  const fmt = (zone: string) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  let p: Record<string, string>;
  try { p = fmt(tz || "Asia/Kuala_Lumpur"); } catch { p = fmt("Asia/Kuala_Lumpur"); }
  return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute;
}

export type Action = "status" | "delete" | "budget_roi" | "rename" | "end_time" | "auto_budget" | "promotion_days" | "creative" | "affiliate_posts" | "accelerate_testing" | "session_create" | "session_update" | "session_delete";
type PromoDays = {
  is_enabled: boolean; auto_schedule_enabled: boolean; custom: { start: string; end: string }[];
  roas_bid_multiplier: number | null; budget_increase_percentage: number | null; increase_limit: number | null;
};
export type CreativePick = { item_id: string; title: string | null; op: "REMOVE" | "ADD" };
type Gate = GmvPayload["gate"];

const roi1 = (n: number | null | undefined) => (n == null ? "—" : String(Math.round(Number(n) * 100) / 100));

/** The brand's margin (Profile) — set: break-even ROI + estimated profit show; unset / marketer: hidden. */
export const MarginCtx = createContext<Margin | null>(null);
/** Break-even ROI from the campaign's 7-day order value, and its 7-day estimated profit. */
function campMargin(m: Margin, c: GmvCampaign) {
  const be = breakEvenRoi(m, aovOf(c.d7.gmv, c.orders_d7));
  const target = c.bid_type === "NO_BID" ? null : c.roas_bid;
  const has7 = c.d7.spend > 0 || c.d7.gmv > 0;
  return {
    be,
    /** The ROI target is below break-even (or nothing breaks even): each ad sale is expected to lose money. */
    under: target != null && (be == null || target < be),
    profit: has7 ? estProfit(m, c.d7.gmv, c.orders_d7, c.d7.spend) : null,
  };
}
/** A typed ROI target vs break-even, for the Bajet & ROI form and its review step. */
function BelowBreakEven({ m, c, roi }: { m: Margin; c: GmvCampaign; roi: number }) {
  const t = useT();
  const be = breakEvenRoi(m, aovOf(c.d7.gmv, c.orders_d7));
  if (be != null && roi >= be) return null;
  return (
    <p className="flex items-start gap-2 rounded-lg border-2 border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {be == null
        ? t("Margin {m}% tidak cukup untuk tampung yuran TikTok — tiada ROI yang pulang modal (anggaran).", { m: m.margin_pct })
        : t("ROI {v} bawah pulang modal ≈ {b} — setiap jualan iklan dijangka rugi (anggaran, margin {m}%).", { v: roi1(roi), b: roi1(be), m: m.margin_pct })}
    </p>
  );
}

function statusLabel(s: string, t: TFn) {
  if (s === "ENABLE") return t("Aktif");
  if (s === "DISABLE") return t("Berhenti");
  if (s === "DELETE") return t("Dipadam");
  return s || "—";
}
export function StatusChip({ s }: { s: string }) {
  const t = useT();
  const tone = s === "ENABLE" ? "bg-emerald-100 text-emerald-800" : s === "DELETE" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700";
  return <span className={`chip ${tone}`}>{statusLabel(s, t)}</span>;
}
export function TypeChip({ type }: { type: "LIVE" | "PRODUCT" }) {
  return <span className={`chip ${type === "LIVE" ? "bg-rose-100 text-rose-800" : "bg-sky-100 text-sky-800"}`}>{type === "LIVE" ? "LIVE" : "Product"}</span>;
}

/* ── Banners ────────────────────────────────────────────────────── */

type BannerGate = { allowed: boolean; reason?: string | null; reasonKey?: string | null; blockers?: { key: string; reason: string }[] };
const SAMBUNGAN_KEYS = ["no_conn", "no_account", "scope", "toggle"];

/**
 * One compact line. On a page (default) a demo brand shows nothing here: the shell's single
 * "DEMO · Mod ujian" line already says it. `inline` (a confirm step / dialog) always shows it.
 * `gate`: a live brand whose page is locked for a brand-side reason (reconnect, switch, kill…) does
 * not get "Mod sebenar" above disabled buttons — `quiet` pages (they show GateCard) show nothing,
 * the others a short lock line with the reason. "not_open" (one action untested) keeps the banner.
 */
export function ModeBanner({ mode, demo, inline, gate, quiet }: { mode: string; demo: boolean; inline?: boolean; gate?: BannerGate | null; quiet?: boolean }) {
  const t = useT();
  const gateText = useGateText();
  const marketer = useAdsRole() === "marketer";
  if (demo && !inline) return null;
  const block = !inline && mode === "live" && !demo && gate && !gate.allowed
    ? (gate.blockers ?? []).find((b) => b.key !== "not_open")
      ?? (gate.reasonKey && gate.reasonKey !== "not_open" ? { key: gate.reasonKey, reason: gate.reason ?? "" } : null)
    : null;
  if (block && quiet) return null;
  if (block)
    return (
      <div className="flex flex-wrap items-start gap-2 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-800">
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <p className="min-w-0 flex-1"><b>{t("Kawalan iklan dikunci")}</b> — {gateText(block.key, block.reason)}</p>
        {!marketer && SAMBUNGAN_KEYS.includes(block.key) && (
          <a href="/brand?tab=sambungan" className="btn !min-h-0 !px-3 !py-1 text-xs">{t("Buka Sambungan")}</a>
        )}
      </div>
    );
  // Real brand, server live: no mode line (owner, 28 Dec — "remove mod ujian"); only a lock is said.
  if (mode === "live" && !demo) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
      <FlaskConical className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <p>
        <b>{t("Mod ujian — tiada perubahan dihantar ke TikTok")}</b>.{" "}
        {demo
          ? t("Brand demo: tindakan hanya direkod dalam log.")
          : t("Tindakan disemak dan direkod dalam log seperti sebenar, tetapi tidak dihantar.")}
      </p>
    </div>
  );
}

/** The gate minus "no ad account matched" — for pages whose own empty state already sends the brand to Sambungan. */
export function withoutNoAccount(gate: Gate): Gate {
  const blockers = (gate.blockers ?? []).filter((b) => b.key !== "no_account");
  if (blockers.length === (gate.blockers ?? []).length) return gate;
  if (!blockers.length) return { ...gate, allowed: true, reason: null, reasonKey: null, blockers };
  return { ...gate, reason: blockers[0].reason, reasonKey: blockers[0].key, blockers };
}

export function GateCard({ gate, goTab }: { gate: Gate; goTab: (k: string) => void }) {
  const t = useT();
  const gateText = useGateText();
  const marketer = useAdsRole() === "marketer";
  if (gate.allowed) return null;
  const steps = gate.blockers?.length ? gate.blockers : [{ key: gate.reasonKey ?? "", reason: gate.reason ?? "" }];
  const many = steps.length > 1;
  return (
    <div className="glass space-y-3 rounded-2xl p-4">
      <p className="flex items-center gap-2 font-semibold text-ink">
        <Lock className={`h-5 w-5 shrink-0 ${gate.reasonKey === "kill" ? "text-red-600" : "text-amber-600"}`} aria-hidden="true" />
        {gate.reasonKey === "scope" ? t("Kawalan iklan dikunci") : t("Kawalan iklan belum boleh digunakan")}
      </p>
      {many && <p className="text-sm text-muted-fg">{t("Selesaikan {n} langkah ini:", { n: steps.length })}</p>}
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.key} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white/60 px-3 py-2">
            <span className="min-w-0 flex-1 text-sm text-ink">{many && <b>{i + 1}. </b>}{gateText(s.key, s.reason)}</span>
            {marketer ? null : s.key === "scope" && <ReconnectAdsButton className="btn !py-1.5 text-xs" />}
            {!marketer && s.key === "no_conn" && (
              <button type="button" className="btn !py-1.5 text-xs" onClick={() => goTab("sambungan")}>
                <Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}
              </button>
            )}
            {!marketer && s.key === "toggle" && (
              <button type="button" className="btn !py-1.5 text-xs" onClick={() => goTab("sambungan")}>
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}
              </button>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

/* ── Account header ─────────────────────────────────────────────── */

export function AccountHeader({ a, count }: { a: GmvAccount; count: number }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="pv break-words text-base font-extrabold text-ink">{a.advertiser_name}</p>
        <p className="text-xs text-muted-fg">
          <span className="pv">{a.store_name}</span> · ID {a.advertiser_id} · {t("{n} kempen", { n: count })}
        </p>
        <p className="mt-1.5 flex items-start gap-1.5 text-xs">
          {a.exclusive_self ? (
            <><ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
              <span className="text-emerald-800">{t("Kebenaran eksklusif GMV Max kedai ini: akaun ini")}</span></>
          ) : a.exclusive ? (
            <><ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
              <span className="text-amber-900">
                {t("Kebenaran eksklusif GMV Max kedai ini dipegang oleh")} <b className="pv">{a.exclusive.advertiser_name || a.exclusive.advertiser_id}</b>
              </span></>
          ) : (
            <><ShieldAlert className="h-3.5 w-3.5 shrink-0 text-muted-fg" aria-hidden="true" />
              <span className="text-muted-fg">{t("Status kebenaran eksklusif belum diketahui")}</span></>
          )}
        </p>
      </div>
      <div className="sm:text-right">
        <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-fg sm:justify-end">
          <Wallet className="h-3.5 w-3.5" aria-hidden="true" />{t("Baki akaun")}
        </p>
        <p className="text-lg font-extrabold tabular-nums text-ink" title={a.info_error ?? undefined}>{money(a.balance, a.currency)}</p>
        {a.currency !== "MYR" && a.balance_rm != null && <p className="text-xs text-muted-fg">≈ {fmtRM(a.balance_rm)}</p>}
        {a.balance == null ? (
          <p className="mt-1 max-w-xs text-xs text-muted-fg">{t("Baki tidak dapat dibaca — sambung semula akaun iklan untuk melihatnya.")}</p>
        ) : a.balance_note === "zero_spending" ? (
          <p className="mt-1 max-w-xs text-xs text-muted-fg">{t("TikTok laporkan baki 0 tetapi akaun ini masih berbelanja — dana mungkin dari kredit atau Business Center. Semak baki di TikTok Ads Manager.")}</p>
        ) : (
          <span className={`chip mt-1 ${daysTone(a.days_left)}`}>{daysText(a.days_left, t)}</span>
        )}
        <p className="mt-0.5 text-xs text-muted-fg">{t("purata belanja 7 hari {v}/hari", { v: fmtRM(a.avg7_rm) })}</p>
      </div>
    </div>
  );
}

/* ── Campaign row ───────────────────────────────────────────────── */

function MetricCell({ label, m }: { label: string; m: Metric }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{label}</p>
      <p className="tabular-nums text-ink">Spend {fmtRM(m.spend)}</p>
      <p className="tabular-nums text-ink">GMV {fmtRM(m.gmv)}</p>
      <p className="tabular-nums text-muted-fg">ROAS {fmtRoas(m.roas)}</p>
    </div>
  );
}

/** Today's TikTok ROI protection, as a chip (details in the campaign panel). */
function ProtectionChip({ p }: { p: ProtStatus | null }) {
  const t = useT();
  if (!p || p.state === "paused") return null;
  const test = p.rehearsal && p.state === "lost" ? ` (${t("ujian")})` : "";
  if (p.state === "active")
    return <span className="chip bg-emerald-100 text-emerald-800" title="ROI protection"><ShieldCheck className="h-3 w-3" aria-hidden="true" />{t("Perlindungan ROI aktif")}</span>;
  if (p.state === "lost")
    return <span className="chip bg-red-100 text-red-800" title="ROI protection"><ShieldAlert className="h-3 w-3" aria-hidden="true" />{t("Perlindungan ROI hilang hari ini")}{test}</span>;
  return <span className="chip bg-slate-100 text-slate-700" title="ROI protection">{t("Tiada perlindungan ROI")}</span>;
}

export function actionLabel(a: string, t: TFn) {
  return AUDIT_ACTION[a] ? t(AUDIT_ACTION[a]) : a;
}

export function CampaignRow({ c, account, can, reloadKey, onAction, onCreative, onSession }: {
  c: GmvCampaign; account: GmvAccount | undefined; can: boolean; reloadKey: number;
  onAction: (c: GmvCampaign, a: Action, prefill?: Prefill) => void; onCreative: (c: GmvCampaign, item: CreativePick) => void;
  onSession: (c: GmvCampaign, p: SessionPick) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const live = c.status === "ENABLE";
  const target = c.bid_type === "NO_BID" ? null : c.roas_bid;
  const margin = useContext(MarginCtx);
  const { beginner } = useContext(Beginner);
  const [adv, setAdv] = useState(false);
  const [tips, setTips] = useState(false);
  const [diag, setDiag] = useState(false);
  const low = lowSpend(c, Date.now());
  const mg = margin ? campMargin(margin, c) : null;
  const btn = "btn-ghost !px-2.5 !py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";
  const off = !can || c.status === "DELETE";
  const learning = isLearning(c, Date.now());
  // Everything past on/off + budget & ROI: inline in the expert layout, behind "Tetapan lanjutan" in beginner mode.
  const advanced = (
    <>
      <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "auto_budget")}>
        <Zap className="h-3.5 w-3.5" aria-hidden="true" />{t("Auto bajet")}
      </button>
      {c.bid_type !== "NO_BID" && (
        <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "promotion_days")}>
          <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />{t("Hari promosi")}
        </button>
      )}
      {c.type === "PRODUCT" && (
        <>
          <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "affiliate_posts")}>
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />{t("Video affiliate")}
          </button>
          <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "accelerate_testing")}>
            <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />{t("Uji video baru")}
          </button>
        </>
      )}
      <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "rename")}>
        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Nama")}
      </button>
      <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "end_time")}>
        <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />{t("Masa tamat")}
      </button>
      <button type="button" className={`${btn} !text-red-700`} disabled={off} onClick={() => onAction(c, "delete")}>
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Padam")}
      </button>
      <button type="button" className="btn !px-2.5 !py-1.5 text-xs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
        {c.type === "PRODUCT" ? t("Butiran & video") : t("Butiran & LIVE")}
      </button>
    </>
  );
  return (
    <div className="rounded-xl border border-line bg-white/60 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-64">
          <p className="pv break-words font-semibold text-ink">{c.name}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
            <TypeChip type={c.type} /><StatusChip s={c.status} />
            <ProtectionChip p={c.protection} />
            {c.protection && c.protection.state !== "paused" && <Help k="roi_protection" />}
            {learning && (
              <span className="chip inline-flex items-center gap-1 bg-sky-100 text-sky-900">
                <Hourglass className="h-3 w-3" aria-hidden="true" />
                {t("Fasa belajar — elak ubah sehingga {d} MYT", { d: fmtMyt(c.learn_until!) })}
                <Help k="learning" />
              </span>
            )}
            {c.roi_changes_today > 0 && (
              <span className="chip bg-amber-100 text-amber-900">{t("ROI diubah {n}× hari ini", { n: c.roi_changes_today })}</span>
            )}
            <span>ID {c.campaign_id}</span>
            {c.tt_account_name && <span className="pv">· @{c.tt_account_name}</span>}
          </p>
          {noLive7(c) && <p className="mt-0.5 text-xs text-muted-fg">{t("Tiada LIVE dalam 7 hari — iklan LIVE hanya spend semasa LIVE")}</p>}
          <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm tabular-nums">
            <span><b className="text-ink">{fmtRM(c.today.spend)}</b> <span className="text-xs text-muted-fg">{t("belanja hari ini")}</span></span>
            <span>
              <span className="text-xs text-muted-fg">{t("ROAS 7 hari")}</span> <Help k="roas" /> <b className={roasTone(c.d7.roas, target)}>{fmtRoas(c.d7.roas)}</b>
              {target != null && <span className="text-xs text-muted-fg"> / {t("target")} {roi1(target)}</span>}
            </span>
            {mg?.profit != null && (
              <span>
                <b className={mg.profit >= 0 ? "text-emerald-700" : "text-red-700"}>{mg.profit < 0 ? `-${fmtRM(-mg.profit)}` : fmtRM(mg.profit)}</b>{" "}
                <span className="text-xs text-muted-fg">{t("untung anggaran 7 hari")}</span>
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "status")}>
            {live ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
            {live ? t("Henti sementara") : t("Aktifkan")}
          </button>
          <button type="button" className={btn} disabled={off} onClick={() => onAction(c, "budget_roi")}>
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet & ROI")}
          </button>
          {low && (
            <button type="button" className={`${btn} ${diag ? "!border-primary !text-primary" : "!border-amber-300 !text-amber-800"}`} aria-expanded={diag}
              onClick={() => setDiag((v) => !v)}>
              <Stethoscope className="h-3.5 w-3.5" aria-hidden="true" />{t("Kenapa tak spend?")}
            </button>
          )}
          {beginner ? (
            <>
              <button type="button" className={`${btn} ${tips ? "!border-primary !text-primary" : ""}`} aria-expanded={tips}
                onClick={() => setTips((v) => !v)} disabled={c.status === "DELETE"}>
                <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />{t("Apa patut saya buat?")}
              </button>
              <button type="button" className={btn} aria-expanded={adv} onClick={() => setAdv((v) => !v)}>
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${adv ? "rotate-180" : ""}`} aria-hidden="true" />{t("Tetapan lanjutan")}
              </button>
            </>
          ) : advanced}
        </div>
      </div>
      {beginner && adv && <div className="mt-2 flex flex-wrap justify-end gap-1.5 border-t border-line/60 pt-2">{advanced}</div>}
      {beginner && tips && (
        <AdviceBox c={c} margin={margin} off={off} low={low} onAct={(a) => (a === "diagnose" ? setDiag(true) : onAction(c, a))} />
      )}
      {diag && (
        <DiagnosePanel c={c} off={off} onClose={() => setDiag(false)}
          onFix={(f, p) => (f === "creatives" ? setOpen(true) : f === "status" || f === "budget_roi" ? onAction(c, f, p) : undefined)} />
      )}
      <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{t("Bajet harian")}</p>
          <p className="tabular-nums text-ink">{money(c.budget, c.currency)}</p>
          {c.currency !== "MYR" && c.budget_rm != null && <p className="tabular-nums text-muted-fg">≈ {fmtRM(c.budget_rm)}</p>}
        </div>
        <div>
          <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{t("ROI target")}<Help k="roi_target" /></p>
          <p className="flex items-center gap-1 tabular-nums text-ink">
            {c.bid_type === "NO_BID" ? <>{t("Max Delivery")}<Help k="max_delivery" /></> : roi1(c.roas_bid)}
          </p>
          {c.bid_type !== "NO_BID" && c.promo_roas != null && <p className="text-[11px] tabular-nums text-amber-800">{t("Hari promosi: {x} hari ini", { x: roi1(c.promo_roas) })}</p>}
          {mg && (
            <p className={`flex items-center gap-1 tabular-nums ${mg.under ? "font-semibold text-red-700" : "text-muted-fg"}`}>
              {mg.be == null ? t("Tiada ROI pulang modal") : t("Pulang modal ≈ {v}", { v: roi1(mg.be) })}<Help k="break_even" />
            </p>
          )}
          {mg?.under && mg.be != null && <p className="text-red-700">{t("Target bawah pulang modal")}</p>}
        </div>
        <MetricCell label={t("Hari ini")} m={c.today} />
        <MetricCell label={t("Semalam")} m={c.yesterday} />
        <MetricCell label={t("7 hari")} m={c.d7} />
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{t("Perubahan terakhir")}</p>
          {c.last_change ? (
            <>
              <p className="text-ink">{actionLabel(c.last_change.action, t)}{c.last_change.mode !== "live" && <span className="text-amber-700"> ({t("ujian")})</span>}</p>
              <p className="text-muted-fg">{c.last_change.at}</p>
              <p className="pv truncate text-muted-fg">{c.last_change.who}</p>
            </>
          ) : c.modify_time ? (
            <p className="text-muted-fg">{t("TikTok: {d}", { d: c.modify_time })}</p>
          ) : <p className="text-muted-fg">—</p>}
        </div>
      </div>
      {open && <CampaignDetail c={c} account={account} can={can} reloadKey={reloadKey} onCreative={(item) => onCreative(c, item)} onSession={(p) => onSession(c, p)} />}
    </div>
  );
}

/* ── Before → after ─────────────────────────────────────────────── */

const FIELD: Record<string, string> = {
  operation_status: "Status", budget: "Bajet harian", budget_tomorrow: "Bajet mulai esok", roas_bid: "ROI target", campaign_name: "Nama kempen", auto_budget: "Auto bajet", promotion_days: "Hari promosi",
  adgroup_name: "Nama ad group", creative: "Kreatif", appeal_reason: "Sebab rayuan", review: "Semakan",
  creative_status: "Status video", boost: "Boost", product: "Produk", end_local: "Tamat",
  type: "Jenis", store: "Kedai", products: "Produk", identities: "Akaun TikTok", start: "Mula", affiliate_posts: "Video affiliate", accelerate_testing: "Uji video baru", posts: "Post khas",
  status_after: "Status selepas dicipta", creative_mode: "Mod kreatif", videos: "Video dipilih",
  objective: "Objektif", goal: "Matlamat", audience: "Sasaran", post: "Siaran TikTok",
  ad_name: "Nama iklan", ad_text: "Teks iklan", call_to_action: "Butang tindakan (CTA)", landing_page_url: "Laman destinasi",
  ad_texts: "Teks iklan", ctas: "Butang tindakan (CTA)",
  account: "Akaun iklan", advertiser: "Akaun iklan", member: "Ahli", advertiser_role: "Peranan", pixel_code: "Kod Pixel",
  asset: "Aset", identity: "Identiti", from_advertiser: "Dari akaun iklan", to_advertiser: "Ke akaun iklan", pixel: "Pixel", business_center: "Business Center", audiences: "Audiens",
  method: "Cara muat naik", smart_fix: "Smart Fix", regions: "Lokasi", bid: "Bida", gender: "Jantina", age: "Umur", optimization_goal: "Matlamat pengoptimuman", objective_type: "Objektif", ads: "Iklan", cta_portfolio: "Set CTA dinamik",
  name: "Nama", enabled: "Status", copied_from: "Disalin daripada", strategy: "Dijana oleh strategi", channel: "Saluran", hint: "Alamat",
  ad_accounts: "Akaun iklan dibenarkan", shops: "Kedai dibenarkan", shop: "Kedai", rules_off: "Peraturan yang dimatikan",
  token_revoked: "Token dibatalkan di TikTok", linked: "Akaun TTAM dipaut", rules_mode: "Mod peraturan",
  audience_type: "Jenis audiens", copies: "Bilangan salinan", days: "Tempoh (hari)", event: "Tindakan", size: "Saiz", source: "Audiens sumber", include_source: "Sertakan audiens sumber", location: "Lokasi", deleted: "Dipadam",
  visibility: "Paparan", comments: "Komen", reply_as: "Balas sebagai", text: "Teks", words: "Perkataan disekat", add: "Tambah", remove: "Buang",
  ad_type: "Jenis iklan", video_id: "ID video", accounts: "Bilangan akaun", rule: "Rule Auto Ads", deep_bid_type: "Strategi bida", roas_target: "Sasaran ROAS", budget_by: "Bajet ad group",
};
const HOOK_TXT: Record<string, string> = { slack: "Slack", discord: "Discord", lark: "Lark", dingtalk: "DingTalk", wecom: "WeCom" };
const GOAL_TXT: Record<string, string> = {
  ENGAGED_VIEW: "Tontonan 6 saat", ENGAGED_VIEW_FIFTEEN: "Tontonan 15 saat", CLICK: "Klik", CONVERT: "Penukaran", FOLLOWERS: "Pengikut",
  INSTALL: "Pemasangan", LEAD_GENERATION: "Prospek", PAGE_VISIT: "Lawatan profil", TRAFFIC_LANDING_PAGE_VIEW: "Paparan laman pendaratan",
  VALUE: "Nilai (ROAS)",
};
const AGE_TXT: Record<string, string> = { OVER_EIGHTEEN: "18+", OVER_TWENTY_FIVE: "25+", AGE_55_100: "55+" };
/** Bookkeeping keys of a write (video id / operation): kept in the audit, never shown as a change. */
const HIDE = new Set(["items", "item_id", "creative_op", "video", "kind", "spu_id", "session_id", "start_local", "budget_mode", "relation_status"]);
const CREATIVE_STATUS: Record<string, string> = {
  DELIVERING: "Sedang berjalan", LEARNING: "Sedang belajar", IN_QUEUE: "Dalam giliran", NOT_DELIVERYING: "Tidak ditayang",
  NOT_ACTIVE: "Tidak aktif", AUTHORIZATION_NEEDED: "Perlu kebenaran", EXCLUDED: "Dibuang", UNAVAILABLE: "Tidak tersedia",
  REJECTED: "Ditolak", RESTORED: "Dipulihkan (menunggu TikTok)",
};
const NAME_KEYS = new Set(["campaign_name", "adgroup_name", "creative", "product", "store", "products", "identities", "post", "ad_name", "ad_text", "landing_page_url", "account", "advertiser", "member", "asset", "identity", "from_advertiser", "to_advertiser"]);
/** "a, b, c +2 lagi" */
const shortList = (xs: string[], t: TFn) => (xs.length > 3 ? `${xs.slice(0, 3).join(", ")} ${t("+{n} lagi", { n: xs.length - 3 })}` : xs.join(", "));
const dmhm = (v: string) => `${v.slice(8, 10)}/${v.slice(5, 7)} ${v.slice(11, 16)}`;
const dm = (v: string) => `${v.slice(8, 10)}/${v.slice(5, 7)}`;
function fmtField(k: string, v: unknown, cur: string, t: TFn): string {
  if (v == null || v === "—") return "—";
  if (k === "operation_status") return statusLabel(String(v), t);
  if (k === "budget" || k === "budget_tomorrow") return money(Number(v), cur);
  if (k === "roas_bid") return roi1(Number(v));
  if (k === "review") return v === "rejected" ? t("Ditolak") : String(v);
  if (k === "ad_texts") return Array.isArray(v) ? (v.length ? v.map(String).join(" · ") : "—") : String(v);
  if (k === "ctas") return Array.isArray(v) ? (v.length ? v.map((c) => (CTA_LABEL[String(c)] ? t(CTA_LABEL[String(c)]) : String(c))).join(" · ") : "—") : String(v);
  if (k === "call_to_action") return v === "DYNAMIC" ? t("Dinamik (dipilih TikTok)") : CTA_LABEL[String(v)] ? t(CTA_LABEL[String(v)]) : String(v);
  if (k === "creative_status") return CREATIVE_STATUS[String(v)] ? t(CREATIVE_STATUS[String(v)]) : String(v);
  if (k === "boost") return v === "MAX_DELIVERY" ? t("Max delivery") : v === "CREATIVE_BOOST" ? t("Creative boost") : v === "ENDED" ? t("Ditamatkan") : String(v);
  if (k === "end_local") return v === "SCHEDULE_FROM_NOW" ? t("Berterusan") : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(String(v)) ? dmhm(String(v)) : String(v);
  if (k === "start") return v === "NOW" ? t("Serta-merta") : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(String(v)) ? dmhm(String(v)) : String(v);
  if (k === "type") return v === "LIVE" ? "LIVE" : "Product";
  if (k === "method") return v === "UPLOAD_BY_VIDEO_ID" ? t("Dikongsi melalui ID video") : v === "UPLOAD_BY_URL" ? t("Muat naik melalui pautan") : String(v);
  if (k === "smart_fix" || k === "enabled") return v ? t("Hidup") : t("Mati");
  if (k === "token_revoked" || k === "strategy") return v ? t("Ya") : t("Tidak");
  if (k === "channel") return HOOK_TXT[String(v)] ?? String(v);
  if (k === "linked") return Array.isArray(v) ? t("{n} akaun", { n: v.length }) : String(v);
  if (k === "rules_mode") return v === "auto" ? t("Auto penuh") : v === "suggest" ? t("Cadangan") : String(v);
  if (k === "gender") return v === "GENDER_MALE" ? t("Lelaki") : v === "GENDER_FEMALE" ? t("Wanita") : t("Semua jantina");
  if (k === "age") return (Array.isArray(v) ? v : [v]).map((x) => AGE_TXT[String(x)] ?? String(x).replace(/^AGE_(\d+)_(\d+)$/, "$1–$2")).join(", ");
  if (k === "advertiser_role") return v === "ADMIN" ? t("Admin") : v === "OPERATOR" ? t("Operator") : v === "ANALYST" ? t("Penganalisis") : String(v);
  if (k === "products") return v === "ALL" ? t("Semua produk") : Array.isArray(v) ? shortList(v.map(String), t) : String(v);
  if (k === "identities") return Array.isArray(v) ? (v.length ? shortList(v.map((x) => `@${x}`), t) : t("Tiada (gambar produk)")) : String(v);
  if (k === "affiliate_posts") return v ? t("Ya") : t("Tidak");
  if (k === "accelerate_testing") return v === "ON" ? t("Hidup") : v === "OFF" ? t("Mati") : String(v);
  if (k === "status_after") return v === "DISABLE" ? t("Berhenti") : t("Aktif");
  if (k === "creative_mode") return v === "MANUAL" ? t("Pilihan manual") : t("Pilihan automatik");
  if (k === "videos") return t("{n} video", { n: Number(v) });
  if (k === "posts") return t("{n} post", { n: Number(v) });
  if (k === "objective") return v === "VIDEO_VIEWS" ? t("Tontonan video") : String(v);
  if (k === "goal" || k === "optimization_goal") return GOAL_TXT[String(v)] ? t(GOAL_TXT[String(v)]) : String(v);
  if (k === "budget_by") return v === "campaign" ? t("Ikut bajet kempen (CBO)") : String(v);
  if (k === "deep_bid_type") return v === "VO_MIN_ROAS" ? t("ROAS Minimum") : v === "VO_HIGHEST_VALUE" ? t("Nilai Tertinggi") : String(v);
  if (k === "regions" && typeof v === "number") return v === 1 ? t("1 lokasi") : t("{n} lokasi", { n: v });
  if (k === "audience" && v && typeof v === "object") {
    const g = String((v as { gender?: string }).gender ?? "");
    const gl = g === "GENDER_FEMALE" ? t("Wanita") : g === "GENDER_MALE" ? t("Lelaki") : t("Semua jantina");
    return `${t("Malaysia")} · 18+ · ${gl}`;
  }
  if (k === "post") return String(v).length > 80 ? `${String(v).slice(0, 80)}…` : String(v);
  if (k === "promotion_days" && v && typeof v === "object") {
    const p = v as PromoDays;
    if (!p.is_enabled) return t("Mati");
    const ranges = (p.custom ?? []).map((r) => (r.start === r.end ? dm(r.start) : `${dm(r.start)}–${dm(r.end)}`));
    const when = p.auto_schedule_enabled
      ? ranges.length ? t("hari promosi TikTok Shop + {d}", { d: shortList(ranges, t) }) : t("hari promosi TikTok Shop")
      : shortList(ranges, t);
    return t("Hidup · {w} · ROI target −{r}% · bajet naik {p}% (maks {n}×/hari)", {
      w: when, r: p.roas_bid_multiplier ? 100 - p.roas_bid_multiplier : "—", p: p.budget_increase_percentage ?? "—", n: p.increase_limit ?? "—",
    });
  }
  if (k === "auto_budget" && typeof v === "object") {
    const a = v as { auto_budget_enabled?: boolean; budget_increase_percentage?: number; increase_limit?: number };
    return a.auto_budget_enabled
      ? t("Hidup · naik {p}% · maksimum {n}×/hari", { p: a.budget_increase_percentage ?? "—", n: a.increase_limit ?? "—" })
      : t("Mati");
  }
  return String(v);
}
export function BeforeAfter({ before, after, cur }: { before: Record<string, unknown>; after: Record<string, unknown>; cur: string }) {
  const t = useT();
  // A daily ad-group budget change shows as "Bajet mulai esok" alone (today's budget doesn't change).
  const keys = [...new Set([...Object.keys(after), ...Object.keys(before)])]
    .filter((k) => k in after && !HIDE.has(k) && !(k === "budget" && "budget_tomorrow" in after));
  // A new object (create): no "before" — show the values alone.
  const fresh = Object.keys(before).length === 0;
  return (
    <div className="space-y-1.5">
      {keys.map((k) => (
        <div key={k} className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
          <p className="text-xs font-semibold text-muted-fg">
            {k === "budget" && /TOTAL/.test(String(after.budget_mode ?? before.budget_mode ?? "")) ? t("Bajet sepanjang hayat") : t(FIELD[k] ?? k)}
          </p>
          <p className="flex flex-wrap items-center gap-2 tabular-nums">
            {!fresh && <span className={`text-muted-fg line-through ${NAME_KEYS.has(k) ? "pv" : ""}`}>{fmtField(k, before[k], cur, t)}</span>}
            {!fresh && <ArrowRight className="h-3.5 w-3.5 text-muted-fg" aria-hidden="true" />}
            <b className={`text-ink ${NAME_KEYS.has(k) ? "pv" : ""}`}>{fmtField(k, after[k], cur, t)}</b>
          </p>
        </div>
      ))}
    </div>
  );
}

/* ── Beginner mode: "Apa patut saya buat?" + "Langkah seterusnya" ── */

const ADVICE_TONE: Record<Advice["tone"], string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-900",
  info: "border-sky-200 bg-sky-50 text-sky-900",
  warn: "border-amber-200 bg-amber-50 text-amber-900",
  bad: "border-red-200 bg-red-50 text-red-900",
};

/** Rule-based advice for one campaign (app/brand/beginner.ts). Its button only opens the normal confirm flow. */
function AdviceBox({ c, margin, off, low, onAct }: {
  c: GmvCampaign; margin: Margin | null; off: boolean; low: boolean; onAct: (a: "budget_roi" | "status" | "diagnose") => void;
}) {
  const t = useT();
  const list: Advice[] = [
    // H6: spend far below the budget → the diagnosis comes first.
    ...(low ? [{ tone: "warn" as const, text: "Spend jauh bawah bajet — semak kenapa.", act: "diagnose" as const }] : []),
    ...advise(c, margin, Date.now(), { money: (n) => money(n, c.currency), rm: fmtRM }),
  ];
  return (
    <div className="mt-2 space-y-1.5" aria-live="polite">
      {list.map((a, i) => (
        <div key={i} className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs ${ADVICE_TONE[a.tone]}`}>
          <Lightbulb className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-48">{t(a.text, a.vars)}</span>
          {a.act && (
            <button type="button" className="btn-ghost !bg-white !px-2.5 !py-1 text-xs" disabled={off && a.act !== "diagnose"} onClick={() => onAct(a.act!)}>
              {a.act === "status" ? t("Aktifkan") : a.act === "diagnose" ? t("Kenapa tak spend?") : t("Buka Bajet & ROI")}
            </button>
          )}
        </div>
      ))}
      <p className="text-[11px] text-muted-fg">{t("Cadangan dari peraturan tetap atas angka kempen ini (bukan AI). Setiap perubahan tetap perlu disahkan.")}</p>
    </div>
  );
}

/* ── H6 "Kenapa tak spend?" ─────────────────────────────────────── */

export type Prefill = { roas_bid: number | null; budget: number | null };
const DIAG_TITLE: Record<DiagKey, string> = {
  status: "Status kempen", program: "Dihentikan sementara oleh TikTok", live: "LIVE sedang berjalan?", roi: "ROI target", budget: "Bajet harian",
  creatives: "Video kempen", learning: "Fasa belajar", balance: "Baki akaun", currency: "Mata wang",
};
const DIAG_ICON: Record<DiagRow["state"], { icon: typeof CheckCircle2; cls: string }> = {
  ok: { icon: CheckCircle2, cls: "text-emerald-600" },
  bad: { icon: XCircle, cls: "text-red-600" },
  info: { icon: Info, cls: "text-sky-600" },
  unknown: { icon: HelpCircle, cls: "text-slate-400" },
};

/** Read-only checks of one campaign (lib/adsDiagnose.ts). Its buttons only open the normal confirm flow. */
function DiagnosePanel({ c, off, onFix, onClose }: {
  c: GmvCampaign; off: boolean; onFix: (f: DiagFix, prefill?: Prefill) => void; onClose: () => void;
}) {
  const t = useT();
  const tx = useText();
  const [d, setD] = useState<DiagResult | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let gone = false;
    (async () => {
      setBusy(true); setErr("");
      try {
        const q = `campaign_id=${encodeURIComponent(c.campaign_id)}&advertiser_id=${encodeURIComponent(c.advertiser_id)}`;
        const r = await fetch(`/api/brand/ads/gmv/diagnose?${q}`, { cache: "no-store" });
        const j = await r.json().catch(() => ({}));
        if (gone) return;
        if (!r.ok) throw new Error(typeof j.error === "string" ? tx(j.error) : t("Tidak dapat menyemak kempen sekarang. Cuba lagi sebentar."));
        setD(j as DiagResult);
      } catch (e: any) {
        if (!gone) setErr(e?.message || t("Tidak dapat menyemak kempen sekarang. Cuba lagi sebentar."));
      } finally {
        if (!gone) setBusy(false);
      }
    })();
    return () => { gone = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.advertiser_id, c.campaign_id, n]);
  const bad = d?.rows.filter((r) => r.state === "bad").length ?? 0;
  const unknown = d?.rows.filter((r) => r.state === "unknown").length ?? 0;
  const fixBtn = "btn-ghost !bg-white !px-2.5 !py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40";
  const fix = (r: DiagRow) => {
    if (!r.fix) return null;
    if (r.fix === "currency")
      return <Link href="/profile#currency" className={fixBtn}>{t("Profil → Tukaran Mata Wang")}</Link>;
    if (r.fix === "creatives")
      return <button type="button" className={fixBtn} onClick={() => onFix("creatives")}>{t("Buka senarai video")}</button>;
    // The list still shows the campaign as active: refresh first, so the confirm flow flips the right way.
    if (r.fix === "status" && c.status === "ENABLE")
      return <span className="text-[11px] text-muted-fg">{t("Senarai belum dikemas kini — muat semula halaman dahulu.")}</span>;
    return (
      <button type="button" className={fixBtn} disabled={off} onClick={() => onFix(r.fix!, r.prefill)}>
        {r.fix === "status" ? t("Aktifkan") : r.prefill ? t("Guna cadangan di Bajet & ROI") : t("Buka Bajet & ROI")}
      </button>
    );
  };
  return (
    <section className="mt-2 rounded-lg border border-line bg-white p-3" aria-live="polite" aria-label={t("Kenapa tak spend?")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
          <Stethoscope className="h-4 w-4 text-primary" aria-hidden="true" />{t("Kenapa tak spend?")}
        </p>
        <div className="flex gap-1.5">
          <button type="button" className={fixBtn} disabled={busy} onClick={() => setN((v) => v + 1)}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} aria-hidden="true" />{t("Semak semula")}
          </button>
          <button type="button" className={fixBtn} onClick={onClose} aria-label={t("Tutup")}><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
        </div>
      </div>
      {busy && !d && <p className="mt-2 flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Menyemak kempen…")}</p>}
      {err && <p className="mt-2 rounded-md bg-red-50 px-2 py-1.5 text-xs text-red-800">{err}</p>}
      {d && (
        <>
          <p className={`mt-1 text-xs font-semibold ${bad ? "text-red-700" : "text-emerald-700"}`}>
            {bad ? t("{n} punca mungkin ditemui (✗ di bawah).", { n: bad }) : t("Tiada punca jelas — semua yang dapat disemak lulus.")}
            {unknown > 0 && <span className="font-normal text-muted-fg"> {t("{n} perkara tak dapat disemak.", { n: unknown })}</span>}
          </p>
          <ul className="mt-2 divide-y divide-line/60">
            {d.rows.map((r) => {
              const I = DIAG_ICON[r.state];
              // {w} is a BM phrase of its own (who paused) — translated too.
              const vars = r.vars?.w ? { ...r.vars, w: t(String(r.vars.w)) } : r.vars;
              return (
                <li key={r.key} className="flex items-start gap-2 py-2 text-xs">
                  <I.icon className={`mt-0.5 h-4 w-4 shrink-0 ${I.cls}`} aria-label={r.state === "ok" ? "✓" : r.state === "bad" ? "✗" : r.state === "info" ? "i" : "?"} />
                  <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 basis-48">
                      <p className="font-semibold text-ink">
                        {t(DIAG_TITLE[r.key])}
                        {r.state === "unknown" && <span className="chip ml-1.5 bg-slate-100 font-normal text-slate-700">{t("tak dapat semak")}</span>}
                      </p>
                      <p className={r.state === "bad" ? "text-red-800" : "text-muted-fg"}><span className="pv">{t(r.text, vars)}</span></p>
                      {r.note && <p className="text-amber-800">{t(r.note, vars)}</p>}
                    </div>
                    {fix(r)}
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-1 text-[11px] text-muted-fg">
            {d.data_at ? t("Data setakat {t} MYT", { t: d.data_at }) : t("Tiada data tersimpan")}
            {d.status_fresh ? ` · ${t("status dibaca terus dari TikTok")}` : ""}
            {` · ${t("Semakan peraturan tetap (bukan AI) — tiada perubahan dibuat.")}`}
          </p>
        </>
      )}
    </section>
  );
}

const STEPS_KEY = "nl-gmv-steps-hidden";

/** Beginner checklist at the top of Run Iklan GMV, from real state. Hidden when all done or "Sembunyi". */
export function NextSteps({ data, margin, can, goTab, onCreate }: {
  data: GmvPayload; margin: Margin | null; can: boolean; goTab: (k: string) => void; onCreate: (type: "PRODUCT") => void;
}) {
  const t = useT();
  const prefs = useContext(Beginner);
  const role = useAdsRole();
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(() => {
    if (prefs.checklist_hidden) return true;
    try { return !prefs.can_edit && localStorage.getItem(STEPS_KEY) === "1"; } catch { return false; }
  });
  if (!prefs.beginner || hidden) return null;
  const now = Date.now();
  const until = data.campaigns.filter((c) => isLearning(c, now)).map((c) => c.learn_until!).sort().pop();
  const small = "btn-ghost !px-2.5 !py-1 text-xs";
  type Step = { key: string; done: boolean; wait?: boolean; optional?: boolean; text: string; action?: ReactNode };
  const steps: Step[] = [
    { key: "connect", done: data.accounts.length > 0, text: t("Sambung GMV Max + kedai"),
      action: <button type="button" className={small} onClick={() => goTab("sambungan")}><Plug className="h-3.5 w-3.5" aria-hidden="true" />{t("Sambungan")}</button> },
    ...(data.no_rate?.length ? [{ key: "fx", done: false, text: t("Tetapkan kadar tukaran untuk akaun {c}", { c: data.no_rate.join(", ") }),
      action: <a href="/profile#currency" className={small}>{t("Profil")}</a> }] : []),
    ...(role === "brand" ? [{ key: "margin", done: !!margin, optional: true, text: `${t("Isi margin kasar (untuk ROI pulang modal)")} ${t("(pilihan)")}`,
      action: <a href="/profile#margin" className={small}>{t("Profil")}</a> }] : []),
    { key: "product", done: data.campaigns.some((c) => c.type === "PRODUCT" && c.status === "ENABLE"),
      text: t("Ada sekurang-kurangnya 1 kempen Product GMV Max aktif"),
      action: <button type="button" className={small} disabled={!can} onClick={() => onCreate("PRODUCT")}><Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Kempen baharu")}</button> },
    until
      ? { key: "learn", done: false, wait: true, text: t("Kempen baharu / diubah < 72 jam: biarkan dulu sehingga {d} MYT — fasa belajar", { d: fmtMyt(until) }) }
      : { key: "learn", done: true, text: t("Tiada kempen dalam fasa belajar") },
  ];
  // The learning wait and optional steps never keep the card up on their own, and don't count in "N lagi".
  if (steps.every((s) => s.done || s.wait || s.optional)) return null;
  const left = steps.filter((s) => !s.done && !s.optional).length;
  const hide = () => {
    setHidden(true);
    if (prefs.can_edit) {
      fetch("/api/brand/prefs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ checklist_hidden: true }) }).catch(() => null);
    } else {
      try { localStorage.setItem(STEPS_KEY, "1"); } catch { /* private mode */ }
    }
  };
  return (
    <section className="glass rounded-2xl px-3 py-2" aria-label={t("Langkah seterusnya")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="flex min-h-[32px] cursor-pointer items-center gap-1.5 text-left text-sm font-extrabold text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t("Langkah seterusnya")} <span className="font-normal text-muted-fg">· {t("{n} lagi", { n: left })}</span>
          <ChevronDown className={`h-4 w-4 text-muted-fg transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
        <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs" onClick={hide}>
          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />{t("Sembunyi")}
        </button>
      </div>
      {open && <ol className="mt-1 space-y-1.5 pb-1">
        {steps.map((s, i) => (
          <li key={s.key} className="flex flex-wrap items-center gap-2 text-sm">
            {s.done ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-label={t("Selesai")} />
              : s.wait ? <Hourglass className="h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
              : <Circle className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />}
            <span className={`min-w-0 flex-1 basis-48 ${s.done ? "text-muted-fg line-through decoration-muted-fg/40" : "text-ink"}`}>
              {i + 1}. {s.text}{s.key === "learn" && s.wait && <> <Help k="learning" /></>}
            </span>
            {!s.done && s.action}
          </li>
        ))}
      </ol>}
    </section>
  );
}

/* ── Action modal: form → review → done ─────────────────────────── */

type Rec = {
  state: { name: string; type: "LIVE" | "PRODUCT"; status: string; budget: number | null; roas_bid: number | null; bid_type: string | null;
    currency: string; auto_budget: { auto_budget_enabled: boolean; budget_increase_percentage: number | null; increase_limit: number | null } | null;
    promotion_days?: PromoDays | null; source: string; roi_protection: boolean | null;
    /** TikTok's ROI-protection credit status today (budget / ROI form only; null = not read). */
    roi_compensation?: "IN_EFFECT" | "NOT_ELIGIBLE" | null;
    /** Product, read live from TikTok: video selection mode, affiliate posts, accelerated testing (null = not offered). */
    video_mode?: string | null; affiliate_posts?: boolean | null; accelerate_testing?: "ON" | "OFF" | null;
    /** end_time form only: the account zone and the current end ("YYYY-MM-DD HH:MM", null = continuous). */
    tz?: string; end_local?: string | null };
  recommend: { roas_bid: number | null; budget: number | null } | null; roi_changes_today: number;
  protection: { counts: ProtCounts; rehearsal: boolean };
};
type PlanProtection = { loses: boolean; already: boolean; reason: string | null; counts: ProtCounts; rehearsal: boolean };
type Preview = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  request: { path: string; body: unknown }; gate: Gate; roi_changes_today: number; currency: string; source: string;
  recommend: { roas_bid: number | null; budget: number | null } | null;
  protection: PlanProtection; roi_protection: boolean | null; access?: AccessInfo;
};
type Result = { status: "dry_run" | "ok" | "error" | "blocked" | "proposed"; mode: string; code: number | null; message: string | null; requestId: string | null; verified: unknown; auditId: number };

async function postAction(body: Record<string, unknown>) {
  const r = await fetch("/api/brand/ads/gmv/action", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, d };
}

export function ActionModal({ c, action, creative, session, prefill, onClose, onDone }: {
  c: GmvCampaign; action: Action; creative?: CreativePick; session?: SessionPick;
  /** "Kenapa tak spend?" → Bajet & ROI starts from these values (raised to break-even + 10 % if needed). */
  prefill?: Prefill;
  onClose: () => void; onDone: () => void;
}) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const margin = useContext(MarginCtx);
  const { beginner } = useContext(Beginner);
  const [phase, setPhase] = useState<"form" | "review" | "done">("form");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [rec, setRec] = useState<Rec | null>(null);
  const [pv, setPv] = useState<Preview | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [value, setValue] = useState<Record<string, unknown>>({});
  // Form fields.
  const [budget, setBudget] = useState("");
  const [roiT, setRoiT] = useState("");
  const [name, setName] = useState(c.name);
  const [confirmName, setConfirmName] = useState("");
  const [abOn, setAbOn] = useState(true);
  const [abPct, setAbPct] = useState("100");
  const [abLim, setAbLim] = useState("3");
  // Affiliate posts / accelerated testing (Product).
  const [affOn, setAffOn] = useState(true);
  const [accOn, setAccOn] = useState(false);
  // Promotion days form.
  const [pdOn, setPdOn] = useState(true);
  const [pdAuto, setPdAuto] = useState(true);
  const [pdMult, setPdMult] = useState("90");
  const [pdPct, setPdPct] = useState("100");
  const [pdLim, setPdLim] = useState("3");
  const [pdRanges, setPdRanges] = useState<{ start: string; end: string }[]>([]);
  // "Saya faham" tick when this change ends today's ROI protection (a warning, never a block).
  const [ack, setAck] = useState(false);
  // Beginner mode: the same tick for an ROI target below break-even (margin set).
  const [ackBe, setAckBe] = useState(false);
  // TikTok's recommended ROI was raised to break-even + 10 % (margin set) — say why.
  const [bumped, setBumped] = useState<{ r: number; b: number; v: number } | null>(null);
  const beNow = margin ? breakEvenRoi(margin, aovOf(c.d7.gmv, c.orders_d7)) : null;
  /** TikTok's ROI, raised to max(recommended, break-even × 1.1) when it would lose money. */
  const safeRec = (r: number) => (margin && beNow != null && r < beNow ? Math.max(r, safeRoi(beNow)) : r);
  /** Fill the Bajet & ROI fields from TikTok's recommendation (only values that differ from now). */
  const applyRec = (rc: NonNullable<Rec["recommend"]>, st: Rec["state"]) => {
    if (rc.budget != null && rc.budget !== st.budget) setBudget(String(rc.budget));
    if (st.bid_type !== "NO_BID" && rc.roas_bid != null) {
      const v = safeRec(rc.roas_bid);
      setBumped(v !== rc.roas_bid && beNow != null ? { r: rc.roas_bid, b: beNow, v } : null);
      if (st.roas_bid == null || Math.round(v * 10) !== Math.round(st.roas_bid * 10)) setRoiT(String(v));
    }
  };
  // Boost session form.
  const [spu, setSpu] = useState(session?.products[0]?.spu ?? "");
  const [sBudget, setSBudget] = useState("");
  // New sessions default to an end time (now + 2h in the account timezone, rounded up to 15 min);
  // "Berterusan" needs an explicit "Saya faham" tick. Updates keep the session's current end time.
  const [untilOn, setUntilOn] = useState(action === "session_create" ? true : !!session?.session?.end_local);
  const [until, setUntil] = useState(session?.session?.end_local ? session.session.end_local.replace(" ", "T").slice(0, 16)
    : action === "session_create" ? plus2hLocal(session?.tz) : "");
  const [ackOngoing, setAckOngoing] = useState(false);
  const ids = { advertiser_id: c.advertiser_id, campaign_id: c.campaign_id, action };

  const preview = useCallback(async (v: Record<string, unknown>) => {
    setBusy(true); setErr("");
    try {
      const { ok, d } = await postAction({ ...ids, step: "preview", value: v });
      if (!ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menyemak perubahan."));
      setValue(v); setPv(d); setAck(false); setAckBe(false); setPhase("review");
    } catch (e: any) {
      setErr(e?.message || t("Gagal menyemak perubahan."));
    } finally {
      setBusy(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.advertiser_id, c.campaign_id, action, t, tx]);

  useEffect(() => {
    if (action === "status") { preview({ operation_status: c.status === "ENABLE" ? "DISABLE" : "ENABLE" }); return; }
    if (action === "creative" && creative) { preview({ item_id: creative.item_id, op: creative.op }); return; }
    if (action === "session_delete" && session?.session) { preview({ session_id: session.session.session_id }); return; }
    if (action !== "budget_roi" && action !== "auto_budget" && action !== "promotion_days" && action !== "end_time"
      && action !== "affiliate_posts" && action !== "accelerate_testing") return;
    let gone = false;
    (async () => {
      setBusy(true);
      try {
        const { ok, d } = await postAction({ ...ids, step: "recommend" });
        if (gone) return;
        if (!ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal memuatkan data."));
        setRec(d);
        if (action === "end_time") {
          const e = (d as Rec).state.end_local;
          setUntilOn(!!e);
          setUntil(e ? e.replace(" ", "T").slice(0, 16) : "");
        }
        // Beginner mode: start from TikTok's recommendation (raised to break-even + 10 % if it would lose money).
        if (action === "budget_roi" && prefill) applyRec(prefill, (d as Rec).state);
        else if (beginner && action === "budget_roi" && (d as Rec).recommend) applyRec((d as Rec).recommend!, (d as Rec).state);
        const pd = (d as Rec).state.promotion_days;
        if (pd) {
          setPdOn(pd.is_enabled || !pd.custom.length);
          if (pd.is_enabled) {
            setPdAuto(pd.auto_schedule_enabled);
            if (pd.roas_bid_multiplier) setPdMult(String(pd.roas_bid_multiplier));
            if (pd.budget_increase_percentage) setPdPct(String(pd.budget_increase_percentage));
            if (pd.increase_limit) setPdLim(String(pd.increase_limit));
            setPdRanges(pd.custom);
          }
        }
        const st = (d as Rec).state;
        if (action === "affiliate_posts" && typeof st.affiliate_posts === "boolean") setAffOn(!st.affiliate_posts);
        if (action === "accelerate_testing" && st.accelerate_testing) setAccOn(st.accelerate_testing !== "ON");
        const ab = (d as Rec).state.auto_budget;
        if (ab) {
          setAbOn(ab.auto_budget_enabled);
          if (ab.budget_increase_percentage) setAbPct(String(ab.budget_increase_percentage));
          if (ab.increase_limit) setAbLim(String(ab.increase_limit));
        }
      } catch (e: any) {
        if (!gone) setErr(e?.message || t("Gagal memuatkan data."));
      } finally {
        if (!gone) setBusy(false);
      }
    })();
    return () => { gone = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEscClose(onClose, busy);

  const commit = async () => {
    setBusy(true); setErr("");
    try {
      const { d } = await postAction({ ...ids, step: "commit", value });
      if (!d.result) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menghantar perubahan."));
      setRes(d.result); setPhase("done"); onDone();
    } catch (e: any) {
      setErr(e?.message || t("Gagal menghantar perubahan."));
    } finally {
      setBusy(false);
    }
  };

  const submitForm = () => {
    if (action === "budget_roi") preview({ budget: budget.trim() === "" ? null : Number(budget), roas_bid: roiT.trim() === "" ? null : Number(roiT) });
    else if (action === "rename") preview({ campaign_name: name });
    else if (action === "end_time") preview({ end_local: untilOn ? until : "" });
    else if (action === "delete") preview({ confirm_name: confirmName });
    else if (action === "auto_budget") preview({ auto_budget_enabled: abOn, budget_increase_percentage: Number(abPct), increase_limit: Number(abLim) });
    else if (action === "affiliate_posts") preview({ affiliate_posts_enabled: affOn });
    else if (action === "accelerate_testing") preview({ accelerate_testing: accOn ? "ON" : "OFF" });
    else if (action === "promotion_days")
      preview({ is_enabled: pdOn, auto_schedule_enabled: pdAuto, roas_bid_multiplier: Number(pdMult), budget_increase_percentage: Number(pdPct),
        increase_limit: Number(pdLim), custom: pdRanges.filter((r) => r.start || r.end) });
    else if (action === "session_create" && session)
      preview({ kind: session.kind, spu_id: spu, item_id: session.item_id, budget: Number(sBudget), end_local: untilOn ? until : "" });
    else if (action === "session_update" && session?.session)
      preview({ session_id: session.session.session_id, budget: sBudget.trim() === "" ? null : Number(sBudget), end_local: untilOn ? until : "" });
  };

  const cur = rec?.state.currency ?? pv?.currency ?? c.currency;
  // The reviewed ROI target is below break-even (margin set) → beginner mode asks for "Saya faham".
  const afterRoi = pv && "roas_bid" in pv.after ? Number(pv.after.roas_bid) : NaN;
  const beUnderPv = !!margin && afterRoi > 0 && (beNow == null || afterRoi < beNow);
  const danger = action === "delete" || (action === "status" && c.status === "ENABLE") || (action === "creative" && creative?.op === "REMOVE")
    || action === "session_delete";
  const noForm = action === "status" || action === "creative" || action === "session_delete";
  // TikTok said this campaign can't take the change (manual video list / setting not offered): no "Semak perubahan".
  const videoFormBlocked = !!rec && rec.state.source === "tiktok" && (
    (action === "affiliate_posts" && rec.state.video_mode !== "AUTO_SELECTION")
    || (action === "accelerate_testing" && rec.state.accelerate_testing == null));
  const sessionForm = action === "session_create" || action === "session_update";
  const title = action === "status" ? (c.status === "ENABLE" ? t("Henti sementara kempen") : t("Aktifkan kempen"))
    : action === "creative" ? (creative?.op === "REMOVE" ? t("Buang video dari kempen") : t("Pulihkan video ke kempen"))
    : action === "session_create" ? (session?.kind === "creative_boost" ? t("Mula creative boost") : t("Mula max delivery"))
    : action === "session_update" ? t("Ubah sesi boost")
    : action === "session_delete" ? t("Tamatkan sesi boost")
    : actionLabel(action, t);
  const sessionReady = action === "session_create" ? Number(sBudget) > 0 && !!spu && (untilOn ? !!until : ackOngoing)
    : action === "session_update" ? (sBudget.trim() !== "" || untilOn !== !!session?.session?.end_local || (untilOn && until !== (session?.session?.end_local ?? "").replace(" ", "T").slice(0, 16))) && (untilOn ? !!until : ackOngoing)
    : true;
  const endNow = rec?.state.end_local ?? null;
  const endChanged = untilOn ? !!until && until !== (endNow ?? "").replace(" ", "T").slice(0, 16) : endNow != null;
  // Why "Semak perubahan" is greyed — shown under the button (beginner hint).
  const blockMsg = phase !== "form" || busy || noForm ? ""
    : action === "budget_roi" && rec && budget.trim() === "" && roiT.trim() === "" ? t("Isi bajet harian baharu atau ROI target baharu untuk teruskan.")
    : action === "session_create" && !spu ? t("Pilih produk untuk teruskan.")
    : (action === "session_create" || action === "session_update") && untilOn && !until ? t("Pilih masa tamat, atau pilih Berterusan.")
    : action === "session_create" && !(Number(sBudget) > 0) ? t("Isi jumlah untuk dibelanja untuk teruskan.")
    : (action === "session_create" || action === "session_update") && !untilOn && !ackOngoing ? t("Tandakan \"Saya faham\" untuk sesi tanpa masa tamat, atau pilih masa tamat.")
    : action === "session_update" && !sessionReady ? t("Ubah jumlah atau masa tamat untuk teruskan.")
    : action === "rename" && !name.trim() ? t("Isi nama kempen untuk teruskan.")
    : action === "end_time" && rec && untilOn && !until ? t("Pilih masa tamat, atau pilih Berterusan.")
    : action === "end_time" && rec && !endChanged ? t("Ubah masa tamat untuk teruskan.")
    : action === "promotion_days" && pdOn && pdRanges.some((r) => !r.start !== !r.end) ? t("Lengkapkan tarikh Dari dan Hingga untuk teruskan.")
    : action === "promotion_days" && pdOn && pdRanges.some((r) => r.start && r.end && r.end < r.start) ? t("Tarikh tamat promosi mesti sama atau selepas tarikh mula.")
    : action === "promotion_days" && pdOn && !pdAuto && !pdRanges.some((r) => r.start && r.end) ? t("Tambah sekurang-kurangnya satu tarikh promosi untuk teruskan.")
    : "";
  const recommend = rec?.recommend ?? null;
  // Live ROI-protection check while typing a new ROI target.
  const roiNum = roiT.trim() === "" ? null : Number(roiT);
  const curRoi = rec?.state.roas_bid ?? null;
  const counts = rec?.protection?.counts ?? null;
  const lostNow = rec && counts ? lostReasons(rec.state.type, counts).length > 0 : false;
  const typed = rec && counts && roiNum != null && Number.isFinite(roiNum) && roiNum > 0
    && (curRoi == null || Math.round(roiNum * 10) !== Math.round(curRoi * 10))
    ? protectionImpact(rec.state.type, rec.state.bid_type, counts, curRoi == null || roiNum > curRoi ? "raise" : "lower")
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="flex max-h-[94vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1 font-extrabold text-ink">{title}{action === "promotion_days" && <Help k="promotion_days" />}</p>
            <p className="pv break-words text-xs text-muted-fg">{c.name}</p>
            {creative && <p className="pv mt-0.5 line-clamp-2 break-words text-xs text-ink">{t("Video")}: {creative.title || creative.item_id}</p>}
            {session?.title && <p className="pv mt-0.5 line-clamp-2 break-words text-xs text-ink">{session.kind === "creative_boost" ? t("Video") : t("Produk")}: {session.title}</p>}
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} disabled={busy} aria-label={t("Tutup")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800">{err}</p>}

          {phase === "form" && action === "budget_roi" && (
            <>
              {busy && !rec && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kempen…")}</p>}
              {rec && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-slate-50 px-3 py-2">
                      <p className="text-xs text-muted-fg">{t("Bajet harian sekarang")}</p>
                      <p className="font-bold tabular-nums text-ink">{money(rec.state.budget, cur)}</p>
                    </div>
                    <div className="rounded-lg bg-slate-50 px-3 py-2">
                      <p className="flex items-center gap-1 text-xs text-muted-fg">{t("ROI target sekarang")}<Help k="roi_target" /></p>
                      <p className="font-bold tabular-nums text-ink">{rec.state.bid_type === "NO_BID" ? t("Max Delivery") : roi1(rec.state.roas_bid)}</p>
                      {margin && (
                        <p className="flex items-center gap-1 text-xs tabular-nums text-muted-fg">
                          {beNow == null ? t("Tiada ROI pulang modal") : t("Pulang modal ≈ {v}", { v: roi1(beNow) })}<Help k="break_even" />
                        </p>
                      )}
                    </div>
                  </div>
                  {recommend && (recommend.budget != null || (rec.state.bid_type !== "NO_BID" && recommend.roas_bid != null)) && (
                    <button type="button" className="btn-ghost w-full justify-center !py-2 text-xs" onClick={() => applyRec(recommend, rec.state)}>
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      {rec.state.bid_type === "NO_BID" || recommend.roas_bid == null
                        ? t("Guna cadangan TikTok (bajet {b})", { b: money(recommend.budget, cur) })
                        : recommend.budget == null
                          ? t("Guna cadangan TikTok (ROI {r})", { r: roi1(safeRec(recommend.roas_bid)) })
                          : t("Guna cadangan TikTok (ROI {r}, bajet {b})", { r: roi1(safeRec(recommend.roas_bid)), b: money(recommend.budget, cur) })}
                    </button>
                  )}
                  {bumped && (
                    <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      {t("Cadangan TikTok ROI {r} bawah pulang modal ≈ {b} — diisi {v} (pulang modal + 10%).", { r: roi1(bumped.r), b: roi1(bumped.b), v: roi1(bumped.v) })}
                    </p>
                  )}
                  <label className="block">
                    <span className="label">{t("Bajet harian baharu ({c})", { c: cur })}</span>
                    <input className="input" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)}
                      placeholder={rec.state.budget != null ? String(rec.state.budget) : ""} />
                    {recommend?.budget != null && (
                      <button type="button" className="mt-1 text-xs font-semibold text-primary underline" onClick={() => setBudget(String(recommend.budget))}>
                        {t("Disyorkan TikTok: {v} — guna", { v: money(recommend.budget, cur) })}
                      </button>
                    )}
                    {rec.state.budget != null && rec.state.budget > 0 && budget.trim() !== "" && Number(budget) > rec.state.budget * 1.5 && (
                      <span className="mt-1.5 block rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        {t("Naik sedikit demi sedikit (≤30% sehari).")}
                      </span>
                    )}
                  </label>
                  {rec.state.bid_type !== "NO_BID" && (
                    <label className="block">
                      <span className="label">{t("ROI target baharu (1 titik perpuluhan)")}</span>
                      <input className="input" inputMode="decimal" value={roiT} onChange={(e) => { setRoiT(e.target.value); setBumped(null); }}
                        placeholder={rec.state.roas_bid != null ? roi1(rec.state.roas_bid) : ""} />
                      {recommend?.roas_bid != null && (
                        <button type="button" className="mt-1 text-xs font-semibold text-primary underline" onClick={() => setRoiT(String(recommend.roas_bid))}>
                          {t("Disyorkan TikTok: ROI {v} — guna", { v: roi1(recommend.roas_bid) })}
                        </button>
                      )}
                      {margin && roiNum != null && Number.isFinite(roiNum) && roiNum > 0 && (
                        <span className="mt-1.5 block"><BelowBreakEven m={margin} c={c} roi={roiNum} /></span>
                      )}
                    </label>
                  )}
                  {!recommend && <p className="text-xs text-muted-fg">{t("Cadangan TikTok tidak tersedia untuk kempen ini sekarang.")}</p>}
                  {rec.state.bid_type === "NO_BID" ? (
                    <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">{t("Max Delivery tidak dilindungi ROI protection.")}</p>
                  ) : (
                    <div className={`space-y-0.5 rounded-lg px-3 py-2 text-xs ${typed?.loses ? "border-2 border-red-300 bg-red-50 text-red-900" : "bg-amber-50 text-amber-900"}`}>
                      <p className="flex flex-wrap items-center gap-1 font-semibold">{t("Perlindungan ROI")}<Help k="roi_protection" /> · {t("Perubahan ROI hari ini: {n}", { n: rec.roi_changes_today })}</p>
                      {typed?.loses ? (
                        <>
                          <p className="font-bold">{t("Perubahan ini akan menggugurkan ROI protection hari ini")}</p>
                          {typed.reason && <p>{t(typed.reason)}</p>}
                        </>
                      ) : lostNow ? (
                        <p>{t("ROI protection hari ini sudah hilang — perubahan ini tidak menjejaskannya lagi.")}</p>
                      ) : counts ? (
                        <p>{t(protectionHint(rec.state.type, counts))}</p>
                      ) : null}
                      <p>{t("Kekalkan ROI baharu sekurang-kurangnya 3 hari supaya TikTok sempat belajar.")}</p>
                      {rec.state.roi_protection === false && <p>{t("TikTok: kempen ini tidak layak ROI protection sekarang.")}</p>}
                      {rec.state.roi_compensation === "IN_EFFECT" && <p>{t("TikTok: kempen ini layak kredit ROI protection hari ini (lebih 20 pesanan dalam 24 jam tetapi ROI di bawah 90% sasaran → TikTok beri kredit iklan).")}</p>}
                      {rec.state.roi_compensation === "NOT_ELIGIBLE" && <p>{t("TikTok: kempen ini tidak layak kredit ROI protection hari ini (ROI diubah, kempen dihentikan, Max Delivery, atau isu kedai/akaun/LIVE/produk). Status ini diset semula setiap 24 jam.")}</p>}
                      {rec.protection?.rehearsal && <p className="opacity-80">{t("Mod ujian: perubahan melalui app dikira sebagai latihan — tiada perubahan sebenar dihantar ke TikTok.")}</p>}
                    </div>
                  )}
                  <p className="text-xs text-muted-fg">{t("Kosongkan medan yang tidak mahu diubah.")}</p>
                </>
              )}
            </>
          )}

          {phase === "form" && action === "auto_budget" && (
            <>
              {busy && !rec && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kempen…")}</p>}
              {rec && (
                <>
                  <p className="text-muted-fg">{t("Sekarang")}: <b className="text-ink">{fmtField("auto_budget", rec.state.auto_budget, cur, t)}</b></p>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="h-4 w-4" checked={abOn} onChange={(e) => setAbOn(e.target.checked)} />
                    <span className="font-semibold text-ink">{t("Hidupkan auto bajet")}</span>
                  </label>
                  {abOn && (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block">
                        <span className="label">{t("Naik setiap kali (%)")}</span>
                        <input className="input" inputMode="numeric" value={abPct} onChange={(e) => setAbPct(e.target.value)} />
                        <span className="text-xs text-muted-fg">50–300</span>
                      </label>
                      <label className="block">
                        <span className="label">{t("Maksimum kali sehari")}</span>
                        <input className="input" inputMode="numeric" value={abLim} onChange={(e) => setAbLim(e.target.value)} />
                        <span className="text-xs text-muted-fg">1–10</span>
                      </label>
                    </div>
                  )}
                  <p className="text-xs text-muted-fg">{t("Auto bajet menaikkan bajet harian sendiri bila kempen perform; baki akaun mesti mencukupi.")}</p>
                </>
              )}
            </>
          )}

          {phase === "form" && (action === "affiliate_posts" || action === "accelerate_testing") && (
            <>
              {busy && !rec && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kempen…")}</p>}
              {rec && action === "affiliate_posts" && (
                <>
                  <p className="text-muted-fg">{t("Sekarang")}: <b className="text-ink">{rec.state.affiliate_posts == null ? "—" : fmtField("affiliate_posts", rec.state.affiliate_posts, cur, t)}</b></p>
                  {videoFormBlocked ? <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{t("Video affiliate hanya boleh diubah untuk kempen yang memilih video secara automatik.")}</p> : (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" className="h-4 w-4" checked={affOn} onChange={(e) => setAffOn(e.target.checked)} />
                      <span className="font-semibold text-ink">{t("Guna video affiliate (kreator TikTok Shop)")}</span>
                    </label>
                  )}
                  <p className="text-xs text-muted-fg">{t("Video affiliate ialah video kreator TikTok Shop yang dibenarkan untuk iklan. Lebih banyak video = lebih banyak peluang tontonan dan jualan.")}</p>
                </>
              )}
              {rec && action === "accelerate_testing" && (
                <>
                  <p className="text-muted-fg">{t("Sekarang")}: <b className="text-ink">{rec.state.accelerate_testing ? fmtField("accelerate_testing", rec.state.accelerate_testing, cur, t) : "—"}</b></p>
                  {videoFormBlocked ? <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{t("TikTok belum menawarkan tetapan uji video baru untuk akaun iklan ini.")}</p> : (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" className="h-4 w-4" checked={accOn} onChange={(e) => setAccOn(e.target.checked)} />
                      <span className="font-semibold text-ink">{t("Utamakan ujian video baru")}</span>
                    </label>
                  )}
                  <p className="text-xs text-muted-fg">{t("TikTok menguji video yang baru dimuat naik atau dibenarkan (7 hari lepas) dengan lebih cepat. Jualan boleh turun sedikit buat sementara; ROI kekal dalam julat target.")}</p>
                </>
              )}
            </>
          )}

          {phase === "form" && action === "promotion_days" && (
            <>
              {busy && !rec && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kempen…")}</p>}
              {rec && (
                <>
                  <p className="text-muted-fg">
                    {t("Sekarang")}: <b className="text-ink">{rec.state.promotion_days ? fmtField("promotion_days", rec.state.promotion_days, cur, t) : t("Tidak diketahui")}</b>
                  </p>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="h-4 w-4" checked={pdOn} onChange={(e) => setPdOn(e.target.checked)} />
                    <span className="font-semibold text-ink">{t("Hidupkan hari promosi")}</span>
                    <span className="text-[10px] text-muted-fg">Promotion days</span>
                  </label>
                  {pdOn && (
                    <>
                      <fieldset className="space-y-1.5">
                        <legend className="label">{t("Bila")}</legend>
                        <label className="flex items-start gap-2">
                          <input type="radio" className="mt-0.5 h-4 w-4" checked={pdAuto} onChange={() => setPdAuto(true)} />
                          <span>{t("Hari promosi TikTok Shop (cth 11.11, 12.12) + tarikh sendiri (pilihan)")}</span>
                        </label>
                        <label className="flex items-start gap-2">
                          <input type="radio" className="mt-0.5 h-4 w-4" checked={!pdAuto} onChange={() => setPdAuto(false)} />
                          <span>{t("Tarikh sendiri sahaja")}</span>
                        </label>
                      </fieldset>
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
                            {r.start && r.end && r.end < r.start && (
                              <p className="mt-1 text-xs font-semibold text-red-700">{t("Tarikh tamat promosi mesti sama atau selepas tarikh mula.")}</p>
                            )}
                          </div>
                        ))}
                        {pdRanges.length < 50 && (
                          <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setPdRanges((l) => [...l, { start: "", end: "" }])}>
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah tarikh sendiri")}
                          </button>
                        )}
                      </div>
                      <label className="block">
                        <span className="label">{t("ROI target pada hari promosi")}</span>
                        <select className="input" value={pdMult} onChange={(e) => setPdMult(e.target.value)}>
                          {["90", "80", "70"].map((m) => (
                            <option key={m} value={m}>
                              {t("Turun {r}%", { r: 100 - Number(m) })}
                              {rec.state.roas_bid != null ? ` (${roi1(rec.state.roas_bid)} → ${roi1(rec.state.roas_bid * Number(m) / 100)})` : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="grid grid-cols-2 gap-2">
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
                    </>
                  )}
                  <p className="text-xs text-muted-fg">{t("Pada hari promosi TikTok turunkan ROI target dan naikkan bajet secara automatik; bajet kembali ke asal setiap hari. Hari biasa ikut Auto bajet.")}</p>
                </>
              )}
            </>
          )}

          {phase === "form" && action === "rename" && (
            <label className="block">
              <span className="label">{t("Nama kempen baharu")}</span>
              <input className="input pv" value={name} maxLength={512} onChange={(e) => setName(e.target.value)} />
            </label>
          )}

          {phase === "form" && action === "end_time" && rec && (
            <fieldset className="space-y-1.5">
              <legend className="label">{t("Masa tamat kempen")}</legend>
              <p className="text-muted-fg">{t("Sekarang")}: <b className="text-ink">{endNow ? dmhm(endNow) : t("Berterusan")}</b></p>
              <label className="flex items-center gap-2">
                <input type="radio" className="h-4 w-4" checked={!untilOn} onChange={() => setUntilOn(false)} />{t("Berterusan (tiada masa tamat)")}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" className="h-4 w-4" checked={untilOn} onChange={() => { setUntilOn(true); if (!until) setUntil(plus2hLocal(rec.state.tz)); }} />{t("Tamat pada tarikh & masa")}
              </label>
              {untilOn && (
                <input type="datetime-local" className="input" value={until} onChange={(e) => setUntil(e.target.value)} aria-label={t("Masa tamat")} />
              )}
              {rec.state.tz && <span className="block text-xs text-muted-fg">{t("Masa ikut zon waktu akaun iklan ({tz}).", { tz: rec.state.tz })}</span>}
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("Pada masa tamat, kempen berhenti menghantar iklan dengan sendirinya — tiada belanja selepas itu.")}</p>
            </fieldset>
          )}

          {phase === "form" && action === "delete" && (
            <>
              <div className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p>{t("Kempen yang dipadam tidak boleh dipulihkan. Taip nama kempen di bawah dengan tepat untuk teruskan.")}</p>
              </div>
              <p className="pv break-words rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-ink">{c.name}</p>
              <input className="input" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={t("Taip nama kempen")} />
            </>
          )}

          {phase === "form" && sessionForm && session && (
            <>
              {action === "session_create" && (session.kind === "max_delivery" || session.products.length > 1) && (
                <label className="block">
                  <span className="label">{t("Produk")}</span>
                  <select className="input pv" value={spu} onChange={(e) => setSpu(e.target.value)}>
                    {session.products.map((p) => <option key={p.spu} value={p.spu}>{p.name || p.spu}</option>)}
                  </select>
                </label>
              )}
              {action === "session_update" && session.session && (
                <p className="text-muted-fg">{t("Jumlah sesi sekarang")}: <b className="text-ink">{money(session.session.budget, cur)}</b></p>
              )}
              <label className="block">
                <span className="label">{t("Jumlah untuk dibelanja dalam tempoh ini ({c})", { c: cur })}</span>
                <input className="input" inputMode="decimal" value={sBudget} onChange={(e) => setSBudget(e.target.value)}
                  placeholder={session.session?.budget != null ? String(session.session.budget) : ""} />
                <span className="text-xs text-muted-fg">{t("Minimum TikTok: USD 10 sehari (setara dalam mata wang akaun).")}</span>
                <span className="mt-1 block rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("TikTok belanja jumlah penuh ini dalam tempoh sesi, walaupun tempoh kurang 24 jam.")}</span>
              </label>
              <fieldset className="space-y-1.5">
                <legend className="label">{t("Tempoh")}</legend>
                <label className="flex items-center gap-2">
                  <input type="radio" className="h-4 w-4" checked={!untilOn} onChange={() => setUntilOn(false)} />{t("Berterusan (sehingga ditamatkan)")}
                </label>
                {!untilOn && (
                  <label className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
                    <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={ackOngoing} onChange={(e) => setAckOngoing(e.target.checked)} />
                    <span>{t("Saya faham")} — {t("Sesi akan berjalan sehingga kempen tamat — spend tidak dilindungi ROI protection.")}</span>
                  </label>
                )}
                <label className="flex items-center gap-2">
                  <input type="radio" className="h-4 w-4" checked={untilOn} onChange={() => { setUntilOn(true); if (!until) setUntil(plus2hLocal(session.tz)); }} />{t("Sehingga tarikh & masa")}
                </label>
                {untilOn && (
                  <input type="datetime-local" className="input" value={until} onChange={(e) => setUntil(e.target.value)} aria-label={t("Masa tamat")} />
                )}
                <span className="block text-xs text-muted-fg">{t("Masa ikut zon waktu akaun iklan ({tz}).", { tz: session.tz })}</span>
              </fieldset>
              <div className="space-y-0.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <p>{session.kind === "max_delivery"
                  ? t("Max delivery: bajet ROI target tidak digunakan untuk produk ini semasa sesi aktif, dan kempen tidak layak ROI protection.")
                  : t("Creative boost: bajet tambahan untuk video ini sahaja, tidak dilindungi ROI protection.")}</p>
                {action === "session_create" && <p>{t("Sesi bermula serta-merta selepas disahkan.")}</p>}
              </div>
            </>
          )}

          {phase === "form" && noForm && busy && (
            <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kempen…")}</p>
          )}

          {phase === "review" && pv && (
            <>
              <p className="font-semibold text-ink">{t("Semak perubahan sebelum sahkan")}</p>
              <BeforeAfter before={pv.before} after={pv.after} cur={cur} />
              {"roas_bid" in pv.after && (
                <p className="text-xs text-muted-fg">{t("Perubahan ROI hari ini: {n}", { n: pv.roi_changes_today })}</p>
              )}
              {margin && "roas_bid" in pv.after && Number(pv.after.roas_bid) > 0 && (
                <BelowBreakEven m={margin} c={c} roi={Number(pv.after.roas_bid)} />
              )}
              {beginner && beUnderPv && (
                <label className="flex items-center gap-2 text-xs font-semibold text-red-900">
                  <input type="checkbox" className="h-4 w-4" checked={ackBe} onChange={(e) => setAckBe(e.target.checked)} />
                  {t("Saya faham — kempen ini dijangka rugi pada ROI target ini")}
                </label>
              )}
              {pv.recommend && ("roas_bid" in pv.after || "budget" in pv.after) && (
                <p className="text-xs text-muted-fg">
                  {t("Cadangan TikTok")}: ROI {roi1(pv.recommend.roas_bid)} · {t("Bajet harian")} {money(pv.recommend.budget, cur)}
                </p>
              )}
              {pv.protection?.loses && (
                <div className="space-y-1.5 rounded-lg border-2 border-red-300 bg-red-50 px-3 py-2 text-red-900">
                  <p className="flex items-start gap-2 font-extrabold">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Perubahan ini akan menggugurkan ROI protection hari ini")}
                  </p>
                  {pv.protection.reason && <p className="text-xs">{pv.protection.reason}</p>}
                  <p className="text-xs">{t("Jika ROI hari ini jatuh bawah 90% target, TikTok tidak akan beri kredit untuk hari ini.")}</p>
                  {pv.protection.rehearsal && <p className="text-xs opacity-80">{t("Mod ujian: perubahan melalui app dikira sebagai latihan — tiada perubahan sebenar dihantar ke TikTok.")}</p>}
                  <label className="flex items-center gap-2 text-xs font-semibold">
                    <input type="checkbox" className="h-4 w-4" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                    {t("Saya faham dan mahu teruskan")}
                  </label>
                </div>
              )}
              {pv.warnings.filter((w) => w !== pv.protection?.reason).length > 0 && (
                <ul className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  {pv.warnings.filter((w) => w !== pv.protection?.reason).map((w) => (
                    <li key={w} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{w}</li>
                  ))}
                </ul>
              )}
              {pv.source !== "tiktok" && (
                <p className="text-xs text-muted-fg">
                  {pv.source === "demo" ? t("Nilai \"sebelum\" ialah data demo.") : t("Nilai \"sebelum\" dari data kemas kini terakhir (bukan bacaan terus TikTok).")}
                </p>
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
                  {t("Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan ini hanya direkod dalam log.")}
                </p>
              ) : (
                <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                  <Zap className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("Selepas disahkan, perubahan ini dihantar terus ke TikTok.")}
                </p>
              )}
            </>
          )}

          {phase === "done" && res && (
            <div className="space-y-2">
              {res.status === "proposed" && <ProposedNote />}
              {res.status === "dry_run" && (
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("Direkod dalam log (mod ujian). Tiada perubahan dihantar ke TikTok.")}
                </p>
              )}
              {res.status === "ok" && (
                <p className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Berjaya dihantar ke TikTok.")}
                </p>
              )}
              {res.status === "error" && (
                <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t("TikTok menolak perubahan ini.")} {res.code != null && `(${res.code}) `}{res.message}</span>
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

        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
          {phase === "done" ? (
            <button type="button" className="btn" onClick={onClose}>{t("Tutup")}</button>
          ) : phase === "review" ? (
            <>
              {!noForm && <button type="button" className="btn-ghost" disabled={busy} onClick={() => { setPhase("form"); setErr(""); }}>{t("Kembali")}</button>}
              {noForm && <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>}
              <button type="button" className={`btn ${danger ? "!bg-red-600 hover:!bg-red-700" : ""}`} disabled={busy || !pv?.gate.allowed || pv?.access?.decision === "deny" || (!!pv?.protection?.loses && !ack) || (beginner && beUnderPv && !ackBe)} onClick={commit}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {commitText(pv?.access, action === "delete" ? t("Sahkan padam") : action === "session_delete" ? t("Sahkan tamat") : t("Sahkan"), t)}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>
              {!noForm && (
                <button type="button" className="btn" disabled={busy || ((action === "budget_roi" || action === "auto_budget" || action === "promotion_days" || action === "end_time" || action === "affiliate_posts" || action === "accelerate_testing") && !rec) || videoFormBlocked || (sessionForm && !sessionReady) || !!blockMsg} onClick={submitForm}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Semak perubahan")}
                </button>
              )}
              {blockMsg && <p className="w-full text-right text-xs text-muted-fg">{blockMsg}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── History (our audit log) ────────────────────────────────────── */

type AuditRow = {
  id: number; at: string; actor_name: string | null; actor_role: string | null; object_name: string | null; object_id: string | null;
  object_type?: string | null; platform?: string;
  action: string; before: any; after: any; mode: string; status: string; response_code: number | null;
  response_message: string | null; request_id: string | null;
};
/** A change TikTok's change log saw made outside this app (TikTok Ads Manager or another tool). */
type ExtRow = {
  id: number; at: string; at_local: string; object_type: string | null; object_id: string | null; campaign_id: string | null;
  campaign_name: string | null; section: string | null; operator: string | null; source: string | null;
  action: string | null; field: string | null; before: string | null; after: string | null; kind: string;
};
function extLabel(e: ExtRow, t: TFn) {
  const m: Record<string, string> = {
    roi: t("ROI target diubah"), budget: t("Bajet diubah"), pause: t("Berhenti"), enable: t("Diaktifkan"),
    delete: t("Dipadam"), create: t("Dicipta"),
  };
  return m[e.kind] ?? e.section ?? e.field ?? t("Perubahan");
}
/** TikTok's change-log field names (English from TikTok) → our label. */
const EXT_FIELD: Record<string, string> = { budget: "Bajet", roitarget: "ROI target" };
function ExtItem({ e }: { e: ExtRow }) {
  const t = useT();
  const fieldKey = (e.field ?? "").replace(/\s+/g, "").toLowerCase();
  const field = e.field ? (EXT_FIELD[fieldKey] ? t(EXT_FIELD[fieldKey]) : e.field) : null;
  const target = e.campaign_name ?? (e.object_id ? `${e.object_type ?? ""} ${e.object_id}`.trim() : null);
  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs">
      <p className="flex flex-wrap items-center gap-1.5">
        <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-900">{t("Di luar app")}</span>
        <b className="text-ink">{extLabel(e, t)}</b>
        {target && <span className="pv text-ink">· {target}</span>}
      </p>
      {(e.before != null || e.after != null) && (
        <p className="mt-0.5 break-words text-ink">{field ? `${field}: ` : ""}{e.before ?? "—"} → {e.after ?? "—"}</p>
      )}
      <p className="mt-0.5 text-muted-fg">
        {e.at} · <span className="pv">{e.operator ?? "—"}</span>{e.source && <> · {e.source}</>}
        {" "}<span className="text-[10px] opacity-70">TikTok change log</span>
      </p>
    </div>
  );
}

function AuditStatus({ s }: { s: string }) {
  const t = useT();
  const m: Record<string, [string, string]> = {
    dry_run: [t("Ujian"), "bg-amber-100 text-amber-900"], ok: [t("Berjaya"), "bg-emerald-100 text-emerald-800"],
    error: [t("Gagal"), "bg-red-100 text-red-800"], blocked: [t("Disekat"), "bg-slate-100 text-slate-700"],
  };
  const [label, tone] = m[s] ?? [s, "bg-slate-100 text-slate-700"];
  return <span className={`chip ${tone}`}>{label}</span>;
}
/** App-side rows (lib/adsAudit.ts): an unchanged value is not a change; the rule name already heads the row. */
const APP_OBJ = new Set(["rule", "webhook", "connection"]);
function summarize(r: AuditRow, t: TFn) {
  if (r.action === "control_toggle") return r.after?.enabled ? t("Dihidupkan") : t("Dimatikan");
  const after = r.after && typeof r.after === "object" ? r.after : {};
  const before = r.before && typeof r.before === "object" ? r.before : {};
  const app = APP_OBJ.has(r.object_type ?? "");
  // A delete / removal: say what it was.
  if (app && !Object.keys(after).length && Object.keys(before).length)
    return Object.keys(before).filter((k) => !HIDE.has(k) && k !== "name").map((k) => `${t(FIELD[k] ?? k)}: ${fmtField(k, before[k], "", t)}`).join(" · ");
  const parts = Object.keys(after)
    .filter((k) => !HIDE.has(k))
    .filter((k) => !app || (k === "name" ? before.name != null && before.name !== after.name : !(k in before) || JSON.stringify(before[k]) !== JSON.stringify(after[k])))
    .map((k) => `${t(FIELD[k] ?? k)}: ${fmtField(k, r.before?.[k], "", t) === "—" ? "" : `${fmtField(k, r.before?.[k], "", t)} → `}${fmtField(k, after[k], "", t)}`);
  if (typeof after.video === "string") parts.unshift(`${t("Video")}: ${after.video}`);
  return parts.join(" · ");
}

type HistResp = { rows: AuditRow[]; external?: ExtRow[]; next?: { before: number | null; ext_before: string | null } };
type HistItem = { k: string; at: string; r: AuditRow; e?: undefined } | { k: string; at: string; e: ExtRow; r?: undefined };

/**
 * "Sejarah perubahan" (WP-21): ad writes + app-side changes (connections, rules, webhook) + TikTok's own change log,
 * with action / status / date filters, "Muat lagi" (100 a page from each source) and a CSV export of the same filters.
 * inline: always open, no fold (IKLAN → Tasks & Logs → "Sejarah perubahan").
 */
export function HistorySection({ reloadKey, platform = "gmv_max", inline = false }: { reloadKey: number; platform?: "gmv_max" | "smart_plus"; inline?: boolean }) {
  const t = useT();
  const tx = useText();
  const [open, setOpen] = useState(inline);
  const [group, setGroup] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const qs = useMemo(() => {
    const q = new URLSearchParams({ platform });
    if (group) q.set("group", group);
    if (status) q.set("status", status);
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    return q.toString();
  }, [platform, group, status, from, to]);
  const { data, loading, error, reload } = useJson<HistResp>(open ? `/api/brand/ads/audit?${qs}&k=${reloadKey}` : null);
  const [more, setMore] = useState<{ rows: AuditRow[]; external: ExtRow[]; next: NonNullable<HistResp["next"]> } | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreErr, setMoreErr] = useState("");
  useEffect(() => { setMore(null); setMoreErr(""); }, [data]);
  const next = more?.next ?? data?.next ?? { before: null, ext_before: null };
  const rows = useMemo(() => [...(data?.rows ?? []), ...(more?.rows ?? [])], [data, more]);
  const ext = useMemo(() => [...(data?.external ?? []), ...(more?.external ?? [])], [data, more]);
  const items = useMemo(() => {
    const list: HistItem[] = [...rows.map((r) => ({ k: `a${r.id}`, at: r.at, r })), ...ext.map((e) => ({ k: `t${e.id}`, at: e.at, e }))];
    list.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
    // Two sources, each paged: show only down to the older of the two "last loaded" times, so nothing in between is missing.
    const cuts = [next.before && rows.length ? rows[rows.length - 1].at : null, next.ext_before && ext.length ? ext[ext.length - 1].at : null].filter(Boolean) as string[];
    const cut = cuts.length ? cuts.reduce((m, c) => (c > m ? c : m)) : null;
    return cut ? list.filter((i) => i.at >= cut) : list;
  }, [rows, ext, next]);
  const hasMore = !!(next.before || next.ext_before);
  async function loadMore() {
    setMoreBusy(true); setMoreErr("");
    try {
      const q = new URLSearchParams(qs);
      if (next.before) q.set("before", String(next.before)); else q.set("app", "0");
      if (next.ext_before) q.set("ext_before", next.ext_before); else q.set("ext", "0");
      const r = await fetch(`/api/brand/ads/audit?${q.toString()}`, { cache: "no-store" });
      const j = (await r.json().catch(() => null)) as (HistResp & { error?: string }) | null;
      if (!r.ok || !j) throw new Error(j?.error || t("Gagal memuatkan."));
      setMore((m) => ({ rows: [...(m?.rows ?? []), ...j.rows], external: [...(m?.external ?? []), ...(j.external ?? [])],
        next: { before: next.before ? j.next?.before ?? null : null, ext_before: next.ext_before ? j.next?.ext_before ?? null : null } }));
    } catch (e: any) {
      setMoreErr(String(e?.message || e));
    } finally {
      setMoreBusy(false);
    }
  }
  const filtered = !!(group || status || from || to);
  const sel = "input min-h-[40px] !w-auto !py-1.5 text-xs";
  const lbl = "flex min-w-0 flex-col gap-1 text-[11px] font-semibold text-muted-fg";
  const body = (
      <div className={inline ? "" : "mt-3"}>
        {open && (
          <div className="mb-3 space-y-2">
            <div className="flex flex-wrap items-end gap-2">
              <label className={lbl}>{t("Tindakan")}
                <select className={sel} value={group} onChange={(e) => setGroup(e.target.value)}>
                  <option value="">{t("Semua tindakan")}</option>
                  {AUDIT_GROUPS.filter(([k]) => k !== "external" || platform === "gmv_max").map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
                </select>
              </label>
              <label className={lbl}>{t("Status")}
                <select className={sel} value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">{t("Semua status")}</option>
                  {Object.entries(AUDIT_STATUS).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
                </select>
              </label>
              <label className={lbl}>{t("Dari tarikh")}
                <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label className={lbl}>{t("Hingga tarikh")}
                <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
              </label>
              {filtered && (
                <button type="button" className="btn-ghost min-h-[40px] !py-1.5 text-xs" onClick={() => { setGroup(""); setStatus(""); setFrom(""); setTo(""); }}>
                  <X className="h-3.5 w-3.5" aria-hidden="true" />{t("Kosongkan penapis")}
                </button>
              )}
              <a className="btn-ghost min-h-[40px] !py-1.5 text-xs sm:ml-auto" href={`/api/brand/ads/audit?${qs}&format=csv`} download>
                <Download className="h-3.5 w-3.5" aria-hidden="true" />{t("Eksport CSV")}
              </a>
            </div>
            <p className="text-[11px] text-muted-fg">{t(AUDIT_RETENTION_NOTE)} {t("Eksport CSV ikut penapis di atas (sehingga 10,000 baris).")}</p>
          </div>
        )}
        {open && loading && !data && <Loading />}
        {open && error && <ErrorBox text={error} retry={reload} />}
        {data && !items.length && <p className="text-sm text-muted-fg">{filtered ? t("Tiada perubahan untuk penapis ini.") : t("Belum ada perubahan.")}</p>}
        {data && items.length > 0 && (
          <div className="space-y-2">
            {items.map(({ k, r, e }) => e ? <ExtItem key={k} e={e} /> : r && (
              <div key={k} className="rounded-lg border border-line bg-white/60 px-3 py-2 text-xs">
                <p className="flex flex-wrap items-center gap-1.5">
                  <AuditStatus s={r.status} />
                  <b className="text-ink">{actionLabel(r.action, t)}</b>
                  {r.object_name && <span className="pv break-words text-ink">· {r.object_name}</span>}
                </p>
                <p className="mt-0.5 break-words text-ink">{summarize(r, t)}</p>
                <p className="mt-0.5 break-words text-muted-fg">
                  {r.at} · <span className="pv">{r.actor_name ?? t("Sistem")}</span>{r.actor_role && <> ({r.actor_role})</>}
                  {r.request_id && <> · request_id <span className="font-mono">{r.request_id}</span></>}
                </p>
                {(r.status === "error" || r.status === "blocked") && r.response_message && (
                  <p className="mt-0.5 text-red-700">{r.response_code != null && `(${r.response_code}) `}{tx(r.response_message)}</p>
                )}
              </div>
            ))}
          </div>
        )}
        {data && (hasMore || moreErr) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {hasMore && (
              <button type="button" className="btn-ghost text-xs" disabled={moreBusy} onClick={() => void loadMore()}>
                {moreBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}{t("Muat lagi")}
              </button>
            )}
            {moreErr && <p className="text-xs text-red-700" role="alert">{tx(moreErr)}</p>}
          </div>
        )}
      </div>
  );
  if (inline) return <div className="glass rounded-2xl p-4">{body}</div>;
  return (
    <details className="glass rounded-2xl p-4" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="flex cursor-pointer items-center gap-2 font-bold text-ink">
        <History className="h-4 w-4" aria-hidden="true" />{t("Sejarah perubahan")}
      </summary>
      {body}
    </details>
  );
}

/* ── TikTok change log (changes made outside this app) ──────────── */

type ClSync = { state: "fresh" | "pending" | "done" | "none" | "error"; note: string | null; updated_at: string | null; added: number };

/** On open: ask the server to bring TikTok's change log up to date; while TikTok prepares the file, ask again (max ~40 s). */
export function useChangelogSync(onNew: () => void): ClSync | null {
  const [s, setS] = useState<ClSync | null>(null);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    const run = async () => {
      try {
        const r = await fetch("/api/brand/ads/gmv/changelog", { method: "POST" });
        const j = (await r.json().catch(() => null)) as ClSync | null;
        if (stop || !j || !r.ok) return;
        setS(j);
        if (j.state === "pending" && tries++ < 8) timer = setTimeout(run, 5000);
        else if (j.added > 0) onNew();
      } catch {
        /* the note simply stays as it was */
      }
    };
    run();
    return () => { stop = true; if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return s;
}

export function ChangelogNote({ s }: { s: ClSync }) {
  const t = useT();
  if (s.state === "pending") return <Note>{t("Membaca log perubahan TikTok…")}</Note>;
  if (s.note) return <Note>{s.note}</Note>;
  if (!s.updated_at) return null;
  return <Note>{t("Kiraan ROI protection adalah dari perubahan melalui app ini. Perubahan GMV Max terus di TikTok Ads Manager biasanya tiada dalam log TikTok, jadi mungkin tidak dikira. (Log disemak {at})", { at: s.updated_at })}</Note>;
}

/* ── The tab ────────────────────────────────────────────────────── */

/* ── Changed outside this app (TikTok itself / Ads Manager), last 24 h ─── */

const SEEN_KEY = "nl-ads-selfchange-seen";
function readSeen(): string[] {
  try { const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

export function SelfChangeBanner({ reloadKey }: { reloadKey: number }) {
  const t = useT();
  const [items, setItems] = useState<SelfChange[] | null>(null);
  const [seen, setSeen] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { setSeen(readSeen()); }, []);
  useEffect(() => {
    let alive = true;
    fetch("/api/brand/ads/gmv/self-changes", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (alive && Array.isArray(j?.items)) setItems(j.items); })
      .catch(() => null);
    return () => { alive = false; };
  }, [reloadKey]);
  const fresh = (items ?? []).filter((i) => !seen.includes(i.key));
  if (!fresh.length) return null;
  const hide = () => {
    const next = [...new Set([...readSeen(), ...fresh.map((i) => i.key)])].slice(-300);
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(next)); } catch { /* private mode: hide for this visit only */ }
    setSeen(next);
  };
  const head = (i: SelfChange) =>
    i.kind === "budget_up" ? (i.pct != null ? t("Bajet naik +{p}%", { p: i.pct }) : t("Bajet naik"))
      : i.kind === "paused" ? t("Berhenti")
      : i.kind === "program_paused" ? t("{n} kempen GMV Max dihentikan sementara pada hari yang sama", { n: i.count })
      : t("{n} kempen manual dihentikan sementara serentak", { n: i.count });
  return (
    <section className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950" aria-label={t("Diubah di luar app ini")}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="flex min-h-[32px] min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm font-semibold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          <span className="min-w-0">{t("{n} perubahan di luar app (24 jam)", { n: fresh.length })}</span>
          <span className="flex shrink-0 items-center gap-0.5 text-xs font-semibold text-amber-800 underline">{open ? t("Tutup") : t("Lihat")}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" /></span>
        </button>
        {!open && <button type="button" className="btn-ghost hidden !py-1 text-xs sm:inline-flex" onClick={hide}>{t("Faham, sembunyikan")}</button>}
      </div>
      {open && <>
      <ul className="space-y-2">
        {(more ? fresh : fresh.slice(0, 2)).map((i) => (
          <li key={i.key} className="rounded-xl border border-amber-200 bg-white/70 px-3 py-2 text-sm">
            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <b className={i.kind === "budget_up" ? "text-amber-800" : "text-red-700"}>{head(i)}</b>
              {i.campaign_name && <span className="pv break-words font-semibold text-ink">{i.campaign_name}</span>}
              {i.kind === "budget_up" && i.before && i.after && <span className="tabular-nums text-ink">{i.before} → {i.after}</span>}
              <span className="text-xs text-muted-fg">{i.at_label}</span>
            </p>
            <p className="mt-0.5 text-ink">{i.cause}</p>
            {i.raw && <p className="text-xs text-muted-fg">{t("Log TikTok: {r}", { r: i.raw })}</p>}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {!more && fresh.length > 2 && (
          <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setMore(true)}>{t("Tunjuk {n} lagi", { n: fresh.length - 2 })}</button>
        )}
        <button type="button" className="btn-ghost !py-1 text-xs" onClick={hide}>{t("Faham, sembunyikan")}</button>
      </div>
      </>}
    </section>
  );
}

export function RunGmvTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const role = useAdsRole();
  const { data, loading, error, reload } = useJson<GmvPayload>("/api/brand/ads/gmv");
  const [type, setType] = useState<"ALL" | "LIVE" | "PRODUCT">("ALL");
  const [q, setQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [modal, setModal] = useState<{ c: GmvCampaign; a: Action; creative?: CreativePick; session?: SessionPick; prefill?: Prefill } | null>(null);
  const [histKey, setHistKey] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createType, setCreateType] = useState<"LIVE" | "PRODUCT" | undefined>(undefined);
  const prefs = useContext(Beginner);
  const clog = useChangelogSync(() => { reload(); setHistKey((k) => k + 1); });

  // Default: campaigns that are on or spent in the last 7 days (old paused ones behind "Tunjuk semua").
  const { campaigns, hidden } = useMemo(() => {
    const s = q.trim().toLowerCase();
    const match = (data?.campaigns ?? []).filter((c) => (type === "ALL" || c.type === type)
      && (!s || c.name.toLowerCase().includes(s) || c.campaign_id.includes(s) || (c.tt_account_name ?? "").toLowerCase().includes(s)));
    const recent = match.filter((c) => c.status === "ENABLE" || c.d7.spend > 0);
    return { campaigns: showAll || s ? match : recent, hidden: showAll || s ? 0 : match.length - recent.length };
  }, [data, type, q, showAll]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!data) return null;

  const can = data.gate.allowed;
  const margin = data.margin ?? null;
  return (
    <MarginCtx.Provider value={margin}>
    <div className="space-y-4">
      <ModeBanner mode={data.mode} demo={data.demo} gate={data.gate} quiet />
      {role === "marketer" && (
        <p className="text-xs text-muted-fg">{prefs.beginner ? t("Mod pemula: hidup (tetapan brand)") : t("Mod pemula: mati (tetapan brand)")}</p>
      )}
      <NextSteps data={data} margin={margin} can={can} goTab={goTab} onCreate={(ty) => { setCreateType(ty); setCreating(true); }} />
      <GateCard gate={data.gate} goTab={goTab} />
      <SelfChangeBanner reloadKey={histKey} />
      <ProposalsPanel platform="gmv_max" onChanged={() => { reload(); setHistKey((k) => k + 1); }} />

      {!data.accounts.length ? (
        <div className="glass rounded-2xl p-8 text-center">
          <Plug className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
          <p className="font-semibold text-ink">{t("Tiada akaun iklan GMV Max dipilih")}</p>
          <p className="mx-auto mb-4 max-w-md text-sm text-muted-fg">{t("Sambung dan pilih akaun iklan TikTok yang dipautkan ke kedai di tab Sambungan.")}</p>
          <button type="button" className="btn" onClick={() => goTab("sambungan")}><Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}</button>
        </div>
      ) : (
        <>
          <div className="glass flex flex-wrap items-center gap-2 rounded-2xl p-3">
            <div className="flex rounded-xl border border-line bg-white/70 p-0.5" role="group" aria-label={t("Jenis kempen")}>
              {(["ALL", "LIVE", "PRODUCT"] as const).map((k) => (
                <button key={k} type="button" aria-pressed={type === k}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${type === k ? "bg-primary text-primary-fg" : "text-ink"}`}
                  onClick={() => setType(k)}>
                  {k === "ALL" ? t("Semua") : k === "LIVE" ? "LIVE" : "Product"}
                </button>
              ))}
            </div>
            <label className="relative min-w-0 flex-1 basis-48">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
              <input className="input !py-1.5 !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari kempen, ID atau @akaun")} aria-label={t("Cari kempen, ID atau @akaun")} />
            </label>
            <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={reload} disabled={loading}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}
            </button>
            <button type="button" className="btn !px-3 !py-1.5 text-xs" onClick={() => { setCreateType(undefined); setCreating(true); }} disabled={!can}
              title={!can ? t("Kawalan iklan dikunci") : t("Cipta kempen GMV Max baharu")}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Kempen baharu")}
            </button>
            {!can && (
              <p className="w-full text-right text-xs text-muted-fg">{t("Kempen baharu dikunci — lihat sebabnya pada kad di atas.")}</p>
            )}
          </div>

          {(hidden > 0 || showAll) && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-fg">
              <span>{showAll ? t("Semua kempen 30 hari ditunjukkan.") : t("Ditunjukkan: kempen aktif atau berbelanja dalam 7 hari. {n} kempen lain disembunyikan.", { n: hidden })}</span>
              <button type="button" className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setShowAll((v) => !v)}>
                {showAll ? t("Aktif / 7 hari sahaja") : t("Tunjuk {n} kempen lain", { n: hidden })}
              </button>
            </div>
          )}

          {!data.demo && !data.scope.ok && (
            <Note>{t("Senarai kempen dari data kemas kini terakhir — token TikTok ini belum boleh membaca kempen GMV Max secara terus.")}</Note>
          )}

          {data.accounts.map((a) => {
            const list = campaigns.filter((c) => c.advertiser_id === a.advertiser_id);
            return (
              <section key={a.advertiser_id} className="glass space-y-3 rounded-2xl p-4">
                <AccountHeader a={a} count={list.length} />
                {list.length ? (
                  <div className="space-y-2">
                    {list.map((c) => (
                      <CampaignRow key={c.campaign_id} c={c} account={a} can={can} reloadKey={histKey}
                        onAction={(c, act, prefill) => setModal({ c, a: act, prefill })}
                        onCreative={(c, item) => setModal({ c, a: "creative", creative: item })}
                        onSession={(c, p) => setModal({ c, a: p.op === "create" ? "session_create" : p.op === "update" ? "session_update" : "session_delete", session: p })} />
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-fg">{t("Tiada kempen GMV Max dalam 30 hari lalu untuk akaun ini.")}</p>
                )}
              </section>
            );
          })}
          <Note>{t("Spend, GMV dan ROAS dari kempen GMV Max (sama dengan TikTok Ads Manager). Angka hari ini dikemas kini setiap 10–30 minit (10 minit semasa ada LIVE).")}</Note>
          {margin ? (
            <Note>
              {t("Pulang modal & untung anggaran = anggaran: margin kasar {m}%{a}, yuran TikTok Shop MY (komisen ~{c}%, transaksi ~{x}%, RM{p} + SST setiap pesanan; disemak {d}). GMV Max ikut harga sebelum diskaun, jadi untung sebenar mungkin lebih rendah.", {
                m: margin.margin_pct,
                a: margin.affiliate_pct > 0 ? t(", komisen affiliate {v}%", { v: margin.affiliate_pct }) : "",
                c: MY_FEES.commission_pct, x: MY_FEES.transaction_pct, p: MY_FEES.platform_fee_base_rm.toFixed(2),
                d: MY_FEES.reviewed.split("-").reverse().join("/"),
              })}{" "}
              <a href="/profile#margin" className="underline">{t("Ubah di Profil")}</a>
            </Note>
          ) : role === "brand" ? (
            <Note>
              {t("Isi margin kasar di Profil untuk lihat ROI pulang modal & untung anggaran setiap kempen.")}{" "}
              <a href="/profile#margin" className="underline">{t("Tetapkan margin")}</a>
            </Note>
          ) : null}
          {clog && <ChangelogNote s={clog} />}
        </>
      )}

      <HistorySection reloadKey={histKey} />

      {creating && (
        <CreateWizard accounts={data.accounts} initialType={createType} onClose={() => setCreating(false)}
          onDone={() => { reload(); setHistKey((k) => k + 1); }} />
      )}
      {modal && (
        <ActionModal c={modal.c} action={modal.a} creative={modal.creative} session={modal.session} prefill={modal.prefill} onClose={() => setModal(null)}
          onDone={() => { reload(); setHistKey((k) => k + 1); }} />
      )}
    </div>
    </MarginCtx.Provider>
  );
}

export { AdsBalanceChips, ReconnectAdsButton, money, tickAllFirst };
