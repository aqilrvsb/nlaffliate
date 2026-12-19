"use client";

/**
 * IKLAN → Ads → Salin Iklan (key ads-copy): copy TTAM campaigns (Manual / Smart+) within or across ad accounts.
 *   Salin Pantas   — 1–20 campaigns → target accounts × copies (random name suffix)
 *   Salin Tersuai  — one campaign → target accounts, name / budget / pixel / identity per copy, own schedule
 *   Salin Ad Group — up to 20 ad groups of one campaign → a new or an existing campaign of the same account
 * The server reads the source, matches it to each target and shows every exact request (lib/adsCopy.ts) before
 * anything is sent; the confirmed copy runs as one task (Log Aktiviti → Tugasan Salin).
 */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Ban, CheckCircle2, ChevronLeft, Copy, FolderTree, Layers, Loader2, Plus, Search, SlidersHorizontal, Sparkles, XCircle, Zap } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import { ErrorBox, Loading, useJson } from "./kit";
import { ModeBanner } from "./tabsAds";
import { AccessNote, commitText, useGateText, type AccessInfo } from "./adsAccessUi";
import { JobDrawer, acctLabel, type ScopeAccount } from "./iklan";
import { Card, Field } from "./adsCreatePage";
import { ReqGroup, Stepper, type Req } from "./adsBatchCreate";
import { LabelQuickPick, useAdsLabels } from "./adsLabelPick";
import { toast } from "@/lib/swal";

const API = "/api/brand/ads/copy";
/** Set by Iklan TTAM → Kempen ("Salin"): { adv, ids } — the source account and the campaigns to tick. */
export const COPY_PREFILL_KEY = "nl.iklan.copyfrom";
type Mode = "quick" | "custom" | "adgroup";
type Ctype = "MANUAL" | "SMART";
type ScopeResp = { bid: number; auths: { id: string; demo: boolean; connected: string | null }[]; accounts: ScopeAccount[] };
type Limits = { campaigns: number; targets: number; copies: number; total: number; adgroups: number; ads: number; items: number };
type Camp = { campaign_id: string; name: string; ctype: Ctype; objective: string; status: string; budget: number | null; budget_mode: string | null; cbo: boolean; created: string | null };
type CampResp = { campaigns: Camp[]; error: string | null; rid: string; limits: Limits; gate: Gate };
type Group = { adgroup_id: string; name: string; status: string; ads: number; budget: number | null; budget_mode: string | null; aco: boolean };
type TCtx = { identities: { identity_id: string; identity_type: string; name: string; username: string | null }[]; pixels: { pixel_id: string; name: string }[] };
type PerCopy = { name: string; budget: string; pixel_id: string; identity_id: string };
type PvCopy = {
  copy: number; advertiser_id: string; advertiser_name: string; ctype: Ctype; source_name: string; name: string; existing: string | null;
  adgroups: number; ads: number; identity: string; pixel: string | null; requests: Req[];
};
type IdStatus = "same" | "matched" | "replaced" | "select" | "missing";
type IdRow = {
  key: string; source: string; source_type: string; status: IdStatus; to: string | null; reason: string | null;
  options: { id: string; name: string }[]; spark: boolean; pickable: boolean; chosen: string | null;
};
type IdMap = Record<string, Record<string, string>>;
type Preview = {
  gate: Gate; access: AccessInfo; warnings: string[]; currency: string; source: { advertiser_id: string; name: string }; copies: PvCopy[];
  assets: { advertiser_id: string; advertiser_name: string; kind: "video" | "image"; name: string; path: string; body: unknown; library: boolean; cover?: boolean }[];
  ctas: { advertiser_id: string; advertiser_name: string; name: string; path: string; body: unknown }[];
  items: number; base_rid: string;
  identity?: { adv: string; adv_name: string; items: IdRow[] }[]; blocked?: number;
  /** Picked campaigns TikTok no longer lets us copy (Manual Sales / App / Lead after 1 Jan 2027). */
  skipped?: { campaign_id: string; name: string }[];
};
type Item = { seq: number; advertiser_id: string; object_type: string; object_id: string | null; object_name: string | null; status: string; error: string | null; copy: number | null; step: string | null };
type Done = { job_id: number; reused: boolean; items: Item[]; mode?: string; demo?: boolean };

const MODES: { key: Mode; label: string; hint: string; icon: typeof Zap }[] = [
  { key: "quick", label: "Salin Pantas", hint: "Salin satu atau lebih kempen ke akaun sasaran dengan tetapan yang sama.", icon: Zap },
  { key: "custom", label: "Salin Tersuai", hint: "Salin satu kempen dan ubah nama, bajet, Pixel, identiti dan jadual setiap salinan.", icon: SlidersHorizontal },
  { key: "adgroup", label: "Salin Ad Group", hint: "Salin ad group dalam akaun yang sama ke kempen baharu atau kempen sedia ada.", icon: FolderTree },
];
const OBJ: Record<string, string> = {
  REACH: "Capaian", VIDEO_VIEWS: "Tontonan video", ENGAGEMENT: "Penglibatan", TRAFFIC: "Trafik", APP_PROMOTION: "Promosi aplikasi",
  LEAD_GENERATION: "Penjanaan prospek", WEB_CONVERSIONS: "Penukaran laman web", PRODUCT_SALES: "Jualan produk",
};
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const ID_CHIP: Record<IdStatus, [string, string]> = {
  same: ["Akaun sama", "bg-slate-100 text-slate-700"],
  matched: ["Dipadankan", "bg-emerald-100 text-emerald-800"],
  replaced: ["Diganti", "bg-sky-100 text-sky-800"],
  select: ["Perlu pilih", "bg-amber-100 text-amber-900"],
  missing: ["Tidak boleh disalin", "bg-red-100 text-red-800"],
};
const blankPer = (): PerCopy => ({ name: "", budget: "", pixel_id: "", identity_id: "" });

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}

