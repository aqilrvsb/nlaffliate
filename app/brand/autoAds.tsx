"use client";
/**
 * Auto Ads on LIVE Sekarang (owner, 29 Dec 2026): every account has its OWN switch and rule — on its LIVE card, and in the
 * list of all accounts (to set one up before it goes LIVE). A rule can be copied to other accounts.
 * The bot itself: lib/autoAds.ts + lib/autoAdsRules.ts, once a minute.
 */
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bot, Copy, Plus, Settings2, Trash2, X } from "lucide-react";
import { fmtRM } from "@/lib/format";
import { useT, useText } from "@/lib/lang";
import { confirmDialog, toast } from "@/lib/swal";
import { DEFAULT_PROFILE, MAX_CHECKS, accountKey, accountOf, cleanProfile, type Profile } from "@/lib/autoAdsRules";
import type { autoAdsView } from "@/lib/autoAds";
import { useEscClose } from "./kit";

export type AutoView = Awaited<ReturnType<typeof autoAdsView>>;
type T = ReturnType<typeof useT>;
const clone = <V,>(v: V): V => JSON.parse(JSON.stringify(v));

/** What the bot is doing on one LIVE, in a few words. */
function noteText(t: T, note: string | null | undefined): { text: string; tone: "ok" | "wait" | "bad" } | null {
  switch (note) {
    case "wait_time": return { text: t("menunggu minit semakan"), tone: "wait" };
    case "wait_data": return { text: t("menunggu data belanja TikTok"), tone: "wait" };
    case "watch": return { text: t("memantau"), tone: "ok" };
    case "acted": return { text: t("baru ubah kempen"), tone: "ok" };
    case "sending": return { text: t("sedang menghantar perubahan"), tone: "ok" };
    case "stop_roi": return { text: t("ROI rendah — bajet tidak dinaikkan"), tone: "bad" };
    case "cap": return { text: t("bajet maksimum sudah dicapai"), tone: "bad" };
    case "roi_kept": return { text: t("ROI target dikekalkan (jaga ROI protection)"), tone: "wait" };
    case "locked": return { text: t("tidak dapat berjalan — kawalan iklan dikunci"), tone: "bad" };
    case "max_delivery": return { text: t("tidak kawal — kempen Max Delivery"), tone: "wait" };
    case "paused": return { text: t("tidak kawal — kempen dihentikan"), tone: "wait" };
    case "currency": return { text: t("tidak kawal — akaun iklan bukan MYR"), tone: "bad" };
    case "unreadable": return { text: t("kempen tidak dapat dibaca dari TikTok"), tone: "bad" };
    case "failed": return { text: t("TikTok menolak perubahan — lihat log"), tone: "bad" };
    default: return null;
  }
}
const stepText = (t: T, step: string) => step === "setup" ? t("Permulaan LIVE") : step === "loop" ? t("Bajet hampir habis") : t("Semakan minit {n}", { n: step.slice(1) });
type Log = AutoView["log"][number];
function changeText(t: T, l: Log) {
  const { from, to, roi_kept } = l.data, out: string[] = [];
  if (to.budget != null) out.push(`${t("Bajet")} ${from.budget != null ? fmtRM(from.budget) : "—"} → ${fmtRM(to.budget)}`);
  if (to.target != null) out.push(`${t("ROI target")} ${from.target ?? "—"} → ${to.target}`);
  if (roi_kept) out.push(t("ROI target dikekalkan (jaga ROI protection)"));
  return out.join(" · ");
}

