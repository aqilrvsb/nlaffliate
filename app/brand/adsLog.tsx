"use client";

/**
 * IKLAN → Iklan TTAM → Log Aktiviti (AdRate /ads/task-log): Pelaksanaan Peraturan / Tugasan Salin / Tugasan Cipta
 * (?sub=rules|copy|create), plus our bulk edits (Tugasan Pukal) and the change history.
 *
 * Tasks come from ads_batch_jobs (platform smart_plus): Salin Iklan = kind copy, Cipta Iklan / Batch Cipta = kind create,
 * the campaign list's bulk bar = kind bulk (+ undo). "Laras & cipta semula" opens Cipta Iklan / Batch Cipta with the
 * task's form (nothing is sent until the user confirms there again).
 */
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CirclePlus, Copy, History, Layers, Loader2, RefreshCw, RotateCcw, Zap } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { toast } from "@/lib/swal";
import { ErrorBox, Loading, useJson } from "./kit";
import { HistorySection } from "./tabsAds";
import { Chip, DryRunChip, Empty, JobDrawer, JOB_STATUS, jobKind, useJobParam, type Job, type JobDetail, type JobStatus } from "./iklan";
import { RECREATE_KEY, type Recreate } from "./adsCreatePage";
import type { BatchOvDraft } from "./adsBatchCreate";
import { TtRuleExecPanel } from "./ttRules";

type Sub = "rules" | "copy" | "create" | "bulk" | "history";
const SUBS: { key: Sub; label: string; icon: typeof Zap }[] = [
  { key: "rules", label: "Pelaksanaan Peraturan", icon: Zap },
  { key: "copy", label: "Tugasan Salin", icon: Copy },
  { key: "create", label: "Tugasan Cipta", icon: CirclePlus },
  { key: "bulk", label: "Tugasan Pukal", icon: Layers },
  { key: "history", label: "Sejarah perubahan", icon: History },
];

type LogJob = Omit<Job, "config"> & {
  summary?: { copies: number; accounts: number } | null;
  config?: {
    ads_copy?: boolean; mode?: "quick" | "custom" | "adgroup"; source?: { advertiser_id: string; name: string }; source_name?: string; new_name?: string;
    batch_create?: boolean; wizard?: boolean; advertiser_id?: string; accounts?: { advertiser_id: string; name: string; copies: number }[];
  } | null;
};
const COPY_MODE: Record<string, string> = { quick: "Salin Pantas", custom: "Salin Tersuai", adgroup: "Salin Ad Group" };
const ALL_STATUS: JobStatus[] = ["pending", "processing", "completed", "partial", "failed", "cancelled"];