export function AdsCopyTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope");
  const [mode, setMode] = useState<Mode>("quick");
  const [auth, setAuth] = useState("");
  const [src, setSrc] = useState("");
  const [n, setN] = useState(0);
  const camps = useJson<CampResp>(src ? `${API}?advertiser_id=${encodeURIComponent(src)}&n=${n}` : null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [targets, setTargets] = useState<string[]>([]);
  const [copiesBy, setCopiesBy] = useState<Record<string, number>>({});
  const [copies, setCopies] = useState(1);
  const [status, setStatus] = useState<"DISABLE" | "ENABLE">("DISABLE");
  const [cleanup, setCleanup] = useState(true);
  const [sched, setSched] = useState<"source" | "custom">("source");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [per, setPer] = useState<Record<string, PerCopy>>({});
  const [groups, setGroups] = useState<string[]>([]);
  const [groupCopies, setGroupCopies] = useState(1);
  const [targetCamp, setTargetCamp] = useState("new");
  const [ctxs, setCtxs] = useState<Record<string, TCtx | "loading" | { error: string }>>({});
  const [issues, setIssues] = useState<string[]>([]);
  const [stage, setStage] = useState<"form" | "preview">("form");
  const [pv, setPv] = useState<Preview | null>(null);
  const [pvBusy, setPvBusy] = useState(false);
  const [pvErr, setPvErr] = useState("");
  /** The preview was refused because TikTok retired the source's Manual objective (lib/adsSunset.ts). */
  const [pvSunset, setPvSunset] = useState(false);
  const pvFail = (e: any) => { const m = String(e?.message || e); setPvSunset(m.includes("Cipta semula sebagai Smart+")); setPvErr(tx(m)); };
  const [open, setOpen] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [jobOpen, setJobOpen] = useState<number | null>(null);
  const [idMap, setIdMap] = useState<IdMap>({});
  const [pre, setPre] = useState<{ adv: string; ids: string[] } | null>(null);
  const labelsRes = useAdsLabels();

  const data = scope.data;
  const srcAcc = data?.accounts.find((a) => a.id === src);
  const L = camps.data?.limits ?? { campaigns: 20, targets: 10, copies: 10, total: 30, adgroups: 20, ads: 50, items: 400 };
  const list = camps.data?.campaigns ?? [];
  const byId = useMemo(() => new Map(list.map((c) => [c.campaign_id, c])), [list]);
  const one = mode !== "quick" ? byId.get(picked[0] ?? "") ?? null : null;
  const groupRes = useJson<{ adgroups: Group[] }>(mode === "adgroup" && one && src
    ? `${API}?part=adgroups&advertiser_id=${encodeURIComponent(src)}&campaign_id=${encodeURIComponent(one.campaign_id)}&ctype=${one.ctype}&n=${n}` : null);

  // Prefill: the only authorization; the account and campaigns sent from Kempen ("Salin"), else the remembered
  // (or only) ad account.
  useEffect(() => {
    if (!data) return;
    if (data.auths.length === 1) setAuth(data.auths[0].id);
    let from: { adv?: unknown; ids?: unknown } | null = null;
    try { from = JSON.parse(sessionStorage.getItem(COPY_PREFILL_KEY) || "null"); sessionStorage.removeItem(COPY_PREFILL_KEY); } catch { /* private mode */ }
    const fromAdv = typeof from?.adv === "string" ? from.adv : "";
    if (fromAdv && Array.isArray(from?.ids) && data.accounts.some((x) => x.id === fromAdv)) {
      setMode("quick");
      setSrc(fromAdv);
      setPre({ adv: fromAdv, ids: from!.ids.map(String) as string[] });
      return;
    }
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.scope.${data.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = data.accounts.find((x) => x.id === saved.adv) ?? (data.accounts.length === 1 ? data.accounts[0] : undefined);
    if (a) setSrc(a.id);
  }, [data]);

  // Campaigns sent from Kempen: tick them once this account's list has loaded (ones it can't copy stay unticked).
  useEffect(() => {
    if (!pre || pre.adv !== src || !camps.data) return;
    const have = new Set(camps.data.campaigns.map((c) => c.campaign_id));
    const ids = pre.ids.filter((id) => have.has(id)).slice(0, L.campaigns);
    setPicked(ids);
    setPre(null);
    if (ids.length < pre.ids.length) {
      toast(t("{n} daripada {m} kempen dipilih tidak boleh disalin di sini dan tidak ditanda.", { n: pre.ids.length - ids.length, m: pre.ids.length }), "error");
    }
  }, [pre, src, camps.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new source account: start the picks over (the source itself is the first target).
  useEffect(() => {
    setPicked([]); setTargets(src ? [src] : []); setCopiesBy(src ? { [src]: 1 } : {}); setPer({}); setGroups([]); setTargetCamp("new");
    setStage("form"); setPv(null); setIssues([]);
  }, [src]);
  useEffect(() => {
    setStage("form"); setPv(null); setIssues([]);
    if (mode !== "quick") setPicked((p) => p.slice(0, 1));
  }, [mode]);
  useEffect(() => { setGroups([]); setTargetCamp("new"); }, [picked[0]]); // eslint-disable-line react-hooks/exhaustive-deps

  // Salin Tersuai: each target's pixels and identities (for the per-copy pickers).
  useEffect(() => {
    if (mode !== "custom") return;
    for (const a of targets) {
      if (ctxs[a]) continue;
      setCtxs((c) => ({ ...c, [a]: "loading" }));
      fetch(`/api/brand/ads/wizard?advertiser_id=${encodeURIComponent(a)}`, { cache: "no-store" })
        .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`); return j as TCtx; })
        .then((c) => setCtxs((m) => ({ ...m, [a]: { identities: c.identities ?? [], pixels: c.pixels ?? [] } })))
        .catch((e) => setCtxs((m) => ({ ...m, [a]: { error: tx(String(e?.message || e)) } })));
    }
  }, [mode, targets]); // eslint-disable-line react-hooks/exhaustive-deps

  if (scope.loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (scope.error) return <ErrorBox text={scope.error} retry={scope.reload} />;
  if (!data?.accounts.length) {
    return (
      <div className="glass rounded-2xl p-8 text-center text-sm text-muted-fg">
        {t("Tiada akaun iklan TTAM. Sambung akaun iklan TikTok di tab Sambungan.")}
        <div className="mt-3"><button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Buka Sambungan")}</button></div>
      </div>
    );
  }

  const cur = srcAcc?.currency ?? "MYR";
  const sameCur = data.accounts.filter((a) => a.currency === cur);
  const copiesOf = (a: string) => (mode === "quick" ? copies : copiesBy[a] ?? 1);
  const total = mode === "adgroup" ? (one ? 1 : 0) : picked.length * sum(targets.map(copiesOf));
  const shown = list.filter((c) => { const k = q.trim().toLowerCase(); return !k || c.name.toLowerCase().includes(k) || c.campaign_id.includes(k); });
  const gs = groupRes.data?.adgroups ?? [];
  const existing = list.filter((c) => one && c.ctype === one.ctype && c.objective === one.objective);
  const targetExisting = mode === "adgroup" && targetCamp !== "new";

  const pick = (id: string) => {
    if (mode !== "quick") { setPicked([id]); return; }
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= L.campaigns ? p : [...p, id]));
  };
  const toggleTarget = (id: string) => {
    setTargets((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= L.targets ? p : [...p, id]));
    setCopiesBy((c) => ({ ...c, [id]: c[id] ?? 1 }));
  };
  const setPerField = (k: string, f: keyof PerCopy, val: string) => setPer((p) => ({ ...p, [k]: { ...(p[k] ?? blankPer()), [f]: val } }));

  function body(rid: string, ids: IdMap = idMap) {
    const perOut: Record<string, unknown> = {};
    if (mode === "custom")
      for (const a of targets)
        for (let k = 1; k <= copiesOf(a); k++) {
          const x = per[`${a}:${k}`];
          if (!x) continue;
          const b = x.budget.trim() ? Number(x.budget) : null;
          perOut[`${a}:${k}`] = { ...(x.name.trim() ? { name: x.name.trim() } : {}), ...(b ? { budget: b } : {}), ...(x.pixel_id ? { pixel_id: x.pixel_id } : {}), ...(x.identity_id ? { identity_id: x.identity_id } : {}) };
        }
    return {
      mode, source_advertiser_id: src, base_rid: rid, status, cleanup,
      campaigns: picked.map((id) => ({ campaign_id: id, ctype: byId.get(id)?.ctype ?? "MANUAL" })),
      targets: mode === "adgroup" ? [] : targets.map((a) => ({ advertiser_id: a, copies: copiesOf(a) })),
      ...(mode === "custom" ? { schedule: sched === "custom" ? { mode: "custom", start, end } : { mode: "source" }, per_copy: perOut } : {}),
      ...(mode === "adgroup" ? { adgroups: groups, adgroup_copies: groupCopies, target_campaign: targetCamp } : {}),
      identity_map: ids,
    };
  }

  function check(): string[] {
    const out: string[] = [];
    if (!auth) out.push(t("Pilih kebenaran."));
    if (!src) out.push(t("Pilih akaun iklan sumber."));
    if (!picked.length) out.push(mode === "quick" ? t("Pilih sekurang-kurangnya satu kempen.") : t("Pilih kempen sumber."));
    if (mode !== "adgroup" && !targets.length) out.push(t("Pilih sekurang-kurangnya satu akaun sasaran."));
    if (mode !== "adgroup" && total > L.total) out.push(t("Maksimum {n} salinan sekali gus (sekarang {m}).", { n: L.total, m: total }));
    if (mode === "adgroup" && !groups.length) out.push(t("Pilih sekurang-kurangnya satu ad group."));
    if (mode === "custom" && sched === "custom" && !start) out.push(t("Pilih tarikh mula jadual tersuai."));
    if (mode === "custom" && sched === "custom" && end && start && end <= start) out.push(t("Tarikh tamat mesti selepas tarikh mula."));
    if (mode === "custom")
      for (const [k, x] of Object.entries(per))
        if (x.budget.trim() && !(Number(x.budget) > 0)) { out.push(t("Bajet salinan {k} tidak sah.", { k })); break; }
    return out;
  }

  function preview() {
    const bad = check();
    setIssues(bad);
    if (bad.length || !camps.data) return;
    setStage("preview"); setPvBusy(true); setPvErr(""); setPv(null); setErr("");
    post<Preview>({ step: "preview", ...body(camps.data.rid) }).then(setPv).catch(pvFail).finally(() => setPvBusy(false));
  }
  /** An identity chosen in Semakan identiti: the preview is read again with it (the old one stays on screen meanwhile). */
  function pickIdentity(adv: string, key: string, id: string) {
    if (!camps.data) return;
    const next: IdMap = { ...idMap, [adv]: { ...(idMap[adv] ?? {}), [key]: id } };
    setIdMap(next);
    setPvBusy(true); setPvErr(""); setErr("");
    post<Preview>({ step: "preview", ...body(camps.data.rid, next) }).then(setPv).catch(pvFail).finally(() => setPvBusy(false));
  }
  async function submit() {
    if (!pv) return;
    setBusy(true); setErr("");
    try { setDone(await post<Done>({ step: "commit", ...body(pv.base_rid) })); } catch (e: any) { setErr(tx(String(e?.message || e))); }
    setBusy(false);
  }
  function again() {
    setDone(null); setPv(null); setStage("form"); setPicked([]); setGroups([]); setPer({}); setIdMap({}); setN((x) => x + 1);
  }

  /* ── Done ── */
  if (done) {
    const names = new Map((pv?.copies ?? []).map((c) => [c.copy, `${c.advertiser_name} · ${c.name}`]));
    const groupsOut = new Map<string, Item[]>();
    for (const i of done.items) {
      const k = i.copy != null ? `c${i.copy}` : `a${i.advertiser_id}`;
      groupsOut.set(k, [...(groupsOut.get(k) ?? []), i]);
    }
    return (
      <Card title={done.reused ? t("Tugasan ini sudah dihantar") : t("Tugasan salin dicipta")}
        hint={done.mode === "live" && !done.demo ? t("Dihantar ke TikTok — satu salinan demi satu.") : t("Mod ujian — direkod dalam log sahaja, tiada apa dihantar ke TikTok.")}>
        <div className="space-y-2">
          {[...groupsOut.entries()].map(([k, items]) => {
            const ok = items.filter((i) => i.status === "success").length;
            const bad = items.filter((i) => i.status === "failed").length;
            const skip = items.filter((i) => i.status === "skipped").length;
            const run = items.some((i) => i.status === "pending" || i.status === "processing");
            const title = k.startsWith("c") ? names.get(Number(k.slice(1))) ?? items[0].object_name ?? "" : t("Salin video/imej/CTA ke {a}", { a: items[0].advertiser_id });
            return (
              <div key={k} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs">
                {bad ? <XCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" /> : run ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-fg" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />}
                <span className="min-w-0 flex-1">
                  <span className="pv block font-semibold text-ink [overflow-wrap:anywhere]">{title}</span>
                  <span className="block text-muted-fg">
                    {t("{ok}/{n} langkah", { ok, n: items.length })}{skip ? ` · ${t("{n} dilangkau", { n: skip })}` : ""}{bad ? ` · ${items.find((i) => i.status === "failed")?.error ?? ""}` : ""}
                  </span>
                </span>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" onClick={() => setJobOpen(done.job_id)}>{t("Buka tugasan")}</button>
          <button type="button" className="btn-ghost" onClick={again}><Plus className="h-4 w-4" aria-hidden="true" />{t("Salin lagi")}</button>
        </div>
        {jobOpen != null && <JobDrawer id={jobOpen} onClose={() => setJobOpen(null)} autoRun />}
      </Card>
    );
  }

  /* ── Preview (Sahkan) ── */
  if (stage === "preview") {
    const accts = new Set((pv?.copies ?? []).map((c) => c.advertiser_id)).size;
    const agCopies = sum((pv?.copies ?? []).map((c) => c.requests.filter((r) => r.step.startsWith("adgroup:")).length));
    const blocked = pv?.blocked ?? 0;
    const nCopies = pv?.copies.length ?? 0;
    const sendLabel = mode === "adgroup"
      ? agCopies === 1 ? t("Hantar 1 salinan ad group") : t("Hantar {n} salinan ad group", { n: agCopies })
      : nCopies === 1 ? t("Hantar 1 salinan") : t("Hantar {n} salinan", { n: nCopies });
    const skippedN = pv?.skipped?.length ?? 0;
    return (
      <div className="space-y-4">
        {pvBusy && <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Membaca kempen sumber dan menyemak setiap akaun sasaran…")}</p>}
        {pvErr && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger" role="alert">
            <XCircle className="h-4 w-4" aria-hidden="true" /><span className="flex-1 [overflow-wrap:anywhere]">{pvErr}</span>
            {pvSunset
              ? <button type="button" className="btn !py-1 text-xs" onClick={() => goTab("ads-create")}>{t("Buka Cipta Iklan")}</button>
              : <button type="button" className="btn-ghost !py-1 text-xs" onClick={preview}>{t("Semak semula")}</button>}
          </div>
        )}
        {pv && (
          <>
            <ModeBanner mode={pv.gate.mode} demo={pv.gate.demo} inline />
            <AccessNote access={pv.access} />
            <Card title={t("Ringkasan")} hint={mode === "adgroup"
              ? t("{n} salinan ad group · {w} · {s} langkah", { n: agCopies, w: pv.copies[0]?.existing ? t("kempen sedia ada") : t("kempen baharu"), s: pv.items })
              : t("{n} salinan dalam {a} akaun · {s} langkah", { n: pv.copies.length, a: accts, s: pv.items })}>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-xs">
                  <thead className="text-muted-fg">
                    <tr className="border-b border-line">
                      <th className="py-1.5 pr-3 font-semibold">{t("Akaun sasaran")}</th>
                      <th className="py-1.5 pr-3 font-semibold">{t("Kempen sumber")}</th>
                      <th className="py-1.5 pr-3 font-semibold">{t("Nama salinan")}</th>
                      <th className="py-1.5 pr-3 font-semibold">{t("Ad group / Iklan")}</th>
                      <th className="py-1.5 pr-3 font-semibold">{t("Identiti")}</th>
                      <th className="py-1.5 font-semibold">{t("Pixel")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pv.copies.map((c) => (
                      <tr key={c.copy} className="border-b border-line/60 align-top">
                        <td className="pv py-1.5 pr-3 text-ink">{c.advertiser_name}</td>
                        <td className="pv py-1.5 pr-3 text-ink">{c.source_name}<span className="block text-[11px] text-muted-fg">{c.ctype === "SMART" ? "Smart+" : "Manual"}</span></td>
                        <td className="pv py-1.5 pr-3 font-semibold text-ink [overflow-wrap:anywhere]">
                          {c.name}{c.existing && <span className="block text-[11px] font-normal text-muted-fg">{t("Kempen sedia ada")}</span>}
                        </td>
                        <td className="py-1.5 pr-3 tabular-nums text-ink">{c.adgroups} / {c.ads}</td>
                        <td className="pv py-1.5 pr-3 text-ink">{c.identity || "—"}</td>
                        <td className="pv py-1.5 text-ink">{c.pixel || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            {(pv.identity?.length ?? 0) > 0 && (
              <Card title={t("Semakan identiti")}
                hint={t("Identiti setiap iklan dalam akaun sasaran. TikTok tidak lagi menerima identiti tersuai untuk penempatan TikTok/Automatik — pilih akaun TikTok untuknya.")}>
                <div className="space-y-3">
                  {pv.identity!.map((x) => (
                    <div key={x.adv}>
                      <p className="pv text-xs font-semibold text-ink">{x.adv_name}</p>
                      <ul className="mt-1 space-y-1.5">
                        {x.items.map((i) => {
                          const [label, tone] = ID_CHIP[i.status];
                          return (
                            <li key={`${i.key}>${i.to ?? ""}`} className="rounded-lg border border-line/70 px-2.5 py-2 text-xs">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="pv min-w-0 [overflow-wrap:anywhere] font-semibold text-ink">{i.source}</span>
                                <span className="text-[11px] text-muted-fg">{i.spark ? t("Spark") : i.source_type === "CUSTOMIZED_USER" ? t("identiti tersuai") : t("akaun TikTok")}</span>
                                <span className={`chip ${tone}`}>{t(label)}</span>
                                {i.to && <span className="pv min-w-0 [overflow-wrap:anywhere] text-ink">→ {i.to}</span>}
                              </div>
                              {i.reason && <p className={`mt-1 text-[11px] ${i.status === "missing" ? "text-danger" : "text-muted-fg"}`}>{i.reason}</p>}
                              {i.pickable && i.options.length > 0 && (
                                <select className="input mt-1.5 !py-1.5 text-xs" value={i.chosen ?? idMap[x.adv]?.[i.key] ?? ""} disabled={pvBusy}
                                  aria-label={t("Pilih identiti untuk {n}", { n: i.source })}
                                  onChange={(e) => e.target.value && pickIdentity(x.adv, i.key, e.target.value)}>
                                  {!i.chosen && <option value="">{t("Pilih akaun TikTok…")}</option>}
                                  {i.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                                </select>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              </Card>
            )}
            {(pv.assets.length > 0 || pv.ctas.length > 0) && (
              <Card title={t("Disalin ke akaun lain dahulu ({n})", { n: pv.assets.length + pv.ctas.length })}
                hint={t("Video, imej dan set CTA dinamik ada ID berbeza dalam setiap akaun iklan — ia dibuat dalam akaun itu sebelum salinan yang menggunakannya.")}>
                <ul className="space-y-1 text-xs">
                  {pv.assets.map((a, i) => (
                    <li key={`a${i}`} className="flex items-center gap-2"><Copy className="h-3.5 w-3.5 shrink-0 text-muted-fg" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-ink">{a.cover ? `${t("Kulit video")} — ` : ""}{a.name}</span>
                      <span className="pv shrink-0 text-muted-fg">{a.kind === "video" ? (a.library ? t("Pustaka Video") : t("video")) : t("imej")} → {a.advertiser_name}</span>
                    </li>
                  ))}
                  {pv.ctas.map((c, i) => (
                    <li key={`c${i}`} className="flex items-center gap-2"><Copy className="h-3.5 w-3.5 shrink-0 text-muted-fg" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
                      <span className="pv shrink-0 text-muted-fg">{t("CTA dinamik")} → {c.advertiser_name}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            <Card title={t("Amaran")}>
              <ul className="space-y-1.5 text-xs text-ink">
                {pv.warnings.map((w) => <li key={w} className="flex gap-2"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">{w}</span></li>)}
              </ul>
            </Card>
            <section className="glass rounded-2xl p-4">
              <p className="font-bold text-ink">{t("Permintaan tepat ke TikTok")}</p>
              <div className="mt-2 space-y-1.5">
                {pv.assets.length > 0 && (
                  <ReqGroup id="assets" open={open} setOpen={setOpen} title={t("Salin video/imej ({n})", { n: pv.assets.length })}
                    reqs={pv.assets.map((a, i) => ({ step: `a${i}`, name: `${a.name} → ${a.advertiser_name}`, path: a.path, body: a.body, note: null }))} />
                )}
                {pv.ctas.length > 0 && (
                  <ReqGroup id="ctas" open={open} setOpen={setOpen} title={t("Cipta CTA dinamik ({n})", { n: pv.ctas.length })}
                    reqs={pv.ctas.map((c, i) => ({ step: `t${i}`, name: `${c.name} → ${c.advertiser_name}`, path: c.path, body: c.body, note: null }))} />
                )}
                {pv.copies.map((c) => (
                  <ReqGroup key={c.copy} id={`c${c.copy}`} open={open} setOpen={setOpen} title={`${c.advertiser_name} · ${c.name} (${c.requests.length})`} reqs={c.requests} />
                ))}
              </div>
              <p className="mt-2 text-[11px] text-muted-fg">{t("ID kempen, ad group, video yang disalin dan CTA diisi semasa setiap langkah dijalankan.")}</p>
            </section>
            <p className="flex items-center gap-2 text-xs text-muted-fg"><Ban className="h-3.5 w-3.5" aria-hidden="true" />{t("Salinan yang sudah dihantar tidak boleh dibatalkan.")}</p>
            {!pv.gate.allowed && <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{gateText(pv.gate.reasonKey, pv.gate.reason)}</p>}
            {blocked > 0 && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
                {t("Pilih identiti untuk {n} baris dalam Semakan identiti sebelum menghantar.", { n: blocked })}
              </p>
            )}
            {err && <p className="rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger [overflow-wrap:anywhere]" role="alert">{err}</p>}
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => { setStage("form"); setPv(null); }}><ChevronLeft className="h-4 w-4" aria-hidden="true" />{t("Sebelumnya")}</button>
          <button type="button" className="btn" disabled={!pv || busy || pvBusy || blocked > 0 || !pv.gate.allowed || pv.access?.decision === "deny"} onClick={submit}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{commitText(pv?.access, sendLabel, t)}{skippedN > 0 && <span className="font-normal opacity-90">· {t("{n} dilangkau", { n: skippedN })}</span>}
          </button>
        </div>
      </div>
    );
  }

  /* ── Form ── */
  let step = 0;
  const num = (title: string) => `${++step}. ${title}`;
  return (
    <div className="space-y-4">
      <div>
        <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => goTab("run-smart")}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali ke Iklan")}
        </button>
      </div>
      <div role="tablist" className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
        {MODES.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" role="tab" aria-selected={mode === key} onClick={() => setMode(key)}
            className={`flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors duration-200 ${
              mode === key ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
            <Icon className="h-4 w-4" aria-hidden="true" />{t(label)}
          </button>
        ))}
      </div>
      <p className="text-sm text-muted-fg">{t(MODES.find((m) => m.key === mode)!.hint)}</p>
      {mode !== "adgroup" && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t("Akaun sasaran mesti ada Pixel yang disediakan terlebih dahulu. Borang segera perlu dikongsi melalui Business Center; Instant Page tidak boleh disalin merentas akaun.")}</span>
        </p>
      )}
      {camps.data?.gate && <ModeBanner mode={camps.data.gate.mode} demo={camps.data.gate.demo} />}
      {issues.length > 0 && (
        <div className="rounded-xl border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger" role="alert">
          <p className="font-semibold">{t("Sesetengah medan perlu dibetulkan.")}</p>
          <ul className="mt-1 list-disc pl-4">{issues.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}

      <Card title={num(t("Sumber"))}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Pilih Identiti")} req>
            <select className="input" value={auth} onChange={(e) => setAuth(e.target.value)}>
              {data.auths.length > 1 && <option value="">{t("Pilih kebenaran")}</option>}
              {data.auths.map((a) => (
                <option key={a.id} value={a.id}>{a.demo ? t("TikTok For Business (demo)") : t("TikTok For Business · disambung {d}", { d: a.connected ?? "—" })}</option>
              ))}
            </select>
          </Field>
          <Field label={t("Akaun Iklan Sumber")} req>
            <select className="input" value={src} onChange={(e) => {
              setSrc(e.target.value);
              try {
                const prev = JSON.parse(localStorage.getItem(`nl.iklan.scope.${data.bid}`) || "{}") || {};
                localStorage.setItem(`nl.iklan.scope.${data.bid}`, JSON.stringify({ ...prev, adv: e.target.value }));
              } catch { /* private mode */ }
            }}>
              {!src && <option value="">{t("Pilih akaun iklan")}</option>}
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
            </select>
          </Field>
        </div>
      </Card>

      {src && (
        <Card title={num(mode === "quick" ? t("Kempen ({n}/{m})", { n: picked.length, m: L.campaigns }) : t("Kempen sumber"))}
          hint={t("Kempen Manual dan Smart+ akaun ini. Ad group Smart Creative / ACO tidak disalin — TikTok membina iklannya sendiri.")}>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
            <input className="input !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari nama atau ID")} aria-label={t("Cari nama atau ID")} />
          </div>
          {camps.loading && !camps.data ? <Loading /> : camps.error ? <ErrorBox text={camps.error} retry={camps.reload} /> : (
            <>
              {camps.data?.error && <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{camps.data.error}</p>}
              <div className="max-h-80 overflow-auto rounded-xl border border-line">
                {!shown.length ? <p className="px-3 py-6 text-center text-xs text-muted-fg">{t("Tiada kempen.")}</p> : (
                  <ul className="divide-y divide-line">
                    {shown.map((c) => {
                      const on = picked.includes(c.campaign_id);
                      const full = mode === "quick" && !on && picked.length >= L.campaigns;
                      return (
                        <li key={c.campaign_id}>
                          <label className={`flex cursor-pointer items-start gap-3 px-3 py-2 text-xs ${on ? "bg-primary/5" : "hover:bg-slate-50"} ${full ? "cursor-not-allowed opacity-50" : ""}`}>
                            <input type={mode === "quick" ? "checkbox" : "radio"} name="copy-src" className="mt-0.5" checked={on} disabled={full} onChange={() => pick(c.campaign_id)} />
                            <span className="min-w-0 flex-1">
                              <span className="pv block font-semibold text-ink [overflow-wrap:anywhere]">{c.name}</span>
                              <span className="block text-muted-fg">
                                <span className="font-mono">{c.campaign_id}</span> · {t(OBJ[c.objective] ?? c.objective)}
                                {c.budget != null ? ` · ${c.budget} ${cur}${c.cbo ? " (CBO)" : ""}` : ""}
                              </span>
                            </span>
                            <span className="flex shrink-0 flex-col items-end gap-1">
                              <span className={`chip ${c.ctype === "SMART" ? "bg-violet-100 text-violet-800" : "bg-slate-100 text-slate-700"}`}>
                                {c.ctype === "SMART" ? <Sparkles className="h-3 w-3" aria-hidden="true" /> : <Layers className="h-3 w-3" aria-hidden="true" />}{c.ctype === "SMART" ? "Smart+" : "Manual"}
                              </span>
                              <span className={`chip ${c.status === "ENABLE" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>{c.status === "ENABLE" ? t("Aktif") : t("Dijeda")}</span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          )}
        </Card>
      )}

      {src && mode === "adgroup" && one && (
        <Card title={num(t("Ad group ({n}/{m})", { n: groups.length, m: L.adgroups }))} hint={t("Ad group disalin dalam akaun yang sama, bersama semua iklannya.")}>
          {groupRes.loading && !groupRes.data ? <Loading /> : groupRes.error ? <ErrorBox text={groupRes.error} retry={groupRes.reload} /> : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {gs.map((g) => {
                const on = groups.includes(g.adgroup_id);
                const off = g.aco || g.ads === 0 || (!on && groups.length >= L.adgroups);
                return (
                  <li key={g.adgroup_id}>
                    <label className={`flex items-start gap-3 px-3 py-2 text-xs ${off ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                      <input type="checkbox" className="mt-0.5" checked={on} disabled={off && !on}
                        onChange={() => setGroups((p) => (p.includes(g.adgroup_id) ? p.filter((x) => x !== g.adgroup_id) : [...p, g.adgroup_id]))} />
                      <span className="min-w-0 flex-1">
                        <span className="pv block font-semibold text-ink [overflow-wrap:anywhere]">{g.name}</span>
                        <span className="block text-muted-fg">
                          <span className="font-mono">{g.adgroup_id}</span> · {t("{n} iklan", { n: g.ads })}{g.budget != null ? ` · ${g.budget} ${cur}` : ""}
                          {g.aco ? ` · ${t("Smart Creative — tidak boleh disalin")}` : g.ads === 0 ? ` · ${t("tiada iklan")}` : ""}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
              {!gs.length && <li className="px-3 py-6 text-center text-xs text-muted-fg">{t("Tiada ad group.")}</li>}
            </ul>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("Kempen sasaran")}>
              <select className="input" value={targetCamp} onChange={(e) => setTargetCamp(e.target.value)}>
                <option value="new">{t("Kempen baharu (salinan kempen ini)")}</option>
                {existing.map((c) => <option key={c.campaign_id} value={c.campaign_id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label={t("Salinan setiap ad group")} hint={t("Nama ad group diberi akhiran rawak.")}>
              <span><Stepper value={groupCopies} onChange={setGroupCopies} min={1} max={L.copies} /></span>
            </Field>
          </div>
        </Card>
      )}

      {src && mode !== "adgroup" && (
        <Card title={num(t("Akaun sasaran ({n}/{m})", { n: targets.length, m: L.targets }))}
          hint={t("Akaun dalam mata wang yang sama ({c}). Akaun sumber boleh dipilih juga.", { c: cur })}
          right={mode === "quick" ? (
            <span className="flex items-center gap-2 text-xs text-muted-fg">{t("Salinan setiap kempen")}<Stepper value={copies} onChange={setCopies} min={1} max={L.copies} /></span>
          ) : undefined}>
          <LabelQuickPick labels={labelsRes.data?.labels ?? []} available={sameCur.map((a) => a.id)} sel={targets} max={L.targets}
            onChange={(next) => { setTargets(next); setCopiesBy((c) => Object.fromEntries(next.map((a) => [a, c[a] ?? 1]))); }} />
          <ul className="divide-y divide-line rounded-xl border border-line">
            {sameCur.map((a) => {
              const on = targets.includes(a.id);
              const full = !on && targets.length >= L.targets;
              return (
                <li key={a.id} className={`flex flex-wrap items-center gap-2 px-3 py-2 text-xs ${on ? "bg-primary/5" : ""}`}>
                  <label className={`flex min-w-0 flex-1 items-center gap-2 ${full ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}>
                    <input type="checkbox" checked={on} disabled={full} onChange={() => toggleTarget(a.id)} />
                    <span className="pv min-w-0 [overflow-wrap:anywhere] text-ink">{acctLabel(a)}</span>
                    {a.id === src && <span className="chip bg-slate-100 text-slate-700">{t("Sumber")}</span>}
                  </label>
                  {on && mode === "custom" && <Stepper value={copiesBy[a.id] ?? 1} onChange={(v) => setCopiesBy((c) => ({ ...c, [a.id]: v }))} min={1} max={L.copies} />}
                </li>
              );
            })}
          </ul>
          <p className={`text-xs ${total > L.total ? "font-semibold text-danger" : "text-muted-fg"}`}>{t("Jumlah salinan: {n} (maksimum {m})", { n: total, m: L.total })}</p>
        </Card>
      )}

      {src && mode === "custom" && one && targets.length > 0 && (
        <Card title={num(t("Tetapan setiap salinan"))} hint={t("Kosongkan untuk guna tetapan sumber. Pixel dan identiti dipadankan ikut nama jika tidak dipilih.")}>
          <div className="space-y-3">
            {targets.map((a) => {
              const acc = data.accounts.find((x) => x.id === a);
              const c = ctxs[a];
              const ctx = c && c !== "loading" && !("error" in c) ? c : null;
              return (
                <div key={a} className="rounded-xl border border-line">
                  <p className="pv border-b border-line bg-slate-50 px-3 py-1.5 text-xs font-semibold text-ink [overflow-wrap:anywhere]">{acc ? acctLabel(acc) : a}</p>
                  {c === "loading" && <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-fg"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("Membaca akaun iklan dari TikTok…")}</p>}
                  {c && c !== "loading" && "error" in c && <p className="px-3 py-2 text-xs text-danger">{c.error}</p>}
                  <div className="divide-y divide-line">
                    {Array.from({ length: copiesOf(a) }, (_, i) => i + 1).map((k) => {
                      const key = `${a}:${k}`;
                      const x = per[key] ?? blankPer();
                      return (
                        <div key={key} className="grid gap-2 px-3 py-2 sm:grid-cols-[2rem_minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.5fr)] sm:items-end">
                          <span className="text-xs font-semibold text-muted-fg">#{k}</span>
                          <Field label={t("Nama kempen")}>
                            <input className="input" value={x.name} maxLength={512} onChange={(e) => setPerField(key, "name", e.target.value)} placeholder={t("{name}_xxxx (akhiran rawak)", { name: one.name })} />
                          </Field>
                          <Field label={t("Bajet ({c})", { c: cur })}>
                            <input className="input" inputMode="decimal" value={x.budget} onChange={(e) => setPerField(key, "budget", e.target.value)} placeholder={t("Sumber")} />
                          </Field>
                          <Field label={t("Pixel")}>
                            <select className="input" value={x.pixel_id} onChange={(e) => setPerField(key, "pixel_id", e.target.value)}>
                              <option value="">{t("Padan automatik")}</option>
                              {(ctx?.pixels ?? []).map((p) => <option key={p.pixel_id} value={p.pixel_id}>{p.name}</option>)}
                            </select>
                          </Field>
                          <Field label={t("Identiti")}>
                            <select className="input" value={x.identity_id} onChange={(e) => setPerField(key, "identity_id", e.target.value)}>
                              <option value="">{t("Padan automatik")}</option>
                              {(ctx?.identities ?? []).filter((p) => p.identity_type !== "CUSTOMIZED_USER").map((p) => <option key={`${p.identity_type}:${p.identity_id}`} value={p.identity_id}>{p.username ? `@${p.username}` : p.name}</option>)}
                            </select>
                          </Field>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {src && mode === "custom" && (
        <Card title={num(t("Jadual"))}>
          <div className="flex flex-wrap gap-4 text-xs text-ink">
            <label className="flex items-center gap-2"><input type="radio" name="copy-sched" checked={sched === "source"} onChange={() => setSched("source")} />{t("Guna jadual sumber")}</label>
            <label className="flex items-center gap-2"><input type="radio" name="copy-sched" checked={sched === "custom"} onChange={() => setSched("custom")} />{t("Jadual tersuai")}</label>
          </div>
          {sched === "custom" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("Mula (waktu Malaysia)")} req><input type="datetime-local" className="input" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
              <Field label={t("Tamat (pilihan)")} hint={t("Wajib jika ad group guna bajet sepanjang hayat.")}><input type="datetime-local" className="input" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
            </div>
          )}
        </Card>
      )}

      {src && (
        <Card title={num(t("Pilihan salinan"))}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("Status selepas salin")}>
              <select className="input" value={status} onChange={(e) => setStatus(e.target.value as "DISABLE" | "ENABLE")}>
                <option value="DISABLE">{t("Dijeda (Disyorkan)")}</option>
                <option value="ENABLE">{t("Aktif")}</option>
              </select>
            </Field>
            {!targetExisting && (
              <Field label={t("Pembersihan kegagalan")}>
                <label className="flex items-start gap-2 rounded-xl border border-line bg-white px-3 py-2 text-xs text-ink">
                  <input type="checkbox" className="mt-0.5" checked={cleanup} onChange={(e) => setCleanup(e.target.checked)} />
                  <span>{t("Padam jika tiada iklan berjaya dicipta")}</span>
                </label>
              </Field>
            )}
          </div>
          <p className="text-[11px] text-muted-fg">
            {targetExisting
              ? t("Ad group baharu dicipta dalam kempen sedia ada dengan status yang dipilih.")
              : t("Kempen baharu dicipta dijeda dahulu; ia dihidupkan hanya selepas sekurang-kurangnya satu iklan berjaya. Nama salinan diberi akhiran rawak 4 aksara.")}
          </p>
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <span className="text-xs text-muted-fg">{mode === "adgroup" ? t("{n} ad group × {k} salinan", { n: groups.length, k: groupCopies }) : t("{n} salinan", { n: total })}</span>
        <button type="button" className="btn" disabled={!src || !camps.data} onClick={preview}>{t("Pratonton salinan")}</button>
      </div>
    </div>
  );
}
