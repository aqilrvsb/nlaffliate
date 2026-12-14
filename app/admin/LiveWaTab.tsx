"use client";

import { useCallback, useEffect, useState } from "react";
import {
  MessageCircle, Loader2, Check, Plus, X, Send, Eye, Search, Users, Radio, AlertCircle, Trash2, KeyRound,
} from "lucide-react";
import { alertDialog, confirmDialog } from "@/lib/swal";

/**
 * Admin → "Report LIVE WhatsApp": every 30 minutes while the listed TikTok accounts are LIVE,
 * a report goes to WhatsApp groups through the PeningBot admin device (lib/liveWaReport.ts).
 */

type Group = { jid: string; name: string };
type Log = { at: string; slot: string; mode: string; lives: number; ok: boolean; detail: string | null; group_jid: string | null; attempt: number };
type Cfg = {
  id: number; brand_user_id: number; brand_name: string; brand_staff: string | null; name: string;
  accounts: string[]; groups: Group[]; mode: "off" | "preview" | "send"; anchor: string | null; sent: number;
  last_slot: string | null; last_at: string | null; last_ok: boolean | null; last_error: string | null;
  final_report: boolean; product: string | null; log: Log[];
};
type Data = {
  configs: Cfg[]; brands: { id: number; name: string; staff_id: string | null }[];
  device: { set: boolean; source: "env" | "admin" | "none" }; gateway: string;
};

async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/admin/live-wa", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok && !d.error, ...d } as any;
}

const MODES: { key: Cfg["mode"]; label: string }[] = [
  { key: "off", label: "Off" },
  { key: "preview", label: "Preview" },
  { key: "send", label: "Hantar" },
];

/** "2026-12-14 20:00" + n × 30 min → "20:30". */
function addSlots(anchor: string, n: number) {
  const ms = Date.parse(`${anchor.replace(" ", "T")}:00Z`) + n * 30 * 60_000;
  return new Date(ms).toISOString().slice(11, 16);
}

export default function LiveWaTab() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/live-wa", { cache: "no-store" });
      if (!r.ok) throw new Error();
      setData(await r.json());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (loading) {
    return (
      <div className="card flex items-center gap-2 text-sm text-muted-fg">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…
      </div>
    );
  }
  if (failed || !data) {
    return (
      <div className="card flex flex-wrap items-center gap-3 text-sm text-danger">
        <AlertCircle className="h-4 w-4" aria-hidden="true" /> Tidak dapat muat tetapan.
        <button className="btn-ghost" onClick={() => { setLoading(true); load(); }}>Cuba lagi</button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <DeviceCard data={data} reload={load} />
      {data.configs.map((c) => <ReportCard key={c.id} cfg={c} deviceSet={data.device.set} reload={load} />)}
      <NewReport brands={data.brands} taken={data.configs.map((c) => c.brand_user_id)} reload={load} />
    </div>
  );
}

/* ── Device (PeningBot admin device) + group finder ───────────────── */

