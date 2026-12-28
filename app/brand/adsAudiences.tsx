"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, Plus, RefreshCw, Trash2, Users, X, XCircle } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { ErrorBox, Loading, Note, useJson, useEscClose } from "./kit";
import { AccessNote, useGateText, type AccessInfo } from "./adsAccessUi";
import { acctLabel, type ScopeAccount } from "./iklan";
import { getJson } from "./gmvCreate";

/**
 * Iklan TTAM → Audiens (lib/adsAudiences.ts): the ad account's custom audiences, plus rule audiences TikTok fills
 * itself (shop buyers, LIVE viewers, video viewers, ad engagers, Instant Form submitters) and lookalikes of them.
 * The pool these build is what an ad group then targets (or excludes). No customer list is uploaded and no lead /
 * buyer data is read. Reads only when the person opens the page; writes only on "Sahkan".
 */

const API = "/api/brand/ads/audiences";
type ScopeResp = { bid: number; auths: { id: string; demo: boolean; connected: string | null }[]; accounts: ScopeAccount[] };
type Gate = { allowed: boolean; reason: string | null; reasonKey?: string | null; mode: string; demo: boolean };
type AudRow = { id: string; name: string; type: string; size: number | null; valid: boolean | null; expired: boolean; created: string | null; expires: string | null; owner: boolean };
type AudType = { key: string; label: string; hint: string; events: { key: string; label: string }[]; days: number[]; closed?: string | null };
type ListResp = {
  advertiser_name: string; currency: string; demo: boolean; shops: number; audiences: AudRow[]; types: AudType[];
  sizes: { key: string; label: string }[]; gates: { create: Gate; lookalike: Gate; delete: Gate };
};
type Ident = { identity_id: string; identity_type: string; name: string; username: string | null; avatar: string | null };
type Source = { id: string; label: string; when: string | null };
type Op = "create" | "lookalike" | "delete";
type Preview = { before: Record<string, unknown> | null; after: Record<string, unknown>; warnings: string[]; gate: Gate; access?: AccessInfo };
type Result = { status: "dry_run" | "ok" | "error" | "blocked"; code: number | null; message: string | null; verified: unknown };

const fmtN = (n: number | null) => (n == null ? "—" : new Intl.NumberFormat("en-MY").format(Math.round(n)));
const TYPE_TXT: Record<string, string> = {
  TIKTOK_SHOP: "Aktiviti kedai TikTok Shop", ENGAGEMENT_LIVE_VIDEO: "Penonton LIVE", ENGAGEMENT_ORGANIC_VIDEO: "Penonton video organik",
  ENGAGEMENT: "Interaksi iklan", LEAD_GENERATION: "Pengisi Instant Form", LOOKALIKE: "Lookalike", CUSTOMER_FILE: "Fail pelanggan",
  PIXEL: "Pelawat laman web", APP: "Aktiviti aplikasi", BUSINESS_ACCOUNT: "Akaun perniagaan", OFFLINE: "Aktiviti luar talian",
};
/** TikTok's list names types in words ("Engagement Audience", "Lookalike Audience", …), the API in enums. */
const TYPE_RX: [RegExp, string][] = [
  [/lookalike/i, "Lookalike"], [/customer|file/i, "Fail pelanggan"], [/shop/i, "Aktiviti kedai TikTok Shop"], [/live/i, "Penonton LIVE"],
  [/organic|video/i, "Penonton video organik"], [/lead/i, "Pengisi Instant Form"], [/business/i, "Akaun perniagaan"], [/offline/i, "Aktiviti luar talian"],
  [/pixel|website|web/i, "Pelawat laman web"], [/\bapp\b/i, "Aktiviti aplikasi"], [/engage/i, "Interaksi iklan"],
];
const typeText = (s: string) => TYPE_TXT[s.toUpperCase().replace(/[\s-]+/g, "_")] ?? TYPE_RX.find(([rx]) => rx.test(s))?.[1] ?? s;
const FIELD_TXT: Record<string, string> = {
  name: "Nama audiens", type: "Jenis", event: "Tindakan", days: "Tempoh", shops: "Kedai", identity: "Akaun TikTok", sources: "Sumber dipilih",
  source: "Audiens sumber", size: "Saiz", include_source: "Masukkan audiens sumber", location: "Lokasi", deleted: "Padam",
};

async function postJson(body: Record<string, unknown>) {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, d };
}

