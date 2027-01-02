"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Bot, CheckCircle2, FlaskConical, Inbox, Loader2, Lock, Send, ShieldAlert, X, XCircle, Zap } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import { confirmDialog, toast } from "@/lib/swal";
import { BeforeAfter, actionLabel } from "./tabsAds";
import { useEscClose } from "./kit";
import { AdsRoleCtx, useAdsRole, type AdsRole } from "./shellBits";

export { AdsRoleCtx, useAdsRole, type AdsRole };

/**
 * Marketer access in the brand's ads tabs (lib/adsAccess.ts decides on the server):
 *  - AdsRole: "marketer" when a granted marketer is working on the brand's ads (brand-only buttons hide).
 *  - AccessNote / ProposedNote: in the preview → confirm modals ("Hantar cadangan" instead of "Sahkan").
 *  - ProposalsPanel: "Cadangan marketer" — the brand approves / rejects, the marketer sees and cancels theirs.
 */
export type AccessInfo = { decision: "allow" | "proposal" | "deny"; reason: string | null } | undefined;

/** A gate blocker, worded for whoever is looking (a marketer can't reconnect or flip the brand's switch). */
export function useGateText() {
  const role = useAdsRole();
  const t = useT();
  const tx = useText();
  return (key: string | null | undefined, reason: string | null | undefined) => {
    if (role === "marketer") {
      if (key === "toggle") return t("Brand belum menghidupkan kawalan iklan untuk tab ini (tab Sambungan brand).");
      if (key === "scope") return t("Akaun iklan TikTok brand perlu disambung semula oleh brand.");
      if (key === "no_account") return t("Brand belum memadankan akaun iklan di tab Sambungan.");
      if (key === "no_conn") return t("Brand belum menyambung akaun iklan TikTok.");
    }
    return tx(reason);
  };
}

export function AccessNote({ access }: { access: AccessInfo }) {
  const t = useT();
  if (!access || access.decision === "allow") return null;
  if (access.decision === "deny")
    return (
      <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span><b>{t("Tidak dibenarkan untuk marketer.")}</b> {access.reason}</span>
      </p>
    );
  return (
    <p className="flex items-start gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">
      <Send className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span><b>{t("Perlu kelulusan brand.")}</b> {access.reason}</span>
    </p>
  );
}

export const commitText = (access: AccessInfo, normal: string, t: TFn) => (access?.decision === "proposal" ? t("Hantar cadangan") : normal);

export const PROPOSAL_EVENT = "nl-ads-proposal";
export const announceProposal = () => window.dispatchEvent(new Event(PROPOSAL_EVENT));

export function ProposedNote() {
  const t = useT();
  useEffect(() => { announceProposal(); }, []);
  return (
    <p className="flex items-start gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sky-900">
      <Send className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {t("Cadangan dihantar kepada brand. Ia dijalankan hanya selepas brand meluluskannya — lihat \"Cadangan marketer\".")}
    </p>
  );
}

/* ── Cadangan marketer ──────────────────────────────────────────── */

type Proposal = {
  id: number; marketer_name: string; platform: string; advertiser_id: string; object_type?: string; object_name: string | null; object_id: string | null;
  level: string | null; action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; warnings: string[];
  reason: string | null; status: "pending" | "approved" | "rejected" | "cancelled" | "expired"; created_at: string;
  decided_at: string | null; decided_name: string | null; decision_note: string | null; currency: string | null;
  /** Filed by the brand's own AI through /api/mcp (tab MCP), not by a marketer. */
  ai?: boolean;
};
type Resp = { role: AdsRole; proposals: Proposal[] };

const when = (s: string | null) => {
  if (!s) return "";
  const d = new Date(s.replace(" ", "T").replace(/\+00$/, "Z"));
  if (Number.isNaN(d.getTime())) return s.slice(0, 16);
  const m = new Date(d.getTime() + 8 * 3600_000).toISOString();
  return `${m.slice(8, 10)}/${m.slice(5, 7)} ${m.slice(11, 16)}`;
};

