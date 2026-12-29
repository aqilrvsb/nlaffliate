"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Bot, Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { useT } from "@/lib/lang";
import { confirmDialog, toast } from "@/lib/swal";
import { fmtDate } from "@/lib/format";

/**
 * Tab MCP: sign-ins and keys that let the brand's own AI (Claude Code, Cursor, VS Code, n8n …)
 * read this brand's data through /api/mcp, and — with the "Baca + Cadang" scope — file GMV Max change
 * proposals that wait for the brand's approval (Kempen GMV Max → Cadangan). Brand logins and admins only:
 * the API answers 403 to anyone else and the card hides itself.
 */
type Key = {
  id: number; name: string; prefix: string; scope: "read" | "propose"; login?: boolean; created_at: string;
  last_used_at: string | null; revoked_at: string | null; calls_7d: number;
};
type Call = {
  id: number; created_at: string; key_name: string; tool: string; ok: boolean; error: string | null;
  user_request: string | null; args: unknown; result_rows: number | null; ms: number | null;
};
type Resp = {
  keys: Key[]; limits: { keys: number; per_min: number; per_day: number }; tools: { name: string; title: string; propose: boolean }[];
  calls?: Call[];
};
/** Arguments as one short line ("days: 7 · campaign_id: 123"), for the activity list. */
const argLine = (a: unknown) => {
  if (!a || typeof a !== "object") return "";
  return Object.entries(a as Record<string, unknown>).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ").slice(0, 160);
};

const hm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kuala_Lumpur" });
const when = (iso: string) => `${fmtDate(new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 10))} ${hm(iso)}`;

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast(done);
}