export function AdsLogTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const raw = params.get("sub");
  const sub: Sub = SUBS.some((s) => s.key === raw) ? (raw as Sub) : "rules";
  const [reloadKey, setReloadKey] = useState(0);
  const setSub = (s: Sub) => {
    const q = new URLSearchParams(params.toString());
    if (s === "rules") q.delete("sub"); else q.set("sub", s);
    router.replace(`/brand?${q.toString()}`, { scroll: false });
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-muted-fg">{t("Rekod pelaksanaan peraturan auto, tugasan salin dan tugasan cipta iklan TTAM.")}</p>
        <button type="button" className="btn-ghost" onClick={() => setReloadKey((k) => k + 1)}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />{t("Muat semula")}
        </button>
      </div>
      <div role="tablist" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
        {SUBS.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" role="tab" aria-selected={sub === key} onClick={() => setSub(key)}
            className={`flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors duration-200 ${
              sub === key ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
            <Icon className="h-4 w-4" aria-hidden="true" />{t(label)}
          </button>
        ))}
      </div>
      {sub === "rules" && <TtRuleExecPanel reloadKey={reloadKey} goTab={goTab} />}
      {(sub === "copy" || sub === "create" || sub === "bulk") && <TaskPanel key={sub} list={sub} reloadKey={reloadKey} goTab={goTab} />}
      {sub === "history" && <HistorySection inline reloadKey={reloadKey} platform="smart_plus" />}
    </div>
  );
}

/* ── Tugasan Salin / Cipta / Pukal ─────────────────────────────── */

const stripTag = (s: unknown) => (typeof s === "string" ? s.replace(/-\d+$/, "") : s);

function TaskPanel({ list, reloadKey, goTab }: { list: "copy" | "create" | "bulk"; reloadKey: number; goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<{ jobs: LogJob[] }>(`/api/brand/ads/tasks?platform=smart_plus&list=${list}&k=${reloadKey}`);
  const [status, setStatus] = useState("");
  const [who, setWho] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const dropJob = useJobParam(setOpen);
  const [busy, setBusy] = useState<number | null>(null);
  const running = !!data?.jobs.some((j) => j.status === "pending" || j.status === "processing");
  useEffect(() => {
    if (!running) return;
    const id = setInterval(reload, 5000);
    return () => clearInterval(id);
  }, [running, reload]);

  /** "Laras & cipta semula": the task's form (the primary account's, without the "-1" copy tag) into Cipta Iklan / Batch Cipta. */
  async function recreate(j: LogJob) {
    setBusy(j.id);
    try {
      const r = await fetch(`/api/brand/ads/tasks?job=${j.id}`);
      const d = (await r.json().catch(() => ({}))) as Partial<JobDetail> & { error?: string };
      if (!r.ok || !d.job) throw new Error(d.error || t("Tugasan tidak dijumpai."));
      const c = (d.job.config ?? {}) as Record<string, any>;
      const batch = !!c.batch_create;
      const adv = String(c.advertiser_id ?? "");
      const values: any[] = Array.isArray(c.values) ? c.values : [];
      // Batch: the confirmed form before per-copy changes (older tasks: the primary account's first copy).
      const base = batch && c.base && typeof c.base === "object" ? c.base : null;
      let value = batch ? base ?? values.find((x) => x?.advertiser_id === adv) ?? values[0] : c.value;
      if (!value?.campaign || !value?.adgroup || !value?.creative) throw new Error(t("Tugasan ini tiada borang untuk dicipta semula."));
      const accounts: { advertiser_id: string; copies: number; ov?: BatchOvDraft }[] = Array.isArray(c.accounts) ? c.accounts : [];
      if (batch && !base && (accounts.find((a) => a.advertiser_id === adv)?.copies ?? 1) > 1) {
        value = JSON.parse(JSON.stringify(value));
        value.campaign.name = stripTag(value.campaign.name);
        value.adgroup.name = stripTag(value.adgroup.name);
        if (value.creative.ad_name) value.creative.ad_name = stripTag(value.creative.ad_name);
      }
      const out: Recreate = {
        job: j.id, adv, batch, value, accounts: batch ? accounts : null, distribute: c.distribute === "all" ? "all" : !!c.distribute,
        keep: String(value.advertiser_id ?? "") === adv,
      };
      sessionStorage.setItem(RECREATE_KEY, JSON.stringify(out));
      goTab(batch ? "ads-batch" : "ads-create");
    } catch (e: any) {
      toast(tx(String(e?.message || e)), "error");
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  const jobs = data?.jobs ?? [];
  const operators = [...new Set(jobs.map((j) => j.actor_name).filter((x): x is string => !!x))].sort();
  const rows = jobs.filter((j) => (!status || j.status === status) && (!who || j.actor_name === who));
  const sel = "input min-h-[40px] w-full min-w-0 !py-1.5 text-sm sm:w-56";
  const heads = list === "copy"
    ? ["ID Tugasan", "Jenis", "Kempen sumber", "Salinan", "Kemajuan", "Operator", "Dicipta", "Status", "Tindakan"]
    : list === "create"
      ? ["ID Tugasan", "Jenis", "Nama", "Salinan", "Kemajuan", "Operator", "Dicipta", "Status", "Tindakan"]
      : ["ID Tugasan", "Jenis", "Kemajuan", "Operator", "Dicipta", "Status", "Tindakan"];
  const progress = (j: LogJob) => t("{d} siap · {f} gagal · {n} jumlah", { d: j.done, f: j.failed, n: j.total });
  const copies = (j: LogJob) => j.summary ? t("{n} salinan · {a} akaun", { n: j.summary.copies, a: j.summary.accounts }) : "—";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={sel} value={status} onChange={(e) => setStatus(e.target.value)} aria-label={t("Status")}>
          <option value="">{t("Semua status")}</option>
          {ALL_STATUS.map((s) => <option key={s} value={s}>{t(JOB_STATUS[s][0])}</option>)}
        </select>
        <select className={sel} value={who} onChange={(e) => setWho(e.target.value)} aria-label={t("Operator")}>
          <option value="">{t("Semua operator")}</option>
          {operators.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {(status || who) && <button type="button" className="btn-ghost" onClick={() => { setStatus(""); setWho(""); }}>{t("Set semula")}</button>}
      </div>
      {!rows.length ? (
        <div className="glass rounded-2xl">
          <Empty icon={list === "copy" ? Copy : list === "create" ? CirclePlus : Layers} text={t("Tiada rekod tugasan")}
            sub={jobs.length ? t("Tiada tugasan yang sepadan dengan penapis.") : list === "copy"
              ? t("Tugasan dari Salin Iklan muncul di sini.") : list === "create"
                ? t("Tugasan dari Cipta Iklan dan Batch Cipta muncul di sini.") : t("Edit pukal dari senarai kempen muncul di sini.")} />
        </div>
      ) : (
        <div className="glass overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
              <tr>{heads.map((h) => <th key={h} className="px-3 py-3">{t(h)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((j) => {
                const c = j.config ?? {};
                const canAgain = list === "create" && (!!c.batch_create || !!c.wizard);
                return (
                  <tr key={j.id} className="align-top">
                    <td className="px-3 py-2.5 font-mono text-xs">#{j.id}</td>
                    <td className="px-3 py-2.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        {list === "copy" ? t(COPY_MODE[c.mode ?? ""] ?? "Salin Iklan")
                          : list === "create" ? (c.batch_create ? t("Batch · Tugasan #{n}", { n: j.id }) : c.wizard ? t("Cipta Iklan") : t(jobKind(j as Job)))
                            : t(jobKind(j as Job))}
                        <DryRunChip mode={j.mode} />
                      </span>
                      {list === "bulk" && j.title && <span className="pv block text-xs text-muted-fg">{tx(j.title)}</span>}
                    </td>
                    {list === "copy" && (
                      <td className="pv max-w-[240px] px-3 py-2.5">
                        <span className="block [overflow-wrap:anywhere]">{c.source_name || j.first_object_name || "—"}</span>
                        {c.source?.name && <span className="block text-xs text-muted-fg">{c.source.name}</span>}
                      </td>
                    )}
                    {list === "create" && <td className="pv max-w-[240px] px-3 py-2.5 [overflow-wrap:anywhere]">{j.title ? tx(j.title) : "—"}</td>}
                    {list !== "bulk" && <td className="whitespace-nowrap px-3 py-2.5 text-xs">{list === "create" && !j.summary ? t("1 salinan · 1 akaun") : copies(j)}</td>}
                    <td className="px-3 py-2.5 text-xs tabular-nums">{progress(j)}</td>
                    <td className="pv px-3 py-2.5 text-xs">{j.actor_name || "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-xs">{j.created_at}</td>
                    <td className="px-3 py-2.5"><Chip m={JOB_STATUS} s={j.status} /></td>
                    <td className="px-3 py-2.5">
                      <span className="flex flex-wrap gap-1">
                        <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setOpen(j.id)}>{t("Lihat")}</button>
                        {canAgain && (
                          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" disabled={busy != null} onClick={() => void recreate(j)}>
                            {busy === j.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                            {t("Laras & cipta semula")}
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open != null && <JobDrawer id={open} onClose={() => { setOpen(null); dropJob(); reload(); }} onOpen={setOpen} />}
    </div>
  );
}
