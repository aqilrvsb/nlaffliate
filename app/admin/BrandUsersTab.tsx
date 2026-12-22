"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Plus, Loader2, AlertCircle, Check, Pencil, Trash2, ExternalLink, Tag, KeyRound, Building2,
} from "lucide-react";
import Modal from "@/components/Modal";
import { alertDialog, confirmDialog } from "@/lib/swal";
import type { Onboarding, StepKey } from "@/lib/onboarding";

type Cat = { id: number; name: string };

const ONE_SHOP_HINT =
  "1 login = 1 akaun Seller Center (1 kedai TikTok). Boleh tanda banyak akaun iklan GMV Max di bawah kedai yang sama.";
type BrandUser = {
  id: number; name: string; staff_id: string | null; phone: string | null; activated: boolean;
  signup_source: string | null; approval_status: string | null;
  catalogue: Cat[];
  tt_connected: boolean; tt_demo: boolean | null; tt_last_sync: string | null;
  tt_ok: boolean | null; tt_error: string | null; tt_accounts: number; tt_rooms: number;
  onboarding: Onboarding | null;
};
const STEP: Record<StepKey, string> = { shop: "Seller Center", ads: "TikTok Ads", gmv: "GMV Max", wa: "Report WA", data: "Data pertama" };

/** One brand's onboarding steps as chips (✓ done, ! needs attention, – not yet), the back-fill beside them. */
const noteOf = (s: Onboarding["steps"][number]) =>
  s.note ? s.note.replace(/\{(\w+)\}/g, (_, k: string) => String(s.vars?.[k] ?? "")) : s.detail ?? "";

function OnboardingLine({ o }: { o: Onboarding | null }) {
  if (!o) return <span className="text-xs text-muted-fg">—</span>;
  const bf = (label: string, b: Onboarding["backfill"]["ads"]) =>
    b.status === "none" || b.status === "done" ? null
      : `${label}: ${b.queued ? `dalam giliran #${b.queued}` : b.status === "running" ? "sedang ditarik" : "menunggu"}`;
  const hist = [bf("GMV Max", o.backfill.ads), bf("Seller Center", o.backfill.shop)].filter(Boolean);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-1">
        {o.steps.map((s) => (
          <span key={s.key} title={noteOf(s)}
            className={`chip ${s.state === "ok" ? "bg-emerald-100 text-emerald-800" : s.state === "warn" ? "bg-amber-100 text-amber-900" : "bg-muted text-muted-fg"}`}>
            {s.state === "ok" ? "✓" : s.state === "warn" ? "!" : "–"} {STEP[s.key]}{s.optional ? " (pilihan)" : ""}
          </span>
        ))}
      </div>
      {!o.complete && (() => {
        const n = o.steps.find((s) => s.key === o.next);
        return n ? <p className="text-xs text-amber-900">Seterusnya: {STEP[n.key]}{noteOf(n) ? ` — ${noteOf(n)}` : ""}</p> : null;
      })()}
      {hist.length > 0 && <p className="text-xs text-muted-fg">Sejarah 90 hari · {hist.join(" · ")}</p>}
    </div>
  );
}

/**
 * Admin → List Brand. BRD-### logins (brand HQs) that connect their TikTok
 * GMV Max ad accounts. Create, rename / reset password, activate, assign
 * catalogue brands, see the TikTok connection, and "Urus" to open /brand as
 * that brand.
 */
