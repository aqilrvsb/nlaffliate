"use client";

/**
 * Aset → Pustaka Video (key asset-videos), AdRate "Video Library": the brand's own video assets.
 * Upload (browser → Storage, signed URL; button or drag & drop) · tabs Aset / Log Tolak · filters Status / Pematuhan /
 * Label / AI / name · meters · bulk label · Tolak (Push) = a background task (videos × ad accounts, Smart Fix) whose
 * Push Log rows go Menunggu → Memuat naik → [Sedang dibaiki →] Berjaya / Gagal (lib/adsVideos.ts → lib/adsWrite.ts).
 * AI Analisis is shown, as in AdRate, but stays off until AI is built ("AI akan datang").
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive, ArchiveRestore, CheckCircle2, ChevronLeft, ChevronRight, Film, Loader2, Pencil, Plug, Search, Send, Sparkles, Tag, Trash2, Upload, Wrench, XCircle,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import type { PushRow, VideoRow } from "@/lib/adsVideos";
import { confirmDialog, toast } from "@/lib/swal";
import { fmtDmHm } from "@/lib/format";
import { ErrorBox, Loading, useJson } from "./kit";
import { ModeBanner } from "./tabsAds";
import { Modal } from "./adsCreatePage";
import { JobDrawer } from "./iklan";

const API = "/api/brand/ads/videos";
const PAGE = 20;
const ACCEPT = "video/mp4,video/quicktime,video/mpeg,video/x-msvideo,video/avi,.mp4,.mov,.mpeg,.mpg,.avi";

type ListResp = {
  videos: VideoRow[]; usage: { bytes: number; count: number }; limits: { bytes: number; count: number; file: number }; push_max: number;
  accounts: { advertiser_id: string; advertiser_name: string }[]; gate: Gate; demo: boolean;
};
type UpItem = { key: string; name: string; pct: number; state: "up" | "done" | "error"; error?: string };

async function post<T = any>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}

export function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
const VIDEO_EXT = /\.(mp4|mov|mpeg|mpg|avi)$/i;
const isVideoFile = (f: File) => /^video\//.test(f.type) || VIDEO_EXT.test(f.name);
/** TikTok Smart Fix flaw types → short BM names (the rest shown as TikTok sends them). */
const FLAW: Record<string, string> = { LOW_RESOLUTION: "Resolusi rendah", ILLEGAL_VIDEO_SIZE: "Saiz / nisbah tidak disokong" };
const fmtDur = (s: number | null) => (s == null ? null : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

type Meta = { width?: number; height?: number; duration?: number; poster?: Blob };

/**
 * Size and duration from the file itself, plus a poster frame (~1 s in, JPEG ≤ 540 px wide) for the thumbnail.
 * The browser can't read some AVI/MPEG — then they stay empty and the video has no thumbnail.
 */
function readMeta(file: File): Promise<Meta> {
  return new Promise((res) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    let settled = false;
    let meta: Meta = {};
    const done = (m: Meta) => {
      if (settled) return; settled = true; clearTimeout(timer); URL.revokeObjectURL(url); res(m);
    };
    const timer = setTimeout(() => done(meta), 10000);
    v.preload = "auto";
    v.muted = true;
    v.playsInline = true;
    v.onloadedmetadata = () => {
      meta = { width: v.videoWidth || undefined, height: v.videoHeight || undefined, duration: Number.isFinite(v.duration) ? v.duration : undefined };
      if (!v.videoWidth || !v.videoHeight) return done(meta);
      v.currentTime = Math.min(1, (meta.duration ?? 2) / 2);
    };
    v.onseeked = () => {
      try {
        const scale = Math.min(1, 540 / v.videoWidth);
        const c = document.createElement("canvas");
        c.width = Math.round(v.videoWidth * scale);
        c.height = Math.round(v.videoHeight * scale);
        c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
        c.toBlob((b) => done(b ? { ...meta, poster: b } : meta), "image/jpeg", 0.8);
      } catch { done(meta); }
    };
    v.onerror = () => done(meta);
    v.src = url;
  });
}

/** PUT the file straight to Storage (one-time signed URL), with progress. */
function putFile(url: string, file: Blob, mime: string, onPct: (p: number) => void): Promise<void> {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("Content-Type", mime);
    x.setRequestHeader("x-upsert", "false");
    x.upload.onprogress = (e) => { if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? res() : rej(new Error(`Muat naik gagal (HTTP ${x.status})`)));
    x.onerror = () => rej(new Error("Muat naik gagal — semak sambungan internet."));
    x.send(file);
  });
}

