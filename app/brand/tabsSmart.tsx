"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, CheckCircle2, FilePenLine, FlaskConical, Info, Loader2, Lock, Pause, Pencil, Play,
  Send, SlidersHorizontal, Trash2, X, XCircle, Zap,
} from "lucide-react";
import { CTAS, CTA_LABEL } from "@/lib/adsCtas";
import { fmtNum, fmtRM } from "@/lib/format";
import { useLang, useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { SpAd, SpAdgroup, SpCampaign, SpChange, SpDetail, SpMetric, SpPayload, SpReview } from "@/lib/adsSmart";
import type { SpCreativeExtra } from "@/lib/adsSmartCreative";
import { ErrorBox, Loading, useJson, useEscClose } from "./kit";
import { BeforeAfter, StatusChip, actionLabel, money } from "./tabsAds";
import { AdCreatives, TtamLink } from "./smartCreatives";
import { AccessNote, ProposedNote, commitText, useGateText, type AccessInfo } from "./adsAccessUi";
import { AdgroupSettings } from "./adsManualUi";
import { InfoTip } from "./iklan";

/** The campaign's creative extras (playable videos, identities, forms, per-creative metrics). */
type Extra = { data: SpCreativeExtra | null; loading: boolean };

/**
 * "Kempen TTAM" (tab key run-smart): Upgraded Smart+ campaigns (Leads, Traffic, community interaction, video
 * views, reach) of the brand's ad accounts. Campaign → ad group → ad → creative, each with
 * human-click actions: pause / enable, budget, rename, creative on/off, appeal a rejected ad;
 * Manual ads also: text / CTA / landing URL ("Edit iklan"), and appeal a rejected ad group.
 * Every action is preview → confirm → commit through lib/adsWrite.ts (dry_run = log only).
 */

type Level = "campaign" | "adgroup" | "ad";
type Action = "status" | "budget" | "rename" | "creative_status" | "appeal" | "ad_edit" | "delete";
export type Target = {
  adv: string; level: Level; id: string; name: string; action: Action; currency: string;
  /** Ads → Campaigns rows: MANUAL = regular campaign, SMART = Smart+ (campaign level). Absent = Smart+ drill-down. */
  ctype?: "MANUAL" | "SMART";
  /** status / creative_status: the change to preview straight away. */
  value?: Record<string, unknown>;
  current?: {
    budget?: number | null; name?: string; creative?: string;
    /** Manual ad group (daily): the budget TikTok already has scheduled from 00:00 tomorrow. */
    scheduled?: number | null;
    /** ad_edit (Manual ad): the ad's text / CTA / landing URL now; spark = a TikTok post (its caption is the text). */
    text?: string; cta?: string; ctaDynamic?: boolean; landing?: string; spark?: boolean;
    /** ad_edit (Smart+ ad): every text (≤5) and CTA (≤3) of the ad — the whole list is sent back, so none is lost. */
    smart?: boolean; texts?: string[]; ctas?: string[];
  };
};
/** What "Sebab ditolak" opens: an ad, or (Manual) an ad group. */
export type ReviewTarget = SpAd | Omit<SpAdgroup, "today" | "d7">;

export const OBJECTIVE: Record<string, [string, string]> = {
  LEAD_GENERATION: ["Leads", "bg-violet-100 text-violet-800"],
  TRAFFIC: ["Traffic", "bg-sky-100 text-sky-800"],
  ENGAGEMENT: ["Interaksi komuniti", "bg-pink-100 text-pink-800"],
  VIDEO_VIEWS: ["Tontonan video", "bg-orange-100 text-orange-800"],
  REACH: ["Capaian", "bg-teal-100 text-teal-800"],
  WEB_CONVERSIONS: ["Penukaran web", "bg-slate-100 text-slate-700"],
  APP_PROMOTION: ["Promosi aplikasi", "bg-slate-100 text-slate-700"],
  PRODUCT_SALES: ["Jualan produk", "bg-slate-100 text-slate-700"],
};
export function ObjectiveChip({ o }: { o: string }) {
  const t = useT();
  const [label, tone] = OBJECTIVE[o] ?? [o, "bg-slate-100 text-slate-700"];
  return <span className={`chip ${tone}`}>{t(label)}</span>;
}

function ReviewChip({ r }: { r: SpReview }) {
  const t = useT();
  if (!r) return null;
  const m: Record<string, [string, string]> = {
    approved: [t("Diluluskan"), "bg-emerald-100 text-emerald-800"],
    review: [t("Dalam semakan"), "bg-amber-100 text-amber-900"],
    partial: [t("Lulus sebahagian"), "bg-amber-100 text-amber-900"],
    rejected: [t("Ditolak — tidak ditayang"), "bg-red-100 text-red-800"],
  };
  const [label, tone] = m[r];
  return <span className={`chip ${tone}`}>{label}</span>;
}

const pct = (v: number | null) => (v == null ? "—" : `${fmtNum(v * 100, 2)}%`);
const rmOf = (n: number, per: number | null, cur: string) => (cur === "MYR" || !per ? null : n / per);

export function MetricBlock({ label, m, cur, per }: { label: string; m: SpMetric; cur: string; per: number | null }) {
  const t = useT();
  const rm = rmOf(m.spend, per, cur);
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{label}</p>
      <p className="tabular-nums text-ink">Spend {money(m.spend, cur)}{rm != null && <span className="text-muted-fg"> ≈ {fmtRM(rm)}</span>}</p>
      {m.mixed ? (
        <p className="flex items-center gap-1 tabular-nums text-ink">
          {t("Hasil")} — · {t("Kos/hasil")} —
          <InfoTip label={t("Maksud {h}", { h: t("Hasil") })} text={t("Hasil berbeza matlamat — lihat setiap ad group")} />
        </p>
      ) : (
        <p className="tabular-nums text-ink">{t("Hasil")} {fmtNum(m.results)} · {t("Kos/hasil")} {m.cpr == null ? "—" : money(m.cpr, cur)}</p>
      )}
      <p className="tabular-nums text-muted-fg">{t("Paparan")} {fmtNum(m.impressions)} · {t("Klik")} {fmtNum(m.clicks)} · CTR {pct(m.ctr)}</p>
    </div>
  );
}

