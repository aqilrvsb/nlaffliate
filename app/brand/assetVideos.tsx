"use client";

/**
 * Aset → Pustaka Video (key asset-videos), AdRate "Video Library": the brand's own video assets.
 * Upload (browser → Storage, signed URL) · tabs Aset / Log Tolak · filters Status / Pematuhan / AI / name · meters ·
 * Tolak (Push) one video to many ad accounts or many videos to one (lib/adsVideos.ts → lib/adsWrite.ts).
 * AI Analisis is shown, as in AdRate, but stays off until AI is built ("AI akan datang").
 */
import { useMemo, useRef, useState } from "react";
import {
  Archive, ArchiveRestore, CheckCircle2, ChevronLeft, ChevronRight, Film, Loader2, Pencil, Plug, Search, Send, Sparkles, Trash2, Upload, XCircle,
} from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import type { PushRow, VideoRow } from "@/lib/adsVideos";
import { confirmDialog, toast } from "@/lib/swal";
import { fmtDmHm } from "@/lib/format";
import { ErrorBox, Loading, useJson } from "./kit";
import { ModeBanner } from "./tabsAds";
import { Modal } from "./adsCreatePage";

const API = "/api/brand/ads/videos";
const PAGE = 20;
const ACCEPT = "video/mp4,video/quicktime,video/mpeg,video/x-msvideo,video/avi,.mp4,.mov,.mpeg,.mpg,.avi";

type ListResp = {
  videos: VideoRow[]; usage: { bytes: number; count: number }; limits: { bytes: number; count: number; file: number }; push_max: number;
  accounts: { advertiser_id: string; advertiser_name: string }[]; gate: Gate; demo: boolean;
};
type PushResult = { video_id: number; video_name: string; advertiser_id: string; status: PushRow["status"]; tiktok_video_id: string | null; error: string | null };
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
    return (d?.videos ?? []).filter((v) => (!status || v.status === status) && (!comp || v.compliance === comp)
      && (!s || v.name.toLowerCase().includes(s) || v.labels.some((l) => l.toLowerCase().includes(s))));
  }, [d, status, comp, q]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  const uploading = ups.some((u) => u.state === "up");

  async function onFiles(files: FileList | null) {
    if (!files?.length || !d) return;
    const list = [...files].slice(0, 20);
    const items: UpItem[] = list.map((f, i) => ({ key: `${Date.now()}-${i}`, name: f.name, pct: 0, state: "up" }));
    setUps((u) => [...items, ...u.filter((x) => x.state === "up")]);
    const set = (key: string, p: Partial<UpItem>) => setUps((u) => u.map((x) => (x.key === key ? { ...x, ...p } : x)));
    let ok = 0;
    for (let i = 0; i < list.length; i++) {
      const f = list[i], key = items[i].key;
      try {
        if (f.size > d.limits.file) throw new Error(t("Fail melebihi 50 MB."));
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
      confirmText: t("Padam"), cancelText: t("Batal"),
    });
    if (!ok) return;
    setBusy(v.id);
    try {
      await post({ op: "delete", id: v.id });
      setSel((s) => { const n = new Set(s); n.delete(v.id); return n; });
      toast(t("Video dipadam")); refresh();
    } catch (e: any) { toast(tx(String(e?.message || e)), "error"); }
    setBusy(0);
  }

  if (list.loading && !d) return <Loading />;
  if (list.error && !d) return <ErrorBox text={list.error} retry={list.reload} />;
  if (!d) return null;
  const pct = Math.min(100, Math.round((d.usage.bytes / d.limits.bytes) * 100));
  const full = d.usage.count >= d.limits.count || d.usage.bytes >= d.limits.bytes;

  return (
    <div className="space-y-4">
      <ModeBanner mode={d.gate.mode} demo={d.demo} />

      <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-3">
        <input ref={file} type="file" accept={ACCEPT} multiple className="hidden" onChange={(e) => void onFiles(e.target.files)} />
        <button type="button" className="btn min-h-[40px]" disabled={uploading || full} onClick={() => file.current?.click()}
          title={full ? t("Had storan dicapai — padam video lama dahulu.") : t("MP4, MOV, MPEG atau AVI · maksimum 50 MB setiap fail")}>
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
          <p className="hidden md:block">{t("MP4, MOV, MPEG atau AVI · maksimum 50 MB setiap fail")}</p>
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

      {tab === "log" ? <PushLog /> : (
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
                          <input type="checkbox" checked={on} onChange={() => setSel((s) => { const n = new Set(s); if (n.has(v.id)) n.delete(v.id); else n.add(v.id); return n; })} />
                          {t("Pilih")}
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
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />{t("Tolak")}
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
          onClose={() => setPush(null)} onDone={() => { setSel(new Set()); refresh(); }} onLog={() => { setPush(null); setTab("log"); }} />
      )}
      {edit && <EditModal v={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); refresh(); }} />}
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