export function AssetVideosTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const [k, setK] = useState(0);
  const list = useJson<ListResp>(`${API}?k=${k}`);
  const [tab, setTab] = useState<"assets" | "log">("assets");
  const [status, setStatus] = useState<"" | "ready" | "archived">("");
  const [comp, setComp] = useState<"" | "compliant" | "non_compliant">("");
  const [lab, setLab] = useState("");
  const [labelFor, setLabelFor] = useState<number[] | null>(null);
  const [job, setJob] = useState<number | null>(null);
  const [drag, setDrag] = useState(false);
  const dragDepth = useRef(0);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [ups, setUps] = useState<UpItem[]>([]);
  const [push, setPush] = useState<number[] | null>(null);
  const [edit, setEdit] = useState<VideoRow | null>(null);
  const [busy, setBusy] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const refresh = () => setK((x) => x + 1);

  const d = list.data;
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (d?.videos ?? []).filter((v) => (!status || v.status === status) && (!comp || v.compliance === comp) && (!lab || v.labels.includes(lab))
      && (!s || v.name.toLowerCase().includes(s) || v.labels.some((l) => l.toLowerCase().includes(s))));
  }, [d, status, comp, lab, q]);
  const allLabels = useMemo(() => [...new Set((d?.videos ?? []).flatMap((v) => v.labels))].sort((a, b) => a.localeCompare(b)), [d]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  const uploading = ups.some((u) => u.state === "up");

  const maxMb = d ? Math.round(d.limits.file / 1024 / 1024) : 50;
  async function onFiles(files: FileList | File[] | null) {
    if (!files?.length || !d) return;
    const picked = [...files];
    const vids = picked.filter(isVideoFile);
    if (vids.length < picked.length) toast(t("{n} fail bukan video diabaikan", { n: picked.length - vids.length }), "error");
    const list = vids.slice(0, 20);
    if (!list.length) return;
    const items: UpItem[] = list.map((f, i) => ({ key: `${Date.now()}-${i}`, name: f.name, pct: 0, state: "up" }));
    setUps((u) => [...items, ...u.filter((x) => x.state === "up")]);
    const set = (key: string, p: Partial<UpItem>) => setUps((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
    let ok = 0;
    for (let i = 0; i < list.length; i++) {
      const f = list[i], key = items[i].key;
      try {
        if (f.size > d.limits.file) throw new Error(t("Fail melebihi {n} MB.", { n: maxMb }));
        const { poster, ...meta } = await readMeta(f);
        const s = await post<{ path: string; upload_url: string; mime: string; poster_path: string | null; poster_upload_url: string | null }>({ op: "sign", name: f.name, size: f.size, mime: f.type });
        await putFile(s.upload_url, f, s.mime, (pct) => set(key, { pct }));
        // The thumbnail is a bonus: if it fails, the video is still saved (without one).
        let posterPath: string | null = null;
        if (poster && s.poster_upload_url && s.poster_path) {
          posterPath = await putFile(s.poster_upload_url, poster, "image/jpeg", () => {}).then(() => s.poster_path, () => null);
        }
        await post({ op: "finish", path: s.path, name: f.name, mime: s.mime, ...meta, poster_path: posterPath });
        set(key, { pct: 100, state: "done" });
        ok++;
      } catch (e: any) {
        set(key, { state: "error", error: tx(String(e?.message || e)) });
      }
    }
    if (file.current) file.current.value = "";
    if (ok) { toast(t("{n} video dimuat naik", { n: ok })); refresh(); }
  }

  async function setVideo(v: VideoRow, patch: Record<string, unknown>, msg: string) {
    setBusy(v.id);
    try { await post({ op: "update", id: v.id, ...patch }); toast(msg); refresh(); } catch (e: any) { toast(tx(String(e?.message || e)), "error"); }
    setBusy(0);
  }
  async function del(v: VideoRow) {
    const ok = await confirmDialog({
      title: t("Padam video \"{n}\"?", { n: v.name }),
      text: t("Fail dipadam dari Pustaka Video. Salinan yang sudah ditolak ke akaun iklan kekal di TikTok."),
      confirmText: t("Padam"), cancelText: t("Batal"), danger: true,
    });
    if (!ok) return;
    setBusy(v.id);
    try {
      await post({ op: "delete", id: v.id });
      setSel((s) => { const n = new Set(s); n.delete(v.id); return n; });
      // The finished-upload list no longer applies once a video is gone (errors stay to be read).
      setUps((u) => u.filter((x) => x.state !== "done"));
      toast(t("Video dipadam")); refresh();
    } catch (e: any) { toast(tx(String(e?.message || e)), "error"); }
    setBusy(0);
  }

  if (list.loading && !d) return <Loading />;
  if (list.error && !d) return <ErrorBox text={list.error} retry={list.reload} />;
  if (!d) return null;
  const pct = Math.min(100, Math.round((d.usage.bytes / d.limits.bytes) * 100));
  const full = d.usage.count >= d.limits.count || d.usage.bytes >= d.limits.bytes;
  const canDrop = !uploading && !full;
  const shownReady = shown.filter((v) => v.status === "ready");
  const allShownOn = shownReady.length > 0 && shownReady.every((v) => sel.has(v.id));

  return (
    <div className="relative space-y-4"
      onDragEnter={(e) => { if (![...e.dataTransfer.types].includes("Files")) return; e.preventDefault(); dragDepth.current++; setDrag(true); }}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = canDrop ? "copy" : "none"; } }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDrag(false); }}
      onDrop={(e) => {
        if (![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault(); dragDepth.current = 0; setDrag(false);
        if (canDrop) void onFiles(e.dataTransfer.files); else toast(full ? t("Had storan dicapai — padam video lama dahulu.") : t("Tunggu muat naik semasa selesai dahulu."), "error");
      }}>
      {drag && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-primary/10 backdrop-blur-[1px]" aria-hidden="true">
          <p className="rounded-xl bg-white px-4 py-3 text-sm font-semibold text-primary shadow">
            {canDrop ? t("Lepaskan fail video untuk dimuat naik") : full ? t("Had storan dicapai — padam video lama dahulu.") : t("Tunggu muat naik semasa selesai dahulu.")}
          </p>
        </div>
      )}
      <ModeBanner mode={d.gate.mode} demo={d.demo} gate={d.gate} />

      <div className="glass flex flex-wrap items-center gap-3 rounded-2xl border-2 border-dashed border-transparent p-3">
        <input ref={file} type="file" accept={ACCEPT} multiple className="hidden" onChange={(e) => void onFiles(e.target.files)} />
        <button type="button" className="btn min-h-[40px]" disabled={uploading || full} onClick={() => file.current?.click()}
          title={full ? t("Had storan dicapai — padam video lama dahulu.") : t("MP4, MOV, MPEG atau AVI · maksimum {n} MB setiap fail", { n: maxMb })}>
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Upload className="h-4 w-4" aria-hidden="true" />}{t("Muat Naik Video")}
        </button>
        <div className="flex min-w-[220px] flex-1 flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-fg">
          <div className="min-w-[160px]">
            <p>{t("Storan")}: <b className="tabular-nums text-ink">{fmtBytes(d.usage.bytes)} / {fmtBytes(d.limits.bytes)}</b></p>
            <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-slate-200" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("Storan")}>
              <div className={`h-full rounded-full ${pct >= 90 ? "bg-red-500" : "bg-primary"}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
          <p>{t("Video")}: <b className="tabular-nums text-ink">{d.usage.count} / {d.limits.count}</b></p>
          <p className="hidden md:block">{t("MP4, MOV, MPEG atau AVI · maksimum {n} MB setiap fail", { n: maxMb })} · {t("atau seret & lepas fail ke sini")}</p>
        </div>
      </div>

      {ups.length > 0 && (
        <ul className="glass space-y-1.5 rounded-2xl p-3" aria-label={t("Muat naik")}>
          {ups.map((u) => (
            <li key={u.key} className="flex flex-wrap items-center gap-2 text-xs">
              {u.state === "up" ? <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
                : u.state === "done" ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                : <XCircle className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />}
              <span className="min-w-0 max-w-[50%] truncate font-semibold text-ink">{u.name}</span>
              {u.state === "up" && (
                <span className="h-1.5 min-w-[80px] flex-1 overflow-hidden rounded-full bg-slate-200">
                  <span className="block h-full bg-primary transition-all" style={{ width: `${u.pct}%` }} />
                </span>
              )}
              {u.state === "up" && <span className="tabular-nums text-muted-fg">{u.pct}%</span>}
              {u.state === "error" && <span className="text-red-700">{u.error}</span>}
            </li>
          ))}
          {!uploading && <li><button type="button" className="text-xs font-semibold text-primary underline" onClick={() => setUps([])}>{t("Kosongkan")}</button></li>}
        </ul>
      )}

      <div role="tablist" className="flex gap-1 border-b border-line">
        {([["assets", "Aset"], ["log", "Log Tolak"]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors ${tab === key ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
            {t(label)}
          </button>
        ))}
      </div>

      {tab === "log" ? <PushLog onJob={setJob} /> : (
        <>
          <div className="glass flex flex-wrap items-center gap-2 rounded-2xl p-3">
            <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-40" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(0); }} aria-label={t("Status")}>
              <option value="">{t("Semua status")}</option>
              <option value="ready">{t("Sedia")}</option>
              <option value="archived">{t("Diarkib")}</option>
            </select>
            <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-44" value={comp} onChange={(e) => { setComp(e.target.value as typeof comp); setPage(0); }} aria-label={t("Pematuhan")}>
              <option value="">{t("Semua pematuhan")}</option>
              <option value="compliant">{t("Patuh")}</option>
              <option value="non_compliant">{t("Tidak patuh")}</option>
            </select>
            <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-44" value={lab} onChange={(e) => { setLab(e.target.value); setPage(0); }} aria-label={t("Label")}>
              <option value="">{t("Semua label")}</option>
              {allLabels.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
            <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-44" disabled value="" aria-label={t("Analisis AI")} title={t("AI akan datang")}>
              <option value="">{t("AI: akan datang")}</option>
            </select>
            <label className="relative min-w-0 flex-1 basis-48">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
              <input className="input min-h-[40px] !py-1.5 !pl-9" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder={t("Cari nama video atau label")} aria-label={t("Cari nama video atau label")} />
            </label>
            {sel.size > 0 && (
              <button type="button" className="btn min-h-[40px]" onClick={() => setPush([...sel])}>
                <Send className="h-4 w-4" aria-hidden="true" />{t("Tolak {n} video", { n: sel.size })}
              </button>
            )}
          </div>
          {shownReady.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex cursor-pointer items-center gap-2 font-semibold text-ink">
                <input type="checkbox" checked={allShownOn}
                  onChange={() => setSel((s) => { const n = new Set(s); for (const v of shownReady) { if (allShownOn) n.delete(v.id); else n.add(v.id); } return n; })} />
                {t("Pilih semua di halaman ini")}
              </label>
              {sel.size > 0 && (
                <>
                  <span className="text-muted-fg">· {t("{n} dipilih", { n: sel.size })}</span>
                  <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setLabelFor([...sel])}>
                    <Tag className="h-3.5 w-3.5" aria-hidden="true" />{t("Tambah label")}
                  </button>
                  <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setSel(new Set())}>{t("Kosongkan pilihan")}</button>
                </>
              )}
            </div>
          )}

          {!rows.length ? (
            <div className="glass flex flex-col items-center gap-2 rounded-2xl px-4 py-14 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Film className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
              <p className="text-sm font-semibold text-ink">{d.videos.length ? t("Tiada video sepadan dengan penapis") : t("Tiada aset video")}</p>
              {!d.videos.length && <p className="max-w-md text-xs text-muted-fg">{t("Muat naik video, kemudian tolak ke akaun iklan untuk digunakan semasa Cipta Iklan.")}</p>}
              {!d.videos.length && (
                <button type="button" className="btn mt-1" disabled={uploading || full} onClick={() => file.current?.click()}>
                  <Upload className="h-4 w-4" aria-hidden="true" />{t("Muat Naik Video")}
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {shown.map((v) => {
                const on = sel.has(v.id);
                const dims = v.width && v.height ? `${v.width}×${v.height}` : null;
                return (
                  <article key={v.id} className={`glass flex flex-col overflow-hidden rounded-2xl ${on ? "ring-2 ring-primary" : ""}`}>
                    <div className="relative bg-black">
                      {v.url
                        ? <video src={v.url} poster={v.poster ?? undefined} preload={v.poster ? "none" : "metadata"} controls playsInline className="h-56 w-full object-contain" aria-label={v.name} />
                        : <div className="flex h-56 items-center justify-center text-xs text-white/70">{t("Pratonton tidak tersedia")}</div>}
                      {v.status === "ready" && (
                        <label className="absolute left-2 top-2 flex cursor-pointer items-center gap-1 rounded-lg bg-white/90 px-2 py-1 text-xs font-semibold text-ink shadow">
                          <input type="checkbox" checked={on} aria-label={t("Pilih {name}", { name: v.name })} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(v.id)) n.delete(v.id); else n.add(v.id); return n; })} />
                          <span aria-hidden="true">{t("Pilih")}</span>
                        </label>
                      )}
                    </div>
                    <div className="flex flex-1 flex-col gap-1.5 p-3">
                      <p className="break-words text-sm font-semibold text-ink" title={v.name}>{v.name}</p>
                      <p className="text-[11px] tabular-nums text-muted-fg">{[fmtBytes(v.size_bytes), fmtDur(v.duration_s), dims, fmtDmHm(v.created_at)].filter(Boolean).join(" · ")}</p>
                      <div className="flex flex-wrap gap-1">
                        <span className={`chip ${v.status === "ready" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>{v.status === "ready" ? t("Sedia") : t("Diarkib")}</span>
                        <span className={`chip ${v.compliance === "compliant" ? "bg-emerald-100 text-emerald-800" : v.compliance === "non_compliant" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700"}`}
                          title={v.compliance_note ? tx(v.compliance_note) ?? undefined : v.compliance === "unknown" ? t("Disemak oleh TikTok semasa video ditolak ke akaun iklan") : undefined}>
                          {v.compliance === "compliant" ? t("Patuh") : v.compliance === "non_compliant" ? t("Tidak patuh") : t("Belum disemak")}
                        </span>
                        {v.labels.map((l) => <span key={l} className="chip bg-primary/10 text-primary">{l}</span>)}
                      </div>
                      {v.compliance === "non_compliant" && v.compliance_note && <p className="text-[11px] text-red-700">{tx(v.compliance_note)}</p>}
                      {v.pushed.length > 0 && (
                        <p className="text-[11px] text-muted-fg" title={v.pushed.map((p) => `${p.advertiser_name ?? p.advertiser_id} · ${p.at}`).join("\n")}>
                          {t("Ditolak ke {n} akaun iklan", { n: v.pushed.length })}
                        </p>
                      )}
                      <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
                        <button type="button" className="btn !px-2.5 !py-1 text-xs" disabled={v.status !== "ready"} onClick={() => setPush([v.id])}>
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />{t("Tolak video")}
                        </button>
                        <button type="button" className="btn-ghost !p-1.5" onClick={() => setEdit(v)} aria-label={t("Edit")} title={t("Nama & label")}>
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" className="btn-ghost !p-1.5" disabled={busy === v.id}
                          onClick={() => void setVideo(v, { status: v.status === "ready" ? "archived" : "ready" }, v.status === "ready" ? t("Video diarkib") : t("Video dipulihkan"))}
                          aria-label={v.status === "ready" ? t("Arkib") : t("Pulihkan")} title={v.status === "ready" ? t("Arkib") : t("Pulihkan")}>
                          {v.status === "ready" ? <Archive className="h-3.5 w-3.5" aria-hidden="true" /> : <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />}
                        </button>
                        <button type="button" className="btn-ghost !p-1.5 !text-red-700" disabled={busy === v.id} onClick={() => void del(v)} aria-label={t("Padam")} title={t("Padam")}>
                          {busy === v.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                        </button>
                        <button type="button" className="btn-ghost ml-auto !px-2 !py-1 text-xs" disabled title={t("AI akan datang")}>
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />{t("Analisis AI")}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-xs text-muted-fg">
              <span>{t("Halaman {p} / {n}", { p: page + 1, n: pages })}</span>
              <button type="button" className="btn-ghost !p-1.5" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label={t("Sebelumnya")}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
              <button type="button" className="btn-ghost !p-1.5" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} aria-label={t("Seterusnya")}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
            </div>
          )}
        </>
      )}

      {push && (
        <PushModal data={d} videos={d.videos.filter((v) => push.includes(v.id))} goTab={goTab}
          onClose={() => setPush(null)} onStarted={(id) => { setPush(null); setSel(new Set()); setTab("log"); setJob(id); }} />
      )}
      {edit && <EditModal v={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />}
      {labelFor && <LabelModal ids={labelFor} onClose={() => setLabelFor(null)} onSaved={() => { setLabelFor(null); refresh(); }} />}
      {job != null && <JobDrawer id={job} autoRun onClose={() => { setJob(null); refresh(); }} />}
    </div>
  );
}