export default function BrandUsersTab() {
  const [rows, setRows] = useState<BrandUser[]>([]);
  const [catalogue, setCatalogue] = useState<Cat[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [assignFor, setAssignFor] = useState<BrandUser | null>(null);
  const [editFor, setEditFor] = useState<BrandUser | null>(null);
  const [onlyTodo, setOnlyTodo] = useState(false);
  const todo = rows.filter((u) => u.onboarding && !u.onboarding.complete);
  const shown = onlyTodo ? todo : rows;

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await fetch("/api/admin/brand-users", { cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal memuatkan senarai brand.");
      setRows(d.brands ?? []);
      setCatalogue(d.catalogue ?? []);
    } catch (e: any) {
      setError(e?.message || "Gagal memuatkan senarai brand.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function toggle(u: BrandUser) {
    setBusy(u.id);
    const res = await fetch(`/api/admin/users/${u.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activated: !u.activated }),
    });
    setBusy(null);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      await alertDialog({ title: "Tidak berjaya", text: d.error || "Ralat.", variant: "warning" });
    }
    load();
  }

  async function manage(u: BrandUser) {
    setBusy(u.id);
    const res = await fetch("/api/admin/act-as-brand", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand_user_id: u.id }),
    });
    if (res.ok) { window.location.href = "/brand"; return; }
    setBusy(null);
    const d = await res.json().catch(() => ({}));
    await alertDialog({ title: "Tidak berjaya", text: d.error || "Ralat.", variant: "warning" });
  }

  async function remove(u: BrandUser) {
    let res = await fetch(`/api/admin/users/${u.id}`, { method: "DELETE" });
    let d = await res.json().catch(() => ({}));
    if (res.status === 409 && d.needsConfirm) {
      const lines = Object.entries(d.impact as Record<string, number>)
        .filter(([, n]) => n > 0).map(([k, n]) => `  • ${n} ${k.replace(/_/g, " ")}`).join("\n");
      const go = await confirmDialog({
        title: `Padam brand "${u.name}" (${u.staff_id ?? ""})?`,
        text: `${lines ? `This affects:\n${lines}\n\n` : ""}${d.note}\n\nThis cannot be undone.`,
        confirmText: "Padam",
        danger: true,
      });
      if (!go) return;
      res = await fetch(`/api/admin/users/${u.id}?force=1`, { method: "DELETE" });
      d = await res.json().catch(() => ({}));
    }
    if (!res.ok) await alertDialog({ title: "Tidak berjaya", text: d.error || "Ralat.", variant: "warning" });
    load();
  }

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="section-title">List Brand</h2>
          <p className="text-sm text-muted-fg">
            Login brand HQ (BRD-###). Brand sambung akaun iklan TikTok GMV Max dan lihat report LIVE automatik.
          </p>
          <p className="mt-1 text-xs font-semibold text-primary">{ONE_SHOP_HINT}</p>
        </div>
        <button className="btn !py-2" onClick={() => setCreating(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />Add Brand
        </button>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <button type="button" onClick={() => setOnlyTodo((v) => !v)} aria-pressed={onlyTodo}
          className={`chip cursor-pointer ${onlyTodo ? "bg-amber-100 text-amber-900 ring-1 ring-amber-300" : "bg-muted text-ink"}`}>
          Belum lengkap sahaja ({todo.length})
        </button>
        <span className="text-xs text-muted-fg">
          Lengkap = Seller Center, TikTok Ads (semua akaun iklan ditanda), GMV Max dan data pertama (Report WA pilihan). Sama seperti senarai "Mula di sini" brand.
        </span>
      </div>

      {error && (
        <p className="mb-3 flex items-center gap-1.5 text-sm text-danger">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />{error}
        </p>
      )}

      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[1080px] text-sm">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted-fg">
            <tr>
              <th className="px-4 py-3 font-semibold">No</th>
              <th className="px-4 py-3 font-semibold">Brand</th>
              <th className="px-4 py-3 font-semibold">ID Staff</th>
              <th className="px-4 py-3 font-semibold">Brand Katalog</th>
              <th className="px-4 py-3 font-semibold">TikTok</th>
              <th className="px-4 py-3 font-semibold">Onboarding</th>
              <th className="px-4 py-3 text-right font-semibold">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-fg">
                <Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden="true" />Loading…
              </td></tr>
            ) : shown.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-muted-fg">{onlyTodo ? "Semua brand sudah lengkap." : "Belum ada brand."}</td></tr>
            ) : shown.map((u, i) => (
              <tr key={u.id} className="border-b border-line/60 last:border-0 hover:bg-primary/[0.03]">
                <td className="px-4 py-3 text-muted-fg">{i + 1}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 text-xs font-bold text-white">
                      {u.name.charAt(0).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <span className="font-semibold text-ink">{u.name}</span>
                      {(u.signup_source === "self" || u.approval_status === "pending" || u.approval_status === "rejected") && (
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {u.signup_source === "self" && <span className="chip bg-muted text-ink">Daftar sendiri</span>}
                          {u.approval_status === "pending" && <span className="chip bg-amber-100 text-amber-900">Menunggu kelulusan</span>}
                          {u.approval_status === "rejected" && <span className="chip bg-danger/10 text-danger">Ditolak</span>}
                        </div>
                      )}
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3 font-mono text-muted-fg">{u.staff_id}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1">
                    {u.catalogue.map((c) => (
                      <span key={c.id} className="chip bg-primary/10 text-primary">{c.name}</span>
                    ))}
                    <button onClick={() => setAssignFor(u)} title="Tukar brand katalog"
                      className="cursor-pointer rounded-lg p-1 text-muted-fg transition hover:bg-primary/10 hover:text-primary">
                      <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <TikTokStatus u={u} />
                </td>
                <td className="px-4 py-3">
                  <OnboardingLine o={u.onboarding} />
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-2">
                    <button type="button" role="switch" aria-checked={u.activated} disabled={busy === u.id}
                      onClick={() => toggle(u)}
                      title={u.activated ? "Aktif — klik untuk nyahaktif (tak boleh login)" : "Nyahaktif — klik untuk aktifkan"}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${u.activated ? "bg-emerald-500" : "bg-muted-fg/30"}`}>
                      <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${u.activated ? "translate-x-4" : "translate-x-0.5"}`} />
                    </button>
                    <button onClick={() => manage(u)} disabled={busy === u.id} title="Urus — buka dashboard brand ini"
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary transition hover:bg-primary/20 disabled:opacity-50">
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />Urus
                    </button>
                    <button onClick={() => setEditFor(u)} aria-label={`Edit ${u.name}`} title="Edit nama / reset password"
                      className="cursor-pointer rounded-lg p-1.5 text-muted-fg transition hover:bg-accent/10 hover:text-accent">
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button onClick={() => remove(u)} aria-label={`Delete ${u.name}`} title="Padam akaun brand"
                      className="cursor-pointer rounded-lg p-1.5 text-muted-fg transition hover:bg-danger/10 hover:text-danger">
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <CreateBrandModal open={creating} catalogue={catalogue}
        onClose={() => setCreating(false)} onDone={() => { setCreating(false); load(); }} />
      <AssignModal target={assignFor} catalogue={catalogue}
        onClose={() => setAssignFor(null)} onDone={() => { setAssignFor(null); load(); }} />
      <EditModal target={editFor} onClose={() => setEditFor(null)} onDone={() => { setEditFor(null); load(); }} />
    </section>
  );
}

function TikTokStatus({ u }: { u: BrandUser }) {
  if (!u.tt_connected) return <span className="chip bg-muted text-muted-fg">Belum sambung</span>;
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-1">
        {u.tt_demo
          ? <span className="chip bg-amber-100 text-amber-800">DEMO</span>
          : <span className="chip bg-emerald-100 text-emerald-800">Bersambung</span>}
        {u.tt_ok === false && <span className="chip bg-danger/10 text-danger" title={u.tt_error ?? ""}>Ralat segerak</span>}
      </div>
      <p className="text-xs text-muted-fg">
        {u.tt_accounts} akaun iklan · {u.tt_rooms} LIVE{u.tt_last_sync ? ` · ${u.tt_last_sync}` : ""}
      </p>
    </div>
  );
}

function CataloguePicker({ catalogue, value, onChange }: {
  catalogue: Cat[]; value: number[]; onChange: (v: number[]) => void;
}) {
  const [q, setQ] = useState("");
  const list = catalogue.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div>
      <input className="input mb-2" placeholder="Cari brand…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="grid max-h-56 grid-cols-2 gap-1 overflow-y-auto rounded-xl border border-line p-2">
        {list.map((c) => {
          const on = value.includes(c.id);
          return (
            <label key={c.id} className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${on ? "bg-primary/10 font-semibold text-primary" : "hover:bg-primary/5"}`}>
              <input type="checkbox" checked={on}
                onChange={() => onChange(on ? value.filter((x) => x !== c.id) : [...value, c.id])} />
              {c.name}
            </label>
          );
        })}
      </div>
    </div>
  );
}

