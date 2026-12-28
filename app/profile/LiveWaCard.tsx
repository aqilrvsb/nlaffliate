"use client";

import { useCallback, useEffect, useState } from "react";
import {
  MessageCircle, Loader2, Check, Plus, X, Send, Eye, Users, AlertCircle, KeyRound, Wifi, WifiOff, Activity, Pencil, Trash2, CalendarClock, Smartphone,
} from "lucide-react";
import { alertDialog, confirmDialog } from "@/lib/swal";

/**
 * Profile → "Report LIVE WhatsApp" (every brand login).
 *   - Device card like PeningBot's (name, Instance, Connected; Check Status / update instance /
 *     Delete — no QR: the brand scans in PeningBot and pastes the instance id), or "Guna device
 *     default": the default device (QASTCADE's instance, the admin PeningBot number; neither its id nor
 *     that brand is named on the card).
 *   - Report automatik ON/OFF + LIVE schedule by session (add / edit / delete). Inside a session a
 *     report goes to the brand's WhatsApp groups every 30 minutes, and REPORT TAMAT LIVE at its end
 *     (lib/liveWaReport.ts). TikTok accounts added / removed one by one; preview and one test post.
 *   - Or "Semua LIVE": every LIVE of the brand's shop, no accounts or schedule — each LIVE is
 *     reported every 30 min after its start up to 3 h and at its end (TAMAT); ending early
 *     cancels the rest. Report times in the same 10 minutes share one message.
 */

type Log = { at: string; slot: string; mode: string; lives: number; ok: boolean; detail: string | null; group: string | null; attempt: number };
type Session = { start: string; end: string; slots: { at: string; final: boolean }[] };
type Cfg = {
  /** Which report this is (1 = the first; a brand can have up to 3). */
  seq?: number;
  /** "Semua LIVE": each group's product (null = every LIVE), same order as groups. */
  group_products?: (string | null)[];
  accounts: string[]; groups: string[]; mode: "off" | "preview" | "send"; schedule: Session[];
  next: { at: string; final: boolean } | null; product: string | null; log: Log[];
  /** "list" = accounts + schedule; "all" = every LIVE of the shop. */
  kind?: "list" | "all";
  /** "Semua LIVE": LIVEs followed now and the next report time ("YYYY-MM-DD HH:MM"). */
  watch?: { open: number; next: string | null } | null;
};
type Device = {
  instance: string | null; name: string | null; number: string | null; status: string | null; connected: boolean | null;
  /** A device it sends from exists (own or default). */
  has?: boolean;
  /** Sends from the default device; can pick it; an own instance is stored. */
  default?: boolean; can_default?: boolean; own?: boolean;
};
type Gate = { ok: boolean; ads: null | "paused" | "missing"; ads_at: string | null; shop: null | "missing" | "reauth" | "no_shop" };
type Report = { seq: number; kind: "list" | "all"; mode: string; groups: number };
type Data = { config: Cfg | null; suggestions?: string[]; device?: Device; gate?: Gate; reports?: Report[]; products?: string[] };

/** One action on report `r` (its number; 1 = the first). */
async function post(body: Record<string, unknown>, r: number) {
  const res = await fetch("/api/brand/live-wa", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, r }),
  });
  const d = await res.json().catch(() => ({}));
  return { ok: res.ok && !d.error, ...d } as any;
}

/** "08:30" → "8:30 PAGI" (Malaysia time words, as in the report title). */
function hmLabel(hm: string) {
  const h = Number(hm.slice(0, 2)), m = hm.slice(3, 5);
  const x = (n: number) => (m === "00" ? `${n}` : `${n}:${m}`);
  if (h === 0) return `${x(12)} TENGAH MALAM`;
  if (h < 12) return `${x(h)} PAGI`;
  if (h === 12) return `${x(12)} TENGAH HARI`;
  if (h < 19) return `${x(h - 12)} PETANG`;
  return `${x(h - 12)} MALAM`;
}

