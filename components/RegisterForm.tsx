"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, UserPlus, IdCard, Check, MessageCircle, Clock } from "lucide-react";
import AuthShell from "@/components/AuthShell";
import { LANG_COOKIE, makeT, parseLang, translateText, type Lang } from "@/lib/i18n";

type Role = "affiliate" | "marketer" | "admin";

const roleMeta: Record<Role, { title: string; subtitle: string; tone: string }> = {
  affiliate: {
    title: "Daftar Affiliate",
    subtitle: "Daftar akaun affiliate",
    tone: "bg-primary/10 text-primary",
  },
  marketer: {
    title: "Daftar Marketer",
    subtitle: "Daftar akaun marketer",
    tone: "bg-accent/10 text-accent",
  },
  admin: {
    title: "Admin Sign Up",
    subtitle: "—",
    tone: "bg-accent/10 text-accent",
  },
};

/** Same minimum the server enforces (lib/passwordRule SIGNUP_PASSWORD_MIN). */
const PW_MIN = 10;

/**
 * Self-registration for a marketer or an affiliate. Every self-registration
 * waits for an admin (lib/approval): after submit the page shows the generated
 * ID Staff and the "menunggu kelulusan admin" notice — never a dashboard.
 */
export default function RegisterForm({ role }: { role: Role }) {
  const meta = roleMeta[role];
  // Language: ?lang= or the nl_lang cookie, BM by default (as on /login).
  const [lang, setLang] = useState<Lang>("bm");
  useEffect(() => {
    const cookie = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`))?.[1];
    setLang(parseLang(new URLSearchParams(window.location.search).get("lang")) ?? parseLang(cookie) ?? "bm");
  }, []);
  const t = makeT(lang);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Once created, we show the generated ID and the pending notice.
  const [done, setDone] = useState<{
    staff_id: string; notified: boolean; queued: boolean; notify_note: string | null;
  } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password.length < PW_MIN) return setError(t("Password mesti sekurang-kurangnya {n} aksara.", { n: PW_MIN }));
    if (password !== password2) return setError(t("Password tidak sama."));
    setLoading(true);
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, phone, address, role, password }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setLoading(false);
    if (!res || !res.ok) return setError(translateText(lang, data.error) || t("Pendaftaran gagal."));
    setDone({
      staff_id: data.staff_id, notified: !!data.notified, queued: data.wa_status === "queued",
      notify_note: data.notify_note ?? null,
    });
  }

  if (done) {
    return (
      <AuthShell subtitle={t(meta.subtitle)}>
        <div className="card space-y-4">
          <div className="flex items-center gap-2 text-emerald-700">
            <Check className="h-5 w-5" aria-hidden="true" />
            <h2 className="text-lg font-bold">{t("Pendaftaran diterima")}</h2>
          </div>

          <div>
            <p className="label"><IdCard className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{t("ID Staff")}</p>
            <input className="input font-mono font-bold" value={done.staff_id} readOnly aria-label={t("ID Staff")} />
            <p className="mt-1 text-xs text-muted-fg">{t("Simpan ID ini — anda log masuk dengan ID ini dan password yang anda tetapkan.")}</p>
          </div>

          <p className="flex items-start gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <b className="block">{t("Pendaftaran anda sedang menunggu kelulusan admin.")}</b>
              {t("Anda akan dimaklumkan melalui WhatsApp bila diluluskan.")}
              {role === "affiliate" && <> {t("Selepas diluluskan, akaun affiliate dibuka bila seorang marketer mengaktifkannya.")}</>}
            </span>
          </p>

          <p className={`flex items-start gap-1.5 rounded-xl px-3 py-2 text-xs ${
            done.notified ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-700"
          }`}>
            <MessageCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {done.notified
              ? t("ID Staff telah dihantar melalui WhatsApp.")
              : done.queued
                ? t("WhatsApp akan dihantar sebentar lagi — sila simpan ID Staff di atas.")
                : t("WhatsApp tidak dihantar — sila simpan ID Staff di atas.")}
          </p>

          <Link href="/login" className="btn w-full">{t("Ke halaman log masuk")}</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell subtitle={t(meta.subtitle)}>
      <form onSubmit={submit} className="card space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-ink">{t(meta.title)}</h2>
          <span className={`chip ${meta.tone} uppercase`}>{role}</span>
        </div>

        {error && (
          <p className="flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger" role="alert">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {error}
          </p>
        )}

        <div>
          <label className="label" htmlFor="name">{t("Nama penuh")}</label>
          <input id="name" className="input" autoComplete="name" value={name}
            onChange={(e) => setName(e.target.value)} required autoFocus />
        </div>
        <div>
          <label className="label" htmlFor="phone">{t("No WhatsApp")}</label>
          <input id="phone" className="input" type="tel" inputMode="tel" autoComplete="tel"
            placeholder={t("contoh 0123456789")} value={phone}
            onChange={(e) => setPhone(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="address">
            {t("Alamat")} <span className="font-normal text-muted-fg">{t("(pilihan)")}</span>
          </label>
          <textarea id="address" className="input resize-none" rows={2} autoComplete="street-address"
            value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input id="password" className="input" type="password" autoComplete="new-password"
            minLength={PW_MIN} value={password} onChange={(e) => setPassword(e.target.value)} required />
          <p className="mt-1 text-xs text-muted-fg">{t("Sekurang-kurangnya {n} aksara.", { n: PW_MIN })}</p>
        </div>
        <div>
          <label className="label" htmlFor="password2">{t("Ulang password")}</label>
          <input id="password2" className="input" type="password" autoComplete="new-password"
            minLength={PW_MIN} value={password2} onChange={(e) => setPassword2(e.target.value)} required />
        </div>

        <p className="rounded-xl bg-primary/5 px-3 py-2 text-xs text-muted-fg">
          {t("ID Staff dijana automatik dan dipaparkan selepas daftar. Akaun dibuka selepas diluluskan oleh admin.")}
        </p>

        <button className="btn w-full" disabled={loading}>
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          {loading ? t("Mendaftar…") : t("Daftar")}
        </button>

        <p className="text-center text-sm text-muted-fg">
          {t("Sudah ada akaun?")}{" "}
          <Link href="/login" className="font-semibold text-primary hover:underline">{t("Log masuk")}</Link>
        </p>
      </form>
    </AuthShell>
  );
}
