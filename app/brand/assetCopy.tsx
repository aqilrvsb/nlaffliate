"use client";

/**
 * Aset → Salin Bahan (key asset-copy), AdRate "Material Copy" (lib/adsMaterial.ts).
 * Cipta Tugasan: copy content (custom identities with avatar / all videos), one source ad account, up to 50 targets.
 * Start → preview → confirm → a batch task (one item per asset × target, each fails alone, retry per item) that the
 * task drawer drives. Sejarah Tugasan lists these tasks only.
 */
import { useEffect, useState } from "react";
import { Copy, Film, Loader2, Plug, Search, UserRound } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import type { MatTargetPlan } from "@/lib/adsMaterial";
import { confirmDialog, toast } from "@/lib/swal";
import { ErrorBox, Loading, useJson } from "./kit";
import { ModeBanner } from "./tabsAds";
import { Chip, DryRunChip, Empty, JobDrawer, JOB_STATUS, type JobStatus } from "./iklan";

const API = "/api/brand/ads/material";
type Acc = { advertiser_id: string; advertiser_name: string };
type Meta = { demo: boolean; gate: Gate; accounts: Acc[]; limits: { targets: number; items: number } };
type Source = { videos: number; more: boolean; sample: string[]; identities: { name: string; avatar: string | null }[] };
type Preview = { items: number; live: boolean; videos: number; identities: string[]; targets: MatTargetPlan[] };
type HistJob = {
  id: number; status: JobStatus; mode: string | null; total: number; done: number; failed: number; actor_name: string | null;
  content: { identity: boolean; video: boolean } | null; source: { advertiser_id: string; name: string } | null; targets: number; created_at: string;
};

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}

export function AssetCopyTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const meta = useJson<Meta>(API);
  const [tab, setTab] = useState<"create" | "history">("create");
  const [open, setOpen] = useState<{ id: number; auto: boolean } | null>(null);
  const [histKey, setHistKey] = useState(0);
  const d = meta.data;
  if (meta.loading && !d) return <Loading />;
  if (meta.error && !d) return <ErrorBox text={meta.error} retry={meta.reload} />;
  if (!d) return null;
  return (
    <div className="space-y-4">
      <ModeBanner mode={d.gate.mode} demo={d.demo} gate={d.gate} />
      <div role="tablist" className="flex gap-1 border-b border-line">
        {([["create", "Cipta Tugasan"], ["history", "Sejarah Tugasan"]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors ${tab === key ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
            {t(label)}
          </button>
        ))}
      </div>
      {d.accounts.length < 2 ? (
        <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm text-muted-fg">
          <span className="min-w-0 flex-1">{t("Salin Bahan memerlukan sekurang-kurangnya dua akaun iklan TTAM yang disambung.")}</span>
          <button type="button" className="btn-ghost" onClick={() => goTab("sambungan")}><Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}</button>
        </div>
      ) : tab === "create" ? (
        <CreatePanel meta={d} goTab={goTab} onStarted={(id) => { setTab("history"); setHistKey((k) => k + 1); setOpen({ id, auto: true }); }} />
      ) : (
        <HistoryPanel reloadKey={histKey} onOpen={(id) => setOpen({ id, auto: false })} />
      )}
      {open && <JobDrawer id={open.id} autoRun={open.auto} onClose={() => { setOpen(null); setHistKey((k) => k + 1); }} onOpen={(id) => setOpen({ id, auto: false })} />}
    </div>
  );
}

/* ── Cipta Tugasan ──────────────────────────────────────────────── */