export function LastChange({ c }: { c: SpChange | null | undefined }) {
  const t = useT();
  if (!c) return null;
  return (
    <p className="text-xs text-muted-fg">
      {t("Perubahan terakhir")}: {actionLabel(c.action, t)}{c.mode !== "live" && <span className="text-amber-700"> ({t("ujian")})</span>} · {c.at} · <span className="pv">{c.who}</span>
    </p>
  );
}

const BTN = "btn-ghost !px-2.5 !py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

function StatusButton({ status, can, onClick }: { status: string; can: boolean; onClick: () => void }) {
  const t = useT();
  const live = status === "ENABLE";
  return (
    <button type="button" className={BTN} disabled={!can} onClick={onClick}>
      {live ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
      {live ? t("Henti sementara") : t("Aktifkan")}
    </button>
  );
}

/* ── A campaign's ad groups / ads (loaded when opened; Ads → Kempen drawer). Smart+ or, with manual, a regular campaign ── */

export function CampaignDetail({ c, per, can, reloadKey, onAct, onReview, manual }: {
  c: SpCampaign; per: number | null; can: boolean; reloadKey: number;
  onAct: (t: Target) => void; onReview: (adv: string, x: ReviewTarget) => void; manual?: boolean;
}) {
  const t = useT();
  const tx = useText();
  const q = `campaign_id=${encodeURIComponent(c.campaign_id)}&advertiser_id=${encodeURIComponent(c.advertiser_id)}${manual ? "&ctype=MANUAL" : ""}`;
  const { data, loading, error, reload } = useJson<SpDetail>(`/api/brand/ads/smart?${q}&k=${reloadKey}`);
  // Creatives load after the ad list (same campaign, read once it is open; cached on the server).
  const hasAds = !!data && !data.error && data.ads.length > 0;
  const cr = useJson<SpCreativeExtra>(hasAds ? `/api/brand/ads/smart/creatives?${q}` : null);
  const extra: Extra = { data: cr.data, loading: hasAds && cr.loading && !cr.data };
  if (loading && !data) return <div className="mt-3"><Loading /></div>;
  if (error && !data) return <div className="mt-3"><ErrorBox text={error} retry={reload} /></div>;
  if (!data) return null;
  if (data.error) return <p className="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-800">{tx(data.error)}</p>;
  if (!data.adgroups.length) return <p className="mt-3 text-sm text-muted-fg">{t("Tiada ad group dalam kempen ini.")}</p>;
  return (
    <div className="mt-3 space-y-2 border-t border-line pt-3">
      {cr.error && !cr.data && <ErrorBox text={cr.error} retry={cr.reload} />}
      {cr.data && cr.data.notes.length > 0 && (
        <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {cr.data.notes.map((n) => <p key={n}>{tx(n)}</p>)}
        </div>
      )}
      {data.adgroups.map((g) => (
        <AdgroupBlock key={g.adgroup_id} g={g} c={c} per={per} can={can} ads={data.ads.filter((a) => a.adgroup_id === g.adgroup_id)}
          changes={data.last_changes} extra={extra} onAct={onAct} onReview={onReview} manual={manual} />
      ))}
    </div>
  );
}

function AdgroupBlock({ g, c, per, can, ads, changes, extra, onAct, onReview, manual }: {
  g: SpAdgroup; c: SpCampaign; per: number | null; can: boolean; ads: SpAd[]; changes: Record<string, SpChange>; extra: Extra;
  onAct: (t: Target) => void; onReview: (adv: string, x: ReviewTarget) => void; manual?: boolean;
}) {
  const t = useT();
  const base = { adv: c.advertiser_id, currency: c.currency, ...(manual ? { ctype: "MANUAL" as const } : {}) };
  const ownBudget = !c.cbo && g.budget != null;
  return (
    <div className="rounded-lg border border-line bg-slate-50/70 p-2.5 sm:p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">Ad group</p>
          <p className="pv break-words font-semibold text-ink">{g.name}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
            <StatusChip s={g.status} />
            {(g.review === "rejected" || g.review === "review") && <ReviewChip r={g.review} />}
            {g.optimization_goal && <span>{t("Matlamat")}: {g.optimization_goal}</span>}
            <span>· {t("Bajet")}: {ownBudget ? money(g.budget, c.currency) : t("ikut kempen")}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <StatusButton status={g.status} can={can} onClick={() => onAct({ ...base, level: "adgroup", id: g.adgroup_id, name: g.name, action: "status",
            value: { operation_status: g.status === "ENABLE" ? "DISABLE" : "ENABLE", parent_active: c.status === "ENABLE" } })} />
          {ownBudget && (
            <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, level: "adgroup", id: g.adgroup_id, name: g.name, action: "budget", current: { budget: g.budget, scheduled: g.info?.scheduled_budget ?? null } })}>
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet")}
            </button>
          )}
          <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, level: "adgroup", id: g.adgroup_id, name: g.name, action: "rename", current: { name: g.name } })}>
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Nama")}
          </button>
          {manual && g.review === "rejected" && (
            <>
              <button type="button" className={BTN} onClick={() => onReview(c.advertiser_id, g)}>
                <Info className="h-3.5 w-3.5" aria-hidden="true" />{t("Sebab ditolak")}
              </button>
              <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, level: "adgroup", id: g.adgroup_id, name: g.name, action: "appeal" })}>
                <Send className="h-3.5 w-3.5" aria-hidden="true" />{t("Rayu")}
              </button>
            </>
          )}
        </div>
      </div>
      {g.info && <AdgroupSettings info={g.info} bidType={g.bid_type} cur={c.currency} />}
      <div className="mt-2 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
        <MetricBlock label={t("Hari ini")} m={g.today} cur={c.currency} per={per} />
        <MetricBlock label={t("7 hari")} m={g.d7} cur={c.currency} per={per} />
      </div>
      <LastChange c={changes[g.adgroup_id]} />
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-fg"><span>ID {g.adgroup_id}</span><TtamLink adv={c.advertiser_id} /></p>
      <div className="mt-2 space-y-2">
        {ads.length ? ads.map((a) => <AdBlock key={a.ad_id} a={a} c={c} parentOn={c.status === "ENABLE" && g.status === "ENABLE"} per={per} can={can} change={changes[a.ad_id]} extra={extra} onAct={onAct} onReview={onReview} />)
          : <p className="text-xs text-muted-fg">{t("Tiada iklan dalam ad group ini.")}</p>}
      </div>
    </div>
  );
}