export function AdsAudiencesTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope");
  const [adv, setAdv] = useState("");
  const [list, setList] = useState<ListResp | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [modal, setModal] = useState<"" | "create" | "lookalike" | { del: AudRow }>("");

  useEffect(() => {
    const d = scope.data;
    if (!d) return;
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.ttam.${d.bid}`) || localStorage.getItem(`nl.iklan.scope.${d.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = d.accounts.find((x) => x.id === saved.adv) ?? (d.accounts.length === 1 ? d.accounts[0] : undefined);
    if (a) setAdv(a.id);
  }, [scope.data]);

  const load = useCallback(async () => {
    if (!adv) return;
    setBusy(true); setErr("");
    try {
      setList(await getJson<ListResp>(`${API}?advertiser_id=${encodeURIComponent(adv)}`));
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      setBusy(false);
    }
  }, [adv, t, tx]);
  useEffect(() => { setList(null); if (adv) load(); }, [adv, load]);

  if (scope.loading) return <Loading />;
  if (scope.error) return <ErrorBox text={scope.error} retry={scope.reload} />;
  const data = scope.data;
  if (!data?.accounts.length) {
    return (
      <div className="card space-y-3 p-4">
        <p className="text-sm text-ink">{t("Tiada akaun iklan TikTok disambung untuk brand ini.")}</p>
        <button type="button" className="btn" onClick={() => goTab("sambungan")}>{t("Pergi ke Sambungan")}</button>
      </div>
    );
  }
  const blockOf = (g?: Gate) => (!g ? t("Memuatkan…") : !g.allowed ? gateText(g.reasonKey, g.reason) : "");
  const cBlock = blockOf(list?.gates.create);
  const lBlock = blockOf(list?.gates.lookalike);
  // A lookalike seed: not itself a lookalike, not expired, and not known to be under TikTok's 1,000-person floor.
  const seeds = (list?.audiences ?? []).filter((a) => !/lookalike/i.test(a.type) && !a.expired && (a.size == null || a.size >= 1000));

  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-[16rem] flex-1">
            <span className="label">{t("Akaun iklan")}</span>
            <select className="input" value={adv} onChange={(e) => setAdv(e.target.value)}>
              <option value="">{t("Pilih akaun iklan")}</option>
              {data.accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
            </select>
          </label>
          <button type="button" className="btn-ghost" disabled={!adv || busy} onClick={load}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
          </button>
          <button type="button" className="btn" disabled={!list || !!cBlock} title={cBlock || undefined} onClick={() => setModal("create")}>
            <Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta audiens")}
          </button>
          <button type="button" className="btn-ghost" disabled={!list || !!lBlock || !seeds.length} title={lBlock || (!seeds.length ? t("Lookalike perlukan audiens sumber sekurang-kurangnya 1,000 orang.") : undefined)} onClick={() => setModal("lookalike")}>
            <Users className="h-4 w-4" aria-hidden="true" />{t("Cipta lookalike")}
          </button>
        </div>
        {cBlock && list && <p className="text-xs text-muted-fg">{cBlock}</p>}
        <Note>
          {t("Kolam audiens: kumpulkan orang yang sudah kenal brand anda — pembeli kedai, penonton LIVE, penonton video, orang yang berinteraksi dengan iklan — kemudian sasarkan mereka semula, atau besarkan kolam dengan lookalike (orang yang serupa). Pilih audiens ini di langkah Ad Group semasa Cipta Iklan.")}
        </Note>
        <Note>{t("TikTok mengisi audiens sendiri. Tiada senarai pelanggan dimuat naik dan tiada data pembeli dibaca — kita hanya nampak saiz audiens.")}</Note>
      </div>

      {err && <ErrorBox text={err} retry={load} />}

      {list && (
        <div className="card space-y-3 p-4">
          <h3 className="font-semibold text-ink">{t("Audiens akaun ini")} · {list.audiences.length}</h3>
          {busy && !list.audiences.length ? <Loading /> : !list.audiences.length ? (
            <p className="text-sm text-muted-fg">{t("Belum ada audiens dalam akaun iklan ini.")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-muted-fg">
                    <th className="py-2 pr-3 font-medium">{t("Nama audiens")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Jenis")}</th>
                    <th className="py-2 pr-3 text-right font-medium">{t("Saiz")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Status")}</th>
                    <th className="py-2 pr-3 font-medium">{t("Dicipta")}</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {list.audiences.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2 pr-3"><p className="pv font-medium text-ink">{a.name}</p><p className="text-xs text-muted-fg">ID {a.id}{a.owner ? "" : ` · ${t("dikongsi")}`}</p></td>
                      <td className="py-2 pr-3">{t(typeText(a.type))}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{fmtN(a.size)}</td>
                      <td className="py-2 pr-3">
                        {a.expired ? <span className="text-red-700">{t("Tamat tempoh")}</span>
                          : a.valid === false ? <span className="text-amber-700" title={t("TikTok belum menandakan audiens ini sedia untuk digunakan (baru dicipta, masih diproses, atau terlalu kecil).")}>{t("Belum sedia")}</span>
                          : <span className="text-emerald-700">{t("Sedia")}</span>}
                      </td>
                      <td className="py-2 pr-3 text-xs text-muted-fg">{a.created ?? "—"}</td>
                      <td className="py-2 text-right">
                        {a.owner && (
                          <button type="button" className="btn-ghost !px-2.5 !py-1.5 text-xs !text-red-700" disabled={!list.gates.delete.allowed}
                            title={!list.gates.delete.allowed ? gateText(list.gates.delete.reasonKey, list.gates.delete.reason) : undefined}
                            onClick={() => setModal({ del: a })}>
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Padam")}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {modal === "create" && list && <CreateModal adv={adv} list={list} onClose={() => setModal("")} onDone={load} />}
      {modal === "lookalike" && list && <LookalikeModal adv={adv} list={list} seeds={seeds} onClose={() => setModal("")} onDone={load} />}
      {typeof modal === "object" && <DeleteModal adv={adv} row={modal.del} onClose={() => setModal("")} onDone={load} />}
    </div>
  );
}

/* ── Create a rule audience ──────────────────────────────────────── */

function CreateModal({ adv, list, onClose, onDone }: { adv: string; list: ListResp; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const [type, setType] = useState((list.types.find((x) => !x.closed) ?? list.types[0])?.key ?? "TIKTOK_SHOP");
  const spec = list.types.find((x) => x.key === type) ?? list.types[0];
  const [event, setEvent] = useState(spec?.events[0]?.key ?? "");
  const [days, setDays] = useState(30);
  const [name, setName] = useState("");
  const [idents, setIdents] = useState<Ident[] | null>(null);
  const [ident, setIdent] = useState("");
  const [sources, setSources] = useState<Source[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [review, setReview] = useState(false);
  useEscClose(onClose, busy);
  const needsIdent = type === "ENGAGEMENT_LIVE_VIDEO" || type === "ENGAGEMENT_ORGANIC_VIDEO";
  const kind = type === "ENGAGEMENT_LIVE_VIDEO" ? "live" : "video";

  // A new type: its first action, a period it allows, and a fresh source pick.
  useEffect(() => {
    if (!spec) return;
    setEvent(spec.events[0]?.key ?? "");
    setDays((d) => (spec.days.includes(d) ? d : spec.days[spec.days.length - 1]));
    setPicked([]); setSources(null);
  }, [type]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!needsIdent || idents) return;
    let gone = false;
    (async () => {
      setBusy(true); setErr("");
      try {
        const r = await getJson<{ identities: Ident[] }>(`${API}?part=identities&advertiser_id=${encodeURIComponent(adv)}`);
        if (!gone) { setIdents(r.identities); if (r.identities.length === 1) setIdent(`${r.identities[0].identity_type}:${r.identities[0].identity_id}`); }
      } catch (e: any) {
        if (!gone) setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
      } finally {
        if (!gone) setBusy(false);
      }
    })();
    return () => { gone = true; };
  }, [needsIdent, idents, adv, t, tx]);

  useEffect(() => {
    if (!needsIdent || !ident) return;
    let gone = false;
    const [itype, iid] = [ident.slice(0, ident.indexOf(":")), ident.slice(ident.indexOf(":") + 1)];
    (async () => {
      setBusy(true); setErr(""); setSources(null); setPicked([]);
      try {
        const r = await getJson<{ sources: Source[] }>(`${API}?part=sources&kind=${kind}&advertiser_id=${encodeURIComponent(adv)}&identity_id=${encodeURIComponent(iid)}&identity_type=${encodeURIComponent(itype)}`);
        if (!gone) setSources(r.sources);
      } catch (e: any) {
        if (!gone) setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
      } finally {
        if (!gone) setBusy(false);
      }
    })();
    return () => { gone = true; };
  }, [needsIdent, ident, kind, adv, t, tx]);

  const idObj = ident ? { identity_type: ident.slice(0, ident.indexOf(":")), identity_id: ident.slice(ident.indexOf(":") + 1) } : {};
  const value = { name: name.trim(), type, event, days, sources: picked, ...idObj };
  const missing = !name.trim() ? t("Nama audiens diperlukan.")
    : type === "TIKTOK_SHOP" && !list.shops ? t("Akaun iklan ini tiada kedai TikTok Shop yang dipadankan — sambung TikTok Shop di tab Sambungan.")
    : needsIdent && !ident ? t("Pilih akaun TikTok (identiti) yang ada dalam akaun iklan ini.")
    : needsIdent && !picked.length ? (kind === "live" ? t("Pilih sekurang-kurangnya satu LIVE.") : t("Pilih sekurang-kurangnya satu video."))
    : "";
  if (review) return <ReviewModal adv={adv} op="create" value={value} title={t("Cipta audiens")} onClose={onClose} onDone={onDone} />;

  return (
    <Shell title={t("Cipta audiens")} onClose={onClose} busy={busy}
      foot={(
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
          <button type="button" className="btn" disabled={!!missing || busy} title={missing || undefined} onClick={() => setReview(true)}>{t("Semak")}</button>
          {missing && <p className="w-full text-right text-xs text-muted-fg">{missing}</p>}
        </>
      )}>
      <label className="block">
        <span className="label">{t("Nama audiens")}</span>
        <input className="input" maxLength={128} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("cth. Pembeli kedai 180 hari")} />
      </label>
      <fieldset className="space-y-1.5">
        <legend className="label">{t("Jenis audiens")}</legend>
        {list.types.map((x) => (
          <label key={x.key} className={`flex items-start gap-2 rounded-lg border px-3 py-2 ${x.closed ? "cursor-not-allowed" : "cursor-pointer"} ${type === x.key ? "border-primary bg-primary/5" : "border-line"}`}>
            <input type="radio" className="mt-1" name="aud-type" checked={type === x.key} disabled={!!x.closed} onChange={() => setType(x.key)} />
            <span className={x.closed ? "opacity-60" : ""}><b className="text-ink">{x.label}</b><span className="block text-xs text-muted-fg">{x.hint}</span>
              {x.closed && <span className="mt-0.5 block text-xs text-amber-800">{x.closed}</span>}</span>
          </label>
        ))}
      </fieldset>
      {spec && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="label">{t("Tindakan")}</span>
            <select className="input" value={event} onChange={(e) => setEvent(e.target.value)}>
              {spec.events.map((e) => <option key={e.key} value={e.key}>{e.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="label">{t("Dalam tempoh")}</span>
            <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {spec.days.map((d) => <option key={d} value={d}>{t("{n} hari lepas", { n: d })}</option>)}
            </select>
          </label>
        </div>
      )}
      {type === "TIKTOK_SHOP" && <p className="text-xs text-muted-fg">{t("Kedai dipadankan")}: {list.shops}</p>}
      {needsIdent && (
        <div className="space-y-2">
          <label className="block">
            <span className="label">{t("Akaun TikTok")}</span>
            <select className="input" value={ident} onChange={(e) => setIdent(e.target.value)}>
              <option value="">{idents ? t("Pilih akaun TikTok") : t("Memuatkan…")}</option>
              {(idents ?? []).map((i) => <option key={`${i.identity_type}:${i.identity_id}`} value={`${i.identity_type}:${i.identity_id}`}>{i.username ? `@${i.username}` : i.name}</option>)}
            </select>
          </label>
          {idents && !idents.length && <p className="text-xs text-muted-fg">{t("Tiada akaun TikTok dalam akaun iklan ini.")}</p>}
          {sources && (
            <div>
              <p className="label">{kind === "live" ? t("Pilih LIVE (maksimum 10)") : t("Pilih video (maksimum 10)")} · {picked.length}/10</p>
              {!sources.length ? <p className="text-xs text-muted-fg">{kind === "live" ? t("Tiada LIVE dijumpai untuk akaun ini.") : t("Tiada video dijumpai untuk akaun ini.")}</p> : (
                <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                  {sources.map((s) => {
                    const on = picked.includes(s.id);
                    return (
                      <li key={s.id}>
                        <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
                          <input type="checkbox" checked={on} disabled={!on && picked.length >= 10}
                            onChange={() => setPicked((p) => (on ? p.filter((x) => x !== s.id) : [...p, s.id]))} />
                          <span className="pv min-w-0 flex-1 truncate">{s.label}</span>
                          {s.when && <span className="text-xs text-muted-fg">{s.when}</span>}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
      {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">{err}</p>}
    </Shell>
  );
}

/* ── Lookalike ───────────────────────────────────────────────────── */

function LookalikeModal({ adv, list, seeds, onClose, onDone }: { adv: string; list: ListResp; seeds: AudRow[]; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [src, setSrc] = useState(seeds[0]?.id ?? "");
  const [size, setSize] = useState("BALANCED");
  const [include, setInclude] = useState(false);
  const [name, setName] = useState("");
  const [review, setReview] = useState(false);
  useEscClose(onClose, false);
  const missing = !name.trim() ? t("Nama audiens diperlukan.") : !src ? t("Pilih audiens sumber daripada akaun iklan ini.") : "";
  const value = { name: name.trim(), source_id: src, size, include_source: include };
  if (review) return <ReviewModal adv={adv} op="lookalike" value={value} title={t("Cipta lookalike")} onClose={onClose} onDone={onDone} />;
  return (
    <Shell title={t("Cipta lookalike")} onClose={onClose} busy={false}
      foot={(
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
          <button type="button" className="btn" disabled={!!missing} title={missing || undefined} onClick={() => setReview(true)}>{t("Semak")}</button>
          {missing && <p className="w-full text-right text-xs text-muted-fg">{missing}</p>}
        </>
      )}>
      <label className="block">
        <span className="label">{t("Nama audiens")}</span>
        <input className="input" maxLength={128} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("cth. Lookalike pembeli (Seimbang)")} />
      </label>
      <label className="block">
        <span className="label">{t("Audiens sumber")}</span>
        <select className="input" value={src} onChange={(e) => setSrc(e.target.value)}>
          {seeds.map((a) => <option key={a.id} value={a.id}>{a.name} · {fmtN(a.size)}</option>)}
        </select>
      </label>
      <fieldset className="space-y-1.5">
        <legend className="label">{t("Saiz")}</legend>
        {list.sizes.map((s) => (
          <label key={s.key} className="flex items-center gap-2 text-sm">
            <input type="radio" name="lal-size" checked={size === s.key} onChange={() => setSize(s.key)} />{s.label}
          </label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />{t("Masukkan audiens sumber sekali")}
      </label>
      <p className="text-xs text-muted-fg">{t("Lokasi: Malaysia · Penempatan: TikTok · Semua telefon")}</p>
    </Shell>
  );
}

/* ── Delete (type the name to confirm) ───────────────────────────── */

function DeleteModal({ adv, row, onClose, onDone }: { adv: string; row: AudRow; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const [review, setReview] = useState(false);
  useEscClose(onClose, false);
  if (review) return <ReviewModal adv={adv} op="delete" value={{ id: row.id, confirm_name: typed }} title={t("Padam audiens")} onClose={onClose} onDone={onDone} />;
  return (
    <Shell title={t("Padam audiens")} onClose={onClose} busy={false}
      foot={(
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
          <button type="button" className="btn !bg-red-600" disabled={typed.trim() !== row.name} onClick={() => setReview(true)}>{t("Semak")}</button>
        </>
      )}>
      <p className="text-sm text-ink">{t("Taip nama audiens untuk mengesahkan:")} <b className="pv">{row.name}</b></p>
      <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} />
    </Shell>
  );
}

/* ── Shared ──────────────────────────────────────────────────────── */

function Shell({ title, onClose, busy, foot, children }: { title: string; onClose: () => void; busy: boolean; foot: React.ReactNode; children: React.ReactNode }) {
  const t = useT();
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-2xl bg-white sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h3 className="font-semibold text-ink">{title}</h3>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} disabled={busy} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-sm">{children}</div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">{foot}</div>
      </div>
    </div>
  );
}

function Summary({ before, after }: { before: Record<string, unknown> | null; after: Record<string, unknown> }) {
  const t = useT();
  const show = (k: string, v: unknown) =>
    k === "days" ? t("{n} hari lepas", { n: Number(v) })
      : k === "include_source" ? (v ? t("Ya") : t("Tidak"))
      : k === "deleted" ? t("Ya")
      : k === "shops" || k === "sources" ? String(v)
      : typeof v === "string" ? t(v) : String(v ?? "—");
  const rows = Object.entries(after);
  return (
    <div className="space-y-1.5">
      {before && Object.keys(before).length > 0 && (
        <div className="rounded-lg bg-slate-50 px-3 py-2">
          <p className="text-xs font-semibold text-muted-fg">{t("Audiens")}</p>
          <p className="pv font-medium text-ink">{String(before.name ?? "")}{before.size != null ? ` · ${fmtN(Number(before.size))}` : ""}</p>
        </div>
      )}
      {rows.map(([k, v]) => (
        <div key={k} className="rounded-lg bg-slate-50 px-3 py-2">
          <p className="text-xs font-semibold text-muted-fg">{t(FIELD_TXT[k] ?? k)}</p>
          <p className={`font-medium text-ink ${k === "name" || k === "source" || k === "identity" ? "pv" : ""}`}>{show(k, v)}</p>
        </div>
      ))}
    </div>
  );
}

function ReviewModal({ adv, op, value, title, onClose, onDone }: {
  adv: string; op: Op; value: Record<string, unknown>; title: string; onClose: () => void; onDone: () => void;
}) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const [pv, setPv] = useState<Preview | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState("");
  useEscClose(onClose, busy);
  useEffect(() => {
    let gone = false;
    (async () => {
      const { ok, d } = await postJson({ step: "preview", advertiser_id: adv, op, value });
      if (gone) return;
      if (!ok) setErr(typeof d.error === "string" ? tx(d.error) : t("Gagal menyemak perubahan."));
      else setPv(d);
      setBusy(false);
    })();
    return () => { gone = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const commit = async () => {
    setBusy(true); setErr("");
    try {
      const { d } = await postJson({ step: "commit", advertiser_id: adv, op, value });
      if (!d.result) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menghantar perubahan."));
      setRes(d.result); onDone();
    } catch (e: any) {
      setErr(e?.message || t("Gagal menghantar perubahan."));
    } finally {
      setBusy(false);
    }
  };
  const blocked = pv && !pv.gate.allowed ? gateText(pv.gate.reasonKey, pv.gate.reason) : "";
  const denied = pv?.access?.decision === "deny";
  const okText = op === "delete" ? t("Audiens dipadam di TikTok.") : t("Audiens dicipta di TikTok. TikTok mengambil masa sehingga 48 jam untuk mengisinya.");
  return (
    <Shell title={title} onClose={onClose} busy={busy}
      foot={res ? <button type="button" className="btn" onClick={onClose}>{t("Tutup")}</button> : (
        <>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>
          <button type="button" className={op === "delete" ? "btn !bg-red-600" : "btn"} disabled={busy || !pv || !!blocked || denied} onClick={commit}>
            {busy && pv && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{op === "delete" ? t("Sahkan padam") : t("Sahkan cipta")}
          </button>
          {blocked && <p className="w-full text-right text-xs text-muted-fg">{blocked}</p>}
        </>
      )}>
      {busy && !pv && !res && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Menyemak…")}</p>}
      {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-900">{err}</p>}
      {pv && !res && (
        <>
          <Summary before={pv.before} after={pv.after} />
          {pv.access && <AccessNote access={pv.access} />}
          {pv.warnings.length > 0 && (
            <ul className="space-y-1 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
              {pv.warnings.map((w) => <li key={w}>• {w}</li>)}
            </ul>
          )}
          <p className="text-xs text-muted-fg">{t("Mod")}: {pv.gate.demo || pv.gate.mode === "dry_run" ? t("Ujian (dry run) — tidak dihantar ke TikTok") : t("Langsung ke TikTok")}</p>
        </>
      )}
      {res && (
        <p className={`flex items-start gap-2 rounded-lg px-3 py-2 ${res.status === "error" || res.status === "blocked" ? "bg-red-50 text-red-900" : "bg-emerald-50 text-emerald-900"}`}>
          {res.status === "error" || res.status === "blocked" ? <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
          <span>
            {res.status === "ok" ? okText
              : res.status === "dry_run" ? t("Ujian sahaja (dry run) — direkod dalam log, tidak dihantar ke TikTok.")
              : res.message ? tx(res.message) : t("Gagal menghantar perubahan.")}
            {res.code != null && res.status === "error" ? ` (${res.code})` : ""}
          </span>
        </p>
      )}
    </Shell>
  );
}
