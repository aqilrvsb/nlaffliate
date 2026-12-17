"use client";

/**
 * IKLAN pages built like AdRate's Ads / GMV Max / Assets menus (layout and fields only; our own
 * wording and design). This file: the scope cascade (ScopeBar), the "next phase" placeholder and
 * Tasks & Logs. Every write still goes through lib/adsWrite.ts.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Search, RefreshCw, Zap, Layers, Copy, History, Inbox, Package, X, Hourglass, ArrowRight, CalendarRange,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { Loading, ErrorBox, addDays, todayMY, useJson } from "./kit";
import { BeforeAfter, HistorySection } from "./tabsAds";
import { GMV_RULE_ACTIONS, GMV_RULE_SCOPES, RULE_RESULTS } from "@/lib/gmvRuleActions";

/* ── Scope cascade: Authorization → Ad Account → Store → date → Search ── */

export type ScopeStore = { id: string; name: string | null; eligible: boolean };
export type ScopeAccount = { id: string; name: string | null; currency: string; timezone: string; stores: ScopeStore[] };
type ScopeResp = {
  bid: number;
  auths: { id: string; demo: boolean; connected: string | null; checked: string | null }[];
  accounts: ScopeAccount[];
};
export type IklanScope = { adv: string; store: string | null; from: string; to: string; account: ScopeAccount };

const scopeKey = (bid: number) => `nl.iklan.scope.${bid}`;
export const acctLabel = (a: { id: string; name: string | null }) => (a.name ? `${a.name} (${a.id})` : a.id);

/**
 * The scope bar at the top of every IKLAN page. Data loads only after Search (as in AdRate).
 * stores: "linked" = every shop linked to the account (campaign pages); "eligible" = only shops where
 * a new GMV Max campaign can be created (create pages); "none" = no store select (Ads pages).
 * The last account + store is remembered per brand (localStorage nl.iklan.scope.<brandUserId>).
 */