function CreateBrandModal({ open, catalogue, onClose, onDone }: {
  open: boolean; catalogue: Cat[]; onClose: () => void; onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [ids, setIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (open) { setName(""); setPhone(""); setIds([]); setError(""); } }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError("");
    try {
      const res = await fetch("/api/admin/create-brand", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, phone, catalogue_ids: ids }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error || "Gagal."); return; }
      await alertDialog({
        title: "Brand dibuka",
        text: `ID Staff: ${d.staff_id}\nPassword: ${d.password}\n\nBeri butiran ini kepada brand. Login di /login dan tukar password di Profile.`,
        variant: "success",
      });
      onDone();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add Brand" subtitle="Login BRD-### untuk HQ brand">
      <form onSubmit={submit} className="space-y-3">
        <div>
          <label className="label" htmlFor="br-name">Nama brand / syarikat</label>
          <input id="br-name" className="input" value={name} onChange={(e) => setName(e.target.value)}
            required autoFocus placeholder="e.g. KIYORA HQ" />
        </div>
        <div>
          <label className="label" htmlFor="br-phone">
            No telefon <span className="font-normal text-muted-fg">(optional)</span>
          </label>
          <input id="br-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0123456789" />
        </div>
        <div>
          <span className="label">Brand katalog</span>
          <CataloguePicker catalogue={catalogue} value={ids} onChange={setIds} />
        </div>
        <p className="rounded-xl bg-primary/5 px-3 py-2 text-xs text-muted-fg">
          <span className="mb-1 block font-semibold text-primary">{ONE_SHOP_HINT}</span>
          ID Staff (BRD-###) dijana automatik. Password pertama = ID Staff.
        </p>
        {error && (
          <p className="flex items-center gap-1.5 text-sm text-danger">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />{error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={saving || ids.length === 0}>
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Saving…</>
              : <><Check className="h-4 w-4" aria-hidden="true" />Save</>}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function AssignModal({ target, catalogue, onClose, onDone }: {
  target: BrandUser | null; catalogue: Cat[]; onClose: () => void; onDone: () => void;
}) {
  const [ids, setIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (target) { setIds(target.catalogue.map((c) => c.id)); setError(""); } }, [target]);

  async function save() {
    if (!target) return;
    setSaving(true); setError("");
    try {
      const res = await fetch("/api/admin/brand-users", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: target.id, catalogue_ids: ids }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error || "Gagal."); return; }
      onDone();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={!!target} onClose={onClose} title="Brand katalog" subtitle={target ? `${target.name} · ${target.staff_id}` : ""}>
      <div className="space-y-3">
        <CataloguePicker catalogue={catalogue} value={ids} onChange={setIds} />
        {error && <p className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save} disabled={saving || ids.length === 0}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}Save
          </button>
        </div>
      </div>
    </Modal>
  );
}

function EditModal({ target, onClose, onDone }: {
  target: BrandUser | null; onClose: () => void; onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (target) { setName(target.name); setPassword(""); setError(""); } }, [target]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    setSaving(true); setError("");
    try {
      const res = await fetch(`/api/admin/users/${target.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(password ? { name, password } : { name }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error || "Gagal."); return; }
      onDone();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={!!target} onClose={onClose} title="Edit Brand" subtitle={target?.staff_id ?? ""}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <label className="label" htmlFor="be-name"><Building2 className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />Nama</label>
          <input id="be-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="be-pass"><KeyRound className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />Password baru <span className="font-normal text-muted-fg">(kosong = kekal)</span></label>
          <input id="be-pass" className="input" type="text" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