function EditModal({ v, onClose, onSaved }: { v: VideoRow; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const tx = useText();
  const [name, setName] = useState(v.name);
  const [labels, setLabels] = useState(v.labels.join(", "));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function save() {
    setBusy(true); setErr("");
    try {
      await post({ op: "update", id: v.id, name, labels: labels.split(",").map((s) => s.trim()).filter(Boolean) });
      toast(t("Disimpan.")); onSaved();
    } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }
  return (
    <Modal title={t("Nama & label")} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy || !name.trim()} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Simpan")}
        </button>
      </>}>
      {err && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
      <label className="mb-3 block">
        <span className="mb-1 block text-xs font-semibold text-ink">{t("Nama video")} <span className="font-normal text-muted-fg">{name.length}/100</span></span>
        <input className="input" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-ink">{t("Label")}</span>
        <input className="input" value={labels} onChange={(e) => setLabels(e.target.value)} placeholder={t("cth. raya, testimoni, produk A")} />
        <span className="mt-1 block text-[11px] text-muted-fg">{t("Pisahkan dengan koma · maksimum 10 label")}</span>
      </label>
    </Modal>
  );
}

function LabelModal({ ids, onClose, onSaved }: { ids: number[]; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const tx = useText();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function save() {
    setBusy(true); setErr("");
    try {
      const r = await post<{ n: number }>({ op: "label", ids, label });
      toast(t("Label ditambah pada {n} video", { n: r.n })); onSaved();
    } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }
  return (
    <Modal title={t("Tambah label")} sub={t("{n} video dipilih", { n: ids.length })} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy || !label.trim()} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Tambah")}
        </button>
      </>}>
      {err && <p className="mb-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-ink">{t("Label")}</span>
        <input className="input" maxLength={30} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("cth. raya, testimoni, produk A")}
          onKeyDown={(e) => { if (e.key === "Enter" && label.trim() && !busy) void save(); }} />
        <span className="mt-1 block text-[11px] text-muted-fg">{t("Video yang sudah ada label ini, atau sudah ada 10 label, tidak diubah.")}</span>
      </label>
    </Modal>
  );
}

