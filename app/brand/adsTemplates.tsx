"use client";

/* Templat (key ads-templates) — AdRate A7 "Templates": the ad settings saved from Cipta Iklan
   ("Simpan sebagai templat" = full, "Simpan Sasaran" = targeting), listed for reuse.
   "Guna" opens Cipta Iklan and fills the form once an ad account's form is ready (USE_TPL_KEY). */

import { useEffect, useMemo, useState } from "react";
import { FileText, Inbox, Loader2, Pencil, Plus, Search, Target, Trash2, Wand2 } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { ErrorBox, Loading, useJson } from "./kit";
import { Dialog, myt } from "./gmvRules";
import { USE_TPL_KEY, type Tpl } from "./adsCreatePage";
import { AGE_GROUPS, GENDERS, OBJ } from "@/lib/adsWizardSpec";
import { confirmDialog, toast } from "@/lib/swal";

const API = "/api/brand/ads/wizard";
type Kind = "" | "full" | "targeting";

async function post<T = any>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : `HTTP ${r.status}`);
  return j as T;
}

/** One line that says what a template holds, so two templates can be told apart without opening them. */
/** Names for regions saved before templates stored their names (Malaysia, the usual target). */
const REGION_NAMES: Record<string, string> = { "1733045": "Malaysia" };
const short = (xs: string[]) => (xs.length > 3 ? `${xs.slice(0, 3).join(", ")} +${xs.length - 3}` : xs.join(", "));

function summary(x: Tpl, t: ReturnType<typeof useT>): string {
  const p = x.payload ?? {};
  const g = x.kind === "targeting" ? p : p.adgroup ?? {};
  const parts: string[] = [];
  if (x.kind === "full") {
    const o = OBJ[p.objective as keyof typeof OBJ];
    if (o) parts.push(t(o.label));
    parts.push(p.ad_type === "SMART_PLUS" ? "Smart+" : t("Manual"));
  }
  const nm = (x.payload?._names ?? {}) as { locations?: string[]; languages?: string[] };
  const locIds: string[] = Array.isArray(g.locations) ? g.locations : [];
  const locNames = locIds.map((id, i) => nm.locations?.[i] || REGION_NAMES[id] || "").filter(Boolean);
  if (locNames.length === locIds.length && locNames.length) parts.push(short(locNames));
  else if (locIds.length) parts.push(t("Wilayah: {n}", { n: locIds.length }));
  const langCodes: string[] = Array.isArray(g.languages) ? g.languages : [];
  if (langCodes.length) parts.push(nm.languages?.length === langCodes.length ? short(nm.languages) : t("Bahasa: {n}", { n: langCodes.length }));
  const gender = GENDERS.find((x2) => x2.key === g.gender);
  if (gender && gender.key !== "GENDER_UNLIMITED") parts.push(t(gender.label));
  const ages = (Array.isArray(g.ages) ? g.ages : []).map((a: string) => AGE_GROUPS.find((x2) => x2.key === a)?.label).filter(Boolean);
  if (ages.length) parts.push(t("Umur {a}", { a: ages.join(", ") }));
  return parts.join(" · ") || "—";
}

