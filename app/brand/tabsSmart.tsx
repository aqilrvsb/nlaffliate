"use client";

import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, FlaskConical, Info, Loader2, Lock, Pause, Pencil, Play, Plug,
  RefreshCw, Search, Send, SlidersHorizontal, X, XCircle, Zap,
} from "lucide-react";
import { fmtNum, fmtRM } from "@/lib/format";
import { useLang, useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { SpAccount, SpAd, SpAdgroup, SpCampaign, SpChange, SpDetail, SpMetric, SpPayload, SpReview } from "@/lib/adsSmart";
import type { SpCreativeExtra } from "@/lib/adsSmartCreative";
import { Beginner, ErrorBox, Loading, Note, useJson } from "./kit";
import { BeforeAfter, GateCard, HistorySection, ModeBanner, ReconnectAdsButton, StatusChip, actionLabel, money } from "./tabsAds";
import { AdCreatives, TtamLink } from "./smartCreatives";
import { AccessNote, ProposedNote, ProposalsPanel, commitText, useGateText, type AccessInfo } from "./adsAccessUi";

/** The campaign's creative extras (playable videos, identities, forms, per-creative metrics). */
type Extra = { data: SpCreativeExtra | null; loading: boolean };

/**
 * "Run Iklan TTAM" (tab key run-smart): Upgraded Smart+ campaigns (Leads, Traffic, community interaction, video
 * views, reach) of the brand's ad accounts. Campaign → ad group → ad → creative, each with
 * human-click actions: pause / enable, budget, rename, creative on/off, appeal a rejected ad.
 * Every action is preview → confirm → commit through lib/adsWrite.ts (dry_run = log only).
 */

type Level = "campaign" | "adgroup" | "ad";
type Action = "status" | "budget" | "rename" | "creative_status" | "appeal";
type Target = {
  adv: string; level: Level; id: string; name: string; action: Action; currency: string;
  /** status / creative_status: the change to preview straight away. */
  value?: Record<string, unknown>;
  current?: { budget?: number | null; name?: string; creative?: string };
};

const OBJECTIVE: Record<string, [string, string]> = {
  LEAD_GENERATION: ["Leads", "bg-violet-100 text-violet-800"],
  TRAFFIC: ["Traffic", "bg-sky-100 text-sky-800"],
  ENGAGEMENT: ["Interaksi komuniti", "bg-pink-100 text-pink-800"],
  VIDEO_VIEWS: ["Tontonan video", "bg-orange-100 text-orange-800"],
  REACH: ["Capaian", "bg-teal-100 text-teal-800"],
  WEB_CONVERSIONS: ["Penukaran web", "bg-slate-100 text-slate-700"],
  APP_PROMOTION: ["Promosi aplikasi", "bg-slate-100 text-slate-700"],
  PRODUCT_SALES: ["Jualan produk", "bg-slate-100 text-slate-700"],
};
function ObjectiveChip({ o }: { o: string }) {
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

function MetricBlock({ label, m, cur, per }: { label: string; m: SpMetric; cur: string; per: number | null }) {
  const t = useT();
  const rm = rmOf(m.spend, per, cur);
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{label}</p>
      <p className="tabular-nums text-ink">Spend {money(m.spend, cur)}{rm != null && <span className="text-muted-fg"> ≈ {fmtRM(rm)}</span>}</p>
      <p className="tabular-nums text-ink">{t("Hasil")} {fmtNum(m.results)} · {t("Kos/hasil")} {m.cpr == null ? "—" : money(m.cpr, cur)}</p>
      <p className="tabular-nums text-muted-fg">{t("Paparan")} {fmtNum(m.impressions)} · {t("Klik")} {fmtNum(m.clicks)} · CTR {pct(m.ctr)}</p>
    </div>
  );
}

function LastChange({ c }: { c: SpChange | null | undefined }) {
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
      {live ? t("Jeda") : t("Aktifkan")}
    </button>
  );
}

/* ── Campaign card + its ad groups / ads (loaded when opened) ───── */

