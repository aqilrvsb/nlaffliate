"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, Loader2, Send, Trash2, AlertCircle } from "lucide-react";
import { alertDialog, confirmDialog } from "@/lib/swal";

/**
 * Profile → "Webhook Peraturan Auto" (brand logins; admin acting as a brand).
 * The action "Hantar notifikasi kumpulan" of GMV Max Auto Rules always writes an in-app notification
 * (the bell); with a webhook saved here it also posts one line to the brand's Slack / Discord / Lark /
 * DingTalk / WeCom group. Only those services' own https webhook hosts are accepted; the URL is stored
 * encrypted and never shown back (only host + last 4 characters).
 */
type Info = { kind: string | null; set: boolean; hint: string | null };
const KINDS: { k: string; label: string; example: string }[] = [
  { k: "slack", label: "Slack", example: "https://hooks.slack.com/services/…" },
  { k: "discord", label: "Discord", example: "https://discord.com/api/webhooks/…" },
  { k: "lark", label: "Lark / Feishu", example: "https://open.larksuite.com/open-apis/bot/v2/hook/…" },
  { k: "dingtalk", label: "DingTalk", example: "https://oapi.dingtalk.com/robot/send?access_token=…" },
  { k: "wecom", label: "WeCom", example: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" },
];
const API = "/api/brand/ads/rules";

async function post(body: Record<string, unknown>) {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.error || `HTTP ${r.status}`);
  return d;
}

export default function RuleWebhookCard() {
  const [info, setInfo] = useState<Info | null>(null);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState("slack");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test" | "clear">("");

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const r = await fetch(`${API}?view=mode`, { cache: "no-store" });
      if (r.status === 403 || r.status === 404) { setHidden(true); return; }
      if (!r.ok) throw new Error();
      const d = await r.json();
      setInfo(d.webhook);
      if (d.webhook?.kind) setKind(d.webhook.kind);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (hidden) return null;
  if (failed) {
    return (
      <section className="card flex flex-wrap items-center gap-3 text-sm text-danger">
        <AlertCircle className="h-4 w-4" aria-hidden="true" /> Webhook Peraturan Auto tidak dapat dimuat.
        <button className="btn-ghost" onClick={() => void load()}>Cuba lagi</button>
      </section>
    );
  }
  if (!info) return null;

  async function save() {
    setBusy("save");
    try {
      const d = await post({ op: "webhook", kind, url });
      setInfo(d.webhook);
      setUrl("");
      await alertDialog({ title: "Webhook disimpan", text: "Tekan \"Hantar ujian\" untuk memastikan mesej sampai ke kumpulan.", variant: "success" });
    } catch (e: any) {
      await alertDialog({ title: "Tidak disimpan", text: String(e?.message || e), variant: "error" });
    } finally {
      setBusy("");
    }
  }
  async function test() {
    setBusy("test");
    try {
      const d = await post({ op: "webhook_test" });
      await alertDialog(d.ok
        ? { title: "Ujian dihantar", text: "Semak kumpulan anda. Notifikasi ujian juga muncul di loceng papan pemuka.", variant: "success" }
        : { title: "Ujian gagal", text: `Perkhidmatan webhook menolak: ${d.error ?? "tiada butiran"}`, variant: "error" });
    } catch (e: any) {
      await alertDialog({ title: "Ujian gagal", text: String(e?.message || e), variant: "error" });
    } finally {
      setBusy("");
    }
  }
  async function clear() {
    const ok = await confirmDialog({ title: "Buang webhook?", text: "Notifikasi peraturan masih muncul di loceng papan pemuka.", danger: true, confirmText: "Buang", cancelText: "Batal" });
    if (!ok) return;
    setBusy("clear");
    try {
      const d = await post({ op: "webhook", url: "" });
      setInfo(d.webhook);
    } catch (e: any) {
      await alertDialog({ title: "Gagal", text: String(e?.message || e), variant: "error" });
    } finally {
      setBusy("");
    }
  }

  const ex = KINDS.find((x) => x.k === kind)?.example ?? "";
  return (
    <section className="card" id="rule-webhook">
      <div className="mb-1 flex items-center gap-2">
        <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
        <h2 className="font-bold text-ink">Webhook Peraturan Auto</h2>
      </div>
      <p className="text-sm text-muted-fg">
        Tindakan &quot;Hantar notifikasi kumpulan&quot; dalam Peraturan Auto GMV Max sentiasa muncul di loceng papan pemuka. Tambah webhook untuk turut
        menghantarnya ke kumpulan Slack, Discord, Lark, DingTalk atau WeCom anda.
      </p>
      {info.set ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
          <span className="chip bg-emerald-100 text-emerald-800">{KINDS.find((x) => x.k === info.kind)?.label ?? info.kind}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-fg">{info.hint ?? "—"}</span>
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" disabled={!!busy} onClick={() => void test()}>
            {busy === "test" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}Hantar ujian
          </button>
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs !text-red-700" disabled={!!busy} onClick={() => void clear()}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />Buang
          </button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted-fg">Tiada webhook ditetapkan.</p>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-[180px_1fr_auto]">
        <select className="input min-h-[40px] !py-1.5 text-sm" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Jenis webhook">
          {KINDS.map((x) => <option key={x.k} value={x.k}>{x.label}</option>)}
        </select>
        <input className="input min-h-[40px] !py-1.5 text-sm" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={ex} aria-label="URL webhook" autoComplete="off" />
        <button type="button" className="btn" disabled={!url.trim() || !!busy} onClick={() => void save()}>
          {busy === "save" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{info.set ? "Ganti" : "Simpan"}
        </button>
      </div>
      <p className="mt-1 text-xs text-muted-fg">URL disimpan secara disulitkan dan tidak dipaparkan semula.</p>
    </section>
  );
}