function CopyBlock({ label, text, copied, btn }: { label: string; text: string; copied: string; btn: string }) {
  return (
    <div className="mt-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-muted-fg">{label}</span>
        <button type="button" onClick={() => copy(text, copied)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-primary hover:bg-primary/10">
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          {btn}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre rounded-lg bg-ink/90 px-3 py-2 text-[11px] leading-relaxed text-white">{text}</pre>
    </div>
  );
}

/** Tab "MCP (Sambung AI)": the address every AI app needs, steps per app, then keys and activity. */
export function McpTab() {
  const t = useT();
  const url = typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "https://www.nlaffliatearmy.com/api/mcp";
  const copied = t("Disalin ke clipboard");
  const steps: { app: string; how: string[]; code?: string }[] = [
    { app: "Claude (web, desktop)", how: [t("Buka Settings → Connectors → Add custom connector."), t("Tampal alamat MCP di atas, kemudian tekan Add dan Connect."), t("Log masuk akaun brand anda, kemudian tekan Benarkan.")] },
    { app: "ChatGPT", how: [t("Buka Settings → Apps / Connectors, dan hidupkan Developer mode (perlu pelan berbayar)."), t("Cipta connector baharu, tampal alamat MCP di atas, dan pilih OAuth."), t("Log masuk akaun brand anda, kemudian tekan Benarkan.")] },
    { app: "Claude Code", how: [t("Jalankan arahan ini, kemudian taip /mcp untuk log masuk.")], code: `claude mcp add --transport http nl-affiliate ${url}` },
    { app: "Cursor / VS Code", how: [t("Tambah dalam fail tetapan MCP, kemudian log masuk bila diminta.")], code: JSON.stringify({ mcpServers: { "nl-affiliate": { url } } }, null, 2) },
    { app: t("n8n dan app lain"), how: [t("Jika app tidak menyokong log masuk, cipta kunci di bawah dan guna sebagai Bearer token.")] },
  ];
  return (
    <div className="space-y-4">
      <div className="glass rounded-2xl p-5 text-sm">
        <h2 className="flex items-center gap-2 text-lg font-extrabold text-ink"><Bot className="h-5 w-5 text-primary" aria-hidden="true" />{t("Sambungkan AI anda")}</h2>
        <p className="mt-1 text-muted-fg">{t("Satu alamat untuk semua app AI. Sambung sekali, kemudian tanya AI tentang jualan, LIVE dan iklan brand ini.")}</p>
        <CopyBlock label={t("Alamat MCP")} text={url} copied={copied} btn={t("Salin")} />
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {steps.map((s) => (
            <div key={s.app} className="min-w-0 rounded-xl border border-line bg-white/60 p-3">
              <p className="font-bold text-ink">{s.app}</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-muted-fg">{s.how.map((h) => <li key={h}>{h}</li>)}</ol>
              {s.code && <CopyBlock label={t("Salin ini")} text={s.code} copied={copied} btn={t("Salin")} />}
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted-fg">{t("Nama menu dalam app AI boleh berubah mengikut versi. Setiap sambungan disenaraikan di bawah dan boleh dibatalkan bila-bila masa.")}</p>
      </div>
      <McpCard />
    </div>
  );
}

function McpCard() {
  const t = useT();
  const [d, setD] = useState<Resp | null>(null);
  const [hidden, setHidden] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "propose">("read");
  const [fresh, setFresh] = useState<{ key: string; name: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/mcp", { cache: "no-store" });
      if (r.status === 403 || r.status === 404) { setHidden(true); return; }
      if (!r.ok) throw new Error();
      setD(await r.json());
      setErr("");
    } catch {
      setErr(t("Tidak dapat memuatkan kunci AI."));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  if (hidden) return null;

  const active = (d?.keys ?? []).filter((k) => !k.revoked_at);
  const url = typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "https://www.nlaffliatearmy.com/api/mcp";

  const create = async () => {
    const n = name.trim();
    if (n.length < 2) { setErr(t("Beri nama kunci (contoh: Claude Code saya).")); return; }
    if (scope === "propose") {
      const ok = await confirmDialog({
        title: t("Benarkan AI menghantar cadangan?"),
        text: t("AI boleh mencadangkan perubahan, kempen baharu, salinan, audiens, balasan komen dan penghantaran video untuk GMV Max dan TTAM. Tiada apa berubah di TikTok sehingga anda semak dan tekan Lulus dalam panel Cadangan."),
        confirmText: t("Cipta kunci"),
      });
      if (!ok) return;
    }
    setBusy("create"); setErr("");
    try {
      const r = await fetch("/api/brand/mcp", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "create", name: n, scope }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.key) throw new Error(j?.error || t("Gagal mencipta kunci. Cuba lagi."));
      setFresh({ key: j.key, name: n });
      setName("");
      await load();
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy("");
    }
  };

  const revoke = async (k: Key) => {
    const ok = await confirmDialog({
      title: t("Batalkan kunci \"{n}\"?", { n: k.name }),
      text: t("AI yang guna kunci ini terus tidak boleh membaca data atau menghantar cadangan. Cadangan yang sudah dihantar kekal untuk anda semak."),
      confirmText: t("Batalkan kunci"), danger: true,
    });
    if (!ok) return;
    setBusy(`r${k.id}`); setErr("");
    try {
      const r = await fetch("/api/brand/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "revoke", id: k.id }) });
      if (!r.ok) throw new Error();
      if (fresh && k.name === fresh.name) setFresh(null);
      await load();
    } catch {
      setErr(t("Gagal membatalkan kunci. Cuba lagi."));
    } finally {
      setBusy("");
    }
  };

  const keyText = fresh?.key ?? "nlmcp_…";
  const claudeCmd = `claude mcp add --transport http nl-affiliate ${url} --header "Authorization: Bearer ${keyText}"`;
  const jsonCfg = JSON.stringify({ mcpServers: { "nl-affiliate": { url, headers: { Authorization: `Bearer ${keyText}` } } } }, null, 2);
  const copied = t("Disalin ke clipboard");

  return (
    <div id="mcp" className="glass mb-4 rounded-2xl p-5 text-sm">
      <p className="flex items-center gap-2 font-bold text-ink">
        <Bot className="h-4 w-4 text-primary" aria-hidden="true" />
        {t("Sambungan & kunci")}
      </p>
      <p className="mt-1 text-xs text-muted-fg">
        {t("Sambungkan AI anda sendiri (Claude Code, Cursor, VS Code, n8n) kepada data brand ini. AI boleh baca jualan Seller Center, LIVE, kempen GMV Max, kempen TTAM, produk, video, baki akaun iklan, peraturan auto dan rekod perubahan.")}
      </p>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted-fg">
        <li>{t("Baca sahaja: AI hanya membaca data.")}</li>
        <li>{t("Baca + Cadang: AI juga boleh mencadangkan kempen baharu, salinan, perubahan kempen, ad group dan iklan, boost, audiens, komen dan video. Setiap cadangan menunggu anda di panel Cadangan dalam tab Kempen GMV Max atau Kempen TTAM; tiada apa berubah sehingga anda tekan Lulus.")}</li>
        {d && <li>{t("Had: {k} kunci aktif, {m} panggilan seminit dan {p} sehari bagi setiap kunci.", { k: d.limits.keys, m: d.limits.per_min, p: d.limits.per_day })}</li>}
        <li>{t("Setiap panggilan AI direkod (alat, butiran dan permintaan anda kepada AI) untuk menambah baik sistem. Anda boleh lihat rekod ini di \"Aktiviti AI\" di bawah.")}</li>
      </ul>

      {err && (
        <p className="mt-3 flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {err}
        </p>
      )}

      {fresh && (
        <div className="mt-3 rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-emerald-900" role="status">
          <p className="flex items-center gap-2 font-extrabold">
            <Check className="h-4 w-4" aria-hidden="true" />
            {t("Kunci \"{n}\" dicipta — salin sekarang. Ia tidak akan dipaparkan lagi.", { n: fresh.name })}
          </p>
          <CopyBlock label={t("Kunci")} text={fresh.key} copied={copied} btn={t("Salin")} />
          <CopyBlock label={t("Claude Code (terminal)")} text={claudeCmd} copied={copied} btn={t("Salin")} />
          <CopyBlock label={t("Cursor / VS Code / lain-lain (JSON)")} text={jsonCfg} copied={copied} btn={t("Salin")} />
          <p className="mt-2 text-xs">
            {t("Simpan kunci ini seperti kata laluan. Jika terdedah, batalkan dan cipta yang baharu.")}
          </p>
          <button type="button" className="mt-2 text-xs font-semibold underline" onClick={() => setFresh(null)}>{t("Sudah disalin, tutup")}</button>
        </div>
      )}

      {!d && !err && (
        <p className="mt-3 flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Memuatkan…")}</p>
      )}

      {d && (
        <>
          {active.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[640px] text-xs">
                <thead className="text-left uppercase tracking-wide text-muted-fg">
                  <tr>
                    <th className="py-1.5 pr-3 font-semibold">{t("Nama")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Kunci")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Akses")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Dicipta")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Terakhir diguna")}</th>
                    <th className="py-1.5 pr-3 text-right font-semibold">{t("Panggilan 7 hari")}</th>
                    <th className="py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {active.map((k) => (
                    <tr key={k.id} className="border-t border-line">
                      <td className="py-2 pr-3 font-semibold text-ink">{k.name}</td>
                      <td className="py-2 pr-3 font-mono text-muted-fg">{k.login ? <span className="font-sans">{t("Log masuk")}</span> : `${k.prefix}…`}</td>
                      <td className="py-2 pr-3">
                        <span className={`rounded-full px-2 py-0.5 font-semibold ${k.scope === "propose" ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"}`}>
                          {k.scope === "propose" ? t("Baca + Cadang") : t("Baca sahaja")}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-muted-fg">{when(k.created_at)}</td>
                      <td className="py-2 pr-3 text-muted-fg">{k.last_used_at ? when(k.last_used_at) : t("Belum")}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{k.calls_7d}</td>
                      <td className="py-2 text-right">
                        <button
                          type="button" onClick={() => revoke(k)} disabled={busy === `r${k.id}`}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-danger hover:bg-danger/10 disabled:opacity-50"
                        >
                          {busy === `r${k.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                          {t("Batalkan")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {active.length < d.limits.keys ? (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="flex min-w-[200px] flex-1 flex-col gap-1">
                <span className="text-xs font-semibold text-muted-fg">{t("Nama kunci")}</span>
                <input
                  className="input !py-2" value={name} maxLength={60} placeholder={t("contoh: Claude Code saya")}
                  onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") create(); }}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-muted-fg">{t("Akses")}</span>
                <select className="input !py-2" value={scope} onChange={(e) => setScope(e.target.value === "propose" ? "propose" : "read")}>
                  <option value="read">{t("Baca sahaja")}</option>
                  <option value="propose">{t("Baca + Cadang")}</option>
                </select>
              </label>
              <button type="button" className="btn !py-2" onClick={create} disabled={busy === "create"}>
                {busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
                {t("Cipta kunci")}
              </button>
            </div>
          ) : (
            <p className="mt-3 flex items-center gap-2 text-xs text-muted-fg">
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              {t("Had {k} kunci aktif dicapai. Batalkan satu untuk cipta yang baharu.", { k: d.limits.keys })}
            </p>
          )}

          {(d.calls?.length ?? 0) > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-semibold text-muted-fg hover:text-ink">{t("Aktiviti AI ({n} terkini)", { n: d.calls!.length })}</summary>
              <ul className="mt-2 divide-y divide-line rounded-lg border border-line text-xs">
                {d.calls!.map((c) => (
                  <li key={c.id} className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-muted-fg tabular-nums">{when(c.created_at)}</span>
                      <code className="rounded bg-ink/5 px-1.5 py-0.5 text-[11px]">{c.tool}</code>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${c.ok ? "bg-emerald-100 text-emerald-900" : "bg-red-100 text-red-900"}`}>
                        {c.ok ? t("Berjaya") : t("Gagal")}
                      </span>
                      {c.result_rows != null && <span className="text-muted-fg">{t("{n} baris", { n: c.result_rows })}</span>}
                      <span className="text-muted-fg">· {c.key_name}</span>
                    </div>
                    {c.user_request && <p className="pv mt-1 text-ink [overflow-wrap:anywhere]">“{c.user_request}”</p>}
                    {argLine(c.args) && <p className="mt-0.5 font-mono text-[11px] text-muted-fg [overflow-wrap:anywhere]">{argLine(c.args)}</p>}
                    {!c.ok && c.error && <p className="mt-0.5 text-[11px] text-danger [overflow-wrap:anywhere]">{c.error}</p>}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <details className="mt-3">
            <summary className="cursor-pointer text-xs font-semibold text-muted-fg hover:text-ink">{t("Cara sambung & senarai alat ({n})", { n: d.tools.length })}</summary>
            <CopyBlock label={t("Claude Code (terminal)")} text={claudeCmd} copied={copied} btn={t("Salin")} />
            <CopyBlock label={t("Cursor / VS Code / lain-lain (JSON)")} text={jsonCfg} copied={copied} btn={t("Salin")} />
            <p className="mt-2 text-xs text-muted-fg">
              {t("Ganti nlmcp_… dengan kunci anda. Berfungsi dengan klien MCP yang menyokong HTTP + header Authorization.")}
            </p>
            <ul className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
              {d.tools.map((x) => (
                <li key={x.name} className="flex items-center gap-2">
                  <code className="rounded bg-ink/5 px-1.5 py-0.5 text-[11px]">{x.name}</code>
                  <span className="text-muted-fg">{x.title}{x.propose ? ` · ${t("Baca + Cadang")}` : ""}</span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
