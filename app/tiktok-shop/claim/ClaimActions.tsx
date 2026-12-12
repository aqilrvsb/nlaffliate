"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, LogOut, AlertCircle } from "lucide-react";

function ErrorLine({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{text}
    </p>
  );
}

/** Confirm → attach the parked authorisation to the current brand. */
export function ClaimConfirm({ c }: { c: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function confirm() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/tiktok-shop/claim", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ c }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Sambungan gagal.");
      window.location.href = "/brand?tab=sambungan&shop=connected";
    } catch (e: any) {
      setError(e?.message || "Sambungan gagal.");
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <ErrorLine text={error} />
      <button className="btn w-full" onClick={confirm} disabled={busy}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
        {busy ? "Menyambung & menarik data…" : "Ya, sambung kedai ini"}
      </button>
      <a href="/brand" className="btn-ghost w-full">Batal</a>
    </div>
  );
}

/** Admin: manage a brand (same as Admin → List Brand → Urus), then come back here. */
export function PickBrand({ brands }: { brands: { id: number; label: string }[] }) {
  const [id, setId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function go() {
    if (!id) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/act-as-brand", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand_user_id: Number(id) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal.");
      window.location.reload();
    } catch (e: any) {
      setError(e?.message || "Gagal.");
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <ErrorLine text={error} />
      <select className="input" value={id} onChange={(e) => setId(e.target.value)} aria-label="Pilih brand">
        <option value="">— Pilih brand —</option>
        {brands.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
      </select>
      <button className="btn w-full" onClick={go} disabled={!id || busy}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}Teruskan sebagai brand ini
      </button>
    </div>
  );
}

/** Wrong role: log out and log in as the brand, returning here. */
export function SwitchAccount({ next }: { next: string }) {
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    window.location.href = `/login?next=${encodeURIComponent(next)}`;
  }
  return (
    <button className="btn w-full" onClick={go} disabled={busy}>
      <LogOut className="h-4 w-4" aria-hidden="true" />Log keluar & log masuk sebagai brand
    </button>
  );
}
