"use client";

/**
 * IKLAN → Iklan TTAM → Peraturan Auto (AdRate /ads/rules, Standard Ads): the rule list, the editor
 * (?tab=ads-rules&edit=new|<id>), Jana Pintar, Import / Export share codes, Condition Dry Run, and the
 * Pelaksanaan Peraturan panel of Log Aktiviti (with approvals). Layout and fields follow AdRate; wording and design are ours.
 * Rules never write by themselves: Cadangan mode proposes (a human approves), Auto penuh writes through lib/adsWrite.ts.
 * Padam always waits for approval.
 */
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fmtDmHm } from "@/lib/format";
import { useSearchParams } from "next/navigation";
import {
  Plus, Upload, Sparkles, Pencil, CopyPlus, FlaskConical, Share2, Trash2, Loader2, X, ArrowLeft, ArrowUp, ArrowDown,
  AlertTriangle, ShieldCheck, Bell, Check, Ban, Zap, Info, Inbox, Search, ChevronLeft, ChevronRight, Copy as CopyIcon, RefreshCw, Tag,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { DemoOn, Loading, ErrorBox, useJson, useEscClose } from "./kit";
import { Section, Switch, Choice } from "./gmvCreatePage";
import { BeforeAfter } from "./tabsAds";
import { DateRangeButton, InfoTip } from "./iklan";
import { Dialog, IconBtn, ResultChip, TodayCard, fmtNum, myt, useNav } from "./gmvRules";
import { confirmDialog, toast } from "@/lib/swal";
import {
  COMPARES, ID_OPS, NUM_OPS, STR_OPS, TIMEZONES, TT_ACTION, TT_GROUPS, TT_LOG_ACTIONS, TT_METRIC, TT_SCENARIOS, TT_SCOPE_LABEL,
  TT_STATUSES, TT_TEMPLATES, TT_UNAVAILABLE_TIP, TT_WINDOWS, MAX_TT_ACCOUNTS,
  blankTtRule, fromTtTemplate, isTtGroup, ttActionText, ttActionsFor, ttCondText, ttCondsOf, ttExportCode, ttHasTargets, ttMetricsFor, ttRuleScore,
  ttRuleSummary, ttStatusWarning,
  type TtAction, type TtBranch, type TtCond, type TtGroup, type TtMetric, type TtRuleInput, type TtScope, type TtStatus,
} from "@/lib/ttRules";

/* ── Shared ─────────────────────────────────────────────────────── */

const API = "/api/brand/ads/ttrules";
async function post<T = any>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}
type Mode = "suggest" | "auto";
type WriteMode = "off" | "dry_run" | "live";
type Account = { advertiser_id: string; advertiser_name: string; currency: string };
/** Label tab → Peraturan Auto filtered to one label (sessionStorage, read once). */
export const RULE_LABEL_KEY = "nl.iklan.rulelabel";

type RuleRow = TtRuleInput & {
  id: number; enabled: boolean; created_name: string | null; created_at: string; last_triggered_at: string | null; note: string | null;
  exec7: number; pending: number;
  auto_off_reason?: string | null; auto_off_at?: string | null;
};
type Label = { id: number; name: string; advertiser_ids: string[] };
type ListResp = { rules: RuleRow[]; accounts: Account[]; labels?: Label[]; demo: boolean; mode: Mode; write_mode: WriteMode };
type Snap = { metric: string; label: string; op: string; threshold: number | string; actual: number | string | null; a?: number | null; b?: number | null; ok: boolean; note?: string | null; cond?: TtCond };
type DryRow = { id: string; name: string; level: TtScope; adv: string; campaign: string; status: TtStatus; branch: number | null; would: boolean; snaps: Snap[][]; note: string | null; ad?: string | null };
type DryResp = { rows: DryRow[]; error: string | null; warning: string | null; demo: boolean; tz: string | null; today: string | null; total: number };

