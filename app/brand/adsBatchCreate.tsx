"use client";

/**
 * IKLAN → Ads → Batch Cipta (key ads-batch): steps 5 (Akaun) and 6 (Sahkan) of the Create Ad wizard in batch mode.
 * Steps 1–4 are Cipta Iklan's (adsCreatePage, batch prop). The first account is the primary — the form was built on
 * it; more accounts in the same currency get 1–10 copies each. Identities / pixels / pages / apps / audiences are
 * matched by name per account (server: lib/adsBatchCreate.ts); anything not found is "Pilih" or the account removed.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, ChevronDown, ChevronLeft, Copy, Link2, Loader2, Minus, Plus, Save, Search, Upload, UserPlus, Users, X, XCircle } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { TFn } from "@/lib/i18n";
import type { Gate } from "@/lib/adsWrite";
import { CONVERSION_EVENTS, LIMITS, NAME_MAX, PIXEL_NO_EVENTS, creativeKeys, pixelEvents, goalOptions, shareItems, type IdentityMode, type WizValue } from "@/lib/adsWizardSpec";
import type { BatchAlt, BatchAsset, BatchDistribute, BatchMatch, BatchOv } from "@/lib/adsBatchCreate";
import { ModeBanner } from "./tabsAds";
import { AccessNote, commitText, useGateText, type AccessInfo } from "./adsAccessUi";
import { JobDrawer, acctLabel, type ScopeAccount } from "./iklan";
import { Card, VideoPicker } from "./adsCreatePage";

const API = "/api/brand/ads/batch-create";
export const BATCH_MAX = { accounts: 10, copies: 10, total: 100 };

/** A copy's changes as typed (numbers stay text until the server reads them). */
export type CopyDraft = { name?: string; budget?: string | number; bid_price?: string | number; event?: string; landing_url?: string; items?: string[] };
export type BatchOvDraft = Omit<BatchOv, "copy"> & { copy?: CopyDraft[] };
export type BatchSel = { picked: string[]; copies: Record<string, number>; ov: Record<string, BatchOvDraft>; distribute: BatchDistribute };
export type BatchMatchState = { key: string; loading: boolean; error: string; accounts: BatchMatch[] };
export const emptySel = (primary: string): BatchSel => ({ picked: primary ? [primary] : [], copies: primary ? { [primary]: 1 } : {}, ov: {}, distribute: false });

export type Req = { step: string; name: string; path: string; body: unknown; note: string | null };
type CopyRow = {
  copy: number; advertiser_id: string; advertiser_name: string; name: string; adgroup: string; identity: string;
  posts: number; videos: number; carousels: number; locations: string[]; budget: number | null; requests: Req[];
};
type AssetRow = {
  advertiser_id: string; advertiser_name: string; kind: BatchAsset["kind"]; name: string; library: boolean; bc: string | null;
  reqs: { name: string; path: string; body: unknown }[];
};
type Preview = { gate: Gate; access: AccessInfo; warnings: string[]; currency: string; copies: CopyRow[]; assets: AssetRow[]; items: number };
type Item = { seq: number; advertiser_id: string; object_type: string; object_id: string | null; object_name: string | null; status: string; error: string | null; result: any; copy: number | null };
type Done = { job_id: number; reused: boolean; items: Item[]; mode?: string; demo?: boolean };

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : `HTTP ${r.status}`);
  return j as T;
}
const accountsBody = (sel: BatchSel) => sel.picked.map((a) => ({ advertiser_id: a, copies: sel.copies[a] ?? 1, ov: sel.ov[a] ?? {} }));
const totalCopies = (sel: BatchSel) => sel.picked.reduce((n, a) => n + (sel.copies[a] ?? 1), 0);
/** The Spark fallback an account really uses (same rule as lib/adsBatchCreate.ts altFor): posts can't follow it, an offered identity, a video. */
export function altOn(m: BatchMatch | undefined, ov: BatchOvDraft | undefined): BatchAlt | null {
  const a = ov?.alt;
  if (!m || m.identity.status !== "missing" || !a) return null;
  return m.identity.alt.some((o) => o.id === a.identity_id && o.type === a.identity_type) && a.videos.length ? a : null;
}
/** The creatives a copy in this account picks from (the fallback: the form's videos + this account's own videos). */
const creativesFor = (v: WizValue, alt: BatchAlt | null) =>
  creativeKeys(alt ? { posts: [], auth_items: [], videos: [...v.creative.videos, ...alt.videos] } : v.creative);
const ID_TYPE: Record<IdentityMode, string> = { TT_USER: "Akaun TikTok", BC_AUTH_TT: "Akaun TikTok (BC)", CUSTOMIZED_USER: "Identiti tersuai", AUTH_CODE: "Kod Spark" };

/** What still blocks "Seterusnya" on the Akaun step (same checks the server makes). */
export function batchIssues(sel: BatchSel, m: BatchMatchState | null, t: TFn, tx: (s: string) => string, v?: WizValue): string[] {
  const out: string[] = [];
  if (!m || m.loading) return [t("Tunggu semakan akaun selesai.")];
  if (m.error) return [m.error];
  const n = totalCopies(sel);
  if (n > BATCH_MAX.total) out.push(t("Maksimum {n} salinan sekali gus.", { n: BATCH_MAX.total }));
  for (const a of m.accounts) {
    if (!sel.picked.includes(a.advertiser_id)) continue;
    const ov = sel.ov[a.advertiser_id] ?? {};
    const who = a.name;
    if (a.error) { out.push(`${who}: ${tx(a.error)}`); continue; }
    const make = !!ov.make_identity && a.identity.status !== "ok" && !!a.identity.make;
    if (a.identity.status === "missing" && !altOn(a, ov) && !make) {
      if (!a.identity.alt.length) out.push(`${who}: ${a.identity.note ? tx(a.identity.note) : t("identiti tiada dalam akaun iklan ini.")}`);
      else if (!ov.alt?.identity_id) out.push(`${who}: ${t("siaran TikTok tidak boleh diiklankan di sini — pilih identiti dan video untuk akaun ini, atau buang akaun ini.")}`);
      else out.push(`${who}: ${t("pilih sekurang-kurangnya satu video untuk akaun ini.")}`);
    }
    if (altOn(a, ov) && v && !v.creative.texts.some((x) => x.trim())) out.push(`${who}: ${t("teks iklan diperlukan untuk video akaun ini — isi Teks Iklan di Kreatif Iklan (langkah 4).")}`);
    if (a.identity.status === "select" && !ov.identity_id && !make) out.push(`${who}: ${t("pilih identiti.")}`);
    for (const [f, key, label] of [[a.pixel, "pixel_id", "Pixel"], [a.page, "page_id", t("Halaman")], [a.app, "app_id", t("aplikasi")]] as const) {
      if (!f) continue;
      // WP-07: the main account's pixel linked through a Business Center.
      const links = key === "pixel_id" ? a.pixel?.link ?? [] : [];
      if (links.length && f.status !== "ok") {
        if (!ov.pixel_id && !links.some((l) => l.bc_id === ov.pixel_bc)) out.push(`${who}: ${t("pilih {x}.", { x: label })}`);
        continue;
      }
      if (f.status === "missing") out.push(`${who}: ${t("{x} tiada dalam akaun iklan ini — buang akaun ini.", { x: label })}`);
      if (f.status === "select" && !ov[key as "pixel_id" | "page_id" | "app_id"]) out.push(`${who}: ${t("pilih {x}.", { x: label })}`);
    }
    if (a.pixel && a.pixel.status === "ok" && !a.pixel.event_ok)
      out.push(`${who}: ${a.pixel.events.length ? t("acara penukaran ini tiada dalam Pixel akaun ini — pilih Pixel lain.") : t("Pilih acara penukaran.")}`);
    if (a.audiences.missing.length && !ov.drop_aud && !ov.aud_include && !ov.aud_exclude && !(ov.share_aud && a.audiences.share))
      out.push(`${who}: ${a.audiences.share ? t("audiens tiada dalam akaun ini — tandakan Kongsi audiens atau Buang audiens.") : t("audiens tiada dalam akaun ini — tandakan Buang audiens.")}`);
    if (a.locations.unsupported.length && !ov.drop_loc) out.push(`${who}: ${t("lokasi tidak disokong — tandakan Buang lokasi atau buang akaun ini.")}`);
  }
  return out;
}

