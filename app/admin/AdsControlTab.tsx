"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, FlaskConical, Loader2, OctagonX, RefreshCw, Zap } from "lucide-react";
import { confirmDialog } from "@/lib/swal";

/**
 * Admin → Kawalan Iklan: server write mode (ADS_WRITE_MODE), the kill switch that stops every
 * ads write for all brands at once, each brand's own switches (Sambungan: GMV Max / TTAM) and scope,
 * and the audit log of every brand (newest 300).
 */

const onOff = (on: boolean) =>
  on ? <span className="chip bg-emerald-100 text-emerald-700">HIDUP</span> : <span className="chip bg-slate-100 text-slate-700">MATI</span>;

type Brand = {
  brand_user_id: number; name: string; staff_id: string | null; gmv_enabled: boolean; smart_enabled: boolean; updated_at: string | null;
  gmv_scope_ok: boolean | null; smart_scope_ok: boolean | null;
};
type Audit = {
  id: number; at: string; brand: string; actor_name: string; actor_role: string; platform: string; advertiser_id: string | null;
  object_id: string | null; object_name: string | null; action: string; before: unknown; after: unknown;
  mode: string; status: string; response_code: number | null; response_message: string | null; request_id: string | null;
};
type Data = {
  mode: "off" | "dry_run" | "live"; live_brands?: number[]; all_live?: boolean; test_brands?: number[];
  open_actions?: { key: string; label: string }[]; kill: boolean; brands: Brand[]; audit: Audit[];
};

const STATUS: Record<string, [string, string]> = {
  dry_run: ["Ujian", "bg-amber-100 text-amber-800"], ok: ["Berjaya", "bg-emerald-100 text-emerald-700"],
  error: ["Gagal", "bg-danger/10 text-danger"], blocked: ["Disekat", "bg-slate-100 text-slate-700"],
};
const ACTION: Record<string, string> = {
  status: "Status", delete: "Padam", budget_roi: "Bajet & ROI", rename: "Nama", auto_budget: "Auto bajet", promotion_days: "Hari promosi", control_toggle: "Suis kawalan iklan",
};
const scopeCell = (v: boolean | null) =>
  v == null ? <span className="text-muted-fg">belum disemak</span>
    : v ? <span className="text-emerald-700">OK</span> : <span className="font-semibold text-danger">Perlu sambung semula</span>;
const short = (v: unknown) => (v == null ? "—" : JSON.stringify(v).slice(0, 160));