export default function LiveWaCard() {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [acc, setAcc] = useState("");
  const [product, setProduct] = useState("");
  const [device, setDevice] = useState("");
  const [editDev, setEditDev] = useState(false);
  // Session editor: index being edited (-1 = the "add" row), and its two times.
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const [sStart, setSStart] = useState("");
  const [sEnd, setSEnd] = useState("");
  const [preview, setPreview] = useState<{ text: string; lives: number; onAir: number } | null>(null);
  const [grp, setGrp] = useState("");
  const [grpNames, setGrpNames] = useState<string[] | null>(null);
  // Which report the card edits (1 = the first one), and group products typed but not saved yet.
  const [seq, setSeq] = useState(1);
  const [gp, setGp] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/brand/live-wa?r=${seq}`, { cache: "no-store" });
      // Not a brand: the card simply isn't shown.
      if (r.status === 403 || r.status === 404) { setData({ config: null }); return; }
      if (!r.ok) throw new Error();
      const d: Data = await r.json();
      // The report asked for is gone (deleted in another tab): the server sent report 1.
      if (d.config?.seq && d.config.seq !== seq) { setSeq(d.config.seq); return; }
      setData(d);
      setProduct(d.config?.product ?? "");
      setGp({});
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [seq]);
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
  const noDevice = !(dev.has ?? !!dev.instance);
  const isDefault = !!dev.default;
  const isAll = cfg.kind === "all";
  // Ready to switch on: a device and a group, plus (accounts + schedule) unless it is "Semua LIVE".
  const ready = !noDevice && cfg.groups.length > 0 && (isAll || (cfg.accounts.length > 0 && cfg.schedule.length > 0));

  async function run(key: string, body: Record<string, unknown>, after?: (r: any) => void) {
    setBusy(key);
    try {
      const r = await post(body, seq);
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else { after?.(r); await load(); }
    } finally { setBusy(null); }
  }

  async function toggle() {
    if (!on) {
      const go = await confirmDialog({
        title: "Hidupkan report automatik?",
        text: isAll
          ? `Setiap akaun yang LIVE di kedai anda dilaporkan ke ${cfg.groups.join(" dan ")} setiap 30 minit selepas mula (hingga 3 jam), dan sekali lagi bila LIVE tamat.`
          : `Dalam setiap sesi jadual, report dihantar setiap 30 minit ke ${cfg.groups.join(" dan ")}, dan REPORT TAMAT LIVE di hujung sesi.`,
        confirmText: "Ya, hidupkan",
      });
      if (!go) return;
    }
    await run("mode", { action: "mode", mode: on ? "off" : "send" });
  }

  async function setKind(kind: "list" | "all") {
    if (kind === (cfg.kind ?? "list")) return;
    const go = await confirmDialog({
      title: kind === "all" ? "Tukar ke Semua LIVE?" : "Tukar ke Akaun & jadual tetap?",
      text: kind === "all"
        ? "Setiap akaun yang LIVE di kedai anda akan dilaporkan sendiri: setiap 30 minit selepas mula hingga 3 jam, dan TAMAT. Senarai akaun dan jadual tidak digunakan."
        : "Hanya akaun dalam senarai, dalam sesi jadual LIVE, akan dilaporkan.",
      confirmText: "Ya, tukar",
    });
    if (go) await run("kind", { action: "kind", kind });
  }

  /* Schedule — by session */
  const plain = cfg.schedule.map(({ start, end }) => ({ start, end }));
  function openSession(i: number) {
    setEditIdx(i);
    setSStart(i >= 0 ? cfg.schedule[i].start : "");
    setSEnd(i >= 0 ? cfg.schedule[i].end : "");
  }
  async function saveSession() {
    if (editIdx == null || !sStart || !sEnd) return;
    const list = editIdx >= 0 ? plain.map((w, i) => (i === editIdx ? { start: sStart, end: sEnd } : w)) : [...plain, { start: sStart, end: sEnd }];
    await run("sched", { action: "schedule", schedule: list }, () => setEditIdx(null));
  }
  async function removeSession(i: number) {
    const w = cfg.schedule[i];
    const go = await confirmDialog({ title: `Buang sesi ${w.start}–${w.end}?`, text: "Tiada report untuk waktu ini lagi.", danger: true, confirmText: "Buang" });
    if (go) await run(`rs-${i}`, { action: "schedule", schedule: plain.filter((_, j) => j !== i) });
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

  async function addGroup(v = grp) {
    const name = v.trim();
    if (!name) return;
    await run("grp", { action: "add_group", name }, () => { setGrp(""); setGrpNames(null); });
  }
  async function removeGroup(i: number) {
    const go = await confirmDialog({ title: `Buang group "${cfg.groups[i]}"?`, text: "Report tidak akan dihantar ke group ini lagi.", danger: true, confirmText: "Buang" });
    if (go) await run(`rg-${i}`, { action: "remove_group", index: i }, () => setGrpNames(null));
  }
  /** The instance's group names, fetched once when the group field is first used. */
  async function loadGroupNames() {
    // The default number's groups are the admin's: not listed (type the group's full name).
    if (grpNames || noDevice || isDefault) return;
    const r = await post({ action: "group_list" }, seq);
    setGrpNames(r.ok ? r.names ?? [] : []);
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
  async function useDefault() {
    const go = await confirmDialog({
      title: "Guna device default?",
      text: "Report akan dihantar dari nombor WhatsApp device default PeningBot. Nombor itu mesti ahli setiap group WhatsApp anda.",
      confirmText: "Guna device default",
    });
    if (!go) return;
    await run("devdef", { action: "device_default", on: true }, (r) => {
      setEditDev(false);
      if (r.missing?.length)
        alertDialog({
          title: "Tambah nombor ke group",
          text: `Nombor device default belum ahli group: ${r.missing.join(", ")}. Tambah nombor itu ke group tersebut, jika tidak report ke group itu akan gagal.`,
          variant: "warning",
        });
    });
  }
  async function useOwn() {
    // No own instance stored yet: paste one (saving it switches off the default).
    if (!dev.own) { setEditDev(true); setDevice(""); return; }
    const go = await confirmDialog({
      title: "Guna Instance ID sendiri?",
      text: "Report akan dihantar semula dari instance anda sendiri. Pastikan nombornya ahli group.",
      confirmText: "Ya, guna instance sendiri",
    });
    if (go) await run("devdef", { action: "device_default", on: false });
  }
  async function checkDevice() {
    setBusy("devchk");
    try { await load(); } finally { setBusy(null); }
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
      const r = await post({ action: "preview" }, seq);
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
      const r = await post({ action: "test" }, seq);
      const lines = (r.results || []).map((x: any) => `${x.ok ? "✔" : "✘"} ${x.name}${x.ok ? "" : ` — ${x.detail}`}`).join("\n");
      await alertDialog({ title: r.ok ? "Test dihantar" : "Test tidak berjaya", text: lines || r.error || "Ralat.", variant: r.ok ? "success" : "warning" });
      await load();
    } finally { setBusy(null); }
  }

  /* Reports — another one (e.g. "Semua LIVE" by product) next to the first; the first never changes */
  function pick(n: number) {
    if (n === seq) return;
    setPreview(null); setGrpNames(null); setEditIdx(null); setEditDev(false); setGrp(""); setAcc("");
    setSeq(n);
  }
  async function addReport() {
    const go = await confirmDialog({
      title: "Tambah report lain?",
      text: "Report baru jenis Semua LIVE (OFF), dihantar dari device yang sama. Tambah group-nya, dan pilih produk untuk setiap group jika mahu report ikut produk. Report sedia ada tidak berubah.",
      confirmText: "Tambah report",
    });
    if (!go) return;
    setBusy("addrep");
    try {
      const r = await post({ action: "add_report" }, seq);
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else pick(Number(r.seq));
    } finally { setBusy(null); }
  }
  async function deleteReport() {
    const go = await confirmDialog({
      title: `Padam Report ${seq}?`,
      text: "Report ini, group dan lognya dipadam. Report lain tidak berubah.",
      danger: true, confirmText: "Padam",
    });
    if (!go) return;
    setBusy("delrep");
    try {
      const r = await post({ action: "delete_report" }, seq);
      if (!r.ok) await alertDialog({ title: "Tidak berjaya", text: r.error || "Ralat.", variant: "warning" });
      else pick(1);
    } finally { setBusy(null); }
  }
  async function saveGp(i: number) {
    await run(`gp-${i}`, { action: "group_product", index: i, product: gp[i] ?? "" });
  }

  const spin = (k: string) => busy === k;
  const sugg = data.suggestions ?? [];
  const sessionForm = (
    <div className="flex flex-wrap items-center gap-2">
      <input type="time" step={300} className="input !w-auto" value={sStart} onChange={(e) => setSStart(e.target.value)} aria-label="Mula" />
      <span className="text-sm text-muted-fg">–</span>
      <input type="time" step={300} className="input !w-auto" value={sEnd} onChange={(e) => setSEnd(e.target.value)} aria-label="Tamat" />
      <button className="btn shrink-0" onClick={saveSession} disabled={!!busy || !sStart || !sEnd}>
        {spin("sched") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
        Simpan
      </button>
      <button className="btn-ghost shrink-0" onClick={() => setEditIdx(null)} disabled={!!busy}>Batal</button>
    </div>
  );

  return (
    <section className="card scroll-mt-24" id="report-whatsapp">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="font-bold text-ink">Report LIVE WhatsApp</h2>
        </div>
        <button role="switch" aria-checked={on} onClick={toggle}
          disabled={!!busy || (!on && !ready)}
          className="inline-flex cursor-pointer items-center gap-2.5 rounded-xl border border-line px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-50">
          {spin("mode") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : (
            <span className={`relative h-5 w-9 rounded-full transition ${on ? "bg-emerald-600" : "bg-line"}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
            </span>
          )}
          Report automatik: <span className={on ? "text-emerald-700" : "text-muted-fg"}>{on ? "ON" : "OFF"}</span>
        </button>
      </div>
      {/* The brand's reports: pick the one this card edits; "Tambah report" adds a "Semua LIVE" one (max 3). */}
      {(data.reports ?? []).length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          {(data.reports ?? []).length > 1 && (data.reports ?? []).map((r) => (
            <button key={r.seq} aria-pressed={r.seq === seq} onClick={() => pick(r.seq)} disabled={!!busy}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition disabled:cursor-not-allowed ${r.seq === seq ? "border-primary bg-primary/10 text-primary" : "border-line text-muted-fg hover:bg-primary/5"}`}>
              <span className={`h-2 w-2 rounded-full ${r.mode === "send" ? "bg-emerald-500" : "bg-line"}`} aria-hidden="true" />
              Report {r.seq} · {r.kind === "all" ? "Semua LIVE" : "Akaun & jadual"}
            </button>
          ))}
          {(data.reports ?? []).length < 3 && (
            <button className="btn-ghost text-xs" onClick={addReport} disabled={!!busy}>
              {spin("addrep") ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              Tambah report
            </button>
          )}
          {seq > 1 && (
            <button className="btn-ghost text-xs text-danger" onClick={deleteReport} disabled={!!busy || on}
              title={on ? "Matikan report automatik dahulu" : undefined}>
              {spin("delrep") ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
              Padam Report {seq}
            </button>
          )}
        </div>
      )}
      <p className="mb-4 text-xs text-muted-fg">
        {isAll ? (
          <>Bila ON, setiap akaun yang LIVE di kedai anda dilaporkan ke group WhatsApp setiap 30 minit selepas ia mula (hingga 3 jam),
          dan <b className="text-ink">LIVE TAMAT</b> bila ia habis.</>
        ) : (
          <>Bila ON, dalam setiap sesi jadual di bawah, report akaun yang sedang LIVE dihantar ke group WhatsApp setiap 30 minit,
          dan <b className="text-ink">REPORT TAMAT LIVE</b> di hujung sesi. Di luar jadual tiada report.</>
        )}
        {" "}Syarat: <b className="text-ink">TikTok Ads (GMV Max)</b> dan <b className="text-ink">TikTok Shop (Seller Center)</b> mesti kedua-duanya bersambung.
        {on && cfg.next && data.gate?.ok !== false && <> Report seterusnya: <b className="text-ink">{cfg.next.final ? "TAMAT " : ""}{hmLabel(cfg.next.at.slice(11))}</b>.</>}
      </p>
      {data.gate && !data.gate.ok && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <p>
            <b>Report dihentikan sementara</b> — report automatik dan test hanya dihantar bila TikTok Ads (GMV Max) dan
            TikTok Shop (Seller Center) kedua-duanya bersambung. Belum bersambung:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {data.gate.ads && (
              <li>
                <b>TikTok Ads (GMV Max)</b> — {data.gate.ads === "paused" ? <>diputuskan{data.gate.ads_at ? <> pada {data.gate.ads_at}</> : null}</> : "belum disambung"}
              </li>
            )}
            {data.gate.shop && (
              <li>
                <b>TikTok Shop (Seller Center)</b> — {data.gate.shop === "reauth" ? "perlu sambung semula" : data.gate.shop === "no_shop" ? "belum pilih kedai" : "belum disambung"}
              </li>
            )}
          </ul>
          <p className="mt-1">
            Sambung di tab <b>Sambungan</b>; selepas itu report berjalan semula sendiri ikut jadual (tetapan di bawah kekal).
          </p>
        </div>
      )}

      {/* Device — like the PeningBot device card (no QR: paste the instance id) */}
      <div className="mb-5 rounded-2xl border border-line bg-white p-4">
        {!noDevice && !editDev ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${dev.connected ? "bg-emerald-100 text-emerald-700" : "bg-danger/10 text-danger"}`}>
                  {dev.connected ? <Wifi className="h-5 w-5" aria-hidden="true" /> : <WifiOff className="h-5 w-5" aria-hidden="true" />}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-bold text-ink">{dev.name || "Device PeningBot"}{dev.number ? <span className="ml-2 font-mono text-xs font-normal text-muted-fg">+{dev.number}</span> : null}</p>
                  {isDefault ? (
                    <p className="text-xs text-muted-fg">Device default PeningBot</p>
                  ) : (
                    <p className="text-xs text-muted-fg">Instance: <span className="break-all font-mono text-[11px]">{dev.instance}</span></p>
                  )}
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
              {isDefault ? (
                <button className="btn-ghost" onClick={useOwn} disabled={!!busy}>
                  {spin("devdef") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <KeyRound className="h-4 w-4" aria-hidden="true" />}
                  Guna Instance ID sendiri
                </button>
              ) : (
                <>
                  <button className="btn-ghost" onClick={() => { setEditDev(true); setDevice(""); }} disabled={!!busy}>
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                    Kemas kini Instance
                  </button>
                  <button className="btn-ghost !border-danger/30 !text-danger hover:!bg-danger/10" onClick={deleteDevice} disabled={!!busy}>
                    {spin("devdel") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                    Delete
                  </button>
                  {dev.can_default && (
                    <button className="btn-ghost" onClick={useDefault} disabled={!!busy}>
                      {spin("devdef") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Smartphone className="h-4 w-4" aria-hidden="true" />}
                      Guna device default
                    </button>
                  )}
                </>
              )}
            </div>
            {isDefault && (
              <p className="mt-2 text-[11px] text-muted-fg">
                Report dihantar dari device default PeningBot{dev.number ? <> (+{dev.number})</> : null}. Tambah nombor ini ke setiap group WhatsApp anda.
              </p>
            )}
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
              {editDev && <button className="btn-ghost shrink-0" onClick={() => { setEditDev(false); setDevice(""); }} disabled={!!busy}>Batal</button>}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-fg">
              Scan WhatsApp di PeningBot, salin Instance / Device ID, tampal di sini. Ia disemak dengan PeningBot sebelum disimpan.
            </p>
            {dev.can_default && !isDefault && (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                <span className="text-xs text-muted-fg">Atau</span>
                <button className="btn-ghost" onClick={useDefault} disabled={!!busy}>
                  {spin("devdef") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Smartphone className="h-4 w-4" aria-hidden="true" />}
                  Guna device default
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Kind: listed accounts on a schedule, or every LIVE of the shop */}
      <div className="mb-5">
        <p className="label">Cara report</p>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Cara report">
          {([
            ["list", "Akaun & jadual tetap", "Akaun yang anda pilih, dalam sesi jadual LIVE (setiap 30 minit + TAMAT di hujung sesi)."],
            ["all", "Semua LIVE", "Setiap akaun yang LIVE di kedai anda, tanpa senarai akaun atau jadual."],
          ] as const).map(([k, title, sub]) => {
            const sel = (cfg.kind ?? "list") === k;
            return (
              <button key={k} role="radio" aria-checked={sel} onClick={() => setKind(k)} disabled={!!busy}
                className={`cursor-pointer rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed ${sel ? "border-emerald-600 bg-emerald-50" : "border-line bg-white hover:bg-primary/5"}`}>
                <span className="flex items-center gap-2 text-sm font-bold text-ink">
                  <span className={`flex h-4 w-4 items-center justify-center rounded-full border ${sel ? "border-emerald-600" : "border-line"}`}>
                    {sel && <span className="h-2 w-2 rounded-full bg-emerald-600" />}
                  </span>
                  {spin("kind") && !sel ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
                  {title}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-fg">{sub}</span>
              </button>
            );
          })}
        </div>
      </div>

      {isAll && (
        <div className="mb-5 rounded-xl border border-line bg-white px-3 py-2.5 text-xs text-muted-fg">
          <p className="flex flex-wrap items-center gap-1.5 font-semibold text-ink">
            <Activity className="h-4 w-4 text-emerald-700" aria-hidden="true" />
            Setiap LIVE: mula → 30 minit → 1 jam → 1 jam 30 minit → 2 jam → 2 jam 30 minit → 3 jam → TAMAT
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
            <li>Bila akaun tamat awal, baki report untuk LIVE itu dibatalkan. Hanya <b className="text-ink">LIVE TAMAT</b> dihantar.</li>
            <li>Lebih 3 jam: tiada report lagi sehingga LIVE TAMAT.</li>
            <li>Report yang jatuh dalam 10 minit yang sama digabung dalam satu mesej. Kalau satu akaun sahaja, tajuknya ringkas: &quot;UPDATE LIVE&quot; atau &quot;LIVE TAMAT&quot;. Setiap blok ada &quot;Start Pukul&quot; dan &quot;Tempoh Live&quot;.</li>
          </ul>
          {on && cfg.watch && data.gate?.ok !== false && (
            <p className="mt-1.5">
              Sedang dipantau: <b className="text-ink">{cfg.watch.open} LIVE</b>
              {cfg.watch.next && <> · Report seterusnya: <b className="text-ink">{hmLabel(cfg.watch.next.slice(11))}</b></>}
            </p>
          )}
        </div>
      )}

      {!isAll && (<>
      {/* Schedule — CRUD by session */}
      <div className="mb-5">
        <p className="label flex items-center gap-1.5"><CalendarClock className="h-4 w-4" aria-hidden="true" />Jadual LIVE ({cfg.schedule.length} sesi)</p>
        <div className="space-y-2">
          {cfg.schedule.length === 0 && editIdx !== -1 && <p className="text-xs text-muted-fg">Belum ada sesi — tambah sesi LIVE (contoh 08:00 – 10:00).</p>}
          {cfg.schedule.map((w, i) => (
            <div key={`${w.start}-${w.end}`} className="rounded-xl border border-line bg-white px-3 py-2">
              {editIdx === i ? sessionForm : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted-fg">Sesi {i + 1}</span>
                  <span className="font-bold tabular-nums text-ink">{w.start} – {w.end}</span>
                  <span className="min-w-0 flex-1 text-[11px] text-muted-fg">
                    Report: {w.slots.map((s) => (s.final ? `TAMAT ${s.at}` : s.at)).join(" · ")}
                  </span>
                  <span className="flex shrink-0 gap-1">
                    <button onClick={() => openSession(i)} disabled={!!busy} aria-label={`Ubah sesi ${i + 1}`} title="Ubah"
                      className="cursor-pointer rounded-lg p-1.5 text-muted-fg transition hover:bg-primary/10 hover:text-primary">
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button onClick={() => removeSession(i)} disabled={!!busy} aria-label={`Buang sesi ${i + 1}`} title="Buang"
                      className="cursor-pointer rounded-lg p-1.5 text-muted-fg transition hover:bg-danger/10 hover:text-danger">
                      {spin(`rs-${i}`) ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </span>
                </div>
              )}
            </div>
          ))}
          {editIdx === -1 ? (
            <div className="rounded-xl border border-dashed border-primary/40 px-3 py-2">{sessionForm}</div>
          ) : (
            <button onClick={() => openSession(-1)} disabled={!!busy || editIdx != null}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-primary/40 px-3 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/10">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Tambah sesi
            </button>
          )}
        </div>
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

      </>)}

      {/* WhatsApp groups — add (full group name) / remove one by one */}
      <div className="mt-5">
        <label className="label" htmlFor="wa-grp">Group WhatsApp ({cfg.groups.length})</label>
        <div className="mb-2 flex flex-wrap gap-1.5">
          {cfg.groups.length === 0 && <span className="text-xs text-muted-fg">Belum ada group — tambah di bawah.</span>}
          {cfg.groups.map((g, i) => (
            <span key={`${g}-${i}`} className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 py-1 pl-3 pr-1 text-xs font-semibold text-emerald-800">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />{g}
              {isAll && cfg.group_products?.[i] && (
                <span className="rounded-full bg-emerald-600 px-1.5 py-px text-[10px] font-bold text-white">{cfg.group_products[i]}</span>
              )}
              <button onClick={() => removeGroup(i)} disabled={!!busy} aria-label={`Buang ${g}`} title="Buang"
                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-emerald-800/70 transition hover:bg-danger/10 hover:text-danger">
                {spin(`rg-${i}`) ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <X className="h-3.5 w-3.5" aria-hidden="true" />}
              </button>
            </span>
          ))}
        </div>
        {isAll && cfg.groups.length > 0 && (
          <div className="mb-3 rounded-xl border border-line p-3">
            <p className="mb-2 text-xs font-semibold text-ink">Produk untuk setiap group (pilihan)</p>
            <div className="space-y-1.5">
              {cfg.groups.map((g, i) => {
                const cur = cfg.group_products?.[i] ?? "";
                const val = gp[i] ?? cur;
                return (
                  <div key={`gp-${g}-${i}`} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs text-ink" title={g}>{g}</span>
                    <input className="input !w-40 uppercase" placeholder="Semua produk" maxLength={40} list="wa-gp-sugg"
                      aria-label={`Produk untuk ${g}`} value={val} onChange={(e) => setGp((m) => ({ ...m, [i]: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === "Enter") saveGp(i); }} />
                    <button className="btn-ghost shrink-0" disabled={!!busy || val.trim().toUpperCase() === cur} onClick={() => saveGp(i)}>
                      {spin(`gp-${i}`) ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                      Simpan
                    </button>
                  </div>
                );
              })}
            </div>
            <datalist id="wa-gp-sugg">{(data.products ?? []).map((n) => <option key={n} value={n} />)}</datalist>
            <p className="mt-2 text-[11px] text-muted-fg">
              Kosong = group itu terima semua LIVE. Ada produk (contoh KIYORA) = group itu hanya terima LIVE akaun yang
              jual produk itu (ikut baris &quot;Produk:&quot; yang dikesan daripada jualan LIVE). LIVE yang tiada group
              produknya sendiri (produk belum dikesan, atau produk lain) dihantar ke group yang kosong; jika semua group
              ada produk, ke semua group — tiada LIVE yang tercicir.
            </p>
          </div>
        )}
        <div className="flex gap-2">
          <input id="wa-grp" className="input min-w-0 flex-1" placeholder={noDevice ? "Tetapkan Instance ID dahulu" : "Nama penuh group WhatsApp"}
            autoComplete="off" disabled={noDevice} list="wa-grp-sugg" value={grp} onFocus={loadGroupNames}
            onChange={(e) => setGrp(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addGroup(); }} />
          <datalist id="wa-grp-sugg">{(grpNames ?? []).map((n) => <option key={n} value={n} />)}</datalist>
          <button className="btn shrink-0" onClick={() => addGroup()} disabled={!!busy || noDevice || !grp.trim()}>
            {spin("grp") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
            Tambah
          </button>
        </div>
        <p className="mt-1.5 text-[11px] text-muted-fg">Salin nama group sama tepat seperti dalam WhatsApp (huruf besar/kecil dan jarak), contoh: HQ HostLive Besut Ai Global. Nombor instance di atas mesti ahli group itu.</p>
      </div>

      {/* Produk */}
      <div className="mt-5 max-w-md">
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
          <p className="mt-1 text-xs text-muted-fg">
            Produk setiap akaun dikesan automatik daripada jualan LIVE akaun itu (data TikTok sehingga semalam); akaun
            yang jual dua produk ditulis &quot;A + B&quot;. Medan ini hanya dipakai untuk akaun yang belum ada jualan LIVE.
          </p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={doPreview} disabled={!!busy}>
          {spin("preview") ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          Preview sekarang
        </button>
        <button className="btn-ghost" onClick={doTest} disabled={!!busy || noDevice || !cfg.groups.length || (!isAll && !cfg.accounts.length) || data.gate?.ok === false}
          title={data.gate?.ok === false ? "Sambung TikTok Ads (GMV Max) dan TikTok Shop (Seller Center) dahulu" : undefined}>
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
