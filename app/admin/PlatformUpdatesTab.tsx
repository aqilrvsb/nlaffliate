"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CalendarClock, ExternalLink, Loader2, Newspaper, RefreshCw } from "lucide-react";

/**
 * Admin → Update TikTok: the daily watchlog of TikTok's official API changes (lib/platformUpdates.ts).
 * Read automatically at 08:15 every morning; the admin marks each entry (perlu dibuat / siap / tak perlu) with a note.
 */
type Item = {
  id: number; source: string; date: string | null; deadline: string | null; category: string | null; title: string; body: string; action: string | null;
  url: string | null; relevant: boolean; status: string; note: string | null; seen_at: string; days?: number;
};
type Source = { source: string; last_try_at: string | null; last_ok_at: string | null; entries: number | null; added: number | null; error: string | null };
type Resp = { fresh: number; sources: Source[]; upcoming: Item[]; items: Item[] };

const SOURCE: Record<string, string> = { breaking: "Perubahan wajib", marketing: "TikTok Marketing API", mcp: "TikTok Ads MCP", shop: "TikTok Shop API" };
const STATUS: Record<string, string> = { new: "Baharu", todo: "Perlu dibuat", done: "Siap", skip: "Tak perlu", old: "Lama" };
const TONE: Record<string, string> = {
  new: "bg-danger/10 text-danger", todo: "bg-amber-100 text-amber-800", done: "bg-green-100 text-green-800", skip: "bg-muted text-muted-fg", old: "bg-muted text-muted-fg",
};
const dmy = (d: string | null) => (d ? d.split("-").reverse().join("/") : "—");
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" }) : "belum pernah";

function Entry({ x, onSaved }: { x: Item; onSaved: () => void }) {
  const [note, setNote] = useState(x.note ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = async (status: string) => {
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/admin/platform-updates", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "set", id: x.id, status, note }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      onSaved();
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-fg">
        <span className={`rounded-full px-2 py-0.5 font-semibold ${TONE[x.status] ?? ""}`}>{STATUS[x.status] ?? x.status}</span>
        {x.relevant && <span className="rounded-full bg-primary/10 px-2 py-0.5 font-semibold text-primary">Berkaitan sistem kita</span>}
        <span>{SOURCE[x.source] ?? x.source}{x.category ? ` · ${x.category}` : ""}</span>
        <span className="tabular-nums">{x.deadline ? `Berkuat kuasa ${dmy(x.deadline)}` : dmy(x.date)}</span>
        {x.days != null && <b className={x.days <= 30 ? "text-danger" : "text-ink"}>{x.days === 0 ? "hari ini" : `${x.days} hari lagi`}</b>}
      </div>
      <p className="mt-1 font-semibold text-ink [overflow-wrap:anywhere]">{x.title}</p>
      {x.note && <p className="mt-1 whitespace-pre-line rounded-lg bg-muted px-3 py-2 text-xs text-ink"><b>Nota kita:</b> {x.note}</p>}
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer py-1 text-primary">Baca penuh & kemas kini</summary>
        {x.body && <p className="mt-1 whitespace-pre-line text-muted-fg [overflow-wrap:anywhere]">{x.body}</p>}
        {x.action && <p className="mt-2 whitespace-pre-line text-ink [overflow-wrap:anywhere]"><b>Apa perlu dibuat (TikTok):</b>{"\n"}{x.action}</p>}
        {x.url && (
          <a href={x.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-primary underline">
            Halaman rasmi<ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        )}
        <textarea className="input mt-2 w-full" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="Nota kita: kesan pada sistem, apa yang nak dibina…" aria-label="Nota" />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {["todo", "done", "skip"].map((s) => (
            <button key={s} type="button" className="btn-ghost !px-3 !py-1.5" disabled={busy} onClick={() => set(s)}>{STATUS[s]}</button>
          ))}
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-label="Menyimpan" />}
          {err && <span className="text-danger" role="alert">{err}</span>}
        </div>
      </details>
    </li>
  );
}

export default function PlatformUpdatesTab({ onCount }: { onCount?: (n: number) => void }) {
  const [source, setSource] = useState("");
  const [show, setShow] = useState("open");
  const [d, setD] = useState<Resp | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<"" | "load" | "run">("");

  const load = useCallback(async () => {
    setBusy("load");
    setErr("");
    try {
      const r = await fetch(`/api/admin/platform-updates?show=${show}&source=${source}`, { cache: "no-store" });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) throw new Error(j?.error || `HTTP ${r.status}`);
      setD(j);
      onCount?.(Number(j.fresh) || 0);
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy("");
    }
  }, [show, source, onCount]);
  useEffect(() => { void load(); }, [load]);

  const run = async () => {
    setBusy("run");
    setErr("");
    try {
      const r = await fetch("/api/admin/platform-updates", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "run" }) });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      await load();
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-lg font-extrabold text-ink"><Newspaper className="h-5 w-5" aria-hidden="true" />Update TikTok</h2>
          <button type="button" className="btn-ghost !px-3 !py-1.5 text-sm" onClick={run} disabled={!!busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}Semak sekarang
          </button>
        </div>
        <p className="mt-1 text-xs text-muted-fg">Sistem membaca halaman rasmi TikTok setiap pagi pukul 8:15. Entri baharu muncul di sini dengan tanda merah di menu.</p>
        {err && <p className="mt-2 flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger" role="alert"><AlertCircle className="h-4 w-4" aria-hidden="true" />{err}</p>}
        {d && (
          <ul className="mt-3 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
            {Object.keys(SOURCE).map((k) => {
              const s = d.sources.find((v) => v.source === k);
              return (
                <li key={k} className="rounded-lg border border-line p-2">
                  <b className="text-ink">{SOURCE[k]}</b>
                  <p className="text-muted-fg">Berjaya dibaca: {when(s?.last_ok_at ?? null)}</p>
                  {s?.error ? <p className="text-danger [overflow-wrap:anywhere]">Bacaan terakhir tak berjaya: {s.error}</p>
                    : <p className="text-muted-fg">{s ? `${s.added ?? 0} baharu pada bacaan terakhir` : "Belum dibaca"}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {d && d.upcoming.length > 0 && (
        <div className="card p-4">
          <h3 className="flex items-center gap-2 font-bold text-ink"><CalendarClock className="h-4 w-4" aria-hidden="true" />Tarikh wajib akan datang ({d.upcoming.length})</h3>
          <ul className="divide-y divide-line">{d.upcoming.map((x) => <Entry key={`${x.id}-${x.status}-${x.note ?? ""}`} x={x} onSaved={load} />)}</ul>
        </div>
      )}

      <div className="card p-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <h3 className="mr-auto font-bold text-ink">Senarai kemas kini</h3>
          <select className="input !w-auto !py-1.5" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Sumber">
            <option value="">Semua sumber</option>
            {Object.entries(SOURCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className="input !w-auto !py-1.5" value={show} onChange={(e) => setShow(e.target.value)} aria-label="Status">
            <option value="open">Belum selesai</option>
            <option value="all">Semua</option>
          </select>
        </div>
        {!d && !err && <p className="mt-3 flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Memuatkan…</p>}
        {d && d.items.length === 0 && <p className="mt-3 text-sm text-muted-fg">Tiada kemas kini yang belum disemak.</p>}
        {d && d.items.length > 0 && <ul className="mt-1 divide-y divide-line">{d.items.map((x) => <Entry key={`${x.id}-${x.status}-${x.note ?? ""}`} x={x} onSaved={load} />)}</ul>}
      </div>
    </div>
  );
}