export function AdsTemplatesTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<{ templates: Tpl[] }>(`${API}?part=templates`);
  const [kind, setKind] = useState<Kind>("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(0);
  const [rename, setRename] = useState<Tpl | null>(null);
  // A deleted template leaves the list at once; cleared when fresh data arrives.
  const [gone, setGone] = useState<Set<number>>(new Set());
  useEffect(() => { setGone(new Set()); }, [data]);

  const all = (data?.templates ?? []).filter((x) => !gone.has(x.id));
  const rows = useMemo(
    () => all.filter((x) => (!kind || x.kind === kind) && (!q.trim() || x.name.toLowerCase().includes(q.trim().toLowerCase()))),
    [all, kind, q]
  );
  const count = (k: Kind) => all.filter((x) => !k || x.kind === k).length;

  function use(x: Tpl) {
    try { sessionStorage.setItem(USE_TPL_KEY, JSON.stringify(x)); } catch { /* private mode */ }
    goTab("ads-create");
  }
  async function del(x: Tpl) {
    const ok = await confirmDialog({
      title: t("Padam templat \"{n}\"?", { n: x.name }), text: t("Templat ini akan dipadam untuk semua pengguna brand ini."),
      confirmText: t("Padam"), cancelText: t("Batal"), danger: true,
    });
    if (!ok) return;
    setBusy(x.id);
    try {
      await post({ step: "delete_template", id: x.id });
      setGone((g) => new Set(g).add(x.id));
      toast(t("Templat dipadam"));
      void reload();
    } catch (e: any) {
      toast(tx(String(e?.message || e)), "error");
    } finally {
      setBusy(0);
    }
  }

  const tabs: { k: Kind; label: string }[] = [
    { k: "", label: "Semua" }, { k: "full", label: "Templat iklan" }, { k: "targeting", label: "Sasaran" },
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1" />
        <button type="button" className="btn" onClick={() => goTab("ads-create")}><Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta Iklan")}</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex gap-1 rounded-xl bg-slate-100 p-1">
          {tabs.map(({ k, label }) => (
            <button key={k || "all"} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${kind === k ? "bg-white text-ink shadow-sm" : "text-muted-fg hover:text-ink"}`}>
              {t(label)} <span className="tabular-nums text-xs text-muted-fg">{count(k)}</span>
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <label className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
          <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari nama templat")} aria-label={t("Cari nama templat")} />
        </label>
      </div>
      {error ? <ErrorBox text={error} retry={reload} /> : loading && !data ? <div className="glass rounded-2xl p-4"><Loading /></div> : (
        <div className="glass overflow-hidden rounded-2xl">
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
                  <tr>
                    <th className="px-3 py-3">{t("Nama Templat")}</th>
                    <th className="px-3 py-3">{t("Jenis")}</th>
                    <th className="px-3 py-3">{t("Ringkasan")}</th>
                    <th className="px-3 py-3">{t("Dicipta oleh")}</th>
                    <th className="px-3 py-3">{t("Dicipta pada")}</th>
                    <th className="px-3 py-3 text-right">{t("Tindakan")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/60">
                  {rows.map((x) => (
                    <tr key={x.id} className="align-top">
                      <td className="max-w-[260px] px-3 py-3 font-semibold text-ink"><span className="block truncate" title={x.name}>{x.name}</span></td>
                      <td className="px-3 py-3">
                        {x.kind === "full"
                          ? <span className="chip inline-flex items-center gap-1 whitespace-nowrap bg-primary/10 text-primary"><FileText className="h-3 w-3" aria-hidden="true" />{t("Templat iklan")}</span>
                          : <span className="chip inline-flex items-center gap-1 whitespace-nowrap bg-sky-100 text-sky-900"><Target className="h-3 w-3" aria-hidden="true" />{t("Sasaran")}</span>}
                      </td>
                      <td className="max-w-[300px] px-3 py-3 text-xs text-muted-fg">{summary(x, t)}</td>
                      <td className="px-3 py-3 text-xs">{x.created_by_name || "—"}</td>
                      <td className="px-3 py-3 text-xs tabular-nums">{myt(x.created_at)}</td>
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <button type="button" className="btn !py-1 text-xs" onClick={() => use(x)}><Wand2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Guna")}</button>
                          <button type="button" className="btn-ghost !p-1.5" onClick={() => setRename(x)} aria-label={t("Namakan semula")} title={t("Namakan semula")}>
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button type="button" className="btn-ghost !p-1.5 !text-red-700" disabled={busy === x.id} onClick={() => void del(x)} aria-label={t("Padam")} title={t("Padam")}>
                            {busy === x.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!rows.length && (
            <div className="flex flex-col items-center gap-2 px-4 py-14 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Inbox className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
              <p className="text-sm font-semibold text-ink">{all.length ? t("Tiada templat sepadan") : t("Tiada Templat")}</p>
              <p className="max-w-md text-xs text-muted-fg">
                {all.length ? t("Cuba jenis atau carian lain.")
                  : t("Templat dicipta dalam Cipta Iklan: klik \"Simpan sebagai templat\" selepas mencipta iklan, atau \"Simpan Sasaran\" di langkah Ad Group.")}
              </p>
              {!all.length && <button type="button" className="btn-ghost mt-1" onClick={() => goTab("ads-create")}>{t("Buka Cipta Iklan")}</button>}
            </div>
          )}
        </div>
      )}
      {rename && <RenameDialog x={rename} onClose={() => setRename(null)} onDone={() => { setRename(null); void reload(); }} />}
    </div>
  );
}

function RenameDialog({ x, onClose, onDone }: { x: Tpl; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const [name, setName] = useState(x.name);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const clean = name.trim();
  async function save() {
    setBusy(true); setErr("");
    try {
      await post({ step: "rename_template", id: x.id, name: clean });
      toast(t("Templat dinamakan semula"));
      onDone();
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("Namakan semula templat")} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy || !clean || clean === x.name} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Simpan")}
        </button>
      </>}>
      <label className="block">
        <span className="text-sm font-semibold text-ink">{t("Nama templat")}</span>
        <input className="input mt-1 w-full" value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && clean && clean !== x.name && !busy) void save(); }} />
        <span className="mt-1 block text-right text-xs tabular-nums text-muted-fg">{clean.length}/120</span>
      </label>
      {err && <p className="mt-2 text-sm text-danger">{err}</p>}
    </Dialog>
  );
}
