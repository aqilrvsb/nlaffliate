"use client";

import { useEffect, useState } from "react";
import { AlertOctagon, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, CircleHelp, ClipboardList, Copy, ShoppingBag, Store, Target, TrendingUp, Wallet, AlertTriangle } from "lucide-react";
import { fmtNum, fmtRM } from "@/lib/format";
import { confirmDialog, toast } from "@/lib/swal";
import { useT } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { DailySummary, Issue, Pillar, Rag } from "@/lib/dailySummary";
import { ErrorBox, Kpi, Loading, Note, dayLabel, fmtRoas, useBrandName, useJson, useRange } from "./kit";
import { SEV } from "./tabsInsight";
import { KPIS } from "@/lib/summaryKpis";
import type { SummaryAi } from "@/lib/summaryAi";
import { AffiliateCommitment, AiPanel, FinancePart, KpiEditor, ProfitCard, PromoPart, RatesPart, saveKpis } from "./summaryParts";

/**
 * Summary: the brand on NL Team's 11 pillars (P0–P10) for one date range — scorecard, detail per pillar, then what to do
 * first. Data and rules: lib/dailySummary.ts. A pillar we only see part of is never shown green.
 */

const pct = (c: { cur: number; prev: number } | null) => (c && c.prev > 0 ? ((c.cur - c.prev) / c.prev) * 100 : null);

const RAG: Record<Rag, { label: string; Icon: any; chip: string; mark: string }> = {
  red: { label: "Merah", Icon: AlertOctagon, chip: "bg-red-100 text-red-800", mark: "🔴" },
  amber: { label: "Kuning", Icon: AlertTriangle, chip: "bg-amber-100 text-amber-900", mark: "🟠" },
  green: { label: "Hijau", Icon: CheckCircle2, chip: "bg-emerald-100 text-emerald-800", mark: "🟢" },
  part: { label: "Separa", Icon: CircleDashed, chip: "bg-sky-100 text-sky-800", mark: "⚪" },
  none: { label: "Tiada data", Icon: CircleHelp, chip: "bg-slate-100 text-slate-700", mark: "⚪" },
};

/** The client report as plain WhatsApp text. */
function reportText(d: DailySummary, brand: string, t: TFn, ai: SummaryAi | null) {
  const { from, to } = d.range, p = pct(d.cmp.gmv), k = d.kpi;
  const L = [`*SUMMARY ${brand.toUpperCase()}*`, from === to ? dayLabel(from) : `${dayLabel(from)} - ${dayLabel(to)}`, ""];
  if (d.has_shop) L.push(`GMV : ${fmtRM(k.gmv)}${p != null ? ` (${p >= 0 ? "+" : ""}${p.toFixed(0)}%)` : ""}`, `Order : ${fmtNum(k.orders)}`);
  if (k.spend > 0) L.push(t("Spend iklan : {v}", { v: fmtRM(k.spend) }), `ROI GMV Max : ${fmtRoas(k.roi)}`);
  L.push("", "*PILLAR*", ...d.pillars.map((x) => `${RAG[x.rag].mark} ${x.code} ${x.name} : ${x.main}`));
  const act = d.issues.filter((i) => i.sev !== "peluang").slice(0, 5);
  // The AI's words go to the client only when every number in them was found in the data.
  if (ai && !ai.asing.length) L.push("", `*${t("Rumusan")}*`, ai.rumusan, "", `*${t("Buat dulu")}*`, ...ai.buat_dahulu.map((x, n) => `${n + 1}. ${x}`));
  else if (act.length) L.push("", `*${t("Keutamaan")}*`, ...act.map((i, n) => `${n + 1}. ${i.title}\n${i.action}`));
  return L.join("\n");
}