function PushModal({ data, videos, goTab, onClose, onStarted }: {
  data: ListResp; videos: VideoRow[]; goTab: (k: string) => void; onClose: () => void; onStarted: (job: number) => void;
}) {
  const t = useT();
  const tx = useText();
  const [accs, setAccs] = useState<Set<string>>(new Set());
  const [fix, setFix] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pairs = videos.length * accs.size;
  const tooMany = pairs > data.push_max;
  const gate = data.gate;
  const order = data.accounts.filter((a) => accs.has(a.advertiser_id));
  async function go() {
    setBusy(true); setErr("");
    try {
      const r = await post<{ job: number; pairs: number }>({ op: "push", video_ids: videos.map((v) => v.id), advertiser_ids: order.map((a) => a.advertiser_id), smart_fix: fix });
      toast(t("Tugasan tolak #{id} dicipta — {n} tolakan", { id: r.job, n: r.pairs }));
      onStarted(r.job);
    } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }
  const allOn = data.accounts.length > 0 && data.accounts.every((a) => accs.has(a.advertiser_id));
  const exts = (v: VideoRow) => ({ "video/mp4": "mp4", "video/quicktime": "mov", "video/mpeg": "mpeg" } as Record<string, string>)[v.mime] ?? (v.mime.includes("avi") ? "avi" : "mp4");
  const sample = (order.length ? order : data.accounts.slice(0, 1)).slice(0, 2);
  return (
    <Modal title={t("Tolak ke akaun iklan")} sub={t("{v} video · sehingga {n} tolakan setiap tugasan", { v: videos.length, n: data.push_max })} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy || !accs.size || tooMany || !gate.allowed} onClick={() => void go()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
          {t("Tolak ke {n} akaun iklan", { n: accs.size })}
        </button>
      </>}>
      <div className="space-y-3">
        <ModeBanner mode={gate.mode} demo={gate.demo} inline />
        {!gate.allowed && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <span className="min-w-0 flex-1">{gate.reason ? tx(gate.reason) : t("Dikunci")}</span>
            <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => goTab("sambungan")}><Plug className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka Sambungan")}</button>
          </div>
        )}
        <div>
          <p className="mb-1 text-xs font-semibold text-ink">{t("Video")}</p>
          <ul className="max-h-32 space-y-0.5 overflow-y-auto text-xs text-muted-fg">{videos.map((v) => <li key={v.id} className="truncate">• {v.name} <span className="tabular-nums">({fmtBytes(v.size_bytes)})</span></li>)}</ul>
        </div>
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-ink">{t("Akaun iklan")} <span className="font-normal text-muted-fg">· {t("{n} tolakan", { n: pairs })}</span></p>
            {data.accounts.length > 1 && (
              <button type="button" className="text-xs font-semibold text-primary underline"
                onClick={() => setAccs(allOn ? new Set() : new Set(data.accounts.map((a) => a.advertiser_id)))}>{allOn ? t("Kosongkan") : t("Pilih semua")}</button>
            )}
          </div>
          {!data.accounts.length ? (
            <p className="text-xs text-muted-fg">{t("Pilih akaun iklan di tab Sambungan dahulu.")}</p>
          ) : (
            <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
              {data.accounts.map((a) => {
                const on = accs.has(a.advertiser_id);
                return (
                  <li key={a.advertiser_id}>
                    <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs hover:bg-slate-50">
                      <input type="checkbox" checked={on}
                        onChange={() => setAccs((s) => { const n = new Set(s); if (n.has(a.advertiser_id)) n.delete(a.advertiser_id); else n.add(a.advertiser_id); return n; })} />
                      <span className="pv min-w-0 flex-1 truncate font-semibold text-ink">{a.advertiser_name}</span>
                      <span className="tabular-nums text-muted-fg">{a.advertiser_id}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {tooMany && <p className="mt-1 text-xs font-semibold text-danger">{t("Maksimum {n} tolakan setiap tugasan — kurangkan video atau akaun iklan.", { n: data.push_max })}</p>}
        </div>
        <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line px-3 py-2 text-xs">
          <input type="checkbox" className="mt-0.5" checked={fix} onChange={(e) => setFix(e.target.checked)} />
          <span>
            <span className="flex items-center gap-1 font-semibold text-ink"><Wrench className="h-3.5 w-3.5" aria-hidden="true" />{t("Smart Fix TikTok")}</span>
            <span className="block text-muted-fg">{t("TikTok mengesan dan membaiki video beresolusi rendah atau bersaiz/nisbah tidak disokong, kemudian menyimpan versi yang dibaiki dalam akaun iklan. Status \"Sedang dibaiki\" sehingga selesai. Video yang perlu dibaiki dimuat naik dan dibaiki dalam setiap akaun iklan.")}</span>
          </span>
        </label>
        <ul className="space-y-1 text-[11px] text-muted-fg">
          <li>• {t("Tugasan berjalan di latar — anda boleh tutup halaman ini. Setiap tolakan berjaya atau gagal sendiri.")}</li>
          <li>• {t("Setiap video dimuat naik sekali melalui pautan (akaun pertama). Akaun lain menerima video yang sama melalui ID video — tiada muat naik berulang. Jika ID tidak boleh digunakan, video dimuat naik melalui pautan.")}</li>
          <li>• {t("TikTok memuat turun video dari pautan sementara (15 minit). TikTok mengesyorkan fail 10 MB ke bawah untuk muat naik melalui pautan.")}</li>
        </ul>
        <details className="rounded-xl border border-line bg-slate-50 px-3 py-2 text-xs">
          <summary className="cursor-pointer font-semibold text-ink">{t("Permintaan tepat ke TikTok")} <span className="font-normal text-muted-fg">· {t("{n} permintaan", { n: pairs })}</span></summary>
          {videos.slice(0, 3).flatMap((v) => sample.map((a, i) => {
            const adv = a?.advertiser_id ?? "ADVERTISER_ID";
            const name = `${v.name.replace(/\.[a-z0-9]{2,5}$/i, "").slice(0, 90)}_<cap masa>.${exts(v)}`;
            // A video Smart Fix will repair has no reusable ID yet: every account gets its own upload by link.
            const byUrl = i === 0 || (fix && v.fix_flaws.length > 0);
            const body = byUrl
              ? { advertiser_id: adv, upload_type: "UPLOAD_BY_URL", video_url: "https://<storan>/storage/v1/object/sign/ad-videos/<fail>?token=***", file_name: name,
                  ...(fix ? { flaw_detect: true, auto_fix_enabled: true, auto_bind_enabled: true } : {}) }
              : { advertiser_id: adv, upload_type: "UPLOAD_BY_VIDEO_ID", video_id: t("<ID video daripada akaun pertama>"), file_name: name };
            return (
              <div key={`${adv}-${v.id}-${i}`} className="mt-2">
                {i === 0 && fix && v.fix_flaws.length > 0 && <p className="mb-1 text-[11px] text-violet-800">{t("{name}: perlu dibaiki — dimuat naik melalui pautan ke setiap akaun.", { name: v.name })}</p>}
                <p className="font-mono text-[11px] text-ink">POST /file/video/ad/upload/ <span className="font-sans text-muted-fg">· {a?.advertiser_name ?? ""}</span></p>
                <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-white p-2 font-mono text-[11px] text-ink">{JSON.stringify(body, null, 2)}</pre>
              </div>
            );
          }))}
          {(videos.length > 3 || order.length > 2) && <p className="mt-2 text-[11px] text-muted-fg">{t("…dan seterusnya untuk setiap video × akaun iklan.")}</p>}
          <p className="mt-2 text-[11px] text-muted-fg">{t("Token pautan disembunyikan (***) dalam log audit. Nama fail ditambah cap masa kerana TikTok tidak membenarkan nama sama dalam satu akaun iklan. Video yang sudah ada dalam akaun lain (tolakan berjaya sebelum ini) terus dikongsi melalui ID.")}</p>
        </details>
        {err && <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
      </div>
    </Modal>
  );
}

const PUSH_CHIP: Record<PushRow["status"], [string, string]> = {
  pending: ["Menunggu", "bg-slate-100 text-slate-700"],
  uploading: ["Memuat naik", "bg-sky-100 text-sky-800"],
  fixing: ["Sedang dibaiki", "bg-violet-100 text-violet-800"],
  success: ["Berjaya", "bg-emerald-100 text-emerald-800"],
  dry_run: ["Mod ujian", "bg-amber-100 text-amber-900"],
  blocked: ["Disekat", "bg-red-100 text-red-800"],
  failed: ["Gagal", "bg-red-100 text-red-800"],
};
const OPEN = new Set<PushRow["status"]>(["pending", "uploading", "fixing"]);

function PushLog({ onJob }: { onJob: (id: number) => void }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<{ pushes: PushRow[] }>(`${API}?part=pushes`);
  const rows = data?.pushes ?? [];
  const open = rows.some((r) => OPEN.has(r.status));
  // While anything is waiting / uploading / being fixed: look again every 5 s (the server follows Smart Fix on each look).
  useEffect(() => {
    if (!open) return;
    const h = setInterval(() => { if (document.visibilityState === "visible") reload(); }, 5000);
    return () => clearInterval(h);
  }, [open, reload]);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!rows.length)
    return (
      <div className="glass flex flex-col items-center gap-2 rounded-2xl px-4 py-14 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Send className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
        <p className="text-sm font-semibold text-ink">{t("Tiada rekod tolak")}</p>
      </div>
    );
  const counts = rows.reduce<Record<string, number>>((m, r) => { if (OPEN.has(r.status)) m[r.status] = (m[r.status] ?? 0) + 1; return m; }, {});
  const th = "px-3 py-3 font-semibold";
  return (
    <div className="space-y-2">
      {open && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-fg" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" aria-hidden="true" />
          {(["pending", "uploading", "fixing"] as const).filter((s) => counts[s]).map((s) => `${t(PUSH_CHIP[s][0])}: ${counts[s]}`).join(" · ")}
          <span>· {t("dikemas kini setiap 5 saat")}</span>
        </p>
      )}
      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="border-b border-line text-xs text-muted-fg">
            <tr><th className={th}>{t("Masa")}</th><th className={th}>{t("Nama video")}</th><th className={th}>{t("Akaun iklan")}</th><th className={th}>{t("Status")}</th><th className={th}>{t("Cara")}</th><th className={th}>{t("ID video TikTok")}</th><th className={th}>{t("Oleh")}</th></tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => {
              const [label, cls] = PUSH_CHIP[r.status] ?? PUSH_CHIP.failed;
              return (
                <tr key={r.id} className="align-top">
                  <td className="whitespace-nowrap px-3 py-3 text-xs tabular-nums text-muted-fg">
                    {r.at}
                    {r.job_id != null && (
                      <button type="button" className="block font-semibold text-primary underline" onClick={() => onJob(r.job_id!)}>{t("Tugasan #{id}", { id: r.job_id })}</button>
                    )}
                  </td>
                  <td className="max-w-[240px] break-words px-3 py-3 text-xs font-semibold text-ink">{r.video_name}</td>
                  <td className="px-3 py-3 text-xs"><span className="pv font-semibold text-ink">{r.advertiser_name ?? r.advertiser_id}</span><br /><span className="tabular-nums text-muted-fg">{r.advertiser_id}</span></td>
                  <td className="px-3 py-3 text-xs">
                    <span className={`chip ${cls}`}>
                      {r.status === "uploading" || r.status === "fixing" ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}{t(label)}
                    </span>
                    {r.flaw_types && r.flaw_types.length > 0 && (
                      <p className="mt-1 max-w-[260px] text-violet-800">
                        <Wrench className="mr-1 inline h-3 w-3" aria-hidden="true" />{t("Smart Fix")}: {r.flaw_types.map((f) => (FLAW[f] ? t(FLAW[f]) : f)).join(", ")}
                      </p>
                    )}
                    {r.error && <p className="mt-1 max-w-[260px] text-red-700">{tx(r.error)}</p>}
                  </td>
                  <td className="px-3 py-3 text-xs text-muted-fg">
                    {r.method === "video_id" ? t("Dikongsi melalui ID") : r.method === "url" ? t("Muat naik pautan") : "—"}
                    {r.smart_fix && r.method !== "video_id" && <span className="block text-[11px]">{t("Smart Fix hidup")}</span>}
                  </td>
                  <td className="px-3 py-3 text-xs tabular-nums text-muted-fg">{r.status === "success" ? r.tiktok_video_id ?? "—" : "—"}</td>
                  <td className="px-3 py-3 text-xs text-muted-fg">{r.created_by_name ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
