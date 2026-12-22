"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Trash2 } from "lucide-react";

type Level = "green" | "amber" | "red" | "black";
type Reading = {
  t: string; level: Level; raw: Level; cpu: number | null; iowait: number | null; mem_free_mb: number | null;
  active: number; oldest_s: number; timeouts_5m: number; metrics_ok: boolean;
};
type Incident = { id: number; kind: string; level: Level | null; title: string; detail: string | null; at: string };
type Late = { src: "ads" | "shop"; bid: number; brand: string; late_min: number; locked: boolean; last_sync: string | null };
type Data = {
  state: { level: Level; at: string | null; changed_at: string | null; reading: (Reading & { why?: string[]; cpu_used?: number | null; cpu_stale?: boolean }) | null } | null;
  readings: Reading[]; incidents: Incident[]; late: Late[];
};

const LEVEL: Record<Level, { label: string; cls: string; does: string }> = {
  green: { label: "Hijau", cls: "bg-emerald-100 text-emerald-800", does: "Semua kerja berjalan seperti biasa." },
  amber: { label: "Amber", cls: "bg-amber-100 text-amber-900", does: "Back-fill 90 hari dan kerja pembaikan malam ditahan." },
  red: { label: "Merah", cls: "bg-red-100 text-red-800", does: "Segerak penuh jalan ringan (hari ini / semalam sahaja); laluan sejarah dan semakan spend dilangkau." },
  black: { label: "Hitam", cls: "bg-zinc-900 text-white", does: "Segerak penuh dilangkau; pass LIVE setiap giliran kedua." },
};
const KIND: Record<string, string> = {
  level: "Tahap DB", gap: "Jurang semakan", heal: "Pulih sendiri", heal_fail: "Perlu semakan", slow_query: "Query perlahan", wa_retry: "Report WhatsApp", retention: "Retention",
  wa_fail: "WhatsApp akaun", wa_fuse: "Had WhatsApp harian",
};
const n1 = (v: number | null | undefined, unit = "") => (v == null ? "—" : `${v}${unit}`);

/**
 * Admin → Semakan Data → Kesihatan sistem: database level (back-pressure) now and the last hour,
 * each connection's lateness against its schedule, and what the watchdog did (lib/dbHealth.ts, lib/watchdog.ts).
 * Page reads and the WhatsApp report slots never give way at any level.
 */
