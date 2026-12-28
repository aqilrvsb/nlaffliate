"use client";

/**
 * Aset → Pengurusan Pixel (key asset-pixel) and Aset → Ikatan Akaun Iklan (key asset-binding), AdRate "Pixel Mgmt" and
 * "Ad Account Binding" (lib/adsBc.ts). Both start from a Business Center; the choice is kept for the session so the two
 * pages share it. Writes go a few pairs at a time from the browser and each pair shows its own result (no rollback).
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Building2, CheckCircle2, Copy, Download, Link2, Loader2, Plug, QrCode, RefreshCw, RotateCcw, Search, Unlink, UserPlus, XCircle } from "lucide-react";
import qrcode from "qrcode-generator";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import type { Bc, BcAccount, BcMember, BcPixel, BcTtAccount, PairResult } from "@/lib/adsBc";
import { confirmDialog, toast } from "@/lib/swal";
import { ErrorBox, Loading, useJson } from "./kit";
import { ModeBanner } from "./tabsAds";
import { Modal } from "./adsCreatePage";

const API = "/api/brand/ads/bc";
const BC_KEY = "nl.iklan.bc";
type Meta = { demo: boolean; gate: Gate; bcs: Bc[]; limits: { pairs: number; pixelAccounts: number; chunk: number }; roles: string[] };

async function post(body: unknown): Promise<{ results: PairResult[] }> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j;
}
const q = (o: Record<string, string>) => `${API}?${new URLSearchParams(o).toString()}`;
const has = (hay: string, needle: string) => !needle.trim() || hay.toLowerCase().includes(needle.trim().toLowerCase());

function useRoleLabel() {
  const t = useT();
  return (r: string | null) =>
    !r ? "—" : r === "ADMIN" ? t("Admin") : r === "OPERATOR" ? t("Operator") : r === "ANALYST" ? t("Penganalisis") : r === "STANDARD" ? t("Standard") : r;
}

/* ── Business Center picker (shared) ─────────────────────────────── */

function useBc(meta: Meta | null) {
  const [bcId, setBcId] = useState("");
  useEffect(() => {
    if (!meta?.bcs.length) return;
    const saved = typeof window !== "undefined" ? sessionStorage.getItem(BC_KEY) : null;
    setBcId((cur) => cur || (meta.bcs.some((b) => b.bc_id === saved) ? saved! : meta.bcs[0].bc_id));
  }, [meta]);
  const pick = (id: string) => { setBcId(id); try { sessionStorage.setItem(BC_KEY, id); } catch {} };
  return { bcId, pick, bc: meta?.bcs.find((b) => b.bc_id === bcId) ?? null };
}