function AdBlock({ a, c, parentOn, per, can, change, extra, onAct, onReview }: {
  a: SpAd; c: SpCampaign; parentOn: boolean; per: number | null; can: boolean; change: SpChange | undefined; extra: Extra;
  onAct: (t: Target) => void; onReview: (adv: string, x: ReviewTarget) => void;
}) {
  const t = useT();
  const base = { adv: c.advertiser_id, currency: c.currency, level: "ad" as const, id: a.ad_id, name: a.name,
    ...(a.manual ? { ctype: "MANUAL" as const } : {}) };
  return (
    <div className="rounded-lg border border-line bg-white p-2.5 sm:p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{t("Iklan")}</p>
          <p className="pv break-words font-semibold text-ink">{a.name}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
            {a.review === "rejected" ? <><ReviewChip r={a.review} /><StatusChip s={a.status} /></> : <><StatusChip s={a.status} /><ReviewChip r={a.review} /></>}<span>ID {a.ad_id}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <StatusButton status={a.status} can={can} onClick={() => onAct({ ...base, action: "status",
            value: { operation_status: a.status === "ENABLE" ? "DISABLE" : "ENABLE", parent_active: parentOn } })} />
          {a.review === "rejected" && (
            <>
              <button type="button" className={BTN} onClick={() => onReview(c.advertiser_id, a)}>
                <Info className="h-3.5 w-3.5" aria-hidden="true" />{t("Sebab ditolak")}
              </button>
              <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, action: "appeal" })}>
                <Send className="h-3.5 w-3.5" aria-hidden="true" />{t("Rayu")}
              </button>
            </>
          )}
          <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, action: "rename", current: { name: a.name } })}>
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Nama")}
          </button>
          {!a.manual && (!a.creatives.every((cr) => cr.tiktok_item_id) || !!a.ctas?.length || !!a.landing?.length) && (
            <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, action: "ad_edit", current: {
              smart: true, texts: a.texts ?? [], ctas: a.ctas ?? [], ctaDynamic: !!a.cta_dynamic, landing: a.landing?.[0] ?? "",
              spark: a.creatives.length > 0 && a.creatives.every((cr) => cr.tiktok_item_id),
            } })}>
              <FilePenLine className="h-3.5 w-3.5" aria-hidden="true" />{t("Edit iklan")}
            </button>
          )}
          {a.manual && (
            <>
              {/* A Spark post with no CTA and no landing page has nothing editable (its caption belongs to the post). */}
              {(!a.creatives[0]?.tiktok_item_id || !!a.ctas?.length || !!a.cta_dynamic || !!a.landing?.length) && (
                <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, action: "ad_edit", current: {
                  text: a.texts?.[0] ?? "", cta: a.ctas?.[0] ?? "", ctaDynamic: !!a.cta_dynamic, landing: a.landing?.[0] ?? "",
                  spark: !!a.creatives[0]?.tiktok_item_id,
                } })}>
                  <FilePenLine className="h-3.5 w-3.5" aria-hidden="true" />{t("Edit iklan")}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {a.today && a.d7 && (
        <div className="mt-2 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <MetricBlock label={t("Hari ini")} m={a.today} cur={c.currency} per={per} />
          <MetricBlock label={t("7 hari")} m={a.d7} cur={c.currency} per={per} />
        </div>
      )}
      <AdCreatives a={a} adv={c.advertiser_id} cur={c.currency} extra={extra.data} extraLoading={extra.loading} can={can}
        onToggle={(cr, on) => onAct({ ...base, action: "creative_status", current: { creative: cr.label },
          value: { material_id: cr.material_id, operation_status: on ? "DISABLE" : "ENABLE" } })} />
      <LastChange c={change} />
    </div>
  );
}

