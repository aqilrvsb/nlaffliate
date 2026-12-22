"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, Check, Hourglass, IdCard, MessageCircle, Store } from "lucide-react";
import AuthShell from "@/components/AuthShell";
import { LANG_COOKIE, makeT, parseLang, translateText, type Lang } from "@/lib/i18n";
import { BRAND_SIGNUP_MSG, cleanCompany, companyProblem, loginIdProblem } from "@/lib/brandSignup";

/** lib/passwordRule SIGNUP_PASSWORD_MIN — that module reaches the DB (lib/staff), so it can't load here. */
const PW_MIN = 10;
/** Same as lib/staff normaliseStaffId: no spaces, upper-case. */
const normId = (s: string) => s.replace(/\s+/g, "").toUpperCase();
/** lib/accounts phoneClashError — composed on the server, so it is translated here with its parts. */
const CLASH_RE = /^Nombor WhatsApp ini sudah didaftarkan sebagai (.+) \((.*)\)\. Sila log masuk, atau hubungi admin jika ingin menukar peranan\.$/;

/**
 * Sign up as Brand — local TikTok Shop Malaysia stores only. The brand picks its
 * own login ID and password; the account waits for an admin's approval, so
 * there is no auto-login: the success screen only confirms the ID.
 */
export default function RegisterBrandPage() {
  // Language: ?lang= or the nl_lang cookie; BM by default (as on /login).
  const [lang, setLang] = useState<Lang>("bm");
  useEffect(() => {
    const cookie = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`))?.[1];
    setLang(parseLang(new URLSearchParams(window.location.search).get("lang")) ?? parseLang(cookie) ?? "bm");
  }, []);
  const t = makeT(lang);
  const errText = (msg: string) => {
    const m = CLASH_RE.exec(msg);
    return m
      ? t("Nombor WhatsApp ini sudah didaftarkan sebagai {role} ({id}). Sila log masuk, atau hubungi admin jika ingin menukar peranan.", { role: m[1], id: m[2] })
      : translateText(lang, msg);
  };

  const [company, setCompany] = useState("");
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [phone, setPhone] = useState("");
  const [localShop, setLocalShop] = useState(false);
  const [website, setWebsite] = useState(""); // honeypot — people never see it
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const loginHref = lang === "en" ? "/login?lang=en" : "/login";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const id = normId(loginId);
    const local = companyProblem(cleanCompany(company)) ?? loginIdProblem(id);
    if (local) return setError(translateText(lang, local));
    if (password.length < PW_MIN) return setError(t("Password mesti sekurang-kurangnya 10 aksara."));
    if (normId(password) === id) return setError(t("Password tidak boleh sama dengan ID login."));
    if (password !== password2) return setError(t("Password tidak sepadan."));
    setLoading(true);
    try {
      const res = await fetch("/api/auth/register-brand", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company, login_id: id, password, phone, local_shop: localShop, website }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) return setError(errText(String(data?.error || BRAND_SIGNUP_MSG.generic)));
      setPassword("");
      setPassword2("");
      setDone(String(data.login_id || id));
    } catch {
      setError(t("Pendaftaran gagal. Sila cuba lagi."));
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <AuthShell subtitle={t("Daftar akaun brand")}>
        <div className="card space-y-4">
          <div className="flex items-center gap-2 text-emerald-700">
            <Check className="h-5 w-5 shrink-0" aria-hidden="true" />
            <h2 className="text-lg font-bold">{t("Pendaftaran diterima")}</h2>
          </div>

          <div>
            <p className="label"><IdCard className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{t("ID login")}</p>
            <input className="input font-mono font-bold" value={done} readOnly aria-label={t("ID login")} />
          </div>

          <p className="flex items-start gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <Hourglass className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0">{t("Pendaftaran anda sedang menunggu kelulusan admin.")}</span>
          </p>
          <p className="flex items-start gap-1.5 rounded-xl bg-primary/5 px-3 py-2 text-xs text-muted-fg">
            <MessageCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0">{t("Anda akan dimaklumkan melalui WhatsApp bila diluluskan.")}</span>
          </p>

          <Link href={loginHref} className="btn w-full">{t("Ke halaman log masuk")}</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell subtitle={t("Daftar akaun brand")}>
      <form onSubmit={submit} className="card space-y-4">
        <div>
          <div className="flex items-center justify-between gap-2">
            <h2 className="min-w-0 text-lg font-bold text-ink">{t("Pendaftaran Brand")}</h2>
            <span className="chip shrink-0 bg-emerald-100 uppercase text-emerald-800">{t("Brand")}</span>
          </div>
          <p className="mt-1 text-xs text-muted-fg">{t("Untuk kedai TikTok Shop Malaysia (tempatan) sahaja.")}</p>
        </div>

        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{error}</span>
          </p>
        )}

        <div>
          <label className="label" htmlFor="company">{t("Nama brand / syarikat")}</label>
          <input id="company" className="input" autoComplete="organization" maxLength={80} value={company}
            onChange={(e) => setCompany(e.target.value)} required autoFocus />
        </div>
        <div>
          <label className="label" htmlFor="login_id">{t("ID login")}</label>
          <input id="login_id" className="input font-mono" autoComplete="username" autoCapitalize="characters"
            spellCheck={false} maxLength={20} value={loginId} aria-describedby="login_id_hint"
            onChange={(e) => setLoginId(normId(e.target.value))} required />
          <p id="login_id_hint" className="mt-1 text-xs text-muted-fg">{t("4–20 aksara: A–Z, 0–9, - atau _")}</p>
        </div>
        <div>
          <label className="label" htmlFor="password">{t("Password")}</label>
          <input id="password" className="input" type="password" autoComplete="new-password" value={password}
            aria-describedby="password_hint" onChange={(e) => setPassword(e.target.value)} required />
          <p id="password_hint" className="mt-1 text-xs text-muted-fg">{t("Sekurang-kurangnya 10 aksara dan tidak sama dengan ID login.")}</p>
        </div>
        <div>
          <label className="label" htmlFor="password2">{t("Ulang password")}</label>
          <input id="password2" className="input" type="password" autoComplete="new-password" value={password2}
            onChange={(e) => setPassword2(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="phone">{t("No WhatsApp")}</label>
          <input id="phone" className="input" type="tel" inputMode="tel" autoComplete="tel"
            placeholder={t("cth. 0123456789")} value={phone} onChange={(e) => setPhone(e.target.value)} required />
        </div>

        <label htmlFor="local_shop" className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-ink">
          <input id="local_shop" type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-emerald-700"
            checked={localShop} onChange={(e) => setLocalShop(e.target.checked)} required />
          <span className="min-w-0">{t("Kedai saya ialah kedai TikTok Shop Malaysia (tempatan)")}</span>
        </label>

        {/* Honeypot: hidden from people and screen readers; a bot that fills it is refused. */}
        <div aria-hidden="true" className="sr-only">
          <label htmlFor="website">Website</label>
          <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off"
            value={website} onChange={(e) => setWebsite(e.target.value)} />
        </div>

        <button className="btn w-full" disabled={loading}>
          <Store className="h-4 w-4" aria-hidden="true" />
          {loading ? t("Mendaftar…") : t("Daftar")}
        </button>

        <p className="text-center text-sm text-muted-fg">
          {t("Sudah ada akaun?")}{" "}
          <Link href={loginHref} className="font-semibold text-primary hover:underline">{t("Log masuk")}</Link>
        </p>
      </form>
    </AuthShell>
  );
}