function PillarRow({ p, d, goTab, reload }: { p: Pillar; d: DailySummary; goTab: (k: string) => void; reload: () => void }) {
  const { from, to } = d.range;
  const t = useT();
  const [open, setOpen] = useState(false);
  const v = RAG[p.rag];
  const mine = d.issues.filter((i) => i.area === p.code && i.sev !== "peluang");
  return (
    <li className="border-b border-black/5 last:border-0">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="grid w-full cursor-pointer grid-cols-[1fr_auto_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-white/60 md:grid-cols-[15rem_10rem_1fr_auto]">
        <span className="font-bold text-ink"><span className="mr-2 inline-block w-8 tabular-nums text-muted-fg">{p.code}</span>{p.name}</span>
        <span><span className={`chip ${v.chip}`}><v.Icon className="h-3 w-3" aria-hidden="true" />{t(v.label)}</span>{!p.set && p.rag !== "none" && <span className="ml-1 text-[11px] text-muted-fg">{t("sementara")}</span>}</span>
        <ChevronDown className={`h-4 w-4 text-muted-fg transition md:order-last ${open ? "rotate-180" : ""}`} aria-hidden="true" />
        <span className="col-span-3 min-w-0 break-words text-sm text-muted-fg md:col-span-1">{p.main}{mine.length > 1 && <b className="text-ink"> {t("+{n} lagi", { n: mine.length - 1 })}</b>}</span>
      </button>
      {open && (
        <div className="space-y-3 px-4 pb-4 text-sm md:pl-14">
          {p.rows.length > 0 && (
            <dl className="max-w-2xl">
              {p.rows.map(([k, val], i) => (
                <div key={i} className="flex items-baseline justify-between gap-3 border-b border-black/5 py-1.5 last:border-0">
                  <dt className="min-w-0 truncate text-muted-fg" title={k}>{k}</dt><dd className="shrink-0 text-right font-bold tabular-nums text-ink">{val}</dd>
                </div>
              ))}
            </dl>
          )}
          {mine.map((i, n) => (
            <div key={n}>
              <p className="break-words"><b className="text-ink">{t("Masalah:")}</b> <span className="text-ink">{i.title}.</span> <span className="text-muted-fg">{i.detail}</span></p>
              <p className="break-words"><b className="text-ink">{t("Tindakan:")}</b> {i.action}</p>
            </div>
          ))}
          <KpiEditor p={p} reload={reload} />
          {d.has_shop && (p.code === "P2" || p.code === "P3") && <RatesPart from={from} to={to} show="content" />}
          {d.has_shop && p.code === "P0" && <FinancePart from={from} to={to} />}
          {d.has_shop && p.code === "P7" && <PromoPart from={from} to={to} />}
          {d.has_shop && p.code === "P7" && <RatesPart from={from} to={to} show="discount" />}
          {d.has_shop && p.code === "P5" && <AffiliateCommitment from={from} to={to} reload={reload} />}
          {p.missing && <p className="text-muted-fg">{p.missing}</p>}
          {p.code !== "P8" && <button onClick={() => goTab(p.tab)} className="inline-flex cursor-pointer items-center text-xs font-bold text-primary hover:underline">{t("Lihat data penuh")}<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /></button>}
        </div>
      )}
    </li>
  );
}