function CreatePanel({ meta, goTab, onStarted }: { meta: Meta; goTab: (k: string) => void; onStarted: (id: number) => void }) {
  const t = useT();
  const tx = useText();
  const [identity, setIdentity] = useState(false);
  const [video, setVideo] = useState(true);
  const [src, setSrc] = useState("");
  const [targets, setTargets] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const source = useJson<Source>(src ? `${API}?view=source&advertiser_id=${encodeURIComponent(src)}` : null);
  const L = meta.limits;
  const gate = meta.gate;
  const others = meta.accounts.filter((a) => a.advertiser_id !== src);
  const shown = others.filter((a) => !q.trim() || `${a.advertiser_name} ${a.advertiser_id}`.toLowerCase().includes(q.trim().toLowerCase()));
  useEffect(() => { setTargets((s) => s.filter((x) => x !== src)); }, [src]);
  const s = source.data;
  const nothing = !!s && (!video || !s.videos) && (!identity || !s.identities.length);
  const can = (identity || video) && !!src && targets.length > 0 && targets.length <= L.targets && gate.allowed && !busy && !!s && !nothing;

  async function start() {
    setBusy(true); setErr("");
    try {
      const body = { source: src, targets, content: { identity, video } };
      const p = await post<Preview>({ op: "preview", ...body });
      const vids = p.targets.reduce((n, x) => n + x.videos, 0);
      const reused = p.targets.reduce((n, x) => n + x.reused, 0);
      const ids = identity ? p.identities.length * p.targets.length : 0;
      const live = gate.mode === "live" && !gate.demo;
      const ok = await confirmDialog({
        title: t("Salin ke {n} akaun iklan?", { n: p.targets.length }),
        text: [
          t("{v} salinan video + {i} salinan identiti = {n} item (satu permintaan setiap item).", { v: vids, i: ids, n: p.items }),
          reused ? t("{n} video sudah disalin sebelum ini — dilangkau.", { n: reused }) : "",
          p.items > 400 ? t("Lebih 400 item — dipecah kepada {n} tugasan yang berjalan satu demi satu.", { n: Math.ceil(p.items / 400) }) : "",
          live ? t("Setiap video dikongsi ke akaun sasaran melalui ID video (sama, tanpa muat naik semula); jika tidak boleh, ia dimuat naik melalui pautan. Setiap item berjaya atau gagal sendiri.") : t("Mod ujian — tiada perubahan dihantar ke TikTok."),
        ].filter(Boolean).join(" "),
        confirmText: t("Mula Salin"), cancelText: t("Batal"),
      });
      if (!ok) return;
      const r = await post<{ job: number; jobs?: number[] }>({ op: "start", ...body });
      toast((r.jobs?.length ?? 1) > 1 ? t("{n} tugasan dimulakan (#{a}–#{b})", { n: r.jobs!.length, a: r.jobs![0], b: r.jobs![r.jobs!.length - 1] }) : t("Tugasan #{id} dimulakan", { id: r.job }), "success");
      onStarted(r.job);
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }

  const box = (on: boolean) => `flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${on ? "border-primary bg-primary/5" : "border-line hover:bg-slate-50"}`;
  return (
    <div className="glass space-y-5 rounded-2xl p-4">
      {!gate.allowed && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="min-w-0 flex-1">{gate.reason ? tx(gate.reason) : t("Dikunci")}</span>
          <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => goTab("sambungan")}><Plug className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka Sambungan")}</button>
        </div>
      )}
      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-ink">{t("Kandungan Salinan")}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className={box(identity)}>
            <input type="checkbox" className="mt-0.5" checked={identity} onChange={(e) => setIdentity(e.target.checked)} />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-ink"><UserRound className="h-4 w-4" aria-hidden="true" />{t("Identiti Iklan")}</span>
              <span className="block text-xs text-muted-fg">{t("Identiti tersuai beserta avatar")}</span>
            </span>
          </label>
          <label className={box(video)}>
            <input type="checkbox" className="mt-0.5" checked={video} onChange={(e) => setVideo(e.target.checked)} />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-ink"><Film className="h-4 w-4" aria-hidden="true" />{t("Bahan Video")}</span>
              <span className="block text-xs text-muted-fg">{t("Semua video yang tersedia")}</span>
            </span>
          </label>
        </div>
        {identity && <p className="mt-2 text-xs text-amber-900">{t("TikTok sedang menghentikan identiti tersuai untuk iklan — akaun sasaran mungkin menolak identiti baharu. Identiti dengan nama yang sama di akaun sasaran digunakan semula.")}</p>}
      </fieldset>

      <div>
        <label htmlFor="mat-src" className="mb-1 block text-sm font-semibold text-ink">{t("Akaun Iklan Sumber")}</label>
        <select id="mat-src" className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-96" value={src} onChange={(e) => setSrc(e.target.value)}>
          <option value="">{t("Pilih akaun sumber")}</option>
          {meta.accounts.map((a) => <option key={a.advertiser_id} value={a.advertiser_id}>{a.advertiser_name} ({a.advertiser_id})</option>)}
        </select>
        {src && (
          <div className="mt-2 rounded-xl border border-line bg-white/60 px-3 py-2 text-xs" role="status">
            {source.loading && !s ? <span className="inline-flex items-center gap-1.5 text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Membaca akaun sumber…")}</span>
              : source.error ? <span className="text-red-700">{source.error}</span>
              : s && (
                <>
                  <p className="font-semibold text-ink">
                    {t("{v} video · {i} identiti tersuai", { v: s.more ? `${s.videos}+` : s.videos, i: s.identities.length })}
                  </p>
                  {video && s.sample.length > 0 && <p className="pv mt-0.5 truncate text-muted-fg">{s.sample.join(", ")}{s.videos > s.sample.length ? " …" : ""}</p>}
                  {identity && s.identities.length > 0 && <p className="pv mt-0.5 truncate text-muted-fg">{s.identities.map((x) => x.name).join(", ")}</p>}
                  {nothing && <p className="mt-0.5 text-amber-900">{t("Tiada apa untuk disalin daripada akaun ini dengan kandungan yang dipilih.")}</p>}
                </>
              )}
          </div>
        )}
      </div>

      <div>
        <p className="mb-1 text-sm font-semibold text-ink">{t("Akaun Iklan Sasaran")} <span className="font-normal text-muted-fg">({targets.length} / {L.targets})</span></p>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label className="relative min-w-0 flex-1 basis-56">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
            <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari akaun iklan")} aria-label={t("Cari akaun iklan")} />
          </label>
          <button type="button" className="btn-ghost !py-1.5 text-xs" disabled={!src || !shown.length}
            onClick={() => setTargets((cur) => [...new Set([...cur, ...shown.map((a) => a.advertiser_id)])].slice(0, L.targets))}>{t("Pilih semua")}</button>
          {targets.length > 0 && <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={() => setTargets([])}>{t("Kosongkan")}</button>}
        </div>
        {!src ? <p className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-xs text-muted-fg">{t("Pilih akaun sumber dahulu.")}</p> : (
          <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {shown.map((a) => {
              const on = targets.includes(a.advertiser_id);
              const off = !on && targets.length >= L.targets;
              return (
                <li key={a.advertiser_id}>
                  <label className={`flex items-center gap-2 px-3 py-2 text-xs ${off ? "opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                    <input type="checkbox" checked={on} disabled={off}
                      onChange={() => setTargets((x) => (x.includes(a.advertiser_id) ? x.filter((y) => y !== a.advertiser_id) : [...x, a.advertiser_id]))} />
                    <span className="pv min-w-0 flex-1 truncate font-semibold text-ink">{a.advertiser_name}</span>
                    <span className="tabular-nums text-muted-fg">{a.advertiser_id}</span>
                  </label>
                </li>
              );
            })}
            {!shown.length && <li className="px-3 py-3 text-center text-xs text-muted-fg">{t("Tiada akaun iklan sepadan.")}</li>}
          </ul>
        )}
      </div>

      <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-fg">
        <li>{t("Semua video dalam akaun sumber disalin — tiada pilihan setiap video. Imej tidak disokong.")}</li>
        <li>{t("Video dikongsi ke setiap akaun sasaran melalui ID video (tanpa muat naik semula); jika tidak boleh, ia dimuat naik melalui pautan. Video yang sudah disalin sebelum ini dilangkau.")}</li>
        <li>{t("Tugasan berjalan satu item pada satu masa; item yang gagal menunjukkan sebabnya dan boleh dicuba semula.")}</li>
        <li>{t("Spesifikasi video TikTok terpakai (maksimum 500 MB).")}</li>
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" disabled={!can} onClick={() => void start()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}{t("Mula Salin")}
        </button>
        {!identity && !video && <span className="text-xs text-muted-fg">{t("Pilih sekurang-kurangnya satu kandungan untuk disalin.")}</span>}
      </div>
      {err && <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">{err}</p>}
    </div>
  );
}

/* ── Sejarah Tugasan ────────────────────────────────────────────── */

function HistoryPanel({ reloadKey, onOpen }: { reloadKey: number; onOpen: (id: number) => void }) {
  const t = useT();
  const { data, loading, error, reload } = useJson<{ jobs: HistJob[] }>(`${API}?view=jobs&k=${reloadKey}`);
  const running = !!data?.jobs.some((j) => j.status === "pending" || j.status === "processing");
  useEffect(() => {
    if (!running) return;
    const id = setInterval(reload, 5000);
    return () => clearInterval(id);
  }, [running, reload]);
  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  const jobs = data?.jobs ?? [];
  if (!jobs.length) return <div className="glass rounded-2xl"><Empty icon={Copy} text={t("Tiada rekod tugasan")} sub={t("Tugasan dari Salin Bahan muncul di sini.")} /></div>;
  const what = (c: HistJob["content"]) => [c?.identity ? t("Identiti") : "", c?.video ? t("Video") : ""].filter(Boolean).join(" + ") || "—";
  return (
    <div className="glass relative overflow-x-auto rounded-2xl">
      <table className="w-full min-w-[860px] text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
          <tr>{["ID Tugasan", "Kandungan", "Akaun sumber", "Sasaran", "Kemajuan", "Operator", "Dicipta", "Status", "Tindakan"].map((h) => <th key={h} className="px-3 py-3">{t(h)}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line">
          {jobs.map((j) => (
            <tr key={j.id} className="align-top">
              <td className="px-3 py-2.5 font-mono text-xs">#{j.id}</td>
              <td className="px-3 py-2.5"><span className="flex flex-wrap items-center gap-1.5">{what(j.content)}<DryRunChip mode={j.mode} /></span></td>
              <td className="pv max-w-[220px] px-3 py-2.5 [overflow-wrap:anywhere]">{j.source?.name || j.source?.advertiser_id || "—"}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">{j.targets === 1 ? t("1 akaun") : t("{n} akaun", { n: j.targets })}</td>
              <td className="px-3 py-2.5 text-xs tabular-nums">{t("{d} siap · {f} gagal · {n} jumlah", { d: j.done, f: j.failed, n: j.total })}</td>
              <td className="pv px-3 py-2.5 text-xs">{j.actor_name || "—"}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-xs">{j.created_at}</td>
              <td className="px-3 py-2.5"><Chip m={JOB_STATUS} s={j.status} /></td>
              <td className="px-3 py-2.5"><button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => onOpen(j.id)}>{t("Lihat")}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
