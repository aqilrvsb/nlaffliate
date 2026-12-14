"use client";

import { useCallback, useEffect, useState } from "react";
import { MessageCircle, Loader2, Check, Plus, X, Send, Eye, Users, AlertCircle, KeyRound, Wifi, WifiOff, Activity, Pencil, Trash2 } from "lucide-react";
import { alertDialog, confirmDialog } from "@/lib/swal";

/**
 * Profile → "Report LIVE WhatsApp" (every brand login).
 * Device card like PeningBot's (name, Instance, Connected; Check Status / update instance / Delete —
 * no QR here: the brand scans in PeningBot and pastes the instance id). Automatic report ON: every
 * 30 minutes while the listed TikTok accounts are LIVE, a report goes to the brand's WhatsApp groups
 * (lib/liveWaReport.ts). Accounts are added / removed one by one; preview and one test post.
 */

type Log = { at: string; slot: string; mode: string; lives: number; ok: boolean; detail: string | null; group: string | null; attempt: number };
type Cfg = {
  accounts: string[]; groups: string[]; mode: "off" | "preview" | "send"; anchor: string | null; sent: number;
  last_at: string | null; last_ok: boolean | null; last_error: string | null; final_report: boolean; product: string | null;
  log: Log[];
};
type Device = { instance: string | null; name: string | null; number: string | null; status: string | null; connected: boolean | null };
type Data = { config: Cfg | null; suggestions?: string[]; device?: Device };

async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/brand/live-wa", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok && !d.error, ...d } as any;
}

/** "2026-12-14 20:00" + n × 30 min → "20:30". */
function addSlots(anchor: string, n: number) {
  const ms = Date.parse(`${anchor.replace(" ", "T")}:00Z`) + n * 30 * 60_000;
  return new Date(ms).toISOString().slice(11, 16);
}