function IssueItem({ i, goTab }: { i: Issue; goTab: (k: string) => void }) {
  const t = useT();
  const v = SEV[i.sev];
  return (
    <li className={`glass min-w-0 rounded-2xl border-l-4 p-4 ${v.bar}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`chip ${v.chip}`}><v.Icon className="h-3 w-3" aria-hidden="true" />{t(v.label)}</span>
        {i.area !== "GMV" && <span className="text-xs font-bold text-muted-fg">{i.area}</span>}
        {i.tab !== "summary" && <button onClick={() => goTab(i.tab)} className="ml-auto inline-flex cursor-pointer items-center text-xs font-bold text-primary hover:underline">
          {t("Lihat")}<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>}
      </div>
      <p className="mt-1 break-words font-extrabold text-ink">{i.title}</p>
      <p className="break-words text-sm text-muted-fg">{i.detail}</p>
      <p className="mt-1 break-words text-sm text-ink"><b>{t("Cadangan:")}</b> {i.action}</p>
    </li>
  );
}

export function DailySummaryTab({ goTab: goTab0 }: { goTab: (k: string) => void }) {
  // The margin form lives on the Profile page, not in a tab.
  const goTab = (k: string) => (k === "profile" ? window.location.assign("/profile#margin") : goTab0(k));
  const t = useT();
  const brand = useBrandName();
  const { from, to } = useRange();
  const { data: d, loading, error, reload } = useJson<DailySummary>(`/api/brand/summary?from=${from}&to=${to}`);
  const ai = useJson<{ ai: { result: SummaryAi; at: string } | null }>(`/api/brand/summary/ai?from=${from}&to=${to}`);
  const [all, setAll] = useState(false);
  // Shop health and stock are read from TikTok at most every 3 h; the summary is loaded again only when that gave a new reading.
  const shop = !!d?.has_shop;
  useEffect(() => {
    if (!shop) return;
    let off = false;
    fetch(`/api/brand/summary/extra?part=health&from=${from}&to=${to}`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (!off && j?.changed) reload(); }).catch(() => {});
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shop]);
  if (loading && !d) return <Loading />;
  if (error && !d) return <ErrorBox text={error} retry={reload} />;
  if (!d) return <Loading />;

  const k = d.kpi, act = d.issues.filter((i) => i.sev !== "peluang"), good = d.issues.filter((i) => i.sev === "peluang");
  const shown = all ? act : act.slice(0, 5);
  const delta = (c: { cur: number; prev: number } | null) => (c ? { cur: c.cur, prev: c.prev } : {});
  const count = (r: Rag) => d.pillars.filter((p) => p.rag === r).length;
  const copy = async () => {
    try { await navigator.clipboard.writeText(reportText(d, brand, t, ai.data?.ai?.result ?? null)); toast(t("Report disalin.")); }
    catch { toast(t("Gagal menyalin."), "error"); }
  };

  const usePlaybook = async () => {
    const list = KPIS.filter((k) => k.suggest != null);
    if (!(await confirmDialog({ title: t("Guna angka playbook NL Team?"), text: t("{n} target akan diisi, contohnya balasan chat 85% dan video sendiri 5% GMV. Boleh ubah bila-bila masa.", { n: list.length }), confirmText: t("Ya, isi") }))) return;
    try { await saveKpis({ targets: Object.fromEntries(list.map((k) => [k.code, k.suggest!])) }, t("Gagal menyimpan.")); toast(t("Disimpan.")); reload(); }
    catch (e: any) { toast(String(e?.message ?? e), "error"); }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-fg">
          {d.updated && t("Data kedai dikemas kini {d}", { d: d.updated })}
          {d.cmp_note && <> · {t("Perbandingan: {n}", { n: d.cmp_note })}</>}
        </p>
        <button onClick={copy} className="btn-ghost inline-flex items-center gap-1.5 text-sm"><Copy className="h-4 w-4" aria-hidden="true" />{t("Salin report")}</button>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi Icon={ShoppingBag} label={t("GMV kedai")} value={d.has_shop ? fmtRM(k.gmv) : "—"} {...delta(d.cmp.gmv)} />
        <Kpi Icon={Store} label="Orders" value={d.has_shop ? fmtNum(k.orders) : "—"} {...delta(d.cmp.orders)} />
        <Kpi Icon={Wallet} label={t("Spend iklan")} value={d.connected.ads || k.spend > 0 ? fmtRM(k.spend) : "—"} />
        <Kpi Icon={TrendingUp} label="ROI GMV Max" value={k.roi == null ? "—" : fmtRoas(k.roi)}
          sub={k.break_even ? t("Pulang modal anggaran {v}", { v: k.break_even.toFixed(2) }) : undefined} />
      </div>

      {d.has_shop && k.live_pct != null && (
        <p className="text-sm text-ink">{t("Punca jualan: LIVE {a}%, video {b}%, product card {c}%.", { a: k.live_pct.toFixed(0), b: (k.video_pct ?? 0).toFixed(0), c: (k.card_pct ?? 0).toFixed(0) })}</p>
      )}

      {d.has_shop && <ProfitCard pnl={d.pnl} />}

      <AiPanel key={`${from}_${to}`} from={from} to={to} brand={brand} disabled={!d.has_shop} ai={ai.data?.ai ?? null} onDone={ai.reload} />

      <section className="glass overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center gap-2 border-b border-black/5 px-4 py-3">
          <ClipboardList className="h-4 w-4 text-primary" aria-hidden="true" /><h2 className="font-extrabold text-ink">{t("Scorecard pillar")}</h2>
          <span className="ml-auto flex flex-wrap gap-1">{(Object.keys(RAG) as Rag[]).filter((r) => count(r) > 0).map((r) => { const v = RAG[r]; return <span key={r} className={`chip ${v.chip}`}><v.Icon className="h-3 w-3" aria-hidden="true" />{t(v.label)} {count(r)}</span>; })}</span>
        </div>
        {d.pillars.every((p) => p.kpis.every((k) => k.target == null)) && (
          <div className="flex flex-wrap items-center gap-3 border-b border-black/5 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            <Target className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1">{t("Target KPI belum diisi, jadi warna masih sementara. Buka setiap pillar untuk isi target, atau mula dengan angka playbook NL Team.")}</span>
            <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={usePlaybook}>{t("Guna angka playbook")}</button>
          </div>
        )}
        <ul>{d.pillars.map((p) => <PillarRow key={p.code} p={p} d={d} goTab={goTab} reload={reload} />)}</ul>
      </section>

      <section className="space-y-2">
        <h2 className="flex items-center gap-2 font-extrabold text-ink"><AlertOctagon className="h-4 w-4 text-red-600" aria-hidden="true" />{t("Keutamaan")} ({act.length})</h2>
        {act.length === 0
          ? <div className="glass rounded-2xl p-6 text-center text-sm text-muted-fg">{t("Tiada isu dikesan dalam data yang boleh disemak.")}</div>
          : <ul className="space-y-2">{shown.map((i, n) => <IssueItem key={n} i={i} goTab={goTab} />)}</ul>}
        {act.length > 5 && <button className="btn-ghost text-sm" onClick={() => setAll(!all)}>{all ? t("Tunjuk kurang") : t("Tunjuk semua ({n})", { n: act.length })}</button>}
        {good.length > 0 && <ul className="space-y-2">{good.map((i, n) => <IssueItem key={n} i={i} goTab={goTab} />)}</ul>}
      </section>

      <Note>{t("Bila target diisi: Hijau = capai 90% ke atas, Kuning = 60% hingga 89%, Merah = bawah 60%. KPI yang paling lemah menentukan warna pillar. Violation aktif, produk laris yang tak aktif, jualan kedai terputus sambungan dan iklan bawah pulang modal terus Merah. Sebelum target diisi, warna ikut tanda amaran playbook dan ditanda sementara. Separa = sebahagian sahaja boleh disemak. Hari ini belum habis, jadi perbandingan guna hari penuh sahaja.")}</Note>
    </div>
  );
}