export function Stepper({ value, onChange, min, max }: { value: number; onChange: (n: number) => void; min: number; max: number }) {
  const t = useT();
  return (
    <span className="inline-flex items-center overflow-hidden rounded-lg border border-line bg-white">
      <button type="button" className="px-2 py-1.5 text-muted-fg hover:bg-slate-50 disabled:opacity-40" disabled={value <= min} onClick={() => onChange(value - 1)} aria-label={t("Kurang")}>
        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <input type="number" inputMode="numeric" min={min} max={max} value={value} aria-label={t("Salinan")}
        onChange={(e) => { const n = Math.round(Number(e.target.value)); if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n))); }}
        className="w-10 border-x border-line py-1 text-center text-sm font-semibold text-ink [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" />
      <button type="button" className="px-2 py-1.5 text-muted-fg hover:bg-slate-50 disabled:opacity-40" disabled={value >= max} onClick={() => onChange(value + 1)} aria-label={t("Tambah")}>
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </span>
  );
}

const Ok = ({ children }: { children: React.ReactNode }) => (
  <span className="flex items-start gap-1.5 text-emerald-700"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">{children}</span></span>
);
const Warn = ({ children }: { children: React.ReactNode }) => (
  <span className="flex items-start gap-1.5 text-amber-800"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">{children}</span></span>
);
const Bad = ({ children }: { children: React.ReactNode }) => (
  <span className="flex items-start gap-1.5 text-danger"><XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">{children}</span></span>
);