export default function LiveWaCard() {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [acc, setAcc] = useState("");
  const [product, setProduct] = useState("");
  const [device, setDevice] = useState("");
  const [editDev, setEditDev] = useState(false);
  const [preview, setPreview] = useState<{ text: string; lives: number; onAir: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brand/live-wa", { cache: "no-store" });
      // Not a brand (or no report for this brand): the card simply isn't shown.
      if (r.status === 403 || r.status === 404) { setData({ config: null }); return; }
      if (!r.ok) throw new Error();
      const d: Data = await r.json();
      setData(d);
      setProduct(d.config?.product ?? "");
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (failed && !data) {
    return (
      <section className="card flex flex-wrap items-center gap-3 text-sm text-danger">
        <AlertCircle className="h-4 w-4" aria-hidden="true" /> Report LIVE WhatsApp tidak dapat dimuat.
        <button className="btn-ghost" onClick={() => { setFailed(false); load(); }}>Cuba lagi</button>
      </section>
    );
  }
  if (!data?.config) return null;
  const cfg = data.config;
  const dev: Device = data.device ?? { instance: null, name: null, number: null, status: null, connected: null };
  const on = cfg.mode === "send";

  async function run(key: string, body: Record<string, unknown>, after?: (r: any) => void) {
    setBusy(key);
    try {
      const r = await post(body);
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else { after?.(r); await load(); }
    } finally { setBusy(null); }
  }

  async function toggle() {
    if (!on) {
      const go = await confirmDialog({
        title: "Hidupkan report automatik?",
        text: `Setiap 30 minit semasa akaun dalam senarai LIVE, report akan dihantar ke ${cfg.groups.join(" dan ")}.`,
        confirmText: "Ya, hidupkan",
      });
      if (!go) return;
    }
    await run("mode", { action: "mode", mode: on ? "off" : "send" });
  }

  async function addAcc(v = acc) {
    const a = v.trim();
    if (!a) return;
    await run("acc", { action: "add_account", acc: a }, () => setAcc(""));
  }

  async function removeAcc(a: string) {
    const go = await confirmDialog({ title: `Buang @${a}?`, text: "Akaun ini tidak akan dimasukkan dalam report lagi.", danger: true, confirmText: "Buang" });
    if (go) await run(`rm-${a}`, { action: "remove_account", acc: a });
  }

  async function saveDevice() {
    const d = device.trim();
    if (!d) return;
    if (dev.instance) {
      const go = await confirmDialog({
        title: "Tukar Instance ID?",
        text: "Report akan dihantar dari nombor WhatsApp instance baru ini. Pastikan nombor itu ahli group.",
        confirmText: "Simpan",
      });
      if (!go) return;
    }
    await run("device", { action: "device", device: d }, () => { setDevice(""); setEditDev(false); });
  }

  async function checkDevice() {
    setBusy("devchk");
    try {
      await load();
    } finally { setBusy(null); }
  }

  async function deleteDevice() {
    const go = await confirmDialog({
      title: "Padam instance?",
      text: "Report automatik akan dimatikan sehingga Instance ID baru ditetapkan.",
      danger: true, confirmText: "Padam",
    });
    if (go) await run("devdel", { action: "device_delete" });
  }

  async function doPreview() {
    setBusy("preview");
    try {
      const r = await post({ action: "preview" });
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else setPreview({ text: r.text, lives: r.lives, onAir: r.onAir });
    } finally { setBusy(null); }
  }

  async function doTest() {
    const go = await confirmDialog({
      title: "Hantar satu test ke group?",
      text: `Report semasa (bertanda "(TEST)") akan dihantar SEKARANG ke ${cfg.groups.join(" dan ")}.`,
      confirmText: "Hantar test",
    });
    if (!go) return;
    setBusy("test");
    try {
      const r = await post({ action: "test" });
      const lines = (r.results || []).map((x: any) => `${x.ok ? "✔" : "✘"} ${x.name}${x.ok ? "" : ` — ${x.detail}`}`).join("\n");
      await alertDialog({
        title: r.ok ? "Test dihantar" : "Test tidak berjaya",
        text: lines || r.error || "Ralat.",
        variant: r.ok ? "success" : "warning",
      });
      await load();
    } finally { setBusy(null); }
  }

  const spin = (k: string) => busy === k;
  const next = cfg.anchor ? addSlots(cfg.anchor, Math.max(1, cfg.sent + 1)) : null;
  const sugg = data.suggestions ?? [];
  const noDevice = !dev.instance;

  return (
    <section className="card scroll-mt-24" id="report-whatsapp">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="font-bold text-ink">Report LIVE WhatsApp</h2>
        </div>
        {/* Automatic report on / off */}
        <button role="switch" aria-checked={on} onClick={toggle} disabled={!!busy || (!on && (noDevice || !cfg.accounts.length))}
          className="inline-flex cursor-pointer items-center gap-2.5 rounded-xl border border-line px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-50">
          {spin("mode") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : (
            <span className={`relative h-5 w-9 rounded-full transition ${on ? "bg-emerald-600" : "bg-line"}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
            </span>
          )}
          Report automatik: <span className={on ? "text-emerald-700" : "text-muted-fg"}>{on ? "ON" : "OFF"}</span>
        </button>
      </div>
      <p className="mb-4 text-xs text-muted-fg">
        Bila ON, setiap 30 minit semasa LIVE, report akaun dalam senarai di bawah dihantar ke group WhatsApp. Jadual ikut majoriti:
        kalau kebanyakan akaun mula LIVE 8:00, report keluar 8:30, 9:00…; akaun yang mula lewat tetap masuk report seterusnya.
        Hanya akaun yang sedang LIVE dipaparkan.
      </p>

      {/* Device — like the PeningBot device card (no QR: paste the instance id) */}
      <div className="mb-5 rounded-2xl border border-line bg-white p-4">
        {dev.instance && !editDev ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${dev.connected ? "bg-emerald-100 text-emerald-700" : "bg-danger/10 text-danger"}`}>
                  {dev.connected ? <Wifi className="h-5 w-5" aria-hidden="true" /> : <WifiOff className="h-5 w-5" aria-hidden="true" />}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-bold text-ink">{dev.name || "Device PeningBot"}{dev.number ? <span className="ml-2 font-mono text-xs font-normal text-muted-fg">+{dev.number}</span> : null}</p>
                  <p className="text-xs text-muted-fg">Instance: <span className="break-all font-mono text-[11px]">{dev.instance}</span></p>
                </div>
              </div>
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${dev.connected ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-danger/30 bg-danger/10 text-danger"}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${dev.connected ? "bg-emerald-500" : "bg-danger"}`} />
                {dev.connected ? "Connected" : dev.status || "Disconnected"}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
              <button className="btn-ghost" onClick={checkDevice} disabled={!!busy}>
                {spin("devchk") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Activity className="h-4 w-4 text-sky-600" aria-hidden="true" />}
                Check Status
              </button>
              <button className="btn-ghost" onClick={() => { setEditDev(true); setDevice(""); }} disabled={!!busy}>
                <Pencil className="h-4 w-4" aria-hidden="true" />
                Kemas kini Instance
              </button>
              <button className="btn-ghost !border-danger/30 !text-danger hover:!bg-danger/10" onClick={deleteDevice} disabled={!!busy}>
                {spin("devdel") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                Delete
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="label" htmlFor="wa-dev">Instance ID PeningBot</label>
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-0 flex-[1_1_220px]">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
                <input id="wa-dev" className="input !pl-9 font-mono" autoComplete="off" spellCheck={false}
                  placeholder="cth. 3afd5364-87e7-…" value={device}
                  onChange={(e) => setDevice(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveDevice(); }} />
              </div>
              <button className="btn shrink-0" onClick={saveDevice} disabled={!!busy || !device.trim()}>
                {spin("device") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                Simpan
              </button>
              {editDev && (
                <button className="btn-ghost shrink-0" onClick={() => { setEditDev(false); setDevice(""); }} disabled={!!busy}>Batal</button>
              )}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-fg">
              Scan WhatsApp di PeningBot, salin Instance / Device ID, tampal di sini. Ia disemak dengan PeningBot sebelum disimpan.
            </p>
          </>
        )}
      </div>

      {/* Accounts — add / remove one by one */}
      <label className="label" htmlFor="wa-acc">Akaun TikTok dalam report ({cfg.accounts.length})</label>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {cfg.accounts.length === 0 && <span className="text-xs text-muted-fg">Belum ada akaun — tambah di bawah.</span>}
        {cfg.accounts.map((a) => (
          <span key={a} className="inline-flex items-center gap-1 rounded-full border border-line bg-white py-1 pl-3 pr-1 text-xs font-semibold text-ink">
            @{a}
            <button onClick={() => removeAcc(a)} disabled={!!busy} aria-label={`Buang @${a}`} title="Buang"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-muted-fg transition hover:bg-danger/10 hover:text-danger">
              {spin(`rm-${a}`) ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <X className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <input id="wa-acc" className="input min-w-0 flex-1" placeholder="@username TikTok" autoComplete="off" spellCheck={false}
          list="wa-acc-sugg" value={acc} onChange={(e) => setAcc(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addAcc(); }} />
        <datalist id="wa-acc-sugg">{sugg.map((u) => <option key={u} value={u} />)}</datalist>
        <button className="btn shrink-0" onClick={() => addAcc()} disabled={!!busy || !acc.trim()}>
          {spin("acc") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
          Tambah
        </button>
      </div>
      {sugg.length > 0 && (
        <div className="mt-2">
          <p className="mb-1 text-[11px] text-muted-fg">Akaun yang pernah LIVE di kedai anda (60 hari) — tekan untuk tambah:</p>
          <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
            {sugg.slice(0, 30).map((u) => (
              <button key={u} onClick={() => addAcc(u)} disabled={!!busy}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-dashed border-primary/40 px-2.5 py-1 text-[11px] font-semibold text-primary transition hover:bg-primary/10">
                <Plus className="h-3 w-3" aria-hidden="true" />@{u}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Groups (fixed) */}
      <div className="mt-5">
        <p className="label">Dihantar ke group WhatsApp</p>
        <div className="flex flex-wrap gap-1.5">
          {cfg.groups.length === 0 && <span className="text-xs text-muted-fg">Tiada group — hubungi admin.</span>}
          {cfg.groups.map((g) => (
            <span key={g} className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />{g}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="wa-prod">Produk (baris &quot;Produk:&quot;)</label>
          <div className="flex gap-2">
            <input id="wa-prod" className="input min-w-0 flex-1 uppercase" placeholder="Kosong = ikut nama campaign" maxLength={40}
              value={product} onChange={(e) => setProduct(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") run("prod", { action: "product", product }); }} />
            <button className="btn-ghost shrink-0" disabled={!!busy || product.trim() === (cfg.product ?? "")}
              onClick={() => run("prod", { action: "product", product })}>
              {spin("prod") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
              Simpan
            </button>
          </div>
        </div>
        <label className="flex cursor-pointer items-start gap-2.5 self-end text-sm text-ink">
          <input type="checkbox" className="mt-0.5 h-4 w-4 cursor-pointer accent-[var(--primary)]" checked={cfg.final_report}
            disabled={!!busy} onChange={(e) => run("final", { action: "final", on: e.target.checked })} />
          <span>
            <b>Report TAMAT LIVE</b> bila semua akaun tamat
            <span className="block text-[11px] text-muted-fg">Satu report penutup dengan angka akhir, ~6 minit selepas LIVE terakhir tamat.</span>
          </span>
        </label>
      </div>

      {/* Status */}
      <div className="mt-5 grid gap-2 text-xs sm:grid-cols-3">
        <Stat label="Sesi semasa" value={cfg.anchor ? `Mula ${cfg.anchor.slice(11)} · ${cfg.sent} report` : "Tiada LIVE"} />
        <Stat label="Report seterusnya" value={on && next ? next : "—"} />
        <Stat label="Terakhir" value={cfg.last_at ? `${cfg.last_at.slice(5, 16)} ${cfg.last_ok === false ? "✘" : "✔"}` : "—"}
          bad={cfg.last_ok === false} />
      </div>
      {cfg.last_ok === false && cfg.last_error && <p className="mt-2 break-words text-xs text-danger">{cfg.last_error}</p>}

      <div className="mt-5 flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={doPreview} disabled={!!busy}>
          {spin("preview") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          Preview sekarang
        </button>
        <button className="btn-ghost" onClick={doTest} disabled={!!busy || noDevice || !cfg.groups.length || !cfg.accounts.length}>
          {spin("test") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
          Hantar test ke group
        </button>
      </div>

      {preview && (
        <div className="mt-3">
          <p className="mb-1 text-[11px] text-muted-fg">
            {preview.onAir ? `${preview.onAir} akaun sedang LIVE` : "Tiada akaun sedang LIVE — dipaparkan LIVE terkini untuk semak format"} · {preview.lives} akaun dalam report
          </p>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-white p-3 font-sans text-xs leading-relaxed text-ink">
            {preview.lives ? preview.text : "Tiada LIVE untuk akaun dalam senarai (hari ini / semalam)."}
          </pre>
        </div>
      )}

      <details className="mt-5">
        <summary className="cursor-pointer text-xs font-bold text-ink">Log ({cfg.log.length})</summary>
        <div className="mt-2 space-y-1">
          {cfg.log.length === 0 && <p className="text-xs text-muted-fg">Belum ada.</p>}
          {cfg.log.map((l, i) => (
            <div key={i} className="flex flex-wrap gap-x-2 text-[11px]">
              <span className="font-mono text-muted-fg">{l.at.slice(5, 16)}</span>
              <span className={`font-bold ${l.ok ? "text-emerald-700" : "text-danger"}`}>{l.ok ? "✔" : "✘"}</span>
              <span className="text-ink">{l.mode} · slot {l.slot} · {l.lives} akaun{l.group ? ` · ${l.group}` : ""}{l.attempt > 1 ? ` · cubaan ${l.attempt}` : ""}</span>
              {l.detail && <span className="break-all text-muted-fg">{l.detail}</span>}
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}

function Stat({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="rounded-xl border border-line px-3 py-2">
      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-fg">{label}</p>
      <p className={`mt-0.5 font-semibold ${bad ? "text-danger" : "text-ink"}`}>{value}</p>
    </div>
  );
}
