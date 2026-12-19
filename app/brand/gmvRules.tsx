"use client";

/**
 * GMV Max → Peraturan Auto (P2): the rule list, the editor (?tab=gmv-rules&edit=new|<id>), Smart Generate,
 * Import / Export share codes, Condition Dry Run, and the Rule Execution log of Tasks & Logs (with approvals).
 * Layout and fields follow AdRate's Auto Rules; the wording and design are our own.
 * Rules never write by themselves: Cadangan mode proposes (a human approves), Auto penuh writes through
 * lib/adsWrite.ts — and while ADS_WRITE_MODE is not "live" nothing reaches TikTok.
 */
import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { fmtDmHm } from "@/lib/format";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Plus, Upload, Sparkles, Pencil, CopyPlus, FlaskConical, Share2, Trash2, Loader2, X, ArrowLeft, ArrowUp, ArrowDown,
  AlertTriangle, ShieldCheck, Bell, Check, Ban, Zap, Info, Inbox, Search, ChevronLeft, ChevronRight, Copy as CopyIcon,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { DemoOn, Loading, ErrorBox, useJson, useEscClose } from "./kit";
import { Section, Switch, Choice } from "./gmvCreatePage";
import { BeforeAfter } from "./tabsAds";
import { DateRangeButton, InfoTip } from "./iklan";
import { confirmDialog, toast } from "@/lib/swal";
import { GMV_RULE_ACTIONS, GMV_RULE_SCOPES, RULE_RESULTS } from "@/lib/gmvRuleActions";
import {
  ACTION_LABEL, COMPARES, COPY_ROI_PCT, COPY_ROI_SET, DUR_LIMITS, ENUM_OPS, ID_OPS, MAX_PAIRS, METRIC, NUM_OPS, ROI_RISK_ACTIONS, SCENARIOS, SCOPE_LABEL, SCOPE_MAX_CAMPAIGNS,
  SESSION_CREATE, STR_OPS, TEMPLATES, TIMEZONES, TYPE_LABEL, UNAVAILABLE_TIP, VALUE_ACTIONS, WINDOWS,
  actionText, actionsFor, blankRule, condsOf, condText, exportCode, fromTemplate, hourlyOk, isGroup, metricsFor, ruleScore, ruleSummary,
  pairReady, scopeTypes, targetPairs, targetsReady,
  type Action, type Branch, type Cond, type CopyRoiMode, type DurUnit, type Group, type MetricDef, type RuleInput, type RuleScope, type RuleType, type TargetPair, type Targets,
} from "@/lib/adsRules";

/* ── Shared ─────────────────────────────────────────────────────── */

type Mode = "suggest" | "auto";
type WriteMode = "off" | "dry_run" | "live";
type Webhook = { kind: string | null; set: boolean; hint: string | null };
type RuleRow = RuleInput & {
  id: number; enabled: boolean; created_name: string | null; created_at: string; updated_at: string;
  last_run_at: string | null; last_triggered_at: string | null; next_run_at: string | null; note: string | null; exec7: number; pending: number;
  auto_off_reason?: string | null; auto_off_at?: string | null;
};
type ListResp = { rules: RuleRow[]; mode: Mode; write_mode: WriteMode; gmv_enabled: boolean; webhook: Webhook };
type Link = { advertiser_id: string; advertiser_name: string; store_id: string; store_name: string; currency: string };
type Camp = {
  campaign_id: string; campaign_name: string | null; operation_status: string | null; promotion_type: string; bid_type: string | null;
  roas_bid: number | null; last_day: string | null;
  /** Listed by TikTok but not in our reports yet (just made / not spent yet). */
  fresh?: boolean;
};
type Snap = { metric: string; label: string; op: string; threshold: number | string; actual: number | string | null; a?: number | null; b?: number | null; ok: boolean; note?: string | null; span?: string | null; cond?: Cond };
type DryRow = { id: string; name: string; branch: number | null; would: boolean; snaps: Snap[][]; note: string | null; where?: string | null };
type DryResp = {
  rows: DryRow[]; error: string | null; warnings?: string[]; demo: boolean; tz: string | null; today: string | null;
  data_at?: string | null; data_stale?: boolean;
};

const API = "/api/brand/ads/rules";

/** Tasks & Logs → "Pasang peraturan pada kempen baharu": the campaigns a Create / Batch Create task made, read once
 *  by the new-rule editor as its targets (sessionStorage). */
export const RULE_PREFILL_KEY = "nl-rule-prefill";
export type RulePrefill = { advertiser_id: string; store_id: string; campaign_ids: string[]; job: number; at?: number };
const PREFILL_TTL_MS = 30 * 60_000;
/** Read after mount (never during render — the server has no sessionStorage) and kept until the rule is saved or
 *  the editor is left, so a refresh of the form keeps the targets. Older than 30 minutes = dropped. */