export function ScopeBar({ stores = "linked", dates = true, busy = false, onSearch, goTab }: {
  stores?: "linked" | "eligible" | "none"; dates?: boolean; busy?: boolean;
  onSearch: (s: IklanScope) => void; goTab?: (k: string) => void;
}) {
  const t = useT();
  const { data, loading, error, reload } = useJson<ScopeResp>("/api/brand/ads/scope");
  const [auth, setAuth] = useState("");
  const [adv, setAdv] = useState("");
  const [store, setStore] = useState("");
  const [from, setFrom] = useState(() => addDays(todayMY(), -6));
  const [to, setTo] = useState(() => todayMY());

  // Prefill: the only authorization; the remembered account + store (if still picked in Sambungan).
  useEffect(() => {
    if (!data) return;
    if (data.auths.length === 1) setAuth(data.auths[0].id);
    let saved: { adv?: string; store?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(scopeKey(data.bid)) || "{}") || {}; } catch { /* private mode */ }
    const acct = data.accounts.find((a) => a.id === saved.adv) ?? (data.accounts.length === 1 ? data.accounts[0] : undefined);
    if (acct) {
      setAdv(acct.id);
      const list = acct.stores.filter((s) => stores !== "eligible" || s.eligible);
      const st = list.find((s) => s.id === saved.store) ?? (list.length === 1 ? list[0] : undefined);
      setStore(st?.id ?? "");
    }
  }, [data, stores]);

  const account = data?.accounts.find((a) => a.id === adv);
  const storeList = useMemo(
    () => (account?.stores ?? []).filter((s) => stores !== "eligible" || s.eligible),
    [account, stores]
  );
  const ready = !!auth && !!account && (stores === "none" || !!storeList.find((s) => s.id === store)) && (!dates || (!!from && !!to && from <= to));

  function search() {
    if (!ready || !account || !data) return;
    try { localStorage.setItem(scopeKey(data.bid), JSON.stringify({ adv, store: store || undefined })); } catch { /* private mode */ }
    onSearch({ adv, store: stores === "none" ? null : store, from, to, account });
  }

  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  if (!data) return null;
  if (!data.auths.length) {
    return (
      <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm">
        <p className="flex-1 text-ink">{t("Sambungkan TikTok For Business dahulu di tab Sambungan.")}</p>
        {goTab && <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>}
      </div>
    );
  }

  const sel = "input min-h-[40px] w-full !py-1.5 text-sm sm:!w-56";
  return (
    <div className="glass relative z-10 rounded-2xl p-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={sel} value={auth} onChange={(e) => setAuth(e.target.value)} aria-label={t("Kebenaran TikTok")}>
          {data.auths.length > 1 && <option value="">{t("Pilih kebenaran")}</option>}
          {data.auths.map((a) => (
            <option key={a.id} value={a.id}>
              {a.demo ? t("TikTok For Business (demo)") : t("TikTok For Business · disambung {d}", { d: a.connected ?? "—" })}
            </option>
          ))}
        </select>
        <select className={`${sel} pv`} value={adv} aria-label={t("Akaun Iklan")}
          onChange={(e) => {
            const a = data.accounts.find((x) => x.id === e.target.value);
            setAdv(e.target.value);
            const list = (a?.stores ?? []).filter((s) => stores !== "eligible" || s.eligible);
            setStore(list.length === 1 ? list[0].id : "");
          }}>
          <option value="">{data.accounts.length ? t("Pilih akaun iklan") : t("Tiada akaun iklan dipilih")}</option>
          {data.accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
        </select>
        {stores !== "none" && (
          <select className={`${sel} pv`} value={store} onChange={(e) => setStore(e.target.value)} aria-label={t("Kedai")}
            disabled={!account || !storeList.length}>
            <option value="">
              {!account ? t("Pilih akaun dahulu") : !storeList.length
                ? (stores === "eligible" ? t("Tiada kedai tersedia untuk akaun ini") : t("Tiada kedai tersedia"))
                : t("Pilih kedai")}
            </option>
            {storeList.map((s) => <option key={s.id} value={s.id}>{s.name || s.id}</option>)}
          </select>
        )}
        {dates && (
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <CalendarRange className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={from} max={to}
              onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label={t("Dari tarikh")} />
            <span className="text-xs text-muted-fg">–</span>
            <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={to} min={from}
              onChange={(e) => e.target.value && setTo(e.target.value)} aria-label={t("Hingga tarikh")} />
          </span>
        )}
        <button type="button" className="btn min-h-[40px]" onClick={search} disabled={!ready || busy}>
          <Search className="h-4 w-4" aria-hidden="true" />{t("Cari")}
        </button>
      </div>
      {stores === "eligible" && <p className="mt-2 text-xs text-muted-fg">{t("Hanya kedai yang layak GMV Max ditunjukkan.")}</p>}
      {!data.accounts.length && (
        <p className="mt-2 text-xs text-muted-fg">
          {t("Pilih akaun iklan di tab Sambungan dahulu.")}
          {goTab && <button type="button" className="ml-1 font-semibold text-primary underline" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button>}
        </p>
      )}
    </div>
  );
}

/** "Select authorization, ad account, store, then click Search" — the empty state before Search. */
export function ScopeEmpty({ stores = true }: { stores?: boolean }) {
  const t = useT();
  return (
    <div className="glass flex flex-col items-center justify-center gap-3 rounded-2xl px-4 py-16 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
        <Search className="h-6 w-6 text-primary" aria-hidden="true" />
      </span>
      <p className="text-sm text-ink">
        {stores ? t("Pilih kebenaran, akaun iklan dan kedai, kemudian klik Cari") : t("Pilih kebenaran dan akaun iklan, kemudian klik Cari")}
      </p>
    </div>
  );
}

/* ── Pages of a later phase ─────────────────────────────────────── */