function StatusPill({ s }: { s: Proposal["status"] }) {
  const t = useT();
  const m: Record<Proposal["status"], [string, string]> = {
    pending: [t("Menunggu kelulusan"), "bg-amber-100 text-amber-900"],
    approved: [t("Diluluskan"), "bg-emerald-100 text-emerald-800"],
    rejected: [t("Ditolak"), "bg-red-100 text-red-800"],
    cancelled: [t("Dibatalkan"), "bg-slate-100 text-slate-700"],
    expired: [t("Tamat tempoh"), "bg-slate-100 text-slate-700"],
  };
  const [label, tone] = m[s];
  return <span className={`chip ${tone}`}>{label}</span>;
}

/** AI proposals that go through a whole form (lib/mcpFlows.ts). */
const FLOW_TXT: Record<string, string> = {
  gmv_create: "Kempen GMV Max baharu", gmv_copy: "Salin & Bina Semula", ttam_create: "Kempen TTAM baharu", ttam_copy: "Salin kempen",
  audience: "Audiens", comment: "Komen iklan", video_push: "Hantar video ke akaun iklan", material_copy: "Salin bahan ke akaun iklan", custom_post: "Post khas GMV Max", auto_ads: "Auto Ads", kpi_numbers: "Target dan angka Summary", product_costs: "Modal produk",
};
const what = (p: Proposal, t: TFn) =>
  p.object_type === "flow" ? t(FLOW_TXT[p.level ?? ""] ?? "Cadangan AI") : p.action === "create" ? t("Kempen baharu") : actionLabel(p.action, t);
/** Why this needed the brand (brand-facing; the stored reason is worded for the marketer). */
const brandWhy = (p: Proposal, t: TFn) =>
  p.ai ? t("Sebab AI: {r}", { r: p.reason || "—" })
    : p.action === "create" ? t("Sebab perlu kelulusan: kempen baharu oleh marketer")
    : p.action === "auto_budget" ? t("Sebab perlu kelulusan: menghidupkan bajet automatik")
    : p.action === "promotion_days" ? t("Sebab perlu kelulusan: menghidupkan Hari promosi")
    : t("Sebab perlu kelulusan: menaikkan sasaran ROI");

