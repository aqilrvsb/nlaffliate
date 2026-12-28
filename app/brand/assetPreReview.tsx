"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock, Film, Image as ImageIcon, Link2, Loader2, RefreshCw, ShieldCheck, Type, X, XCircle } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { ErrorBox, Loading, Note, useJson } from "./kit";
import { acctLabel, type ScopeAccount } from "./iklan";
import { getJson } from "./gmvCreate";

/**
 * Aset → Pra-semak Kreatif (lib/adsPreReview.ts): send up to 5 videos / images / ad texts / landing URLs to TikTok's
 * creative pre-review (Malaysia) BEFORE they go into a campaign or GMV Max, and read the verdict ~5 minutes later.
 * Changes nothing in the ad account.
 */

const API = "/api/brand/ads/prereview";
type ScopeResp = { bid: number; accounts: ScopeAccount[] };
type MatType = "VIDEO" | "IMAGE" | "AD_TEXT" | "LANDING_PAGE_URL";
type Material = { material_type: MatType; material_id: string; label?: string };
type MatResult = { material_type: string; material_id: string; label: string | null; verdict: "pass" | "reject" | "review" | "unknown"; status: string; reasons: string[]; suggestions: string[] };
type PreTask = { task_id: string; is_ecommerce: boolean; created: string; status: "processing" | "done" | "failed"; materials: Material[]; results: MatResult[]; raw_status: string | null; error: string | null };
type VideoRow = { video_id: string; name: string; poster: string | null; pending?: boolean };
type ImageRow = { image_id: string; url: string | null };

const TYPE_TXT: Record<string, string> = { VIDEO: "Video", IMAGE: "Gambar", AD_TEXT: "Teks iklan", LANDING_PAGE_URL: "URL laman pendaratan" };
const TYPE_ICON = { VIDEO: Film, IMAGE: ImageIcon, AD_TEXT: Type, LANDING_PAGE_URL: Link2 } as const;

