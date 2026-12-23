"use client";

import { useMemo, useState } from "react";

export type HealthRow = {
  brand_user_id: number; brand: string; staff_id: string | null;
  source: "gmvmax" | "shop"; job: "full" | "live" | "history" | "repair" | "recon" | "week" | "deep" | "recent" | "gap" | "cre_backlog" | "cinfo";
  last_ok: string | null; last_run: string | null; last_fail: string | null;
  consec_fails: number; partial: boolean;
  last_kind: "token" | "scope" | "rate" | "other" | null; last_code: string | null; last_error: string | null;
  alerts: { kind: "fails" | "stale" | "token"; detail: string | null; opened: string }[] | null;
};
export type AlertLog = {
  id: number; brand_user_id: number; brand: string; source: HealthRow["source"]; job: HealthRow["job"];
  kind: "fails" | "stale" | "token"; detail: string | null; opened: string; resolved: string | null;
};

const SOURCE: Record<HealthRow["source"], string> = { gmvmax: "GMV Max", shop: "Seller Center" };
const JOB: Record<HealthRow["job"], string> = {
  full: "Segerak penuh (10 min)",
  live: "LIVE (2 min)",
  history: "Sejarah",
  repair: "Pembaikan malam",
  recon: "Semakan spend",
  week: "Tarik semula 7 hari",
  deep: "Produk & kreatif",
  recent: "Hari terkini",
  gap: "Tarik semula jurang",
  cre_backlog: "Kreatif tertunggak",
  cinfo: "Info kempen",
};
const KIND: Record<NonNullable<HealthRow["last_kind"]>, string> = {
  token: "Token", scope: "Skop", rate: "Had kadar", other: "Lain-lain",
};
const ALERT: Record<AlertLog["kind"], string> = {
  fails: "Gagal berturut-turut", stale: "Tiada kejayaan", token: "Perlu sambung semula",
};
type Status = "fail" | "warn" | "ok";
const STATUS: Record<Status, { label: string; cls: string }> = {
  fail: { label: "Gagal", cls: "bg-danger/10 text-danger" },
  warn: { label: "Amaran", cls: "bg-amber-100 text-amber-700" },
  ok: { label: "OK", cls: "bg-emerald-100 text-emerald-700" },
};
const statusOf = (r: HealthRow): Status =>
  r.alerts?.length ? "fail" : r.consec_fails > 0 || r.partial ? "warn" : "ok";

/**
 * Admin → Semakan Data → Kesihatan Sync: one row per brand × source × job with the last success
 * (MYT), failures in a row and the last error; open alerts first. Rules in lib/syncHealth.ts.
 */