function DeviceCard({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const [device, setDevice] = useState("");
  const [busy, setBusy] = useState(false);
  const [subject, setSubject] = useState("hostlive");
  const [found, setFound] = useState<{ jid: string; subject: string; size?: number; member?: boolean }[] | null>(null);
  const [findErr, setFindErr] = useState("");
  const [finding, setFinding] = useState(false);

  async function save() {
    if (!device.trim()) return;
    setBusy(true);
    try {
      const r = await post({ action: "device", device: device.trim() });
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else { setDevice(""); await reload(); }
    } finally { setBusy(false); }
  }

  async function find() {
    setFinding(true); setFindErr(""); setFound(null);
    try {
      const r = await post({ action: "check_groups", subject });
      if (!r.ok) setFindErr(r.error || "Ralat.");
      else setFound(r.groups || []);
    } finally { setFinding(false); }
  }

  return (
    <section className="card">
      <div className="mb-1 flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
          <MessageCircle className="h-4 w-4" aria-hidden="true" />
        </span>
        <h2 className="font-bold text-ink">Device WhatsApp — PeningBot</h2>
      </div>
      <p className="mb-4 text-xs text-muted-fg">
        Report LIVE dihantar ke group WhatsApp melalui admin device PeningBot. Device ID ialah kunci
        — ia disimpan di server sahaja dan tidak dipaparkan semula.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="pb-device">Device ID PeningBot</label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
              <input id="pb-device" className="input !pl-9" autoComplete="off" spellCheck={false}
                placeholder={data.device.set ? "Sudah ditetapkan — tampal untuk tukar" : "Tampal Device ID admin PeningBot"}
                value={device} onChange={(e) => setDevice(e.target.value)} />
            </div>
            <button className="btn shrink-0" onClick={save} disabled={busy || !device.trim()}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
              Simpan
            </button>
          </div>
          <p className="mt-1.5 flex items-center gap-1.5 text-[11px]">
            <span className={`h-1.5 w-1.5 rounded-full ${data.device.set ? "bg-emerald-500" : "bg-amber-500"}`} />
            <span className="text-muted-fg">
              {data.device.set
                ? <>Ditetapkan <span className="text-muted-fg/70">({data.device.source === "env" ? "env Vercel" : "admin"})</span></>
                : "Belum ditetapkan — report tidak akan dihantar"}
            </span>
          </p>
        </div>

        <div>
          <label className="label" htmlFor="pb-subject">Cari group (nama)</label>
          <div className="flex gap-2">
            <input id="pb-subject" className="input flex-1" value={subject} onChange={(e) => setSubject(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") find(); }} />
            <button className="btn-ghost shrink-0" onClick={find} disabled={finding || !data.device.set}>
              {finding ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
              Semak
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-fg">Baca sahaja — tiada mesej dihantar.</p>
        </div>
      </div>

      {findErr && <p className="mt-3 text-xs text-danger">{findErr}</p>}
      {found && (
        <div className="mt-3 space-y-1.5">
          {found.length === 0 && <p className="text-xs text-muted-fg">Tiada group dengan nama itu.</p>}
          {found.map((g) => (
            <div key={g.jid} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line px-3 py-2 text-xs">
              <Users className="h-3.5 w-3.5 text-muted-fg" aria-hidden="true" />
              <span className="font-semibold text-ink">{g.subject}</span>
              <span className="break-all font-mono text-[11px] text-muted-fg">{g.jid}</span>
              {g.size != null && <span className="text-muted-fg">{g.size} ahli</span>}
              {g.member === false
                ? <span className="font-semibold text-danger">device bukan ahli</span>
                : <span className="font-semibold text-emerald-700">device ahli</span>}
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 break-all text-[11px] text-muted-fg/70">Gateway: {data.gateway}</p>
    </section>
  );
}

/* ── One report config ─────────────────────────────────────────────── */

function ReportCard({ cfg, deviceSet, reload }: { cfg: Cfg; deviceSet: boolean; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [acc, setAcc] = useState("");
  const [gJid, setGJid] = useState("");
  const [gName, setGName] = useState("");
  const [preview, setPreview] = useState<{ text: string; lives: number; onAir: number } | null>(null);
  const [product, setProduct] = useState(cfg.product ?? "");
  useEffect(() => { setProduct(cfg.product ?? ""); }, [cfg.product]);

  async function run(key: string, body: Record<string, unknown>, after?: (r: any) => void | Promise<void>) {
    setBusy(key);
    try {
      const r = await post({ id: cfg.id, ...body });
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else { await after?.(r); await reload(); }
    } finally { setBusy(null); }
  }

  async function setMode(mode: Cfg["mode"]) {
    if (mode === cfg.mode) return;
    if (mode === "send") {
      const go = await confirmDialog({
        title: "Mula hantar ke group?",
        text: `Setiap 30 minit semasa LIVE, report akan dihantar ke ${cfg.groups.length} group: ${cfg.groups.map((g) => g.name).join(", ")}.`,
        confirmText: "Ya, hantar",
      });
      if (!go) return;
    }
    await run("mode", { action: "mode", mode });
  }

  async function addAcc() {
    const v = acc.trim();
    if (!v) return;
    await run("acc", { action: "add_account", acc: v }, () => setAcc(""));
  }

  async function removeAcc(a: string) {
    const go = await confirmDialog({ title: `Buang @${a}?`, text: "Akaun ini tidak akan dimasukkan dalam report lagi.", danger: true, confirmText: "Buang" });
    if (go) await run(`rm-${a}`, { action: "remove_account", acc: a });
  }

  async function addGroup() {
    await run("grp", { action: "add_group", jid: gJid.trim(), name: gName.trim() }, () => { setGJid(""); setGName(""); });
  }

  async function removeGroup(g: Group) {
    const go = await confirmDialog({ title: `Buang group "${g.name}"?`, text: "Report tidak akan dihantar ke group ini lagi.", danger: true, confirmText: "Buang" });
    if (go) await run(`rg-${g.jid}`, { action: "remove_group", jid: g.jid });
  }

  async function doPreview() {
    setBusy("preview");
    try {
      const r = await post({ id: cfg.id, action: "preview" });
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else setPreview({ text: r.text, lives: r.lives, onAir: r.onAir });
    } finally { setBusy(null); }
  }

  async function doTest() {
    const go = await confirmDialog({
      title: "Hantar satu test ke group?",
      text: `Report semasa (bertanda "(TEST)") akan dihantar SEKARANG ke ${cfg.groups.map((g) => g.name).join(" dan ")}.`,
      confirmText: "Hantar test",
    });
    if (!go) return;
    setBusy("test");
    try {
      const r = await post({ id: cfg.id, action: "test" });
      const lines = (r.results || []).map((x: any) => `${x.ok ? "✔" : "✘"} ${x.name}${x.ok ? "" : ` — ${x.detail}`}`).join("\n");
      await alertDialog({
        title: r.ok ? "Test dihantar" : "Test tidak berjaya",
        text: lines || r.error || "Ralat.",
        variant: r.ok ? "success" : "warning",
      });
      await reload();
    } finally { setBusy(null); }
  }

  const spin = (k: string) => busy === k;
  const next = cfg.anchor ? addSlots(cfg.anchor, Math.max(1, cfg.sent + 1)) : null;

  return (
    <section className="card">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Radio className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-bold text-ink">Report LIVE WhatsApp</h2>
            <p className="text-xs text-muted-fg">
              Brand: <b className="text-ink">{cfg.brand_name}</b>{cfg.brand_staff ? ` (${cfg.brand_staff})` : ""} · setiap 30 minit semasa LIVE
            </p>
          </div>
        </div>
        <div role="radiogroup" aria-label="Mod" className="flex rounded-xl border border-line p-0.5">
          {MODES.map((m) => (
            <button key={m.key} role="radio" aria-checked={cfg.mode === m.key} disabled={!!busy}
              onClick={() => setMode(m.key)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                cfg.mode === m.key
                  ? m.key === "send" ? "bg-emerald-600 text-white" : m.key === "preview" ? "bg-amber-500 text-white" : "bg-ink text-white"
                  : "text-muted-fg hover:bg-primary/10"
              }`}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <p className="mb-4 rounded-xl bg-primary/5 px-3 py-2 text-[11px] leading-relaxed text-muted-fg">
        <b className="text-ink">Off</b> — tiada apa-apa. <b className="text-ink">Preview</b> — report dibina dan dicatat di log, tidak dihantar.{" "}
        <b className="text-ink">Hantar</b> — dihantar ke semua group. Jadual ikut majoriti: kalau kebanyakan akaun mula LIVE 8:00, report keluar
        8:30, 9:00…; akaun yang mula lewat tetap masuk report seterusnya. Hanya akaun dalam senarai yang sedang LIVE akan dipaparkan.
      </p>
      {cfg.mode === "send" && !deviceSet && (
        <p className="mb-4 flex items-center gap-1.5 text-xs font-semibold text-danger">
          <AlertCircle className="h-4 w-4" aria-hidden="true" /> Device PeningBot belum ditetapkan — report tidak dapat dihantar.
        </p>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Accounts */}
        <div>
          <label className="label" htmlFor={`acc-${cfg.id}`}>Akaun TikTok ({cfg.accounts.length})</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {cfg.accounts.length === 0 && <span className="text-xs text-muted-fg">Belum ada akaun.</span>}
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
            <input id={`acc-${cfg.id}`} className="input flex-1" placeholder="@username TikTok" autoComplete="off" spellCheck={false}
              value={acc} onChange={(e) => setAcc(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addAcc(); }} />
            <button className="btn shrink-0" onClick={addAcc} disabled={!!busy || !acc.trim()}>
              {spin("acc") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
              Tambah
            </button>
          </div>
        </div>

        {/* Groups */}
        <div>
          <label className="label">Group WhatsApp ({cfg.groups.length})</label>
          <div className="mb-2 space-y-1.5">
            {cfg.groups.length === 0 && <span className="text-xs text-muted-fg">Belum ada group.</span>}
            {cfg.groups.map((g) => (
              <div key={g.jid} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1.5">
                <Users className="h-3.5 w-3.5 shrink-0 text-muted-fg" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-ink">{g.name}</p>
                  <p className="truncate font-mono text-[10px] text-muted-fg">{g.jid}</p>
                </div>
                <button onClick={() => removeGroup(g)} disabled={!!busy} aria-label={`Buang ${g.name}`} title="Buang"
                  className="shrink-0 cursor-pointer rounded-lg p-1.5 text-muted-fg transition hover:bg-danger/10 hover:text-danger">
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <input className="input min-w-0 flex-[2_1_180px]" placeholder="120363…@g.us" autoComplete="off" spellCheck={false}
              value={gJid} onChange={(e) => setGJid(e.target.value)} aria-label="Group ID" />
            <input className="input min-w-0 flex-[1_1_120px]" placeholder="Nama group" value={gName}
              onChange={(e) => setGName(e.target.value)} aria-label="Nama group" />
            <button className="btn-ghost shrink-0" onClick={addGroup} disabled={!!busy || !gJid.trim()}>
              {spin("grp") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
              Tambah
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-fg">Dapatkan Group ID dengan butang <b>Semak</b> di atas.</p>
        </div>
      </div>

      <div className="mt-5 max-w-md">
        <label className="label" htmlFor={`prod-${cfg.id}`}>Produk (baris "Produk:" dalam report)</label>
        <div className="flex gap-2">
          <input id={`prod-${cfg.id}`} className="input flex-1 uppercase" placeholder="Kosong = ikut nama campaign" maxLength={40}
            value={product} onChange={(e) => setProduct(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") run("prod", { action: "product", product }); }} />
          <button className="btn-ghost shrink-0" disabled={!!busy || product.trim() === (cfg.product ?? "")}
            onClick={() => run("prod", { action: "product", product })}>
            {spin("prod") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
            Simpan
          </button>
        </div>
      </div>

      <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm text-ink">
        <input type="checkbox" className="mt-0.5 h-4 w-4 cursor-pointer accent-[var(--primary)]" checked={cfg.final_report}
          disabled={!!busy} onChange={(e) => run("final", { action: "final", on: e.target.checked })} />
        <span>
          <b>Report TAMAT LIVE</b> bila semua akaun tamat
          <span className="block text-[11px] text-muted-fg">Satu report penutup dengan angka akhir setiap LIVE, ~6 minit selepas LIVE terakhir tamat.</span>
        </span>
      </label>

      {/* Status */}
      <div className="mt-5 grid gap-2 text-xs sm:grid-cols-3">
        <Stat label="Sesi semasa" value={cfg.anchor ? `Mula ${cfg.anchor.slice(11)} · ${cfg.sent} report` : "Tiada LIVE"} />
        <Stat label="Report seterusnya" value={next ?? "—"} />
        <Stat label="Terakhir" value={cfg.last_at ? `${cfg.last_at.slice(5, 16)} ${cfg.last_ok === false ? "✘" : "✔"}` : "—"}
          tone={cfg.last_ok === false ? "bad" : undefined} />
      </div>
      {cfg.last_ok === false && cfg.last_error && <p className="mt-2 break-words text-xs text-danger">{cfg.last_error}</p>}

      <div className="mt-5 flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={doPreview} disabled={!!busy}>
          {spin("preview") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          Preview sekarang
        </button>
        <button className="btn-ghost" onClick={doTest} disabled={!!busy || !deviceSet || !cfg.groups.length}>
          {spin("test") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
          Hantar test ke group
        </button>
      </div>

      {preview && (
        <div className="mt-3">
          <p className="mb-1 text-[11px] text-muted-fg">
            {preview.onAir ? `${preview.onAir} akaun sedang LIVE` : "Tiada akaun sedang LIVE — dipaparkan LIVE hari ini untuk semak format"} · {preview.lives} dalam report
          </p>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-white p-3 font-sans text-xs leading-relaxed text-ink">
            {preview.lives ? preview.text : "Tiada LIVE untuk akaun dalam senarai hari ini."}
          </pre>
        </div>
      )}

      {/* Log */}
      <details className="mt-5">
        <summary className="cursor-pointer text-xs font-bold text-ink">Log ({cfg.log.length})</summary>
        <div className="mt-2 space-y-1">
          {cfg.log.length === 0 && <p className="text-xs text-muted-fg">Belum ada.</p>}
          {cfg.log.map((l, i) => {
            const g = cfg.groups.find((x) => x.jid === l.group_jid);
            return (
              <div key={i} className="flex flex-wrap gap-x-2 text-[11px]">
                <span className="font-mono text-muted-fg">{l.at.slice(5, 16)}</span>
                <span className={`font-bold ${l.ok ? "text-emerald-700" : "text-danger"}`}>{l.ok ? "✔" : "✘"}</span>
                <span className="text-ink">{l.mode} · slot {l.slot} · {l.lives} LIVE{g ? ` · ${g.name}` : ""}{l.attempt > 1 ? ` · cubaan ${l.attempt}` : ""}</span>
                {l.detail && <span className="break-all text-muted-fg">{l.detail}</span>}
              </div>
            );
          })}
        </div>
      </details>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "bad" }) {
  return (
    <div className="rounded-xl border border-line px-3 py-2">
      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-fg">{label}</p>
      <p className={`mt-0.5 font-semibold ${tone === "bad" ? "text-danger" : "text-ink"}`}>{value}</p>
    </div>
  );
}

/* ── Add a report for another brand ─────────────────────────────── */

function NewReport({ brands, taken, reload }: { brands: Data["brands"]; taken: number[]; reload: () => Promise<void> }) {
  const free = brands.filter((b) => !taken.includes(b.id));
  const [bid, setBid] = useState("");
  const [busy, setBusy] = useState(false);
  if (!free.length) return null;
  async function create() {
    if (!bid) return;
    setBusy(true);
    try {
      const r = await post({ action: "create", brand_user_id: Number(bid) });
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else { setBid(""); await reload(); }
    } finally { setBusy(false); }
  }
  return (
    <section className="card">
      <label className="label" htmlFor="wa-new-brand">Tambah report untuk brand lain</label>
      <div className="flex flex-wrap gap-2">
        <select id="wa-new-brand" className="input min-w-0 flex-1" value={bid} onChange={(e) => setBid(e.target.value)}>
          <option value="">Pilih brand…</option>
          {free.map((b) => <option key={b.id} value={b.id}>{b.name}{b.staff_id ? ` (${b.staff_id})` : ""}</option>)}
        </select>
        <button className="btn shrink-0" onClick={create} disabled={busy || !bid}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
          Tambah
        </button>
      </div>
    </section>
  );
}
