"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Clock, LogIn } from "lucide-react";
import AuthShell from "@/components/AuthShell";
import { LANG_COOKIE, makeT, parseLang, translateText, type Lang } from "@/lib/i18n";

export default function LoginPage() {
  const router = useRouter();
  // Language: ?lang= (the middleware also stores it) or the nl_lang cookie; BM by default.
  const [lang, setLang] = useState<Lang>("bm");
  useEffect(() => {
    const cookie = document.cookie.match(new RegExp(`(?:^|; )${LANG_COOKIE}=([^;]*)`))?.[1];
    setLang(parseLang(new URLSearchParams(window.location.search).get("lang")) ?? parseLang(cookie) ?? "bm");
  }, []);
  const t = makeT(lang);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  // "pending" (waiting for admin approval) shows as an amber notice, not an error.
  const [wait, setWait] = useState(false);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setWait(false);
    setLoading(true);
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login, password }),
    });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) {
      setWait(data.code === "pending");
      return setError(translateText(lang, data.error) || "Login failed");
    }
    // Only the TikTok Shop install claim and an AI app's sign-in may ask to come back here (no open redirect).
    const next = new URLSearchParams(window.location.search).get("next") || "";
    if (/^\/tiktok-shop\/claim\?c=[a-f0-9]{32}$/.test(next) || /^\/oauth\/authorize\?[A-Za-z0-9._~%&=+*-]+$/.test(next)) {
      router.push(next);
      router.refresh();
      return;
    }
    router.push(
      data.role === "admin" ? "/admin"
        : data.role === "brand" ? "/brand"
        : data.role === "marketer" || data.role === "leader" || data.role === "director" ? "/marketer"
          : "/affiliate"
    );
    router.refresh();
  }

  return (
    <AuthShell subtitle="TikTok Live scheduling & results">
      <form onSubmit={submit} className="card space-y-4">
        <h2 className="text-lg font-bold text-ink">Log in</h2>

        {error && (wait ? (
          <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
            <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span><b className="block">{error}</b>{t("Anda akan dimaklumkan melalui WhatsApp bila diluluskan.")}</span>
          </p>
        ) : (
          <p className="flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger" role="alert">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {error}
          </p>
        ))}

        <div>
          <label className="label" htmlFor="login">{t("ID Staff")}</label>
          <input id="login" className="input font-mono" autoComplete="username"
            placeholder="MNL-001 / AFL-001"
            value={login} onChange={(e) => setLogin(e.target.value)} required autoFocus />
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <input id="password" className="input" type="password" autoComplete="current-password"
            value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>

        <button className="btn w-full" disabled={loading}>
          <LogIn className="h-4 w-4" aria-hidden="true" />
          {loading ? "Logging in…" : "Log in"}
        </button>

      </form>
    </AuthShell>
  );
}
