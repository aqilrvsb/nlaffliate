"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  UserRound, Phone, MapPin, Mail, Lock, Link2, Plus, Trash2,
  Check, AlertCircle, ExternalLink, Loader2, ArrowLeft, MessageCircle, Pencil, Coins,
} from "lucide-react";
import Link from "next/link";
import { confirmDialog } from "@/lib/swal";
import { CommissionButton, CommissionSummary } from "@/components/BrandCommission";
import LiveWaCard from "./LiveWaCard";
import RuleWebhookCard from "./RuleWebhookCard";

/** Owner 21-12-2026: rule webhooks are hidden for every role (bell only). Card + API stay, so it can come back. */
const SHOW_RULE_WEBHOOK = false;
import MarginCard from "./MarginCard";
import ProductCostCard from "./ProductCostCard";
import BeginnerCard from "./BeginnerCard";

type ProfileBrand = {
  id: number; name: string; wa_group_url: string | null;
  commission_type?: "percent" | "hour" | null;
  commission_value?: number | string | null;
};
type Profile = {
  id: number; label: string; url: string;
  brand_name?: string | null;
  wa_group_url?: string | null;
  brands?: ProfileBrand[];
};
const MAX_PROFILES = 10;

export default function ProfileSettings({ role }: { role: string }) {
  const router = useRouter();
  const [me, setMe] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/profile");
      const d = r.ok ? await r.json() : {};
      setMe(d.profile);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (loading)
    return (
      <div className="flex items-center gap-2 text-muted-fg">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…
      </div>
    );

  const home = role === "admin" ? "/admin" : role === "marketer" ? "/marketer" : role === "brand" ? "/brand" : "/affiliate";

  return (
    <div className="space-y-6">
      <div>
        <Link href={home}
          className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold text-muted-fg transition-colors hover:text-primary">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to dashboard
        </Link>
        <h1 className="text-2xl font-extrabold tracking-tight text-ink">Profile Settings</h1>
        <p className="text-sm text-muted-fg">Manage your account details and security.</p>
      </div>

      <AccountCard me={me} reload={load} refresh={() => router.refresh()} />
      {role === "marketer" && (
        <WaGroupCard me={me} reload={load} refresh={() => router.refresh()} />
      )}
      <PasswordCard />
      {role === "affiliate" && <TikTokProfilesCard />}
      {(role === "brand" || role === "admin") && <CurrencyCard role={role} />}
      {(role === "brand" || role === "admin") && <MarginCard />}
      {(role === "brand" || role === "admin") && <ProductCostCard />}
      {(role === "brand" || role === "admin") && <BeginnerCard />}
      {(role === "brand" || role === "admin") && <LiveWaCard />}
      {SHOW_RULE_WEBHOOK && (role === "brand" || role === "admin") && <RuleWebhookCard />}
      {(role === "brand" || role === "admin") && (
        <p className="card text-sm text-muted-fg">
          Kawalan iklan kini di tab Sambungan{" "}
          <Link href="/brand?tab=sambungan" className="font-semibold text-primary hover:underline">Buka Sambungan →</Link>
        </p>
      )}
    </div>
  );
}

/* ── Account details ──────────────────────────────── */