export default function AdsControlTab() {
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const r = await fetch("/api/admin/ads-control", { cache: "no-store" });
      if (!r.ok) throw new Error();
      setD(await r.json());
    } catch {
      setErr("Tidak dapat memuatkan kawalan iklan.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const setKill = async (kill: boolean) => {
    const ok = await confirmDialog({
      title: kill ? "Hentikan semua kawalan iklan?" : "Buka semula kawalan iklan?",
      text: kill
        ? "Semua tindakan iklan untuk SEMUA brand akan disekat serta-merta sehingga dibuka semula."
        : "Brand yang menghidupkan suis kawalan iklan boleh membuat tindakan semula.",
      confirmText: kill ? "Hentikan" : "Buka semula",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await fetch("/api/admin/ads-control", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kill }),
      });
      if (!r.ok) throw new Error();
      await load();
    } catch {
      setErr("Gagal menukar suis henti.");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !d) {
    return <div className="flex items-center gap-2 py-10 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading…</div>;
  }
  if (!d) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">
        <AlertCircle className="h-4 w-4" aria-hidden="true" /><span className="flex-1">{err}</span>
        <button type="button" className="btn-ghost !py-1" onClick={load}>Cuba lagi</button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-extrabold text-ink">Kawalan Iklan</h2>
          <button type="button" className="btn-ghost !py-1.5 text-xs" onClick={load} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />Muat semula
          </button>
        </div>
        {err && <p className="text-sm text-danger">{err}</p>}
        {!!d.open_actions?.length && (
          <div className="rounded-lg bg-white/70 px-3 py-2 text-sm">
            <p className="font-semibold text-ink">Tindakan dibuka (terbukti live) — lain-lain: "Akan dibuka selepas ujian"; Peraturan Auto tidak bertindak sendiri</p>
            <ul className="mt-1 grid gap-x-4 gap-y-0.5 text-xs text-muted-fg sm:grid-cols-2">
              {d.open_actions.map((a) => <li key={a.key}><code className="text-ink">{a.key}</code> — {a.label}</li>)}
            </ul>
          </div>
        )}
        {d.mode === "live" ? (
          <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">
            <Zap className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Mod pelayan: <b>live</b> — brand live (env ADS_WRITE_LIVE_BRANDS):{" "}
              <b>{d.all_live ? "SEMUA brand (bukan demo)" : d.live_brands?.length
                ? d.live_brands.map((id) => d.brands.find((b) => Number(b.brand_user_id) === id)?.name ?? `#${id}`).join(", ")
                : "tiada"}</b>.{!d.all_live && " Brand lain kekal mod ujian (direkod sahaja)."}
              {" "}Brand ujian (semua tindakan, env ADS_WRITE_TEST_BRANDS):{" "}
              <b>{d.test_brands?.length
                ? d.test_brands.map((id) => d.brands.find((b) => Number(b.brand_user_id) === id)?.name ?? `#${id}`).join(", ")
                : "tiada"}</b>.
            </span>
          </p>
        ) : (
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            Mod pelayan: <b>{d.mode}</b> — {d.mode === "off" ? "semua tindakan dimatikan." : "tiada perubahan dihantar ke TikTok; tindakan hanya direkod dalam log."}
            {" "}Tukar melalui env ADS_WRITE_MODE di Vercel.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line px-3 py-2">
          <OctagonX className={`h-5 w-5 ${d.kill ? "text-danger" : "text-muted-fg"}`} aria-hidden="true" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-semibold text-ink">Suis henti (semua brand): {d.kill ? "AKTIF — semua tindakan disekat" : "tidak aktif"}</p>
            <p className="text-muted-fg">Menyekat setiap tindakan iklan untuk semua brand serta-merta.</p>
          </div>
          <button type="button" className={`btn !py-2 ${d.kill ? "" : "!bg-red-600 hover:!bg-red-700"}`} disabled={busy} onClick={() => setKill(!d.kill)}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{d.kill ? "Buka semula" : "Hentikan semua"}
          </button>
        </div>
      </section>

      <section className="card overflow-x-auto">
        <h3 className="mb-2 font-bold text-ink">Brand ({d.brands.length})</h3>
        <table className="w-full min-w-[680px] text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-muted-fg">
              <th className="py-1.5 pr-3">Brand</th><th className="py-1.5 pr-3">Kawalan GMV Max</th><th className="py-1.5 pr-3">Kawalan TTAM</th>
              <th className="py-1.5 pr-3">Skop GMV Max</th><th className="py-1.5 pr-3">Skop Smart+</th><th className="py-1.5">Dikemas kini</th>
            </tr>
          </thead>
          <tbody>
            {d.brands.map((b) => (
              <tr key={b.brand_user_id} className="border-t border-line">
                <td className="py-1.5 pr-3 font-semibold text-ink">{b.name}{b.staff_id ? <span className="font-normal text-muted-fg"> · {b.staff_id}</span> : null}</td>
                <td className="py-1.5 pr-3">{onOff(b.gmv_enabled)}</td>
                <td className="py-1.5 pr-3">{onOff(b.smart_enabled)}</td>
                <td className="py-1.5 pr-3">{scopeCell(b.gmv_scope_ok)}</td>
                <td className="py-1.5 pr-3">{scopeCell(b.smart_scope_ok)}</td>
                <td className="py-1.5 text-muted-fg">{b.updated_at ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted-fg">Suis brand ditukar di tab Sambungan brand itu (admin boleh buka dashboard sebagai brand).</p>
      </section>

      <section className="card overflow-x-auto">
        <h3 className="mb-2 font-bold text-ink">Log tindakan (300 terkini)</h3>
        {!d.audit.length ? <p className="text-sm text-muted-fg">Belum ada tindakan.</p> : (
          <table className="w-full min-w-[900px] text-xs">
            <thead>
              <tr className="text-left uppercase tracking-wide text-muted-fg">
                <th className="py-1.5 pr-2">Masa (MYT)</th><th className="py-1.5 pr-2">Brand</th><th className="py-1.5 pr-2">Oleh</th>
                <th className="py-1.5 pr-2">Akaun / objek</th><th className="py-1.5 pr-2">Tindakan</th><th className="py-1.5 pr-2">Sebelum → selepas</th>
                <th className="py-1.5 pr-2">Mod</th><th className="py-1.5">Keputusan</th>
              </tr>
            </thead>
            <tbody>
              {d.audit.map((a) => {
                const [label, cls] = STATUS[a.status] ?? [a.status, "bg-slate-100 text-slate-700"];
                return (
                  <tr key={a.id} className="border-t border-line align-top">
                    <td className="py-1.5 pr-2 whitespace-nowrap">{a.at}</td>
                    <td className="py-1.5 pr-2">{a.brand}</td>
                    <td className="py-1.5 pr-2">{a.actor_name} <span className="text-muted-fg">({a.actor_role})</span></td>
                    <td className="py-1.5 pr-2">
                      {a.advertiser_id ?? "—"}<br /><span className="text-muted-fg">{a.object_name ?? a.object_id ?? ""}</span>
                    </td>
                    <td className="py-1.5 pr-2">{ACTION[a.action] ?? a.action}<br /><span className="text-muted-fg">{a.platform}</span></td>
                    <td className="max-w-[280px] break-all py-1.5 pr-2 font-mono text-[11px]">{short(a.before)} → {short(a.after)}</td>
                    <td className="py-1.5 pr-2">{a.mode}</td>
                    <td className="py-1.5">
                      <span className={`chip ${cls}`}>{label}</span>
                      {a.response_message && <p className="mt-0.5 text-muted-fg">{a.response_code != null ? `(${a.response_code}) ` : ""}{a.response_message}</p>}
                      {a.request_id && <p className="font-mono text-[10px] text-muted-fg">{a.request_id}</p>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