/** Step 5 — Akaun. */
export function BatchAccountsStep({ v, primary, accounts, sel, setSel, match, setMatch }: {
  v: WizValue; primary: string; accounts: ScopeAccount[]; sel: BatchSel; setSel: (f: (s: BatchSel) => BatchSel) => void;
  match: BatchMatchState | null; setMatch: (m: BatchMatchState) => void;
}) {
  const t = useT();
  const tx = useText();
  const [q, setQ] = useState("");
  const prim = accounts.find((a) => a.id === primary);
  const cur = prim?.currency ?? "MYR";
  const key = sel.picked.join(",");
  const seq = useRef(0);

  // Re-check the accounts whenever the selection changes (the form can't change on this step).
  useEffect(() => {
    const n = ++seq.current;
    setMatch({ key, loading: true, error: "", accounts: match?.key === key ? match.accounts : [] });
    const h = setTimeout(() => {
      post<{ accounts: BatchMatch[] }>({ step: "match", value: v, accounts: sel.picked.map((a) => ({ advertiser_id: a })) })
        .then((d) => { if (n === seq.current) setMatch({ key, loading: false, error: "", accounts: d.accounts }); })
        .catch((e) => { if (n === seq.current) setMatch({ key, loading: false, error: tx(String(e?.message || e)), accounts: [] }); });
    }, 350);
    return () => clearTimeout(h);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => setSel((s) => {
    if (id === primary) return s;
    if (s.picked.includes(id)) {
      const { [id]: _c, ...copies } = s.copies; const { [id]: _o, ...ov } = s.ov; // eslint-disable-line @typescript-eslint/no-unused-vars
      return { ...s, picked: s.picked.filter((x) => x !== id), copies, ov };
    }
    if (s.picked.length >= BATCH_MAX.accounts) return s;
    return { ...s, picked: [...s.picked, id], copies: { ...s.copies, [id]: 1 } };
  });
  const setOv = (id: string, p: Partial<BatchOvDraft>) => setSel((s) => ({ ...s, ov: { ...s.ov, [id]: { ...(s.ov[id] ?? {}), ...p } } }));
  const setCopy = (id: string, i: number, p: Partial<CopyDraft>, reset = false) => setSel((s) => {
    const o = s.ov[id] ?? {};
    const arr = [...(o.copy ?? [])];
    while (arr.length <= i) arr.push({});
    arr[i] = reset ? {} : tidy({ ...arr[i], ...p });
    return { ...s, ov: { ...s.ov, [id]: { ...o, copy: arr } } };
  });
  const list = accounts.filter((a) => {
    const k = q.trim().toLowerCase();
    return a.id === primary || !k || a.id.includes(k) || (a.name ?? "").toLowerCase().includes(k);
  }).sort((a, b) => (a.id === primary ? -1 : b.id === primary ? 1 : 0));
  const n = totalCopies(sel);
  const byId = new Map((match?.accounts ?? []).map((a) => [a.advertiser_id, a]));
  // "Set semua" event: only events every picked account's Pixel can take (its own, or the fallback list when TikTok lists none).
  const bulkEvents = (() => {
    const lists = sel.picked.map((id) => pixelEvents(byId.get(id)?.pixel?.events));
    return lists.length ? lists.reduce((acc, l) => acc.filter((e) => l.includes(e))) : [];
  })();
  const creatives = v.creative.posts.length + v.creative.auth_items.length + v.creative.videos.length;
  const hasMany = sel.picked.some((a) => (sel.copies[a] ?? 1) > 1);
  const primaryAud = byId.get(primary)?.audiences.options ?? [];
  const alts = new Set(sel.picked.filter((a) => altOn(byId.get(a), sel.ov[a])));
  const [vp, setVp] = useState<string | null>(null);
  const vmax = v.creative.mode === "ACO" ? LIMITS.acoAssets : LIMITS.videos;

  return (
    <div className="space-y-4">
      <Card title={t("Akaun iklan")}
        hint={<>{t("Pilih satu atau lebih. Akaun pertama ialah akaun utama — borang langkah 1–4 dibina padanya.")} {t("Hanya akaun dengan mata wang akaun utama ({c}) boleh ditambah.", { c: cur })}</>}
        right={<span className="text-xs font-semibold text-muted-fg">{t("{n}/{m} akaun", { n: sel.picked.length, m: BATCH_MAX.accounts })}</span>}>
        {accounts.length > 6 && (
          <label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
            <input className="input !pl-8 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari nama atau ID akaun")} />
          </label>
        )}
        <ul className="max-h-72 divide-y divide-line overflow-auto rounded-xl border border-line">
          {list.map((a) => {
            const isP = a.id === primary;
            const other = (a.currency || "MYR") !== cur;
            const on = sel.picked.includes(a.id);
            return (
              <li key={a.id}>
                <label className={`flex items-center gap-3 px-3 py-2 text-sm ${other ? "opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                  <input type="checkbox" checked={on} disabled={isP || other || (!on && sel.picked.length >= BATCH_MAX.accounts)} onChange={() => toggle(a.id)} />
                  <span className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">{acctLabel(a)}</span>
                  {isP && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">{t("Utama")}</span>}
                  <span className="text-xs text-muted-fg">{a.currency || "MYR"}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {accounts.length === 1 && <p className="text-xs text-muted-fg">{t("Brand ini ada satu akaun iklan sahaja — Batch Cipta membuat beberapa salinan dalam akaun ini.")}</p>}
      </Card>

      <Card title={t("Salinan setiap akaun")}
        hint={t("1–{n} salinan setiap akaun. Salinan dinamakan -1, -2, … (kempen, ad group dan iklan) bila akaun itu ada lebih daripada satu salinan.", { n: BATCH_MAX.copies })}
        right={<span className={`text-xs font-semibold ${n > BATCH_MAX.total ? "text-danger" : "text-muted-fg"}`}>{t("Jumlah {n} salinan · maks {m}", { n, m: BATCH_MAX.total })}</span>}>
        {match?.error && (
          <p className="rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger" role="alert">{match.error}</p>
        )}
        {n > 1 && <BulkSet v={v} sel={sel} setSel={setSel} cur={cur} events={bulkEvents} />}
        <div className="space-y-3">
          {sel.picked.map((id) => {
            const acc = accounts.find((a) => a.id === id);
            const m = byId.get(id);
            const ov = sel.ov[id] ?? {};
            const copies = sel.copies[id] ?? 1;
            return (
              <div key={id} className="rounded-xl border border-line bg-white p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 basis-full text-sm font-bold text-ink [overflow-wrap:anywhere] sm:basis-auto">{acc ? acctLabel(acc) : id}</span>
                  {id === primary && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">{t("Utama")}</span>}
                  <span className="text-xs text-muted-fg">{t("Salinan")}</span>
                  <Stepper value={copies} min={1} max={BATCH_MAX.copies} onChange={(x) => setSel((s) => ({ ...s, copies: { ...s.copies, [id]: x } }))} />
                  {id !== primary && (
                    <button type="button" className="btn-ghost !px-2 !py-1.5 text-xs !text-red-700" onClick={() => toggle(id)}>
                      <X className="h-3.5 w-3.5" aria-hidden="true" />{t("Buang akaun ini")}
                    </button>
                  )}
                </div>
                {!m ? (
                  <p className="mt-2 flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Menyemak akaun ini…")}</p>
                ) : m.error ? (
                  <div className="mt-2 text-xs"><Bad>{tx(m.error)}</Bad></div>
                ) : id === primary ? (
                  <>
                    <p className="mt-2 text-xs text-muted-fg">{(ov.copy ?? []).slice(0, copies).some((d) => d && Object.keys(tidy(d)).length)
                      ? t("Borang langkah 1–4 digunakan, kecuali tetapan setiap salinan di bawah.") : t("Borang langkah 1–4 digunakan tanpa perubahan.")}</p>
                    <CopySettings v={v} adv={id} sel={sel} setCopy={setCopy} events={m.pixel?.events ?? []} cur={cur} alts={alts} />
                  </>
                ) : (
                  <>
                  <div className="mt-2 grid gap-1.5 text-xs sm:grid-cols-2">
                    <div className={m.identity.status === "missing" && m.identity.alt.length ? "sm:col-span-2" : ""}>
                      <span className="block text-[11px] font-semibold text-muted-fg">{t("Identiti")}</span>
                      {m.identity.status === "ok" ? <Ok>{t("Dipadankan")}</Ok>
                        : m.identity.status === "missing" && m.identity.alt.length ? <AltPick m={m} ov={ov} setOv={(p) => setOv(id, p)} onPick={() => setVp(id)} noText={!v.creative.texts.some((x) => x.trim())} />
                          : m.identity.status === "missing" && !m.identity.make ? <Bad>{m.identity.note ? tx(m.identity.note) : t("Tiada dalam akaun ini")}</Bad>
                            : (
                              <>
                                {m.identity.make && <Warn>{t("Identiti “{x}” tiada dalam akaun ini.", { x: m.identity.make.name })}</Warn>}
                                <select className="input mt-1 !py-1 text-xs" aria-label={t("Identiti untuk akaun ini")}
                                  value={ov.make_identity && m.identity.make ? "__make__" : ov.identity_id ?? ""}
                                  onChange={(e) => setOv(id, e.target.value === "__make__" ? { make_identity: true, identity_id: undefined } : { identity_id: e.target.value || undefined, make_identity: undefined })}>
                                  <option value="">{t("Pilih")}</option>
                                  {m.identity.make && <option value="__make__">{t("Cipta semula “{x}” dalam akaun ini", { x: m.identity.make.name })}</option>}
                                  {m.identity.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                                </select>
                                {ov.make_identity && m.identity.make && (
                                  <span className="mt-1 flex items-start gap-1.5 text-sky-800"><UserPlus className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("Dicipta dalam akaun ini dahulu (nama dan avatar yang sama).")}</span>
                                )}
                              </>
                            )}
                    </div>
                    {([[m.pixel, "pixel_id", "Pixel"], [m.page, "page_id", v.adgroup.landing === "INSTANT_FORM" ? "Instant Form" : "Instant Page"], [m.app, "app_id", t("Aplikasi")]] as const).map(([f, k, label]) => {
                      if (!f) return null;
                      const links = k === "pixel_id" ? m.pixel?.link ?? [] : [];
                      const linked = links.find((l) => l.bc_id === ov.pixel_bc);
                      return (
                        <div key={k}>
                          <span className="block text-[11px] font-semibold text-muted-fg">{label}</span>
                          {f.status === "ok" ? (
                            <Ok>{f.options.find((o) => o.id === f.id)?.name ?? t("Dipadankan")}{k === "pixel_id" && m.pixel && !m.pixel.event_ok ? ` — ${t("acara penukaran tiada")}` : ""}</Ok>
                          ) : f.status === "missing" && !links.length ? (
                            <Bad>{t("Tiada dalam akaun ini — buang akaun ini.")}</Bad>
                          ) : (
                            <>
                              {links.length > 0 && <Warn>{t("Pixel “{x}” tiada dalam akaun ini.", { x: m.pixel?.name ?? "Pixel" })}</Warn>}
                              <select className={`input !py-1 text-xs${links.length ? " mt-1" : ""}`} aria-label={label}
                                value={linked ? `bc:${linked.bc_id}` : (ov as Record<string, unknown>)[k] as string ?? ""}
                                onChange={(e) => {
                                  const x = e.target.value;
                                  if (x.startsWith("bc:")) setOv(id, { pixel_bc: x.slice(3), pixel_id: undefined });
                                  else setOv(id, { [k]: x || undefined, ...(k === "pixel_id" ? { pixel_bc: undefined } : {}) });
                                }}>
                                <option value="">{t("Pilih")}</option>
                                {links.map((l) => <option key={l.bc_id} value={`bc:${l.bc_id}`}>{t("Pautkan “{x}” melalui BC {b}", { x: m.pixel?.name ?? "Pixel", b: l.name })}</option>)}
                                {f.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                              </select>
                              {linked && (
                                <span className="mt-1 flex items-start gap-1.5 text-sky-800"><Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("Dipautkan ke akaun ini melalui Business Center dahulu — ID Pixel kekal sama.")}</span>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}
                    {(v.adgroup.aud_include.length + v.adgroup.aud_exclude.length > 0 || m.audiences.options.length > 0) && (
                      <div>
                        <span className="block text-[11px] font-semibold text-muted-fg">{t("Audiens tersuai")}</span>
                        {ov.aud_include || ov.aud_exclude ? (
                          <Ok>{t("Dipilih untuk akaun ini: {i} disertakan, {e} dikecualikan", { i: ov.aud_include?.length ?? 0, e: ov.aud_exclude?.length ?? 0 })}</Ok>
                        ) : m.audiences.missing.length ? (
                          <>
                            <Warn>{t("Tiada dalam akaun ini: {x}", { x: m.audiences.missing.map((a) => a.name).join(", ") })}</Warn>
                            {m.audiences.share && (
                              <label className="mt-1 flex items-start gap-1.5"><input type="checkbox" className="mt-0.5" checked={!!ov.share_aud}
                                onChange={(e) => setOv(id, e.target.checked ? { share_aud: true, drop_aud: false } : { share_aud: undefined })} />
                                <span><Users className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-sky-700" aria-hidden="true" />{t("Kongsi audiens ini dari akaun utama (Business Center yang sama)")}</span></label>
                            )}
                            <label className="mt-1 flex items-center gap-1.5"><input type="checkbox" checked={!!ov.drop_aud} onChange={(e) => setOv(id, e.target.checked ? { drop_aud: true, share_aud: undefined } : { drop_aud: false })} />{t("Buang audiens ini untuk akaun ini")}</label>
                          </>
                        ) : v.adgroup.aud_include.length + v.adgroup.aud_exclude.length > 0 ? <Ok>{t("Semua dipadankan mengikut nama")}</Ok>
                          : <span className="text-muted-fg">{t("Tiada (sasaran luas)")}</span>}
                        <AudiencePick m={m} v={v} primaryOpts={primaryAud} ov={ov} setOv={(p) => setOv(id, p)} />
                      </div>
                    )}
                    <div>
                      <span className="block text-[11px] font-semibold text-muted-fg">{t("Lokasi")}</span>
                      {m.locations.unsupported.length ? (
                        <>
                          <Warn>{t("Tidak disokong: {x}", { x: m.locations.unsupported.map((a) => a.name).join(", ") })}</Warn>
                          <label className="mt-1 flex items-center gap-1.5"><input type="checkbox" checked={!!ov.drop_loc} onChange={(e) => setOv(id, { drop_loc: e.target.checked })} />{t("Buang lokasi ini")}</label>
                        </>
                      ) : <Ok>{t("Semua disokong")}</Ok>}
                    </div>
                    {(m.videos.length > 0 || m.images.length > 0) && (
                      <div className="sm:col-span-2">
                        <span className="block text-[11px] font-semibold text-muted-fg">{t("Video & imej")}</span>
                        {(() => {
                          const need = m.videos.filter((x) => !x.target).length + m.images.filter((x) => !x.target).length;
                          const have = m.videos.length + m.images.length - need;
                          return need
                            ? <span className="flex items-start gap-1.5 text-sky-800"><Upload className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("{h} sedia ada · {n} akan disalin ke akaun ini dahulu (muat naik melalui URL)", { h: have, n: need })}</span>
                            : <Ok>{t("Semua sudah ada dalam akaun ini")}</Ok>;
                        })()}
                      </div>
                    )}
                  </div>
                  <CopySettings v={v} adv={id} sel={sel} setCopy={setCopy} events={m.pixel?.events ?? []} cur={cur} alts={alts}
                    alt={altOn(m, ov)} />
                  </>
                )}
              </div>
            );
          })}
        </div>
        {creatives > 1 && n > 1 && (
          <fieldset className="rounded-xl border border-line bg-white px-3 py-2 text-xs text-ink">
            <legend className="px-1 font-semibold">{t("Agih video sama rata antara salinan")}</legend>
            {([
              [false, t("Tidak — setiap salinan dapat semua siaran/video"), true],
              [true, t("Antara salinan setiap akaun"), hasMany],
              ["all", t("Antara semua salinan (semua akaun)"), true],
            ] as [BatchDistribute, string, boolean][]).map(([k, label, ok]) => (
              <label key={String(k)} className={`flex items-center gap-2 py-0.5 ${ok ? "cursor-pointer" : "opacity-50"}`}>
                <input type="radio" name="batch-distribute" checked={sel.distribute === k} disabled={!ok} onChange={() => setSel((s) => ({ ...s, distribute: k }))} />{label}
              </label>
            ))}
            <span className="block text-[11px] text-muted-fg">{t("Ikut urutan dipilih. Karusel kekal dalam setiap salinan. Kreatif setiap salinan boleh diubah di Tetapan setiap salinan.")}</span>
            {alts.size > 0 && <span className="block text-[11px] text-muted-fg">{t("Akaun yang guna video sendiri diagih antara salinan akaun itu sahaja.")}</span>}
          </fieldset>
        )}
      </Card>
      {vp && (
        <VideoPicker adv={vp} max={vmax} initial={sel.ov[vp]?.alt?.videos ?? []}
          onDone={(x) => { const a = sel.ov[vp]?.alt; if (a) setOv(vp, { alt: { ...a, videos: x } }); }} onClose={() => setVp(null)} />
      )}
    </div>
  );
}


/** The form's TikTok posts can't be advertised in this account: one of its identities and its own videos instead (WP-06b). */
function AltPick({ m, ov, setOv, onPick, noText }: { m: BatchMatch; ov: BatchOvDraft; setOv: (p: Partial<BatchOvDraft>) => void; onPick: () => void; noText: boolean }) {
  const t = useT();
  const tx = useText();
  const a = ov.alt;
  const on = altOn(m, ov);
  return (
    <>
      <Warn>{m.identity.note ? tx(m.identity.note) : t("Tiada dalam akaun ini")}</Warn>
      <div className="mt-1.5 space-y-1.5 rounded-lg border border-sky-200 bg-sky-50/70 p-2">
        <p className="font-semibold text-sky-900">{t("Pilih video untuk akaun ini")}</p>
        <p className="text-[11px] text-sky-900/80">{t("Siaran TikTok borang tidak digunakan dalam akaun ini — salinannya guna identiti dan video akaun ini sendiri.")}</p>
        <select className="input !py-1 text-xs" aria-label={t("Identiti untuk akaun ini")} value={a ? `${a.identity_type}|${a.identity_id}` : ""}
          onChange={(e) => {
            const x = m.identity.alt.find((o) => `${o.type}|${o.id}` === e.target.value);
            setOv({ alt: x ? { identity_id: x.id, identity_type: x.type, videos: a?.videos ?? [] } : undefined });
          }}>
          <option value="">{t("Pilih identiti")}</option>
          {m.identity.alt.map((o) => <option key={`${o.type}|${o.id}`} value={`${o.type}|${o.id}`}>{o.name} · {t(ID_TYPE[o.type])}</option>)}
        </select>
        {a && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={onPick}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />{a.videos.length ? t("Tukar video ({n})", { n: a.videos.length }) : t("Pilih video")}
            </button>
            <button type="button" className="ml-auto text-[11px] font-semibold text-primary hover:underline" onClick={() => setOv({ alt: undefined })}>{t("Batal")}</button>
          </div>
        )}
        {a && a.videos.length > 0 && (
          <ul className="space-y-0.5 text-[11px] text-ink">
            {a.videos.slice(0, 3).map((x) => <li key={x.video_id} className="break-words">{x.name || x.video_id}</li>)}
            {a.videos.length > 3 && <li className="text-muted-fg">+{a.videos.length - 3}</li>}
          </ul>
        )}
        {on && <Ok>{t("Salinan akaun ini guna {n} video sendiri.", { n: on.videos.length })}</Ok>}
        {on && noText && <Bad>{t("Teks iklan diperlukan untuk video akaun ini — isi Teks Iklan di Kreatif Iklan (langkah 4).")}</Bad>}
      </div>
    </>
  );
}

/* ── Per-copy settings (WP-06) ──────────────────────────────────── */

const suffixName = (name: string, n: number | null) => (n == null || !name ? name : `${name.slice(0, NAME_MAX - String(n).length - 1)}-${n}`);
const blank = (x: unknown) => x == null || x === "" || (Array.isArray(x) && !x.length);
/** A copy draft without its empty fields (an empty draft = the form's values). */
function tidy(o: CopyDraft): CopyDraft {
  return Object.fromEntries(Object.entries(o).filter(([, x]) => !blank(x))) as CopyDraft;
}
/** The creatives a copy gets when nobody picked them by hand (same split as lib/adsBatchCreate.ts). */
export function defaultItems(keys: string[], sel: BatchSel, adv: string, i: number, alts: Set<string> = new Set()): string[] {
  const n = sel.copies[adv] ?? 1;
  const shared = sel.picked.filter((a) => !alts.has(a)).reduce((s, a) => s + (sel.copies[a] ?? 1), 0);
  if (sel.distribute === "all" && !alts.has(adv) && shared > 1) {
    let g = 0;
    for (const a of sel.picked) { if (a === adv) break; if (!alts.has(a)) g += sel.copies[a] ?? 1; }
    return shareItems(keys, g + i, shared);
  }
  if (sel.distribute && n > 1) return shareItems(keys, i, n);
  return keys;
}
/** What a person can change per copy for this form. */
function copyFields(v: WizValue) {
  const goal = goalOptions(v.objective, v.adgroup.landing, v.ad_type).find((x) => x.goal === v.adgroup.goal);
  const cbo = v.ad_type === "SMART_PLUS" ? v.campaign.sp_strategy === "CAMPAIGN" : v.campaign.cbo;
  return {
    cbo, budget: cbo ? v.campaign.budget : v.adgroup.budget, bid: v.adgroup.bid === "MANUAL", event: !!goal?.pixel,
    url: v.adgroup.landing === "WEBSITE",
  };
}
const eventLabel = (k: string) => CONVERSION_EVENTS.find((e) => e.key === k)?.label ?? k;

function CopySettings({ v, adv, sel, setCopy, events, cur, alts, alt = null }: {
  v: WizValue; adv: string; sel: BatchSel; setCopy: (adv: string, i: number, p: Partial<CopyDraft>, reset?: boolean) => void;
  events: string[]; cur: string; alts: Set<string>; alt?: BatchAlt | null;
}) {
  const t = useT();
  const n = sel.copies[adv] ?? 1;
  const f = copyFields(v);
  const items = creativesFor(v, alt);
  const keys = items.map((x) => x.key);
  const drafts = sel.ov[adv]?.copy ?? [];
  const changed = drafts.slice(0, n).filter((d) => d && Object.keys(tidy(d)).length).length;
  // This account's Pixel events, or the fallback list (with a warning) when TikTok lists none.
  const evOpts = pixelEvents(events);
  return (
    <details className="mt-2 rounded-lg border border-line bg-slate-50/60 text-xs">
      <summary className="cursor-pointer select-none px-3 py-2 font-semibold text-ink">
        {t("Tetapan setiap salinan")}
        <span className="ml-1 font-normal text-muted-fg">{changed === 1 ? t("(1 salinan diubah)") : changed ? t("({n} salinan diubah)", { n: changed }) : t("(ikut borang)")}</span>
      </summary>
      <div className="space-y-2 px-3 pb-3">
        <p className="text-[11px] text-muted-fg">{t("Kosongkan medan untuk guna nilai borang. Nilai disemak sama seperti Cipta Iklan sebelum dihantar.")}</p>
        {Array.from({ length: n }, (_, i) => {
          const d = drafts[i] ?? {};
          // Keys no longer in the form are ignored (same rule as the server), so a copy never ends up with nothing.
          const own = (d.items ?? []).filter((x) => keys.includes(x));
          const mine = own.length ? own : defaultItems(keys, sel, adv, i, alts);
          const toggle = (k: string) => {
            const next = mine.includes(k) ? mine.filter((x) => x !== k) : keys.filter((x) => x === k || mine.includes(x));
            if (!next.length && !v.creative.carousels.length) return;
            setCopy(adv, i, { items: next });
          };
          return (
            <div key={i} className="rounded-lg border border-line bg-white p-2">
              <div className="mb-1.5 flex items-center gap-2">
                <span className="font-bold text-ink">{t("Salinan {n}", { n: i + 1 })}</span>
                {Object.keys(tidy(d)).length > 0 && (
                  <button type="button" className="ml-auto text-[11px] font-semibold text-primary hover:underline" onClick={() => setCopy(adv, i, {}, true)}>{t("Set semula")}</button>
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <label className="block sm:col-span-2">
                  <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{t("Nama kempen")}</span>
                  <input className="input !py-1 text-xs" value={d.name ?? ""} maxLength={NAME_MAX} placeholder={suffixName(v.campaign.name, n > 1 ? i + 1 : null)}
                    onChange={(e) => setCopy(adv, i, { name: e.target.value })} />
                </label>
                <label className="block">
                  <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{f.cbo ? t("Bajet kempen ({c})", { c: cur }) : t("Bajet ad group ({c})", { c: cur })}</span>
                  <input className="input !py-1 text-xs" inputMode="decimal" value={d.budget ?? ""} placeholder={f.budget != null ? String(f.budget) : ""}
                    onChange={(e) => setCopy(adv, i, { budget: e.target.value.replace(/[^\d.]/g, "") })} />
                </label>
                {f.bid && (
                  <label className="block">
                    <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{t("Bida ({c})", { c: cur })}</span>
                    <input className="input !py-1 text-xs" inputMode="decimal" value={d.bid_price ?? ""} placeholder={v.adgroup.bid_price != null ? String(v.adgroup.bid_price) : ""}
                      onChange={(e) => setCopy(adv, i, { bid_price: e.target.value.replace(/[^\d.]/g, "") })} />
                  </label>
                )}
                {f.event && (
                  <label className="block">
                    <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{t("Acara penukaran")}</span>
                    <select className="input !py-1 text-xs" value={d.event ?? ""} onChange={(e) => setCopy(adv, i, { event: e.target.value })}>
                      <option value="">{t("Ikut borang ({x})", { x: t(eventLabel(v.adgroup.event)) })}</option>
                      {evOpts.map((k) => <option key={k} value={k}>{t(eventLabel(k))}</option>)}
                    </select>
                    {!events.length && <span className="mt-0.5 block text-[11px] text-amber-800">{t(PIXEL_NO_EVENTS)}</span>}
                  </label>
                )}
                {f.url && (
                  <label className="block sm:col-span-2">
                    <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{t("URL laman web")}</span>
                    <input className="input !py-1 text-xs" inputMode="url" value={d.landing_url ?? ""} placeholder={v.creative.landing_url}
                      onChange={(e) => setCopy(adv, i, { landing_url: e.target.value })} />
                  </label>
                )}
              </div>
              {items.length > 1 && (
                <div className="mt-2">
                  <span className="mb-1 block text-[11px] font-semibold text-muted-fg">
                    {t("Kreatif salinan ini ({n}/{m})", { n: mine.length, m: items.length })}
                    {!own.length && <span className="font-normal"> · {t("ikut agihan")}</span>}
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {items.map((x) => {
                      const on = mine.includes(x.key);
                      return (
                        <button key={x.key} type="button" aria-pressed={on} onClick={() => toggle(x.key)}
                          title={on && mine.length === 1 && !v.creative.carousels.length ? `${x.label} — ${t("Sekurang-kurangnya satu kreatif setiap salinan.")}` : x.label}
                          className={`inline-flex min-h-[28px] max-w-[14rem] items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${on ? "border-primary/50 bg-primary/10 text-ink" : "border-line bg-white text-muted-fg line-through"}`}>
                          <span className="truncate">{x.kind === "video" ? t("Video") : x.kind === "auth" ? "Spark" : t("Siaran")}: {x.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </details>
  );
}

/** One row of values set on every copy of every account (empty fields are left alone). */
function BulkSet({ v, sel, setSel, cur, events }: { v: WizValue; sel: BatchSel; setSel: (f: (s: BatchSel) => BatchSel) => void; cur: string; events: string[] }) {
  const t = useT();
  const f = copyFields(v);
  const [d, setD] = useState<CopyDraft>({});
  const has = Object.keys(tidy(d)).length > 0;
  const changed = sel.picked.some((a) => (sel.ov[a]?.copy ?? []).some((x) => x && Object.keys(tidy(x)).length));
  const apply = () => setSel((s) => {
    const ov = { ...s.ov };
    for (const a of s.picked) {
      const n = s.copies[a] ?? 1;
      const arr = [...(ov[a]?.copy ?? [])];
      for (let i = 0; i < n; i++) arr[i] = tidy({ ...(arr[i] ?? {}), ...tidy(d) });
      ov[a] = { ...(ov[a] ?? {}), copy: arr };
    }
    return { ...s, ov };
  });
  const clear = () => setSel((s) => ({ ...s, ov: Object.fromEntries(Object.entries(s.ov).map(([a, o]) => { const { copy: _c, ...rest } = o; return [a, rest]; })) })); // eslint-disable-line @typescript-eslint/no-unused-vars
  return (
    <div className="rounded-xl border border-dashed border-primary/40 bg-primary/5 p-3 text-xs">
      <p className="mb-2 font-semibold text-ink">{t("Tetapkan untuk semua salinan")}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block">
          <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{f.cbo ? t("Bajet kempen ({c})", { c: cur }) : t("Bajet ad group ({c})", { c: cur })}</span>
          <input className="input !py-1 text-xs" inputMode="decimal" value={d.budget ?? ""} placeholder={f.budget != null ? String(f.budget) : ""}
            onChange={(e) => setD((x) => ({ ...x, budget: e.target.value.replace(/[^\d.]/g, "") }))} />
        </label>
        {f.bid && (
          <label className="block">
            <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{t("Bida ({c})", { c: cur })}</span>
            <input className="input !py-1 text-xs" inputMode="decimal" value={d.bid_price ?? ""} placeholder={v.adgroup.bid_price != null ? String(v.adgroup.bid_price) : ""}
              onChange={(e) => setD((x) => ({ ...x, bid_price: e.target.value.replace(/[^\d.]/g, "") }))} />
          </label>
        )}
        {f.event && (
          <label className="block">
            <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{t("Acara penukaran")}</span>
            <select className="input !py-1 text-xs" value={d.event ?? ""} onChange={(e) => setD((x) => ({ ...x, event: e.target.value }))}>
              <option value="">{t("Ikut borang ({x})", { x: t(eventLabel(v.adgroup.event)) })}</option>
              {events.map((k) => <option key={k} value={k}>{t(eventLabel(k))}</option>)}
            </select>
          </label>
        )}
        {f.url && (
          <label className="block sm:col-span-2">
            <span className="mb-0.5 block text-[11px] font-semibold text-muted-fg">{t("URL laman web")}</span>
            <input className="input !py-1 text-xs" inputMode="url" value={d.landing_url ?? ""} placeholder={v.creative.landing_url}
              onChange={(e) => setD((x) => ({ ...x, landing_url: e.target.value }))} />
          </label>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn !px-3 !py-1.5 text-xs" disabled={!has} onClick={apply}>{t("Guna pada semua salinan")}</button>
        {changed && <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={clear}>{t("Set semula semua salinan")}</button>}
        <span className="text-[11px] text-muted-fg">{t("Medan kosong tidak diubah. Nama kempen ditetapkan setiap salinan di bawah.")}</span>
      </div>
    </div>
  );
}

/** A non-primary account's own custom audiences (replaces the by-name match). */
function AudiencePick({ m, v, primaryOpts, ov, setOv }: {
  m: BatchMatch; v: WizValue; primaryOpts: { id: string; name: string }[]; ov: BatchOvDraft; setOv: (p: Partial<BatchOvDraft>) => void;
}) {
  const t = useT();
  const own = !!(ov.aud_include || ov.aud_exclude);
  const opts = m.audiences.options;
  if (!opts.length) return null;
  const byName = (ids: string[]) => {
    const names = new Set(ids.map((id) => primaryOpts.find((o) => o.id === id)?.name.trim().toLowerCase()).filter(Boolean));
    return opts.filter((o) => names.has(o.name.trim().toLowerCase())).map((o) => o.id);
  };
  const inc = ov.aud_include ?? [], exc = ov.aud_exclude ?? [];
  const flip = (id: string, list: "inc" | "exc") => {
    const a = list === "inc" ? inc : exc, b = list === "inc" ? exc : inc;
    const na = a.includes(id) ? a.filter((x) => x !== id) : [...a, id];
    const nb = b.filter((x) => x !== id);
    setOv(list === "inc" ? { aud_include: na, aud_exclude: nb } : { aud_exclude: na, aud_include: nb });
  };
  return (
    <div className="mt-1">
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={own} onChange={(e) => setOv(e.target.checked
          ? { aud_include: byName(v.adgroup.aud_include), aud_exclude: byName(v.adgroup.aud_exclude), drop_aud: undefined }
          : { aud_include: undefined, aud_exclude: undefined })} />
        {t("Pilih audiens sendiri untuk akaun ini")}
      </label>
      {own && (
        <div className="mt-1 space-y-1">
          {(["inc", "exc"] as const).map((list) => (
            <div key={list}>
              <span className="block text-[11px] text-muted-fg">{list === "inc" ? t("Sertakan") : t("Kecualikan")}</span>
              <div className="flex flex-wrap gap-1">
                {opts.map((o) => {
                  const on = (list === "inc" ? inc : exc).includes(o.id);
                  return (
                    <button key={o.id} type="button" aria-pressed={on} onClick={() => flip(o.id, list)}
                      className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${on ? (list === "inc" ? "border-emerald-400 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-900") : "border-line bg-white text-muted-fg"}`}>
                      {o.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Step 6 — Sahkan: every copy's exact requests, then one task. */
export function BatchConfirm({ v, sel, cleanup, setCleanup, onBack, onDone, onAgain, onSaveTemplate, regionName }: {
  v: WizValue; sel: BatchSel; cleanup: boolean; setCleanup: (b: boolean) => void;
  onBack: () => void; onDone: (d: boolean) => void; onAgain: () => void; onSaveTemplate: () => void;
  regionName: (id: string) => string;
}) {
  const t = useT();
  const regionsText = (ids: string[]) => {
    const names = ids.map(regionName);
    return names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
  };
  const tx = useText();
  const gateText = useGateText();
  const [pv, setPv] = useState<Preview | null>(null);
  const [pvBusy, setPvBusy] = useState(false);
  const [pvErr, setPvErr] = useState("");
  const [open, setOpen] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [jobOpen, setJobOpen] = useState<number | null>(null);
  const body = useMemo(() => ({ value: v, accounts: accountsBody(sel), distribute: sel.distribute, cleanup }), [v, sel, cleanup]);

  const load = () => {
    setPvBusy(true); setPvErr(""); setPv(null);
    post<Preview>({ step: "preview", ...body }).then(setPv).catch((e) => setPvErr(tx(String(e?.message || e)))).finally(() => setPvBusy(false));
  };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit() {
    setBusy(true); setErr("");
    try {
      const r = await post<Done>({ step: "commit", ...body });
      setDone(r); onDone(true);
    } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }

  const accountsOf = (rows: { advertiser_id: string; advertiser_name?: string }[]) => [...new Map(rows.map((r) => [r.advertiser_id, r.advertiser_name ?? r.advertiser_id])).entries()];

  if (done) {
    const names = new Map((pv?.copies ?? []).map((c) => [c.copy, c.name]));
    const groups = new Map<string, Item[]>();
    for (const i of done.items) {
      const k = i.copy != null ? `c${i.copy}` : `a${i.advertiser_id}`;
      groups.set(k, [...(groups.get(k) ?? []), i]);
    }
    return (
      <Card title={done.reused ? t("Tugasan ini sudah dihantar") : t("Tugasan dicipta")}
        hint={done.mode === "live" && !done.demo ? t("Dihantar ke TikTok — satu salinan demi satu.") : t("Mod ujian — direkod dalam log sahaja, tiada apa dihantar ke TikTok.")}>
        <div className="space-y-2">
          {[...groups.entries()].map(([k, items]) => {
            const ok = items.filter((i) => i.status === "success").length;
            const bad = items.filter((i) => i.status === "failed").length;
            const skip = items.filter((i) => i.status === "skipped").length;
            const run = items.some((i) => i.status === "pending" || i.status === "processing");
            const title = k.startsWith("c") ? names.get(Number(k.slice(1))) ?? items[0].object_name ?? ""
              : items.some((i) => i.object_type !== "asset") ? t("Persediaan akaun") : t("Salin video/imej");
            return (
              <div key={k} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs">
                {bad ? <XCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" /> : run ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-fg" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />}
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-ink [overflow-wrap:anywhere]">{title}</span>
                  <span className="block text-muted-fg">{items[0].advertiser_id} · {t("{ok}/{n} langkah", { ok, n: items.length })}{skip ? ` · ${t("{n} dilangkau", { n: skip })}` : ""}{bad ? ` · ${items.find((i) => i.status === "failed")?.error ?? ""}` : ""}</span>
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" onClick={() => setJobOpen(done.job_id)}>{t("Buka tugasan")}</button>
          <button type="button" className="btn-ghost" onClick={onAgain}><Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta lagi")}</button>
          <button type="button" className="btn-ghost" onClick={onSaveTemplate}><Save className="h-4 w-4" aria-hidden="true" />{t("Simpan sebagai templat")}</button>
        </div>
        {jobOpen != null && <JobDrawer id={jobOpen} onClose={() => setJobOpen(null)} autoRun />}
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {pvBusy && <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Menyemak setiap salinan dengan TikTok…")}</p>}
      {pvErr && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger" role="alert">
          <XCircle className="h-4 w-4" aria-hidden="true" /><span className="flex-1">{pvErr}</span>
          <button type="button" className="btn-ghost !py-1 text-xs" onClick={load}>{t("Semak semula")}</button>
        </div>
      )}
      {pv && (
        <>
          <ModeBanner mode={pv.gate.mode} demo={pv.gate.demo} inline />
          <AccessNote access={pv.access} />
          <Card title={t("Ringkasan")} hint={t("{n} salinan dalam {a} akaun · {s} langkah", { n: pv.copies.length, a: accountsOf(pv.copies).length, s: pv.items })}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-xs">
                <thead className="text-muted-fg">
                  <tr className="border-b border-line">
                    <th className="py-1.5 pr-3 font-semibold">{t("Akaun iklan")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Nama Kempen")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Bajet")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Identiti")}</th>
                    <th className="py-1.5 pr-3 font-semibold">{t("Kreatif")}</th>
                    <th className="py-1.5 font-semibold">{t("Wilayah")}</th>
                  </tr>
                </thead>
                <tbody>
                  {pv.copies.map((c) => (
                    <tr key={c.copy} className="border-b border-line/60">
                      <td className="py-1.5 pr-3 text-ink">{c.advertiser_name}</td>
                      <td className="py-1.5 pr-3 font-semibold text-ink">{c.name}</td>
                      <td className="whitespace-nowrap py-1.5 pr-3 tabular-nums text-ink">{c.budget != null ? `${c.budget} ${pv.currency}` : "—"}</td>
                      <td className="py-1.5 pr-3 text-ink">{c.identity}</td>
                      <td className="py-1.5 pr-3 text-ink">{t("{p} siaran · {v} video · {c} karusel", { p: c.posts, v: c.videos, c: c.carousels })}</td>
                      <td className="py-1.5 text-ink">{regionsText(c.locations)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          {pv.assets.length > 0 && (
            <Card title={t("Disediakan dahulu dalam akaun lain ({n})", { n: pv.assets.length })}
              hint={pv.assets.some((a) => a.kind !== "video" && a.kind !== "image")
                ? t("Langkah ini dijalankan dalam akaun itu sebelum salinannya: Pixel dipautkan melalui Business Center (ID kekal sama), audiens dikongsi (ID kekal sama), identiti dicipta semula, dan video/imej dimuat naik melalui URL.")
                : t("Video dan imej karusel ada ID berbeza dalam setiap akaun iklan — ia dimuat naik melalui URL ke akaun itu sebelum salinan yang menggunakannya.")}>
              <ul className="space-y-1 text-xs">
                {pv.assets.map((a, i) => {
                  const Icon = a.kind === "pixel" ? Link2 : a.kind === "audience" ? Users : a.kind === "identity" ? UserPlus : Copy;
                  const what = a.kind === "pixel" ? t("Pautan Pixel · BC {b}", { b: a.bc ?? "" }) : a.kind === "audience" ? t("Kongsi audiens")
                    : a.kind === "identity" ? t("Identiti baharu") : a.kind === "video" ? (a.library ? t("Pustaka Video") : t("video")) : t("imej");
                  return (
                    <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5"><Icon className="h-3.5 w-3.5 shrink-0 text-muted-fg" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-ink">{a.name}</span>
                      <span className="text-muted-fg">{what} → {a.advertiser_name}</span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
          <Card title={t("Amaran")}>
            <ul className="space-y-1.5 text-xs text-ink">
              {pv.warnings.map((w) => <li key={w} className="flex gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />{w}</li>)}
            </ul>
          </Card>
          <section className="glass rounded-2xl p-4">
            <p className="font-bold text-ink">{t("Permintaan tepat ke TikTok")}</p>
            <div className="mt-2 space-y-1.5">
              {pv.assets.length > 0 && (
                <ReqGroup id="assets" open={open} setOpen={setOpen} title={t("Persediaan akaun ({n})", { n: pv.assets.reduce((n, a) => n + a.reqs.length, 0) })}
                  reqs={pv.assets.flatMap((a, i) => a.reqs.map((r, j) => ({ step: `a${i}-${j}`, name: `${r.name} → ${a.advertiser_name}`, path: r.path, body: r.body, note: null })))} />
              )}
              {pv.copies.map((c) => (
                <ReqGroup key={c.copy} id={`c${c.copy}`} open={open} setOpen={setOpen} title={`${c.advertiser_name} · ${c.name} (${c.requests.length})`} reqs={c.requests} />
              ))}
            </div>
            <p className="mt-2 text-[11px] text-muted-fg">{t("ID kempen, ad group, CTA, video yang disalin, identiti baharu dan kulit video diisi semasa setiap langkah dijalankan.")}</p>
          </section>
          <label className="flex items-start gap-2 rounded-xl border border-line bg-white px-3 py-2 text-xs text-ink">
            <input type="checkbox" className="mt-0.5" checked={cleanup} onChange={(e) => setCleanup(e.target.checked)} />
            <span>{t("Padam kempen jika ad group atau iklan gagal")}<span className="block text-[11px] text-muted-fg">{t("Setiap salinan berasingan. Mod sebenar sahaja. Tanpa ini, kempen yang separuh siap kekal dihentikan sementara — tiada belanja.")}</span></span>
          </label>
          <p className="flex items-center gap-2 text-xs text-muted-fg"><Ban className="h-3.5 w-3.5" aria-hidden="true" />{t("Batch yang sudah dihantar tidak boleh dibatalkan.")}</p>
          {!pv.gate.allowed && <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{gateText(pv.gate.reasonKey, pv.gate.reason)}</p>}
          {err && <p className="rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">{err}</p>}
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <button type="button" className="btn-ghost" disabled={busy} onClick={onBack}><ChevronLeft className="h-4 w-4" aria-hidden="true" />{t("Sebelumnya")}</button>
        <button type="button" className="btn" disabled={!pv || busy || pvBusy || !pv.gate.allowed || pv.access?.decision === "deny"} onClick={submit}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{commitText(pv?.access, t("Hantar {n} salinan", { n: pv?.copies.length ?? 0 }), t)}
        </button>
      </div>
    </div>
  );
}

export function ReqGroup({ id, title, reqs, open, setOpen }: { id: string; title: string; reqs: Req[]; open: string; setOpen: (s: string) => void }) {
  const on = open === id;
  return (
    <div className="rounded-xl border border-line bg-white">
      <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold text-ink" onClick={() => setOpen(on ? "" : id)} aria-expanded={on}>
        <span className="min-w-0 truncate">{title}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition ${on ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {on && (
        <div className="space-y-2 border-t border-line p-2">
          {reqs.map((r) => (
            <div key={r.step} className="rounded-lg border border-line">
              <p className="border-b border-line bg-slate-50 px-3 py-1.5 text-xs"><b>{r.name}</b> · <span className="font-mono">POST {r.path}</span></p>
              {r.note && <p className="px-3 pt-1.5 text-[11px] text-muted-fg">{r.note}</p>}
              <pre className="max-h-64 overflow-auto px-3 py-2 text-[11px] leading-snug text-ink">{JSON.stringify(r.body, null, 2)}</pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
