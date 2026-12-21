"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, GraduationCap, Loader2 } from "lucide-react";

/**
 * Profile → "Mod pemula" (brand logins, and admin editing as a brand). ON by default. Only changes
 * how the ads tabs look (simpler buttons, bigger (?) help, checklist, extra "Saya faham" tick) —
 * never what is sent to TikTok. A granted marketer follows the brand's setting.
 */
type Prefs = { beginner: boolean; checklist_hidden: boolean; can_edit: boolean };

export default function BeginnerCard() {
  const [d, setD] = useState<Prefs | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/prefs", { cache: "no-store" });
      if (r.status === 403) { setHidden(true); return; }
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
      <section className="card flex flex-wrap items-center gap-3 text-sm text-danger" id="pemula">
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
        <span className="flex-1">Tidak dapat memuatkan tetapan mod pemula.</span>
        <button type="button" className="btn-ghost !py-1" onClick={load}>Cuba lagi</button>
      </section>
    );
  }

  async function save(p: Partial<Prefs>) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/brand/prefs", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Gagal simpan");
      setD(j);
      setMsg(p.checklist_hidden === false ? "Senarai \"Langkah seterusnya\" akan ditunjuk semula." : null);
    } catch (e: any) {
      setMsg(e?.message || "Gagal simpan");
    } finally {
      setBusy(false);
    }
  }

  const on = !!d?.beginner;
  return (
    <section className="card scroll-mt-24" id="pemula">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="mb-1 flex items-center gap-2 font-bold text-ink">
            <GraduationCap className="h-4 w-4 text-primary" aria-hidden="true" />Mod pemula
          </h2>
          <p className="text-sm text-muted-fg">
            Tab Kempen GMV Max dan Kempen TTAM jadi lebih ringkas: butang utama sahaja (Hidup/Henti sementara, Bajet &amp; ROI, Kempen baharu,
            &quot;Apa patut saya buat?&quot;), yang lain di bawah &quot;Tetapan lanjutan&quot;. Ada senarai &quot;Langkah seterusnya&quot;,
            ikon (?) yang lebih besar dan tanda &quot;Saya faham&quot; sebelum ROI target bawah pulang modal disahkan.
            Mati = paparan penuh seperti biasa. Tiada apa yang dihantar ke TikTok kerana tetapan ini.
          </p>
        </div>
        {!d ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-fg" aria-label="Memuatkan" />
        ) : (
          <button type="button" role="switch" aria-checked={on} aria-label="Mod pemula" disabled={busy || !d.can_edit}
            onClick={() => save({ beginner: !on })}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? "bg-primary" : "bg-slate-300"}`}>
            <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
          </button>
        )}
      </div>
      {d && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className={`chip ${on ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>{on ? "Hidup" : "Mati"}</span>
          {on && d.checklist_hidden && d.can_edit && (
            <button type="button" className="btn-ghost !px-3 !py-1 text-xs" disabled={busy} onClick={() => save({ checklist_hidden: false })}>
              Tunjuk semula &quot;Langkah seterusnya&quot;
            </button>
          )}
          {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-fg" aria-hidden="true" />}
          {msg && <span className="text-xs text-muted-fg">{msg}</span>}
        </div>
      )}
    </section>
  );
}
