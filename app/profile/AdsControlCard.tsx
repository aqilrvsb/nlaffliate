"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, FlaskConical, Loader2, Lock, Rocket, Zap } from "lucide-react";
import { confirmDialog } from "@/lib/swal";

/**
 * Profile → "Benarkan kawalan iklan" (brand logins, and admin editing as a brand). Default OFF.
 * While OFF, the Run Iklan GMV tab shows the campaigns but every action button stays locked.
 * Turning it on or off is itself written to the ads audit log.
 */

type Ctl = { enabled: boolean; mode: "off" | "dry_run" | "live"; kill: boolean };

export default function AdsControlCard() {
  const [d, setD] = useState<Ctl | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/ads/control", { cache: "no-store" });
      if (r.status === 403 || r.status === 404) { setHidden(true); return; }
      if (!r.ok) throw new Error();
      setD(await r.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (hidden) return null;
  if (failed && !d) {
    return (
      <section className="card flex flex-wrap items-center gap-3 text-sm text-danger">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <span className="flex-1">Tidak dapat memuatkan tetapan kawalan iklan.</span>
        <button type="button" className="btn-ghost !py-1" onClick={load}>Cuba lagi</button>
      </section>
    );
  }
  if (!d) {
    return (
      <section className="card flex items-center gap-2 text-sm text-muted-fg">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Memuatkan kawalan iklan…
      </section>
    );
  }

  const toggle = async () => {
    const next = !d.enabled;
    if (next) {
      const ok = await confirmDialog({
        title: "Hidupkan kawalan iklan?",
        text: "Pengguna brand ini boleh jeda / aktifkan, ubah bajet & ROI target, auto bajet, tukar nama dan padam kempen GMV Max dari tab Run Iklan GMV. Setiap tindakan perlu disahkan dan direkod dalam log.",
        confirmText: "Hidupkan",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/brand/ads/control", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: next }),
      });
      if (!r.ok) throw new Error();
      setD(await r.json());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <Rocket className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="font-bold text-ink">Benarkan kawalan iklan</h2>
          <p className="text-sm text-muted-fg">
            Benarkan tindakan pada kempen GMV Max dari tab <b>Run Iklan GMV</b>: jeda / aktifkan, bajet & ROI target, auto bajet,
            nama dan padam. Setiap tindakan perlu klik pengesahan. Tiada automasi.
          </p>
        </div>
        <button
          type="button" role="switch" aria-checked={d.enabled} aria-label="Benarkan kawalan iklan" disabled={busy}
          onClick={toggle}
          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60 ${d.enabled ? "bg-primary" : "bg-slate-300"}`}
        >
          <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${d.enabled ? "left-[22px]" : "left-0.5"}`} />
        </button>
      </div>
      <p className="text-sm font-semibold text-ink">{d.enabled ? "HIDUP" : "MATI"}</p>
      {d.kill && (
        <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Admin telah menghentikan semua kawalan iklan buat sementara. Tiada tindakan boleh dibuat sehingga admin membukanya semula.
        </p>
      )}
      {d.mode === "live" ? (
        <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">
          <Zap className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Mod sebenar: tindakan yang disahkan dihantar terus ke TikTok.
        </p>
      ) : d.mode === "off" ? (
        <p className="flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-800">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />Kawalan iklan dimatikan di pelayan.
        </p>
      ) : (
        <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan hanya direkod dalam log.
        </p>
      )}
    </section>
  );
}