function readPrefill(): RulePrefill | null {
  try {
    const raw = sessionStorage.getItem(RULE_PREFILL_KEY);
    const x = raw ? JSON.parse(raw) : null;
    if (!x?.advertiser_id || !x?.store_id || !Array.isArray(x.campaign_ids) || !x.campaign_ids.length
      || (x.at != null && Date.now() - Number(x.at) > PREFILL_TTL_MS)) {
      if (raw) sessionStorage.removeItem(RULE_PREFILL_KEY);
      return null;
    }
    return { advertiser_id: String(x.advertiser_id), store_id: String(x.store_id), campaign_ids: x.campaign_ids.map(String), job: Number(x.job) || 0 };
  } catch {
    return null;
  }
}
function dropPrefill() {
  try { sessionStorage.removeItem(RULE_PREFILL_KEY); } catch { /* private mode */ }
}
async function post<T = any>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}
/** "2026-12-17 14:05:09.123+00" → "17/12 22:05" (MYT). */
export function myt(ts: string | null | undefined): string {
  if (!ts) return "—";
  // Postgres timestamptz text: "2026-12-17 14:05:09.123456+00" → ISO the browser can parse.
  const d = new Date(ts.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1").replace(/([+-]\d{2})$/, "$1:00"));
  if (Number.isNaN(d.getTime())) return ts;
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const g = (k: string) => p.find((x) => x.type === k)?.value ?? "";
  return `${g("day")}/${g("month")} ${g("hour")}:${g("minute")}`;
}
export const fmtNum = (v: unknown) => {
  if (v == null || v === "") return "—";
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(v);
};

export function Dialog({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const t = useT();
  useEscClose(onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[94vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl ${wide ? "max-w-5xl" : "max-w-lg"}`}>
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <p className="min-w-0 font-extrabold text-ink">{title}</p>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

const field = "input min-h-[40px] w-full min-w-0 !py-1.5 text-sm";
const smallField = "input min-h-[36px] min-w-0 !px-2.5 !py-1 text-sm";

/** Which campaign type a rule targets ("PRODUCT" / "LIVE"). */
const typeOf = (rt: RuleType) => (rt === "gmv_max_live" ? "LIVE" : "PRODUCT");

/* ── Mode banners ───────────────────────────────────────────────── */

function ModeBanners({ mode, write, gmv, goTab }: { mode: Mode; write: WriteMode; gmv: boolean; goTab: (k: string) => void }) {
  const t = useT();
  const demo = useContext(DemoOn);
  return (
    <div className="space-y-2">
      {mode === "suggest" ? (
        <p className="flex flex-wrap items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-900">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t("Mod Cadangan: peraturan hanya mencadangkan tindakan. Anda luluskan setiap cadangan di Tugasan & Log sebelum ia dihantar.")}</span>
          <button type="button" className="font-semibold underline" onClick={() => goTab("sambungan")}>{t("Tukar di Sambungan")}</button>
        </p>
      ) : (
        <p className="flex flex-wrap items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-900">
          <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t("Mod Auto penuh: peraturan yang hidup bertindak sendiri tanpa menunggu kelulusan. Setiap tindakan tetap direkod dalam log.")}</span>
          <button type="button" className="font-semibold underline" onClick={() => goTab("sambungan")}>{t("Tukar di Sambungan")}</button>
        </p>
      )}
      {write !== "live" && !demo && (
        <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <FlaskConical className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t("Mod ujian (dry run): tindakan peraturan hanya direkod dalam log. Tiada perubahan dihantar ke TikTok.")}
        </p>
      )}
      {!gmv && (
        <p className="flex flex-wrap items-start gap-2 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-800">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t("Kawalan iklan GMV Max dimatikan — peraturan boleh menyemak dan mencadangkan, tetapi tiada tindakan boleh dilaksana sehingga ia dihidupkan.")}</span>
          <button type="button" className="font-semibold underline" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>
        </p>
      )}
    </div>
  );
}

/* ── Automasi Hari Ini ──────────────────────────────────────────── */

type TodayResp = { counts: Record<string, number>; hours: { k: string; success: number; failed: number; skipped: number; pending: number }[] };

export function TodayCard({ reloadKey, api = API }: { reloadKey: number; api?: string }) {
  const t = useT();
  const { data } = useJson<TodayResp>(`${api}?view=today&k=${reloadKey}`);
  const c = data?.counts ?? {};
  const pending = c.pending_approval ?? 0;
  const tiles: { k: string; label: string; v: number; tone: string }[] = [
    { k: "success", label: "Berjaya", v: c.success ?? 0, tone: "text-emerald-700" },
    { k: "failed", label: "Gagal", v: (c.failed ?? 0) + (c.partial ?? 0), tone: "text-red-700" },
    { k: "skipped", label: "Dilangkau", v: c.skipped ?? 0, tone: "text-slate-700" },
    { k: "pending", label: "Belum diluluskan", v: pending, tone: "text-amber-700" },
  ];
  // 24 hourly bars (MYT), oldest → newest.
  const bars = useMemo(() => {
    const by = new Map((data?.hours ?? []).map((h) => [h.k, h]));
    const out: { k: string; n: number; tip: string }[] = [];
    const now = Date.now();
    for (let i = 23; i >= 0; i--) {
      const d = new Date(now - i * 3_600_000 + 8 * 3_600_000);
      const k = `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 13)}`;
      const h = by.get(k);
      const n = h ? h.success + h.failed + h.skipped + h.pending : 0;
      out.push({ k, n, tip: `${k.slice(11)}:00 — ${h ? `${h.success} ✓ · ${h.failed} ✗ · ${h.skipped} ↷ · ${h.pending} ⏳` : "0"}` });
    }
    return out;
  }, [data]);
  const max = Math.max(1, ...bars.map((b) => b.n));
  return (
    <section className="glass rounded-2xl p-4" aria-label={t("Automasi Hari Ini")}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 font-bold text-ink">{t("Automasi Hari Ini")}</h2>
        <span className="text-xs text-muted-fg">{t("Waktu Malaysia (MYT)")}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.k} className="rounded-xl bg-white/70 px-3 py-2">
            <p className="text-xs text-muted-fg">{t(x.label)}</p>
            <p className={`text-xl font-extrabold tabular-nums ${x.tone}`}>{x.v}</p>
          </div>
        ))}
      </div>
      <div className="mt-3" aria-label={t("Pelaksanaan 24 jam lepas")}>
        <p className="mb-1 text-xs text-muted-fg">{t("Pelaksanaan 24 jam lepas")}</p>
        <div className="flex h-12 items-end gap-[2px]">
          {bars.map((b) => (
            <span key={b.k} title={b.tip} className="flex-1 rounded-t-[3px] bg-primary/70" style={{ height: `${b.n ? Math.max(8, (b.n / max) * 100) : 4}%`, opacity: b.n ? 1 : 0.25 }} />
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── Rule list ──────────────────────────────────────────────────── */

export function GmvRulesTab({ goTab }: { goTab: (k: string) => void }) {
  const params = useSearchParams();
  const edit = params.get("edit");
  return edit ? <RuleEditor key={edit} edit={edit} goTab={goTab} /> : <RuleList goTab={goTab} />;
}

export function useNav() {
  const router = useRouter();
  const params = useSearchParams();
  return useCallback((set: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(set)) if (v == null) q.delete(k); else q.set(k, v);
    router.replace(`/brand?${q.toString()}`, { scroll: false });
  }, [router, params]);
}

function RuleList({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const nav = useNav();
  const [k, setK] = useState(0);
  const { data, loading, error, reload } = useJson<ListResp>(`${API}?view=list&k=${k}`);
  const [f, setF] = useState({ type: "", scope: "", status: "", q: "" });
  const [busy, setBusy] = useState<number | null>(null);
  const [dialog, setDialog] = useState<null | { kind: "import" } | { kind: "smart" } | { kind: "dry"; rule: RuleRow } | { kind: "export"; rule: RuleRow }>(null);
  const refresh = () => setK((x) => x + 1);

  const rows = (data?.rules ?? []).filter((r) =>
    (!f.type || r.rule_type === f.type) && (!f.scope || r.scope === f.scope) &&
    (!f.status || (f.status === "on" ? r.enabled : !r.enabled)) &&
    (!f.q || r.name.toLowerCase().includes(f.q.toLowerCase())));
  const pendingTotal = (data?.rules ?? []).reduce((a, r) => a + r.pending, 0);

  const [rowErr, setRowErr] = useState<{ id: number; msg: string } | null>(null);
  async function toggle(r: RuleRow, on: boolean) {
    if (on && !targetsReady(r.targets)) {
      toast(targetPairs(r.targets).length
        ? t("Setiap akaun iklan & kedai perlu \"Semua kempen\" atau sekurang-kurangnya satu kempen. Edit peraturan dahulu.")
        : t("Peraturan ini belum ada sasaran. Buka peraturan dan pilih akaun iklan, kedai dan kempen dahulu."), "error");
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
  const sel = "input min-h-[40px] w-full min-w-0 !py-1.5 text-sm";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-[200px] flex-1 text-sm text-muted-fg">{t("Peraturan menyemak kempen, produk, kreatif dan bilik LIVE GMV Max mengikut jadual, kemudian bertindak apabila syarat dipenuhi.")}</p>
        <button type="button" className="btn-ghost" onClick={() => setDialog({ kind: "smart" })}><Sparkles className="h-4 w-4" aria-hidden="true" />{t("Jana Pintar")}</button>
        <button type="button" className="btn-ghost" onClick={() => setDialog({ kind: "import" })}><Upload className="h-4 w-4" aria-hidden="true" />{t("Import")}</button>
        <button type="button" className="btn" onClick={() => { dropPrefill(); nav({ edit: "new" }); }}><Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta peraturan")}</button>
      </div>
      <ModeBanners mode={d.mode} write={d.write_mode} gmv={d.gmv_enabled} goTab={goTab} />
      {pendingTotal > 0 && (
        <button type="button" onClick={() => nav({ tab: "gmv-log", sub: null, edit: null, pending: "1" })}
          className="flex w-full items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm font-semibold text-amber-900">
          <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{t("{n} cadangan menunggu kelulusan anda", { n: pendingTotal })}</span>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      <TodayCard reloadKey={k} />
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <select className={sel} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label={t("Jenis")}>
          <option value="">{t("Semua jenis")}</option>
          <option value="gmv_max_product">Product</option>
          <option value="gmv_max_live">LIVE</option>
        </select>
        <select className={sel} value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} aria-label={t("Skop")}>
          <option value="">{t("Semua skop")}</option>
          {GMV_RULE_SCOPES.map((s) => <option key={s.key} value={s.key}>{t(s.label)}</option>)}
        </select>
        <select className={sel} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label={t("Status")}>
          <option value="">{t("Semua status")}</option>
          <option value="on">{t("Hidup")}</option>
          <option value="off">{t("Mati")}</option>
        </select>
        <input className={sel} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder={t("Cari nama peraturan")} aria-label={t("Cari nama peraturan")} />
      </div>

      <div className="glass overflow-hidden rounded-2xl">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
              <tr>
                <th className="px-3 py-3">{t("Status")}</th>
                <th className="px-3 py-3">{t("Nama Peraturan")}</th>
                <th className="px-3 py-3">{t("Jenis")}</th>
                <th className="px-3 py-3">{t("Skop")}</th>
                <th className="px-3 py-3">
                  <span className="inline-flex items-center gap-1">{t("Keutamaan")}<InfoTip label={t("Maksud {h}", { h: t("Keutamaan") })} text={t("Jika dua peraturan bertindak ke atas sasaran yang sama, yang lebih tinggi keutamaannya didahulukan.")} /></span>
                </th>
                <th className="px-3 py-3">{t("Ringkasan tindakan")}</th>
                <th className="px-3 py-3">{t("Sasaran")}</th>
                <th className="px-3 py-3">{t("Pelaksanaan (7 hari)")}</th>
                <th className="px-3 py-3">{t("Mod pencetus")}</th>
                <th className="px-3 py-3">{t("Terakhir dicetuskan")}</th>
                <th className="px-3 py-3">
                  <span className="inline-flex items-center gap-1">{t("Skor")}<InfoTip label={t("Maksud {h}", { h: t("Skor") })} text={t("Semakan automatik tetapan peraturan (0–100): had kos sebelum jeda, had siling kenaikan, sekali sehari, perlindungan ROI, fasa pembelajaran dan video yang sudah dikecualikan.")} /></span>
                </th>
                <th className="sticky right-0 bg-slate-50 px-3 py-3 text-right">{t("Tindakan")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60">
              {rows.map((r) => {
                const sc = ruleScore(r);
                const noTargets = !targetsReady(r.targets);
                return (
                  <tr key={r.id} className="align-top">
                    <td className="px-3 py-3">
                      {busy === r.id ? <Loader2 className="h-5 w-5 animate-spin text-muted-fg" aria-hidden="true" />
                        : <span className={noTargets && !r.enabled ? "inline-flex opacity-50" : "inline-flex"} title={noTargets && !r.enabled ? t("Pilih sasaran dahulu") : undefined}>
                            <Switch on={r.enabled} onChange={(v) => void toggle(r, v)} label={t("Hidupkan peraturan")} />
                          </span>}
                    </td>
                    <td className="max-w-[220px] px-3 py-3">
                      <button type="button" className="text-left font-semibold text-ink hover:text-primary hover:underline" onClick={() => nav({ edit: String(r.id) })}>{r.name}</button>
                      {r.pending > 0 && <span className="chip ml-1 bg-amber-100 text-amber-900">{t("{n} menunggu", { n: r.pending })}</span>}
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
                    <td className="px-3 py-3">{TYPE_LABEL[r.rule_type]}</td>
                    <td className="px-3 py-3">{t(SCOPE_LABEL[r.scope])}</td>
                    <td className="px-3 py-3 tabular-nums">{r.priority}</td>
                    <td className="min-w-[260px] max-w-[340px] px-3 py-3 text-xs text-muted-fg">
                      {(() => { const sum = ruleSummary(r, t); return <p className="line-clamp-3" title={sum}>{sum}</p>; })()}
                    </td>
                    <td className="px-3 py-3 text-xs">
                      <TargetCell tg={r.targets} />
                    </td>
                    <td className="px-3 py-3">
                      <button type="button" className="font-semibold tabular-nums text-primary hover:underline" title={t("Lihat log pelaksanaan peraturan ini")}
                        onClick={() => nav({ tab: "gmv-log", sub: null, edit: null, rule: String(r.id) })}>{r.exec7}</button>
                    </td>
                    <td className="px-3 py-3 text-xs">{r.trigger_mode === "stop_once_daily" ? t("Sekali sehari bagi setiap sasaran") : t("Berulang")}<br /><span className="text-muted-fg">{t("setiap {n} min", { n: r.check_interval_min })}</span></td>
                    <td className="px-3 py-3 text-xs tabular-nums">{myt(r.last_triggered_at)}</td>
                    <td className="px-3 py-3">
                      <span title={sc.reasons.map((x) => t(x)).join("\n")}
                        className={`chip ${sc.score >= 80 ? "bg-emerald-100 text-emerald-800" : sc.score >= 60 ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800"}`}>{sc.score}</span>
                    </td>
                    <td className="sticky right-0 bg-white px-3 py-3 shadow-[-6px_0_8px_-6px_rgba(15,23,42,0.12)]">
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
            <p className="text-sm font-semibold text-ink">{d.rules.length ? t("Tiada peraturan sepadan dengan penapis") : t("Belum ada peraturan")}</p>
            {!d.rules.length && <p className="max-w-md text-xs text-muted-fg">{t("Mula dengan templat, Jana Pintar, atau cipta peraturan sendiri.")}</p>}
          </div>
        )}
      </div>

      {dialog?.kind === "import" && <ImportDialog onClose={() => setDialog(null)} onDone={(id) => { setDialog(null); nav({ edit: String(id) }); }} />}
      {dialog?.kind === "smart" && <SmartDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); refresh(); }} />}
      {dialog?.kind === "dry" && <DryRunDialog rule={dialog.rule} onClose={() => setDialog(null)} />}
      {dialog?.kind === "export" && <ExportDialog rule={dialog.rule} onClose={() => setDialog(null)} />}
    </div>
  );
}

