"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Check, Loader2, Minus, ShieldCheck, UserMinus, UserPlus, Users } from "lucide-react";
import { confirmDialog, toast } from "@/lib/swal";

/**
 * Profile → "Akses Iklan Marketer" (brand logins, and admin managing a brand).
 * The brand names the marketers who may work on its ads (Kempen GMV Max / Kempen TTAM only) and
 * sets the limits they work within. Enforced on the server (lib/adsAccess.ts); every change here
 * is written to the ads audit log.
 */
type Grant = { marketer_user_id: number; staff_id: string | null; name: string; role: string; granted_at: string; granted_name: string | null };
type Rails = { max_daily_budget: number | null; max_raise_pct: number; max_cut_pct: number; roi_floor: number | null; max_actions_day: number | null };
type Resp = { grants: Grant[]; guardrails: Rails; gmv_enabled: boolean; smart_enabled: boolean };
type Form = Record<keyof Rails, string>;

const toForm = (g: Rails): Form => ({
  max_daily_budget: g.max_daily_budget == null ? "" : String(g.max_daily_budget),
  max_raise_pct: String(g.max_raise_pct), max_cut_pct: String(g.max_cut_pct),
  roi_floor: g.roi_floor == null ? "" : String(g.roi_floor),
  max_actions_day: g.max_actions_day == null ? "" : String(g.max_actions_day),
});
/** "2026-12-16 21:24:53+00" (UTC) → "17/12/2026" (Malaysia day). */
const dmy = (s: string) => {
  const d = new Date(s.replace(" ", "T").replace(/\+00$/, "Z"));
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  const m = new Date(d.getTime() + 8 * 3600_000).toISOString();
  return `${m.slice(8, 10)}/${m.slice(5, 7)}/${m.slice(0, 4)}`;
};

const MATRIX: [string, "yes" | "ask" | "no"][] = [
  ["Henti sementara kempen / iklan", "yes"],
  ["Aktifkan semula (bajet dalam had)", "yes"],
  ["Ubah bajet (dalam had di bawah)", "yes"],
  ["Turunkan sasaran ROI (tidak di bawah lantai ROI)", "yes"],
  ["Boost GMV (sesi) dan buang / pulih kreatif", "yes"],
  ["Naikkan sasaran ROI", "ask"],
  ["Hidupkan auto bajet / Hari promosi", "ask"],
  ["Kempen baharu (draf)", "ask"],
  ["Padam kempen", "no"],
];