const field = "input min-h-[40px] w-full min-w-0 !py-1.5 text-sm";
const smallField = "input min-h-[36px] min-w-0 !px-2.5 !py-1 text-sm";
const STATUS_LABEL = Object.fromEntries(TT_STATUSES.map((s) => [s.key, s.label])) as Record<TtStatus, string>;
const scoreTone = (n: number) => (n >= 80 ? "bg-emerald-100 text-emerald-800" : n >= 60 ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800");
const INTERVALS = [10, 15, 30, 60, 120, 180, 360, 720, 1440];
const intervalText = (m: number, t: (k: string, p?: Record<string, string | number>) => string) => (m < 60 ? t("{n} minit", { n: m }) : m === 60 ? t("1 jam") : t("{n} jam", { n: m / 60 }));
const daysAgo = (iso: string | null) => (iso ? (Date.now() - new Date(iso.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1").replace(/([+-]\d{2})$/, "$1:00")).getTime()) / 86_400_000 : Infinity);

function ModeBanners({ mode, write, goTab }: { mode: Mode; write: WriteMode; goTab: (k: string) => void }) {
  const t = useT();
  const demo = useContext(DemoOn);
  return (
    <div className="space-y-2">
      {mode === "suggest" ? (
        <p className="flex flex-wrap items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-900">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t("Mod Cadangan: peraturan hanya mencadangkan tindakan. Anda luluskan setiap cadangan di Log Aktiviti sebelum ia dihantar.")}</span>
          <button type="button" className="font-semibold underline" onClick={() => goTab("sambungan")}>{t("Tukar di Sambungan")}</button>
        </p>
      ) : (
        <p className="flex flex-wrap items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-900">
          <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t("Mod Auto penuh: peraturan yang hidup bertindak sendiri tanpa menunggu kelulusan (kecuali Padam). Setiap tindakan tetap direkod dalam log.")}</span>
          <button type="button" className="font-semibold underline" onClick={() => goTab("sambungan")}>{t("Tukar di Sambungan")}</button>
        </p>
      )}
      {write !== "live" && !demo && (
        <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <FlaskConical className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t("Mod ujian (dry run): tindakan peraturan hanya direkod dalam log. Tiada perubahan dihantar ke TikTok.")}
        </p>
      )}
    </div>
  );
}

/* ── Rule list ──────────────────────────────────────────────────── */

export function AdsRulesTab({ goTab }: { goTab: (k: string) => void }) {
  const params = useSearchParams();
  const edit = params.get("edit");
  return edit ? <RuleEditor key={edit} edit={edit} goTab={goTab} /> : <RuleList goTab={goTab} />;
}

function RuleList({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const nav = useNav();
  const [k, setK] = useState(0);
  const { data, loading, error, reload } = useJson<ListResp>(`${API}?view=list&k=${k}`);
  const [f, setF] = useState({ scope: "", status: "", runs: "", q: "", label: "" });
  // "Peraturan Dipautkan" in the Label tab opens this list filtered to that label (read once).
  useEffect(() => {
    try {
      const v = sessionStorage.getItem(RULE_LABEL_KEY);
      if (v) { sessionStorage.removeItem(RULE_LABEL_KEY); setF((x) => ({ ...x, label: v })); }
    } catch { /* private mode */ }
  }, []);
  const [busy, setBusy] = useState<number | "bulk" | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [dialog, setDialog] = useState<null | { kind: "import" } | { kind: "smart" } | { kind: "dry"; rule: RuleRow } | { kind: "export"; rule: RuleRow }>(null);
  const refresh = () => { setK((x) => x + 1); setPicked(new Set()); };

  // A deleted rule leaves the list at once, so its Padam cannot be clicked again while the list refetches.
  const [gone, setGone] = useState<Set<number>>(new Set());
  useEffect(() => { setGone(new Set()); }, [data]);
  const all = (data?.rules ?? []).filter((r) => !gone.has(r.id));
  const lf = f.label && (data?.labels ?? []).some((l) => String(l.id) === f.label) ? Number(f.label) : 0;
  const rows = all.filter((r) =>
    (!lf || (r.targets?.label_ids ?? []).includes(lf)) &&
    (!f.scope || r.scope === f.scope) && (!f.status || (f.status === "on" ? r.enabled : !r.enabled)) &&
    (!f.runs || (f.runs === "hit" ? daysAgo(r.last_triggered_at) <= 7 : daysAgo(r.last_triggered_at) > 7)) &&
    (!f.q || r.name.toLowerCase().includes(f.q.toLowerCase())));
  const pendingTotal = all.reduce((a, r) => a + r.pending, 0);
  const accName = new Map((data?.accounts ?? []).map((a) => [a.advertiser_id, a.advertiser_name]));
  const labelName = new Map((data?.labels ?? []).map((l) => [l.id, l.name]));
  const sel = (data?.rules ?? []).filter((r) => picked.has(r.id));

  const [rowErr, setRowErr] = useState<{ id: number; msg: string } | null>(null);
  async function toggle(r: RuleRow, on: boolean) {
    if (on && !ttHasTargets(r.targets)) {
      toast(t("Peraturan ini belum ada akaun iklan sasaran. Buka peraturan dan pilih akaun iklan dahulu."), "error");
      return;
    }
    if (on) {
      const ok = await confirmDialog({
        title: t("Hidupkan peraturan \"{n}\"?", { n: r.name }),
        text: data?.mode === "auto"
          ? t("Mod Auto penuh: peraturan ini akan bertindak sendiri setiap {m} minit apabila syaratnya dipenuhi.", { m: r.check_interval_min })
          : t("Mod Cadangan: peraturan ini akan menyemak setiap {m} minit dan mencadangkan tindakan untuk anda luluskan.", { m: r.check_interval_min }),
        confirmText: t("Hidupkan"), cancelText: t("Batal"),
      });
      if (!ok) return;
    }
    setBusy(r.id);
    try {
      await post({ op: "toggle", id: r.id, enabled: on });
      setRowErr(null);
      toast(on ? t("Peraturan dihidupkan") : t("Peraturan dimatikan"));
      refresh();
    } catch (e: any) {
      const msg = String(e?.message || e);
      setRowErr({ id: r.id, msg });
      toast(msg, "error");
    } finally {
      setBusy(null);
    }
  }
  async function bulk(kind: "on" | "off" | "delete") {
    if (!sel.length) return;
    if (kind === "delete") {
      const ok = await confirmDialog({
        title: t("Padam {n} peraturan?", { n: sel.length }), danger: true,
        text: t("Cadangan yang belum diluluskan akan tamat tempoh. Log pelaksanaan lama kekal."), confirmText: t("Padam"), cancelText: t("Batal"),
      });
      if (!ok) return;
    } else if (kind === "on") {
      const ok = await confirmDialog({ title: t("Hidupkan {n} peraturan?", { n: sel.length }), text: t("Peraturan tanpa akaun iklan sasaran dilangkau."), confirmText: t("Hidupkan"), cancelText: t("Batal") });
      if (!ok) return;
    }
    setBusy("bulk");
    let okN = 0, bad = 0;
    for (const r of sel) {
      try {
        if (kind === "delete") { await post({ op: "delete", id: r.id }); setGone((g) => new Set(g).add(r.id)); }
        else if (r.enabled !== (kind === "on")) {
          if (kind === "on" && !ttHasTargets(r.targets)) { bad++; continue; }
          await post({ op: "toggle", id: r.id, enabled: kind === "on" });
        }
        okN++;
      } catch {
        bad++;
      }
    }
    toast(bad ? t("{a} berjaya, {b} gagal", { a: okN, b: bad }) : t("{a} peraturan dikemas kini", { a: okN }), bad ? "error" : "success");
    setBusy(null);
    refresh();
  }
  async function duplicate(r: RuleRow) {
    setBusy(r.id);
    try {
      await post({ op: "duplicate", id: r.id });
      toast(t("Salinan dicipta (dimatikan)"));
      refresh();
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy(null);
    }
  }
  async function remove(r: RuleRow) {
    const ok = await confirmDialog({
      title: t("Padam peraturan \"{n}\"?", { n: r.name }),
      text: t("Cadangan yang belum diluluskan akan tamat tempoh. Log pelaksanaan lama kekal."), danger: true, confirmText: t("Padam"), cancelText: t("Batal"),
    });
    if (!ok) return;
    setBusy(r.id);
    try {
      await post({ op: "delete", id: r.id });
      setGone((g) => new Set(g).add(r.id));
      toast(t("Peraturan dipadam"));
      refresh();
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  const d = data!;
  const sf = "input min-h-[40px] w-full min-w-0 !py-1.5 text-sm";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-[200px] flex-1 text-sm text-muted-fg">{t("Peraturan menyemak kempen, ad group dan iklan TTAM mengikut jadual, kemudian bertindak apabila syarat dipenuhi.")}</p>
        <button type="button" className="btn-ghost" onClick={() => setDialog({ kind: "smart" })}><Sparkles className="h-4 w-4" aria-hidden="true" />{t("Jana Pintar")}</button>
        <button type="button" className="btn-ghost" onClick={() => setDialog({ kind: "import" })}><Upload className="h-4 w-4" aria-hidden="true" />{t("Import")}</button>
        <button type="button" className="btn" onClick={() => nav({ edit: "new" })}><Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta peraturan")}</button>
      </div>
      <ModeBanners mode={d.mode} write={d.write_mode} goTab={goTab} />
      {pendingTotal > 0 && (
        <button type="button" onClick={() => nav({ tab: "ads-log", sub: null, edit: null, pending: "1" })}
          className="flex w-full items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm font-semibold text-amber-900">
          <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{t("{n} cadangan menunggu kelulusan anda", { n: pendingTotal })}</span>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      <TodayCard reloadKey={k} api={API} />
      <div className={`grid grid-cols-2 gap-2 ${data?.labels?.length ? "lg:grid-cols-6" : "lg:grid-cols-5"}`}>
        <select className={sf} value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} aria-label={t("Skop")}>
          <option value="">{t("Semua skop")}</option>
          {TT_SCENARIOS.map((s) => <option key={s.scope} value={s.scope}>{t(s.label)}</option>)}
        </select>
        <select className={sf} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label={t("Status")}>
          <option value="">{t("Semua status")}</option>
          <option value="on">{t("Hidup")}</option>
          <option value="off">{t("Mati")}</option>
        </select>
        <select className={sf} value={f.runs} onChange={(e) => setF({ ...f, runs: e.target.value })} aria-label={t("Pencetusan")}>
          <option value="">{t("Semua pencetusan")}</option>
          <option value="hit">{t("Dicetuskan dalam 7 hari")}</option>
          <option value="miss">{t("Tidak dicetuskan dalam 7 hari")}</option>
        </select>
        {(data?.labels?.length ?? 0) > 0 && (
          <select className={sf} value={lf ? String(lf) : ""} onChange={(e) => setF({ ...f, label: e.target.value })} aria-label={t("Label")}>
            <option value="">{t("Semua label")}</option>
            {(data?.labels ?? []).map((l) => <option key={l.id} value={String(l.id)}>{l.name}</option>)}
          </select>
        )}
        <input className={`${sf} col-span-2 lg:col-span-1`} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder={t("Cari nama peraturan")} aria-label={t("Cari nama peraturan")} />
        <button type="button" className="btn-ghost col-span-2 justify-center lg:col-span-1" onClick={refresh}><RefreshCw className="h-4 w-4" aria-hidden="true" />{t("Muat semula")}</button>
      </div>
      {sel.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-primary/5 px-3 py-2 text-sm">
          <span className="font-semibold text-ink">{t("{n} dipilih", { n: sel.length })}</span>
          <span className="flex-1" />
          <button type="button" className="btn-ghost" disabled={busy === "bulk"} onClick={() => void bulk("on")}>{t("Hidupkan")}</button>
          <button type="button" className="btn-ghost" disabled={busy === "bulk"} onClick={() => void bulk("off")}>{t("Matikan")}</button>
          <button type="button" className="btn-ghost !text-red-700" disabled={busy === "bulk"} onClick={() => void bulk("delete")}>
            {busy === "bulk" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}{t("Padam")}
          </button>
        </div>
      )}

      <div className="glass overflow-hidden rounded-2xl">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1180px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
              <tr>
                <th className="w-8 px-3 py-3">
                  <input type="checkbox" className="h-4 w-4" aria-label={t("Pilih semua")} checked={rows.length > 0 && rows.every((r) => picked.has(r.id))}
                    onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
                </th>
                <th className="px-3 py-3">{t("Status")}</th>
                <th className="px-3 py-3">{t("Nama Peraturan")}</th>
                <th className="px-3 py-3">{t("Skop")}</th>
                <th className="px-3 py-3">{t("Sasaran")}</th>
                <th className="px-3 py-3">{t("Selang")}</th>
                <th className="px-3 py-3">
                  <span className="inline-flex items-center gap-1">{t("Pelaksanaan (7 hari)")}<InfoTip label={t("Maksud {h}", { h: t("Pelaksanaan (7 hari)") })} text={t("Tindakan yang benar-benar dilaksanakan dalam 7 hari (berjaya, gagal atau separa). Cadangan yang belum diluluskan, ditolak, tamat tempoh atau dilangkau tidak dikira.")} /></span>
                </th>
                <th className="px-3 py-3">{t("Mod pencetus")}</th>
                <th className="px-3 py-3">{t("Terakhir dicetuskan")}</th>
                <th className="px-3 py-3">
                  <span className="inline-flex items-center gap-1">{t("Skor")}<InfoTip label={t("Maksud {h}", { h: t("Skor") })} text={t("Semakan automatik tetapan peraturan (0–100): had belanja sebelum henti sementara, sekali sehari dan had siling untuk kenaikan, dan selang semakan.")} /></span>
                </th>
                <th className="px-3 py-3">{t("Dicipta")}</th>
                <th className="px-3 py-3 text-right">{t("Tindakan")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {rows.map((r) => {
                const sc = ttRuleScore(r);
                const advs = r.targets?.advertiser_ids ?? [];
                const lbls = (r.targets?.label_ids ?? []).map((id) => labelName.get(id)).filter((n): n is string => !!n);
                const noT = !advs.length && !lbls.length;
                const lblEmpty = !noT && !advs.length && !(data?.labels ?? []).some((l) => (r.targets?.label_ids ?? []).includes(l.id) && l.advertiser_ids.length > 0);
                return (
                  <tr key={r.id} className="align-top">
                    <td className="px-3 py-3">
                      <input type="checkbox" className="h-4 w-4" aria-label={t("Pilih")} checked={picked.has(r.id)}
                        onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />
                    </td>
                    <td className="px-3 py-3">
                      {busy === r.id ? <Loader2 className="h-5 w-5 animate-spin text-muted-fg" aria-hidden="true" />
                        : <span className={noT && !r.enabled ? "inline-flex opacity-50" : "inline-flex"} title={noT && !r.enabled ? t("Pilih akaun iklan dahulu") : undefined}>
                            <Switch on={r.enabled} onChange={(v) => void toggle(r, v)} label={t("Hidupkan peraturan")} />
                          </span>}
                      {noT && !r.enabled && busy !== r.id && (
                        <button type="button" className="mt-1 block whitespace-nowrap text-[11px] font-semibold text-primary hover:underline" onClick={() => nav({ edit: String(r.id) })}>
                          {t("Pilih akaun")}
                        </button>
                      )}
                    </td>
                    <td className="max-w-[260px] px-3 py-3">
                      <button type="button" className="text-left font-semibold text-ink hover:text-primary hover:underline" onClick={() => nav({ edit: String(r.id) })}>{r.name}</button>
                      {r.pending > 0 && <span className="chip ml-1 bg-amber-100 text-amber-900">{t("{n} menunggu", { n: r.pending })}</span>}
                      <p className="mt-0.5 line-clamp-2 text-xs text-muted-fg">{ttRuleSummary(r, t)}</p>
                      {r.note && <p className="mt-0.5 text-xs text-amber-800">{t(r.note)}</p>}
                      {!r.enabled && r.auto_off_reason && (() => {
                        const full = r.auto_off_reason === "disconnect"
                          ? t("Dimatikan automatik {at} — TikTok diputuskan. Sambung semula, kemudian hidupkan semula.", { at: fmtDmHm(r.auto_off_at) })
                          : t("Dimatikan automatik {at} — akses TikTok terputus. Sambung semula, kemudian hidupkan semula.", { at: fmtDmHm(r.auto_off_at) });
                        return (
                          <span className="chip mt-1 inline-flex whitespace-nowrap bg-red-100 text-red-800" title={full}>
                            <span aria-hidden="true">{t("Dimatikan automatik {at}", { at: fmtDmHm(r.auto_off_at) })}</span>
                            <span className="sr-only">{full}</span>
                          </span>
                        );
                      })()}
                      {rowErr?.id === r.id && <p className="mt-1 text-xs font-semibold text-danger" role="alert">{rowErr.msg}</p>}
                    </td>
                    <td className="px-3 py-3">{t(TT_SCOPE_LABEL[r.scope])}</td>
                    <td className="max-w-[180px] px-3 py-3 text-xs">
                      {noT ? <span className="chip bg-red-100 text-red-800">{t("Tiada sasaran")}</span> : (
                        <span className="flex flex-wrap items-center gap-1">
                          {advs.length > 0 && (
                            <span title={advs.map((a) => accName.get(a) ?? a).join("\n")}>{advs.length === 1 ? <span className="pv">{accName.get(advs[0]) ?? advs[0]}</span> : t("{n} akaun iklan", { n: advs.length })}</span>
                          )}
                          {lbls.map((n) => (
                            <span key={n} className="chip inline-flex items-center gap-1 whitespace-nowrap bg-violet-100 text-violet-900"><Tag className="h-3 w-3" aria-hidden="true" />{n}</span>
                          ))}
                          {lblEmpty && <span className="chip whitespace-nowrap bg-amber-100 text-amber-900" title={t("Label sasaran belum ada akaun iklan — ikat akaun iklan pada label di tab Label.")}>{t("Label tiada akaun")}</span>}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-xs">{intervalText(r.check_interval_min, t)}</td>
                    <td className="px-3 py-3">
                      <button type="button" className="font-semibold tabular-nums text-primary hover:underline" title={t("Lihat log pelaksanaan peraturan ini")}
                        onClick={() => nav({ tab: "ads-log", sub: null, edit: null, rule: String(r.id) })}>{r.exec7}</button>
                    </td>
                    <td className="px-3 py-3 text-xs">{r.trigger_mode === "stop_once_daily" ? t("Sekali sehari bagi setiap sasaran") : t("Berulang")}</td>
                    <td className="px-3 py-3 text-xs tabular-nums">{myt(r.last_triggered_at)}</td>
                    <td className="px-3 py-3"><span title={sc.reasons.map((x) => t(x)).join("\n")} className={`chip ${scoreTone(sc.score)}`}>{sc.score}</span></td>
                    <td className="px-3 py-3 text-xs tabular-nums">{myt(r.created_at)}{r.created_name && <span className="block text-muted-fg">{r.created_name}</span>}</td>
                    <td className="px-3 py-3">
                      <div className="flex justify-end gap-0.5">
                        <IconBtn label={t("Edit")} onClick={() => nav({ edit: String(r.id) })}><Pencil className="h-4 w-4" aria-hidden="true" /></IconBtn>
                        <IconBtn label={t("Salin")} onClick={() => void duplicate(r)}><CopyPlus className="h-4 w-4" aria-hidden="true" /></IconBtn>
                        <IconBtn label={t("Uji syarat (dry run)")} onClick={() => setDialog({ kind: "dry", rule: r })}><FlaskConical className="h-4 w-4" aria-hidden="true" /></IconBtn>
                        <IconBtn label={t("Eksport")} onClick={() => setDialog({ kind: "export", rule: r })}><Share2 className="h-4 w-4" aria-hidden="true" /></IconBtn>
                        <IconBtn label={t("Padam")} danger onClick={() => void remove(r)}><Trash2 className="h-4 w-4" aria-hidden="true" /></IconBtn>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!rows.length && (
          <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Zap className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
            <p className="text-sm font-semibold text-ink">{all.length ? t("Tiada peraturan sepadan dengan penapis") : t("Belum ada peraturan")}</p>
            {!all.length && <p className="max-w-md text-xs text-muted-fg">{t("Mula dengan templat, Jana Pintar, atau cipta peraturan sendiri.")}</p>}
          </div>
        )}
      </div>

      {dialog?.kind === "import" && <ImportDialog onClose={() => setDialog(null)} onDone={(id) => { setDialog(null); nav({ edit: String(id) }); }} />}
      {dialog?.kind === "smart" && <SmartDialog accounts={d.accounts} onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
      {dialog?.kind === "dry" && <DryRunDialog rule={dialog.rule} onClose={() => setDialog(null)} />}
      {dialog?.kind === "export" && <ExportDialog rule={dialog.rule} onClose={() => setDialog(null)} />}
    </div>
  );
}

/* ── Import / Export ────────────────────────────────────────────── */

function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const t = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function go() {
    setBusy(true); setErr("");
    try {
      const j = await post<{ id: number }>({ op: "import", code });
      toast(t("Peraturan diimport (dimatikan)"));
      onDone(j.id);
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("Import peraturan")} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={!code.trim() || busy} onClick={() => void go()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Import")}
        </button>
      </>}>
      <p className="text-sm text-muted-fg">{t("Tampal kod kongsi (bermula dengan NLRULE1.). Akaun iklan tidak ikut dalam kod — pilih akaun iklan selepas import.")}</p>
      <textarea className="input mt-3 h-32 w-full font-mono text-xs" value={code} onChange={(e) => setCode(e.target.value)} aria-label={t("Kod kongsi")} placeholder="NLRULE1.…" />
      {err && <p className="mt-2 text-sm text-danger">{err}</p>}
    </Dialog>
  );
}

function ExportDialog({ rule, onClose }: { rule: RuleRow; onClose: () => void }) {
  const t = useT();
  const code = useMemo(() => ttExportCode(rule), [rule]);
  return (
    <Dialog title={t("Eksport \"{n}\"", { n: rule.name })} onClose={onClose}
      footer={<button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(code); toast(t("Kod disalin")); }}><CopyIcon className="h-4 w-4" aria-hidden="true" />{t("Salin kod")}</button>}>
      <p className="text-sm text-muted-fg">{t("Kongsi kod ini untuk menyalin tetapan peraturan ke brand lain. Akaun iklan tidak termasuk.")}</p>
      <textarea readOnly className="input mt-3 h-32 w-full font-mono text-xs" value={code} aria-label={t("Kod kongsi")} onFocus={(e) => e.currentTarget.select()} />
    </Dialog>
  );
}

/* ── Accounts picker ────────────────────────────────────────────── */

function AccountPicker({ value, onChange, accounts, labels, labelValue = [], onLabels }: {
  value: string[]; onChange: (v: string[]) => void; accounts: Account[] | null;
  labels?: Label[]; labelValue?: number[]; onLabels?: (v: number[]) => void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  if (!accounts) return <Loading />;
  if (!accounts.length) return <p className="text-sm text-muted-fg">{t("Sambung akaun iklan TikTok dahulu di tab Sambungan.")}</p>;
  const list = accounts.filter((a) => !q || `${a.advertiser_name} ${a.advertiser_id}`.toLowerCase().includes(q.toLowerCase()));
  const pick = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id].slice(0, MAX_TT_ACCOUNTS));
  // Accounts reached through the picked labels (read again when the rule runs).
  const viaLabel = new Set((labels ?? []).filter((l) => labelValue.includes(l.id)).flatMap((l) => l.advertiser_ids));
  const union = new Set([...value, ...viaLabel]);
  return (
    <div className="space-y-2">
      {onLabels && labels && labels.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-semibold text-muted-fg">{t("Melalui label")}</p>
          <div className="flex flex-wrap gap-1.5">
            {labels.map((l) => {
              const on = labelValue.includes(l.id);
              return (
                <button key={l.id} type="button" aria-pressed={on} onClick={() => onLabels(on ? labelValue.filter((x) => x !== l.id) : [...labelValue, l.id])}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${on ? "border-violet-400 bg-violet-100 text-violet-900" : "border-line bg-white text-ink hover:bg-slate-50"}`}>
                  {on ? <Check className="h-3 w-3" aria-hidden="true" /> : <Tag className="h-3 w-3" aria-hidden="true" />}{l.name}
                  <span className="tabular-nums text-muted-fg">{l.advertiser_ids.length}</span>
                </button>
              );
            })}
          </div>
          {labelValue.length > 0 && (
            <p className={`mt-1 text-xs ${union.size > MAX_TT_ACCOUNTS || !union.size ? "font-semibold text-amber-800" : "text-muted-fg"}`} role={!union.size ? "alert" : undefined}>
              {!union.size
                ? t("Label dipilih belum ada akaun iklan — peraturan tidak akan berjalan sehingga akaun diikat pada label di tab Label.")
                : union.size > MAX_TT_ACCOUNTS
                ? t("{n} akaun melalui pilihan ini — hanya {m} pertama disemak setiap kali.", { n: union.size, m: MAX_TT_ACCOUNTS })
                : t("{n} akaun akan disemak ({m} melalui label). Akaun yang diikat pada label kemudian turut disemak.", { n: union.size, m: [...viaLabel].filter((a) => !value.includes(a)).length })}
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
          <input className={`${field} !pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari akaun iklan")} aria-label={t("Cari akaun iklan")} />
        </div>
        <span className="text-xs text-muted-fg">{t("{n}/{m} dipilih", { n: value.length, m: MAX_TT_ACCOUNTS })}</span>
      </div>
      <ul className="max-h-60 divide-y divide-line/60 overflow-y-auto rounded-xl border border-line bg-white">
        {list.map((a) => {
          const on = value.includes(a.advertiser_id);
          const full = !on && value.length >= MAX_TT_ACCOUNTS;
          return (
            <li key={a.advertiser_id}>
              <label className={`flex items-start gap-2 px-3 py-2 text-sm ${full ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={on} disabled={full} onChange={() => pick(a.advertiser_id)} />
                <span className="min-w-0 flex-1">
                  <span className="pv block truncate font-semibold text-ink">{a.advertiser_name}</span>
                  <span className="block text-xs text-muted-fg">{a.advertiser_id} · {a.currency}</span>
                </span>
                {!on && viaLabel.has(a.advertiser_id) && (
                  <span className="chip inline-flex shrink-0 items-center gap-1 bg-violet-100 text-violet-900"><Tag className="h-3 w-3" aria-hidden="true" />{t("melalui label")}</span>
                )}
              </label>
            </li>
          );
        })}
        {!list.length && <li className="px-3 py-4 text-center text-xs text-muted-fg">{t("Tiada akaun iklan sepadan.")}</li>}
      </ul>
    </div>
  );
}
function useTargets() {
  const { data } = useJson<{ accounts: Account[]; labels?: Label[] }>(`${API}?view=targets`);
  return data;
}

/* ── Smart Generate ─────────────────────────────────────────────── */

function SmartDialog({ accounts, onClose, onDone }: { accounts: Account[]; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [advs, setAdvs] = useState<string[]>([]);
  const [v, setV] = useState({ max_cpa: "", max_cpc: "", zero_cap: "", test_budget: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const rows: { k: keyof typeof v; label: string; hint: string }[] = [
    { k: "max_cpa", label: "CPA maksimum", hint: "Ad group yang kos setiap penukarannya melebihi angka ini hari ini dihentikan sementara (sekali sehari)." },
    { k: "max_cpc", label: "CPC maksimum", hint: "Iklan yang kos setiap kliknya melebihi angka ini (selepas 20 klik) dihentikan sementara." },
    { k: "zero_cap", label: "Had belanja tanpa penukaran", hint: "Ad group yang sudah belanja sebanyak ini hari ini tanpa sebarang penukaran dihentikan sementara." },
    { k: "test_budget", label: "Belanja ujian setiap iklan", hint: "Iklan yang sudah belanja sebanyak ini hari ini tanpa penukaran dihentikan sementara (uji & tapis kreatif)." },
  ];
  async function go() {
    setBusy(true); setErr("");
    try {
      const j = await post<{ ids: number[] }>({ op: "smart", advertiser_ids: advs, input: Object.fromEntries(Object.entries(v).map(([a, b]) => [a, Number(b)])) });
      toast(t("{n} peraturan dicipta (dimatikan)", { n: j.ids.length }));
      onDone();
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }
  const capErr = Number(v.zero_cap) > 0 && Number(v.max_cpa) > 0 && Number(v.zero_cap) > Number(v.max_cpa);
  const ready = advs.length > 0 && Object.values(v).every((x) => Number(x) > 0) && !capErr;
  return (
    <Dialog title={t("Jana Pintar")} onClose={onClose} wide
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={!ready || busy} onClick={() => void go()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}{busy ? t("Menjana…") : t("Jana peraturan")}
        </button>
      </>}>
      <p className="text-sm text-muted-fg">{t("Isi had harian anda. Kami bina empat peraturan asas: henti sementara ad group tanpa penukaran, henti sementara ad group CPA melebihi had, henti sementara iklan CPC tinggi, serta uji & tapis kreatif. Semua dicipta dalam keadaan mati supaya anda boleh semak dahulu.")}</p>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-sm font-semibold text-ink">{t("Akaun iklan (maksimum 10)")}</p>
          <AccountPicker value={advs} onChange={setAdvs} accounts={accounts} />
        </div>
        <div className="space-y-2">
          {rows.map((r) => (
            <label key={r.k} className="block">
              <span className="text-sm font-semibold text-ink">{t(r.label)}</span>
              <input className={field} inputMode="decimal" value={v[r.k]} onChange={(e) => setV({ ...v, [r.k]: e.target.value })} />
              <span className="block text-xs text-muted-fg">{t(r.hint)}</span>
            </label>
          ))}
          {capErr && <p className="text-sm font-semibold text-danger" role="alert">{t("Had belanja ad group tanpa penukaran mesti ≤ CPA maksimum.")}</p>}
        </div>
      </div>
      {err && <p className="mt-2 text-sm text-danger">{err}</p>}
    </Dialog>
  );
}

/* ── Condition Dry Run ──────────────────────────────────────────── */

function SnapLine({ s }: { s: Snap }) {
  const t = useT();
  const tx = useText();
  return (
    <li className={`flex flex-wrap items-baseline gap-x-1.5 ${s.ok ? "text-emerald-800" : "text-slate-600"}`}>
      {s.ok ? <Check className="h-3 w-3 shrink-0" aria-hidden="true" /> : <X className="h-3 w-3 shrink-0" aria-hidden="true" />}
      <span>{s.cond ? ttCondText(s.cond, t) : t(s.label)}</span>
      <span className="font-semibold tabular-nums">→ {fmtNum(s.actual)}{s.a != null || s.b != null ? ` (A ${fmtNum(s.a)} · B ${fmtNum(s.b)})` : ""}</span>
      {s.note && <span className="text-xs text-muted-fg">· {tx(s.note)}</span>}
    </li>
  );
}

function DryTable({ d }: { d: DryResp }) {
  const t = useT();
  const tx = useText();
  if (d.error) return <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">{tx(d.error)}</p>;
  const would = d.rows.filter((r) => r.would).length;
  return (
    <div className="space-y-2">
      <p className="text-sm text-ink">
        {t("{w} daripada {n} sasaran akan dicetuskan sekarang.", { w: would, n: d.total })}{" "}
        <span className="text-xs text-muted-fg">{t("Hari akaun: {d} ({z})", { d: d.today ?? "—", z: d.tz ?? "—" })}{d.demo ? ` · ${t("Data demo")}` : ""}</span>
      </p>
      {d.warning && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{tx(d.warning)}</p>}
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
            <tr><th className="px-3 py-2">{t("Sasaran")}</th><th className="px-3 py-2">{t("Status")}</th><th className="px-3 py-2">{t("Cabang")}</th><th className="px-3 py-2">{t("Dicetuskan?")}</th><th className="px-3 py-2">{t("Syarat: ambang → nilai sebenar")}</th></tr>
          </thead>
          <tbody className="divide-y divide-line/60">
            {d.rows.map((r) => (
              <tr key={`${r.adv}:${r.id}`} className="align-top">
                <td className="max-w-[240px] px-3 py-2">
                  <span className="pv block truncate font-semibold text-ink">{r.name}</span>
                  <span className="block text-xs text-muted-fg">{r.id}</span>
                  {r.level === "material" && r.ad && <span className="pv block truncate text-xs text-muted-fg">{t("Iklan")} · {r.ad}</span>}
                  {r.level !== "campaign" && <span className="pv block truncate text-xs text-muted-fg">{r.campaign}</span>}
                </td>
                <td className="px-3 py-2 text-xs">{t(STATUS_LABEL[r.status])}</td>
                <td className="px-3 py-2 tabular-nums">{r.branch == null ? "—" : r.branch + 1}</td>
                <td className="px-3 py-2">
                  {r.would ? <span className="chip bg-emerald-100 text-emerald-800">{t("Ya")}</span> : <span className="chip bg-slate-100 text-slate-700">{t("Tidak")}</span>}
                  {r.note && <p className="mt-1 text-xs text-muted-fg">{tx(r.note)}</p>}
                </td>
                <td className="px-3 py-2 text-xs">
                  {r.snaps.map((g, i) => (
                    <div key={i} className={i ? "mt-1.5 border-t border-line/60 pt-1.5" : ""}>
                      {r.snaps.length > 1 && <p className="font-semibold text-muted-fg">{t("Cabang {n}", { n: i + 1 })}</p>}
                      <ul className="space-y-0.5">{g.map((s, j) => <SnapLine key={j} s={s} />)}</ul>
                    </div>
                  ))}
                </td>
              </tr>
            ))}
            {!d.rows.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-xs text-muted-fg">{t("Tiada sasaran dijumpai dengan penapis status ini.")}</td></tr>}
          </tbody>
        </table>
      </div>
      {d.total > d.rows.length && <p className="text-xs text-muted-fg">{t("Menunjukkan {a} daripada {b} sasaran.", { a: d.rows.length, b: d.total })}</p>}
    </div>
  );
}

function DryRunDialog({ rule, onClose }: { rule: RuleRow; onClose: () => void }) {
  const t = useT();
  const [d, setD] = useState<DryResp | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let alive = true;
    post<DryResp>({ op: "dry_run", id: rule.id }).then((x) => alive && setD(x)).catch((e) => alive && setErr(String(e?.message || e)));
    return () => { alive = false; };
  }, [rule.id]);
  return (
    <Dialog title={t("Uji syarat: {n}", { n: rule.name })} onClose={onClose} wide>
      <p className="mb-2 text-xs text-muted-fg">{t("Ujian ini hanya membaca data — tiada tindakan dibuat dan tiada log ditulis.")}</p>
      {err ? <p className="text-sm text-danger">{err}</p> : d ? <DryTable d={d} /> : <Loading />}
    </Dialog>
  );
}

/* ── Editor ─────────────────────────────────────────────────────── */

function RuleEditor({ edit, goTab }: { edit: string; goTab: (k: string) => void }) {
  const t = useT();
  const nav = useNav();
  const isNew = edit === "new";
  const { data: loaded, loading, error, reload } = useJson<{ rule: RuleRow }>(isNew ? null : `${API}?view=rule&id=${encodeURIComponent(edit)}`);
  const { data: modeData } = useJson<{ mode: Mode; write_mode: WriteMode }>("/api/brand/ads/rules?view=mode");
  const tg = useTargets();
  const accounts = tg ? tg.accounts : null;
  const [r, setR] = useState<TtRuleInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dry, setDry] = useState<DryResp | null>(null);
  const [dryBusy, setDryBusy] = useState(false);

  useEffect(() => {
    if (loaded?.rule) {
      const x = loaded.rule;
      setR({
        name: x.name, scope: x.scope, trigger_mode: x.trigger_mode, check_interval_min: x.check_interval_min, effective_start: x.effective_start,
        effective_end: x.effective_end, timezone: x.timezone, status_filter: x.status_filter ?? [], targets: { advertiser_ids: x.targets?.advertiser_ids ?? [], label_ids: x.targets?.label_ids ?? [] },
        branches: x.branches, template: x.template ?? null,
      });
    }
  }, [loaded]);

  if (!isNew && loading && !r) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (!isNew && error) return <ErrorBox text={error} retry={reload} />;
  if (!r) return <ScenarioPicker onBack={() => nav({ edit: null })} onPick={(x) => setR(x)} />;

  const set = (patch: Partial<TtRuleInput>) => { setR({ ...r, ...patch }); setDry(null); };
  const sc = ttRuleScore(r);
  const warnIdx = ttStatusWarning(r);

  async function save() {
    if (!ttHasTargets(r?.targets)) {
      const ok = await confirmDialog({
        title: t("Tiada sasaran"), text: t("Peraturan ini belum ada akaun iklan sasaran — ia tidak akan berjalan. Simpan juga?"),
        confirmText: t("Simpan juga"), cancelText: t("Batal"),
      });
      if (!ok) return;
    } else if (r && !r.targets.advertiser_ids.length && tg?.labels
      && !tg.labels.some((l) => (r.targets.label_ids ?? []).includes(l.id) && l.advertiser_ids.length > 0)) {
      const ok = await confirmDialog({
        title: t("Label tiada akaun"), text: t("Label sasaran belum ada akaun iklan — peraturan ini tidak akan berjalan sehingga akaun diikat pada label di tab Label. Simpan juga?"),
        confirmText: t("Simpan juga"), cancelText: t("Batal"),
      });
      if (!ok) return;
    }
    setBusy(true); setErr("");
    try {
      await post<{ id: number }>({ op: "save", id: isNew ? undefined : Number(edit), rule: r });
      toast(isNew ? t("Peraturan disimpan (dimatikan). Hidupkan di senarai apabila sedia.") : t("Peraturan dikemas kini"));
      nav({ edit: null });
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }
  async function runDry() {
    setDryBusy(true); setErr("");
    try {
      setDry(await post<DryResp>({ op: "dry_run", id: isNew ? undefined : Number(edit), rule: r }));
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setDryBusy(false);
    }
  }
  const toggleStatus = (k: TtStatus) => set({ status_filter: r.status_filter.includes(k) ? r.status_filter.filter((x) => x !== k) : [...r.status_filter, k] });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={() => nav({ edit: null })}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali ke senarai")}</button>
        <h2 className="flex-1 text-lg font-extrabold text-ink">{isNew ? t("Cipta peraturan") : t("Edit peraturan")}</h2>
        <span className="chip bg-primary/10 text-primary">{t(TT_SCOPE_LABEL[r.scope])}</span>
      </div>
      {modeData && <ModeBanners mode={modeData.mode} write={modeData.write_mode} goTab={goTab} />}
      {r.scope === "material" && (
        <p className="flex items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-900">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t("Bahan Kreatif hanya untuk iklan Smart+ (dinaik taraf): setiap video / karusel dalam iklan dinilai sendiri. Sekurang-kurangnya satu kreatif kekal hidup dalam setiap iklan — kreatif terakhir yang hidup tidak akan dimatikan. \"Sedang dihantar\" = hanya kreatif yang hidup.")}</span>
        </p>
      )}

      <Section title={t("Maklumat asas")}>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block md:col-span-2">
            <span className="text-sm font-semibold text-ink">{t("Nama peraturan")}</span>
            <input className={field} value={r.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} placeholder={t("Contoh: Henti sementara ad group tanpa penukaran")} />
          </label>
          <div className="md:col-span-2">
            <span className="text-sm font-semibold text-ink">{t("Mod pencetus")}</span>
            <Choice name="trig" value={r.trigger_mode} onChange={(v) => set({ trigger_mode: v })} options={[
              { key: "repeat", label: t("Berulang"), hint: t("Boleh bertindak setiap kali semakan mendapati syarat dipenuhi.") },
              { key: "stop_once_daily", label: t("Sekali sehari bagi setiap sasaran"), hint: t("Setiap sasaran ditindak paling banyak sekali sehari (hari akaun iklan).") },
            ]} />
          </div>
          <label className="block">
            <span className="text-sm font-semibold text-ink">{t("Selang semakan")}</span>
            <select className={field} value={r.check_interval_min} onChange={(e) => set({ check_interval_min: Number(e.target.value) })}>
              {INTERVALS.map((m) => <option key={m} value={m}>{intervalText(m, t)}</option>)}
            </select>
          </label>
          <div>
            <span className="text-sm font-semibold text-ink">{t("Masa berkuat kuasa (pilihan)")}</span>
            <div className="mt-1 grid grid-cols-2 gap-2">
              <input type="time" className={field} value={r.effective_start ?? ""} onChange={(e) => set({ effective_start: e.target.value || null })} aria-label={t("Mula")} />
              <input type="time" className={field} value={r.effective_end ?? ""} onChange={(e) => set({ effective_end: e.target.value || null })} aria-label={t("Tamat")} />
              <select className={`${field} col-span-2`} value={r.timezone} onChange={(e) => set({ timezone: e.target.value })} aria-label={t("Zon waktu")}>
                {TIMEZONES.map((z) => <option key={z.tz} value={z.tz}>{z.label}</option>)}
              </select>
            </div>
            <p className="mt-1 text-xs text-muted-fg">{t("Kosongkan untuk semak sepanjang hari. Zon waktu ini juga menentukan \"hari ini\" bagi julat masa syarat.")}</p>
          </div>
          <div className="md:col-span-2">
            <span className="inline-flex items-center gap-1 text-sm font-semibold text-ink">{t("Penapis status sasaran")}
              <InfoTip label={t("Maksud {h}", { h: t("Penapis status sasaran") })} text={t("Hanya objek dengan status ini disemak. Jika tiada dipilih, semua status disemak.")} /></span>
            <div className="mt-1 flex flex-wrap gap-3">
              {TT_STATUSES.map((s) => (
                <label key={s.key} className="flex cursor-pointer items-center gap-1.5 text-sm">
                  <input type="checkbox" className="h-4 w-4" checked={r.status_filter.includes(s.key)} onChange={() => toggleStatus(s.key)} />{t(s.label)}
                </label>
              ))}
            </div>
            {warnIdx != null && (
              <p className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{t("\"Henti sementara\" dalam cabang {n} akan berulang pada objek yang sudah dihentikan sementara setiap kali semakan. Cadangan penapis status: Sedang dihantar + Tidak dihantar.", { n: warnIdx + 1 })}</span>
                <button type="button" className="font-semibold underline" onClick={() => set({ status_filter: ["delivering", "not_delivering"] })}>{t("Guna cadangan")}</button>
              </p>
            )}
          </div>
        </div>
      </Section>

      <Section title={t("Sasaran")} hint={r.scope === "material"
        ? t("Pilih akaun iklan secara terus atau melalui label (maksimum 10 akaun). Hanya iklan Smart+ di dalamnya disemak (kempen Manual dan GMV Max tidak termasuk).")
        : t("Pilih akaun iklan secara terus atau melalui label (maksimum 10 akaun). Semua kempen Manual dan Smart+ di dalamnya disemak (kempen GMV Max tidak termasuk).")}>
        <AccountPicker value={r.targets.advertiser_ids} onChange={(v) => set({ targets: { ...r.targets, advertiser_ids: v } })} accounts={accounts}
          labels={tg?.labels ?? []} labelValue={r.targets.label_ids ?? []} onLabels={(v) => set({ targets: { ...r.targets, label_ids: v } })} />
      </Section>

      <Section title={t("Syarat & tindakan")} hint={t("Cabang disemak ikut susunan. Setiap sasaran ikut cabang pertama yang syaratnya dipenuhi.")}>
        <div className="space-y-3">
          {r.branches.map((b, i) => (
            <BranchEditor key={i} idx={i} count={r.branches.length} b={b} scope={r.scope}
              onChange={(nb) => set({ branches: r.branches.map((x, j) => (j === i ? nb : x)) })}
              onMove={(d) => { const a = [...r.branches]; const [x] = a.splice(i, 1); a.splice(i + d, 0, x); set({ branches: a }); }}
              onDelete={() => set({ branches: r.branches.filter((_, j) => j !== i) })} />
          ))}
        </div>
        {r.branches.length < 10 && (
          <button type="button" className="btn-ghost mt-3" onClick={() => set({ branches: [...r.branches, blankTtRule(r.scope).branches[0]] })}>
            <Plus className="h-4 w-4" aria-hidden="true" />{t("Tambah cabang")}
          </button>
        )}
      </Section>

      <Section title={t("Ringkasan")}>
        <p className="text-sm text-ink">{ttRuleSummary(r, t)}</p>
        <div className="mt-2 flex flex-wrap items-start gap-2">
          <span className={`chip ${scoreTone(sc.score)}`}>{t("Skor {n}", { n: sc.score })}</span>
          <ul className="min-w-0 flex-1 space-y-0.5 text-xs text-muted-fg">{sc.reasons.map((x) => <li key={x}>• {t(x)}</li>)}</ul>
        </div>
      </Section>

      <Section title={t("Pratonton pelaksanaan")} hint={t("Uji syarat ke atas data terkini sebelum menyimpan. Hanya membaca — tiada tindakan dibuat.")}>
        <button type="button" className="btn-ghost" disabled={dryBusy || !ttHasTargets(r.targets)} onClick={() => void runDry()}>
          {dryBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />}{t("Uji syarat sekarang")}
        </button>
        {!ttHasTargets(r.targets) && <p className="mt-1 text-xs text-muted-fg">{t("Pilih akaun iklan dahulu.")}</p>}
        {dry && <div className="mt-3"><DryTable d={dry} /></div>}
      </Section>

      {err && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{err}</p>}
      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap justify-end gap-2 rounded-xl bg-white/90 px-1 py-3 backdrop-blur">
        <button type="button" className="btn-ghost" onClick={() => nav({ edit: null })}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Simpan peraturan")}
        </button>
      </div>
    </div>
  );
}

function ScenarioPicker({ onBack, onPick }: { onBack: () => void; onPick: (r: TtRuleInput) => void }) {
  const t = useT();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali ke senarai")}</button>
        <h2 className="flex-1 text-lg font-extrabold text-ink">{t("Cipta peraturan")}</h2>
      </div>
      <Section title={t("Pilih senario")}>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {TT_SCENARIOS.map((s) => (
            <button key={s.scope} type="button" disabled={s.soon} onClick={() => !s.soon && onPick(blankTtRule(s.scope as TtScope))}
              className={`rounded-xl border-2 border-line bg-white p-3 text-left transition-colors ${s.soon ? "cursor-not-allowed opacity-60" : "hover:border-primary"}`}>
              <p className="flex items-center gap-1.5 font-bold text-ink">{t(s.label)}{s.soon && <span className="chip bg-slate-100 text-slate-700">{t("Akan datang")}</span>}</p>
              <p className="mt-0.5 text-xs text-muted-fg">{t(s.text)}</p>
            </button>
          ))}
        </div>
      </Section>
      <Section title={t("Atau mula dari templat")}>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {TT_TEMPLATES.map((tp) => (
            <button key={tp.key} type="button" onClick={() => onPick(fromTtTemplate(tp, t(tp.label)))}
              className="rounded-xl border border-line bg-white p-3 text-left transition-colors hover:border-primary">
              <p className="font-semibold text-ink">{t(tp.label)}</p>
              <p className="mt-0.5 text-xs text-muted-fg">{t(TT_SCOPE_LABEL[tp.scope])}</p>
              <p className="mt-1 line-clamp-3 text-xs text-muted-fg">{ttRuleSummary(tp.rule, t)}</p>
            </button>
          ))}
        </div>
      </Section>
    </div>
  );
}

const hasClose = (b: TtBranch) => b.actions.some((a) => a.code === "custom_close_other_ads");

function BranchEditor({ idx, count, b, scope, onChange, onMove, onDelete }: {
  idx: number; count: number; b: TtBranch; scope: TtScope; onChange: (b: TtBranch) => void; onMove: (d: -1 | 1) => void; onDelete: () => void;
}) {
  const t = useT();
  const metrics = ttMetricsFor(scope);
  const usable = ttCondsOf(b.conditions).filter((c) => c.compare === "value" && !["name", "id"].includes(TT_METRIC[c.metric]?.kind ?? ""));
  const close = hasClose(b);
  const setActions = (actions: TtAction[]) => onChange({ ...b, actions, ...(actions.some((a) => a.code === "custom_close_other_ads") ? { match: "all_match" as const, top_n: null } : {}) });
  const key = (c: TtCond) => `${c.metric}|${c.window}`;
  return (
    <div className="rounded-xl border border-line bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center gap-1">
        <p className="flex-1 text-sm font-bold text-ink">{t("Cabang {n}", { n: idx + 1 })}</p>
        {count > 1 && (
          <>
            <IconBtn label={t("Naik")} onClick={() => idx > 0 && onMove(-1)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></IconBtn>
            <IconBtn label={t("Turun")} onClick={() => idx < count - 1 && onMove(1)}><ArrowDown className="h-4 w-4" aria-hidden="true" /></IconBtn>
            <IconBtn label={t("Buang cabang")} danger onClick={onDelete}><Trash2 className="h-4 w-4" aria-hidden="true" /></IconBtn>
          </>
        )}
      </div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-fg">{t("Apabila")}</p>
      {close && <p className="mb-2 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900">{t("\"Tutup iklan lain pada jualan pertama\" hanya menggunakan julat masa dalam syarat. Apabila mana-mana iklan dalam ad group mendapat jualan, iklan tanpa jualan dalam ad group itu ditutup secara automatik.")}</p>}
      <GroupEditor g={b.conditions} depth={1} metrics={metrics} onChange={(g) => onChange({ ...b, conditions: g })} />
      <p className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wide text-muted-fg">{t("Maka")}</p>
      <div className="space-y-2">
        {b.actions.map((a, i) => (
          <ActionEditor key={i} a={a} scope={scope}
            onChange={(na) => setActions(b.actions.map((x, j) => (j === i ? na : x)))}
            onDelete={b.actions.length > 1 ? () => setActions(b.actions.filter((_, j) => j !== i)) : undefined} />
        ))}
      </div>
      {b.actions.length < 5 && (
        <button type="button" className="btn-ghost mt-2 !px-2 !py-1 text-xs" onClick={() => setActions([...b.actions, { code: ttActionsFor(scope)[1]?.code ?? "DISABLE" }])}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah tindakan")}
        </button>
      )}
      <div className="mt-3 rounded-lg bg-slate-50 p-2">
        <p className="mb-1 text-xs font-semibold text-muted-fg">{t("Mod padanan")}</p>
        <div className="flex flex-wrap gap-2">
          {([["all_match", "Semua yang sepadan"], ["any_match", "Satu sahaja setiap semakan"], ["top_n_match", "Top N"]] as const).map(([k, l]) => (
            <label key={k} className={`flex items-center gap-1.5 text-sm ${close && k !== "all_match" ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}>
              <input type="radio" name={`match-${idx}`} className="h-4 w-4" checked={b.match === k} disabled={close && k !== "all_match"}
                onChange={() => onChange({ ...b, match: k, top_n: k === "top_n_match" ? b.top_n ?? (usable[0] ? { count: 3, metric: usable[0].metric, window: usable[0].window, custom: usable[0].custom ?? null, order: "desc" } : null) : null })} />
              {t(l)}
            </label>
          ))}
        </div>
        {close && <p className="mt-1 text-xs text-muted-fg">{t("Tindakan ini hanya menyokong \"Semua yang sepadan\".")}</p>}
        {b.match === "top_n_match" && (
          usable.length ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span>{t("Top")}</span>
              <input className={`${smallField} !w-16`} inputMode="numeric" value={b.top_n?.count ?? 3} aria-label={t("Bilangan")}
                onChange={(e) => b.top_n && onChange({ ...b, top_n: { ...b.top_n, count: Math.max(1, Math.min(100, Number(e.target.value.replace(/\D/g, "")) || 1)) } })} />
              <span>{t("ikut")}</span>
              <select className={`${smallField} !w-auto`} aria-label={t("Metrik susunan")} value={b.top_n ? `${b.top_n.metric}|${b.top_n.window}` : ""}
                onChange={(e) => {
                  const c = usable.find((x) => key(x) === e.target.value);
                  if (c) onChange({ ...b, top_n: { count: b.top_n?.count ?? 3, metric: c.metric, window: c.window, custom: c.custom ?? null, order: b.top_n?.order ?? "desc" } });
                }}>
                {[...new Map(usable.map((c) => [key(c), c])).values()].map((c) => (
                  <option key={key(c)} value={key(c)}>{t(TT_METRIC[c.metric].label)}{TT_METRIC[c.metric].windowed ? ` · ${t(TT_WINDOWS.find((w) => w.key === c.window)?.label ?? c.window)}` : ""}</option>
                ))}
              </select>
              <select className={`${smallField} !w-auto`} value={b.top_n?.order ?? "desc"} aria-label={t("Susunan")}
                onChange={(e) => b.top_n && onChange({ ...b, top_n: { ...b.top_n, order: e.target.value as "asc" | "desc" } })}>
                <option value="desc">{t("tinggi ke rendah")}</option>
                <option value="asc">{t("rendah ke tinggi")}</option>
              </select>
              <span className="text-xs text-muted-fg">{t("bagi setiap akaun iklan")}</span>
            </div>
          ) : <p className="mt-2 text-xs text-amber-800">{t("Top N perlukan sekurang-kurangnya satu syarat nombor (ikut nilai) untuk disusun.")}</p>
        )}
      </div>
    </div>
  );
}

const blankCond = (): TtCond => ({ metric: "spend", window: "today", compare: "value", op: "greater", value: 0 });

function GroupEditor({ g, depth, metrics, onChange, onDelete }: {
  g: TtGroup; depth: number; metrics: TtMetric[]; onChange: (g: TtGroup) => void; onDelete?: () => void;
}) {
  const t = useT();
  const total = ttCondsOf(g).length;
  return (
    <div className={depth > 1 ? "rounded-lg border border-dashed border-line p-2" : ""}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-lg border border-line text-xs font-bold" role="radiogroup" aria-label={t("Logik kumpulan")}>
          {(["AND", "OR"] as const).map((l) => (
            <button key={l} type="button" role="radio" aria-checked={g.logic === l} onClick={() => onChange({ ...g, logic: l })}
              className={`px-3 py-1.5 ${g.logic === l ? "bg-primary text-white" : "bg-white text-muted-fg"}`}>{l === "AND" ? t("DAN") : t("ATAU")}</button>
          ))}
        </div>
        <span className="text-xs text-muted-fg">{g.logic === "AND" ? t("semua syarat mesti dipenuhi") : t("mana-mana satu syarat dipenuhi")}</span>
        {onDelete && <button type="button" className="ml-auto text-xs font-semibold text-red-700 hover:underline" onClick={onDelete}>{t("Buang kumpulan")}</button>}
      </div>
      <div className="space-y-2">
        {g.items.map((it, i) =>
          isTtGroup(it) ? (
            <GroupEditor key={i} g={it} depth={depth + 1} metrics={metrics}
              onChange={(ng) => onChange({ ...g, items: g.items.map((x, j) => (j === i ? ng : x)) })}
              onDelete={() => onChange({ ...g, items: g.items.filter((_, j) => j !== i) })} />
          ) : (
            <CondEditor key={i} c={it} metrics={metrics}
              onChange={(nc) => onChange({ ...g, items: g.items.map((x, j) => (j === i ? nc : x)) })}
              onDelete={() => onChange({ ...g, items: g.items.filter((_, j) => j !== i) })} />
          )
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {total < 20 && (
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange({ ...g, items: [...g.items, blankCond()] })}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah syarat")}
          </button>
        )}
        {depth < 3 && total < 20 && (
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange({ ...g, items: [...g.items, { logic: g.logic === "AND" ? "OR" : "AND", items: [blankCond()] }] })}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah kumpulan")}
          </button>
        )}
      </div>
    </div>
  );
}

function CondEditor({ c, metrics, onChange, onDelete }: { c: TtCond; metrics: TtMetric[]; onChange: (c: TtCond) => void; onDelete: () => void }) {
  const t = useT();
  const m = TT_METRIC[c.metric] ?? metrics[0];
  const groups = TT_GROUPS.filter((g) => metrics.some((x) => x.group === g.key));
  const pctSuffix = c.compare !== "value" || m.kind === "pct";
  const num = (s: string) => Number(s.replace(/\D/g, ""));
  const pickMetric = (k: string) => {
    const nm = TT_METRIC[k];
    const base: TtCond = { ...c, metric: k };
    if (!nm.windowed) { base.compare = "value"; base.window = "today"; base.custom = null; }
    if (nm.kind === "name") { base.op = "like"; base.value = ""; }
    else if (nm.kind === "id") { base.op = "in"; base.value = ""; }
    else if (!NUM_OPS.some((o) => o.op === c.op)) { base.op = "greater"; base.value = 0; }
    onChange(base);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-50 p-2">
      <select className={`${smallField} !w-auto max-w-[260px]`} value={m.key} onChange={(e) => pickMetric(e.target.value)} aria-label={t("Metrik")}>
        {groups.map((g) => (
          <optgroup key={g.key} label={t(g.label)}>
            {metrics.filter((x) => x.group === g.key).map((x) => <option key={x.key} value={x.key} disabled={x.unavailable}>{t(x.label)}{x.unavailable ? ` (${t("belum tersedia")})` : ""}</option>)}
          </optgroup>
        ))}
      </select>
      {m.tip && !m.unavailable && <InfoTip label={t("Maksud {h}", { h: t(m.label) })} text={t(m.tip)} />}
      {m.unavailable && <InfoTip label={t("Belum tersedia")} text={t(m.tip ?? TT_UNAVAILABLE_TIP)} />}
      {m.windowed && (
        <select className={`${smallField} !w-auto`} value={c.compare} aria-label={t("Bandingan")}
          onChange={(e) => onChange({ ...c, compare: e.target.value as TtCond["compare"], cmp_a: e.target.value === "custom" ? c.cmp_a ?? { from: 1, to: 1 } : null, cmp_b: e.target.value === "custom" ? c.cmp_b ?? { from: 2, to: 2 } : null })}>
          {COMPARES.map((x) => <option key={x.key} value={x.key}>{t(x.label)}</option>)}
        </select>
      )}
      {m.windowed && c.compare === "value" && (
        <select className={`${smallField} !w-auto max-w-[240px]`} value={c.window} aria-label={t("Julat masa")}
          onChange={(e) => onChange({ ...c, window: e.target.value as TtCond["window"], custom: e.target.value === "custom" ? c.custom ?? { from: 7, to: 1 } : null })}>
          {TT_WINDOWS.map((w) => <option key={w.key} value={w.key}>{t(w.label)}</option>)}
        </select>
      )}
      {m.windowed && c.compare === "value" && c.window === "custom" && (
        <span className="flex items-center gap-1 text-xs">
          {t("dari")}<input className={`${smallField} !w-14`} inputMode="numeric" value={c.custom?.from ?? 7} aria-label={t("Dari (hari lalu)")}
            onChange={(e) => onChange({ ...c, custom: { from: num(e.target.value) || 2, to: c.custom?.to ?? 1 } })} />
          {t("hingga")}<input className={`${smallField} !w-14`} inputMode="numeric" value={c.custom?.to ?? 1} aria-label={t("Hingga (hari lalu)")}
            onChange={(e) => onChange({ ...c, custom: { from: c.custom?.from ?? 7, to: num(e.target.value) || 0 } })} />{t("hari lalu")}
        </span>
      )}
      {m.windowed && c.compare === "custom" && (
        <span className="flex flex-wrap items-center gap-1 text-xs">
          A<input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_a?.from ?? 1} aria-label="A from" onChange={(e) => onChange({ ...c, cmp_a: { from: num(e.target.value), to: c.cmp_a?.to ?? 1 } })} />–
          <input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_a?.to ?? 1} aria-label="A to" onChange={(e) => onChange({ ...c, cmp_a: { from: c.cmp_a?.from ?? 1, to: num(e.target.value) } })} />
          {t("vs")} B<input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_b?.from ?? 2} aria-label="B from" onChange={(e) => onChange({ ...c, cmp_b: { from: num(e.target.value), to: c.cmp_b?.to ?? 2 } })} />–
          <input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_b?.to ?? 2} aria-label="B to" onChange={(e) => onChange({ ...c, cmp_b: { from: c.cmp_b?.from ?? 2, to: num(e.target.value) } })} />{t("hari lalu")}
        </span>
      )}
      {m.kind === "name" ? (
        <>
          <select className={`${smallField} !w-auto`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as TtCond["op"] })} aria-label={t("Operator")}>
            {STR_OPS.map((o) => <option key={o.op} value={o.op}>{t(o.label)}</option>)}
          </select>
          <input className={`${smallField} !w-auto min-w-[140px] flex-1`} value={String(c.value)} maxLength={200} onChange={(e) => onChange({ ...c, value: e.target.value })} aria-label={t("Teks")} />
        </>
      ) : m.kind === "id" ? (
        <>
          <select className={`${smallField} !w-auto`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as TtCond["op"] })} aria-label={t("Operator")}>
            {ID_OPS.map((o) => <option key={o.op} value={o.op}>{t(o.label)}</option>)}
          </select>
          <input className={`${smallField} !w-auto min-w-[160px] flex-1`} value={String(c.value)} onChange={(e) => onChange({ ...c, value: e.target.value })} placeholder={t("ID, pisahkan dengan koma")} aria-label={t("Senarai ID")} />
        </>
      ) : (
        <>
          <select className={`${smallField} !w-16`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as TtCond["op"] })} aria-label={t("Operator")}>
            {NUM_OPS.map((o) => <option key={o.op} value={o.op}>{o.sym}</option>)}
          </select>
          <span className="flex items-center gap-1">
            <input className={`${smallField} !w-24`} inputMode="decimal" value={String(c.value)} aria-label={t("Nilai ambang")}
              onChange={(e) => onChange({ ...c, value: e.target.value as unknown as number })} />
            {pctSuffix && <span className="text-xs text-muted-fg">%</span>}
            {m.kind === "hours" && <span className="text-xs text-muted-fg">{t("jam")}</span>}
          </span>
        </>
      )}
      <button type="button" className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-red-700 hover:bg-red-50" onClick={onDelete} aria-label={t("Buang syarat")} title={t("Buang syarat")}>
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

function ActionEditor({ a, scope, onChange, onDelete }: { a: TtAction; scope: TtScope; onChange: (a: TtAction) => void; onDelete?: () => void }) {
  const t = useT();
  const defs = ttActionsFor(scope);
  const groups = [...new Set(defs.map((d) => d.group))];
  const def = TT_ACTION[a.code];
  const pick = (code: string) => {
    const d = TT_ACTION[code];
    onChange(d?.param ? { code, value: d.param === "percent" ? 20 : d.param === "amount" ? 10 : 50 } : { code });
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-primary/5 p-2">
      <select className={`${smallField} !w-auto max-w-[280px]`} value={a.code} onChange={(e) => pick(e.target.value)} aria-label={t("Tindakan")}>
        {groups.map((g) => (
          <optgroup key={g} label={t(g)}>
            {defs.filter((d) => d.group === g).map((d) => <option key={d.code} value={d.code}>{t(d.label)}</option>)}
          </optgroup>
        ))}
      </select>
      {def?.param && (
        <span className="flex items-center gap-1">
          <input className={`${smallField} !w-24`} inputMode="decimal" value={a.value ?? ""} aria-label={t("Nilai")} onChange={(e) => onChange({ ...a, value: e.target.value as unknown as number })} />
          {def.param === "percent" && <span className="text-xs text-muted-fg">%</span>}
        </span>
      )}
      {a.code === "DELETE" && <span className="text-xs text-amber-800">{t("Padam tidak boleh dibuat asal — ia sentiasa menunggu kelulusan anda, walaupun dalam mod Auto penuh.")}</span>}
      {a.code.startsWith("bid:") && <span className="text-xs text-muted-fg">{t("Hanya untuk ad group kempen Manual yang guna bida tersuai; yang lain dilangkau.")}</span>}
      {a.code.startsWith("budget:") && scope === "adgroup" && <span className="text-xs text-muted-fg">{t("Bajet harian ad group Manual berubah mulai esok (cara TikTok).")}</span>}
      {a.code === "notify:webhook" && <span className="text-xs text-muted-fg">{t("Notifikasi muncul di loceng papan pemuka.")}</span>}
      {onDelete && (
        <button type="button" className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-red-700 hover:bg-red-50" onClick={onDelete} aria-label={t("Buang tindakan")} title={t("Buang tindakan")}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/* ── Log Aktiviti → Pelaksanaan Peraturan ───────────────────────── */

type Exec = {
  id: number; rule_id: number | null; rule_name: string; scope: string; advertiser_id: string; campaign_id: string | null; object_type: string; object_id: string;
  object_name: string | null; branch_idx: number | null; action_code: string; action_value: any; conditions: Snap[] | null; before: any; after: any;
  warnings: string[] | null; result: string; reason: string | null; error: string | null; mode: string | null; executed_at: string;
  decided_name: string | null; decided_at: string | null; audit_id: number | null; proposal_id: number | null;
  match_mode: string | null; top_n: number | null;
};
type ExecResp = { rows: Exec[]; total: number; page: number; pending: number; rules: { id: number; name: string }[] };
type Preview = { id: number; object_id: string; name: string; action: string; before: any; after: any; warnings: string[]; error: string | null; requests?: { path: string; body: unknown }[] };

const LEVELS: { key: string; label: string }[] = [
  { key: "campaign", label: "Kempen" }, { key: "adgroup", label: "Ad Group" }, { key: "ad", label: "Iklan" }, { key: "material", label: "Bahan Kreatif" },
];
const RESULTS = [
  { key: "success", label: "Berjaya sahaja" }, { key: "failed", label: "Gagal sahaja" }, { key: "partial", label: "Berjaya sebahagian" },
  { key: "skipped", label: "Dilangkau sahaja" }, { key: "pending_approval", label: "Belum diluluskan" }, { key: "expired", label: "Tamat tempoh" }, { key: "rejected", label: "Ditolak" },
];
const actionLabel = (code: string, t: (k: string) => string, value?: any) => {
  const d = TT_ACTION[code];
  if (!d) return code;
  const v = value && typeof value === "object" && value.value != null && value.value !== "" ? Number(value.value) : null;
  return d.param && (v == null || !Number.isFinite(v)) ? t(d.label) : ttActionText({ code, value: v }, t);
};

/** Multi-select, searchable rule picker (AdRate "Select rules"). */
function RulePick({ rules, value, onChange }: { rules: { id: number; name: string }[]; value: number[]; onChange: (v: number[]) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = rules.filter((r) => !q || r.name.toLowerCase().includes(q.toLowerCase()));
  const label = !value.length ? t("Semua peraturan") : value.length === 1 ? rules.find((r) => r.id === value[0])?.name ?? "1" : t("{n} peraturan", { n: value.length });
  return (
    <div className="relative">
      <button type="button" className="input flex min-h-[40px] w-full min-w-0 items-center justify-between !py-1.5 text-left text-sm" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={t("Pilih peraturan")}>
        <span className="truncate">{label}</span><ChevronRight className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-full min-w-[240px] rounded-xl border border-line bg-white p-2 shadow-lg">
          <input className={`${smallField} w-full`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari peraturan")} aria-label={t("Cari peraturan")} autoFocus />
          <ul className="mt-1 max-h-56 overflow-y-auto">
            {list.map((r) => (
              <li key={r.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-slate-50">
                  <input type="checkbox" className="h-4 w-4" checked={value.includes(r.id)} onChange={() => onChange(value.includes(r.id) ? value.filter((x) => x !== r.id) : [...value, r.id])} />
                  <span className="truncate">{r.name}</span>
                </label>
              </li>
            ))}
            {!list.length && <li className="px-2 py-3 text-center text-xs text-muted-fg">{t("Tiada peraturan")}</li>}
          </ul>
          <div className="mt-1 flex justify-between border-t border-line pt-1">
            <button type="button" className="text-xs font-semibold text-muted-fg hover:underline" onClick={() => onChange([])}>{t("Kosongkan")}</button>
            <button type="button" className="text-xs font-semibold text-primary hover:underline" onClick={() => setOpen(false)}>{t("Selesai")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function TtRuleExecPanel({ reloadKey = 0, goTab }: { reloadKey?: number; goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const params = useSearchParams();
  const blank = { adv: "", level: "", result: "", action: "", target: "", from: "", to: "" };
  const [rules, setRules] = useState<number[]>(() => (params.get("rule") ? [Number(params.get("rule"))].filter((n) => n > 0) : []));
  const [f, setF] = useState(() => ({ ...blank, result: params.get("pending") ? "pending_approval" : "" }));
  const [page, setPage] = useState(1);
  const [k, setK] = useState(0);
  const qs = new URLSearchParams({
    view: "execs", page: String(page), k: String(k + reloadKey), ...(rules.length ? { rules: rules.join(",") } : {}),
    ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)),
  });
  const { data, loading, error, reload } = useJson<ExecResp>(`${API}?${qs.toString()}`);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<Exec | null>(null);
  const [preview, setPreview] = useState<Preview[] | null>(null);
  const [busy, setBusy] = useState("");
  const setv = (key: keyof typeof blank) => (e: { target: { value: string } }) => { setF((x) => ({ ...x, [key]: e.target.value })); setPage(1); };
  const sel = "input min-h-[40px] w-full min-w-0 !py-1.5 text-sm";
  // Results we already know after Tolak / Sahkan & laksana, shown at once and cleared when the refetch lands.
  const [patched, setPatched] = useState<Map<number, string>>(new Map());
  useEffect(() => { setPatched(new Map()); }, [data]);
  const raw = data?.rows ?? [];
  const rows = raw.map((r) => (patched.has(r.id) ? { ...r, result: patched.get(r.id)! } : r));
  const pend = rows.filter((r) => r.result === "pending_approval");
  const pendingNow = Math.max(0, (data?.pending ?? 0) - raw.filter((r) => r.result === "pending_approval" && (patched.get(r.id) ?? "pending_approval") !== "pending_approval").length);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / 50));
  const ids = [...picked].filter((id) => pend.some((p) => p.id === id));

  async function startApprove(list: number[] = ids) {
    setBusy("preview");
    try {
      setPreview((await post<{ rows: Preview[] }>({ op: "approve_preview", ids: list })).rows);
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy("");
    }
  }
  async function doApprove() {
    if (!preview) return;
    setBusy("approve");
    try {
      const j = await post<{ results: { id: number; result: string; message: string | null }[] }>({ op: "approve", ids: preview.filter((p) => !p.error).map((p) => p.id) });
      const okN = j.results.filter((x) => x.result === "success").length;
      const bad = j.results.filter((x) => x.result !== "success");
      toast(bad.length ? t("{a} diluluskan, {b} gagal", { a: okN, b: bad.length }) : t("{a} cadangan diluluskan", { a: okN }), bad.length ? "error" : "success");
      setPatched(new Map(j.results.map((x) => [x.id, x.result] as [number, string])));
      setPreview(null); setPicked(new Set()); setK((x) => x + 1);
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy("");
    }
  }
  async function doReject(list: number[] = ids) {
    const ok = await confirmDialog({ title: t("Tolak {n} cadangan?", { n: list.length }), text: t("Tiada perubahan akan dibuat untuk cadangan ini."), confirmText: t("Tolak"), cancelText: t("Batal"), danger: true });
    if (!ok) return;
    setBusy("reject");
    try {
      const j = await post<{ rejected: number }>({ op: "reject", ids: list });
      toast(t("{n} cadangan ditolak", { n: j.rejected }));
      setPatched(new Map(list.map((id) => [id, "rejected"] as [number, string])));
      setPicked(new Set()); setK((x) => x + 1);
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy("");
    }
  }

  const heads: { h: string; tip?: ReactNode }[] = [
    { h: "Nama Peraturan" }, { h: "Akaun Iklan" }, { h: "Skop" }, { h: "ID Sasaran" }, { h: "Tindakan" },
    {
      h: "Keputusan",
      tip: (
        <>
          <b>{t("Berjaya")}</b>: {t("tindakan dihantar dan TikTok menerimanya.")}<br />
          <b>{t("Gagal")}</b>: {t("TikTok menolak, atau semakan keselamatan kami menghalangnya. Sebabnya ada di Butiran.")}<br />
          <b>{t("Dilangkau")}</b>: {t("syarat dipenuhi tetapi tiada perubahan dibuat (contohnya had harian dicapai atau nilai sudah sama).")}<br />
          <b>{t("Belum diluluskan")}</b>: {t("menunggu anda luluskan sebelum dihantar.")}<br />
          <b>{t("Tamat tempoh")}</b>: {t("tidak diluluskan dalam masa yang ditetapkan, jadi tiada perubahan dibuat.")}<br />
          <b>{t("Ditolak")}</b>: {t("anda menolak cadangan ini, jadi tiada perubahan dibuat.")}
        </>
      ),
    },
    { h: "Masa Dilaksana", tip: t("Masa peraturan dijalankan, dalam waktu Malaysia (MYT, UTC+8).") },
    { h: "Butiran" },
  ];
  return (
    <div className="space-y-3">
      {pendingNow > 0 && f.result !== "pending_approval" && (
        <button type="button" onClick={() => { setF({ ...blank, result: "pending_approval" }); setPage(1); }}
          className="flex w-full items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm font-semibold text-amber-900">
          <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{t("{n} cadangan menunggu kelulusan anda", { n: pendingNow })}</span>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <RulePick rules={data?.rules ?? []} value={rules} onChange={(v) => { setRules(v); setPage(1); }} />
        <input className={sel} value={f.adv} onChange={setv("adv")} placeholder={t("ID Akaun Iklan")} aria-label={t("Tapis ikut ID Akaun Iklan")} inputMode="numeric" />
        <select className={sel} value={f.level} onChange={setv("level")} aria-label={t("Peringkat")}>
          <option value="">{t("Semua peringkat")}</option>
          {LEVELS.map((l) => <option key={l.key} value={l.key}>{t(l.label)}</option>)}
        </select>
        <select className={sel} value={f.result} onChange={setv("result")} aria-label={t("Status")}>
          <option value="">{t("Semua status")}</option>
          {RESULTS.map((r) => <option key={r.key} value={r.key}>{t(r.label)}</option>)}
        </select>
        <select className={sel} value={f.action} onChange={setv("action")} aria-label={t("Tindakan")}>
          <option value="">{t("Semua tindakan")}</option>
          {TT_LOG_ACTIONS.map((a, i) => <option key={a.label} value={i}>{t(a.label)}</option>)}
        </select>
        <input className={sel} value={f.target} onChange={setv("target")} placeholder={t("Cari ikut ID sasaran")} aria-label={t("Cari ikut ID sasaran")} />
        <div className="relative z-20 min-w-0 sm:col-span-2">
          <DateRangeButton from={f.from} to={f.to} clearable placeholder={t("Julat tarikh pelaksanaan")}
            onChange={(a, b) => { setF((x) => ({ ...x, from: a, to: b })); setPage(1); }} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={() => { setF(blank); setRules([]); setPage(1); }}>{t("Set semula")}</button>
        {loading && data && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-fg" role="status"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Memuat semula…")}</span>
        )}
        {pend.length > 0 && (
          <>
            <span className="flex-1" />
            <span className="text-xs text-muted-fg">{t("{n} dipilih", { n: ids.length })}</span>
            <button type="button" className="btn-ghost !text-red-700" disabled={!ids.length || !!busy} onClick={() => void doReject()}>
              <Ban className="h-4 w-4" aria-hidden="true" />{t("Tolak")}
            </button>
            <button type="button" className="btn" disabled={!ids.length || !!busy} onClick={() => void startApprove()}>
              {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}{t("Semak & luluskan")}
            </button>
          </>
        )}
      </div>
      {error ? <ErrorBox text={error} retry={reload} /> : (
        <div className="glass overflow-hidden rounded-2xl">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
                <tr>
                  <th className="w-8 px-3 py-3">
                    {pend.length > 0 && (
                      <input type="checkbox" className="h-4 w-4" aria-label={t("Pilih semua cadangan")} checked={pend.length > 0 && pend.every((p) => picked.has(p.id))}
                        onChange={(e) => setPicked(e.target.checked ? new Set(pend.map((p) => p.id)) : new Set())} />
                    )}
                  </th>
                  {heads.map(({ h, tip }) => (
                    <th key={h} className="px-3 py-3">
                      <span className="inline-flex items-center gap-1">{t(h)}{tip && <InfoTip text={tip} label={t("Maksud {h}", { h: t(h) })} />}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {rows.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="px-3 py-3">
                      {r.result === "pending_approval" && (
                        <input type="checkbox" className="h-4 w-4" aria-label={t("Pilih")} checked={picked.has(r.id)}
                          onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />
                      )}
                    </td>
                    <td className="max-w-[180px] px-3 py-3 font-semibold text-ink">{r.rule_name}</td>
                    <td className="px-3 py-3 text-xs tabular-nums">{r.advertiser_id}</td>
                    <td className="px-3 py-3">{t(TT_SCOPE_LABEL[r.object_type as TtScope] ?? r.object_type)}</td>
                    <td className="max-w-[220px] px-3 py-3"><span className="pv block truncate">{r.object_name || r.object_id}</span><span className="text-xs text-muted-fg">{r.object_id}</span></td>
                    <td className="px-3 py-3 text-xs">{actionLabel(r.action_code, t, r.action_value)}{r.mode === "dry_run" && <span className="chip ml-1 bg-amber-100 text-amber-900">{t("Ujian")}</span>}</td>
                    <td className="px-3 py-3"><ResultChip r={r.result} /></td>
                    <td className="px-3 py-3 text-xs tabular-nums">{myt(r.executed_at)}</td>
                    <td className="px-3 py-3"><button type="button" className="text-xs font-semibold text-primary hover:underline" onClick={() => setOpen(r)}>{t("Lihat")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {loading && !data && <Loading />}
          {!loading && !rows.length && (
            <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Inbox className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
              <p className="text-sm font-semibold text-ink">{t("Belum ada pelaksanaan peraturan")}</p>
              <p className="max-w-md text-xs text-muted-fg">{t("Setiap kali peraturan auto yang hidup dijalankan, syarat, tindakan dan keputusannya direkod di sini.")}</p>
              <button type="button" className="btn-ghost mt-1" onClick={() => goTab("ads-rules")}>{t("Buka Peraturan Auto")}</button>
            </div>
          )}
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 border-t border-line px-3 py-2 text-xs">
              <button type="button" className="btn-ghost !p-1.5" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label={t("Sebelum")}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
              <span className="tabular-nums">{page} / {pages}</span>
              <button type="button" className="btn-ghost !p-1.5" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label={t("Seterusnya")}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
            </div>
          )}
        </div>
      )}
      {open && (
        <ExecDrawer e={rows.find((r) => r.id === open.id) ?? open} busy={!!busy} onClose={() => setOpen(null)}
          onApprove={() => { const id = open.id; setOpen(null); void startApprove([id]); }}
          onReject={() => { const id = open.id; setOpen(null); void doReject([id]); }} />
      )}
      {preview && (
        <Dialog title={t("Luluskan {n} cadangan?", { n: preview.filter((p) => !p.error).length })} onClose={() => setPreview(null)} wide
          footer={<>
            <button type="button" className="btn-ghost" onClick={() => setPreview(null)}>{t("Batal")}</button>
            <button type="button" className="btn" disabled={busy === "approve" || !preview.some((p) => !p.error)} onClick={() => void doApprove()}>
              {busy === "approve" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Sahkan & laksana")}
            </button>
          </>}>
          <p className="mb-2 text-xs text-muted-fg">{t("Setiap cadangan dirancang semula ikut keadaan objek sekarang. Semak perubahan sebelum mengesahkan.")}</p>
          <div className="space-y-2">
            {preview.map((p) => (
              <div key={p.id} className="rounded-xl border border-line p-3">
                <p className="text-sm font-semibold text-ink"><span className="pv">{p.name}</span> · {actionLabel(p.action, t, rows.find((r) => r.id === p.id)?.action_value)}</p>
                {p.error ? <p className="mt-1 text-sm text-danger">{tx(p.error)}</p> : (
                  <div className="mt-2"><BeforeAfter before={p.before ?? {}} after={p.after ?? {}} cur="MYR" /></div>
                )}
                {p.warnings.map((w) => <p key={w} className="mt-1 flex items-start gap-1.5 text-xs text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{tx(w)}</p>)}
                {!p.error && p.requests && p.requests.length > 0 && (
                  <details className="mt-2 rounded-lg border border-line px-3 py-2 text-xs">
                    <summary className="cursor-pointer font-semibold text-muted-fg">{t("Permintaan tepat ke TikTok")}</summary>
                    {p.requests.map((q, i) => (
                      <div key={i}>
                        <p className="mt-2 font-mono text-ink">POST {q.path}</p>
                        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-2 font-mono text-[11px] text-ink">{JSON.stringify(q.body, null, 2)}</pre>
                      </div>
                    ))}
                  </details>
                )}
              </div>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}

function ExecDrawer({ e, onClose, onApprove, onReject, busy }: { e: Exec; onClose: () => void; onApprove: () => void; onReject: () => void; busy: boolean }) {
  const t = useT();
  const tx = useText();
  useEscClose(onClose);
  const snaps: Snap[] = Array.isArray(e.conditions) ? e.conditions : [];
  const title = t("Pelaksanaan #{id}", { id: e.id });
  const row = (label: string, v: ReactNode) => (
    <div className="flex gap-3 py-1.5 text-sm"><span className="w-36 shrink-0 text-muted-fg">{t(label)}</span><span className="min-w-0 flex-1 text-ink">{v}</span></div>
  );
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(ev) => ev.stopPropagation()} className="flex h-full w-full max-w-xl flex-col overflow-hidden bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-extrabold text-ink">{title}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">{e.rule_name} · {myt(e.executed_at)} <ResultChip r={e.result} /></p>
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
          <div className="divide-y divide-line/60">
            {row("Sasaran", <><span className="pv">{e.object_name || e.object_id}</span> <span className="text-xs text-muted-fg">({e.object_id})</span></>)}
            {row("Peringkat", t(TT_SCOPE_LABEL[e.object_type as TtScope] ?? e.object_type))}
            {e.campaign_id && e.campaign_id !== e.object_id && row("Kempen", e.campaign_id)}
            {row("Akaun Iklan", e.advertiser_id)}
            {row("Tindakan", actionLabel(e.action_code, t, e.action_value))}
            {e.branch_idx != null && row("Cabang", e.branch_idx + 1)}
            {e.match_mode && row("Mod padanan", e.match_mode === "any_match" ? t("Satu sahaja setiap semakan")
              : e.match_mode === "top_n_match" ? (e.top_n ? t("Top {n}", { n: e.top_n }) : t("Top N")) : t("Semua yang sepadan"))}
            {e.mode && row("Mod tulis", e.mode === "dry_run" ? t("Ujian (dry run) — tiada perubahan dihantar ke TikTok") : e.mode === "live" ? t("Sebenar") : e.mode)}
            {e.decided_name && row("Diputuskan oleh", <>{e.decided_name} · {myt(e.decided_at)}</>)}
            {e.audit_id && row("ID audit", `#${e.audit_id}`)}
          </div>
          {e.reason && <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-ink"><Info className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{tx(e.reason)}</p>}
          {e.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{tx(e.error)}</p>}
          {snaps.length > 0 && (
            <div>
              <p className="mb-1 text-sm font-bold text-ink">{t("Syarat semasa dicetuskan")}</p>
              <ul className="space-y-0.5 text-xs">{snaps.map((s, i) => <SnapLine key={i} s={s} />)}</ul>
            </div>
          )}
          {(e.before || e.after) && typeof e.after === "object" && e.after && (
            <div>
              <p className="mb-1 text-sm font-bold text-ink">{t("Perubahan")}</p>
              <BeforeAfter before={e.before ?? {}} after={e.after} cur="MYR" />
            </div>
          )}
          {(e.warnings ?? []).map((w) => <p key={w} className="flex items-start gap-1.5 text-xs text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{tx(w)}</p>)}
        </div>
        {e.result === "pending_approval" && (
          <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
            <button type="button" className="btn-ghost !text-red-700" disabled={busy} onClick={onReject}><Ban className="h-4 w-4" aria-hidden="true" />{t("Tolak")}</button>
            <button type="button" className="btn" disabled={busy} onClick={onApprove}><Check className="h-4 w-4" aria-hidden="true" />{t("Semak & luluskan")}</button>
          </div>
        )}
      </div>
    </div>
  );
}