export function IconBtn({ label, onClick, children, danger }: { label: string; onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick}
      className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-slate-100 ${danger ? "text-red-700" : "text-muted-fg hover:text-ink"}`}>
      {children}
    </button>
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
      <p className="text-sm text-muted-fg">{t("Tampal kod kongsi (bermula dengan NLRULE1.). Sasaran tidak ikut dalam kod — pilih akaun iklan, kedai dan kempen selepas import.")}</p>
      <textarea className="input mt-3 h-32 w-full font-mono text-xs" value={code} onChange={(e) => setCode(e.target.value)} aria-label={t("Kod kongsi")} placeholder="NLRULE1.…" />
      {err && <p className="mt-2 text-sm text-danger">{err}</p>}
    </Dialog>
  );
}

function ExportDialog({ rule, onClose }: { rule: RuleRow; onClose: () => void }) {
  const t = useT();
  const code = useMemo(() => exportCode(rule), [rule]);
  return (
    <Dialog title={t("Eksport \"{n}\"", { n: rule.name })} onClose={onClose}
      footer={<button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(code); toast(t("Kod disalin")); }}><CopyIcon className="h-4 w-4" aria-hidden="true" />{t("Salin kod")}</button>}>
      <p className="text-sm text-muted-fg">{t("Kongsi kod ini untuk menyalin tetapan peraturan ke brand lain. Akaun iklan, kedai dan kempen tidak termasuk.")}</p>
      <textarea readOnly className="input mt-3 h-32 w-full font-mono text-xs" value={code} aria-label={t("Kod kongsi")} onFocus={(e) => e.currentTarget.select()} />
    </Dialog>
  );
}

/* ── Targets picker ─────────────────────────────────────────────── */

function useTargets(adv: string | null | undefined, store: string | null | undefined) {
  const q = adv && store ? `&adv=${encodeURIComponent(adv)}&store=${encodeURIComponent(store)}` : "";
  return useJson<{ links: Link[]; campaigns: Camp[]; demo?: boolean }>(`${API}?view=targets${q}`);
}

/** The rule list's target cell: pairs, "all campaigns" and picked campaigns. */
function TargetCell({ tg }: { tg: Targets | null | undefined }) {
  const t = useT();
  const ps = targetPairs(tg);
  if (!targetsReady(tg)) return <span className="chip bg-red-100 text-red-800">{ps.length ? t("Sasaran belum lengkap") : t("Tiada sasaran")}</span>;
  const all = ps.filter((p) => p.all).length;
  const n = ps.reduce((a, p) => a + (p.all ? 0 : p.campaign_ids.length), 0);
  return (
    <span>
      {ps.length > 1 && <span className="block font-semibold">{t("{n} akaun iklan & kedai", { n: ps.length })}</span>}
      {all > 0 && <span className="block">{ps.length > 1 ? t("Semua kempen ({n} kedai)", { n: all }) : t("Semua kempen")}</span>}
      {n > 0 && <span className="block">{t("{n} kempen", { n })}</span>}
    </span>
  );
}

type PairValue = { advertiser_id?: string | null; store_id?: string | null; campaign_ids?: string[]; all?: boolean };
type PairOut = { advertiser_id: string | null; store_id: string | null; campaign_ids: string[]; all: boolean };

/** One ad account + store, then "all campaigns (new ones too)" (allOpt) or picked campaigns. */
function TargetPicker({ value, onChange, type, max, allOpt, exclude = [] }: {
  value: PairValue; onChange: (v: PairOut) => void; type: "PRODUCT" | "LIVE" | null; max: number;
  /** Offer "all campaigns" (rule editor). */ allOpt?: boolean;
  /** "adv:store" keys chosen in other rows. */ exclude?: string[];
}) {
  const t = useT();
  const { data, loading, error, reload } = useTargets(value.advertiser_id, value.store_id);
  const [q, setQ] = useState("");
  const links = data?.links ?? [];
  const cur = links.findIndex((l) => l.advertiser_id === value.advertiser_id && l.store_id === value.store_id);
  const ids = value.campaign_ids ?? [];
  const all = !!allOpt && !!value.all;
  const ofType = (data?.campaigns ?? []).filter((c) => !type || c.promotion_type === type);
  const camps = ofType.filter((c) => !q || `${c.campaign_name} ${c.campaign_id}`.toLowerCase().includes(q.toLowerCase()));
  if (error) return <ErrorBox text={error} retry={reload} />;
  if (loading && !data) return <Loading />;
  if (!links.length) return <p className="text-sm text-muted-fg">{t("Sambung akaun iklan TikTok dahulu di tab Sambungan.")}</p>;
  const base = { advertiser_id: value.advertiser_id ?? null, store_id: value.store_id ?? null };
  const pick = (id: string) => {
    const on = ids.includes(id);
    const next = on ? ids.filter((x) => x !== id) : max === 1 ? [id] : [...ids, id].slice(0, max);
    onChange({ ...base, campaign_ids: next, all: false });
  };
  return (
    <div className="space-y-2">
      <select className={field} value={cur >= 0 ? String(cur) : ""} aria-label={t("Akaun iklan & kedai")}
        onChange={(e) => {
          const l = links[Number(e.target.value)];
          onChange({ advertiser_id: l?.advertiser_id ?? null, store_id: l?.store_id ?? null, campaign_ids: [], all: false });
        }}>
        <option value="">{t("Pilih akaun iklan & kedai")}</option>
        {links.map((l, i) => (i === cur || !exclude.includes(`${l.advertiser_id}:${l.store_id}`)) &&
          <option key={`${l.advertiser_id}-${l.store_id}`} value={i}>{l.advertiser_name} · {l.store_name}</option>)}
      </select>
      {cur >= 0 && allOpt && (
        <div className="flex flex-col gap-1.5 text-sm sm:flex-row sm:flex-wrap sm:gap-x-4" role="radiogroup" aria-label={t("Kempen sasaran")}>
          <label className="flex cursor-pointer items-start gap-2">
            <input type="radio" className="mt-0.5 h-4 w-4" checked={all} onChange={() => onChange({ ...base, campaign_ids: [], all: true })} />
            <span>{t("Semua kempen {k} dalam kedai ini (kempen baharu ikut serta)", { k: type ?? "" })}</span>
          </label>
          <label className="flex cursor-pointer items-start gap-2">
            <input type="radio" className="mt-0.5 h-4 w-4" checked={!all} onChange={() => onChange({ ...base, campaign_ids: [], all: false })} />
            <span>{t("Pilih kempen")}</span>
          </label>
        </div>
      )}
      {cur >= 0 && all && (
        <p className="rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-900">
          {t("{n} kempen {k} sekarang (60 hari lepas, tidak termasuk yang dipadam). Kempen baharu disemak sebaik sahaja segerak kami melihatnya (~10 minit).", { n: ofType.length, k: type ?? "" })}
        </p>
      )}
      {cur >= 0 && !all && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
              <input className={`${field} !pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari kempen")} aria-label={t("Cari kempen")} />
            </div>
            <span className="text-xs text-muted-fg">{t("{n}/{m} dipilih", { n: ids.length, m: max })}</span>
          </div>
          <ul className="max-h-64 divide-y divide-line/60 overflow-y-auto rounded-xl border border-line bg-white">
            {camps.map((c) => {
              const on = ids.includes(c.campaign_id);
              const full = !on && max > 1 && ids.length >= max;
              return (
                <li key={c.campaign_id}>
                  <label className={`flex items-start gap-2 px-3 py-2 text-sm ${full ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                    <input type={max === 1 ? "radio" : "checkbox"} className="mt-0.5 h-4 w-4" checked={on} disabled={full} onChange={() => pick(c.campaign_id)} />
                    <span className="min-w-0 flex-1">
                      <span className="pv block truncate font-semibold text-ink">{c.campaign_name || c.campaign_id}</span>
                      <span className="block text-xs text-muted-fg">
                        {c.campaign_id} · {c.promotion_type} · {c.operation_status === "ENABLE" ? t("Aktif") : t("Dijeda")}
                        {c.fresh && <> · <span className="font-semibold text-primary">{t("Baharu — belum ada data laporan")}</span></>}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
            {!camps.length && <li className="px-3 py-4 text-center text-xs text-muted-fg">{t("Tiada kempen {k} dalam 60 hari lepas.", { k: type ?? "" })}</li>}
          </ul>
        </>
      )}
    </div>
  );
}

const EMPTY_PAIR: TargetPair = { advertiser_id: "", store_id: "", all: false, campaign_ids: [] };

/** Rule targets: up to MAX_PAIRS (ad account, store) rows, each "all campaigns" or picked campaigns. */
function MultiTargetPicker({ value, onChange, type, max }: { value: Targets; onChange: (v: Targets) => void; type: "PRODUCT" | "LIVE" | null; max: number }) {
  const t = useT();
  const pairs = targetPairs(value);
  const rows = pairs.length ? pairs : [EMPTY_PAIR];
  const setRow = (i: number, v: PairOut) =>
    onChange({ pairs: rows.map((x, j) => (j === i ? { advertiser_id: v.advertiser_id ?? "", store_id: v.store_id ?? "", all: v.all, campaign_ids: v.campaign_ids } : x)) });
  const keys = rows.map((p) => `${p.advertiser_id}:${p.store_id}`);
  const last = rows[rows.length - 1];
  return (
    <div className="space-y-3">
      {rows.map((p, i) => (
        <div key={i} className={rows.length > 1 ? "rounded-xl border border-line p-3" : ""}>
          {rows.length > 1 && (
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wide text-muted-fg">{t("Akaun iklan & kedai {n}", { n: i + 1 })}</p>
              <IconBtn label={t("Buang akaun iklan & kedai ini")} danger onClick={() => onChange({ pairs: rows.filter((_, j) => j !== i) })}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </IconBtn>
            </div>
          )}
          <TargetPicker value={p} onChange={(v) => setRow(i, v)} type={type} max={max} allOpt exclude={keys.filter((_, j) => j !== i)} />
        </div>
      ))}
      {rows.length < MAX_PAIRS && (
        <button type="button" className="btn-ghost !py-1.5 text-sm" disabled={!last.advertiser_id}
          title={!last.advertiser_id ? t("Pilih akaun iklan & kedai dahulu") : undefined}
          onClick={() => onChange({ pairs: [...rows, EMPTY_PAIR] })}>
          <Plus className="h-4 w-4" aria-hidden="true" />{t("Tambah akaun iklan & kedai")}
        </button>
      )}
      {rows.filter(pairReady).length > 1 && (
        <p className="text-xs text-muted-fg">{t("Mod padanan \"Satu sahaja setiap semakan\" dan Top N dikira bagi setiap akaun iklan & kedai.")}</p>
      )}
    </div>
  );
}

/* ── Smart Generate ─────────────────────────────────────────────── */

function SmartDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [tg, setTg] = useState<{ advertiser_id: string | null; store_id: string | null; campaign_ids: string[] }>({ advertiser_id: null, store_id: null, campaign_ids: [] });
  const [v, setV] = useState({ target_cpo: "", max_cpo: "", zero_cap: "", extra_budget: "", start_budget: "" });
  const [cr, setCr] = useState({ on: false, test_spend: "", remove_below_roi: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const rows: { k: keyof typeof v; label: string; hint: string }[] = [
    { k: "target_cpo", label: "Sasaran kos setiap pesanan", hint: "Kos setiap pesanan yang anda gembira — kempen di bawah angka ini ditambah bajet." },
    { k: "max_cpo", label: "Kos maksimum setiap pesanan", hint: "Kempen yang melebihi angka ini dijeda." },
    { k: "zero_cap", label: "Had kos tanpa pesanan", hint: "Jeda kempen yang sudah belanja sebanyak ini tanpa sebarang pesanan hari ini." },
    { k: "extra_budget", label: "Tambahan bajet setiap kali", hint: "Jumlah ditambah pada bajet kempen yang berprestasi." },
    { k: "start_budget", label: "Bajet permulaan harian", hint: "Bajet ditetapkan semula setiap tengah malam (siling kenaikan = 3× bajet ini)." },
  ];
  async function go() {
    setBusy(true); setErr("");
    try {
      const j = await post<{ ids: number[] }>({
        op: "smart", targets: tg,
        input: { ...Object.fromEntries(Object.entries(v).map(([a, b]) => [a, Number(b)])), creative: cr.on ? { test_spend: Number(cr.test_spend), remove_below_roi: Number(cr.remove_below_roi) } : null },
      });
      toast(t("{n} peraturan dicipta (dimatikan)", { n: j.ids.length }));
      onDone();
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }
  const ready = !!tg.advertiser_id && tg.campaign_ids.length > 0 && Object.values(v).every((x) => Number(x) > 0) && (!cr.on || (Number(cr.test_spend) > 0 && Number(cr.remove_below_roi) > 0));
  return (
    <Dialog title={t("Jana Pintar")} onClose={onClose} wide
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={!ready || busy} onClick={() => void go()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="h-4 w-4" aria-hidden="true" />}{t("Jana peraturan")}
        </button>
      </>}>
      <p className="text-sm text-muted-fg">{t("Isi strategi harian anda. Kami bina satu set peraturan asas untuk kempen Product terpilih: jeda kos tanpa pesanan, jeda kos setiap pesanan melebihi had, tambah bajet kempen berprestasi, dan set semula bajet tengah malam. Semua dicipta dalam keadaan mati supaya anda boleh semak dahulu.")}</p>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-sm font-semibold text-ink">{t("Kempen Product (maksimum 10)")}</p>
          <TargetPicker value={tg} onChange={setTg} type="PRODUCT" max={10} />
        </div>
        <div className="space-y-2">
          {rows.map((r) => (
            <label key={r.k} className="block">
              <span className="text-sm font-semibold text-ink">{t(r.label)}</span>
              <input className={field} inputMode="decimal" value={v[r.k]} onChange={(e) => setV({ ...v, [r.k]: e.target.value })} />
              <span className="block text-xs text-muted-fg">{t(r.hint)}</span>
            </label>
          ))}
          <label className="flex items-center gap-2 pt-1 text-sm font-semibold text-ink">
            <input type="checkbox" className="h-4 w-4" checked={cr.on} onChange={(e) => setCr({ ...cr, on: e.target.checked })} />{t("Tambah peraturan uji & tapis kreatif")}
          </label>
          {cr.on && (
            <div className="grid grid-cols-2 gap-2">
              <label className="block"><span className="text-xs font-semibold text-ink">{t("Belanja ujian setiap video")}</span>
                <input className={field} inputMode="decimal" value={cr.test_spend} onChange={(e) => setCr({ ...cr, test_spend: e.target.value })} /></label>
              <label className="block"><span className="text-xs font-semibold text-ink">{t("Buang jika ROI di bawah")}</span>
                <input className={field} inputMode="decimal" value={cr.remove_below_roi} onChange={(e) => setCr({ ...cr, remove_below_roi: e.target.value })} /></label>
            </div>
          )}
        </div>
      </div>
      {err && <p className="mt-2 text-sm text-danger">{err}</p>}
    </Dialog>
  );
}

/* ── Condition Dry Run ──────────────────────────────────────────── */

/** The value TikTok has now, in words for enum metrics (status ENABLE → Aktif). */
function actualText(s: Snap, t: (k: string) => string) {
  const m = s.cond ? METRIC[s.cond.metric] : null;
  if (m?.kind === "enum" && s.actual != null) {
    const v = m.enum?.find((e) => e.value === String(s.actual));
    if (v) return t(v.label);
  }
  return fmtNum(s.actual);
}

function SnapLine({ s }: { s: Snap }) {
  const t = useT();
  const tx = useText();
  return (
    <li className={`flex flex-wrap items-baseline gap-x-1.5 ${s.ok ? "text-emerald-800" : "text-slate-600"}`}>
      {s.ok ? <Check className="h-3 w-3 shrink-0" aria-hidden="true" /> : <X className="h-3 w-3 shrink-0" aria-hidden="true" />}
      <span>{s.cond ? condText(s.cond, t) : s.label}</span>
      {s.span && <span className="text-xs tabular-nums text-muted-fg">({s.span})</span>}
      <span className="font-semibold tabular-nums">→ {actualText(s, t)}{s.a != null || s.b != null ? ` (A ${fmtNum(s.a)} · B ${fmtNum(s.b)})` : ""}</span>
      {s.note && <span className="text-xs text-muted-fg">· {tx(s.note)}</span>}
    </li>
  );
}

/** Numbers that could not be refreshed (TikTok rate limit, sync behind): shown so a "Tidak" is not read as a normal result. */
function StaleChip() {
  const t = useT();
  return (
    <span className="chip ml-1 bg-amber-100 text-amber-900" title={t("Data tidak dapat dikemas kini tepat pada masanya — keputusan semakan ini guna data yang lebih lama.")}>
      {t("Data lama")}
    </span>
  );
}

function DryTable({ d }: { d: DryResp }) {
  const t = useT();
  if (d.error) return <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">{d.error}</p>;
  const would = d.rows.filter((r) => r.would).length;
  return (
    <div className="space-y-2">
      {(d.warnings ?? []).map((w, i) => (
        <p key={i} className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{w}
        </p>
      ))}
      <p className="text-sm text-ink">
        {t("{w} daripada {n} sasaran akan dicetuskan sekarang.", { w: would, n: d.rows.length })}{" "}
        <span className="text-xs text-muted-fg">
          {t("Hari akaun: {d} ({z})", { d: d.today ?? "—", z: d.tz ?? "—" })}{d.demo ? ` · ${t("Data demo")}` : ""}
          {d.data_at !== undefined && ` · ${t("Data pada {t}", { t: myt(d.data_at) })}`}
        </span>
        {d.data_stale && <StaleChip />}
      </p>
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
            <tr><th className="px-3 py-2">{t("Sasaran")}</th><th className="px-3 py-2">{t("Cabang")}</th><th className="px-3 py-2">{t("Dicetuskan?")}</th><th className="px-3 py-2">{t("Syarat: ambang → nilai sebenar")}</th></tr>
          </thead>
          <tbody className="divide-y divide-line/60">
            {d.rows.map((r, i) => (
              <tr key={`${r.where ?? ""}:${r.id}:${i}`} className="align-top">
                <td className="max-w-[220px] px-3 py-2">
                  <span className="pv block truncate font-semibold text-ink">{r.name}</span><span className="text-xs text-muted-fg">{r.id}</span>
                  {r.where && <span className="pv block truncate text-xs text-muted-fg" title={r.where}>{r.where}</span>}
                </td>
                <td className="px-3 py-2 tabular-nums">{r.branch == null ? "—" : r.branch + 1}</td>
                <td className="px-3 py-2">
                  {r.would ? <span className="chip bg-emerald-100 text-emerald-800">{t("Ya")}</span> : <span className="chip bg-slate-100 text-slate-700">{t("Tidak")}</span>}
                  {r.note && <p className="mt-1 text-xs text-muted-fg">{r.note}</p>}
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
            {!d.rows.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-xs text-muted-fg">{t("Tiada sasaran dijumpai untuk tempoh ini.")}</td></tr>}
          </tbody>
        </table>
      </div>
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

const INTERVALS = [10, 15, 30, 60, 120, 180, 360, 720, 1440];
const GROUP_LABEL: Record<MetricDef["group"], string> = {
  perf: "Prestasi", live: "LIVE", shops: "Semua kedai", creative: "Kreatif", attr: "Atribut", pc: "Product Card", heat: "Heating",
};

function RuleEditor({ edit, goTab }: { edit: string; goTab: (k: string) => void }) {
  const t = useT();
  const nav = useNav();
  const isNew = edit === "new";
  const { data: loaded, loading, error, reload } = useJson<{ rule: RuleRow }>(isNew ? null : `${API}?view=rule&id=${encodeURIComponent(edit)}`);
  const { data: modeData } = useJson<{ mode: Mode; write_mode: WriteMode; gmv_enabled: boolean }>(`${API}?view=mode`);
  const [r, setR] = useState<RuleInput | null>(null);
  const [roiNote, setRoiNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [dry, setDry] = useState<DryResp | null>(null);
  const [dryBusy, setDryBusy] = useState(false);
  const [prefill, setPrefill] = useState<RulePrefill | null>(null);
  useEffect(() => {
    if (!isNew) return;
    const p = readPrefill();
    if (p) setPrefill(p);
  }, [isNew]);
  /** Back to the list: a waiting prefill is used up. */
  const leave = () => { dropPrefill(); nav({ edit: null }); };
  const [prefillNote, setPrefillNote] = useState("");
  /** A scenario / template picked while a prefill is waiting: the new campaigns become its targets (Product only). */
  const pickNew = (x: RuleInput, note: boolean) => {
    if (prefill && typeOf(x.rule_type) === "PRODUCT") {
      const max = SCOPE_MAX_CAMPAIGNS[x.scope];
      const ids = prefill.campaign_ids.slice(0, max);
      x = { ...x, targets: { pairs: [{ advertiser_id: prefill.advertiser_id, store_id: prefill.store_id, all: false, campaign_ids: ids }] } };
      setPrefillNote(prefill.campaign_ids.length > max
        ? t("Sasaran diisi dari tugasan #{id}: {n} daripada {m} kempen baharu (maksimum {n} bagi setiap kedai). Pilih \"Semua kempen\" untuk merangkumi semuanya.", { id: prefill.job, n: ids.length, m: prefill.campaign_ids.length })
        : t("Sasaran diisi dari tugasan #{id}: {n} kempen baharu.", { id: prefill.job, n: ids.length }));
    } else if (prefill) {
      setPrefillNote(t("Kempen baharu dari tugasan #{id} ialah Product GMV Max — sasaran tidak diisi untuk peraturan LIVE.", { id: prefill.job }));
    }
    setR(x); setRoiNote(note);
  };

  useEffect(() => {
    if (loaded?.rule) {
      const { id: _i, enabled: _e, created_name: _c, created_at: _ca, updated_at: _u, last_run_at: _l, last_triggered_at: _lt, next_run_at: _n, note: _no, exec7: _x, pending: _p, auto_off_reason: _ar, auto_off_at: _aa, ...rest } = loaded.rule as RuleRow;
      setR(rest as RuleInput);
      setRoiNote(!!TEMPLATES.find((tp) => tp.key === loaded.rule.template)?.roiNote);
    }
  }, [loaded]);

  if (!isNew && loading && !r) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (!isNew && error) return <ErrorBox text={error} retry={reload} />;
  if (!r) return (
    <>
      {prefill && (
        <p className="mb-3 rounded-xl bg-primary/5 px-3 py-2 text-sm text-ink" role="status">
          {t("Pilih senario atau templat — {n} kempen baharu dari tugasan #{id} akan diisi sebagai sasaran.", { n: prefill.campaign_ids.length, id: prefill.job })}
        </p>
      )}
      <ScenarioPicker onBack={leave} onPick={pickNew} />
    </>
  );

  const set = (patch: Partial<RuleInput>) => { setR({ ...r, ...patch }); setDry(null); };
  const types = scopeTypes(r.scope);
  const type = typeOf(r.rule_type);
  const risky = r.branches.some((b) => b.actions.some((a) => ROI_RISK_ACTIONS.has(a.code)));
  const sc = ruleScore(r);

  async function save() {
    if (!targetsReady(r?.targets)) {
      const partial = targetPairs(r?.targets).some((p) => p.advertiser_id);
      const ok = await confirmDialog({
        title: partial ? t("Sasaran belum lengkap") : t("Tiada sasaran"),
        text: partial
          ? t("Sebahagian akaun iklan & kedai belum ada kempen — peraturan tidak boleh dihidupkan sehingga lengkap. Simpan juga?")
          : t("Peraturan ini belum ada sasaran — ia tidak akan berjalan. Simpan juga?"),
        confirmText: t("Simpan juga"), cancelText: t("Batal"),
      });
      if (!ok) return;
    }
    setBusy(true); setErr("");
    try {
      const j = await post<{ id: number }>({ op: "save", id: isNew ? undefined : Number(edit), rule: r });
      toast(isNew ? t("Peraturan disimpan (dimatikan). Hidupkan di senarai apabila sedia.") : t("Peraturan dikemas kini"));
      leave();
      void j;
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={leave}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali ke senarai")}</button>
        <h2 className="flex-1 text-lg font-extrabold text-ink">{isNew ? t("Cipta peraturan") : t("Edit peraturan")}</h2>
        <span className="chip bg-primary/10 text-primary">{t(SCOPE_LABEL[r.scope])}</span>
      </div>
      {modeData && <ModeBanners mode={modeData.mode} write={modeData.write_mode} gmv={modeData.gmv_enabled} goTab={goTab} />}

      <Section title={t("Maklumat asas")}>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block md:col-span-2">
            <span className="text-sm font-semibold text-ink">{t("Nama peraturan")}</span>
            <input className={field} value={r.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} placeholder={t("Contoh: Jeda kempen ROI rendah")} />
          </label>
          {types.length > 1 && (
            <div className="md:col-span-2">
              <span className="text-sm font-semibold text-ink">{t("Jenis kempen")}</span>
              <Choice name="rtype" value={r.rule_type} onChange={(v) => set({ rule_type: v, targets: { pairs: targetPairs(r.targets).map((p) => ({ ...p, campaign_ids: [] })) }, branches: r.branches.map((b) => sanitizeBranch(b, r.scope, v)) })}
                options={types.map((x) => ({ key: x, label: TYPE_LABEL[x] }))} />
            </div>
          )}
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
              {INTERVALS.map((m) => <option key={m} value={m}>{m < 60 ? t("{n} minit", { n: m }) : m === 60 ? t("1 jam") : t("{n} jam", { n: m / 60 })}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="inline-flex items-center gap-1 text-sm font-semibold text-ink">{t("Keutamaan")}
              <InfoTip label={t("Maksud {h}", { h: t("Keutamaan") })} text={t("0–999. Jika dua peraturan bertindak ke atas sasaran yang sama, yang lebih tinggi didahulukan dan yang lain dilangkau.")} /></span>
            <input className={field} inputMode="numeric" value={r.priority} onChange={(e) => set({ priority: Math.max(0, Math.min(999, Number(e.target.value.replace(/\D/g, "")) || 0)) })} />
          </label>
          <div className="md:col-span-2">
            <span className="text-sm font-semibold text-ink">{t("Masa berkuat kuasa (pilihan)")}</span>
            <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <input type="time" className={field} value={r.effective_start ?? ""} onChange={(e) => set({ effective_start: e.target.value || null })} aria-label={t("Mula")} />
              <input type="time" className={field} value={r.effective_end ?? ""} onChange={(e) => set({ effective_end: e.target.value || null })} aria-label={t("Tamat")} />
              <select className={`${field} col-span-2 sm:col-span-1`} value={r.timezone} onChange={(e) => set({ timezone: e.target.value })} aria-label={t("Zon waktu")}>
                {TIMEZONES.map((z) => <option key={z.tz} value={z.tz}>{z.label}</option>)}
              </select>
            </div>
            <p className="mt-1 text-xs text-muted-fg">{t("Kosongkan untuk semak sepanjang hari. Contoh 00:00–00:59 = hanya selepas tengah malam.")}</p>
          </div>
        </div>
      </Section>

      <Section title={t("Sasaran")} hint={t("Satu atau lebih akaun iklan & kedai (maksimum {p}). Bagi setiap satu: semua kempen (kempen baharu ikut serta) atau pilih maksimum {n} kempen.", { p: MAX_PAIRS, n: SCOPE_MAX_CAMPAIGNS[r.scope] })}>
        {prefillNote && <p className="mb-2 rounded-lg bg-primary/5 px-3 py-2 text-xs text-ink" role="status">{prefillNote}</p>}
        <MultiTargetPicker value={r.targets} onChange={(v) => set({ targets: v })} type={type} max={SCOPE_MAX_CAMPAIGNS[r.scope]} />
      </Section>

      <Section title={t("Syarat & tindakan")} hint={t("Cabang disemak ikut susunan. Setiap sasaran ikut cabang pertama yang syaratnya dipenuhi.")}>
        {r.scope === "campaign" && (
          <label className="mb-3 flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" className="h-4 w-4" checked={r.unconditional} onChange={(e) => set({ unconditional: e.target.checked, branches: e.target.checked ? r.branches.slice(0, 1) : r.branches })} />
            {t("Tanpa syarat (bertindak setiap kali dalam masa berkuat kuasa, contoh set semula bajet tengah malam)")}
          </label>
        )}
        <div className="space-y-3">
          {r.branches.map((b, i) => (
            <BranchEditor key={i} idx={i} count={r.branches.length} b={b} scope={r.scope} type={r.rule_type} unconditional={r.unconditional}
              onChange={(nb) => set({ branches: r.branches.map((x, j) => (j === i ? nb : x)) })}
              onMove={(d) => { const a = [...r.branches]; const [x] = a.splice(i, 1); a.splice(i + d, 0, x); set({ branches: a }); }}
              onDelete={() => set({ branches: r.branches.filter((_, j) => j !== i) })} />
          ))}
        </div>
        {!r.unconditional && r.branches.length < 10 && (
          <button type="button" className="btn-ghost mt-3" onClick={() => set({ branches: [...r.branches, blankRule(r.scope).branches[0]] })}>
            <Plus className="h-4 w-4" aria-hidden="true" />{t("Tambah cabang")}
          </button>
        )}
      </Section>

      <Section title={t("Perlindungan")}>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={r.protect_roi} onChange={(e) => set({ protect_roi: e.target.checked })} />
          <span>
            <span className="font-semibold">{t("Lindungi ROI protection")}</span>
            <span className="block text-xs text-muted-fg">{t("Langkau tindakan (jeda, ubah ROI target, Max Delivery, salin & bina semula) yang akan menggugurkan ROI protection TikTok untuk hari ini.")}</span>
          </span>
        </label>
        {(risky || roiNote) && (
          <p className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t("Tindakan dalam peraturan ini boleh menggugurkan ROI protection (pampasan TikTok apabila ROI sebenar jauh di bawah sasaran). Jeda, ubah ROI target atau Max Delivery semasa hari berjalan boleh menyebabkan kempen hilang perlindungan untuk hari itu.")}
          </p>
        )}
      </Section>

      <Section title={t("Ringkasan")}>
        <p className="text-sm text-ink">{ruleSummary(r, t)}</p>
        <div className="mt-2 flex flex-wrap items-start gap-2">
          <span className={`chip ${sc.score >= 80 ? "bg-emerald-100 text-emerald-800" : sc.score >= 60 ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800"}`}>{t("Skor {n}", { n: sc.score })}</span>
          <ul className="min-w-0 flex-1 space-y-0.5 text-xs text-muted-fg">{sc.reasons.map((x) => <li key={x}>• {t(x)}</li>)}</ul>
        </div>
      </Section>

      <Section title={t("Pratonton pelaksanaan")} hint={t("Uji syarat ke atas data terkini sebelum menyimpan. Hanya membaca — tiada tindakan dibuat.")}>
        <button type="button" className="btn-ghost" disabled={dryBusy} onClick={() => void runDry()}>
          {dryBusy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-4 w-4" aria-hidden="true" />}{t("Uji syarat sekarang")}
        </button>
        {dry && <div className="mt-3"><DryTable d={dry} /></div>}
      </Section>

      {err && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">{err}</p>}
      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap justify-end gap-2 rounded-xl bg-white/90 px-1 py-3 backdrop-blur">
        <button type="button" className="btn-ghost" onClick={leave}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Simpan peraturan")}
        </button>
      </div>
    </div>
  );
}

function ScenarioPicker({ onBack, onPick }: { onBack: () => void; onPick: (r: RuleInput, roiNote: boolean) => void }) {
  const t = useT();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali ke senarai")}</button>
        <h2 className="flex-1 text-lg font-extrabold text-ink">{t("Cipta peraturan")}</h2>
      </div>
      <Section title={t("Pilih senario")}>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {SCENARIOS.map((s) => (
            <button key={s.scope} type="button" onClick={() => onPick(blankRule(s.scope), false)}
              className="rounded-xl border-2 border-line bg-white p-3 text-left transition-colors hover:border-primary">
              <p className="font-bold text-ink">{t(s.label)}</p>
              <p className="mt-0.5 text-xs text-muted-fg">{t(s.text)}</p>
              <p className="mt-2 flex gap-1">
                {s.product && <span className="chip bg-slate-100 text-slate-700">Product</span>}
                {s.live && <span className="chip bg-slate-100 text-slate-700">LIVE</span>}
              </p>
            </button>
          ))}
        </div>
      </Section>
      <Section title={t("Atau mula dari templat")}>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {TEMPLATES.map((tp) => (
            <button key={tp.key} type="button" onClick={() => onPick(fromTemplate(tp, t(tp.label)), tp.roiNote)}
              className="rounded-xl border border-line bg-white p-3 text-left transition-colors hover:border-primary">
              <p className="flex items-center gap-1.5 font-semibold text-ink">{t(tp.label)}{tp.roiNote && <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-label={t("Boleh menjejaskan ROI protection")} />}</p>
              <p className="mt-0.5 text-xs text-muted-fg">{t(SCOPE_LABEL[tp.scope])} · {TYPE_LABEL[tp.rule_type]}</p>
              <p className="mt-1 line-clamp-3 text-xs text-muted-fg">{ruleSummary(tp.rule, t)}</p>
            </button>
          ))}
        </div>
      </Section>
    </div>
  );
}

/** Drop conditions / actions a scope + type no longer offers (after switching Product ↔ LIVE). */
function sanitizeBranch(b: Branch, scope: RuleScope, type: RuleType): Branch {
  const ms = new Set(metricsFor(scope, type).map((m) => m.key));
  const acts = new Set(actionsFor(scope, type));
  const g = (x: Group): Group => ({ logic: x.logic, items: x.items.map((i) => (isGroup(i) ? g(i) : i)).filter((i) => (isGroup(i) ? i.items.length : ms.has(i.metric) && (i.gran !== "hourly" || hourlyOk(scope, type, i.metric)))) });
  const actions = b.actions.filter((a) => acts.has(a.code));
  return { ...b, conditions: g(b.conditions), actions: actions.length ? actions : [{ code: actionsFor(scope, type)[0] }] };
}

function BranchEditor({ idx, count, b, scope, type, unconditional, onChange, onMove, onDelete }: {
  idx: number; count: number; b: Branch; scope: RuleScope; type: RuleType; unconditional: boolean;
  onChange: (b: Branch) => void; onMove: (d: -1 | 1) => void; onDelete: () => void;
}) {
  const t = useT();
  const metrics = metricsFor(scope, type);
  const usable = condsOf(b.conditions).filter((c) => c.compare === "value" && !["name", "id", "enum"].includes(METRIC[c.metric]?.kind ?? ""));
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
      {!unconditional && (
        <>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-fg">{t("Apabila")}</p>
          <GroupEditor g={b.conditions} depth={1} scope={scope} type={type} metrics={metrics} onChange={(g) => onChange({ ...b, conditions: g })} />
        </>
      )}
      <p className="mb-1 mt-3 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-fg">{t("Maka")}
        {scope === "campaign" && (
          <InfoTip label={t("Fasa pembelajaran")}
            text={t("Kempen baharu masih belajar dalam 3 hari pertama atau sebelum 50 pesanan. Elak jeda atau potong bajet dalam tempoh itu — tambah syarat Jam berjalan ≥ 72 atau Pesanan ≥ 50 untuk tindakan agresif.")} />
        )}
      </p>
      <div className="space-y-2">
        {b.actions.map((a, i) => (
          <ActionEditor key={i} a={a} scope={scope} type={type}
            onChange={(na) => onChange({ ...b, actions: b.actions.map((x, j) => (j === i ? na : x)) })}
            onDelete={b.actions.length > 1 ? () => onChange({ ...b, actions: b.actions.filter((_, j) => j !== i) }) : undefined} />
        ))}
      </div>
      {b.actions.length < 5 && (
        <button type="button" className="btn-ghost mt-2 !px-2 !py-1 text-xs" onClick={() => onChange({ ...b, actions: [...b.actions, { code: actionsFor(scope, type)[0] }] })}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah tindakan")}
        </button>
      )}
      {!unconditional && (
        <div className="mt-3 rounded-lg bg-slate-50 p-2">
          <p className="mb-1 text-xs font-semibold text-muted-fg">{t("Mod padanan")}</p>
          <div className="flex flex-wrap gap-2">
            {([["all_match", "Semua yang sepadan"], ["any_match", "Satu sahaja setiap semakan"], ["top_n_match", "Top N"]] as const).map(([k, l]) => (
              <label key={k} className="flex cursor-pointer items-center gap-1.5 text-sm">
                <input type="radio" name={`match-${idx}`} className="h-4 w-4" checked={b.match === k}
                  onChange={() => onChange({ ...b, match: k, top_n: k === "top_n_match" ? b.top_n ?? (usable[0] ? { count: 3, metric: usable[0].metric, window: usable[0].window, gran: usable[0].gran, order: "desc" } : null) : null })} />
                {t(l)}
              </label>
            ))}
          </div>
          {b.match === "top_n_match" && (
            usable.length ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <span>{t("Top")}</span>
                <input className={`${smallField} !w-16`} inputMode="numeric" value={b.top_n?.count ?? 3} aria-label={t("Bilangan")}
                  onChange={(e) => onChange({ ...b, top_n: { ...(b.top_n ?? { metric: usable[0].metric, window: usable[0].window, order: "desc" }), count: Math.max(1, Math.min(100, Number(e.target.value.replace(/\D/g, "")) || 1)) } as any })} />
                <span>{t("ikut")}</span>
                <select className={`${smallField} !w-auto`} aria-label={t("Metrik susunan")}
                  value={b.top_n ? `${b.top_n.metric}|${b.top_n.gran ?? "daily"}|${b.top_n.window}` : ""}
                  onChange={(e) => {
                    const [metric, gran, window] = e.target.value.split("|");
                    onChange({ ...b, top_n: { count: b.top_n?.count ?? 3, metric, gran: gran as any, window: window as any, order: b.top_n?.order ?? "desc" } });
                  }}>
                  {[...new Map(usable.map((c) => [`${c.metric}|${c.gran}|${c.window}`, c])).values()].map((c) => (
                    <option key={`${c.metric}|${c.gran}|${c.window}`} value={`${c.metric}|${c.gran}|${c.window}`}>
                      {t(METRIC[c.metric].label)}{METRIC[c.metric].windowed ? ` · ${c.gran === "hourly" ? t("{n} jam lepas", { n: c.hours ?? 3 }) : t(WINDOWS.find((w) => w.key === c.window)?.label ?? c.window)}` : ""}
                    </option>
                  ))}
                </select>
                <select className={`${smallField} !w-auto`} value={b.top_n?.order ?? "desc"} aria-label={t("Susunan")}
                  onChange={(e) => b.top_n && onChange({ ...b, top_n: { ...b.top_n, order: e.target.value as "asc" | "desc" } })}>
                  <option value="desc">{t("tinggi ke rendah")}</option>
                  <option value="asc">{t("rendah ke tinggi")}</option>
                </select>
              </div>
            ) : <p className="mt-2 text-xs text-amber-800">{t("Top N perlukan sekurang-kurangnya satu syarat nombor (ikut nilai) untuk disusun.")}</p>
          )}
        </div>
      )}
    </div>
  );
}

function blankCond(metrics: MetricDef[]): Cond {
  const m = metrics.find((x) => x.key === "cost") ?? metrics[0];
  return { metric: m.key, gran: "daily", window: "today", compare: "value", op: "greater", value: 0 };
}

function GroupEditor({ g, depth, scope, type, metrics, onChange, onDelete }: {
  g: Group; depth: number; scope: RuleScope; type: RuleType; metrics: MetricDef[]; onChange: (g: Group) => void; onDelete?: () => void;
}) {
  const t = useT();
  const total = condsOf(g).length;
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
          isGroup(it) ? (
            <GroupEditor key={i} g={it} depth={depth + 1} scope={scope} type={type} metrics={metrics}
              onChange={(ng) => onChange({ ...g, items: g.items.map((x, j) => (j === i ? ng : x)) })}
              onDelete={() => onChange({ ...g, items: g.items.filter((_, j) => j !== i) })} />
          ) : (
            <CondEditor key={i} c={it} scope={scope} type={type} metrics={metrics}
              onChange={(nc) => onChange({ ...g, items: g.items.map((x, j) => (j === i ? nc : x)) })}
              onDelete={() => onChange({ ...g, items: g.items.filter((_, j) => j !== i) })} />
          )
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {total < 20 && (
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange({ ...g, items: [...g.items, blankCond(metrics)] })}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah syarat")}
          </button>
        )}
        {depth < 3 && total < 20 && (
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onChange({ ...g, items: [...g.items, { logic: g.logic === "AND" ? "OR" : "AND", items: [blankCond(metrics)] }] })}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah kumpulan")}
          </button>
        )}
      </div>
    </div>
  );
}

function CondEditor({ c, scope, type, metrics, onChange, onDelete }: {
  c: Cond; scope: RuleScope; type: RuleType; metrics: MetricDef[]; onChange: (c: Cond) => void; onDelete: () => void;
}) {
  const t = useT();
  const m = METRIC[c.metric] ?? metrics[0];
  const hourly = m.windowed && hourlyOk(scope, type, m.key);
  const noHourWhy = scope === "creative"
    ? t("TikTok tidak memberi data ikut jam bagi setiap video — Kreatif guna data harian sahaja.")
    : t("Metrik ini tiada data ikut jam daripada TikTok — guna Harian.");
  const groups = [...new Set(metrics.map((x) => x.group))];
  const pctSuffix = c.compare !== "value" || m.kind === "pct";
  const pickMetric = (key: string) => {
    const nm = METRIC[key];
    const base: Cond = { ...c, metric: key };
    if (!nm.windowed) { base.compare = "value"; base.gran = "daily"; base.window = "today"; }
    if (base.gran === "hourly" && !hourlyOk(scope, type, key)) { base.gran = "daily"; base.hours = null; }
    if (nm.kind === "name") { base.op = "like"; base.value = ""; }
    else if (nm.kind === "id") { base.op = "in"; base.value = ""; }
    else if (nm.kind === "enum") { base.op = "enum_equal"; base.value = nm.enum![0].value; }
    else if (!NUM_OPS.some((o) => o.op === c.op)) { base.op = "greater"; base.value = 0; }
    onChange(base);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-50 p-2">
      <select className={`${smallField} !w-auto max-w-[230px]`} value={m.key} onChange={(e) => pickMetric(e.target.value)} aria-label={t("Metrik")}>
        {groups.map((gk) => (
          <optgroup key={gk} label={t(GROUP_LABEL[gk])}>
            {metrics.filter((x) => x.group === gk).map((x) => <option key={x.key} value={x.key} disabled={x.unavailable}>{t(x.label)}{x.unavailable ? ` (${t("belum tersedia")})` : ""}</option>)}
          </optgroup>
        ))}
      </select>
      {m.tip && !m.unavailable && <InfoTip label={t("Maksud {h}", { h: t(m.label) })} text={t(m.tip)} />}
      {m.unavailable && <InfoTip label={t("Belum tersedia")} text={t(m.tip ?? UNAVAILABLE_TIP)} />}
      {m.windowed && (
        <span className="inline-flex items-center gap-1">
          <select className={`${smallField} !w-auto`} value={hourly ? c.gran : "daily"} aria-label={t("Butiran masa")}
            onChange={(e) => onChange({ ...c, gran: e.target.value as Cond["gran"], compare: "value", hours: e.target.value === "hourly" ? c.hours ?? 3 : null })}>
            <option value="daily">{t("Harian")}</option>
            <option value="hourly" disabled={!hourly}>{hourly ? t("Ikut jam") : t("Ikut jam (tiada)")}</option>
          </select>
          {!hourly && <InfoTip label={t("Kenapa tiada Ikut jam?")} text={noHourWhy} />}
        </span>
      )}
      {m.windowed && hourly && c.gran === "hourly" && (
        <label className="flex items-center gap-1 text-xs">
          <input className={`${smallField} !w-14`} inputMode="numeric" value={c.hours ?? 3} aria-label={t("Jam")}
            onChange={(e) => onChange({ ...c, hours: Math.max(1, Math.min(24, Number(e.target.value.replace(/\D/g, "")) || 1)) })} />{t("jam lepas")}
          <span className="text-[11px] text-muted-fg">{(c.hours ?? 3) === 1 ? t("= 1 jam penuh terakhir + jam semasa") : t("= {n} jam penuh terakhir + jam semasa", { n: c.hours ?? 3 })}</span>
        </label>
      )}
      {m.windowed && c.gran === "daily" && (
        <select className={`${smallField} !w-auto`} value={c.compare} aria-label={t("Bandingan")}
          onChange={(e) => onChange({ ...c, compare: e.target.value as Cond["compare"], cmp_a: e.target.value === "custom" ? c.cmp_a ?? { from: 1, to: 1 } : null, cmp_b: e.target.value === "custom" ? c.cmp_b ?? { from: 2, to: 2 } : null })}>
          {COMPARES.map((x) => <option key={x.key} value={x.key}>{t(x.label)}</option>)}
        </select>
      )}
      {m.windowed && c.gran === "daily" && c.compare === "value" && (
        <select className={`${smallField} !w-auto max-w-[220px]`} value={c.window} aria-label={t("Julat masa")}
          onChange={(e) => onChange({ ...c, window: e.target.value as Cond["window"], custom: e.target.value === "custom" ? c.custom ?? { from: 7, to: 1 } : null })}>
          {WINDOWS.map((w) => <option key={w.key} value={w.key}>{t(w.label)}</option>)}
        </select>
      )}
      {m.windowed && c.gran === "daily" && c.compare === "value" && c.window === "custom" && (
        <span className="flex items-center gap-1 text-xs">
          {t("dari")}<input className={`${smallField} !w-14`} inputMode="numeric" value={c.custom?.from ?? 7} aria-label={t("Dari (hari lalu)")}
            onChange={(e) => onChange({ ...c, custom: { from: Number(e.target.value.replace(/\D/g, "")) || 1, to: c.custom?.to ?? 1 } })} />
          {t("hingga")}<input className={`${smallField} !w-14`} inputMode="numeric" value={c.custom?.to ?? 1} aria-label={t("Hingga (hari lalu)")}
            onChange={(e) => onChange({ ...c, custom: { from: c.custom?.from ?? 7, to: Number(e.target.value.replace(/\D/g, "")) || 0 } })} />{t("hari lalu")}
        </span>
      )}
      {m.windowed && c.compare === "custom" && (
        <span className="flex flex-wrap items-center gap-1 text-xs">
          A<input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_a?.from ?? 1} aria-label="A from" onChange={(e) => onChange({ ...c, cmp_a: { from: Number(e.target.value.replace(/\D/g, "")) || 0, to: c.cmp_a?.to ?? 1 } })} />–
          <input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_a?.to ?? 1} aria-label="A to" onChange={(e) => onChange({ ...c, cmp_a: { from: c.cmp_a?.from ?? 1, to: Number(e.target.value.replace(/\D/g, "")) || 0 } })} />
          {t("vs")} B<input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_b?.from ?? 2} aria-label="B from" onChange={(e) => onChange({ ...c, cmp_b: { from: Number(e.target.value.replace(/\D/g, "")) || 0, to: c.cmp_b?.to ?? 2 } })} />–
          <input className={`${smallField} !w-12`} inputMode="numeric" value={c.cmp_b?.to ?? 2} aria-label="B to" onChange={(e) => onChange({ ...c, cmp_b: { from: c.cmp_b?.from ?? 2, to: Number(e.target.value.replace(/\D/g, "")) || 0 } })} />{t("hari lalu")}
        </span>
      )}
      {m.kind === "name" ? (
        <>
          <select className={`${smallField} !w-auto`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as Cond["op"] })} aria-label={t("Operator")}>
            {STR_OPS.map((o) => <option key={o.op} value={o.op}>{t(o.label)}</option>)}
          </select>
          <input className={`${smallField} !w-auto min-w-[140px] flex-1`} value={String(c.value)} maxLength={200} onChange={(e) => onChange({ ...c, value: e.target.value })} aria-label={t("Teks")} />
        </>
      ) : m.kind === "id" ? (
        <>
          <select className={`${smallField} !w-auto`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as Cond["op"] })} aria-label={t("Operator")}>
            {ID_OPS.map((o) => <option key={o.op} value={o.op}>{t(o.label)}</option>)}
          </select>
          <input className={`${smallField} !w-auto min-w-[160px] flex-1`} value={String(c.value)} onChange={(e) => onChange({ ...c, value: e.target.value })} placeholder={t("ID, pisahkan dengan koma")} aria-label={t("Senarai ID")} />
        </>
      ) : m.kind === "enum" ? (
        <>
          <select className={`${smallField} !w-auto`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as Cond["op"] })} aria-label={t("Operator")}>
            {ENUM_OPS.map((o) => <option key={o.op} value={o.op}>{t(o.label)}</option>)}
          </select>
          <select className={`${smallField} !w-auto`} value={String(c.value)} onChange={(e) => onChange({ ...c, value: e.target.value })} aria-label={t("Nilai")}>
            {m.enum!.map((e) => <option key={e.value} value={e.value}>{t(e.label)}</option>)}
          </select>
        </>
      ) : (
        <>
          <select className={`${smallField} !w-16`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as Cond["op"] })} aria-label={t("Operator")}>
            {NUM_OPS.map((o) => <option key={o.op} value={o.op}>{o.sym}</option>)}
          </select>
          <span className="flex items-center gap-1">
            <input className={`${smallField} !w-24`} inputMode="decimal" value={String(c.value)} aria-label={t("Nilai ambang")}
              onChange={(e) => onChange({ ...c, value: e.target.value as unknown as number })} />
            {pctSuffix && <span className="text-xs text-muted-fg">%</span>}
          </span>
        </>
      )}
      <button type="button" className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-red-700 hover:bg-red-50" onClick={onDelete} aria-label={t("Buang syarat")} title={t("Buang syarat")}>
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