/** Not rendered while lib/brand.ts MARKETER_ADS_ACCESS is off (owner decision, 17 Dec 2026). Kept for its return. */
export default function AdsAccessCard() {
  const [d, setD] = useState<Resp | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [staff, setStaff] = useState("");
  const [f, setF] = useState<Form | null>(null);

  const apply = (j: Resp) => { setD(j); setF(toForm(j.guardrails)); };
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/ads/access", { cache: "no-store" });
      if (r.status === 403 || r.status === 404) { setHidden(true); return; }
      if (!r.ok) throw new Error();
      apply(await r.json());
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
        <span className="flex-1">Tidak dapat memuatkan akses iklan marketer.</span>
        <button type="button" className="btn-ghost !py-1" onClick={load}>Cuba lagi</button>
      </section>
    );
  }
  if (!d || !f) {
    return (
      <section className="card flex items-center gap-2 text-sm text-muted-fg">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Memuatkan akses iklan marketer…
      </section>
    );
  }

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch("/api/brand/ads/access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { toast(typeof j.error === "string" ? j.error : "Gagal menyimpan. Cuba lagi.", "error"); return false; }
      apply(j);
      return true;
    } catch {
      toast("Gagal menyimpan. Cuba lagi.", "error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const grant = async () => {
    const sid = staff.trim().toUpperCase();
    if (!sid) return;
    const ok = await confirmDialog({
      title: `Beri akses iklan kepada ${sid}?`,
      text: "Marketer ini boleh membuka tab Kempen GMV Max dan Kempen TTAM brand ini sahaja, dalam had yang anda tetapkan. Perubahan besar dihantar kepada anda sebagai cadangan untuk diluluskan.",
      confirmText: "Beri akses",
    });
    if (ok && (await send({ op: "grant", staff_id: sid }))) { setStaff(""); toast("Akses diberi."); }
  };
  const revoke = async (g: Grant) => {
    const ok = await confirmDialog({
      title: `Tarik balik akses ${g.name}?`,
      text: "Marketer ini tidak lagi boleh membuka iklan brand ini. Cadangan mereka yang masih menunggu akan dibatalkan.",
      confirmText: "Tarik balik", danger: true,
    });
    if (ok && (await send({ op: "revoke", user_id: g.marketer_user_id }))) toast("Akses ditarik balik.");
  };
  const saveRails = async () => {
    const ok = await confirmDialog({ title: "Simpan had marketer?", text: "Had baharu terpakai serta-merta pada tindakan marketer seterusnya.", confirmText: "Simpan" });
    if (ok && (await send({ op: "guardrails", value: f }))) toast("Had disimpan.");
  };
  const dirty = JSON.stringify(f) !== JSON.stringify(toForm(d.guardrails));
  const field = (k: keyof Rails, label: string, hint: string, suffix?: string) => (
    <label className="block min-w-0">
      <span className="text-sm font-semibold text-ink">{label}</span>
      <span className="mt-1 flex items-center gap-2">
        <input className="input !py-1.5" inputMode="decimal" value={f[k]} disabled={busy}
          onChange={(e) => setF({ ...f, [k]: e.target.value.replace(/[^\d.]/g, "") })} aria-label={label} />
        {suffix && <span className="shrink-0 text-sm text-muted-fg">{suffix}</span>}
      </span>
      <span className="mt-0.5 block text-xs text-muted-fg">{hint}</span>
    </label>
  );

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        <Users className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="font-bold text-ink">Akses Iklan Marketer</h2>
          <p className="text-sm text-muted-fg">
            Benarkan marketer tertentu mengurus iklan brand ini (tab <b>Kempen GMV Max</b> dan <b>Kempen TTAM</b> sahaja).
            Setiap tindakan tetap perlu klik pengesahan dan direkod dalam log. Tiada automasi.
          </p>
        </div>
      </div>
      {(!d.gmv_enabled || !d.smart_enabled) && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {!d.gmv_enabled && !d.smart_enabled
            ? <>&quot;Kawalan iklan GMV Max&quot; dan &quot;Kawalan iklan TTAM&quot; di tab Sambungan masih MATI — marketer boleh melihat kempen, tetapi semua butang tindakan dikunci sehingga anda menghidupkannya.</>
            : !d.gmv_enabled
              ? <>&quot;Kawalan iklan GMV Max&quot; di tab Sambungan masih MATI — butang tindakan tab Kempen GMV Max dikunci sehingga anda menghidupkannya.</>
              : <>&quot;Kawalan iklan TTAM&quot; di tab Sambungan masih MATI — butang tindakan tab Kempen TTAM dikunci sehingga anda menghidupkannya.</>}{" "}
          <a href="/brand?tab=sambungan" className="font-semibold underline">Buka Sambungan</a>
        </p>
      )}

      <div className="space-y-2">
        <p className="text-sm font-semibold text-ink">Marketer yang diberi akses ({d.grants.length})</p>
        {d.grants.length === 0 ? (
          <p className="text-sm text-muted-fg">Belum ada marketer.</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {d.grants.map((g) => (
              <li key={g.marketer_user_id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-ink">{g.name} <span className="font-mono text-xs text-muted-fg">{g.staff_id}</span></p>
                  <p className="text-xs text-muted-fg">Diberi {dmy(g.granted_at)}{g.granted_name ? ` oleh ${g.granted_name}` : ""}</p>
                </div>
                <button type="button" className="btn-ghost !py-1.5 text-xs" disabled={busy} onClick={() => revoke(g)}>
                  <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />Tarik balik
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 basis-48">
            <span className="text-sm font-semibold text-ink">ID staf marketer</span>
            <input className="input mt-1 !py-1.5 font-mono uppercase" placeholder="cth. MNL-012" value={staff} disabled={busy}
              onChange={(e) => setStaff(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") grant(); }} aria-label="ID staf marketer" />
          </label>
          <button type="button" className="btn !py-1.5" disabled={busy || !staff.trim()} onClick={grant}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <UserPlus className="h-4 w-4" aria-hidden="true" />}Beri akses
          </button>
        </div>
        <p className="text-xs text-muted-fg">Marketer atau leader sahaja. Mereka membuka iklan brand ini dari menu &quot;Iklan Brand&quot; di dashboard marketer.</p>
      </div>

      <div className="space-y-2 rounded-xl border border-line p-3">
        <p className="flex items-center gap-2 text-sm font-semibold text-ink"><ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />Apa marketer boleh buat</p>
        <ul className="grid gap-1 text-sm sm:grid-cols-2">
          {MATRIX.map(([label, v]) => (
            <li key={label} className="flex items-start gap-2">
              {v === "yes" ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                : v === "ask" ? <UserPlus className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" aria-hidden="true" />
                : <Minus className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />}
              <span className="text-ink">{label}{v === "ask" && <span className="text-muted-fg"> — perlu kelulusan anda</span>}{v === "no" && <span className="text-muted-fg"> — brand sahaja</span>}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-3">
        <p className="text-sm font-semibold text-ink">Had untuk marketer</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {field("max_daily_budget", "Bajet harian maksimum setiap kempen", "Kosong = tiada had. Dalam RM (akaun mata wang lain ditukar mengikut kadar di Profil).", "RM")}
          {field("max_actions_day", "Tindakan maksimum sehari", "Setiap marketer, bagi brand ini (termasuk cadangan). Kosong = tiada had.", "kali")}
          {field("max_raise_pct", "Naik bajet maksimum setiap tindakan", "Lalai 100% (bajet boleh naik sehingga 2×).", "%")}
          {field("max_cut_pct", "Turun bajet maksimum setiap tindakan", "Lalai 50% (bajet boleh turun sehingga separuh).", "%")}
          {field("roi_floor", "Lantai ROI", "Marketer tidak boleh tetapkan sasaran ROI di bawah nilai ini. Kosong = tiada lantai.")}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn !py-1.5" disabled={busy || !dirty} onClick={saveRails}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}Simpan had
          </button>
          {dirty && <button type="button" className="btn-ghost !py-1.5" disabled={busy} onClick={() => setF(toForm(d.guardrails))}>Batal</button>}
          {!dirty && <span className="text-xs text-muted-fg">Tiada perubahan untuk disimpan.</span>}
        </div>
        <p className="text-xs text-muted-fg">Had ini mengikat marketer sahaja. Bila anda sendiri melebihinya, anda cuma nampak amaran.</p>
      </div>
    </section>
  );
}
