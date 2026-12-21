"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, FlaskConical, Loader2, Lock, ShieldCheck, Zap } from "lucide-react";
import { useT } from "@/lib/lang";
import { confirmDialog } from "@/lib/swal";
import { RulesModeRow } from "./gmvRules";

/**
 * Sambungan → inside the "Akaun Iklan TikTok (GMV Max)" card: the brand's two ads-control switches.
 *   "Kawalan iklan GMV Max" → tab Kempen GMV Max;  "Kawalan iklan TTAM" → tab Kempen TTAM.
 * Both default OFF. Brand logins and admins only (the API answers 403 to anyone else → hidden).
 * A switch can't go ON with no ad account linked yet ("Tiada akaun iklan dipadankan lagi") or a token
 * without the platform's scope ("Sambung semula dahulu"); switching OFF
 * always works. Every flip is audited server-side. Writes still need a confirm click each.
 */
type Platform = "gmv_max" | "smart_plus";
type Ctl = {
  gmv_enabled: boolean; smart_enabled: boolean; mode: "off" | "dry_run" | "live"; kill: boolean;
  connected: boolean; demo: boolean; scope: { gmv_max: boolean; smart_plus: boolean };
  lock?: { gmv_max: "no_account" | "scope" | null; smart_plus: "no_account" | "scope" | null };
};

const ROWS: { p: Platform; name: string; desc: string; confirm: string }[] = [
  {
    p: "gmv_max", name: "Kawalan iklan GMV Max",
    desc: "Tab Kempen GMV Max — henti sementara/aktifkan, bajet & ROI, auto bajet, Hari promosi, boost, nama, padam.",
    confirm: "Anda boleh henti sementara / aktifkan, ubah bajet & ROI target, auto bajet, Hari promosi, boost, tukar nama dan padam kempen GMV Max dari tab Kempen GMV Max. Setiap tindakan perlu disahkan dan direkod dalam log.",
  },
  {
    p: "smart_plus", name: "Kawalan iklan TTAM",
    desc: "Tab Kempen TTAM — henti sementara/aktifkan, bajet, nama.",
    confirm: "Anda boleh henti sementara / aktifkan, ubah bajet dan tukar nama kempen dari tab Kempen TTAM. Setiap tindakan perlu disahkan dan direkod dalam log.",
  },
];

export function AdsControlBlock() {
  const t = useT();
  const [d, setD] = useState<Ctl | null>(null);
  const [hidden, setHidden] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<Platform | "">("");

  const load = useCallback(async () => {
    setErr("");
    try {
      const r = await fetch("/api/brand/ads/control", { cache: "no-store" });
      if (r.status === 403 || r.status === 404) { setHidden(true); return; }
      if (!r.ok) throw new Error();
      setD(await r.json());
    } catch {
      setErr(t("Tidak dapat memuatkan tetapan kawalan iklan."));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  if (hidden) return null;

  const flip = async (row: (typeof ROWS)[number], next: boolean) => {
    if (next) {
      const ok = await confirmDialog({ title: t("Hidupkan {n}?", { n: t(row.name) }), text: t(row.confirm), confirmText: t("Hidupkan") });
      if (!ok) return;
    }
    setBusy(row.p); setErr("");
    try {
      const r = await fetch("/api/brand/ads/control", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ platform: row.p, enabled: next }),
      });
      if (!r.ok) throw new Error();
      setD(await r.json());
    } catch {
      setErr(t("Gagal menyimpan. Cuba lagi."));
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="mb-4 rounded-xl border border-line bg-white/60 p-3" aria-label={t("Kawalan iklan")}>
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />{t("Kawalan iklan")}
      </p>
      {!d && !err && (
        <p className="mt-2 flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Memuatkan kawalan iklan…")}</p>
      )}
      {err && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-danger">
          <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{err}
          {!d && <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={load}>{t("Cuba lagi")}</button>}
        </p>
      )}
      {d && (
        <>
          <ul className="mt-2 divide-y divide-line/60">
            {ROWS.map((row) => {
              const on = row.p === "gmv_max" ? d.gmv_enabled : d.smart_enabled;
              const scope = d.scope[row.p];
              // Switching ON needs the token's scope; switching OFF always works.
              const locked = !on && !scope;
              // Nothing linked yet vs a token without the scope (only the latter needs a reconnect).
              const lockText = d.lock?.[row.p] === "no_account" ? "Tiada akaun iklan dipadankan lagi" : "Sambung semula dahulu";
              return (
                <li key={row.p} className="flex items-start gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-ink">
                      {t(row.name)}{" "}
                      <span className={`chip ml-1 ${on ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>{on ? t("HIDUP") : t("MATI")}</span>
                    </p>
                    <p className="text-xs text-muted-fg">{t(row.desc)}</p>
                    {!scope && (
                      <p className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-amber-800">
                        <Lock className="h-3 w-3" aria-hidden="true" />{t(lockText)}
                      </p>
                    )}
                  </div>
                  <button
                    type="button" role="switch" aria-checked={on} aria-label={t(row.name)} disabled={!!busy || locked}
                    title={locked ? t(lockText) : undefined}
                    onClick={() => flip(row, !on)}
                    className={`relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${on ? "bg-primary" : "bg-slate-300"}`}
                  >
                    {busy === row.p
                      ? <Loader2 className="absolute left-3.5 top-1.5 h-4 w-4 animate-spin text-white" aria-hidden="true" />
                      : <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`} />}
                  </button>
                </li>
              );
            })}
            <RulesModeRow />
          </ul>
          {d.kill && (
            <p className="mt-2 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-900">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {t("Admin telah menghentikan semua kawalan iklan buat sementara. Tiada tindakan boleh dibuat sehingga admin membukanya semula.")}
            </p>
          )}
          {d.mode === "live" ? (
            <p className="mt-2 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-900">
              <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("Mod sebenar: tindakan yang disahkan dihantar terus ke TikTok.")}
            </p>
          ) : d.mode === "off" ? (
            <p className="mt-2 flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-800">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("Kawalan iklan dimatikan di pelayan.")}
            </p>
          ) : (
            <p className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <FlaskConical className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {t("Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan hanya direkod dalam log.")}
            </p>
          )}
          <p className="mt-2 text-xs text-muted-fg">{t("Setiap tindakan perlu klik pengesahan. Tiada automasi.")}</p>
        </>
      )}
    </section>
  );
}