function ActionEditor({ a, scope, type, onChange, onDelete }: { a: Action; scope: RuleScope; type: RuleType; onChange: (a: Action) => void; onDelete?: () => void }) {
  const t = useT();
  const codes = actionsFor(scope, type);
  const session = SESSION_CREATE.has(a.code) || a.code === "product_session:update_no_bid" || (a.code === "creative_session:update_heat" && a.heat_mode === "set");
  const pick = (code: string) => {
    const n: Action = { code };
    if (VALUE_ACTIONS.has(code)) n.value = code.startsWith("roas") ? (code.endsWith(":%") ? 10 : 0.5) : code.endsWith(":%") ? 20 : 50;
    if (SESSION_CREATE.has(code) || code === "product_session:update_no_bid") { n.budget = 50; n.schedule = "SCHEDULE_FROM_NOW"; }
    if (code === "creative_session:update_heat") { n.heat_mode = "inc%"; n.value = 20; }
    if (code === "campaign:copy_rebuild") { n.protect_days = 3; n.roi_mode = "same"; }
    onChange(n);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-primary/5 p-2">
      <select className={`${smallField} !w-auto max-w-[240px]`} value={a.code} onChange={(e) => pick(e.target.value)} aria-label={t("Tindakan")}>
        {codes.map((c) => <option key={c} value={c}>{t(ACTION_LABEL[c] ?? c)}</option>)}
      </select>
      {VALUE_ACTIONS.has(a.code) && (
        <span className="flex items-center gap-1">
          <input className={`${smallField} !w-24`} inputMode="decimal" value={a.value ?? ""} aria-label={t("Nilai")} onChange={(e) => onChange({ ...a, value: e.target.value as unknown as number })} />
          {a.code.endsWith(":%") && <span className="text-xs text-muted-fg">%</span>}
        </span>
      )}
      {a.code === "creative_session:update_heat" && (
        <>
          <select className={`${smallField} !w-auto`} value={a.heat_mode ?? "inc%"} aria-label={t("Cara ubah bajet heating")}
            onChange={(e) => onChange({ ...a, heat_mode: e.target.value as Action["heat_mode"], value: e.target.value === "set" ? null : a.value ?? 20, budget: e.target.value === "set" ? a.budget ?? 50 : null, schedule: e.target.value === "set" ? a.schedule ?? "SCHEDULE_FROM_NOW" : null })}>
            <option value="set">{t("Tetapkan bajet")}</option>
            <option value="inc$">{t("Tambah jumlah tetap")}</option>
            <option value="inc%">{t("Tambah peratus")}</option>
            <option value="dec$">{t("Kurang jumlah tetap")}</option>
            <option value="dec%">{t("Kurang peratus")}</option>
          </select>
          {a.heat_mode !== "set" && (
            <span className="flex items-center gap-1">
              <input className={`${smallField} !w-20`} inputMode="decimal" value={a.value ?? ""} aria-label={t("Nilai")} onChange={(e) => onChange({ ...a, value: e.target.value as unknown as number })} />
              {a.heat_mode?.endsWith("%") && <span className="text-xs text-muted-fg">%</span>}
            </span>
          )}
        </>
      )}
      {session && (
        <>
          <label className="flex items-center gap-1 text-xs">{t("Bajet")}
            <input className={`${smallField} !w-20`} inputMode="decimal" value={a.budget ?? 50} onChange={(e) => onChange({ ...a, budget: e.target.value as unknown as number })} />
          </label>
          <select className={`${smallField} !w-auto`} value={a.schedule ?? "SCHEDULE_FROM_NOW"} aria-label={t("Jadual sesi")} onChange={(e) => onChange({ ...a, schedule: e.target.value as Action["schedule"], days: e.target.value === "SCHEDULE_START_END" ? a.days ?? 1 : null, dur_unit: e.target.value === "SCHEDULE_START_END" ? a.dur_unit ?? "day" : null })}>
            <option value="SCHEDULE_FROM_NOW">{t("Mula sekarang, berterusan")}</option>
            <option value="SCHEDULE_START_END">{t("Mula sekarang, untuk tempoh tertentu")}</option>
          </select>
          {a.schedule === "SCHEDULE_START_END" && (
            <span className="flex items-center gap-1 text-xs">
              <input className={`${smallField} !w-16`} inputMode="numeric" aria-label={t("Tempoh")} value={a.days ?? 1}
                aria-invalid={(a.days ?? 1) < DUR_LIMITS[a.dur_unit ?? "day"][0] || (a.days ?? 1) > DUR_LIMITS[a.dur_unit ?? "day"][1] || undefined}
                onChange={(e) => onChange({ ...a, days: Number(e.target.value.replace(/\D/g, "")) || 1 })} />
              <select className={`${smallField} !w-auto`} aria-label={t("Unit tempoh")} value={a.dur_unit ?? "day"}
                onChange={(e) => { const u = e.target.value as DurUnit; const [lo, hi] = DUR_LIMITS[u]; onChange({ ...a, dur_unit: u, days: Math.min(hi, Math.max(lo, a.days ?? lo)) }); }}>
                <option value="min">{t("minit")}</option>
                <option value="hour">{t("jam")}</option>
                <option value="day">{t("hari")}</option>
              </select>
              {(() => {
                const [lo, hi] = DUR_LIMITS[a.dur_unit ?? "day"];
                const out = (a.days ?? 1) < lo || (a.days ?? 1) > hi;
                return <span className={`text-[11px] ${out ? "font-medium text-red-600" : "text-muted-fg"}`} role={out ? "alert" : undefined}>
                  {out ? t("Luar julat ({a}–{b})", { a: lo, b: hi }) : t("({a}–{b})", { a: lo, b: hi })}
                </span>;
              })()}
            </span>
          )}
        </>
      )}
      {a.code === "campaign:copy_rebuild" && (
        <>
          <label className="flex items-center gap-1 text-xs">{t("Hari perlindungan")}
            <input className={`${smallField} !w-14`} inputMode="numeric" value={a.protect_days ?? 3} onChange={(e) => onChange({ ...a, protect_days: Number(e.target.value.replace(/\D/g, "")) || 1 })} />
          </label>
          <select className={`${smallField} !w-auto`} aria-label={t("ROI target salinan")} value={a.roi_mode ?? "same"}
            onChange={(e) => { const m = e.target.value as CopyRoiMode; onChange({ ...a, roi_mode: m, value: m === "set" ? 3 : m === "pct" ? -10 : null }); }}>
            <option value="same">{t("ROI target sama seperti sumber")}</option>
            <option value="set">{t("Tetapkan ROI target salinan")}</option>
            <option value="pct">{t("Ubah ROI target sumber (%)")}</option>
          </select>
          {(a.roi_mode === "set" || a.roi_mode === "pct") && (() => {
            const [lo, hi] = a.roi_mode === "set" ? COPY_ROI_SET : COPY_ROI_PCT;
            const txt = String(a.value ?? "").trim();
            const v = Number(txt);
            const shapeOk = a.roi_mode === "set" ? /^\d+(\.\d+)?$/.test(txt) : /^[+-]?\d+$/.test(txt);
            const bad = !shapeOk || !Number.isFinite(v) || v < lo || v > hi || (a.roi_mode === "pct" && v === 0);
            return (
              <span className="flex items-center gap-1 text-xs">
                <input className={`${smallField} !w-16`} inputMode={a.roi_mode === "set" ? "decimal" : "numeric"} aria-label={a.roi_mode === "set" ? t("ROI target salinan") : t("Perubahan ROI target (%)")}
                  value={a.value ?? ""} aria-invalid={bad || undefined}
                  maxLength={8} onChange={(e) => {
                    // Kept as typed (a comma read as a decimal point); a wrong shape shows red here and the server refuses it.
                    onChange({ ...a, value: e.target.value.replace(/,/g, ".") as unknown as number });
                  }} />
                {a.roi_mode === "pct" && <span>%</span>}
                <span className={`text-[11px] ${bad ? "font-medium text-red-600" : "text-muted-fg"}`} role={bad ? "alert" : undefined}>
                  {a.roi_mode === "set" ? t("({a}–{b})", { a: lo, b: hi }) : t("({a}% hingga +{b}%, bukan 0)", { a: lo, b: hi })}
                </span>
              </span>
            );
          })()}
        </>
      )}
      {a.code === "notify:webhook" && <span className="text-xs text-muted-fg">{t("Notifikasi dalam aplikasi + webhook kumpulan (jika ditetapkan di Profil).")}</span>}
      {onDelete && (
        <button type="button" className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-red-700 hover:bg-red-50" onClick={onDelete} aria-label={t("Buang tindakan")} title={t("Buang tindakan")}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/* ── Rule Execution (Tasks & Logs → Pelaksanaan Peraturan) ──────── */

type Exec = {
  id: number; rule_id: number | null; rule_name: string; scope: string; advertiser_id: string; campaign_id: string | null; object_type: string; object_id: string;
  object_name: string | null; branch_idx: number | null; action_code: string; action_value: any; conditions: Snap[] | null; before: any; after: any;
  warnings: string[] | null; result: string; reason: string | null; error: string | null; mode: string | null; executed_at: string;
  decided_name: string | null; decided_at: string | null; audit_id: number | null; proposal_id: number | null;
  data_at?: string | null; data_stale?: boolean;
};
type ExecResp = { rows: Exec[]; total: number; page: number; rules: { id: number; name: string }[] };
type Preview = { id: number; campaign_id: string; name: string; action: string; before: any; after: any; warnings: string[]; error: string | null; requests?: { path: string; body: unknown }[] };

const RESULT_TONE: Record<string, string> = {
  success: "bg-emerald-100 text-emerald-800", failed: "bg-red-100 text-red-800", partial: "bg-amber-100 text-amber-900",
  skipped: "bg-slate-100 text-slate-700", pending_approval: "bg-amber-100 text-amber-900", expired: "bg-slate-100 text-slate-600", rejected: "bg-slate-200 text-slate-700",
};
const RESULT_LABEL = Object.fromEntries(RULE_RESULTS.map((r) => [r.key, r.label])) as Record<string, string>;

export function ResultChip({ r }: { r: string }) {
  const t = useT();
  return <span className={`chip ${RESULT_TONE[r] ?? "bg-slate-100 text-slate-700"}`}>{t(RESULT_LABEL[r] ?? r)}</span>;
}

export function RuleExecPanel({ reloadKey = 0 }: { reloadKey?: number }) {
  const t = useT();
  const params = useSearchParams();
  const blank = { rule: "", adv: "", scope: "", result: "", action: "", target: "", from: "", to: "" };
  const [f, setF] = useState(() => ({ ...blank, rule: params.get("rule") ?? "", result: params.get("pending") ? "pending_approval" : "" }));
  const [page, setPage] = useState(1);
  const [k, setK] = useState(0);
  const qs = new URLSearchParams({ view: "execs", page: String(page), k: String(k + reloadKey), ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) });
  const { data, loading, error, reload } = useJson<ExecResp>(`${API}?${qs.toString()}`);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<Exec | null>(null);
  const [preview, setPreview] = useState<Preview[] | null>(null);
  const [busy, setBusy] = useState("");
  const setv = (key: keyof typeof blank) => (e: { target: { value: string } }) => { setF((x) => ({ ...x, [key]: e.target.value })); setPage(1); };
  const sel = "input min-h-[40px] w-full min-w-0 !py-1.5 text-sm";
  const actions = GMV_RULE_ACTIONS.filter((a) => !f.scope || a.scopes.includes(f.scope as never));
  const rows = data?.rows ?? [];
  const pend = rows.filter((r) => r.result === "pending_approval");
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / 50));
  const ids = [...picked].filter((id) => pend.some((p) => p.id === id));

  async function startApprove() {
    setBusy("preview");
    try {
      const j = await post<{ rows: Preview[] }>({ op: "approve_preview", ids });
      setPreview(j.rows);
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
      setPreview(null); setPicked(new Set()); setK((x) => x + 1);
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy("");
    }
  }
  async function doReject() {
    const ok = await confirmDialog({ title: t("Tolak {n} cadangan?", { n: ids.length }), text: t("Tiada perubahan akan dibuat untuk cadangan ini."), confirmText: t("Tolak"), cancelText: t("Batal"), danger: true });
    if (!ok) return;
    setBusy("reject");
    try {
      const j = await post<{ rejected: number }>({ op: "reject", ids });
      toast(t("{n} cadangan ditolak", { n: j.rejected }));
      setPicked(new Set()); setK((x) => x + 1);
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy("");
    }
  }

  const heads: { h: string; tip?: ReactNode }[] = [
    { h: "Nama Peraturan" }, { h: "Akaun Iklan" }, { h: "Skop" }, { h: "Sasaran" }, { h: "Tindakan" },
    {
      h: "Keputusan",
      tip: (
        <>
          <b>{t("Berjaya")}</b>: {t("tindakan dihantar dan TikTok menerimanya.")}<br />
          <b>{t("Gagal")}</b>: {t("TikTok menolak, atau semakan keselamatan kami menghalangnya. Sebabnya ada di Butiran.")}<br />
          <b>{t("Berjaya sebahagian")}</b>: {t("sebahagian sasaran berubah, selebihnya gagal.")}<br />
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
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <select className={sel} value={f.rule} onChange={setv("rule")} aria-label={t("Pilih peraturan")}>
          <option value="">{t("Semua peraturan")}</option>
          {(data?.rules ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <input className={sel} value={f.adv} onChange={setv("adv")} placeholder={t("ID Akaun Iklan")} aria-label={t("Tapis ikut ID Akaun Iklan")} title={t("Tapis ikut ID Akaun Iklan")} inputMode="numeric" />
        <select className={sel} value={f.scope} onChange={(e) => { setF((x) => ({ ...x, scope: e.target.value, action: "" })); setPage(1); }} aria-label={t("Skop")}>
          <option value="">{t("Semua skop")}</option>
          {GMV_RULE_SCOPES.map((s) => <option key={s.key} value={s.key}>{t(s.label)}</option>)}
        </select>
        <select className={sel} value={f.result} onChange={setv("result")} aria-label={t("Status")}>
          <option value="">{t("Semua status")}</option>
          {RULE_RESULTS.map((s) => <option key={s.key} value={s.key}>{t(s.label)}</option>)}
        </select>
        <select className={sel} value={f.action} onChange={setv("action")} aria-label={t("Tindakan")}>
          <option value="">{t("Semua tindakan")}</option>
          {actions.map((a) => <option key={a.code} value={a.code}>{t(a.label)}</option>)}
        </select>
        <input className={sel} value={f.target} onChange={setv("target")} placeholder={t("Cari ikut ID sasaran")} aria-label={t("Cari ikut ID sasaran")} />
        <div className="relative z-20 min-w-0 sm:col-span-2">
          <DateRangeButton from={f.from} to={f.to} clearable placeholder={t("Julat tarikh pelaksanaan")}
            onChange={(a, b) => { setF((x) => ({ ...x, from: a, to: b })); setPage(1); }} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={() => { setF(blank); setPage(1); }}>{t("Set semula")}</button>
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
                    <td className="px-3 py-3">{t(SCOPE_LABEL[r.scope as RuleScope] ?? r.scope)}</td>
                    <td className="max-w-[200px] px-3 py-3"><span className="pv block truncate">{r.object_name || r.object_id}</span><span className="text-xs text-muted-fg">{r.object_id}</span></td>
                    <td className="px-3 py-3 text-xs">{t(ACTION_LABEL[r.action_code] ?? r.action_code)}{r.mode === "dry_run" && <span className="chip ml-1 bg-amber-100 text-amber-900">{t("Ujian")}</span>}</td>
                    <td className="px-3 py-3"><ResultChip r={r.result} /></td>
                    <td className="px-3 py-3 text-xs tabular-nums">
                      {myt(r.executed_at)}
                      {r.data_at && <span className="block text-[11px] text-muted-fg">{t("Data {t}", { t: myt(r.data_at).slice(-5) })}</span>}
                      {r.data_stale && <StaleChip />}
                    </td>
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
              <p className="text-sm font-semibold text-ink">{t("Tiada log tindakan")}</p>
              <p className="max-w-md text-xs text-muted-fg">{t("Log muncul di sini apabila peraturan auto yang hidup menemui sasaran yang memenuhi syarat.")}</p>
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
      {open && <ExecDrawer e={open} onClose={() => setOpen(null)} />}
      {preview && (
        <Dialog title={t("Luluskan {n} cadangan?", { n: preview.filter((p) => !p.error).length })} onClose={() => setPreview(null)} wide
          footer={<>
            <button type="button" className="btn-ghost" onClick={() => setPreview(null)}>{t("Batal")}</button>
            <button type="button" className="btn" disabled={busy === "approve" || !preview.some((p) => !p.error)} onClick={() => void doApprove()}>
              {busy === "approve" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Sahkan & laksana")}
            </button>
          </>}>
          <p className="mb-2 text-xs text-muted-fg">{t("Setiap cadangan dirancang semula ikut keadaan kempen sekarang. Semak perubahan sebelum mengesahkan.")}</p>
          <div className="space-y-2">
            {preview.map((p) => (
              <div key={p.id} className="rounded-xl border border-line p-3">
                <p className="text-sm font-semibold text-ink"><span className="pv">{p.name}</span> · {t(ACTION_LABEL[p.action] ?? p.action)}</p>
                {p.error ? <p className="mt-1 text-sm text-danger">{p.error}</p> : (
                  <div className="mt-2"><BeforeAfter before={p.before ?? {}} after={p.after ?? {}} cur="MYR" /></div>
                )}
                {p.warnings.map((w) => <p key={w} className="mt-1 flex items-start gap-1.5 text-xs text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{w}</p>)}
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

function ExecDrawer({ e, onClose }: { e: Exec; onClose: () => void }) {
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
            {e.campaign_id && e.campaign_id !== e.object_id && row("Kempen", e.campaign_id)}
            {row("Akaun Iklan", e.advertiser_id)}
            {row("Tindakan", t(ACTION_LABEL[e.action_code] ?? e.action_code))}
            {e.branch_idx != null && row("Cabang", e.branch_idx + 1)}
            {row("Mod", e.mode === "dry_run" ? t("Ujian (dry run) — tiada perubahan dihantar ke TikTok") : e.mode === "live" ? t("Sebenar") : t("Tiada perubahan dihantar (cadangan / dilangkau)"))}
            {e.data_at !== undefined && row("Data pada", <>{myt(e.data_at)}{e.data_stale && <StaleChip />}</>)}
            {e.decided_name && row("Diputuskan oleh", <>{e.decided_name} · {myt(e.decided_at)}</>)}
            {e.audit_id && row("ID audit", `#${e.audit_id}`)}
          </div>
          {e.reason && <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-ink"><Info className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{e.reason}</p>}
          {e.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{e.error}</p>}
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
      </div>
    </div>
  );
}

/* ── Sambungan: Cadangan / Auto penuh ──────────────────────────── */

export function RulesModeRow() {
  const t = useT();
  const [d, setD] = useState<{ mode: Mode } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(`${API}?view=mode`, { cache: "no-store" }).then(async (r) => {
      if (!r.ok) { setHidden(true); return; }
      setD(await r.json());
    }).catch(() => setHidden(true));
  }, []);
  if (hidden || !d) return null;
  const auto = d.mode === "auto";
  async function flip(next: boolean) {
    if (next) {
      const ok = await confirmDialog({
        title: t("Hidupkan Auto penuh untuk Peraturan Auto?"),
        text: t("Peraturan yang hidup akan bertindak sendiri (jeda, ubah bajet/ROI, boost) tanpa menunggu kelulusan anda. Setiap tindakan tetap direkod dalam Tugasan & Log. Matikan untuk kembali ke mod Cadangan."),
        confirmText: t("Hidupkan"), cancelText: t("Batal"),
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const j = await post<{ mode: Mode }>({ op: "mode", mode: next ? "auto" : "suggest" });
      setD({ mode: j.mode });
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="flex items-start gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink">
          {t("Peraturan Auto: Auto penuh")}{" "}
          <span className={`chip ml-1 ${auto ? "bg-red-100 text-red-800" : "bg-sky-100 text-sky-800"}`}>{auto ? t("AUTO PENUH") : t("CADANGAN")}</span>
        </p>
        <p className="text-xs text-muted-fg">{auto ? t("Peraturan bertindak sendiri apabila syarat dipenuhi.") : t("Peraturan hanya mencadangkan; anda luluskan di Tugasan & Log.")}</p>
      </div>
      <button type="button" role="switch" aria-checked={auto} aria-label={t("Peraturan Auto: Auto penuh")} disabled={busy} onClick={() => void flip(!auto)}
        className={`relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${auto ? "bg-primary" : "bg-slate-300"}`}>
        {busy ? <Loader2 className="absolute left-3.5 top-1.5 h-4 w-4 animate-spin text-white" aria-hidden="true" />
          : <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${auto ? "left-[22px]" : "left-0.5"}`} />}
      </button>
    </li>
  );
}

/* ── Bell ───────────────────────────────────────────────────────── */

type Notif = { id: number; kind: string; title: string; body: string | null; link: string | null; created_at: string; read: boolean };

export function NotifBell() {
  const t = useT();
  const router = useRouter();
  const [d, setD] = useState<{ unread: number; items: Notif[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/notifications", { cache: "no-store" });
      if (r.status === 403) { setHidden(true); return; }
      if (r.ok) setD(await r.json());
    } catch { /* offline: keep the last list */ }
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 120_000);
    return () => clearInterval(id);
  }, [load]);
  if (hidden) return null;
  async function markRead(ids?: number[]) {
    await fetch("/api/brand/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "read", ids }) }).catch(() => null);
    void load();
  }
  const n = d?.unread ?? 0;
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((x) => !x)} aria-label={t("Notifikasi")} aria-expanded={open}
        className="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-line bg-white/70 text-muted-fg hover:text-ink">
        <Bell className="h-4 w-4" aria-hidden="true" />
        {n > 0 && <span className="absolute -right-1 -top-1 min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-[18px] text-white">{n > 99 ? "99+" : n}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
          <div className="absolute right-0 z-50 mt-2 w-[min(92vw,360px)] overflow-hidden rounded-2xl border border-line bg-white shadow-2xl max-sm:fixed max-sm:inset-x-2 max-sm:top-14 max-sm:mt-0 max-sm:w-auto" role="dialog" aria-label={t("Notifikasi")}>
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <p className="flex-1 text-sm font-bold text-ink">{t("Notifikasi")}</p>
              {n > 0 && <button type="button" className="text-xs font-semibold text-primary hover:underline" onClick={() => void markRead()}>{t("Tanda semua dibaca")}</button>}
            </div>
            <ul className="max-h-[60vh] divide-y divide-line/60 overflow-y-auto">
              {(d?.items ?? []).map((x) => (
                <li key={x.id}>
                  <button type="button" className={`block w-full px-3 py-2 text-left text-sm hover:bg-slate-50 ${x.read ? "text-muted-fg" : "font-semibold text-ink"}`}
                    onClick={() => { void markRead([x.id]); setOpen(false); if (x.link) router.push(x.link); }}>
                    {x.title}
                    {x.body && <span className="block text-xs font-normal text-muted-fg">{x.body}</span>}
                    <span className="block text-[11px] font-normal text-muted-fg">{myt(x.created_at)}</span>
                  </button>
                </li>
              ))}
              {!(d?.items ?? []).length && <li className="px-3 py-8 text-center text-xs text-muted-fg">{t("Tiada notifikasi")}</li>}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
