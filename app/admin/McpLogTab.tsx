"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Bot, Loader2, RefreshCw } from "lucide-react";

/**
 * Admin → Log MCP: what brands ask their AI to do through the brand MCP (/api/mcp), from brand_mcp_calls.
 * The "Permintaan tiada alat" list (report_missing_capability + unknown tools) is the to-do list for new tools.
 */
type Brand = { id: number; staff_id: string; calls: number; failed: number; tools: number; with_request: number; last_at: string };
type Tool = { tool: string; calls: number; failed: number; avg_ms: number | null; brands: number };
type Call = {
  id: number; created_at: string; staff_id: string; key_name?: string; tool: string; ok?: boolean; error: string | null;
  user_request: string | null; args: unknown; result_rows?: number | null; result_bytes?: number | null; ms?: number | null; client?: string | null;
};
type Resp = { days: number; brand: number | null; brands: Brand[]; tools: Tool[]; missing: Call[]; recent: Call[] };

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" });
const argLine = (a: unknown) =>
  !a || typeof a !== "object" ? "" : Object.entries(a as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ").slice(0, 240);

export default function McpLogTab() {
  const [days, setDays] = useState(30);
  const [brand, setBrand] = useState<number | null>(null);
  const [d, setD] = useState<Resp | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const r = await fetch(`/api/admin/mcp-log?days=${days}${brand ? `&brand=${brand}` : ""}`, { cache: "no-store" });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) throw new Error(j?.error || `HTTP ${r.status}`);
      setD(j);
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, [days, brand]);
  useEffect(() => { void load(); }, [load]);

  const th = "py-1.5 pr-3 text-left font-semibold";
  return (
    <div className="space-y-4">
      <div className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-lg font-extrabold text-ink"><Bot className="h-5 w-5" aria-hidden="true" />Log MCP (AI brand)</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <select className="input !py-1.5" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Tempoh">
              {[1, 7, 30, 90, 180].map((n) => <option key={n} value={n}>{n} hari</option>)}
            </select>
            <select className="input !py-1.5" value={brand ?? ""} onChange={(e) => setBrand(e.target.value ? Number(e.target.value) : null)} aria-label="Brand">
              <option value="">Semua brand</option>
              {(d?.brands ?? []).map((b) => <option key={b.id} value={b.id}>{b.staff_id}</option>)}
            </select>
            <button type="button" className="btn-ghost !px-3 !py-1.5" onClick={load} disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}Muat semula
            </button>
          </div>
        </div>
        <p className="mt-1 text-xs text-muted-fg">
          Setiap panggilan AI brand: alat, butiran, permintaan pengguna (seperti yang AI hantar dalam user_request) dan hasil. Brand diberitahu dalam kad MCP bahawa panggilan direkod.
        </p>
        {err && <p className="mt-2 flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger" role="alert"><AlertCircle className="h-4 w-4" aria-hidden="true" />{err}</p>}
        {d && d.recent.length === 0 && <p className="mt-3 text-sm text-muted-fg">Tiada panggilan MCP dalam tempoh ini.</p>}
      </div>

      {d && d.brands.length > 0 && (
        <div className="card overflow-x-auto p-4">
          <h3 className="mb-2 font-bold text-ink">Ikut brand</h3>
          <table className="w-full min-w-[560px] text-xs">
            <thead className="uppercase tracking-wide text-muted-fg"><tr>
              <th className={th}>Brand</th><th className={th}>Panggilan</th><th className={th}>Gagal</th><th className={th}>Alat berbeza</th>
              <th className={th}>Ada permintaan</th><th className={th}>Terakhir</th>
            </tr></thead>
            <tbody>{d.brands.map((b) => (
              <tr key={b.id} className="border-t border-line">
                <td className="py-1.5 pr-3 font-semibold">{b.staff_id}</td><td className="py-1.5 pr-3 tabular-nums">{b.calls}</td>
                <td className="py-1.5 pr-3 tabular-nums">{b.failed}</td><td className="py-1.5 pr-3 tabular-nums">{b.tools}</td>
                <td className="py-1.5 pr-3 tabular-nums">{b.with_request}</td><td className="py-1.5 pr-3">{when(b.last_at)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}

      {d && d.missing.length > 0 && (
        <div className="card p-4">
          <h3 className="mb-1 font-bold text-ink">Permintaan tiada alat ({d.missing.length})</h3>
          <p className="mb-2 text-xs text-muted-fg">Senarai kerja untuk alat baharu: AI melaporkan permintaan yang tiada alat, atau cuba alat yang tidak wujud.</p>
          <ul className="divide-y divide-line text-xs">{d.missing.map((c) => (
            <li key={c.id} className="py-2">
              <p className="text-muted-fg">{when(c.created_at)} · <b className="text-ink">{c.staff_id}</b> · <code>{c.tool}</code>{c.error === "unknown tool" ? " (alat tidak wujud)" : ""}</p>
              {c.user_request && <p className="mt-0.5 text-ink [overflow-wrap:anywhere]">“{c.user_request}”</p>}
              {argLine(c.args) && <p className="mt-0.5 font-mono text-[11px] text-muted-fg [overflow-wrap:anywhere]">{argLine(c.args)}</p>}
            </li>
          ))}</ul>
        </div>
      )}

      {d && d.tools.length > 0 && (
        <div className="card overflow-x-auto p-4">
          <h3 className="mb-2 font-bold text-ink">Alat</h3>
          <table className="w-full min-w-[480px] text-xs">
            <thead className="uppercase tracking-wide text-muted-fg"><tr>
              <th className={th}>Alat</th><th className={th}>Panggilan</th><th className={th}>Gagal</th><th className={th}>Purata ms</th><th className={th}>Brand</th>
            </tr></thead>
            <tbody>{d.tools.map((x) => (
              <tr key={x.tool} className="border-t border-line">
                <td className="py-1.5 pr-3"><code>{x.tool}</code></td><td className="py-1.5 pr-3 tabular-nums">{x.calls}</td>
                <td className="py-1.5 pr-3 tabular-nums">{x.failed}</td><td className="py-1.5 pr-3 tabular-nums">{x.avg_ms ?? "—"}</td>
                <td className="py-1.5 pr-3 tabular-nums">{x.brands}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}

      {d && d.recent.length > 0 && (
        <div className="card p-4">
          <h3 className="mb-2 font-bold text-ink">Panggilan terkini ({d.recent.length})</h3>
          <ul className="divide-y divide-line text-xs">{d.recent.map((c) => (
            <li key={c.id} className="py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="tabular-nums text-muted-fg">{when(c.created_at)}</span>
                <b>{c.staff_id}</b>
                <code className="rounded bg-ink/5 px-1.5 py-0.5">{c.tool}</code>
                <span className={`rounded-full px-2 py-0.5 font-semibold ${c.ok ? "bg-emerald-100 text-emerald-900" : "bg-red-100 text-red-900"}`}>{c.ok ? "OK" : "Gagal"}</span>
                {c.result_rows != null && <span className="text-muted-fg">{c.result_rows} baris</span>}
                {c.ms != null && <span className="text-muted-fg">{c.ms} ms</span>}
                {c.key_name && <span className="text-muted-fg">· {c.key_name}</span>}
                {c.client && <span className="truncate text-muted-fg" title={c.client}>· {c.client.slice(0, 40)}</span>}
              </div>
              {c.user_request && <p className="mt-0.5 text-ink [overflow-wrap:anywhere]">“{c.user_request}”</p>}
              {argLine(c.args) && <p className="mt-0.5 font-mono text-[11px] text-muted-fg [overflow-wrap:anywhere]">{argLine(c.args)}</p>}
              {!c.ok && c.error && <p className="mt-0.5 text-danger [overflow-wrap:anywhere]">{c.error}</p>}
            </li>
          ))}</ul>
        </div>
      )}
    </div>
  );
}