function CampaignCard({ c, acc, can, reloadKey, onAct, onReview }: {
  c: SpCampaign; acc: SpAccount | undefined; can: boolean; reloadKey: number;
  onAct: (t: Target) => void; onReview: (adv: string, ad: SpAd) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { beginner } = useContext(Beginner);
  const [adv, setAdv] = useState(false);
  const per = acc?.per_myr ?? null;
  const base = { adv: c.advertiser_id, currency: c.currency };
  const rename = (
    <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, level: "campaign", id: c.campaign_id, name: c.name, action: "rename", current: { name: c.name } })}>
      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Nama")}
    </button>
  );
  return (
    <div className="rounded-xl border border-line bg-white/60 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-64">
          <p className="pv break-words font-semibold text-ink">{c.name}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
            <ObjectiveChip o={c.objective} /><StatusChip s={c.status} />
            <span>ID {c.campaign_id}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <StatusButton status={c.status} can={can} onClick={() => onAct({ ...base, level: "campaign", id: c.campaign_id, name: c.name, action: "status",
            value: { operation_status: c.status === "ENABLE" ? "DISABLE" : "ENABLE" } })} />
          {c.cbo && (
            <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, level: "campaign", id: c.campaign_id, name: c.name, action: "budget", current: { budget: c.budget } })}>
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet")}
            </button>
          )}
          {beginner ? (
            <button type="button" className={BTN} aria-expanded={adv} onClick={() => setAdv((v) => !v)}>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${adv ? "rotate-180" : ""}`} aria-hidden="true" />{t("Tetapan lanjutan")}
            </button>
          ) : rename}
        </div>
      </div>
      {beginner && adv && <div className="mt-2 flex flex-wrap justify-end gap-1.5 border-t border-line/60 pt-2">{rename}</div>}
      <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">{t("Bajet")}</p>
          <p className="tabular-nums text-ink">{c.cbo ? money(c.budget, c.currency) : t("Di peringkat ad group")}</p>
          {c.cbo && c.budget != null && rmOf(c.budget, per, c.currency) != null && <p className="tabular-nums text-muted-fg">≈ {fmtRM(rmOf(c.budget, per, c.currency)!)}</p>}
        </div>
        <MetricBlock label={t("Hari ini")} m={c.today} cur={c.currency} per={per} />
        <MetricBlock label={t("7 hari")} m={c.d7} cur={c.currency} per={per} />
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <LastChange c={c.last_change} />
          <TtamLink adv={c.advertiser_id} />
        </div>
        <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
          {open ? t("Sembunyi ad group & iklan") : t("Lihat ad group & iklan")}
        </button>
      </div>
      {open && <CampaignDetail c={c} per={per} can={can} reloadKey={reloadKey} onAct={onAct} onReview={onReview} />}
    </div>
  );
}

function CampaignDetail({ c, per, can, reloadKey, onAct, onReview }: {
  c: SpCampaign; per: number | null; can: boolean; reloadKey: number;
  onAct: (t: Target) => void; onReview: (adv: string, ad: SpAd) => void;
}) {
  const t = useT();
  const tx = useText();
  const q = `advertiser_id=${encodeURIComponent(c.advertiser_id)}&campaign_id=${encodeURIComponent(c.campaign_id)}`;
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
          changes={data.last_changes} extra={extra} onAct={onAct} onReview={onReview} />
      ))}
    </div>
  );
}

function AdgroupBlock({ g, c, per, can, ads, changes, extra, onAct, onReview }: {
  g: SpAdgroup; c: SpCampaign; per: number | null; can: boolean; ads: SpAd[]; changes: Record<string, SpChange>; extra: Extra;
  onAct: (t: Target) => void; onReview: (adv: string, ad: SpAd) => void;
}) {
  const t = useT();
  const base = { adv: c.advertiser_id, currency: c.currency };
  const ownBudget = !c.cbo && g.budget != null;
  return (
    <div className="rounded-lg border border-line bg-slate-50/70 p-2.5 sm:p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-fg">Ad group</p>
          <p className="pv break-words font-semibold text-ink">{g.name}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
            <StatusChip s={g.status} />
            {g.optimization_goal && <span>{t("Matlamat")}: {g.optimization_goal}</span>}
            <span>· {t("Bajet")}: {ownBudget ? money(g.budget, c.currency) : t("ikut kempen")}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <StatusButton status={g.status} can={can} onClick={() => onAct({ ...base, level: "adgroup", id: g.adgroup_id, name: g.name, action: "status",
            value: { operation_status: g.status === "ENABLE" ? "DISABLE" : "ENABLE" } })} />
          {ownBudget && (
            <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, level: "adgroup", id: g.adgroup_id, name: g.name, action: "budget", current: { budget: g.budget } })}>
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Bajet")}
            </button>
          )}
          <button type="button" className={BTN} disabled={!can} onClick={() => onAct({ ...base, level: "adgroup", id: g.adgroup_id, name: g.name, action: "rename", current: { name: g.name } })}>
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />{t("Nama")}
          </button>
        </div>
      </div>
      <div className="mt-2 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
        <MetricBlock label={t("Hari ini")} m={g.today} cur={c.currency} per={per} />
        <MetricBlock label={t("7 hari")} m={g.d7} cur={c.currency} per={per} />
      </div>
      <LastChange c={changes[g.adgroup_id]} />
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-fg"><span>ID {g.adgroup_id}</span><TtamLink adv={c.advertiser_id} /></p>
      <div className="mt-2 space-y-2">
        {ads.length ? ads.map((a) => <AdBlock key={a.ad_id} a={a} c={c} can={can} change={changes[a.ad_id]} extra={extra} onAct={onAct} onReview={onReview} />)
          : <p className="text-xs text-muted-fg">{t("Tiada iklan dalam ad group ini.")}</p>}
      </div>
    </div>
  );
}

function AdBlock({ a, c, can, change, extra, onAct, onReview }: {
  a: SpAd; c: SpCampaign; can: boolean; change: SpChange | undefined; extra: Extra;
  onAct: (t: Target) => void; onReview: (adv: string, ad: SpAd) => void;
}) {
  const t = useT();
  const base = { adv: c.advertiser_id, currency: c.currency, level: "ad" as const, id: a.ad_id, name: a.name };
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
            value: { operation_status: a.status === "ENABLE" ? "DISABLE" : "ENABLE" } })} />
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
        </div>
      </div>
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
    return x.level === "campaign" ? (on ? t("Aktifkan kempen") : t("Jeda kempen"))
      : x.level === "adgroup" ? (on ? t("Aktifkan ad group") : t("Jeda ad group"))
      : on ? t("Aktifkan iklan") : t("Jeda iklan");
  }
  if (x.action === "creative_status") return x.value?.operation_status === "ENABLE" ? t("Hidupkan kreatif") : t("Matikan kreatif");
  if (x.action === "appeal") return t("Rayu iklan yang ditolak");
  if (x.action === "budget") return x.level === "campaign" ? t("Bajet kempen") : t("Bajet ad group");
  return x.level === "campaign" ? t("Nama kempen") : t("Nama ad group");
}

function SmartModal({ x, onClose, onDone }: { x: Target; onClose: () => void; onDone: () => void }) {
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
  const ids = { advertiser_id: x.adv, level: x.level, object_id: x.id, action: x.action };
  const instant = x.action === "status" || x.action === "creative_status";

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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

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
  };

  const title = titleOf(x, t);
  const danger = x.action === "status" && x.value?.operation_status === "DISABLE";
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
                <p className="font-bold tabular-nums text-ink">{money(x.current?.budget ?? null, x.currency)}</p>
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
                    <li key={w} className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{w}</li>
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
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{commitText(pv?.access, x.action === "appeal" ? t("Hantar rayuan") : t("Sahkan"), t)}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>
              {!instant && (
                <button type="button" className="btn" disabled={busy} onClick={submitForm}>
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

/* ── Why rejected (read only) ───────────────────────────────────── */

function ReviewModal({ adv, ad, onClose }: { adv: string; ad: SpAd; onClose: () => void }) {
  const t = useT();
  const tx = useText();
  const lang = useLang();
  const { data, loading, error, reload } = useJson<{ reasons: string[]; suggestions: string[]; source: string }>(
    `/api/brand/ads/smart/review?advertiser_id=${encodeURIComponent(adv)}&ad_id=${encodeURIComponent(ad.ad_id)}&lang=${lang === "en" ? "en" : "ms"}`);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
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

/* ── The tab ────────────────────────────────────────────────────── */

export function RunSmartTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<SpPayload>("/api/brand/ads/smart");
  const [obj, setObj] = useState("ALL");
  const [q, setQ] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [modal, setModal] = useState<Target | null>(null);
  const [review, setReview] = useState<{ adv: string; ad: SpAd } | null>(null);
  const [histKey, setHistKey] = useState(0);

  const objectives = useMemo(() => [...new Set((data?.campaigns ?? []).map((c) => c.objective))], [data]);
  const { campaigns, hidden } = useMemo(() => {
    const s = q.trim().toLowerCase();
    const match = (data?.campaigns ?? []).filter((c) => (obj === "ALL" || c.objective === obj)
      && (!s || c.name.toLowerCase().includes(s) || c.campaign_id.includes(s)));
    const recent = match.filter((c) => c.status === "ENABLE" || c.d7.spend > 0);
    return { campaigns: showAll || s ? match : recent, hidden: showAll || s ? 0 : match.length - recent.length };
  }, [data, obj, q, showAll]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!data) return null;

  const can = data.gate.allowed;
  const locked = !data.demo && !data.scope.ok;
  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold text-muted-fg">{t("Iklan TikTok Ads Manager (Smart+) — Leads, Traffic, Interaksi, Tontonan video, Capaian")}</p>
      <ModeBanner mode={data.mode} demo={data.demo} />
      <div className="flex items-start gap-2 rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900">
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>{t("Iklan TTAM di sini ialah kempen Smart+ bukan-Shop. Ia tidak boleh menjual produk TikTok Shop — untuk jualan Shop guna Run Iklan GMV.")}</p>
      </div>
      <GateCard gate={data.gate} goTab={goTab} />
      <ProposalsPanel platform="smart_plus" onChanged={reload} />

      {!data.accounts.length ? (
        <div className="glass rounded-2xl p-8 text-center">
          <Plug className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
          <p className="font-semibold text-ink">{t("Tiada akaun iklan dipilih")}</p>
          <p className="mx-auto mb-4 max-w-md text-sm text-muted-fg">{t("Sambung dan pilih akaun iklan TikTok di tab Sambungan.")}</p>
          <button type="button" className="btn" onClick={() => goTab("sambungan")}><Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}</button>
        </div>
      ) : locked ? (
        <div className="glass rounded-2xl p-6 text-center">
          <Lock className="mx-auto mb-3 h-8 w-8 text-amber-600" aria-hidden="true" />
          <p className="font-semibold text-ink">{t("Kempen TTAM belum boleh dibaca")}</p>
          <p className="mx-auto mb-4 max-w-md text-sm text-muted-fg">{t("Token TikTok akaun iklan ini dibuat sebelum kebenaran Smart+ diluluskan. Sambung semula akaun iklan TikTok untuk melihat dan mengurus kempen TTAM.")}</p>
          <div className="flex justify-center"><ReconnectAdsButton /></div>
          <p className="mt-2 text-xs text-muted-fg">{t("Semua data dan sejarah dikekalkan — hanya token ditukar.")}</p>
        </div>
      ) : (
        <>
          <div className="glass flex flex-wrap items-center gap-2 rounded-2xl p-3">
            {objectives.length > 1 && (
              <div className="flex flex-wrap rounded-xl border border-line bg-white/70 p-0.5" role="group" aria-label={t("Objektif")}>
                {["ALL", ...objectives].map((k) => (
                  <button key={k} type="button" aria-pressed={obj === k}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${obj === k ? "bg-primary text-primary-fg" : "text-ink"}`}
                    onClick={() => setObj(k)}>
                    {k === "ALL" ? t("Semua") : t(OBJECTIVE[k]?.[0] ?? k)}
                  </button>
                ))}
              </div>
            )}
            <label className="relative min-w-0 flex-1 basis-48">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
              <input className="input !py-1.5 !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari kempen atau ID")} aria-label={t("Cari kempen atau ID")} />
            </label>
            <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={reload} disabled={loading}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />{t("Muat semula")}
            </button>
          </div>

          {(hidden > 0 || showAll) && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-fg">
              <span>{showAll ? t("Semua kempen TTAM ditunjukkan.") : t("Ditunjukkan: kempen aktif atau berbelanja dalam 7 hari. {n} kempen lain disembunyikan.", { n: hidden })}</span>
              <button type="button" className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setShowAll((v) => !v)}>
                {showAll ? t("Aktif / 7 hari sahaja") : t("Tunjuk {n} kempen lain", { n: hidden })}
              </button>
            </div>
          )}

          {data.accounts.map((a) => {
            const list = campaigns.filter((c) => c.advertiser_id === a.advertiser_id);
            const total = data.campaigns.filter((c) => c.advertiser_id === a.advertiser_id).length;
            if (!total && !a.error) return null;
            return (
              <section key={a.advertiser_id} className="glass space-y-3 rounded-2xl p-4">
                <div>
                  <p className="pv break-words text-base font-extrabold text-ink">{a.advertiser_name}</p>
                  <p className="text-xs text-muted-fg">ID {a.advertiser_id} · {a.currency} · {t("{n} kempen TTAM", { n: total })}</p>
                </div>
                {a.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{t("Tidak dapat membaca akaun ini")}: {tx(a.error)}</p>}
                {list.length > 0 && (
                  <div className="space-y-2">
                    {list.map((c) => (
                      <CampaignCard key={c.campaign_id} c={c} acc={a} can={can} reloadKey={histKey}
                        onAct={setModal} onReview={(adv, ad) => setReview({ adv, ad })} />
                    ))}
                  </div>
                )}
                {!list.length && total > 0 && <p className="text-sm text-muted-fg">{t("Tiada kempen yang sepadan dengan penapis.")}</p>}
              </section>
            );
          })}
          {!data.campaigns.length && !data.accounts.some((a) => a.error) && (
            <div className="glass rounded-2xl p-6 text-center text-sm text-muted-fg">{t("Tiada kempen TTAM dalam akaun iklan yang dipilih.")}</div>
          )}
          <Note>{t("Spend, hasil, tera dan klik dari laporan TikTok Ads (BASIC). Hasil ikut objektif kempen (contoh: leads, klik, tontonan). Data dibaca terus dari TikTok dan disimpan sementara 3 minit.")}</Note>
        </>
      )}

      <HistorySection reloadKey={histKey} platform="smart_plus" />

      {modal && <SmartModal x={modal} onClose={() => setModal(null)} onDone={() => { reload(); setHistKey((k) => k + 1); }} />}
      {review && <ReviewModal adv={review.adv} ad={review.ad} onClose={() => setReview(null)} />}
    </div>
  );
}