const NEXT: Record<string, { phase: string; text: string; alt?: { label: string; tab: string } }> = {
  "gmv-reports": { phase: "P1", text: "Laporan harian ikut kedai: pilih beberapa kedai, lihat trend dan pecahan setiap kempen.", alt: { label: "Buka Sales · Product Campaign", tab: "sales-product-campaign" } },
  "gmv-create": { phase: "P1", text: "Cipta satu kempen GMV Max (Produk atau LIVE) dengan semua tetapan dalam satu halaman.", alt: { label: "Buat masa ini: GMV Max → Kempen → Cipta kempen", tab: "run-gmv" } },
  "gmv-batch": { phase: "P1", text: "Cipta banyak kempen GMV Max sekali gus: satu pelan bagi setiap produk, dengan bajet dan ROI sendiri." },
  "gmv-rules": { phase: "P2", text: "Peraturan automatik untuk kempen, produk, kreatif dan bilik LIVE GMV Max." },
  "ads-create": { phase: "P3", text: "Wizard cipta iklan TTAM: kempen, kumpulan iklan dan kreatif." },
  "ads-batch": { phase: "P3", text: "Cipta banyak iklan TTAM sekali gus." },
  "ads-copy": { phase: "P3", text: "Salin kempen, kumpulan iklan atau iklan TTAM ke akaun iklan lain." },
  "ads-rules": { phase: "P3", text: "Peraturan automatik untuk kempen, kumpulan iklan dan iklan TTAM." },
  "ads-log": { phase: "P3", text: "Log pelaksanaan peraturan, tugasan salin dan tugasan cipta TTAM." },
  "ads-templates": { phase: "P3", text: "Simpan tetapan iklan sebagai templat untuk diguna semula." },
  "ads-labels": { phase: "P3", text: "Label untuk mengumpul akaun iklan dan kempen." },
  "asset-videos": { phase: "P4", text: "Pustaka video, dan hantar video ke akaun iklan." },
  "asset-copy": { phase: "P4", text: "Salin bahan (video, identiti) antara akaun iklan." },
  "asset-binding": { phase: "P4", text: "Ikat akaun iklan kepada Business Center." },
  "asset-pixel": { phase: "P4", text: "Urus Pixel Business Center dan kongsikan dengan akaun iklan." },
  "asset-spark": { phase: "P4", text: "Kebenaran Spark Ads dan senarai post yang dibenarkan." },
};
export const NEXT_PHASE_KEYS = Object.keys(NEXT);