export function ProposalsPanel({ platform, onChanged }: { platform: "gmv_max" | "smart_plus"; onChanged?: () => void }) {
  const t = useT();
  const [d, setD] = useState<Resp | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [review, setReview] = useState<Proposal | null>(null);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/brand/ads/proposals?platform=${platform}`, { cache: "no-store" });
      if (r.ok) setD(await r.json());
    } catch { /* keep the last list */ }
  }, [platform]);
  useEffect(() => {
    load();
    window.addEventListener(PROPOSAL_EVENT, load);
    return () => window.removeEventListener(PROPOSAL_EVENT, load);
  }, [load]);

  if (!d || !d.proposals.length) return null;
  const pending = d.proposals.filter((p) => p.status === "pending");
  const done = d.proposals.filter((p) => p.status !== "pending");
  const brand = d.role === "brand";
  const anyAi = d.proposals.some((p) => p.ai);
  const title = brand ? (anyAi ? t("Cadangan untuk diluluskan") : t("Cadangan marketer")) : t("Cadangan saya kepada brand");
  const list = showAll ? [...pending, ...done] : [...pending, ...done.slice(0, pending.length ? 0 : 3)];

  const act = async (p: Proposal, op: "reject" | "cancel") => {
    const ok = await confirmDialog({
      title: op === "reject" ? t("Tolak cadangan ini?") : t("Batalkan cadangan ini?"),
      text: `${what(p, t)} — ${p.object_name ?? ""}`, confirmText: op === "reject" ? t("Tolak") : t("Batalkan"), danger: true,
    });
    if (!ok) return;
    setBusy(p.id);
    try {
      const r = await fetch("/api/brand/ads/proposals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: p.id, op }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) toast(typeof j.error === "string" ? j.error : t("Gagal. Cuba lagi."), "error");
      await load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="glass space-y-3 rounded-2xl p-4" aria-label={title}>
      <div className="flex flex-wrap items-center gap-2">
        <Inbox className="h-5 w-5 text-primary" aria-hidden="true" />
        <h3 className="font-bold text-ink">{title}</h3>
        {pending.length > 0 && <span className="chip bg-amber-100 text-amber-900">{t("{n} menunggu", { n: pending.length })}</span>}
      </div>
      <p className="text-xs text-muted-fg">
        {brand
          ? anyAi
            ? t("Cadangan dari AI anda (tab MCP). Tiada apa berubah di TikTok sehingga anda semak keadaan kempen sekarang dan tekan Lulus.")
            : t("Perubahan yang marketer tidak boleh buat sendiri. Semak keadaan kempen sekarang sebelum meluluskan.")
          : t("Perubahan ini dijalankan hanya selepas brand meluluskannya.")}
      </p>
      <ul className="space-y-2">
        {list.map((p) => (
          <li key={p.id} className="rounded-xl border border-line bg-white/70 p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-semibold text-ink">
                  {what(p, t)} · <span className="pv break-words">{p.object_name ?? "—"}</span>
                </p>
                {/* Who proposed comes first; the pill + "oleh …" is who DECIDED (never reads as the marketer's verdict). */}
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
                  {p.status === "pending" ? (
                    <>
                      <StatusPill s={p.status} />
                      {p.ai && <span className="chip inline-flex items-center gap-1 bg-violet-100 text-violet-900"><Bot className="h-3 w-3" aria-hidden="true" />AI</span>}
                      <span>{t("dicadang oleh {m} · {w}", { m: p.marketer_name, w: when(p.created_at) })}</span>
                    </>
                  ) : (
                    <>
                      <span>{t("Cadangan {m} · {w}", { m: p.marketer_name, w: when(p.created_at) })}</span>
                      <span aria-hidden="true">·</span>
                      <StatusPill s={p.status} />
                      {p.decided_name && p.status !== "expired" && <span>{t("oleh {n} · {s}", { n: p.decided_name, s: when(p.decided_at) })}</span>}
                    </>
                  )}
                </p>
              </div>
              {p.status === "pending" && (
                <div className="flex flex-wrap gap-1.5">
                  {brand ? (
                    <>
                      <button type="button" className="btn !py-1.5 text-xs" disabled={busy === p.id} onClick={() => setReview(p)}>
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Semak & lulus")}
                      </button>
                      <button type="button" className="btn-ghost !py-1.5 text-xs" disabled={busy === p.id} onClick={() => act(p, "reject")}>
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />{t("Tolak")}
                      </button>
                    </>
                  ) : (
                    <button type="button" className="btn-ghost !py-1.5 text-xs" disabled={busy === p.id} onClick={() => act(p, "cancel")}>
                      <X className="h-3.5 w-3.5" aria-hidden="true" />{t("Batalkan")}
                    </button>
                  )}
                </div>
              )}
            </div>
            {p.before && p.after && (
              <div className="mt-2 text-sm"><BeforeAfter before={p.before} after={p.after} cur={p.currency || "MYR"} /></div>
            )}
            {brand ? <p className="mt-1.5 text-xs text-muted-fg">{brandWhy(p, t)}</p> : p.reason && <p className="mt-1.5 text-xs text-muted-fg">{p.reason}</p>}
            {p.decision_note && <p className="mt-1 text-xs text-ink">{t("Nota: {n}", { n: p.decision_note })}</p>}
          </li>
        ))}
      </ul>
      {done.length > (pending.length ? 0 : 3) && (
        <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setShowAll((v) => !v)}>
          {showAll ? t("Sembunyikan sejarah") : t("Lihat sejarah ({n})", { n: done.length })}
        </button>
      )}
      {review && <ReviewModal p={review} onClose={() => setReview(null)} onDone={() => { load(); onChanged?.(); }} />}
    </section>
  );
}

type Gate = { allowed: boolean; mode: string; demo: boolean; reason: string | null; reasonKey: string | null };
type Pv = { before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[]; gate: Gate; currency: string };
type Res = { status: "dry_run" | "ok" | "pending" | "error" | "blocked"; code: number | null; message: string | null; requestId: string | null };

function ReviewModal({ p, onClose, onDone }: { p: Proposal; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const [pv, setPv] = useState<Pv | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(true);
  const [res, setRes] = useState<Res | null>(null);

  const post = useCallback(async (op: "preview" | "approve") => {
    const r = await fetch("/api/brand/ads/proposals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: p.id, op }) });
    return { ok: r.ok, d: await r.json().catch(() => ({})) };
  }, [p.id]);

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const { ok, d } = await post("preview");
        if (gone) return;
        if (!ok) setErr(typeof d.error === "string" ? d.error : t("Gagal membaca kempen."));
        else setPv(d);
      } catch {
        if (!gone) setErr(t("Gagal membaca kempen."));
      } finally {
        if (!gone) setBusy(false);
      }
    })();
    return () => { gone = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEscClose(onClose, busy);

  const approve = async () => {
    if (p.action === "delete" || pv?.after.deleted === true) {
      const sure = await confirmDialog({ title: t("Padam untuk selamanya?"), text: p.object_name ?? "", confirmText: t("Padam"), danger: true });
      if (!sure) return;
    }
    setBusy(true); setErr("");
    try {
      const { d } = await post("approve");
      if (!d.result) throw new Error(typeof d.error === "string" ? d.error : t("Gagal menghantar perubahan."));
      setRes(d.result); onDone();
    } catch (e: any) {
      setErr(e?.message || t("Gagal menghantar perubahan."));
    } finally {
      setBusy(false);
    }
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t("Semak cadangan")} className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-line px-4 py-3">
          <p className="font-bold text-ink">{t("Semak cadangan")} · {what(p, t)}</p>
          <p className="pv break-words text-sm text-muted-fg">{p.object_name ?? "—"}</p>
          <p className="text-xs text-muted-fg">{t("Cadangan {m} · {w}", { m: p.marketer_name, w: when(p.created_at) })}</p>
          <p className="text-xs text-muted-fg">{brandWhy(p, t)}</p>
        </div>
        <div className="space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {busy && !pv && !err && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca kempen dari TikTok…")}</p>}
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-900">{tx(err)}</p>}
          {pv && !res && (
            <>
              <p className="text-xs text-muted-fg">{t("Dikira semula mengikut keadaan kempen sekarang:")}</p>
              <BeforeAfter before={pv.before} after={pv.after} cur={pv.currency} />
              {pv.warnings.length > 0 && (
                <ul className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  {pv.warnings.map((w) => <li key={w}>• {w}</li>)}
                </ul>
              )}
              {!pv.gate.allowed ? (
                <p className="flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-slate-800"><Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{tx(pv.gate.reason)}</p>
              ) : pv.gate.mode !== "live" || pv.gate.demo ? (
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900">
                  <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan ini hanya direkod dalam log.")}
                </p>
              ) : (
                <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                  <Zap className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Selepas disahkan, perubahan ini dihantar terus ke TikTok.")}
                </p>
              )}
            </>
          )}
          {res && (
            <div className="space-y-2">
              {res.status === "dry_run" && <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900"><FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Diluluskan dan direkod dalam log (mod ujian). Tiada perubahan dihantar ke TikTok.")}</p>}
              {res.status === "ok" && <p className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Diluluskan dan berjaya dihantar ke TikTok.")}</p>}
              {res.status === "error" && <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-900"><XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{t("TikTok menolak perubahan ini.")} {res.code != null && `(${res.code}) `}{res.message} {t("Cadangan kekal menunggu.")}</span></p>}
              {res.status === "pending" && <p className="flex items-start gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sky-900"><Loader2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("Diluluskan. Tugasan masih berjalan — lihat kemajuannya di Tugasan & Log.")}</p>}
              {res.status === "blocked" && <p className="flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-slate-800"><Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{tx(res.message)}</p>}
              {res.requestId && <p className="text-xs text-muted-fg">request_id: <span className="font-mono">{res.requestId}</span></p>}
            </div>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
          {res ? (
            <button type="button" className="btn" onClick={onClose}>{t("Tutup")}</button>
          ) : (
            <>
              <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>
              <button type="button" className="btn" disabled={busy || !pv?.gate.allowed} onClick={approve}>
                {busy && pv && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Lulus & jalankan")}
              </button>
            </>
          )}
        </div>
        {pv && !pv.gate.allowed && !res && <p className="px-4 pb-3 text-xs text-muted-fg">{t("Butang lulus dikunci sehingga kawalan iklan boleh digunakan.")}</p>}
      </div>
    </div>,
    document.body
  );
}
