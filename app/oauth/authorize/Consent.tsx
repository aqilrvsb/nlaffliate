"use client";

import { useState } from "react";
import { AlertCircle, Bot, Check, Loader2 } from "lucide-react";
import { makeT, type Lang } from "@/lib/i18n";

/** Allow / refuse one AI app. Reading is the default; proposing is the brand's own choice. */
export function Consent({ lang, params, brand, brandName, staffId, app, host, propose, login }: {
  lang: Lang; params: Record<string, string>; brand: number; brandName: string; staffId: string; app: string; host: string; propose: boolean; login: string;
}) {
  const t = makeT(lang);
  const [scope, setScope] = useState<"read" | "propose">("read");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const send = async (allow: boolean) => {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/oauth/approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ params, brand, scope, allow }) });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.to) throw new Error(d?.error || t("Sambungan gagal."));
      window.location.href = d.to;
    } catch (e: any) { setErr(String(e?.message || e)); setBusy(false); }
  };
  const opt = (v: "read" | "propose", title: string, text: string) => (
    <label className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm ${scope === v ? "border-primary bg-primary/5" : "border-line"}`}>
      <input type="radio" name="scope" className="mt-1" checked={scope === v} onChange={() => setScope(v)} />
      <span><b className="block text-ink">{title}</b><span className="text-xs text-muted-fg">{text}</span></span>
    </label>
  );
  return (
    <div className="card space-y-4">
      <h2 className="flex items-start gap-2 text-lg font-bold text-ink"><Bot className="mt-1 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />{t("Benarkan {app} akses data brand ini?", { app })}</h2>
      <dl className="space-y-1 rounded-xl bg-ink/5 px-3 py-2 text-sm">
        <div className="flex justify-between gap-3"><dt className="text-muted-fg">Brand</dt><dd className="text-right font-semibold text-ink">{brandName} ({staffId})</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-muted-fg">{t("Hantar ke")}</dt><dd className="break-all text-right font-semibold text-ink">{host}</dd></div>
      </dl>
      <div className="space-y-2">
        {opt("read", t("Baca sahaja"), t("AI hanya membaca data: jualan, LIVE, kempen, produk dan video."))}
        {opt("propose", t("Baca + Cadang"), t("AI juga boleh hantar cadangan perubahan. Tiada apa berubah di TikTok sehingga anda tekan Lulus."))}
      </div>
      {propose && scope === "read" && <p className="text-xs text-muted-fg">{t("App ini boleh juga menghantar cadangan jika anda pilih Baca + Cadang.")}</p>}
      <p className="text-xs text-muted-fg">{t("Teruskan hanya jika anda sendiri yang memulakan sambungan ini. Anda boleh batalkan bila-bila masa dalam tab MCP.")}</p>
      {err && <p className="flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger" role="alert"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{err}</p>}
      <button type="button" className="btn w-full" disabled={busy} onClick={() => void send(true)}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}{t("Benarkan")}
      </button>
      <button type="button" className="btn-ghost w-full" disabled={busy} onClick={() => void send(false)}>{t("Tolak")}</button>
      <a href={login} className="block text-center text-xs font-semibold text-primary underline">{t("Bukan brand ini? Log masuk akaun lain")}</a>
    </div>
  );
}