export default function SystemHealthSection() {
  const [d, setD] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState("");
  const [allReadings, setAllReadings] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/admin/system-health", { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setD(j);
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const clear = async () => {
    if (!confirm("Kosongkan sejarah insiden? Loceng admin akan kembali 0.")) return;
    setClearing(true);
    try {
      await fetch("/api/admin/system-health", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "clear" }) });
      await load();
    } finally {
      setClearing(false);
    }
  };

  const lvl: Level = d?.state?.level ?? "green";
  const r = d?.state?.reading;
  const lateRows = (d?.late ?? []).filter((x) => x.late_min > 0);
  const readings = allReadings ? d?.readings ?? [] : (d?.readings ?? []).slice(0, 10);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="section-title">Kesihatan sistem</h2>
          <p className="text-sm text-muted-fg">
            Setiap minit pangkalan data dibaca (CPU, query aktif, query paling lama, timeout, memori). Bila sibuk, kerja latar
            beralah ikut tahap; halaman brand dan slot report WhatsApp tidak pernah beralah. Tahap turun selepas 2 bacaan sihat.
          </p>
        </div>
        <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={load} disabled={loading}>
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}Muat semula
        </button>
      </div>
      {error && <p className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}

      <div className="glass rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`chip ${LEVEL[lvl].cls}`}>{LEVEL[lvl].label}</span>
          <span className="text-sm text-ink">{LEVEL[lvl].does}</span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
          <Stat k="CPU" v={r?.cpu == null && r?.cpu_stale ? `${n1(r.cpu_used, "%")} (bacaan lepas)` : n1(r?.cpu, "%")} />
          <Stat k="I/O wait" v={n1(r?.iowait, "%")} />
          <Stat k="Memori bebas" v={n1(r?.mem_free_mb, " MB")} />
          <Stat k="Query aktif" v={n1(r?.active)} />
          <Stat k="Query paling lama" v={n1(r?.oldest_s, " s")} />
          <Stat k="Timeout (5 min)" v={n1(r?.timeouts_5m)} />
        </div>
        <p className="mt-2 text-xs text-muted-fg">
          Bacaan terakhir {d?.state?.at ?? "—"} MYT{d?.state?.changed_at ? ` · tahap berubah ${d.state.changed_at}` : ""}
          {r && !r.metrics_ok ? " · metrik mesin tidak dapat dibaca (CPU/memori kosong)" : ""}
          {r?.why?.length ? ` · sebab: ${r.why.join(" · ")}` : ""}
        </p>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="glass overflow-x-auto rounded-2xl">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <h3 className="text-sm font-semibold text-ink">Bacaan sejam lepas</h3>
            {(d?.readings?.length ?? 0) > 10 && (
              <button className="chip cursor-pointer bg-primary/10 text-primary" onClick={() => setAllReadings((v) => !v)}>
                {allReadings ? "10 terkini" : `Semua (${d?.readings.length})`}
              </button>
            )}
          </div>
          <table className="w-full min-w-[520px] text-xs">
            <thead className="text-left uppercase tracking-wide text-muted-fg">
              <tr>
                {["Masa", "Tahap", "CPU", "I/O", "Memori", "Aktif", "Paling lama", "Timeout"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {readings.length === 0 ? (
                <tr><td colSpan={8} className="px-3 py-4 text-center text-muted-fg">{loading ? "Loading…" : "Tiada bacaan lagi."}</td></tr>
              ) : readings.map((x, i) => (
                <tr key={i} className="border-t border-line/60 tabular-nums">
                  <td className="px-3 py-1.5">{x.t}</td>
                  <td className="px-3 py-1.5"><span className={`chip ${LEVEL[x.level].cls}`}>{LEVEL[x.level].label}</span></td>
                  <td className="px-3 py-1.5">{n1(x.cpu, "%")}</td>
                  <td className="px-3 py-1.5">{n1(x.iowait, "%")}</td>
                  <td className="px-3 py-1.5">{n1(x.mem_free_mb, " MB")}</td>
                  <td className="px-3 py-1.5">{x.active}</td>
                  <td className="px-3 py-1.5">{x.oldest_s} s</td>
                  <td className="px-3 py-1.5">{x.timeouts_5m}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="glass overflow-x-auto rounded-2xl">
          <div className="border-b border-line px-3 py-2">
            <h3 className="text-sm font-semibold text-ink">Lewat dari jadual (minit)</h3>
            <p className="text-xs text-muted-fg">
              Masa sejak segerak terakhir tolak kekerapan jadualnya. Lebih 15 min → didahulukan; lebih 45 min → perlu semakan.
            </p>
          </div>
          <table className="w-full min-w-[420px] text-xs">
            <thead className="text-left uppercase tracking-wide text-muted-fg">
              <tr>{["Brand", "Sumber", "Lewat (min)", "Segerak terakhir"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
            </thead>
            <tbody>
              {lateRows.length === 0 ? (
                <tr><td colSpan={4} className="px-3 py-4 text-center text-emerald-700">{loading ? "Loading…" : "Semua sambungan ikut jadual."}</td></tr>
              ) : lateRows.map((x) => (
                <tr key={`${x.src}:${x.bid}`} className={`border-t border-line/60 tabular-nums ${x.late_min >= 45 ? "bg-danger/[0.05]" : x.late_min >= 15 ? "bg-amber-50" : ""}`}>
                  <td className="px-3 py-1.5 font-semibold text-ink">{x.brand}</td>
                  <td className="px-3 py-1.5">{x.src === "ads" ? "GMV Max" : "Seller Center"}{x.locked ? " · sedang segerak" : ""}</td>
                  <td className="px-3 py-1.5">{x.late_min}</td>
                  <td className="px-3 py-1.5">{x.last_sync ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="glass overflow-x-auto rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
          <h3 className="text-sm font-semibold text-ink">Sejarah insiden ({d?.incidents?.length ?? 0})</h3>
          <button type="button" className="btn-ghost !py-1 text-xs" onClick={clear} disabled={clearing || !d?.incidents?.length}>
            {clearing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}Kosongkan sejarah
          </button>
        </div>
        <table className="w-full min-w-[640px] text-xs">
          <thead className="text-left uppercase tracking-wide text-muted-fg">
            <tr>{["Masa (MYT)", "Jenis", "Perkara", "Butiran"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {(d?.incidents ?? []).length === 0 ? (
              <tr><td colSpan={4} className="px-3 py-4 text-center text-muted-fg">{loading ? "Loading…" : "Tiada insiden."}</td></tr>
            ) : d!.incidents.map((x) => (
              <tr key={x.id} className={`border-t border-line/60 align-top ${x.level === "red" || x.level === "black" || x.kind === "heal_fail" ? "bg-danger/[0.04]" : ""}`}>
                <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{x.at}</td>
                <td className="whitespace-nowrap px-3 py-1.5">
                  {x.level ? <span className={`chip ${LEVEL[x.level].cls}`}>{KIND[x.kind] ?? x.kind}</span> : <span className="chip bg-zinc-100 text-zinc-700">{KIND[x.kind] ?? x.kind}</span>}
                </td>
                <td className="px-3 py-1.5 font-semibold text-ink">{x.title}</td>
                <td className="px-3 py-1.5 text-muted-fg">{x.detail ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-xl bg-white/60 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wide text-muted-fg">{k}</div>
      <div className="font-semibold tabular-nums text-ink">{v}</div>
    </div>
  );
}