function BcShell({ goTab, children }: { goTab: (k: string) => void; children: (meta: Meta, bc: Bc, admin: boolean) => ReactNode }) {
  const t = useT();
  const tx = useText();
  const role = useRoleLabel();
  const res = useJson<Meta>(API);
  const meta = res.data;
  const { bcId, pick, bc } = useBc(meta);
  const [find, setFind] = useState("");
  if (res.loading && !meta) return <Loading />;
  if (res.error && !meta) return <ErrorBox text={res.error} retry={res.reload} />;
  if (!meta) return null;
  const shown = meta.bcs.filter((b) => has(`${b.name} ${b.bc_id}`, find));
  const admin = bc?.role === "ADMIN";
  return (
    <div className="space-y-4">
      <ModeBanner mode={meta.gate.mode} demo={meta.demo} gate={meta.gate} />
      {!meta.bcs.length ? (
        <div className="glass flex flex-col items-center gap-2 rounded-2xl px-4 py-10 text-center">
          <Building2 className="h-8 w-8 text-muted-fg" aria-hidden="true" />
          <p className="text-sm font-semibold text-ink">{t("Tiada Business Center untuk akaun TikTok ini")}</p>
          <p className="max-w-md text-xs text-muted-fg">{t("Akaun TikTok yang disambung perlu menjadi ahli Business Center. Sambung semula dengan akaun yang mengurus BC anda.")}</p>
          <button type="button" className="btn-ghost mt-1" onClick={() => goTab("sambungan")}><Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}</button>
        </div>
      ) : (
        <>
          <div className="glass flex flex-wrap items-end gap-3 rounded-2xl p-3">
            <label className="min-w-0 flex-1 basis-60">
              <span className="mb-1 block text-xs font-semibold text-muted-fg">{t("Business Center")}</span>
              <select className="input min-h-[40px] w-full !py-1.5 text-sm" value={bcId} onChange={(e) => pick(e.target.value)}>
                {shown.map((b) => <option key={b.bc_id} value={b.bc_id}>{b.name || b.bc_id} ({b.bc_id})</option>)}
                {!shown.length && <option value={bcId} disabled>{t("Tiada BC sepadan")}</option>}
              </select>
            </label>
            {meta.bcs.length > 5 && (
              <label className="relative min-w-0 flex-1 basis-48">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
                <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={find} onChange={(e) => setFind(e.target.value)}
                  placeholder={t("Cari nama atau ID BC")} aria-label={t("Cari nama atau ID BC")} />
              </label>
            )}
            {bc && (
              <span className={`chip ${admin ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>
                {t("Peranan anda: {r}", { r: role(bc.role) })}
              </span>
            )}
          </div>
          {!meta.gate.allowed && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <span className="min-w-0 flex-1">{meta.gate.reason ? tx(meta.gate.reason) : t("Dikunci")}</span>
              <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => goTab("sambungan")}><Plug className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka Sambungan")}</button>
            </div>
          )}
          {bc && !admin && (
            <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="note">
              {t("Hanya Admin Business Center ini boleh membuat perubahan — anda boleh melihat sahaja.")}
            </p>
          )}
          {bc && children(meta, bc, admin)}
        </>
      )}
    </div>
  );
}

/* ── Pick-then-run modal (shared) ────────────────────────────────── */

type Item = { id: string; name: string; sub?: string; locked?: string; disabled?: string };
type Job = { advertiser_id: string; user_id?: string | null };

function StatusChip({ r }: { r: PairResult }) {
  const t = useT();
  const role = useRoleLabel();
  const ok = r.status === "success" || r.status === "dry_run";
  if (r.status === "skipped")
    return (
      <>
        <span className="chip bg-slate-100 text-slate-700">{t("Dilangkau")}</span>
        <p className="mt-1 text-muted-fg">{r.note === "bound" ? (r.role ? t("Sudah diikat · {r}", { r: role(r.role) }) : t("Sudah dipautkan")) : t("Tiada akses untuk dinyahikat")}</p>
      </>
    );
  return (
    <>
      <span className={`chip inline-flex items-center gap-1 ${r.status === "success" ? "bg-emerald-100 text-emerald-800" : r.status === "dry_run" ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800"}`}>
        {ok ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : <XCircle className="h-3 w-3" aria-hidden="true" />}
        {r.status === "success" ? t("Berjaya") : r.status === "dry_run" ? t("Mod ujian") : r.status === "blocked" ? t("Disekat") : t("Gagal")}
      </span>
      {r.error && <p className="mt-1 max-w-[280px] text-red-700">{r.error}</p>}
    </>
  );
}

function PickRunModal(p: {
  title: string; sub?: ReactNode; pickLabel: string; items: Item[] | null; error?: string; retry?: () => void;
  /** Most items one run may pick (pairs cap ÷ the other side). */
  max: number; meta: Meta; admin: boolean;
  jobs: (ids: string[]) => Job[];
  /** Optional pre-check before the confirm: drops pairs that already exist (counted as skipped). */
  prepare?: (ids: string[]) => Promise<{ jobs: Job[]; skipped: number }>;
  /** Pairs the current picks would send / skip (shown in the request footer). Default: every pick is sent. */
  count?: (ids: string[]) => { send: number; skipped: number };
  send: (part: Job[]) => Promise<{ results: PairResult[] }>;
  ask: (ids: string[], n: number, skipped: number) => { title: string; text: string; confirmText: string };
  runLabel: string; runIcon: ReactNode; danger?: boolean;
  preview: { path: string; body: unknown };
  nameOf: (r: PairResult) => { a: string; b?: string };
  onDone: () => void; onClose: () => void;
}) {
  const t = useT();
  const tx = useText();
  const [sel, setSel] = useState<string[]>([]);
  const [find, setFind] = useState("");
  const [rows, setRows] = useState<PairResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState("");
  const shown = (p.items ?? []).filter((x) => has(`${x.name} ${x.id} ${x.sub ?? ""}`, find));
  const key = (r: { advertiser_id: string; user_id?: string | null }) => `${r.advertiser_id}|${r.user_id ?? ""}`;
  const can = sel.length > 0 && p.admin && p.meta.gate.allowed && !busy;
  const failed = (rows ?? []).filter((r) => r.status === "failed" || r.status === "blocked");

  async function run(jobs: Job[]) {
    setBusy(true); setErr(""); setDone(0); setTotal(jobs.length);
    const out = new Map<string, PairResult>();
    for (const r of rows ?? []) out.set(key(r), r);
    let n = 0;
    try {
      for (let s = 0; s < jobs.length; s += p.meta.limits.chunk) {
        const part = jobs.slice(s, s + p.meta.limits.chunk);
        const res = await p.send(part);
        for (const r of res.results) out.set(key(r), r);
        n += part.length;
        setDone(n);
        setRows([...out.values()]);
      }
      const all = [...out.values()];
      const ok = all.filter((r) => r.status === "success" || r.status === "dry_run" || r.status === "skipped").length;
      toast(t("{a} daripada {b} berjaya", { a: ok, b: all.length }), ok === all.length ? "success" : "error");
      // Done: clear the picks (a second click would send the same requests again) and refresh the locks.
      setSel([]);
      p.onDone();
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }
  async function start() {
    let jobs = p.jobs(sel), skipped = 0;
    if (p.prepare) {
      setBusy(true); setErr("");
      try { ({ jobs, skipped } = await p.prepare(sel)); } catch (e: any) { setErr(tx(String(e?.message || e))); setBusy(false); return; }
      setBusy(false);
    }
    if (!jobs.length) { toast(t("Semua pasangan yang dipilih sudah diikat — tiada apa dihantar."), "error"); return; }
    const a = p.ask(sel, jobs.length, skipped);
    const live = p.meta.gate.mode === "live" && !p.meta.gate.demo;
    const ok = await confirmDialog({
      title: a.title,
      text: `${a.text} ${live ? t("Perubahan ditulis terus ke Business Center TikTok; setiap pasangan berjaya atau gagal sendiri.") : t("Mod ujian — tiada perubahan dihantar ke TikTok.")}`,
      confirmText: a.confirmText, cancelText: t("Batal"),
    });
    if (!ok) return;
    setRows(null);
    await run(jobs);
  }

  return (
    <Modal title={p.title} sub={p.sub} onClose={() => !busy && p.onClose()} wide footer={
      <>
        {busy && <span className="mr-auto text-xs tabular-nums text-muted-fg" role="status">{t("{a} / {b} diproses", { a: done, b: total })}</span>}
        {!busy && failed.length > 0 && (
          <button type="button" className="btn-ghost" onClick={() => void run(failed.map((r) => ({ advertiser_id: r.advertiser_id, ...(r.user_id ? { user_id: r.user_id } : {}) })))}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" />{t("Cuba semula yang gagal ({n})", { n: failed.length })}
          </button>
        )}
        <button type="button" className="btn-ghost" disabled={busy} onClick={p.onClose}>{t("Tutup")}</button>
        <button type="button" className={`btn ${p.danger ? "!bg-red-600 hover:!bg-red-700" : ""}`} disabled={!can} onClick={() => void start()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : p.runIcon}{p.runLabel}
        </button>
      </>
    }>
      <div className="space-y-3">
        <div>
          <p className="mb-1 text-sm font-semibold text-ink">{p.pickLabel} <span className="font-normal text-muted-fg">({sel.length} / {p.max})</span></p>
          <label className="relative mb-2 block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
            <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("Cari")} aria-label={t("Cari")} />
          </label>
          {p.items === null && !p.error ? <Loading /> : p.error ? <ErrorBox text={p.error} retry={p.retry ?? (() => {})} /> : (
            <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
              {shown.map((x) => {
                const on = sel.includes(x.id);
                const off = !!x.locked || !!x.disabled || (!on && sel.length >= p.max);
                return (
                  <li key={x.id}>
                    <label className={`flex items-center gap-2 px-3 py-2 text-xs ${off && !on ? "opacity-60" : "cursor-pointer hover:bg-slate-50"}`}>
                      <input type="checkbox" checked={on || !!x.locked} disabled={off}
                        onChange={() => setSel((s) => (s.includes(x.id) ? s.filter((y) => y !== x.id) : [...s, x.id]))} />
                      <span className="min-w-0 flex-1">
                        <span className="pv block truncate font-semibold text-ink">{x.name || x.id}</span>
                        {x.sub && <span className="pv block truncate text-muted-fg">{x.sub}</span>}
                      </span>
                      {x.locked && <span className="chip bg-emerald-100 text-emerald-800">{x.locked}</span>}
                      {x.disabled && <span className="chip bg-slate-100 text-slate-700">{x.disabled}</span>}
                    </label>
                  </li>
                );
              })}
              {!shown.length && <li className="px-3 py-3 text-center text-xs text-muted-fg">{t("Tiada padanan.")}</li>}
            </ul>
          )}
        </div>
        <details className="rounded-xl border border-line bg-slate-50 px-3 py-2 text-xs">
          <summary className="cursor-pointer font-semibold text-ink">{t("Permintaan tepat ke TikTok")} <span className="font-normal text-muted-fg">· {(() => {
            const c = p.count ? p.count(sel) : { send: p.jobs(sel).length, skipped: 0 };
            return c.skipped ? t("Permintaan: {n} ({k} dilangkau)", { n: c.send, k: c.skipped }) : t("Permintaan: {n}", { n: c.send });
          })()}</span></summary>
          <p className="mt-2 font-mono text-[11px] text-ink">POST {p.preview.path}</p>
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-white p-2 font-mono text-[11px] text-ink">{JSON.stringify(p.preview.body, null, 2)}</pre>
        </details>
        {err && <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">{err}</p>}
        {rows && rows.length > 0 && (
          <div className="relative overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[520px] text-left text-xs">
              <tbody className="divide-y divide-line">
                {rows.map((r) => {
                  const n = p.nameOf(r);
                  return (
                    <tr key={key(r)} className="align-top">
                      <td className="px-3 py-2"><span className="pv font-semibold text-ink">{n.a}</span>{n.b && <span className="pv block text-muted-fg">{n.b}</span>}</td>
                      <td className="px-3 py-2"><StatusChip r={r} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ── Pengurusan Pixel ─────────────────────────────────────────────── */

export function AssetPixelTab({ goTab }: { goTab: (k: string) => void }) {
  return <BcShell goTab={goTab}>{(meta, bc, admin) => <PixelList key={bc.bc_id} meta={meta} bc={bc} admin={admin} />}</BcShell>;
}

function PixelList({ meta, bc, admin }: { meta: Meta; bc: Bc; admin: boolean }) {
  const t = useT();
  const res = useJson<{ pixels: BcPixel[] }>(q({ view: "pixels", bc_id: bc.bc_id }));
  const [open, setOpen] = useState<BcPixel | null>(null);
  const list = res.data?.pixels ?? [];
  if (res.loading && !res.data) return <Loading />;
  if (res.error) return <ErrorBox text={res.error} retry={res.reload} />;
  return (
    <div className="space-y-2">
      {!list.length ? (
        <div className="glass flex flex-col items-center gap-2 rounded-2xl px-4 py-10 text-center">
          <Building2 className="h-8 w-8 text-muted-fg" aria-hidden="true" />
          <p className="text-sm font-semibold text-ink">{t("Tiada Pixel dalam BC ini")}</p>
        </div>
      ) : (
        <div className="relative overflow-x-auto rounded-2xl border border-line bg-white">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead className="bg-slate-50 text-xs text-muted-fg">
              <tr><th className="px-3 py-2">{t("Nama")}</th><th className="px-3 py-2">{t("Kod Pixel")}</th><th className="px-3 py-2">{t("ID Pixel")}</th><th className="px-3 py-2">{t("Pemilikan")}</th><th className="px-3 py-2"><span className="sr-only">{t("Tindakan")}</span></th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.map((p) => (
                <tr key={p.pixel_id}>
                  <td className="pv px-3 py-2.5 font-semibold text-ink">{p.name || "—"}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{p.code ?? "—"}</td>
                  <td className="px-3 py-2.5 text-xs tabular-nums text-muted-fg">{p.pixel_id}</td>
                  <td className="px-3 py-2.5 text-xs">
                    <span className="flex flex-wrap items-center gap-1">
                      {p.ownership ? <span className={`chip ${p.ownership === "owned" ? "bg-sky-100 text-sky-800" : "bg-violet-100 text-violet-800"}`}>{p.ownership === "owned" ? t("Milik BC ini") : t("Dikongsi")}</span> : !p.unshared && "—"}
                      {p.unshared && <span className="chip bg-amber-100 text-amber-900">{t("belum dikongsi ke akaun iklan")}</span>}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    {/* Admin-read Pixels are listed only (read only): no link / view action. */}
                    {p.code && !p.unshared && (
                      <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setOpen(p)}>
                        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />{admin ? t("Ikat Akaun Iklan") : t("Lihat akaun dipaut")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-fg">{t("Pixel dipaut kepada akaun iklan melalui Kod Pixel. Memaut tidak menjejaskan iklan yang sedang berjalan. Pixel baharu dicipta di TikTok Events Manager.")}</p>
      {open && <PixelBind meta={meta} bc={bc} admin={admin} pixel={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function PixelBind({ meta, bc, admin, pixel, onClose }: { meta: Meta; bc: Bc; admin: boolean; pixel: BcPixel; onClose: () => void }) {
  const t = useT();
  const accs = useJson<{ accounts: BcAccount[] }>(q({ view: "accounts", bc_id: bc.bc_id }));
  const links = useJson<{ advertiser_ids: string[] }>(q({ view: "pixel_links", bc_id: bc.bc_id, code: pixel.code ?? "" }));
  const linked = new Set(links.data?.advertiser_ids ?? []);
  const items: Item[] | null = accs.data && links.data
    ? accs.data.accounts.map((a) => ({ id: a.advertiser_id, name: a.name, sub: a.advertiser_id, locked: linked.has(a.advertiser_id) ? t("Sudah dipaut") : undefined }))
    : null;
  const name = (adv: string) => accs.data?.accounts.find((a) => a.advertiser_id === adv)?.name || adv;
  return (
    <PickRunModal
      title={t("Ikat Akaun Iklan — {p}", { p: pixel.name || pixel.code || "" })}
      sub={<span className="font-mono">{pixel.code}</span>}
      pickLabel={t("Akaun iklan dalam BC ini")} items={items} error={accs.error || links.error} retry={() => { accs.reload(); links.reload(); }}
      max={meta.limits.pixelAccounts} meta={meta} admin={admin}
      jobs={(ids) => ids.map((advertiser_id) => ({ advertiser_id }))}
      send={(part) => post({ op: "pixel_link", bc_id: bc.bc_id, pixel_code: pixel.code, advertiser_ids: part.map((x) => x.advertiser_id) })}
      ask={(ids) => ({
        title: t("Pautkan Pixel kepada {n} akaun iklan?", { n: ids.length }),
        text: t("{n} permintaan ke TikTok (satu bagi setiap akaun iklan).", { n: ids.length }),
        confirmText: t("Ikat Akaun Iklan"),
      })}
      runLabel={t("Ikat Akaun Iklan")} runIcon={<Link2 className="h-4 w-4" aria-hidden="true" />}
      preview={{ path: "/bc/pixel/link/update/", body: { bc_id: bc.bc_id, pixel_code: pixel.code, advertiser_ids: ["<akaun iklan>"], relation_status: "LINK" } }}
      nameOf={(r) => ({ a: name(r.advertiser_id), b: r.advertiser_id })}
      onDone={links.reload} onClose={onClose}
    />
  );
}

/* ── Ikatan Akaun Iklan ───────────────────────────────────────────── */

export function AssetBindingTab({ goTab }: { goTab: (k: string) => void }) {
  return <BcShell goTab={goTab}>{(meta, bc, admin) => <Binding key={bc.bc_id} meta={meta} bc={bc} admin={admin} />}</BcShell>;
}

type Dialog =
  | { kind: "bind_accounts"; advs: string[] }      // accounts chosen → pick members
  | { kind: "unbind_account"; adv: string }         // one account → pick members to remove
  | { kind: "bind_member"; user: BcMember }         // one member → pick accounts
  | { kind: "unbind_member"; user: BcMember };      // one member → pick accounts to remove

function Binding({ meta, bc, admin }: { meta: Meta; bc: Bc; admin: boolean }) {
  const t = useT();
  const role = useRoleLabel();
  const [tab, setTab] = useState<"account" | "user" | "tt">("account");
  const [bindRole, setBindRole] = useState("ADMIN");
  const [find, setFind] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [dlg, setDlg] = useState<Dialog | null>(null);
  const accs = useJson<{ accounts: BcAccount[] }>(q({ view: "accounts", bc_id: bc.bc_id }));
  // Only a BC Admin may list members (TikTok refuses others), so a Standard user never asks.
  const mems = useJson<{ members: BcMember[] }>(admin ? q({ view: "members", bc_id: bc.bc_id }) : null);
  const accounts = accs.data?.accounts ?? [];
  const members = mems.data?.members ?? [];
  const accName = (adv: string) => accounts.find((a) => a.advertiser_id === adv)?.name || adv;
  const memName = (u: string) => { const m = members.find((x) => x.user_id === u); return m?.name || m?.email || u; };
  const shownAccs = accounts.filter((a) => has(`${a.name} ${a.advertiser_id}`, find));
  const shownMems = members.filter((m) => has(`${m.name} ${m.email ?? ""}`, find));
  const memStatus = (s: string | null) => s === "BOUND" ? t("Aktif") : s === "PENDING" ? t("Menunggu") : s === "REJECTED" ? t("Ditolak") : s ?? "—";
  const canWrite = admin && meta.gate.allowed;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex flex-1 gap-1 border-b border-line">
          {([["account", "Ikut Akaun"], ["user", "Ikut Pengguna"], ["tt", "Akaun TikTok"]] as const).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setFind(""); }}
              className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors sm:px-4 ${tab === k ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
              {t(label)}
            </button>
          ))}
        </div>
        {tab !== "tt" && <label className="flex items-center gap-2 text-xs font-semibold text-muted-fg">
          {t("Peranan untuk ikatan")}
          <select className="input min-h-[36px] !py-1 text-sm" value={bindRole} onChange={(e) => setBindRole(e.target.value)}>
            {meta.roles.map((r) => <option key={r} value={r}>{role(r)}</option>)}
          </select>
        </label>}
      </div>
      {tab === "tt" ? <TtAccounts meta={meta} bc={bc} admin={admin} /> : <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
          <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={find} onChange={(e) => setFind(e.target.value)}
            placeholder={tab === "account" ? t("Cari nama atau ID akaun iklan") : t("Cari nama atau e-mel")}
            aria-label={tab === "account" ? t("Cari nama atau ID akaun iklan") : t("Cari nama atau e-mel")} />
        </label>
        {tab === "account" && (
          <button type="button" className="btn" disabled={!sel.length || !canWrite} onClick={() => setDlg({ kind: "bind_accounts", advs: sel })}>
            <UserPlus className="h-4 w-4" aria-hidden="true" />{t("Ikat akaun dipilih ({n})", { n: sel.length })}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-fg">{t("Satu peranan bagi setiap ikatan. Untuk menukar peranan, nyahikat dahulu kemudian ikat semula. Hanya ahli berstatus Aktif boleh diberi akaun iklan.")}</p>

      {tab === "account" ? (
        accs.loading && !accs.data ? <Loading /> : accs.error ? <ErrorBox text={accs.error} retry={accs.reload} /> : (
          <div className="relative overflow-x-auto rounded-2xl border border-line bg-white">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="bg-slate-50 text-xs text-muted-fg">
                <tr>
                  <th className="w-10 px-3 py-2">
                    <input type="checkbox" aria-label={t("Pilih semua")} disabled={!canWrite || !shownAccs.length}
                      checked={!!shownAccs.length && shownAccs.every((a) => sel.includes(a.advertiser_id))}
                      onChange={(e) => setSel(e.target.checked ? [...new Set([...sel, ...shownAccs.map((a) => a.advertiser_id)])] : sel.filter((x) => !shownAccs.some((a) => a.advertiser_id === x)))} />
                  </th>
                  <th className="px-3 py-2">{t("ID Akaun")}</th><th className="px-3 py-2">{t("Nama Akaun")}</th><th className="px-3 py-2">{t("Peranan")}</th>
                  <th className="px-3 py-2"><span className="sr-only">{t("Tindakan")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shownAccs.map((a) => (
                  <tr key={a.advertiser_id}>
                    <td className="px-3 py-2.5">
                      <input type="checkbox" disabled={!canWrite} aria-label={a.name || a.advertiser_id} checked={sel.includes(a.advertiser_id)}
                        onChange={() => setSel((s) => (s.includes(a.advertiser_id) ? s.filter((x) => x !== a.advertiser_id) : [...s, a.advertiser_id]))} />
                    </td>
                    <td className="px-3 py-2.5 text-xs tabular-nums text-muted-fg">{a.advertiser_id}</td>
                    <td className="pv px-3 py-2.5 font-semibold text-ink">{a.name || "—"}</td>
                    <td className="px-3 py-2.5 text-xs">{role(a.role)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      <button type="button" className="btn-ghost !py-1 text-xs" disabled={!canWrite} onClick={() => setDlg({ kind: "bind_accounts", advs: [a.advertiser_id] })}>
                        <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />{t("Ikat")}
                      </button>
                      <button type="button" className="btn-ghost !py-1 text-xs" disabled={!canWrite} onClick={() => setDlg({ kind: "unbind_account", adv: a.advertiser_id })}>
                        <Unlink className="h-3.5 w-3.5" aria-hidden="true" />{t("Nyahikat")}
                      </button>
                    </td>
                  </tr>
                ))}
                {!shownAccs.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-xs text-muted-fg">{find ? t("Tiada padanan.") : t("Tiada akaun iklan dalam BC ini.")}</td></tr>}
              </tbody>
            </table>
          </div>
        )
      ) : !admin ? (
        <p className="glass rounded-2xl px-4 py-8 text-center text-sm text-muted-fg">{t("Senarai ahli hanya untuk Admin Business Center.")}</p>
      ) : mems.loading && !mems.data ? <Loading /> : mems.error ? <ErrorBox text={mems.error} retry={mems.reload} /> : (
        <div className="relative overflow-x-auto rounded-2xl border border-line bg-white">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-slate-50 text-xs text-muted-fg">
              <tr><th className="px-3 py-2">{t("Nama pengguna")}</th><th className="px-3 py-2">{t("E-mel")}</th><th className="px-3 py-2">{t("Peranan")}</th><th className="px-3 py-2">{t("Status")}</th><th className="px-3 py-2"><span className="sr-only">{t("Tindakan")}</span></th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shownMems.map((m) => (
                <tr key={m.user_id}>
                  <td className="pv px-3 py-2.5 font-semibold text-ink">{m.name || "—"}</td>
                  <td className="pv px-3 py-2.5 text-xs text-muted-fg">{m.email ?? "—"}</td>
                  <td className="px-3 py-2.5 text-xs">{role(m.role)}</td>
                  <td className="px-3 py-2.5 text-xs">
                    <span className={`chip ${m.status === "BOUND" ? "bg-emerald-100 text-emerald-800" : m.status === "PENDING" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>{memStatus(m.status)}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right">
                    <button type="button" className="btn-ghost !py-1 text-xs" disabled={!canWrite || m.status !== "BOUND"}
                      title={m.status !== "BOUND" ? t("Hanya ahli berstatus Aktif boleh diberi akaun iklan.") : undefined}
                      onClick={() => setDlg({ kind: "bind_member", user: m })}>
                      <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />{t("Ikat")}
                    </button>
                    <button type="button" className="btn-ghost !py-1 text-xs" disabled={!canWrite || m.status !== "BOUND"} onClick={() => setDlg({ kind: "unbind_member", user: m })}>
                      <Unlink className="h-3.5 w-3.5" aria-hidden="true" />{t("Nyahikat")}
                    </button>
                  </td>
                </tr>
              ))}
              {!shownMems.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-xs text-muted-fg">{find ? t("Tiada padanan.") : t("Tiada ahli dalam BC ini.")}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      </>}

      {dlg && (
        <BindDialog dlg={dlg} meta={meta} bc={bc} admin={admin} role={bindRole} accounts={accounts} members={members}
          accName={accName} memName={memName}
          onDone={() => { setSel([]); accs.reload(); if (admin) mems.reload(); }} onClose={() => setDlg(null)} />
      )}
    </div>
  );
}

function BindDialog({ dlg, meta, bc, admin, role, accounts, members, accName, memName, onDone, onClose }: {
  dlg: Dialog; meta: Meta; bc: Bc; admin: boolean; role: string; accounts: BcAccount[]; members: BcMember[];
  accName: (a: string) => string; memName: (u: string) => string; onDone: () => void; onClose: () => void;
}) {
  const t = useT();
  const roleLabel = useRoleLabel();
  const P = meta.limits.pairs;
  // Who already has this account / which accounts this member already has (for unbind lists and "already bound" locks).
  const one = dlg.kind === "unbind_account" ? dlg.adv : dlg.kind === "bind_accounts" && dlg.advs.length === 1 ? dlg.advs[0] : "";
  const accMembers = useJson<{ members: BcMember[] }>(one && admin ? q({ view: "account_members", bc_id: bc.bc_id, advertiser_id: one }) : null);
  const userId = dlg.kind === "bind_member" || dlg.kind === "unbind_member" ? dlg.user.user_id : "";
  const memAccs = useJson<{ accounts: BcAccount[] }>(userId ? q({ view: "member_accounts", bc_id: bc.bc_id, user_id: userId }) : null);
  const statusLabel = (s: string | null) => s === "PENDING" ? t("Menunggu") : s === "REJECTED" ? t("Ditolak") : s ?? "—";
  const send = (op: "bind" | "unbind") => (part: Job[]) => post({ op, bc_id: bc.bc_id, pairs: part, role: op === "bind" ? role : undefined });
  const nameOf = (r: PairResult) => ({ a: accName(r.advertiser_id), b: r.user_id ? memName(r.user_id) : undefined });
  const done = () => { onDone(); if (one && admin) accMembers.reload(); if (userId) memAccs.reload(); };
  const common = { meta, admin, nameOf, onDone: done, onClose };
  const skipNote = (k: number) => (k ? ` ${t("{n} pasangan sudah diikat — dilangkau.", { n: k })}` : "");
  // Several accounts: the pairs already bound (re-checked before sending), so the footer counts only what is sent.
  const bound = useJson<{ pairs: { advertiser_id: string; user_id: string }[] }>(
    dlg.kind === "bind_accounts" && dlg.advs.length > 1 && admin ? q({ view: "bound", bc_id: bc.bc_id, advertiser_ids: dlg.advs.join(",") }) : null);
  const boundSet = useMemo(() => new Set((bound.data?.pairs ?? []).map((x) => `${x.advertiser_id}|${x.user_id}`)), [bound.data]);

  const items = useMemo((): Item[] | null => {
    switch (dlg.kind) {
      case "bind_accounts": {
        if (one && accMembers.loading && !accMembers.data) return null;
        const has = new Map((accMembers.data?.members ?? []).map((m) => [m.user_id, m.role]));
        return members.map((m) => ({
          id: m.user_id, name: m.name || m.email || m.user_id, sub: m.email ?? undefined,
          locked: has.has(m.user_id) ? t("Sudah diikat · {r}", { r: roleLabel(has.get(m.user_id) ?? null) }) : undefined,
          disabled: m.status !== "BOUND" ? statusLabel(m.status) : undefined,
        }));
      }
      case "unbind_account":
        return accMembers.data ? accMembers.data.members.map((m) => ({ id: m.user_id, name: m.name || m.email || m.user_id, sub: roleLabel(m.role) })) : null;
      case "bind_member": {
        if (!memAccs.data) return null;
        const has = new Map(memAccs.data.accounts.map((a) => [a.advertiser_id, a.role]));
        return accounts.map((a) => ({
          id: a.advertiser_id, name: a.name || a.advertiser_id, sub: a.advertiser_id,
          locked: has.has(a.advertiser_id) ? t("Sudah diikat · {r}", { r: roleLabel(has.get(a.advertiser_id) ?? null) }) : undefined,
        }));
      }
      case "unbind_member":
        return memAccs.data ? memAccs.data.accounts.map((a) => ({ id: a.advertiser_id, name: a.name || a.advertiser_id, sub: `${a.advertiser_id} · ${roleLabel(a.role)}` })) : null;
    }
  }, [dlg, one, accMembers.data, accMembers.loading, memAccs.data, members, accounts]); // eslint-disable-line react-hooks/exhaustive-deps

  const bindPreview = (adv: string, user: string) => ({ path: "/bc/asset/assign/", body: { bc_id: bc.bc_id, user_id: user, asset_type: "ADVERTISER", asset_id: adv, advertiser_role: role } });
  const unbindPreview = (adv: string, user: string) => ({ path: "/bc/asset/unassign/", body: { bc_id: bc.bc_id, user_id: user, asset_type: "ADVERTISER", asset_id: adv } });

  if (dlg.kind === "bind_accounts") {
    const n = dlg.advs.length;
    return (
      <PickRunModal {...common}
        title={n === 1 ? t("Ikat ahli kepada {a}", { a: accName(dlg.advs[0]) }) : t("Ikat ahli kepada {n} akaun iklan", { n })}
        sub={t("Peranan: {r}", { r: roleLabel(role) })}
        pickLabel={t("Ahli Business Center")} items={items} error={accMembers.error} retry={accMembers.reload}
        max={Math.max(1, Math.floor(P / n))}
        jobs={(ids) => dlg.advs.flatMap((advertiser_id) => ids.map((user_id) => ({ advertiser_id, user_id })))}
        count={(ids) => {
          const all = dlg.advs.flatMap((advertiser_id) => ids.map((user_id) => `${advertiser_id}|${user_id}`));
          const send = all.filter((k) => !boundSet.has(k)).length;
          return { send, skipped: all.length - send };
        }}
        prepare={async (ids) => {
          const all = dlg.advs.flatMap((advertiser_id) => ids.map((user_id) => ({ advertiser_id, user_id })));
          const r = await fetch(q({ view: "bound", bc_id: bc.bc_id, advertiser_ids: dlg.advs.join(",") }));
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
          const had = new Set((j.pairs as { advertiser_id: string; user_id: string }[]).map((x) => `${x.advertiser_id}|${x.user_id}`));
          const jobs = all.filter((x) => !had.has(`${x.advertiser_id}|${x.user_id}`));
          return { jobs, skipped: all.length - jobs.length };
        }}
        send={send("bind")}
        ask={(ids, jn, skipped) => ({
          title: t("Ikat {m} ahli kepada {a} akaun iklan sebagai {r}?", { m: ids.length, a: n, r: roleLabel(role) }),
          text: t("{n} pasangan (akaun × ahli), satu permintaan setiap pasangan.", { n: jn }) + skipNote(skipped),
          confirmText: t("Ikat"),
        })}
        runLabel={t("Ikat")} runIcon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
        preview={bindPreview(dlg.advs[0], "<ahli>")}
      />
    );
  }
  if (dlg.kind === "unbind_account") {
    return (
      <PickRunModal {...common}
        title={t("Nyahikat ahli daripada {a}", { a: accName(dlg.adv) })} sub={dlg.adv}
        pickLabel={t("Ahli yang ada akses")} items={admin ? items : []} error={accMembers.error} retry={accMembers.reload}
        max={P}
        jobs={(ids) => ids.map((user_id) => ({ advertiser_id: dlg.adv, user_id }))}
        send={send("unbind")}
        ask={(ids) => ({
          title: t("Nyahikat {n} ahli daripada akaun iklan ini?", { n: ids.length }),
          text: t("Ahli ini tidak lagi boleh mengakses akaun iklan ini."),
          confirmText: t("Nyahikat"),
        })}
        runLabel={t("Nyahikat")} runIcon={<Unlink className="h-4 w-4" aria-hidden="true" />} danger
        preview={unbindPreview(dlg.adv, "<ahli>")}
      />
    );
  }
  const u = dlg.user;
  if (dlg.kind === "bind_member") {
    return (
      <PickRunModal {...common}
        title={t("Ikat akaun iklan kepada {u}", { u: u.name || u.email || u.user_id })} sub={t("Peranan: {r}", { r: roleLabel(role) })}
        pickLabel={t("Akaun iklan dalam BC ini")} items={items} error={memAccs.error} retry={memAccs.reload}
        max={P}
        jobs={(ids) => ids.map((advertiser_id) => ({ advertiser_id, user_id: u.user_id }))}
        send={send("bind")}
        ask={(ids) => ({
          title: t("Ikat {a} akaun iklan kepada {u} sebagai {r}?", { a: ids.length, u: u.name || u.email || u.user_id, r: roleLabel(role) }),
          text: t("{n} pasangan (akaun × ahli), satu permintaan setiap pasangan.", { n: ids.length }),
          confirmText: t("Ikat"),
        })}
        runLabel={t("Ikat")} runIcon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
        preview={bindPreview("<akaun iklan>", u.user_id)}
      />
    );
  }
  return (
    <PickRunModal {...common}
      title={t("Nyahikat akaun iklan daripada {u}", { u: u.name || u.email || u.user_id })}
      pickLabel={t("Akaun iklan yang diikat")} items={items} error={memAccs.error} retry={memAccs.reload}
      max={P}
      jobs={(ids) => ids.map((advertiser_id) => ({ advertiser_id, user_id: u.user_id }))}
      send={send("unbind")}
      ask={(ids) => ({
        title: t("Nyahikat {n} akaun iklan daripada {u}?", { n: ids.length, u: u.name || u.email || u.user_id }),
        text: t("Ahli ini tidak lagi boleh mengakses akaun iklan yang dipilih."),
        confirmText: t("Nyahikat"),
      })}
      runLabel={t("Nyahikat")} runIcon={<Unlink className="h-4 w-4" aria-hidden="true" />} danger
      preview={unbindPreview("<akaun iklan>", u.user_id)}
    />
  );
}

/* ── Akaun TikTok: QR request + TikTok account ↔ ad account links ─────────────────── */

type TtGate = { allowed: boolean; reason: string | null };
type TtResp = { accounts: BcTtAccount[]; gates: { qr: TtGate; link: TtGate; unlink: TtGate } };

function qrSrc(url: string): string {
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  return qr.createDataURL(6, 4);
}

function TtQrPanel({ bc, admin, gate }: { bc: Bc; admin: boolean; gate: TtGate | undefined }) {
  const t = useT();
  const tx = useText();
  const [adsOnly, setAdsOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [out, setOut] = useState<{ url: string | null; mode: string; adsOnly: boolean } | null>(null);
  const can = admin && !!gate?.allowed && !busy;

  async function make() {
    setBusy(true); setErr(""); setOut(null);
    try {
      const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "creator_qr", bc_id: bc.bc_id, ads_only: adsOnly }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      if (j.status === "failed" || j.status === "blocked") throw new Error(j.error || t("Gagal"));
      setOut({ url: j.url ?? null, mode: j.demo ? "dry_run" : j.mode, adsOnly });
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
    toast(t("Disalin ke clipboard"));
  };
  const src = out?.url ? qrSrc(out.url) : null;

  return (
    <div className="glass space-y-3 rounded-2xl p-4">
      <div className="flex flex-wrap items-start gap-3">
        <QrCode className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-64">
          <p className="font-bold text-ink">{t("Minta akses akaun TikTok creator (kod QR)")}</p>
          <p className="mt-0.5 text-xs text-muted-fg">
            {t("Jana kod QR dan hantar kepada pemilik akaun TikTok (creator, affiliate atau akaun brand). Bila mereka imbas dan benarkan, Business Center ini boleh guna post sedia ada mereka (Spark Ads) dan tolak video baharu ke akaun itu. Tiada apa berubah sehingga pemilik akaun benarkan dalam app TikTok.")}
          </p>
        </div>
      </div>
      <label className="flex items-start gap-2 text-xs text-ink">
        <input type="checkbox" className="mt-0.5" checked={adsOnly} onChange={(e) => setAdsOnly(e.target.checked)} />
        <span>
          <b>{t("Tunjuk sebagai iklan sahaja")}</b>
          <span className="block text-muted-fg">{t("Video yang ditolak melalui Spark Ads hanya keluar sebagai iklan dan tidak dipaparkan di profil. Biarkan tidak bertanda jika anda mahu video itu turut dapat tontonan organik dan follower.")}</span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" disabled={!can} onClick={() => void make()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <QrCode className="h-4 w-4" aria-hidden="true" />}{t("Jana kod QR")}
        </button>
        {!admin && <span className="text-xs text-muted-fg">{t("Hanya Admin Business Center boleh menjana kod QR.")}</span>}
        {admin && gate && !gate.allowed && <span className="text-xs text-amber-900">{gate.reason ? tx(gate.reason) : t("Dikunci")}</span>}
      </div>
      {err && <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">{err}</p>}
      {out && !out.url && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">{t("Mod ujian — tiada pautan dijana dan tiada apa dihantar ke TikTok.")}</p>
      )}
      {out?.url && src && (
        <div className="flex flex-wrap items-start gap-4 rounded-xl border border-emerald-300 bg-emerald-50 p-3">
          <img src={src} alt={t("Kod QR kebenaran akaun TikTok")} width={220} height={220} className="h-[220px] w-[220px] rounded-lg bg-white p-1" />
          <div className="min-w-0 flex-1 basis-64 space-y-2 text-xs text-emerald-950">
            <p className="font-extrabold">{out.adsOnly ? t("Kod QR sedia (iklan sahaja)") : t("Kod QR sedia")}</p>
            <ol className="list-decimal space-y-0.5 pl-4">
              <li>{t("Hantar kod QR ini (atau pautan di bawah) kepada pemilik akaun TikTok.")}</li>
              <li>{t("Pemilik log masuk ke akaun TikTok itu dalam app TikTok, buka Profil → ☰ → Kod QR saya, kemudian tekan ikon imbas dan imbas kod ini.")}</li>
              <li>{t("Tandakan \"Post sedia ada\" dan \"Terbit dan urus video baharu\", kemudian tekan Benarkan.")}</li>
              <li>{t("Akaun itu muncul dalam senarai di bawah. Tekan Muat semula, kemudian Paut ke akaun iklan.")}</li>
            </ol>
            <p className="break-all rounded-lg bg-white px-2 py-1 font-mono text-[11px] text-ink">{out.url}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => void copy(out.url!)}><Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin pautan")}</button>
              <a className="btn-ghost !py-1 text-xs" href={src} download={`qr-${bc.bc_id}.gif`}><Download className="h-3.5 w-3.5" aria-hidden="true" />{t("Muat turun QR")}</a>
            </div>
            <p className="text-muted-fg">{t("Satu kod boleh diimbas oleh mana-mana akaun TikTok. Akses kekal sehingga pemilik akaun atau Admin BC membatalkannya.")}</p>
          </div>
        </div>
      )}
    </div>
  );
}

function TtLinked({ bc, tt }: { bc: Bc; tt: BcTtAccount }) {
  const t = useT();
  const res = useJson<{ accounts: { advertiser_id: string; name: string }[] }>(q({ view: "tt_advertisers", bc_id: bc.bc_id, asset_id: tt.asset_id, asset_type: tt.type }));
  if (res.loading && !res.data) return <Loading />;
  if (res.error) return <ErrorBox text={res.error} retry={res.reload} />;
  const list = res.data?.accounts ?? [];
  if (!list.length) return <p className="text-xs text-muted-fg">{t("Belum dipautkan ke mana-mana akaun iklan dalam BC ini.")}</p>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {list.map((a) => <li key={a.advertiser_id} className="pv chip bg-slate-100 text-slate-800">{a.name || a.advertiser_id} <span className="text-muted-fg">· {a.advertiser_id}</span></li>)}
    </ul>
  );
}

function TtLinkDialog({ op, tt, meta, bc, admin, gate, onDone, onClose }: {
  op: "link" | "unlink"; tt: BcTtAccount; meta: Meta; bc: Bc; admin: boolean; gate: TtGate; onDone: () => void; onClose: () => void;
}) {
  const t = useT();
  const accs = useJson<{ accounts: BcAccount[] }>(q({ view: "accounts", bc_id: bc.bc_id }));
  const linked = useJson<{ accounts: { advertiser_id: string; name: string }[] }>(q({ view: "tt_advertisers", bc_id: bc.bc_id, asset_id: tt.asset_id, asset_type: tt.type }));
  const ids = new Set((linked.data?.accounts ?? []).map((a) => a.advertiser_id));
  const accName = (adv: string) => accs.data?.accounts.find((a) => a.advertiser_id === adv)?.name || adv;
  const items: Item[] | null = accs.data && linked.data
    ? accs.data.accounts.map((a) => ({
        id: a.advertiser_id, name: a.name || a.advertiser_id, sub: a.advertiser_id,
        ...(op === "link" && ids.has(a.advertiser_id) ? { locked: t("Sudah dipautkan") } : {}),
        ...(op === "unlink" && !ids.has(a.advertiser_id) ? { disabled: t("Tidak dipautkan") } : {}),
      }))
    : null;
  const m: Meta = { ...meta, gate: { ...meta.gate, allowed: gate.allowed, reason: gate.reason } };
  const path = op === "link" ? "/bc/asset/advertiser/assign/" : "/bc/asset/advertiser/unassign/";
  return (
    <PickRunModal
      title={op === "link" ? t("Paut akaun TikTok ke akaun iklan") : t("Nyahpaut akaun TikTok dari akaun iklan")}
      sub={<span className="pv">{tt.name}</span>}
      pickLabel={t("Akaun iklan")} items={items} error={accs.error || linked.error || undefined} retry={() => { accs.reload(); linked.reload(); }}
      max={meta.limits.pairs} meta={m} admin={admin}
      jobs={(sel) => sel.map((id) => ({ advertiser_id: id }))}
      send={(part) => post({ op: op === "link" ? "tt_link" : "tt_unlink", bc_id: bc.bc_id, asset_id: tt.asset_id, asset_type: tt.type, advertiser_ids: part.map((x) => x.advertiser_id) })}
      ask={(_sel, n) => op === "link"
        ? { title: t("Paut ke {n} akaun iklan?", { n }), text: t("Ahli BC yang ada akses ke akaun iklan itu boleh guna akaun TikTok ini untuk iklan (Spark Ads)."), confirmText: t("Paut") }
        : { title: t("Nyahpaut dari {n} akaun iklan?", { n }), text: t("Akaun iklan itu tidak lagi boleh guna akaun TikTok ini untuk iklan baharu."), confirmText: t("Nyahpaut") }}
      runLabel={op === "link" ? t("Paut") : t("Nyahpaut")} runIcon={op === "link" ? <Link2 className="h-4 w-4" aria-hidden="true" /> : <Unlink className="h-4 w-4" aria-hidden="true" />}
      danger={op === "unlink"}
      preview={{ path, body: { bc_id: bc.bc_id, advertiser_id: "<akaun iklan>", asset_id: tt.asset_id, asset_type: tt.type } }}
      nameOf={(r) => ({ a: accName(r.advertiser_id), b: r.advertiser_id })}
      onDone={() => { linked.reload(); onDone(); }} onClose={onClose}
    />
  );
}

function TtAccounts({ meta, bc, admin }: { meta: Meta; bc: Bc; admin: boolean }) {
  const t = useT();
  const res = useJson<TtResp>(q({ view: "tt_accounts", bc_id: bc.bc_id }));
  const [find, setFind] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [dlg, setDlg] = useState<{ op: "link" | "unlink"; tt: BcTtAccount } | null>(null);
  const [seen, setSeen] = useState(0);
  const list = (res.data?.accounts ?? []).filter((a) => has(`${a.name} ${a.asset_id}`, find));
  const gates = res.data?.gates;
  const typeLabel = (x: BcTtAccount["type"]) => (x === "MANAGED_BUSINESS_ACCOUNT" ? t("Akaun Business (diurus)") : t("Akaun TikTok"));
  return (
    <div className="space-y-3">
      <TtQrPanel bc={bc} admin={admin} gate={gates?.qr} />
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
          <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={find} onChange={(e) => setFind(e.target.value)}
            placeholder={t("Cari akaun TikTok")} aria-label={t("Cari akaun TikTok")} />
        </label>
        <button type="button" className="btn-ghost" disabled={res.loading} onClick={() => { res.reload(); setSeen((n) => n + 1); }}>
          {res.loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
        </button>
      </div>
      <p className="text-xs text-muted-fg">{t("Akaun TikTok yang sudah membenarkan Business Center ini. Paut ke akaun iklan supaya ahli yang ada akses ke akaun iklan itu boleh guna akaun TikTok ini untuk Spark Ads.")}</p>
      {res.loading && !res.data ? <Loading /> : res.error ? <ErrorBox text={res.error} retry={res.reload} /> : (
        <div className="relative overflow-x-auto rounded-2xl border border-line bg-white">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-slate-50 text-xs text-muted-fg">
              <tr><th className="px-3 py-2">{t("Akaun TikTok")}</th><th className="px-3 py-2">{t("Jenis")}</th><th className="px-3 py-2">{t("Akaun iklan dipautkan")}</th><th className="px-3 py-2"><span className="sr-only">{t("Tindakan")}</span></th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.map((a) => (
                <tr key={`${a.type}:${a.asset_id}`} className="align-top">
                  <td className="px-3 py-2.5"><span className="pv font-semibold text-ink">{a.name}</span><span className="block text-xs tabular-nums text-muted-fg">{a.asset_id}</span></td>
                  <td className="px-3 py-2.5 text-xs">{typeLabel(a.type)}</td>
                  <td className="px-3 py-2.5">
                    {open === a.asset_id ? <TtLinked key={seen} bc={bc} tt={a} /> : (
                      <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => setOpen(a.asset_id)}>{t("Lihat")}</button>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right">
                    <button type="button" className="btn-ghost !py-1 text-xs" disabled={!admin || !gates?.link.allowed} title={gates && !gates.link.allowed && gates.link.reason ? gates.link.reason : undefined}
                      onClick={() => setDlg({ op: "link", tt: a })}>
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Paut ke akaun iklan")}
                    </button>
                    <button type="button" className="btn-ghost !py-1 text-xs" disabled={!admin || !gates?.unlink.allowed} title={gates && !gates.unlink.allowed && gates.unlink.reason ? gates.unlink.reason : undefined}
                      onClick={() => setDlg({ op: "unlink", tt: a })}>
                      <Unlink className="h-3.5 w-3.5" aria-hidden="true" />{t("Nyahpaut")}
                    </button>
                  </td>
                </tr>
              ))}
              {!list.length && (
                <tr><td colSpan={4} className="px-3 py-6 text-center text-xs text-muted-fg">
                  {find ? t("Tiada padanan.") : t("Belum ada akaun TikTok dalam BC ini. Jana kod QR di atas dan minta pemilik akaun mengimbasnya.")}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {dlg && gates && (
        <TtLinkDialog op={dlg.op} tt={dlg.tt} meta={meta} bc={bc} admin={admin} gate={dlg.op === "link" ? gates.link : gates.unlink}
          onDone={() => { setOpen(dlg.tt.asset_id); setSeen((n) => n + 1); }} onClose={() => setDlg(null)} />
      )}
    </div>
  );
}