function PushModal({ data, videos, goTab, onClose, onDone, onLog }: {
  data: ListResp; videos: VideoRow[]; goTab: (k: string) => void; onClose: () => void; onDone: () => void; onLog: () => void;
}) {
  const t = useT();
  const tx = useText();
  const [accs, setAccs] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<{ mode: string; demo: boolean; results: PushResult[] } | null>(null);
  const maxAccs = Math.max(1, Math.floor(data.push_max / Math.max(1, videos.length)));
  const tooMany = videos.length > data.push_max;
  const gate = data.gate;
  async function go() {
    setBusy(true); setErr("");
    try {
      const r = await post<{ mode: string; demo: boolean; results: PushResult[] }>({ op: "push", video_ids: videos.map((v) => v.id), advertiser_ids: [...accs] });
      setRes(r); onDone();
    } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }
  const name = (adv: string) => data.accounts.find((a) => a.advertiser_id === adv)?.advertiser_name ?? adv;
  return (
    <Modal title={t("Tolak ke akaun iklan")} sub={t("{v} video · sehingga {n} tolakan sekali gus", { v: videos.length, n: data.push_max })} onClose={onClose}
      footer={res ? <>
        <button type="button" className="btn-ghost" onClick={onLog}>{t("Lihat Log Tolak")}</button>
        <button type="button" className="btn" onClick={onClose}>{t("Selesai")}</button>
      </> : <>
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
          <ul className="space-y-0.5 text-xs text-muted-fg">{videos.map((v) => <li key={v.id} className="truncate">• {v.name} <span className="tabular-nums">({fmtBytes(v.size_bytes)})</span></li>)}</ul>
          {tooMany && <p className="mt-1 text-xs font-semibold text-danger">{t("Maksimum {n} video setiap tolakan — kurangkan pilihan.", { n: data.push_max })}</p>}
        </div>
        {res ? (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {res.results.map((r, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                {r.status === "success" || r.status === "dry_run"
                  ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  : <XCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />}
                <span className="min-w-0 flex-1"><b className="text-ink">{r.video_name}</b> → <span className="pv">{name(r.advertiser_id)}</span></span>
                <span className={`chip ${r.status === "success" ? "bg-emerald-100 text-emerald-800" : r.status === "dry_run" ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800"}`}>
                  {r.status === "success" ? t("Berjaya") : r.status === "dry_run" ? t("Mod ujian") : r.status === "blocked" ? t("Disekat") : t("Gagal")}
                </span>
                {r.error && <p className="w-full text-red-700">{r.error}</p>}
                {r.tiktok_video_id && r.status === "success" && <p className="w-full text-muted-fg">{t("ID video TikTok: {id}", { id: r.tiktok_video_id })}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <div>
            <p className="mb-1 text-xs font-semibold text-ink">{t("Akaun iklan")} <span className="font-normal text-muted-fg">· {t("maksimum {n}", { n: maxAccs })}</span></p>
            {!data.accounts.length ? (
              <p className="text-xs text-muted-fg">{t("Pilih akaun iklan di tab Sambungan dahulu.")}</p>
            ) : (
              <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
                {data.accounts.map((a) => {
                  const on = accs.has(a.advertiser_id);
                  const off = !on && accs.size >= maxAccs;
                  return (
                    <li key={a.advertiser_id}>
                      <label className={`flex items-center gap-2 px-3 py-2 text-xs ${off ? "opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                        <input type="checkbox" checked={on} disabled={off}
                          onChange={() => setAccs((s) => { const n = new Set(s); if (n.has(a.advertiser_id)) n.delete(a.advertiser_id); else n.add(a.advertiser_id); return n; })} />
                        <span className="pv min-w-0 flex-1 truncate font-semibold text-ink">{a.advertiser_name}</span>
                        <span className="tabular-nums text-muted-fg">{a.advertiser_id}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="mt-2 text-[11px] text-muted-fg">{t("TikTok memuat turun video dari pautan sementara (15 minit). Video besar mungkin gagal — TikTok mengesyorkan fail 10 MB ke bawah untuk muat naik melalui pautan.")}</p>
            <details className="mt-2 rounded-xl border border-line bg-slate-50 px-3 py-2 text-xs">
              <summary className="cursor-pointer font-semibold text-ink">{t("Permintaan tepat ke TikTok")} <span className="font-normal text-muted-fg">· {t("{n} permintaan", { n: videos.length * Math.max(1, accs.size) })}</span></summary>
              {(accs.size ? [...accs] : [data.accounts[0]?.advertiser_id ?? "ADVERTISER_ID"]).flatMap((adv) => videos.map((v) => {
                const ext = ({ "video/mp4": "mp4", "video/quicktime": "mov", "video/mpeg": "mpeg" } as Record<string, string>)[v.mime] ?? (v.mime.includes("avi") ? "avi" : "mp4");
                const body = {
                  advertiser_id: adv, upload_type: "UPLOAD_BY_URL",
                  video_url: "https://<storan>/storage/v1/object/sign/ad-videos/<fail>?token=***",
                  file_name: `${v.name.replace(/\.[a-z0-9]{2,5}$/i, "").slice(0, 90)}_<cap masa>.${ext}`,
                };
                return (
                  <div key={`${adv}-${v.id}`} className="mt-2">
                    <p className="font-mono text-[11px] text-ink">POST /file/video/ad/upload/</p>
                    <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-white p-2 font-mono text-[11px] text-ink">{JSON.stringify(body, null, 2)}</pre>
                  </div>
                );
              }))}
              <p className="mt-2 text-[11px] text-muted-fg">{t("Token pautan disembunyikan (***) dalam log audit. Nama fail ditambah cap masa kerana TikTok tidak membenarkan nama sama dalam satu akaun iklan.")}</p>
            </details>
          </div>
        )}
        {err && <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{err}</p>}
      </div>
    </Modal>
  );
}

function PushLog() {
  const t = useT();
  const { data, loading, error, reload } = useJson<{ pushes: PushRow[] }>(`${API}?part=pushes`);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  const rows = data?.pushes ?? [];
  if (!rows.length)
    return (
      <div className="glass flex flex-col items-center gap-2 rounded-2xl px-4 py-14 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Send className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
        <p className="text-sm font-semibold text-ink">{t("Tiada rekod tolak")}</p>
      </div>
    );
  const th = "px-3 py-3 font-semibold";
  return (
    <div className="glass overflow-x-auto rounded-2xl">
      <table className="w-full min-w-[820px] text-left text-sm">
        <thead className="border-b border-line text-xs text-muted-fg">
          <tr><th className={th}>{t("Masa")}</th><th className={th}>{t("Video")}</th><th className={th}>{t("Akaun iklan")}</th><th className={th}>{t("Status")}</th><th className={th}>{t("ID video TikTok")}</th><th className={th}>{t("Oleh")}</th></tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="whitespace-nowrap px-3 py-3 text-xs tabular-nums text-muted-fg">{r.at}</td>
              <td className="max-w-[240px] px-3 py-3 text-xs font-semibold text-ink">{r.video_name}</td>
              <td className="px-3 py-3 text-xs"><span className="pv font-semibold text-ink">{r.advertiser_name ?? r.advertiser_id}</span><br /><span className="tabular-nums text-muted-fg">{r.advertiser_id}</span></td>
              <td className="px-3 py-3 text-xs">
                <span className={`chip ${r.status === "success" ? "bg-emerald-100 text-emerald-800" : r.status === "dry_run" ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800"}`}>
                  {r.status === "success" ? t("Berjaya") : r.status === "dry_run" ? t("Mod ujian") : r.status === "blocked" ? t("Disekat") : t("Gagal")}
                </span>
                {r.error && <p className="mt-1 max-w-[260px] text-red-700">{r.error}</p>}
              </td>
              <td className="px-3 py-3 text-xs tabular-nums text-muted-fg">{r.status === "success" ? r.tiktok_video_id ?? "—" : "—"}</td>
              <td className="px-3 py-3 text-xs text-muted-fg">{r.created_by_name ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