function AccountCard({ me, reload, refresh }: { me: any; reload: () => void; refresh: () => void }) {
  const [name, setName] = useState(me.name || "");
  const [phone, setPhone] = useState(me.phone || "");
  const [address, setAddress] = useState(me.address || "");
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setOk(false); setError("");
    const res = await fetch("/api/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, phone, address }),
    });
    const data = await res.json();
    setSaving(false);
    if (!res.ok) return setError(data.error || "Update failed");
    setOk(true); reload(); refresh();
  }

  return (
    <section className="card">
      <h2 className="mb-4 flex items-center gap-2 font-bold text-ink">
        <UserRound className="h-4 w-4 text-primary" aria-hidden="true" />
        Account Details
      </h2>

      <form onSubmit={save} className="space-y-4">
        <div>
          <label className="label" htmlFor="p-name">Full name</label>
          <input id="p-name" className="input" value={name}
            onChange={(e) => setName(e.target.value)} required />
        </div>

        <div>
          <label className="label" htmlFor="p-staff">ID Staff</label>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg"
              aria-hidden="true" />
            <input id="p-staff" className="input pl-9 font-mono opacity-60" value={me.staff_id || ""} disabled readOnly />
          </div>
          <p className="mt-1 text-xs text-muted-fg">ID Staff tidak boleh ditukar.</p>
        </div>

        <div>
          <label className="label" htmlFor="p-phone">WhatsApp No.</label>
          <div className="relative">
            <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg"
              aria-hidden="true" />
            <input id="p-phone" className="input pl-9" type="tel" inputMode="tel"
              placeholder="e.g. 0123456789" value={phone}
              onChange={(e) => setPhone(e.target.value)} required />
          </div>
        </div>

        <div>
          <label className="label" htmlFor="p-address">Address</label>
          <div className="relative">
            <MapPin className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-fg"
              aria-hidden="true" />
            <textarea id="p-address" className="input resize-none pl-9" rows={3}
              value={address} onChange={(e) => setAddress(e.target.value)} required />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button className="btn" disabled={saving}>
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Saving…</> : "Save changes"}
          </button>
          {ok && (
            <span className="flex items-center gap-1 text-sm font-medium text-emerald-600">
              <Check className="h-4 w-4" aria-hidden="true" />Saved
            </span>
          )}
          {error && (
            <span className="flex items-center gap-1 text-sm text-danger">
              <AlertCircle className="h-4 w-4" aria-hidden="true" />{error}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

/* ── WhatsApp group link (marketer only) ──────────── */

/**
 * The marketer sets one group link here; every affiliate assigned to them
 * sees it in their sidebar automatically — no per-affiliate sharing needed.
 */
function WaGroupCard({ me, reload, refresh }: { me: any; reload: () => void; refresh: () => void }) {
  const [url, setUrl] = useState(me.wa_group_url || "");
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setOk(false); setError("");
    const res = await fetch("/api/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: me.name, phone: me.phone, address: me.address,
        wa_group_url: url,
      }),
    });
    const data = await res.json();
    setSaving(false);
    if (!res.ok) return setError(data.error || "Update failed");
    setOk(true); reload(); refresh();
  }

  return (
    <section className="card">
      <h2 className="mb-1 flex items-center gap-2 font-bold text-ink">
        <MessageCircle className="h-4 w-4 text-emerald-600" aria-hidden="true" />
        WhatsApp Group Link
      </h2>
      <p className="mb-4 text-xs text-muted-fg">
        Every affiliate assigned to you sees this link in their sidebar. Leave
        it blank to hide it.
      </p>

      <form onSubmit={save} className="space-y-4">
        <div>
          <label className="label" htmlFor="wa-group">Group invite link</label>
          <div className="relative">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg"
              aria-hidden="true" />
            <input id="wa-group" className="input pl-9" type="url"
              placeholder="https://chat.whatsapp.com/…"
              value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button className="btn" disabled={saving}>
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Saving…</> : "Save link"}
          </button>
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-1 text-sm font-semibold text-accent hover:underline">
              Open <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
          {ok && (
            <span className="flex items-center gap-1 text-sm font-medium text-emerald-600">
              <Check className="h-4 w-4" aria-hidden="true" />Saved
            </span>
          )}
          {error && (
            <span className="flex items-center gap-1 text-sm text-danger">
              <AlertCircle className="h-4 w-4" aria-hidden="true" />{error}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

/* ── Change password ──────────────────────────────── */

function PasswordCard() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);
  const [error, setError] = useState("");

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setOk(false); setError("");
    if (next !== confirm) return setError("New passwords do not match.");
    setSaving(true);
    const res = await fetch("/api/profile/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current_password: cur, new_password: next }),
    });
    const data = await res.json();
    setSaving(false);
    if (!res.ok) return setError(data.error || "Update failed");
    setCur(""); setNext(""); setConfirm(""); setOk(true);
  }

  return (
    <section className="card">
      <h2 className="mb-4 flex items-center gap-2 font-bold text-ink">
        <Lock className="h-4 w-4 text-primary" aria-hidden="true" />
        Change Password
      </h2>

      <form onSubmit={save} className="space-y-4">
        <div>
          <label className="label" htmlFor="pw-cur">Current password</label>
          <input id="pw-cur" className="input" type="password" autoComplete="current-password"
            value={cur} onChange={(e) => setCur(e.target.value)} required />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="pw-new">New password</label>
            <input id="pw-new" className="input" type="password" autoComplete="new-password"
              value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} />
            <p className="mt-1 text-xs text-muted-fg">At least 8 characters, and not the same as your login ID.</p>
          </div>
          <div>
            <label className="label" htmlFor="pw-con">Confirm new password</label>
            <input id="pw-con" className="input" type="password" autoComplete="new-password"
              value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={8} />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button className="btn" disabled={saving}>
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Updating…</> : "Update password"}
          </button>
          {ok && (
            <span className="flex items-center gap-1 text-sm font-medium text-emerald-600">
              <Check className="h-4 w-4" aria-hidden="true" />Password updated
            </span>
          )}
          {error && (
            <span className="flex items-center gap-1 text-sm text-danger">
              <AlertCircle className="h-4 w-4" aria-hidden="true" />{error}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

/**
 * One TikTok link, editable in place.
 *
 * A mistyped handle used to mean delete-and-re-add, which is refused once
 * lives are booked against the link — so the only fix was to leave it wrong.
 */
function ProfileRow({
  p, reload, onRemove,
}: { p: Profile; reload: () => void; onRemove: () => void }) {
  const [edit, setEdit] = useState(false);
  const [label, setLabel] = useState(p.label);
  const [url, setUrl] = useState(p.url);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rates, setRates] = useState(false);

  async function save() {
    setBusy(true); setError("");
    const res = await fetch(`/api/profiles/${p.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    setBusy(false);
    if (!res.ok) return setError(data.error || "Could not save.");
    setEdit(false);
    reload();
  }

  if (edit) {
    return (
      <div className="rounded-xl border border-primary/40 bg-white/70 p-3">
        <input className="input !py-2 text-sm" type="url" value={url} aria-label="TikTok URL"
          onChange={(e) => setUrl(e.target.value)} placeholder="https://www.tiktok.com/@username" />
        {error && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-danger">
            <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{error}
          </p>
        )}
        <div className="mt-2 flex items-center gap-2">
          <button className="btn !py-1.5 text-xs" onClick={save} disabled={busy || !url}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
            Save
          </button>
          <button className="btn-ghost !py-1.5 text-xs"
            onClick={() => { setEdit(false); setUrl(p.url); setError(""); }}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-white/60 px-3 py-2.5">
      <div className="min-w-0">
        {/* The URL is the account — a name derived from it just repeated the
            same string in a shorter form. */}
        <a href={p.url} target="_blank" rel="noopener noreferrer"
          className="flex items-center gap-1 truncate text-sm font-semibold text-accent hover:underline">
          <span className="truncate">{p.url}</span>
          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
        </a>
        {(p.brands ?? []).length > 0 && (
          <span className="mt-1 flex flex-wrap gap-1">
            {(p.brands ?? []).map((b) => (
              <span key={b.id} className="chip bg-primary/10 text-primary">{b.name}</span>
            ))}
          </span>
        )}
        {/* The WhatsApp groups live on the Brand tab now — grouped by brand
            rather than repeated under every link that carries it. */}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {/* What each brand on this link pays — read-only, since the rate is
            the marketer's to set. */}
        <CommissionButton onClick={() => setRates(true)} />
        <button onClick={() => setEdit(true)}
          className="cursor-pointer rounded-lg p-2 text-muted-fg transition-colors duration-200 hover:bg-accent/10 hover:text-accent"
          aria-label={`Edit ${p.url}`}>
          <Pencil className="h-4 w-4" aria-hidden="true" />
        </button>
        <button onClick={onRemove}
          className="cursor-pointer rounded-lg p-2 text-muted-fg transition-colors duration-200 hover:bg-danger/10 hover:text-danger"
          aria-label={`Delete ${p.url}`}>
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <CommissionSummary open={rates} brands={p.brands ?? []}
        onClose={() => setRates(false)} />
    </div>
  );
}

/* ── TikTok profiles (moved here from the dashboard) ── */

function TikTokProfilesCard() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/profiles");
      const d = r.ok ? await r.json() : {};
      setProfiles(d.profiles || []);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const atMax = profiles.length >= MAX_PROFILES;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!res.ok) return setError(data.error);
    setLabel(""); setUrl(""); load();
  }

  async function remove(id: number) {
    if (!(await confirmDialog({ title: "Delete this profile link?", danger: true }))) return;
    await fetch(`/api/profiles/${id}`, { method: "DELETE" });
    load();
  }

  return (
    <section className="card">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold text-ink">
          <Link2 className="h-4 w-4 text-primary" aria-hidden="true" />
          My TikTok Profiles
        </h2>
        <span className="chip bg-muted text-muted-fg">{profiles.length}/{MAX_PROFILES}</span>
      </div>

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-fg">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading…
        </p>
      ) : (
        <>
          <div className="space-y-2">
            {profiles.map((p) => (
              <ProfileRow key={p.id} p={p} reload={load} onRemove={() => remove(p.id)} />
            ))}
            {profiles.length === 0 && (
              <p className="rounded-xl border border-dashed border-line py-6 text-center text-sm text-muted-fg">
                No profiles yet — add your first one below.
              </p>
            )}
          </div>

          {!atMax ? (
            <form onSubmit={add} className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
              <input className="input" type="url" placeholder="https://www.tiktok.com/@username"
                value={url} onChange={(e) => setUrl(e.target.value)} required aria-label="TikTok URL" />
              <button className="btn"><Plus className="h-4 w-4" aria-hidden="true" />Add</button>
            </form>
          ) : (
            <p className="mt-4 text-xs font-medium text-muted-fg">
              Maximum of {MAX_PROFILES} links reached.
            </p>
          )}
          {error && (
            <p className="mt-2 flex items-center gap-1.5 text-sm text-danger">
              <AlertCircle className="h-4 w-4" aria-hidden="true" />{error}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/* ── Currency Convert (brands; admin while acting as a brand) ─────── */

type FxRate = { currency: string; per_myr: number; updated_at: string | null };
type FxUse = { currency: string; accounts: number; linked: boolean; waiting: boolean };
const SUGGESTED = ["IDR", "USD", "SGD", "THB", "PHP", "VND", "CNY", "EUR", "GBP"];
const fmtRate = (n: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 }).format(n);

function CurrencyCard({ role }: { role: string }) {
  const [d, setD] = useState<{ brand: string; staff_id: string; home: string; rates: FxRate[]; used: FxUse[] } | null>(null);
  const [hidden, setHidden] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const [val, setVal] = useState("");
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/fx");
      if (!r.ok) return setHidden(true); // not a brand context (e.g. admin not acting as a brand)
      setD(await r.json());
    } catch {
      setHidden(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(currency: string, rate: string) {
    const n = Number(String(rate).replace(/,/g, ""));
    if (!/^[A-Z]{3}$/.test(currency)) return setMsg({ ok: false, text: "Currency code must be 3 letters, e.g. IDR." });
    if (!(n > 0)) return setMsg({ ok: false, text: "The rate must be a number above 0." });
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/brand/fx", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currency, per_myr: n }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Save failed");
      setD((p) => (p ? { ...p, rates: j.rates, used: j.used } : p));
      setEdit(null); setAdding(false); setCode(""); setVal("");
      setMsg({ ok: true, text: `Saved — figures in ${currency} are now converted at 1 MYR = ${fmtRate(n)} ${currency}.` });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Save failed" });
    } finally {
      setBusy(false);
    }
  }
  async function remove(currency: string) {
    const using = d?.used.find((u) => u.currency === currency && u.linked);
    if (!(await confirmDialog({
      title: `Delete the ${currency} rate?`,
      text: using ? `${using.accounts} ad account(s) bill in ${currency}; they stop being counted until a rate is set again.` : undefined,
      danger: true,
    }))) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/brand/fx?currency=${currency}`, { method: "DELETE" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Delete failed");
      setD((p) => (p ? { ...p, rates: j.rates, used: j.used } : p));
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Delete failed" });
    } finally {
      setBusy(false);
    }
  }

  if (hidden) return null;
  return (
    <section className="card scroll-mt-24" id="currency">
      <h2 className="mb-1 flex items-center gap-2 font-bold text-ink">
        <Coins className="h-4 w-4 text-primary" aria-hidden="true" />
        Currency Convert · Tukaran Mata Wang
      </h2>
      <p className="mb-4 text-sm text-muted-fg">
        Fixed rates for TikTok ad accounts that bill in another currency. Their spend and gross revenue are shown in RM
        at these rates (marked ≈); TikTok&apos;s original figures are kept, so changing a rate recomputes everything at once.
        {d && <> Brand: <b className="text-ink">{d.brand}{d.staff_id ? ` · ${d.staff_id}` : ""}</b>{role === "admin" ? " (editing as admin)" : ""}.</>}
      </p>
      {!d ? (
        <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading…</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[480px] text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-fg">
                <tr>
                  <th className="px-3 py-2 font-semibold">Currency</th>
                  <th className="px-3 py-2 font-semibold">1 MYR = ?</th>
                  <th className="px-3 py-2 font-semibold">Updated</th>
                  <th className="px-3 py-2 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {d.rates.length === 0 && !adding && (
                  <tr><td colSpan={4} className="px-3 py-4 text-center text-muted-fg">No rates yet.</td></tr>
                )}
                {d.rates.map((r) => (
                  <tr key={r.currency} className="border-t border-line/60">
                    <td className="px-3 py-2 font-bold text-ink">{r.currency}</td>
                    <td className="px-3 py-2 tabular-nums">
                      {edit === r.currency ? (
                        <input className="input !py-1.5 w-36" inputMode="decimal" autoFocus value={val}
                          onChange={(e) => setVal(e.target.value)} aria-label={`1 MYR in ${r.currency}`}
                          onKeyDown={(e) => { if (e.key === "Enter") save(r.currency, val); if (e.key === "Escape") setEdit(null); }} />
                      ) : <>{fmtRate(r.per_myr)} {r.currency} <span className="text-xs text-muted-fg">(fixed)</span></>}
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-fg">{r.updated_at ? `${r.updated_at.slice(8, 10)}-${r.updated_at.slice(5, 7)}-${r.updated_at.slice(0, 4)} ${r.updated_at.slice(11)}` : "—"}</td>
                    <td className="px-3 py-2 text-right">
                      {edit === r.currency ? (
                        <span className="inline-flex gap-1">
                          <button className="btn !px-3 !py-1.5" disabled={busy} onClick={() => save(r.currency, val)}>
                            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}Save
                          </button>
                          <button className="btn-ghost !px-3 !py-1.5" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
                        </span>
                      ) : (
                        <span className="inline-flex gap-1">
                          <button className="btn-ghost !px-2.5 !py-1.5" disabled={busy} aria-label={`Edit ${r.currency}`}
                            onClick={() => { setEdit(r.currency); setVal(String(r.per_myr)); setAdding(false); }}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />Edit
                          </button>
                          <button className="btn-ghost !px-2.5 !py-1.5 text-danger" disabled={busy} aria-label={`Delete ${r.currency}`}
                            onClick={() => remove(r.currency)}>
                            <Trash2 className="h-4 w-4" aria-hidden="true" />Delete
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
                {adding && (
                  <tr className="border-t border-line/60">
                    <td className="px-3 py-2">
                      <input className="input !py-1.5 w-24 uppercase" maxLength={3} list="fx-codes" placeholder="USD" autoFocus
                        value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))} aria-label="Currency code" />
                      <datalist id="fx-codes">
                        {SUGGESTED.filter((c) => !d.rates.some((r) => r.currency === c)).map((c) => <option key={c} value={c} />)}
                      </datalist>
                    </td>
                    <td className="px-3 py-2">
                      <input className="input !py-1.5 w-36" inputMode="decimal" placeholder="e.g. 0.21" value={val}
                        onChange={(e) => setVal(e.target.value)} aria-label="Units per 1 MYR"
                        onKeyDown={(e) => { if (e.key === "Enter") save(code, val); }} />
                    </td>
                    <td />
                    <td className="px-3 py-2 text-right">
                      <span className="inline-flex gap-1">
                        <button className="btn !px-3 !py-1.5" disabled={busy} onClick={() => save(code, val)}>
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}Save
                        </button>
                        <button className="btn-ghost !px-3 !py-1.5" disabled={busy} onClick={() => { setAdding(false); setCode(""); setVal(""); }}>Cancel</button>
                      </span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {!adding && (
            <button className="btn-ghost mt-3 !py-2" disabled={busy} onClick={() => { setAdding(true); setEdit(null); setCode(""); setVal(""); }}>
              <Plus className="h-4 w-4" aria-hidden="true" />Add currency
            </button>
          )}
          {d.used.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-muted-fg">
              {d.used.map((u) => {
                const rate = d.rates.find((r) => r.currency === u.currency);
                return (
                  <li key={u.currency}>
                    <b className="text-ink">{u.currency}</b> · {u.accounts} ad account{u.accounts === 1 ? "" : "s"} for your shop ·{" "}
                    {rate
                      ? <>converted at 1 MYR = {fmtRate(rate.per_myr)} {u.currency}</>
                      : <span className="font-semibold text-danger">no rate — not counted until you set one</span>}
                  </li>
                );
              })}
            </ul>
          )}
          {msg && (
            <p className={`mt-2 flex items-center gap-1.5 text-sm ${msg.ok ? "text-emerald-700" : "text-danger"}`}>
              {msg.ok ? <Check className="h-4 w-4" aria-hidden="true" /> : <AlertCircle className="h-4 w-4" aria-hidden="true" />}{msg.text}
            </p>
          )}
        </>
      )}
    </section>
  );
}