export default function SyncHealthSection({ health, alertLog, loading }: {
  health: HealthRow[]; alertLog: AlertLog[]; loading: boolean;
}) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const rank: Record<Status, number> = { fail: 0, warn: 1, ok: 2 };
    return health
      .map((r) => ({ r, s: statusOf(r) }))
      .sort((a, b) => rank[a.s] - rank[b.s] || a.r.brand.localeCompare(b.r.brand));
  }, [health]);
  const counts = useMemo(() => {
    const c = { fail: 0, warn: 0, ok: 0 };
    for (const x of rows) c[x.s]++;
    return c;
  }, [rows]);
  const list = all ? rows : rows.filter((x) => x.s !== "ok");
  const open = alertLog.filter((a) => !a.resolved).length;

  return (
    <div className="space-y-3">
      <div className="min-w-0">
        <h2 className="section-title">Kesihatan Sync</h2>
        <p className="text-sm text-muted-fg">
          Setiap segerak TikTok dicatat ikut brand, sumber dan kerja. <b>Gagal</b> = amaran terbuka: 3 kali gagal
          berturut-turut, tiada segerak berjaya lebih 30 minit (LIVE: lebih 15 minit semasa LIVE berjalan), atau token
          perlu disambung semula. Amaran tutup sendiri bila segerak seterusnya berjaya.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {(["fail", "warn", "ok"] as const).map((s) => (
          <span key={s} className={`chip ${STATUS[s].cls}`}>{STATUS[s].label} ({counts[s]})</span>
        ))}
        <button className="chip cursor-pointer bg-primary/10 text-primary" onClick={() => setAll((v) => !v)}>
          {all ? "Tunjuk yang bermasalah sahaja" : `Tunjuk semua (${rows.length})`}
        </button>
      </div>

      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted-fg">
            <tr>
              <th className="px-3 py-3 font-semibold">Status</th>
              <th className="px-3 py-3 font-semibold">Brand</th>
              <th className="px-3 py-3 font-semibold">Sumber</th>
              <th className="px-3 py-3 font-semibold">Kerja</th>
              <th className="px-3 py-3 font-semibold">Berjaya terakhir (MYT)</th>
              <th className="px-3 py-3 text-right font-semibold">Gagal berturut</th>
              <th className="px-3 py-3 font-semibold">Ralat terakhir</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-muted-fg">Loading…</td></tr>
            ) : list.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-emerald-700">Semua segerak sihat.</td></tr>
            ) : list.map(({ r, s }) => (
              <tr key={`${r.brand_user_id}|${r.source}|${r.job}`}
                className={`border-b border-line/60 align-top last:border-0 ${s === "fail" ? "bg-danger/[0.04]" : ""}`}>
                <td className="px-3 py-2"><span className={`chip ${STATUS[s].cls}`}>{STATUS[s].label}</span></td>
                <td className="whitespace-nowrap px-3 py-2 font-semibold text-ink">{r.brand}</td>
                <td className="whitespace-nowrap px-3 py-2">{SOURCE[r.source]}</td>
                <td className="whitespace-nowrap px-3 py-2">{JOB[r.job]}</td>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{r.last_ok ?? "—"}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${r.consec_fails >= 3 ? "font-semibold text-danger" : ""}`}>{r.consec_fails}</td>
                <td className="min-w-[280px] px-3 py-2 text-xs">
                  {r.alerts?.map((a) => (
                    <div key={a.kind} className="mb-1 text-danger">
                      <b>{ALERT[a.kind]}</b> · sejak {a.opened}{a.detail ? ` — ${a.detail}` : ""}
                    </div>
                  ))}
                  {r.last_error ? (
                    <div className="break-words text-muted-fg">
                      {r.last_kind && <span className="chip mr-1 bg-ink/5 text-ink">{KIND[r.last_kind]}{r.last_code ? ` ${r.last_code}` : ""}</span>}
                      {r.last_fail && <span className="font-mono">{r.last_fail} · </span>}
                      {r.partial && !r.consec_fails && <span className="text-amber-700">separa: </span>}
                      {r.last_error}
                    </div>
                  ) : !r.alerts?.length && <span className="text-muted-fg">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {alertLog.length > 0 && (
        <details className="glass rounded-2xl p-4">
          <summary className="cursor-pointer text-sm font-bold text-ink">
            Sejarah amaran 30 hari ({alertLog.length}{open ? `, ${open} terbuka` : ""})
          </summary>
          <ul className="mt-2 space-y-1 text-sm">
            {alertLog.map((a) => (
              <li key={a.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className={`chip ${a.resolved ? "bg-emerald-100 text-emerald-700" : "bg-danger/10 text-danger"}`}>
                  {a.resolved ? "Selesai" : "Terbuka"}
                </span>
                <span className="font-semibold text-ink">{a.brand}</span>
                <span className="text-muted-fg">{SOURCE[a.source]} · {JOB[a.job]} · {ALERT[a.kind]}</span>
                <span className="font-mono text-xs text-muted-fg">{a.opened}{a.resolved ? ` → ${a.resolved}` : ""}</span>
                {a.detail && <span className="min-w-0 break-words text-xs text-muted-fg">{a.detail}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