export function NextPhase({ k, goTab }: { k: string; goTab: (k: string) => void }) {
  const t = useT();
  const n = NEXT[k];
  if (!n) return null;
  return (
    <div className="glass flex flex-col items-center justify-center gap-3 rounded-2xl px-4 py-14 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
        <Hourglass className="h-6 w-6 text-primary" aria-hidden="true" />
      </span>
      <span className="chip bg-primary/10 text-primary">{t("Fasa seterusnya ({p})", { p: n.phase })}</span>
      <p className="max-w-md text-sm text-ink">{t(n.text)}</p>
      {n.alt && (
        <button type="button" className="btn-ghost" onClick={() => goTab(n.alt!.tab)}>
          {t(n.alt.label)}<ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/* ── Tasks & Logs ───────────────────────────────────────────────── */

type Job = {
  id: number; kind: "create" | "bulk" | "copy" | "undo"; title: string | null; actor_name: string | null; actor_role: string | null;
  status: JobStatus; mode: string | null; total: number; done: number; failed: number; undo_of: number | null;
  created_at: string; finished_at: string | null;
  first_object_id: string | null; first_object_name: string | null; first_advertiser_id: string | null;
  first_result: { campaign_id?: string; campaign_name?: string } | null;
};
type JobStatus = "pending" | "processing" | "completed" | "partial" | "failed" | "cancelled";
type Item = {
  id: number; seq: number; advertiser_id: string | null; object_type: string | null; object_id: string | null; object_name: string | null;
  action: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; warnings: string[] | null;
  status: "pending" | "processing" | "success" | "failed" | "skipped" | "cancelled"; attempts: number;
  result: Record<string, unknown> | null; error: string | null; audit_id: number | null; finished_at: string | null;
};

const JOB_STATUS: Record<JobStatus, [string, string]> = {
  pending: ["Menunggu", "bg-slate-100 text-slate-700"],
  processing: ["Sedang diproses", "bg-sky-100 text-sky-800"],
  completed: ["Siap", "bg-emerald-100 text-emerald-800"],
  partial: ["Siap sebahagian", "bg-amber-100 text-amber-900"],
  failed: ["Gagal", "bg-red-100 text-red-800"],
  cancelled: ["Dibatalkan", "bg-slate-100 text-slate-700"],
};
const ITEM_STATUS: Record<Item["status"], [string, string]> = {
  pending: ["Menunggu", "bg-slate-100 text-slate-700"],
  processing: ["Sedang diproses", "bg-sky-100 text-sky-800"],
  success: ["Berjaya", "bg-emerald-100 text-emerald-800"],
  failed: ["Gagal", "bg-red-100 text-red-800"],
  skipped: ["Dilangkau", "bg-slate-100 text-slate-700"],
  cancelled: ["Dibatalkan", "bg-slate-100 text-slate-700"],
};
const JOB_KIND: Record<Job["kind"], string> = {
  create: "Cipta kempen", bulk: "Edit pukal", copy: "Salin & Bina Semula", undo: "Buat asal batch",
};

function Chip({ m, s }: { m: Record<string, [string, string]>; s: string }) {
  const t = useT();
  const [label, tone] = m[s] ?? [s, "bg-slate-100 text-slate-700"];
  return <span className={`chip ${tone}`}>{t(label)}</span>;
}
function DryRunChip({ mode }: { mode: string | null }) {
  const t = useT();
  return mode === "dry_run" ? <span className="chip bg-amber-100 text-amber-900">{t("Ujian")}</span> : null;
}

type Sub = "rules" | "tasks" | "copy" | "history";
const SUBS: { key: Sub; label: string; icon: typeof Zap }[] = [
  { key: "rules", label: "Pelaksanaan Peraturan", icon: Zap },
  { key: "tasks", label: "Tugasan Batch", icon: Layers },
  { key: "copy", label: "Tugasan Salin", icon: Copy },
  { key: "history", label: "Sejarah perubahan", icon: History },
];

/** GMV Max → Tasks & Logs: Rule Execution (?sub=rules) / Batch Tasks (tasks) / Copy Tasks (copy) + our change history. */
export function TaskLogTab({ platform = "gmv_max" }: { platform?: "gmv_max" | "smart_plus" }) {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const raw = params.get("sub");
  const sub: Sub = raw === "tasks" || raw === "copy" || raw === "history" ? raw : "rules";
  const [reloadKey, setReloadKey] = useState(0);
  const setSub = (s: Sub) => {
    const q = new URLSearchParams(params.toString());
    if (s === "rules") q.delete("sub"); else q.set("sub", s);
    router.replace(`/brand?${q.toString()}`, { scroll: false });
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm text-muted-fg">{t("Lihat kemajuan tugasan batch dan log pelaksanaan peraturan auto.")}</p>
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
      {sub === "rules" && <RuleExecPanel />}
      {sub === "tasks" && <JobsPanel platform={platform} list="batch" reloadKey={reloadKey} />}
      {sub === "copy" && <JobsPanel platform={platform} list="copy" reloadKey={reloadKey} />}
      {sub === "history" && <HistorySection inline reloadKey={reloadKey} platform={platform} />}
    </div>
  );
}

/** Rule Execution: filters + table. Rows arrive with Auto Rules (P2); until then the table is empty. */
function RuleExecPanel() {
  const t = useT();
  const blank = { adv: "", scope: "", status: "", action: "", target: "", from: "", to: "" };
  const [f, setF] = useState(blank);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const sel = "input min-h-[40px] w-full !py-1.5 text-sm sm:!w-48";
  const actions = GMV_RULE_ACTIONS.filter((a) => !f.scope || a.scopes.includes(f.scope as never));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={sel} disabled aria-label={t("Pilih peraturan")}><option>{t("Pilih peraturan")}</option></select>
        <input className={sel} value={f.adv} onChange={set("adv")} placeholder={t("Tapis ikut ID Akaun Iklan")} inputMode="numeric" />
        <select className={sel} value={f.scope} onChange={(e) => setF((x) => ({ ...x, scope: e.target.value, action: "" }))} aria-label={t("Skop")}>
          <option value="">{t("Semua skop")}</option>
          {GMV_RULE_SCOPES.map((s) => <option key={s.key} value={s.key}>{t(s.label)}</option>)}
        </select>
        <select className={sel} value={f.status} onChange={set("status")} aria-label={t("Status")}>
          <option value="">{t("Semua status")}</option>
          {RULE_RESULTS.map((s) => <option key={s.key} value={s.key}>{t(s.label)}</option>)}
        </select>
        <select className={sel} value={f.action} onChange={set("action")} aria-label={t("Tindakan")}>
          <option value="">{t("Semua tindakan")}</option>
          {actions.map((a) => <option key={a.code} value={a.code}>{t(a.label)}</option>)}
        </select>
        <input className={sel} value={f.target} onChange={set("target")} placeholder={t("Cari ikut ID sasaran")} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex flex-wrap items-center gap-1.5" title={t("Julat tarikh pelaksanaan")}>
          <CalendarRange className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={f.from} max={f.to || undefined}
            onChange={set("from")} aria-label={t("Dari tarikh")} />
          <span className="text-xs text-muted-fg">–</span>
          <input type="date" className="input min-h-[40px] !w-[9.5rem] !py-1.5 text-xs" value={f.to} min={f.from || undefined}
            onChange={set("to")} aria-label={t("Hingga tarikh")} />
        </span>
        <button type="button" className="btn-ghost" onClick={() => setF(blank)}>{t("Set semula")}</button>
      </div>
      {/* The empty state sits under the (scrollable) header so a phone sees it without scrolling sideways. */}
      <div className="glass overflow-hidden rounded-2xl">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
              <tr>
                {["Nama Peraturan", "Akaun Iklan", "Skop", "Sasaran", "Tindakan", "Keputusan", "Masa Dilaksana", "Butiran"].map((h) => (
                  <th key={h} className="px-3 py-3">{t(h)}</th>
                ))}
              </tr>
            </thead>
          </table>
        </div>
        <Empty icon={Inbox} text={t("Tiada log tindakan")} sub={t("Peraturan Auto GMV Max dibina dalam fasa P2. Log pelaksanaannya akan muncul di sini.")} />
      </div>
    </div>
  );
}

function Empty({ icon: Icon, text, sub }: { icon: typeof Inbox; text: string; sub?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-14 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100">
        <Icon className="h-6 w-6 text-muted-fg" aria-hidden="true" />
      </span>
      <p className="text-sm font-semibold text-ink">{text}</p>
      {sub && <p className="max-w-md text-xs text-muted-fg">{sub}</p>}
    </div>
  );
}

/** Batch Tasks / Copy Tasks: one row per job; View opens every item. */
function JobsPanel({ platform, list, reloadKey }: { platform: "gmv_max" | "smart_plus"; list: "batch" | "copy"; reloadKey: number }) {
  const t = useT();
  const { data, loading, error, reload } = useJson<{ jobs: Job[] }>(`/api/brand/ads/tasks?platform=${platform}&list=${list}&k=${reloadKey}`);
  const [open, setOpen] = useState<number | null>(null);
  // Jobs still running: refresh every 5 s.
  const running = !!data?.jobs.some((j) => j.status === "pending" || j.status === "processing");
  useEffect(() => {
    if (!running) return;
    const id = setInterval(reload, 5000);
    return () => clearInterval(id);
  }, [running, reload]);

  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  const jobs = data?.jobs ?? [];
  if (!jobs.length) {
    return (
      <div className="glass rounded-2xl">
        {list === "copy"
          ? <Empty icon={Copy} text={t("Belum ada tugasan salin")} sub={t("Guna \"Salin & Bina Semula\" dalam senarai kempen untuk membina semula kempen yang merosot.")} />
          : <Empty icon={Package} text={t("Belum ada tugasan batch")} />}
      </div>
    );
  }
  const heads = list === "copy"
    ? ["ID Tugasan", "Kempen sumber", "Kempen baharu", "Dicipta", "Operator", "Status", "Tindakan"]
    : ["ID Tugasan", "Jenis", "Dicipta", "Operator", "Kemajuan", "Status", "Tindakan"];
  return (
    <>
      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
            <tr>{heads.map((h) => <th key={h} className="px-3 py-3">{t(h)}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {jobs.map((j) => (
              <tr key={j.id} className="align-top">
                <td className="px-3 py-2.5 font-mono text-xs">#{j.id}</td>
                {list === "copy" ? (
                  <>
                    <td className="pv px-3 py-2.5">{j.first_object_name || j.first_object_id || "—"}</td>
                    <td className="pv px-3 py-2.5">{j.first_result?.campaign_name || j.first_result?.campaign_id || "—"}</td>
                  </>
                ) : (
                  <td className="px-3 py-2.5">
                    <span className="flex flex-wrap items-center gap-1.5">{t(JOB_KIND[j.kind] ?? j.kind)}<DryRunChip mode={j.mode} /></span>
                    {j.title && <span className="pv block text-xs text-muted-fg">{j.title}</span>}
                  </td>
                )}
                <td className="whitespace-nowrap px-3 py-2.5 text-xs">{j.created_at}</td>
                <td className="pv px-3 py-2.5 text-xs">{j.actor_name || "—"}</td>
                {list === "batch" && (
                  <td className="px-3 py-2.5 text-xs tabular-nums">
                    {t("{d} siap · {f} gagal · {n} jumlah", { d: j.done, f: j.failed, n: j.total })}
                  </td>
                )}
                <td className="px-3 py-2.5"><Chip m={JOB_STATUS} s={j.status} /></td>
                <td className="px-3 py-2.5">
                  <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setOpen(j.id)}>{t("Lihat")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open != null && <JobDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** One job: every item with before → after, TikTok result or error. Refreshes while the job runs. */
function JobDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<{ job: Job & { config: unknown }; items: Item[] }>(`/api/brand/ads/tasks?job=${id}`);
  const running = data?.job.status === "pending" || data?.job.status === "processing";
  useEffect(() => {
    if (!running) return;
    const iv = setInterval(reload, 3000);
    return () => clearInterval(iv);
  }, [running, reload]);
  const onKey = useCallback((e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }, [onClose]);
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);
  const title = t("Tugasan #{id}", { id });
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col overflow-hidden bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="font-extrabold text-ink">{title}</p>
            {data && (
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
                {t(JOB_KIND[data.job.kind] ?? data.job.kind)} · {data.job.created_at} · <span className="pv">{data.job.actor_name}</span>
                <Chip m={JOB_STATUS} s={data.job.status} /><DryRunChip mode={data.job.mode} />
              </p>
            )}
          </div>
          <button type="button" className="btn-ghost shrink-0 !p-1.5" onClick={onClose} aria-label={t("Tutup")}>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3 text-sm">
          {loading && !data && <Loading />}
          {error && <ErrorBox text={error} retry={reload} />}
          {data?.items.map((i) => (
            <div key={i.id} className="rounded-xl border border-line p-3">
              <p className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-xs text-muted-fg">{i.seq}.</span>
                <b className="pv text-ink">{i.object_name || i.object_id || "—"}</b>
                <Chip m={ITEM_STATUS} s={i.status} />
              </p>
              {i.advertiser_id && <p className="pv mt-0.5 font-mono text-xs text-muted-fg">{i.advertiser_id}</p>}
              {i.after && Object.keys(i.after).length > 0 && (
                <div className="mt-2"><BeforeAfter before={i.before ?? {}} after={i.after} cur={String((i.after as { currency?: string }).currency ?? "MYR")} /></div>
              )}
              {i.warnings?.length ? (
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-amber-900">{i.warnings.map((w) => <li key={w}>{tx(w)}</li>)}</ul>
              ) : null}
              {i.error && <p className="mt-2 text-xs text-red-700">{tx(i.error)}</p>}
              <p className="mt-1 text-xs text-muted-fg">
                {i.finished_at ?? ""}{i.attempts > 1 && ` · ${t("cubaan {n}", { n: i.attempts })}`}
                {i.audit_id != null && ` · audit #${i.audit_id}`}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
