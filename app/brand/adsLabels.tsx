"use client";

/* Label (key ads-labels) — AdRate A8 "Labels": name groups of TTAM ad accounts. Peraturan Auto can target a label;
   its accounts are read again every time the rule runs. Nothing here writes to TikTok. */

import { useEffect, useMemo, useState } from "react";
import { Inbox, Link2, Loader2, Pencil, Plus, Search, Tag, Trash2, Users, X } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { ErrorBox, Loading, useJson } from "./kit";
import { Dialog, myt } from "./gmvRules";
import { confirmDialog, toast } from "@/lib/swal";
import { RULE_LABEL_KEY } from "./ttRules";

const API = "/api/brand/ads/labels";
type Label = { id: number; name: string; created_name: string | null; created_at: string; advertiser_ids: string[]; rules: number };
type Account = { advertiser_id: string; advertiser_name: string; currency: string };
type Resp = { labels: Label[]; accounts: Account[]; connected: boolean; demo: boolean; can_edit: boolean };
const NAME_MAX = 60;

async function post<T = any>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : `HTTP ${r.status}`);
  return j as T;
}

export function AdsLabelsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const { data, loading, error, reload } = useJson<Resp>(API);
  const [q, setQ] = useState("");
  const [dlg, setDlg] = useState<null | { kind: "create" } | { kind: "rename"; l: Label } | { kind: "accounts"; l: Label } | { kind: "bind" }>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [gone, setGone] = useState<Set<number>>(new Set());
  useEffect(() => { setGone(new Set()); }, [data]);

  const labels = (data?.labels ?? []).filter((l) => !gone.has(l.id));
  const accounts = data?.accounts ?? [];
  const accName = useMemo(() => new Map(accounts.map((a) => [a.advertiser_id, a.advertiser_name])), [accounts]);
  const shown = labels.filter((l) => !q.trim() || l.name.toLowerCase().includes(q.trim().toLowerCase()));
  const edit = !!data?.can_edit;
  const labelsOf = (adv: string) => labels.filter((l) => l.advertiser_ids.includes(adv));
  const done = () => { setDlg(null); void reload(); };

  async function del(l: Label) {
    const ok = await confirmDialog({
      title: t("Padam label \"{n}\"?", { n: l.name }), danger: true, confirmText: t("Padam"), cancelText: t("Batal"),
      text: l.rules > 0
        ? t("{n} peraturan menyasarkan label ini. Label akan dibuang daripada sasaran peraturan tersebut, dan peraturan yang tiada sasaran lagi akan dimatikan.", { n: l.rules })
        : t("Akaun iklan tidak terjejas — hanya label ini dibuang."),
    });
    if (!ok) return;
    setBusy(`del${l.id}`);
    try {
      const j = await post<{ rules: number }>({ op: "delete", id: l.id });
      setGone((g) => new Set(g).add(l.id));
      toast(j.rules ? t("Label dipadam · {n} peraturan dikemas kini", { n: j.rules }) : t("Label dipadam"));
      void reload();
    } catch (e: any) {
      toast(tx(String(e?.message || e)), "error");
    } finally {
      setBusy("");
    }
  }
  async function unbind(l: Label, adv: string) {
    setBusy(`ub${l.id}:${adv}`);
    try {
      await post({ op: "unbind", label_id: l.id, advertiser_id: adv });
      toast(t("Label \"{n}\" dibuang daripada akaun", { n: l.name }));
      await reload();
    } catch (e: any) {
      toast(tx(String(e?.message || e)), "error");
    } finally {
      setBusy("");
    }
  }

  if (loading && !data) return <div className="glass rounded-2xl p-4"><Loading /></div>;
  if (error) return <ErrorBox text={error} retry={reload} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
          <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari label")} aria-label={t("Cari label")} />
        </label>
        <span className="flex-1" />
        {edit && <button type="button" className="btn" onClick={() => setDlg({ kind: "create" })}><Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta Label")}</button>}
      </div>

      <div className="glass overflow-hidden rounded-2xl">
        {shown.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
                <tr>
                  <th className="px-3 py-3">{t("Nama Label")}</th>
                  <th className="px-3 py-3">{t("Akaun Dipautkan")}</th>
                  <th className="px-3 py-3">{t("Peraturan Dipautkan")}</th>
                  <th className="px-3 py-3">{t("Dicipta pada")}</th>
                  {edit && <th className="px-3 py-3 text-right">{t("Tindakan")}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {shown.map((l) => (
                  <tr key={l.id} className="align-top">
                    <td className="px-3 py-3">
                      <span className="chip inline-flex max-w-[260px] items-center gap-1 bg-violet-100 text-violet-900"><Tag className="h-3 w-3 shrink-0" aria-hidden="true" /><span className="truncate">{l.name}</span></span>
                    </td>
                    <td className="px-3 py-3">
                      <button type="button" disabled={!edit} onClick={() => setDlg({ kind: "accounts", l })}
                        title={l.advertiser_ids.map((a) => accName.get(a) ?? a).join("\n") || undefined}
                        className="inline-flex items-center gap-1 font-semibold tabular-nums text-primary enabled:hover:underline disabled:text-ink">
                        <Users className="h-3.5 w-3.5" aria-hidden="true" />{l.advertiser_ids.length}
                      </button>
                    </td>
                    <td className="px-3 py-3">
                      {l.rules > 0
                        ? <button type="button" className="inline-flex items-center gap-1 font-semibold tabular-nums text-primary hover:underline" onClick={() => { try { sessionStorage.setItem(RULE_LABEL_KEY, String(l.id)); } catch { /* private mode */ } goTab("ads-rules"); }}><Link2 className="h-3.5 w-3.5" aria-hidden="true" />{l.rules}</button>
                        : <span className="text-muted-fg">0</span>}
                    </td>
                    <td className="px-3 py-3 text-xs tabular-nums">{myt(l.created_at)}</td>
                    {edit && (
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <button type="button" className="btn-ghost !p-1.5" onClick={() => setDlg({ kind: "accounts", l })} aria-label={t("Pilih akaun")} title={t("Pilih akaun")}><Users className="h-4 w-4" aria-hidden="true" /></button>
                          <button type="button" className="btn-ghost !p-1.5" onClick={() => setDlg({ kind: "rename", l })} aria-label={t("Namakan semula")} title={t("Namakan semula")}><Pencil className="h-4 w-4" aria-hidden="true" /></button>
                          <button type="button" className="btn-ghost !p-1.5 !text-red-700" disabled={busy === `del${l.id}`} onClick={() => void del(l)} aria-label={t("Padam")} title={t("Padam")}>
                            {busy === `del${l.id}` ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Trash2 className="h-4 w-4" aria-hidden="true" />}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!shown.length && (
          <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100"><Inbox className="h-6 w-6 text-muted-fg" aria-hidden="true" /></span>
            <p className="text-sm font-semibold text-ink">{labels.length ? t("Tiada label sepadan") : t("Tiada label")}</p>
            <p className="max-w-md text-xs text-muted-fg">{t("Label mengumpul akaun iklan. Peraturan Auto boleh menyasarkan label — akaun yang diikat kemudian turut disemak.")}</p>
            {edit && !labels.length && <button type="button" className="btn-ghost mt-1" onClick={() => setDlg({ kind: "create" })}><Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta Label")}</button>}
          </div>
        )}
      </div>

      {/* Ad accounts with their labels; "Ikat Label" adds labels to the selected accounts. */}
      <section className="glass overflow-hidden rounded-2xl" aria-label={t("Akaun iklan")}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="flex-1 font-bold text-ink">{t("Akaun iklan")}</h2>
          {edit && accounts.length > 0 && (
            <>
              <span className="text-xs text-muted-fg">{t("{n} dipilih", { n: picked.size })}</span>
              <button type="button" className="btn-ghost" disabled={!picked.size || !labels.length} onClick={() => setDlg({ kind: "bind" })}
                title={!labels.length ? t("Cipta label dahulu") : undefined}>
                <Tag className="h-4 w-4" aria-hidden="true" />{t("Ikat Label")}
              </button>
            </>
          )}
        </div>
        {!accounts.length ? (
          <p className="px-4 py-6 text-sm text-muted-fg">{t("Sambung akaun iklan TikTok dahulu di tab Sambungan.")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold text-muted-fg">
                <tr>
                  {edit && (
                    <th className="w-8 px-3 py-3">
                      <input type="checkbox" className="h-4 w-4" aria-label={t("Pilih semua akaun")} checked={picked.size === accounts.length}
                        onChange={(e) => setPicked(e.target.checked ? new Set(accounts.map((a) => a.advertiser_id)) : new Set())} />
                    </th>
                  )}
                  <th className="px-3 py-3">{t("Akaun iklan")}</th>
                  <th className="px-3 py-3">{t("Mata wang")}</th>
                  <th className="px-3 py-3">{t("Label")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {accounts.map((a) => (
                  <tr key={a.advertiser_id} className="align-top">
                    {edit && (
                      <td className="px-3 py-3">
                        <input type="checkbox" className="h-4 w-4" aria-label={t("Pilih")} checked={picked.has(a.advertiser_id)}
                          onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(a.advertiser_id); else n.delete(a.advertiser_id); return n; })} />
                      </td>
                    )}
                    <td className="px-3 py-3">
                      <span className="pv block font-semibold text-ink">{a.advertiser_name}</span>
                      <span className="block text-xs text-muted-fg">{a.advertiser_id}</span>
                    </td>
                    <td className="px-3 py-3 text-xs">{a.currency}</td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1">
                        {labelsOf(a.advertiser_id).map((l) => (
                          <span key={l.id} className="chip inline-flex items-center gap-1 whitespace-nowrap bg-violet-100 text-violet-900">
                            <Tag className="h-3 w-3" aria-hidden="true" />{l.name}
                            {edit && (
                              <button type="button" className="-mr-1 rounded-full p-0.5 hover:bg-violet-200" disabled={busy === `ub${l.id}:${a.advertiser_id}`}
                                onClick={() => void unbind(l, a.advertiser_id)} aria-label={t("Buang label \"{n}\"", { n: l.name })}>
                                {busy === `ub${l.id}:${a.advertiser_id}` ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <X className="h-3 w-3" aria-hidden="true" />}
                              </button>
                            )}
                          </span>
                        ))}
                        {!labelsOf(a.advertiser_id).length && <span className="text-xs text-muted-fg">—</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dlg?.kind === "create" && <NameDialog onClose={() => setDlg(null)} onDone={done} />}
      {dlg?.kind === "rename" && <NameDialog label={dlg.l} onClose={() => setDlg(null)} onDone={done} />}
      {dlg?.kind === "accounts" && <AccountsDialog label={dlg.l} accounts={accounts} onClose={() => setDlg(null)} onDone={done} />}
      {dlg?.kind === "bind" && (
        <BindDialog labels={labels} advs={[...picked]} onClose={() => setDlg(null)} onDone={() => { setPicked(new Set()); done(); }} />
      )}
    </div>
  );
}

/** Cipta Label / Namakan semula. */
function NameDialog({ label, onClose, onDone }: { label?: Label; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const [name, setName] = useState(label?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const clean = name.trim();
  const can = !!clean && clean !== label?.name && !busy;
  async function go() {
    setBusy(true); setErr("");
    try {
      await post(label ? { op: "rename", id: label.id, name: clean } : { op: "create", name: clean });
      toast(label ? t("Label dinamakan semula") : t("Label dicipta"));
      onDone();
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={label ? t("Namakan semula label") : t("Cipta Label")} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={!can} onClick={() => void go()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Sahkan")}
        </button>
      </>}>
      {!label && <p className="mb-3 text-sm text-muted-fg">{t("Cipta label untuk mengumpul akaun iklan.")}</p>}
      <label className="block">
        <span className="text-sm font-semibold text-ink">{t("Nama label")}</span>
        <input className="input mt-1 w-full" value={name} maxLength={NAME_MAX} autoFocus onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && can) void go(); }} />
        <span className="mt-1 block text-right text-xs tabular-nums text-muted-fg">{clean.length}/{NAME_MAX}</span>
      </label>
      {err && <p className="mt-2 text-sm text-danger" role="alert">{err}</p>}
    </Dialog>
  );
}

/** Exactly which accounts carry one label. */
function AccountsDialog({ label, accounts, onClose, onDone }: { label: Label; accounts: Account[]; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const [sel, setSel] = useState<Set<string>>(() => new Set(label.advertiser_ids));
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const list = accounts.filter((a) => !q || `${a.advertiser_name} ${a.advertiser_id}`.toLowerCase().includes(q.toLowerCase()));
  const same = sel.size === label.advertiser_ids.length && label.advertiser_ids.every((a) => sel.has(a));
  async function save() {
    setBusy(true); setErr("");
    try {
      await post({ op: "set_accounts", id: label.id, advertiser_ids: [...sel] });
      toast(t("Akaun label \"{n}\" dikemas kini", { n: label.name }));
      onDone();
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("Akaun bagi label \"{n}\"", { n: label.name })} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy || same} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Simpan")}
        </button>
      </>}>
      {label.rules > 0 && <p className="mb-2 rounded-lg bg-violet-50 px-3 py-2 text-xs text-violet-900">{t("{n} peraturan menyasarkan label ini — perubahan akaun berkuat kuasa pada semakan seterusnya.", { n: label.rules })}</p>}
      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
        <input className="input min-h-[40px] w-full !py-1.5 !pl-8 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari akaun iklan")} aria-label={t("Cari akaun iklan")} />
      </div>
      <p className="mb-1 text-xs text-muted-fg">{t("{n} dipilih", { n: sel.size })}</p>
      <ul className="max-h-72 divide-y divide-line/60 overflow-y-auto rounded-xl border border-line">
        {list.map((a) => (
          <li key={a.advertiser_id}>
            <label className="flex cursor-pointer items-start gap-2 px-3 py-2 text-sm hover:bg-slate-50">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={sel.has(a.advertiser_id)}
                onChange={() => setSel((s) => { const n = new Set(s); if (n.has(a.advertiser_id)) n.delete(a.advertiser_id); else n.add(a.advertiser_id); return n; })} />
              <span className="min-w-0 flex-1">
                <span className="pv block truncate font-semibold text-ink">{a.advertiser_name}</span>
                <span className="block text-xs text-muted-fg">{a.advertiser_id} · {a.currency}</span>
              </span>
            </label>
          </li>
        ))}
        {!list.length && <li className="px-3 py-4 text-center text-xs text-muted-fg">{t("Tiada akaun iklan sepadan.")}</li>}
      </ul>
      {err && <p className="mt-2 text-sm text-danger" role="alert">{err}</p>}
    </Dialog>
  );
}

/** Ikat Label: add one or more labels to the selected accounts (existing labels stay). Also opened from Kempen. */
export function BindDialog({ labels, advs, onClose, onDone }: { labels: { id: number; name: string }[]; advs: string[]; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function go() {
    setBusy(true); setErr("");
    try {
      await post({ op: "bind", label_ids: [...sel], advertiser_ids: advs });
      toast(t("{a} label diikat pada {b} akaun", { a: sel.size, b: advs.length }));
      onDone();
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={t("Ikat Label")} onClose={onClose}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
        <button type="button" className="btn" disabled={busy || !sel.size} onClick={() => void go()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Sahkan")}
        </button>
      </>}>
      <p className="mb-3 text-sm text-muted-fg">{t("Tambah label pada {n} akaun dipilih. Label sedia ada pada akaun itu kekal.", { n: advs.length })}</p>
      <div className="flex flex-wrap gap-1.5">
        {labels.map((l) => {
          const on = sel.has(l.id);
          return (
            <button key={l.id} type="button" aria-pressed={on}
              onClick={() => setSel((s) => { const n = new Set(s); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${on ? "border-violet-400 bg-violet-100 text-violet-900" : "border-line bg-white text-ink hover:bg-slate-50"}`}>
              <Tag className="h-3 w-3" aria-hidden="true" />{l.name}
            </button>
          );
        })}
      </div>
      {err && <p className="mt-2 text-sm text-danger" role="alert">{err}</p>}
    </Dialog>
  );
}