/* ── Action modal: form → review → done ─────────────────────────── */

type Preview = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[];
  request: { path: string; body: unknown }; gate: SpPayload["gate"]; source: string; currency: string; access?: AccessInfo;
};
type Result = { status: "dry_run" | "ok" | "error" | "blocked" | "proposed"; mode: string; code: number | null; message: string | null; requestId: string | null; verified: unknown };

async function postAction(body: Record<string, unknown>) {
  const r = await fetch("/api/brand/ads/smart/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { ok: r.ok, d: await r.json().catch(() => ({})) };
}

function titleOf(x: Target, t: TFn) {
  if (x.action === "status") {
    const on = x.value?.operation_status === "ENABLE";
    return x.level === "campaign" ? (on ? t("Aktifkan kempen") : t("Henti sementara kempen"))
      : x.level === "adgroup" ? (on ? t("Aktifkan ad group") : t("Henti sementara ad group"))
      : on ? t("Aktifkan iklan") : t("Henti sementara iklan");
  }
  if (x.action === "creative_status") return x.value?.operation_status === "ENABLE" ? t("Hidupkan kreatif") : t("Matikan kreatif");
  if (x.action === "appeal") return x.level === "adgroup" ? t("Rayu ad group yang ditolak") : t("Rayu iklan yang ditolak");
  if (x.action === "ad_edit") return t("Edit iklan");
  if (x.action === "budget") return x.level === "campaign" ? t("Bajet kempen") : t("Bajet ad group");
  if (x.action === "delete") return t("Padam kempen");
  return x.level === "campaign" ? t("Nama kempen") : x.level === "adgroup" ? t("Nama ad group") : t("Nama iklan");
}

export function SmartModal({ x, onClose, onDone }: { x: Target; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const [phase, setPhase] = useState<"form" | "review" | "done">("form");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pv, setPv] = useState<Preview | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [value, setValue] = useState<Record<string, unknown>>({});
  const [budget, setBudget] = useState("");
  const [name, setName] = useState(x.current?.name ?? x.name);
  const [reason, setReason] = useState("");
  const [text, setText] = useState(x.current?.text ?? "");
  const [cta, setCta] = useState(x.current?.cta ?? "");
  const [landing, setLanding] = useState(x.current?.landing ?? "");
  const [textsBlock, setTextsBlock] = useState((x.current?.texts ?? []).join("\n"));
  const [ctaList, setCtaList] = useState<string[]>(x.current?.ctas ?? []);
  const [confirmName, setConfirmName] = useState("");
  const ids = { advertiser_id: x.adv, level: x.level, object_id: x.id, action: x.action, ...(x.ctype ? { ctype: x.ctype } : {}) };
  // Status switches and an inline budget edit (value given) go straight to the review.
  const instant = x.action === "status" || x.action === "creative_status" || (x.action === "budget" && x.value?.budget != null);

  const preview = useCallback(async (v: Record<string, unknown>) => {
    setBusy(true); setErr("");
    try {
      const { ok, d } = await postAction({ ...ids, step: "preview", value: v });
      if (!ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menyemak perubahan."));
      setValue(v); setPv(d); setPhase("review");
    } catch (e: any) {
      setErr(e?.message || t("Gagal menyemak perubahan."));
    } finally {
      setBusy(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x.adv, x.level, x.id, x.action, t, tx]);

  useEffect(() => {
    if (instant) preview(x.value ?? {});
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
    if (x.action === "budget") preview({ budget: budget.trim() === "" ? null : Number(budget) });
    else if (x.action === "rename") preview({ name });
    else if (x.action === "appeal") preview({ reason });
    else if (x.action === "delete") preview({ confirm_name: confirmName });
    else if (x.action === "ad_edit" && x.current?.smart) preview({
      ...(x.current.spark && !(x.current.texts ?? []).length ? {} : { texts: textsBlock.split("\n").map((l) => l.trim()).filter(Boolean) }),
      ...(ctaList.length ? { ctas: ctaList } : {}), ...(x.current.landing ? { landing } : {}),
    });
    else if (x.action === "ad_edit") preview({ ...(x.current?.spark ? {} : { text }), ...(cta ? { cta } : {}), ...(x.current?.landing ? { landing } : {}) });
  };

  const title = titleOf(x, t);
  const danger = (x.action === "status" && x.value?.operation_status === "DISABLE") || x.action === "delete";
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="flex max-h-[94vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-extrabold text-ink">{title}</p>
            <p className="pv break-words text-xs text-muted-fg">{x.name}{x.current?.creative && <> · {x.current.creative}</>}</p>
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} disabled={busy} aria-label={t("Tutup")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800">{err}</p>}

          {phase === "form" && instant && busy && (
            <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca data terkini…")}</p>
          )}
          {phase === "form" && x.action === "budget" && (
            <>
              <div className="rounded-lg bg-slate-50 px-3 py-2">
                <p className="text-xs text-muted-fg">{t("Bajet sekarang")}</p>
                <p className="font-bold tabular-nums text-ink">{x.current?.scheduled != null
                  ? t("{a} hari ini · {b} mulai esok", { a: money(x.current?.budget ?? null, x.currency), b: money(x.current.scheduled, x.currency) })
                  : money(x.current?.budget ?? null, x.currency)}</p>
              </div>
              <label className="block">
                <span className="label">{t("Bajet baharu ({c})", { c: x.currency })}</span>
                <input className="input" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)}
                  placeholder={x.current?.budget != null ? String(x.current.budget) : ""} />
              </label>
            </>
          )}
          {phase === "form" && x.action === "rename" && (
            <label className="block">
              <span className="label">{t("Nama baharu")}</span>
              <input className="input pv" value={name} maxLength={512} onChange={(e) => setName(e.target.value)} />
              <span className="text-xs text-muted-fg">{t("Maksimum 512 aksara, tanpa emoji.")}</span>
            </label>
          )}
          {phase === "form" && x.action === "ad_edit" && x.current?.smart && (
            <>
              {x.current.spark && !(x.current.texts ?? []).length ? (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-muted-fg">{t("Iklan Spark guna kapsyen siaran TikTok itu sendiri — teksnya tidak boleh diubah melalui iklan.")}</p>
              ) : (
                <label className="block">
                  <span className="label">{t("Teks iklan (satu baris satu teks, maksimum 5)")}</span>
                  <textarea className="input pv min-h-[90px]" value={textsBlock} onChange={(e) => setTextsBlock(e.target.value)} />
                  <span className="text-xs text-muted-fg">{t("Setiap teks maksimum 100 aksara, tanpa emoji.")} {t("{n} teks", { n: textsBlock.split("\n").filter((l) => l.trim()).length })}</span>
                </label>
              )}
              {x.current.ctaDynamic ? (
                <p className="text-xs text-muted-fg">{t("CTA dinamik (dipilih automatik oleh TikTok) — tidak diubah di sini.")}</p>
              ) : ctaList.length > 0 && (
                <div className="space-y-1.5">
                  <span className="label">{t("Butang tindakan (CTA)")}</span>
                  {ctaList.map((c0, i) => (
                    <select key={i} className="input" value={c0} onChange={(e) => setCtaList(ctaList.map((v, j) => (j === i ? e.target.value : v)))}>
                      {[...new Set([c0, ...CTAS])].map((c) => (
                        <option key={c} value={c}>{CTA_LABEL[c] ? `${t(CTA_LABEL[c])} (${c})` : c}</option>
                      ))}
                    </select>
                  ))}
                </div>
              )}
              {x.current.landing ? (
                <label className="block">
                  <span className="label">{t("Laman destinasi")}</span>
                  <input className="input pv" inputMode="url" value={landing} onChange={(e) => setLanding(e.target.value)} />
                  <span className="text-xs text-muted-fg">{t("URL penuh bermula dengan https://.")}</span>
                </label>
              ) : (
                <p className="text-xs text-muted-fg">{t("Iklan ini tiada laman destinasi (contohnya borang atau profil).")}</p>
              )}
              <p className="text-xs text-muted-fg">{t("Hanya teks, CTA dan laman destinasi dihantar; video iklan tidak disentuh.")}</p>
            </>
          )}
          {phase === "form" && x.action === "ad_edit" && !x.current?.smart && (
            <>
              {x.current?.spark ? (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-muted-fg">{t("Iklan Spark guna kapsyen siaran TikTok itu sendiri — teksnya tidak boleh diubah melalui iklan.")}</p>
              ) : (
                <label className="block">
                  <span className="label">{t("Teks iklan")}</span>
                  <textarea className="input pv min-h-[70px]" value={text} maxLength={100} onChange={(e) => setText(e.target.value)} />
                  <span className="text-xs text-muted-fg">{t("Maksimum 100 aksara, tanpa emoji.")} {text.length}/100</span>
                </label>
              )}
              {(x.current?.cta || x.current?.ctaDynamic) && (
                <label className="block">
                  <span className="label">{t("Butang tindakan (CTA)")}</span>
                  <select className="input" value={cta} onChange={(e) => setCta(e.target.value)}>
                    {!x.current?.cta && <option value="">{t("Dinamik (dipilih TikTok)")}</option>}
                    {[...new Set([...(x.current?.cta ? [x.current.cta] : []), ...CTAS])].map((c) => (
                      <option key={c} value={c}>{CTA_LABEL[c] ? `${t(CTA_LABEL[c])} (${c})` : c}</option>
                    ))}
                  </select>
                </label>
              )}
              {x.current?.landing ? (
                <label className="block">
                  <span className="label">{t("Laman destinasi")}</span>
                  <input className="input pv" inputMode="url" value={landing} onChange={(e) => setLanding(e.target.value)} />
                  <span className="text-xs text-muted-fg">{t("URL penuh bermula dengan https://.")}</span>
                </label>
              ) : (
                <p className="text-xs text-muted-fg">{t("Iklan ini tiada laman destinasi (contohnya borang atau profil).")}</p>
              )}
              <p className="text-xs text-muted-fg">{t("Hanya medan yang anda ubah dihantar sebagai perubahan; tetapan lain iklan dihantar semula seperti sedia ada.")}</p>
            </>
          )}
          {phase === "form" && x.action === "delete" && (
            <>
              <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                <Trash2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Padam tidak boleh dibatalkan — kempen, ad group dan iklan di bawahnya berhenti terus dan tidak boleh dihidupkan semula.")}
              </p>
              <label className="block">
                <span className="label">{t("Taip nama kempen untuk sahkan")}</span>
                <input className="input pv" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={x.name}
                  autoComplete="off" spellCheck={false} />
                <span className="pv break-all text-xs text-muted-fg">{x.name}</span>
              </label>
            </>
          )}
          {phase === "form" && x.action === "appeal" && (
            <label className="block">
              <span className="label">{t("Sebab rayuan")}</span>
              <textarea className="input min-h-[110px]" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)}
                placeholder={t("Terangkan kenapa iklan ini patut diluluskan, atau apa yang sudah dibetulkan.")} />
              <span className="text-xs text-muted-fg">{t("Semak \"Sebab ditolak\" dahulu supaya rayuan menjawab sebab TikTok.")}</span>
            </label>
          )}

          {phase === "review" && pv && (
            <>
              <p className="font-semibold text-ink">{t("Semak perubahan sebelum sahkan")}</p>
              <BeforeAfter before={pv.before} after={pv.after} cur={pv.currency} />
              {pv.warnings.length > 0 && (
                <ul className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  {pv.warnings.map((w) => (
                    <li key={w} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{tx(w)}</li>
                  ))}
                </ul>
              )}
              {pv.source === "demo" && <p className="text-xs text-muted-fg">{t("Nilai \"sebelum\" ialah data demo.")}</p>}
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
                  <Zap className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Selepas disahkan, perubahan ini dihantar terus ke TikTok.")}
                </p>
              )}
            </>
          )}

          {phase === "done" && res && (
            <div className="space-y-2">
              {res.status === "proposed" && <ProposedNote />}
              {res.status === "dry_run" && (
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Direkod dalam log (mod ujian). Tiada perubahan dihantar ke TikTok.")}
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
              {res.status === "ok" && <EditCheck v={res.verified} />}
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
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => (instant ? onClose() : (setPhase("form"), setErr("")))}>
                {instant ? t("Batal") : t("Kembali")}
              </button>
              <button type="button" className={`btn ${danger ? "!bg-red-600 hover:!bg-red-700" : ""}`} disabled={busy || !pv?.gate.allowed || pv?.access?.decision === "deny"} onClick={commit}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{commitText(pv?.access, x.action === "appeal" ? t("Hantar rayuan") : x.action === "delete" ? t("Padam kempen") : t("Sahkan"), t)}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>
              {!instant && (
                <button type="button" className={`btn ${x.action === "delete" ? "!bg-red-600 hover:!bg-red-700" : ""}`}
                  disabled={busy || (x.action === "delete" && confirmName.trim() !== x.name.trim())} onClick={submitForm}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Semak perubahan")}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** After a live Manual edit: TikTok's object read again — the change is there and nothing else moved. */
function EditCheck({ v }: { v: unknown }) {
  const t = useT();
  const r = v as { applied?: boolean; changed?: string[] } | null;
  if (!r || typeof r.applied !== "boolean" || !Array.isArray(r.changed)) return null;
  if (r.applied && !r.changed.length)
    return <p className="text-xs text-emerald-800">{t("Dibaca semula dari TikTok: hanya medan yang diminta berubah.")}</p>;
  return (
    <div className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
      {!r.applied && <p>{t("Bacaan semula TikTok belum menunjukkan perubahan ini — semak semula sebentar lagi.")}</p>}
      {r.changed.length > 0 && <p>{t("Bacaan semula TikTok: tetapan ini turut berubah — semak ad group / iklan ini: {f}", { f: r.changed.join(", ") })}</p>}
    </div>
  );
}

/* ── Why rejected (read only) ───────────────────────────────────── */

export function ReviewModal({ adv, ad, onClose }: { adv: string; ad: ReviewTarget; onClose: () => void }) {
  const t = useT();
  const tx = useText();
  const lang = useLang();
  // A Manual ad group has no ad_id (its review info comes from /adgroup/review_info/).
  const obj = "ad_id" in ad ? `ad_id=${encodeURIComponent(ad.ad_id)}${ad.manual ? "&ctype=MANUAL" : ""}` : `adgroup_id=${encodeURIComponent(ad.adgroup_id)}&ctype=MANUAL`;
  const { data, loading, error, reload } = useJson<{ reasons: string[]; suggestions: string[]; source: string }>(
    `/api/brand/ads/smart/review?${obj}&advertiser_id=${encodeURIComponent(adv)}&lang=${lang === "en" ? "en" : "ms"}`);
  useEscClose(onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("Sebab ditolak")}
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-extrabold text-ink">{t("Sebab ditolak")}</p>
            <p className="pv break-words text-xs text-muted-fg">{ad.name}</p>
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {loading && !data && <Loading />}
          {error && !data && <ErrorBox text={tx(error)} retry={reload} />}
          {data && (
            <>
              {data.reasons.length ? (
                <div>
                  <p className="font-semibold text-ink">{t("Sebab")}</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-ink">{data.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
              ) : <p className="text-muted-fg">{t("TikTok tidak memberi sebab terperinci untuk iklan ini.")}</p>}
              {data.suggestions.length > 0 && (
                <div>
                  <p className="font-semibold text-ink">{t("Cadangan TikTok")}</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-ink">{data.suggestions.map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
              )}
              {data.source === "demo" && <p className="text-xs text-muted-fg">{t("Contoh data demo.")}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