export function AssetPreReviewTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope");
  const [adv, setAdv] = useState("");
  const [tasks, setTasks] = useState<PreTask[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState<Material[]>([]);
  const [ecom, setEcom] = useState(false);
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [picker, setPicker] = useState<"" | "videos" | "images">("");
  const [rows, setRows] = useState<{ videos?: VideoRow[]; images?: ImageRow[] } | null>(null);
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState("");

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
      setTasks((await getJson<{ tasks: PreTask[] }>(`${API}?advertiser_id=${encodeURIComponent(adv)}`)).tasks);
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      setBusy(false);
    }
  }, [adv, t, tx]);
  useEffect(() => { setTasks(null); setPicked([]); setRows(null); if (adv) load(); }, [adv, load]);

  const openPicker = async (p: "videos" | "images") => {
    setPicker(p); setRows(null);
    try {
      const d = await getJson<any>(`/api/brand/ads/wizard?part=${p}&advertiser_id=${encodeURIComponent(adv)}`);
      setRows(p === "videos" ? { videos: (d.videos as VideoRow[]).filter((v) => !v.pending) } : { images: d.images as ImageRow[] });
    } catch (e: any) {
      setRows({}); setSendErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    }
  };
  const add = (m: Material) => setPicked((p) => (p.length >= 5 || p.some((x) => x.material_type === m.material_type && x.material_id === m.material_id) ? p : [...p, m]));
  const send = async () => {
    setSending(true); setSendErr("");
    try {
      const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ advertiser_id: adv, materials: picked, is_ecommerce: ecom }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menghantar semakan."));
      setPicked([]); setText(""); setUrl("");
      setTasks((x) => [d.task, ...(x ?? [])]);
    } catch (e: any) {
      setSendErr(e?.message || t("Gagal menghantar semakan."));
    } finally {
      setSending(false);
    }
  };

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

  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-4">
        <label className="block max-w-xl">
          <span className="label">{t("Akaun iklan")}</span>
          <select className="input" value={adv} onChange={(e) => setAdv(e.target.value)}>
            <option value="">{t("Pilih akaun iklan")}</option>
            {data.accounts.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
          </select>
        </label>
        <Note>{t("Semak video, gambar, teks iklan atau URL dengan polisi iklan TikTok (Malaysia) SEBELUM digunakan — elak iklan ditolak selepas kempen dibina. Keputusan biasanya siap dalam ~5 minit. Tiada apa-apa diubah dalam akaun iklan.")}</Note>
      </div>

      {adv && (
        <div className="card space-y-3 p-4">
          <h3 className="font-semibold text-ink">{t("Bahan untuk disemak")} · {picked.length}/5</h3>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost" disabled={picked.length >= 5} onClick={() => openPicker("videos")}><Film className="h-4 w-4" aria-hidden="true" />{t("Tambah video")}</button>
            <button type="button" className="btn-ghost" disabled={picked.length >= 5} onClick={() => openPicker("images")}><ImageIcon className="h-4 w-4" aria-hidden="true" />{t("Tambah gambar")}</button>
          </div>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { add({ material_type: "AD_TEXT", material_id: text.trim() }); setText(""); } }}>
            <input className="input min-w-[16rem] flex-1" maxLength={100} placeholder={t("Teks iklan (maksimum 100 aksara)")} value={text} onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="btn-ghost" disabled={!text.trim() || picked.length >= 5}><Type className="h-4 w-4" aria-hidden="true" />{t("Tambah teks")}</button>
          </form>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (/^https?:\/\//i.test(url.trim())) { add({ material_type: "LANDING_PAGE_URL", material_id: url.trim() }); setUrl(""); } }}>
            <input className="input min-w-[16rem] flex-1" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
            <button type="submit" className="btn-ghost" disabled={!/^https?:\/\//i.test(url.trim()) || picked.length >= 5}><Link2 className="h-4 w-4" aria-hidden="true" />{t("Tambah URL")}</button>
          </form>
          {picked.length > 0 && (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {picked.map((m) => {
                const I = TYPE_ICON[m.material_type];
                return (
                  <li key={`${m.material_type}:${m.material_id}`} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <I className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />
                    <span className="text-xs text-muted-fg">{t(TYPE_TXT[m.material_type])}</span>
                    <span className="pv min-w-0 flex-1 truncate">{m.label || m.material_id}</span>
                    <button type="button" className="btn-ghost !p-1" aria-label={t("Buang")} onClick={() => setPicked((p) => p.filter((x) => x !== m))}><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
                  </li>
                );
              })}
            </ul>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={ecom} onChange={(e) => setEcom(e.target.checked)} />{t("Untuk GMV Max / iklan katalog (e-dagang)")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn" disabled={!picked.length || sending} onClick={send}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4" aria-hidden="true" />}{t("Hantar untuk pra-semak")}
            </button>
            {sendErr && <span className="text-sm text-red-700">{sendErr}</span>}
          </div>
        </div>
      )}

      {err && <ErrorBox text={err} retry={load} />}
      {tasks && (
        <div className="card space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold text-ink">{t("Semakan terkini")}</h3>
            <button type="button" className="btn-ghost" disabled={busy} onClick={load}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
            </button>
          </div>
          {!tasks.length ? <p className="text-sm text-muted-fg">{t("Belum ada semakan untuk akaun iklan ini.")}</p> : (
            <ul className="space-y-3">
              {tasks.map((k) => (
                <li key={k.task_id} className="rounded-lg border border-line p-3">
                  <p className="flex flex-wrap items-center gap-2 text-xs text-muted-fg">
                    {k.status === "processing" ? <Clock className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" /> : k.status === "failed" ? <XCircle className="h-3.5 w-3.5 text-red-600" aria-hidden="true" /> : <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />}
                    <span>{k.status === "processing" ? t("Sedang disemak (~5 minit)") : k.status === "failed" ? t("Semakan gagal") : t("Siap")}</span>
                    <span>· {k.created}</span>{k.is_ecommerce && <span>· {t("e-dagang")}</span>}
                    {k.error && <span className="text-red-700">· {tx(k.error)}</span>}
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {/* TikTok answers per material (text first, videos later): show each answer, keep the rest as "in review". */}
                    {k.materials.map((m) => k.results.find((x) => x.material_type === m.material_type && x.material_id === m.material_id)
                      ?? { ...m, label: m.label ?? null, verdict: "review" as const, status: "", reasons: [], suggestions: [] })
                      .concat(k.results.filter((x) => !k.materials.some((m) => m.material_type === x.material_type && m.material_id === x.material_id)))
                      .map((r) => (
                      <li key={`${r.material_type}:${r.material_id}`} className="text-sm">
                        <p className="flex items-center gap-2">
                          {r.verdict === "pass" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                            : r.verdict === "reject" ? <XCircle className="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                            : <Clock className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />}
                          <span className="text-xs text-muted-fg">{t(TYPE_TXT[r.material_type] ?? r.material_type)}</span>
                          <span className="pv min-w-0 flex-1 truncate">{r.label || r.material_id}</span>
                          <b className={r.verdict === "pass" ? "text-emerald-700" : r.verdict === "reject" ? "text-red-700" : "text-amber-700"}>
                            {r.verdict === "pass" ? t("Lulus") : r.verdict === "reject" ? t("Ditolak") : r.verdict === "review" ? t("Menunggu") : r.status || "—"}
                          </b>
                        </p>
                        {r.reasons.length > 0 && <ul className="ml-6 list-disc text-xs text-red-800">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
                        {r.suggestions.length > 0 && <ul className="ml-6 list-disc text-xs text-muted-fg">{r.suggestions.map((x) => <li key={x}>{x}</li>)}</ul>}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {picker && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
          <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-t-2xl bg-white sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h3 className="font-semibold text-ink">{picker === "videos" ? t("Pilih video") : t("Pilih gambar")}</h3>
              <button type="button" className="btn-ghost !p-1.5" onClick={() => setPicker("")} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              {!rows ? <Loading /> : picker === "videos" ? (
                !rows.videos?.length ? <p className="text-sm text-muted-fg">{t("Tiada video dalam akaun iklan ini.")}</p> : (
                  <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {rows.videos.map((v) => {
                      const on = picked.some((m) => m.material_type === "VIDEO" && m.material_id === v.video_id);
                      return (
                        <li key={v.video_id}>
                          <button type="button" className={`w-full rounded-lg border p-1.5 text-left ${on ? "border-primary bg-primary/5" : "border-line"}`} disabled={on || picked.length >= 5}
                            onClick={() => add({ material_type: "VIDEO", material_id: v.video_id, label: v.name })}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {v.poster ? <img src={v.poster} alt="" className="aspect-[9/16] w-full rounded object-cover" loading="lazy" referrerPolicy="no-referrer" /> : <span className="flex aspect-[9/16] w-full items-center justify-center rounded bg-slate-100"><Film className="h-5 w-5 text-muted-fg" aria-hidden="true" /></span>}
                            <span className="pv mt-1 block truncate text-xs">{v.name}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : (
                !rows.images?.length ? <p className="text-sm text-muted-fg">{t("Tiada gambar dalam akaun iklan ini.")}</p> : (
                  <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                    {rows.images.map((im) => {
                      const on = picked.some((m) => m.material_type === "IMAGE" && m.material_id === im.image_id);
                      return (
                        <li key={im.image_id}>
                          <button type="button" className={`w-full rounded-lg border p-1 ${on ? "border-primary bg-primary/5" : "border-line"}`} disabled={on || picked.length >= 5}
                            onClick={() => add({ material_type: "IMAGE", material_id: im.image_id, label: im.image_id })}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {im.url ? <img src={im.url} alt="" className="aspect-square w-full rounded object-cover" loading="lazy" referrerPolicy="no-referrer" /> : <span className="flex aspect-square w-full items-center justify-center rounded bg-slate-100"><ImageIcon className="h-5 w-5 text-muted-fg" aria-hidden="true" /></span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )
              )}
            </div>
            <div className="flex justify-end border-t border-line px-4 py-3"><button type="button" className="btn" onClick={() => setPicker("")}>{t("Selesai")}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
