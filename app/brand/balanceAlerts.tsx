"use client";

/**
 * Sambungan → "Amaran baki rendah" (WP-01). Per ad account: switch the alert on, choose a floor in RM or in days
 * of spend left, and see the last reading. The cron re-reads enabled accounts about once an hour; a drop below the
 * floor posts one bell item (and the brand webhook line). Settings live in our DB only — nothing is sent to TikTok.
 */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BellRing, CheckCircle2, ExternalLink, Loader2, RefreshCw, Wallet } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { fmtNum, fmtRM } from "@/lib/format";
import { toast } from "@/lib/swal";
import type { BalMode, BalRow } from "@/lib/adsBalance";
import { ErrorBox, useJson } from "./kit";

type Resp = {
  demo: boolean; connected: boolean; rows: BalRow[];
  limits: { rmMax: number; daysMax: number; defaultRm: number; defaultDays: number };
};
type Draft = { mode: BalMode; threshold: string };

const same = (a: number, b: string) => Number(b) === a;

function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50 ${on ? "bg-primary" : "bg-slate-300"}`}>
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition ${on ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}

export function BalanceAlerts() {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<Resp>("/api/brand/ads/balance");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const lim = data?.limits ?? { rmMax: 1_000_000, daysMax: 60, defaultRm: 100, defaultDays: 3 };

  // Arrived from a bell item (/brand?tab=sambungan#baki): bring the card into view once it has rendered.
  useEffect(() => {
    if (!data || typeof window === "undefined" || window.location.hash !== "#baki") return;
    const el = document.getElementById("baki");
    if (el) setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }, [data]);

  const draftOf = (r: BalRow): Draft => drafts[r.advertiser_id] ?? { mode: r.mode, threshold: String(r.threshold) };
  const dirty = (r: BalRow) => {
    const d = drafts[r.advertiser_id];
    return !!d && (d.mode !== r.mode || !same(r.threshold, d.threshold));
  };

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/brand/ads/balance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menyimpan."));
    return d;
  }

  async function save(r: BalRow, enabled: boolean) {
    const d = draftOf(r);
    const n = Number(d.threshold);
    const max = d.mode === "rm" ? lim.rmMax : lim.daysMax;
    const min = d.mode === "rm" ? 0.01 : 0.1;
    if (!Number.isFinite(n) || n < min || n > max) {
      toast(d.mode === "rm"
        ? t("Had baki mesti antara RM0.01 dan RM{max}.", { max: fmtNum(max) })
        : t("Had hari mesti antara 0.1 dan {max} hari.", { max }), "error");
      return;
    }
    setBusy(r.advertiser_id);
    try {
      await post({ op: "save", advertiser_id: r.advertiser_id, enabled, mode: d.mode, threshold: n });
      setDrafts((x) => { const y = { ...x }; delete y[r.advertiser_id]; return y; });
      toast(enabled === r.enabled ? t("Disimpan.") : enabled ? t("Amaran baki dihidupkan.") : t("Amaran baki dimatikan."));
      await reload();
    } catch (e: any) {
      toast(e?.message || t("Gagal menyimpan."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function checkNow() {
    setBusy("*");
    try {
      const d = await post({ op: "check" });
      const n = Number(d.checked ?? 0), a = Number(d.alerts ?? 0);
      const checked = n === 1 ? t("1 akaun disemak") : t("{n} akaun disemak", { n });
      const sent = a === 1 ? t("1 amaran dihantar ke loceng") : t("{a} amaran dihantar ke loceng", { a });
      if (!d.fresh) toast(t("Baru sahaja disemak — cuba lagi dalam seminit."));
      else toast(a ? `${checked} · ${sent}.` : `${checked}.`);
      await reload();
    } catch (e: any) {
      toast(e?.message || t("Gagal menyemak baki."), "error");
    } finally {
      setBusy(null);
    }
  }

  const lastChecked = rows.reduce<string | null>((m, r) => (r.checked_at && (!m || r.checked_at > m) ? r.checked_at : m), null);
  const onCount = rows.filter((r) => r.enabled).length;

  const sourceNote = (r: BalRow) =>
    r.source === "bc_budget" ? t("Bajet daripada Business Center")
      : r.source === "bc_pool" ? t("Baki Business Center dikongsi: {bc}", { bc: r.pool_name || r.pool_id || "—" })
      : r.source === "demo" ? t("Contoh demo")
      : null;

  const chip = (r: BalRow) => {
    if (r.state === "error" || (r.last_error && r.balance_rm == null))
      return <span className="inline-flex items-center gap-1 rounded-full bg-danger/10 px-2 py-0.5 text-xs font-semibold text-danger" title={r.last_error ?? ""}><AlertTriangle className="h-3 w-3" aria-hidden="true" />{t("Tidak dapat dibaca")}</span>;
    if (r.balance_rm == null)
      return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-muted-fg">{t("Belum disemak")}</span>;
    // Alert off: no judgement against a floor the brand hasn't switched on — only say when it's empty.
    if (!r.enabled)
      return r.balance_rm <= 0
        ? <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900"><AlertTriangle className="h-3 w-3" aria-hidden="true" />{t("Baki habis")}</span>
        : <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-muted-fg">{t("Tiada amaran")}</span>;
    if (r.low_now)
      return <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900"><AlertTriangle className="h-3 w-3" aria-hidden="true" />{t("Bawah had")}</span>;
    return <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />{t("Cukup")}</span>;
  };

  // TikTok's API doesn't say whether an account pays by automatic card charge (no prepaid balance), so say it plainly.
  const zeroNote = (r: BalRow) => (!data?.demo && r.balance_rm === 0
    ? <p className="mt-1 max-w-[260px] text-xs text-muted-fg">{t("Jika akaun ini dibayar automatik dengan kad, RM0 adalah normal — tiada baki prabayar untuk dibaca.")}</p>
    : null);

  const controls = (r: BalRow) => {
    const d = draftOf(r);
    const rowBusy = busy === r.advertiser_id;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Toggle on={r.enabled} disabled={busy !== null} label={t("Amaran baki untuk {a}", { a: r.advertiser_name || r.advertiser_id })}
          onChange={(v) => save(r, v)} />
        <span className="text-xs text-muted-fg">{t("bawah")}</span>
        <input type="number" inputMode="decimal" aria-label={t("Had")} value={d.threshold}
          min={d.mode === "rm" ? 0.01 : 0.1} max={d.mode === "rm" ? lim.rmMax : lim.daysMax} step={d.mode === "rm" ? 1 : 0.5}
          onChange={(e) => setDrafts((x) => ({ ...x, [r.advertiser_id]: { ...d, threshold: e.target.value } }))}
          className="w-24 rounded-lg border border-line bg-white px-2 py-1 text-right text-sm tabular-nums" />
        <select aria-label={t("Unit had")} value={d.mode}
          onChange={(e) => {
            const mode = e.target.value === "days" ? "days" : "rm";
            // Switching unit with the old default still in the box → the new unit's default.
            const was = Number(d.threshold);
            const threshold = mode === "days" && was === lim.defaultRm ? String(lim.defaultDays)
              : mode === "rm" && was === lim.defaultDays ? String(lim.defaultRm) : d.threshold;
            setDrafts((x) => ({ ...x, [r.advertiser_id]: { mode, threshold } }));
          }}
          className="rounded-lg border border-line bg-white px-2 py-1 text-sm">
          <option value="rm">{t("RM")}</option>
          <option value="days">{t("hari belanja")}</option>
        </select>
        {dirty(r) && (
          <button type="button" onClick={() => save(r, r.enabled)} disabled={busy !== null}
            className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">
            {rowBusy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}{t("Simpan")}
          </button>
        )}
        {r.enabled && r.alerted_at && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-fg" title={t("Amaran terakhir {at} (MYT)", { at: r.alerted_at })}>
            <BellRing className="h-3 w-3" aria-hidden="true" />{r.alerted_at.slice(11, 16)}
          </span>
        )}
      </div>
    );
  };
  const balance = (r: BalRow) => (
    <>
      <p className="font-semibold text-ink">{r.balance_rm == null ? "—" : fmtRM(r.balance_rm)}</p>
      {r.balance != null && r.currency && r.currency !== "MYR" && <p className="text-xs text-muted-fg">{r.currency} {fmtNum(r.balance, 2)}</p>}
    </>
  );
  const avgText = (r: BalRow) => (r.avg7_rm > 0 ? t("{rm}/hari", { rm: fmtRM(r.avg7_rm) }) : <span className="text-muted-fg">{t("Tiada belanja")}</span>);
  const daysText = (r: BalRow) => (r.days_left == null ? "—" : t("{d} hari", { d: fmtNum(r.days_left, 1) }));
  const billLink = (r: BalRow) => (data?.demo ? null : (
    <a href={r.billing_url} target="_blank" rel="noopener noreferrer"
      className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold text-primary hover:underline">
      {t("Tambah baki")}<ExternalLink className="h-3 w-3" aria-hidden="true" />
    </a>
  ));
  const accountCell = (r: BalRow) => {
    const note = sourceNote(r);
    return (
      <>
        <p className="pv font-semibold text-ink">{r.advertiser_name || r.advertiser_id}</p>
        <p className="font-mono text-xs text-muted-fg">{r.advertiser_id}</p>
        {note && <p className="pv text-xs text-muted-fg">{note}</p>}
      </>
    );
  };

  return (
    <div id="baki" className="glass scroll-mt-20 overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-bold text-ink"><Wallet className="h-4 w-4 text-accent" aria-hidden="true" />{t("Amaran baki rendah")}</p>
          <p className="mt-0.5 text-xs text-muted-fg">
            {t("Hidupkan untuk akaun yang anda mahu pantau. Kami semak baki lebih kurang setiap jam; bila baki jatuh bawah had, satu notifikasi dihantar ke loceng (dan webhook jika ditetapkan). Tetapan ini disimpan dalam sistem kami sahaja — tiada apa dihantar ke TikTok.")}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {lastChecked && <span className="text-xs text-muted-fg">{t("Semakan terakhir {at} (MYT)", { at: `${lastChecked.slice(11, 16)} · ${lastChecked.slice(8, 10)}/${lastChecked.slice(5, 7)}` })}</span>}
          <button type="button" onClick={checkNow} disabled={busy !== null || !rows.length}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink hover:bg-slate-50 disabled:opacity-50">
            {busy === "*" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            {t("Semak sekarang")}
          </button>
        </div>
      </div>

      {data?.demo && (
        <p className="border-b border-line bg-amber-50 px-4 py-2 text-xs text-amber-900">{t("Akaun demo — baki ialah contoh, bukan dari TikTok.")}</p>
      )}

      {error ? (
        <div className="p-4"><ErrorBox text={error} retry={reload} /></div>
      ) : loading && !data ? (
        <div className="flex items-center gap-2 px-4 py-6 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Memuatkan…")}</div>
      ) : !rows.length ? (
        <p className="px-4 py-6 text-center text-sm text-muted-fg">{t("Tiada akaun iklan untuk dipantau.")}</p>
      ) : (
        <>
        {/* Phones: one stacked card per account, so the status and the switch stay on screen. */}
        <ul className="divide-y divide-line/60 sm:hidden">
          {rows.map((r) => (
            <li key={r.advertiser_id} className="space-y-2 px-4 py-3 text-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">{accountCell(r)}</div>
                <div className="shrink-0 text-right tabular-nums">{balance(r)}</div>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-fg">
                {chip(r)}
                <span>{t("Purata belanja 7 hari")}: <span className="tabular-nums text-ink">{avgText(r)}</span></span>
                <span>{t("Cukup untuk")}: <span className="tabular-nums text-ink">{daysText(r)}</span></span>
              </div>
              {r.last_error && <p className="text-xs text-danger">{r.last_error}</p>}
              {zeroNote(r)}
              {controls(r)}
              {billLink(r)}
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[920px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-muted-fg">
              <tr>
                <th className="px-4 py-2 font-semibold">{t("Akaun Iklan")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("Baki")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("Purata belanja 7 hari")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("Cukup untuk")}</th>
                <th className="px-4 py-2 font-semibold">{t("Status")}</th>
                <th className="px-4 py-2 font-semibold">{t("Amaran bila baki")}</th>
                <th className="px-4 py-2 font-semibold"><span className="sr-only">{t("Tambah baki")}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.advertiser_id} className="border-t border-line/60 align-top">
                  <td className="px-4 py-2.5">{accountCell(r)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{balance(r)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{avgText(r)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{daysText(r)}</td>
                  <td className="px-4 py-2.5">
                    {chip(r)}
                    {r.last_error && <p className="mt-1 max-w-[220px] text-xs text-danger">{r.last_error}</p>}
                    {zeroNote(r)}
                  </td>
                  <td className="px-4 py-2.5">{controls(r)}</td>
                  <td className="px-4 py-2.5 text-right">{billLink(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      {rows.length > 0 && (
        <p className="border-t border-line px-4 py-2 text-xs text-muted-fg">
          {onCount === 1 ? t("Amaran hidup untuk 1 akaun.") : onCount ? t("Amaran hidup untuk {n} akaun.", { n: onCount }) : t("Belum ada amaran dihidupkan.")}
          {!data?.demo && <>{" "}{t("\"Tambah baki\" membuka halaman pembayaran TikTok Ads Manager untuk akaun itu.")}</>}
        </p>
      )}
    </div>
  );
}