const post = async (body: unknown) => {
  const r = await fetch("/api/brand/auto-ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: r.ok, d: await r.json().catch(() => ({} as any)) };
};

/** One account's switch. Never set up yet → its settings open first. */
function useSwitch(view: AutoView, account: string, reload: () => void, openSettings: () => void) {
  const t = useT(), tx = useText();
  const [busy, setBusy] = useState(false);
  const a = accountOf(view.config, account), on = !!a?.on;
  const flip = async () => {
    if (!on && !a?.profile) { openSettings(); return; }
    if (!on && !view.gate.allowed && !a?.profile?.sim) { toast(view.gate.reason ? tx(view.gate.reason) : t("Kawalan iklan dikunci"), "error"); return; }
    const p = a?.profile;
    const ok = await confirmDialog(!on && p
      ? { title: t("Hidupkan Auto Ads untuk {a}?", { a: account }), confirmText: t("Hidupkan"), cancelText: t("Batal"), text: onText(t, p) }
      : { title: t("Matikan Auto Ads untuk {a}?", { a: account }), confirmText: t("Matikan"), cancelText: t("Batal"), text: t("Bot berhenti mengubah iklan akaun ini. Bajet dan ROI target kekal seperti sekarang.") });
    if (!ok) return;
    setBusy(true);
    try {
      const { ok: done, d } = await post({ accounts: [account], on: !on });
      if (done) toast(!on ? t("Auto Ads dihidupkan") : t("Auto Ads dimatikan")); else toast(d.error || t("Gagal menyimpan."), "error");
    } catch { toast(t("Gagal menyimpan."), "error"); }
    setBusy(false);
    reload();
  };
  return { on, busy, flip };
}
/** What switching on means, in numbers. */
const onText = (t: T, p: Profile) => [
  p.sim ? t("Mod cuba dulu: keputusan direkod sahaja, tiada perubahan dihantar ke TikTok.") : t("Bot akan ubah bajet dan ROI target setiap LIVE akaun ini mengikut rule, tanpa bertanya lagi, sehingga anda matikan."),
  p.setup.on ? t("LIVE baru bermula dengan bajet {b} dan ROI target {r}, walaupun bajet kempen sekarang lebih besar.", { b: fmtRM(p.setup.budget), r: p.setup.roi }) : "",
  t("Bajet harian maksimum: {m}.", { m: fmtRM(p.max_budget) }),
].filter(Boolean).join(" ");

function Switch({ view, account, reload, openSettings, label }: { view: AutoView; account: string; reload: () => void; openSettings: () => void; label?: string }) {
  const { on, busy, flip } = useSwitch(view, account, reload, openSettings);
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={`Auto Ads: ${account}`} disabled={busy} onClick={() => void flip()} className="flex min-h-[36px] items-center gap-1.5 disabled:opacity-60 lg:min-h-[28px]">
      <span className={`relative inline-flex h-4 w-7 shrink-0 rounded-full transition-colors ${on ? "bg-emerald-500" : "bg-slate-300"}`} aria-hidden="true">
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${on ? "left-3.5" : "left-0.5"}`} />
      </span>
      {label && <span className={`font-semibold ${on ? "text-emerald-800" : "text-slate-600"}`}>{label}</span>}
    </button>
  );
}

/** On a LIVE card: this account's switch, its settings, and what the bot is doing. */
export function AutoAdsCard({ view, reload, account, campaignId, roomId }: { view: AutoView | null; reload: () => void; account: string | null; campaignId: string; roomId: string | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!view || !account) return null;
  const a = accountOf(view.config, account), on = !!a?.on;
  const s = view.states.find((x) => x.campaign_id === campaignId && x.room_id === roomId);
  const last = view.log.find((x) => x.campaign_id === campaignId && x.room_id === roomId && ["ok", "sim", "dry_run"].includes(x.status) && changeText(t, x));
  const n = noteText(t, s?.note) ?? { text: t("mula dalam 1 minit"), tone: "wait" as const };
  return (
    <div className="mt-1.5 rounded-lg border border-line bg-white/70 px-1.5 py-1 text-xs leading-tight">
      <div className="flex items-center justify-between gap-1">
        <Switch view={view} account={account} reload={reload} openSettings={() => setOpen(true)} label="Auto Ads" />
        <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-primary hover:underline lg:min-h-[28px]"><Settings2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Settings")}</button>
      </div>
      {on && <p className="text-[11px]"><Bot className="mr-1 inline h-3 w-3 text-primary" aria-hidden="true" />{a?.profile?.sim && <b>{t("Cuba dulu")}: </b>}
        <span className={n.tone === "bad" ? "text-red-700" : n.tone === "ok" ? "text-emerald-800" : "text-muted-fg"}>{n.text}</span></p>}
      {last && <p className="mt-0.5 text-[11px] tabular-nums text-muted-fg">{last.at.slice(11)} · {changeText(t, last)}</p>}
      {open && <SettingsDialog key={account} view={view} account={account} onClose={() => setOpen(false)} onSaved={reload} />}
    </div>
  );
}

/** Beside "Muat semula": the list of every account, to set one up before it goes LIVE. */
export function AutoAdsAll({ view, reload }: { view: AutoView | null; reload: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<string | null>(null);
  const [find, setFind] = useState("");
  useEscClose(() => setOpen(false), false, open && !who);
  if (!view) return null;
  const m = new Map(view.accounts.map((n) => [accountKey(n), n] as const));
  for (const [k, a] of Object.entries(view.config.accounts)) if (!m.has(k)) m.set(k, a.name);
  const names = [...m.values()], isOn = (n: string) => !!accountOf(view.config, n)?.on, onN = names.filter(isOn).length;
  const shown = names.filter((n) => n.toLowerCase().includes(find.trim().toLowerCase())).sort((a, b) => Number(isOn(b)) - Number(isOn(a)) || a.localeCompare(b));
  return (
    <>
      <button type="button" className="btn-ghost !py-2" onClick={() => setOpen(true)}><Settings2 className="h-4 w-4" aria-hidden="true" />{t("Auto Ads: {n} akaun hidup", { n: onN })}</button>
      {open && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label={t("Auto Ads ikut akaun")} onClick={(e) => e.stopPropagation()} className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3"><p className="font-extrabold text-ink">{t("Auto Ads ikut akaun")}</p>
              <button type="button" className="btn-ghost !p-2" onClick={() => setOpen(false)} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button></div>
            <div className="border-b border-line px-4 py-2"><p className="mb-2 text-xs text-muted-fg">{t("Setiap akaun ada toggle dan rule sendiri. Akaun yang mati tidak disentuh.")}</p>
              <input className="input !min-h-0 w-full !py-1.5 text-sm" placeholder={t("Cari akaun")} aria-label={t("Cari akaun")} value={find} onChange={(e) => setFind(e.target.value)} /></div>
            <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto px-4">
              {shown.map((n) => (
                <li key={n} className="flex items-center gap-3 py-1.5 text-sm">
                  <Switch view={view} account={n} reload={reload} openSettings={() => setWho(n)} />
                  <span className="min-w-0 flex-1 truncate">{n}</span>
                  <button type="button" onClick={() => setWho(n)} className="min-h-[36px] shrink-0 font-semibold text-primary hover:underline">{accountOf(view.config, n) ? t("Settings") : t("Isi rule")}</button>
                </li>
              ))}
              {!shown.length && <li className="py-6 text-center text-sm text-muted-fg">{t("Tiada akaun")}</li>}
            </ul>
          </div>
        </div>
      )}
      {who && <SettingsDialog key={who} view={view} account={who} onClose={() => setWho(null)} onSaved={reload} />}
    </>
  );
}

/* ── Settings ───────────────────────────────────────────────────── */

const inp = "input !min-h-0 w-20 !px-2 !py-1 text-sm font-semibold tabular-nums";
function Num({ v, on, label, w = "", ph }: { v: number | string | null; on: (v: string) => void; label: string; w?: string; ph?: string }) {
  return <input className={`${inp} ${w}`} inputMode="decimal" aria-label={label} placeholder={ph} value={v ?? ""} onChange={(e) => on(e.target.value.replace(",", "."))} />;
}
function Check({ on, set, children }: { on: boolean; set: (v: boolean) => void; children: ReactNode }) {
  return <label className="flex min-h-[32px] cursor-pointer items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-emerald-600" checked={on} onChange={(e) => set(e.target.checked)} /><span>{children}</span></label>;
}
const box = "rounded-xl border border-line p-3";
const row = "flex flex-wrap items-center gap-x-1.5 gap-y-1.5 text-sm";

/** One rule. The draft holds what is typed (text); cleanConfig turns it into numbers on save. */
function RuleForm({ p, edit }: { p: Profile; edit: (fn: (p: any) => void) => void }) {
  const t = useT();
  const branch = (i: number, k: "hi" | "lo") => {
    const b = p.checks[i][k];
    return (
      <div className={`${row} rounded-lg px-2 py-1.5 ${k === "hi" ? "bg-emerald-50" : "bg-amber-50"}`}>
        <b className="w-full sm:w-auto sm:min-w-[104px]">{k === "hi" ? t("ROI {n} ke atas", { n: p.checks[i].roi }) : t("Bawah {n}", { n: p.checks[i].roi })}</b>
        <span>{t("naik bajet")}</span><Num w="!w-16" label={t("naik bajet")} v={b.budget_pct} on={(v) => edit((x) => { x.checks[i][k].budget_pct = v; })} /><span>%</span>
        <span className="sm:ml-2">{t("ROI target")}</span><Num w="!w-20" label={t("ROI target")} ph={t("kekal")} v={b.target} on={(v) => edit((x) => { x.checks[i][k].target = v; })} />
      </div>
    );
  };
  return (
    <div className="space-y-3">
      <div className={box}>
        <Check on={p.setup.on} set={(v) => edit((x) => { x.setup.on = v; })}><b>{t("1. Bila LIVE bermula")}</b></Check>
        {p.setup.on && <div className={`${row} mt-1`}>
          <span>{t("Bajet")} RM</span><Num w="!w-24" label={t("Bajet")} v={p.setup.budget} on={(v) => edit((x) => { x.setup.budget = v; })} />
          <span className="ml-2">{t("ROI target")}</span><Num label={t("ROI target")} v={p.setup.roi} on={(v) => edit((x) => { x.setup.roi = v; })} />
        </div>}
      </div>
      <div className={`${box} space-y-3`}>
        <p className="text-sm font-bold">{t("2. Semakan ikut minit")}</p>
        {p.checks.map((c, i) => (
          <div key={i} className="space-y-1.5 border-t border-line pt-2 first-of-type:border-0 first-of-type:pt-0">
            <div className={row}>
              <span>{t("Selepas")}</span><Num w="!w-16" label={t("Minit")} v={c.min} on={(v) => edit((x) => { x.checks[i].min = v; })} /><span>{t("minit, semak ROI")}</span>
              <Num w="!w-16" label="ROI" v={c.roi} on={(v) => edit((x) => { x.checks[i].roi = v; })} />
              <button type="button" className="btn-ghost ml-auto !p-2 text-red-700" aria-label={t("Buang semakan")} title={t("Buang semakan")} onClick={() => edit((x) => { x.checks.splice(i, 1); })}><Trash2 className="h-4 w-4" aria-hidden="true" /></button>
            </div>
            {branch(i, "hi")}{branch(i, "lo")}
          </div>
        ))}
        {p.checks.length < MAX_CHECKS && <button type="button" className="btn-ghost !py-1.5 text-sm" onClick={() => edit((x) => {
          const l = x.checks[x.checks.length - 1] ?? DEFAULT_PROFILE.checks[0];
          x.checks.push({ ...clone(l), min: x.checks.length ? (Number(l.min) || 0) + 15 : 15 });
        })}><Plus className="h-4 w-4" aria-hidden="true" />{t("Tambah semakan")}</button>}
        <p className="text-xs text-muted-fg">{t("Kosongkan ROI target = kekal. Naik bajet 0% = bajet kekal.")}</p>
      </div>
      <div className={box}>
        <Check on={p.loop.on} set={(v) => edit((x) => { x.loop.on = v; })}><b>{t("3. Sepanjang LIVE, bila bajet hampir habis")}</b></Check>
        {p.loop.on && <div className={`${row} mt-1`}>
          <span>{t("Bajet digunakan")}</span><Num w="!w-16" label={t("Bajet digunakan")} v={p.loop.used_pct} on={(v) => edit((x) => { x.loop.used_pct = v; })} /><span>%</span>
          <span>{t("dan ROI sekurang-kurangnya")}</span><Num w="!w-16" label="ROI" v={p.loop.roi} on={(v) => edit((x) => { x.loop.roi = v; })} />
          <span>→ {t("naik bajet")}</span><Num w="!w-16" label={t("naik bajet")} v={p.loop.budget_pct} on={(v) => edit((x) => { x.loop.budget_pct = v; })} /><span>%</span>
        </div>}
        {p.loop.on && <p className="mt-1.5 text-xs text-muted-fg">{t("Diulang setiap kali syarat dipenuhi. ROI bawah had = bajet tidak dinaikkan lagi.")}</p>}
      </div>
      <div className={box}>
        <div className={row}><b>{t("Bajet harian maksimum")} RM</b><Num w="!w-28" label={t("Bajet harian maksimum")} v={p.max_budget} on={(v) => edit((x) => { x.max_budget = v; })} /></div>
        <p className="mt-1 text-xs text-muted-fg">{t("Bot tidak akan menaikkan bajet kempen melebihi jumlah ini.")}</p>
      </div>
      <div className={`${box} space-y-1`}>
        <div className={row}><span>{t("Nilai ROI hanya selepas LIVE belanja sekurang-kurangnya")} RM</span><Num w="!w-20" label={t("Belanja minimum")} v={p.min_spend} on={(v) => edit((x) => { x.min_spend = v; })} /></div>
        <Check on={p.protect} set={(v) => edit((x) => { x.protect = v; })}>{t("Jaga ROI protection: maksimum 2 perubahan ROI target sehari setiap kempen")}</Check>
        <Check on={p.sim} set={(v) => edit((x) => { x.sim = v; })}>{t("Cuba dulu: rekod keputusan dalam Log sahaja, jangan ubah iklan")}</Check>
      </div>
    </div>
  );
}

function SettingsDialog({ view, account, onClose, onSaved }: { view: AutoView; account: string; onClose: () => void; onSaved: () => void }) {
  const t = useT(), tx = useText();
  const cur = accountOf(view.config, account), first = !cur?.profile;
  const [p, setP] = useState<Profile>(() => clone(cur?.profile ?? DEFAULT_PROFILE));
  const [saved, setSaved] = useState(() => JSON.stringify(p));
  const [tab, setTab] = useState<"rule" | "log">("rule");
  const [copy, setCopy] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const dirty = JSON.stringify(p) !== saved;
  const edit = (fn: (x: any) => void) => { setErr(""); setP((o) => { const n = clone(o); fn(n); return n; }); };
  const close = async () => {
    if (busy) return;
    if (dirty && !(await confirmDialog({ title: t("Tutup tanpa simpan?"), confirmText: t("Tutup"), cancelText: t("Batal"), danger: true }))) return;
    onClose();
  };
  useEscClose(() => void close(), busy);
  const me = accountKey(account);
  const others = [...new Map([...view.accounts, ...Object.values(view.config.accounts).map((a) => a.name)].map((n) => [accountKey(n), n] as const))].filter(([k]) => k !== me).map(([, n]) => n);
  const logs = view.log.filter((l) => accountKey(l.account) === me);
  const errText = (m: string) => {
    const r = /^(.+) mesti (.+)–(.+)\.$/.exec(m);
    return r ? t("{f} mesti {a}–{b}.", { f: t(r[1]), a: r[2], b: r[3] }) : t(m);
  };
  /** names = the accounts that get this rule; on = also switch this account on. */
  const save = async (names: string[], on?: boolean) => {
    setErr("");
    let good: Profile;
    try { good = cleanProfile(p); } catch (e: any) { setErr(errText(e.message)); return; }
    if (on && !view.gate.allowed && !good.sim) { setErr(view.gate.reason ? tx(view.gate.reason) : t("Kawalan iklan dikunci")); return; }
    if (on && !(await confirmDialog({ title: t("Hidupkan Auto Ads untuk {a}?", { a: account }), confirmText: t("Hidupkan"), cancelText: t("Batal"), text: onText(t, good) }))) return;
    setBusy(true);
    try {
      const { ok, d } = await post({ accounts: names, profile: good, ...(on ? { on: true } : {}) });
      if (!ok) setErr(d.error || t("Gagal menyimpan."));
      else {
        if (names.includes(account)) { setP(clone(good)); setSaved(JSON.stringify(good)); } else setCopy(null);
        toast(on ? t("Auto Ads dihidupkan") : names.includes(account) ? t("Rule {a} disimpan", { a: account }) : t("Rule disalin ke {n} akaun", { n: names.length }));
        onSaved();
        if (on) { setBusy(false); onClose(); return; }
      }
    } catch { setErr(t("Gagal menyimpan.")); }
    setBusy(false);
  };
  const seg = (k: "rule" | "log", l: string) => <button type="button" aria-pressed={tab === k} onClick={() => setTab(k)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${tab === k ? "bg-primary text-white" : "text-muted-fg hover:bg-slate-50"}`}>{l}</button>;

  // Straight under <body>: a LIVE card is its own containing block, a fixed layer inside it stays inside the card.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 text-sm leading-normal sm:items-center sm:p-4" onClick={() => void close()}>
      <div role="dialog" aria-modal="true" aria-label={`${t("Settings Auto Ads")}: ${account}`} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[94vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0"><p className="text-xs text-muted-fg">{t("Settings Auto Ads")}</p><p className="truncate text-base font-extrabold text-ink">{account}</p></div>
          <div className="flex shrink-0 items-center gap-1">{seg("rule", "Rule")}{seg("log", "Log")}
            <button type="button" className="btn-ghost !p-2" onClick={() => void close()} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button></div>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {tab === "log" ? (!logs.length ? <p className="py-8 text-center text-muted-fg">{t("Belum ada perubahan oleh Auto Ads.")}</p> : (
            <ul className="divide-y divide-line">
              {logs.map((l) => (
                <li key={l.id} className="py-2">
                  <p className="flex flex-wrap items-center gap-x-2"><span className="tabular-nums text-muted-fg">{l.at}</span>
                    <span className={`chip !px-1.5 !py-0 text-[11px] font-semibold ${l.status === "ok" ? "bg-emerald-100 text-emerald-800" : l.status === "sim" || l.status === "dry_run" ? "bg-sky-100 text-sky-800" : "bg-red-100 text-red-800"}`}>
                      {l.status === "ok" ? t("Berjaya") : l.status === "sim" ? t("Cuba dulu") : l.status === "dry_run" ? t("Mod ujian") : t("Gagal")}</span></p>
                  <p className="tabular-nums">{stepText(t, l.step)}: {changeText(t, l) || t("Tiada perubahan diperlukan")}</p>
                  <p className="text-xs tabular-nums text-muted-fg">{t("minit {m} · ROI {r} · belanja {c}", { m: l.data.age, r: l.data.roi, c: fmtRM(l.data.cost) })}{l.data.used != null && ` · ${t("bajet digunakan {u}%", { u: l.data.used })}`}</p>
                  {l.message && <p className="text-xs text-red-700">{tx(l.message)}</p>}
                </li>
              ))}
            </ul>
          )) : (
            <>
              <p className="text-muted-fg">{t("Rule ini untuk {a} sahaja.", { a: account })}</p>
              <RuleForm p={p} edit={edit} />
              {others.length > 0 && (!copy
                ? <button type="button" className="btn-ghost !py-2" onClick={() => setCopy(new Set())}><Copy className="h-4 w-4" aria-hidden="true" />{t("Salin rule ini ke akaun lain")}</button>
                : <div className={box}>
                    <div className="flex items-center justify-between gap-2"><b>{t("Salin rule ini ke akaun lain")}</b>
                      <button type="button" className="font-semibold text-primary hover:underline" onClick={() => setCopy(copy.size === others.length ? new Set() : new Set(others))}>{t("Pilih semua")}</button></div>
                    <p className="text-xs text-muted-fg">{t("Rule akaun yang dipilih akan diganti. Toggle hidup / mati akaun itu tidak berubah.")}</p>
                    <div className="my-2 grid max-h-52 gap-x-4 overflow-y-auto sm:grid-cols-2">
                      {others.map((n) => <Check key={n} on={copy.has(n)} set={(v) => { const s = new Set(copy); if (v) s.add(n); else s.delete(n); setCopy(s); }}>{n}</Check>)}
                    </div>
                    <div className="flex justify-end gap-2">
                      <button type="button" className="btn-ghost !py-1.5" onClick={() => setCopy(null)}>{t("Batal")}</button>
                      <button type="button" className="btn !py-1.5" disabled={!copy.size || busy} onClick={() => void save([...copy])}>{t("Salin ke {n} akaun", { n: copy.size })}</button>
                    </div>
                  </div>)}
              <p className="text-xs text-muted-fg">{t("Data TikTok lewat ~5–15 minit, jadi ROI pada minit awal mungkin belum lengkap. Kalau \"Auto bajet\" TikTok sendiri hidup, TikTok juga boleh menaikkan bajet.")}</p>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">
          {err && <p role="alert" className="mr-auto text-red-700">{err}</p>}
          <button type="button" className="btn-ghost" onClick={() => void close()} disabled={busy}>{t("Tutup")}</button>
          <button type="button" className={cur?.on ? "btn" : "btn-ghost"} onClick={() => void save([account])} disabled={busy || (!dirty && !first)}>{t("Simpan")}</button>
          {!cur?.on && <button type="button" className="btn" onClick={() => void save([account], true)} disabled={busy}>{t("Simpan & hidupkan")}</button>}
        </div>
      </div>
    </div>,
    document.body
  );
}
