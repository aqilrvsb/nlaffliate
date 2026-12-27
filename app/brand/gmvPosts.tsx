"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Film, Link2, Loader2, Plus, RefreshCw, Search, Trash2, X, XCircle } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { ProductOpt } from "@/lib/adsCreate";
import { ErrorBox, Loading, Note, useJson, useEscClose } from "./kit";
import { BeforeAfter } from "./tabsAds";
import { AccessNote, useGateText, type AccessInfo } from "./adsAccessUi";
import { GmvNoAccount, acctLabel, pickCreateAccount, type ScopeAccount } from "./iklan";
import { getJson } from "./gmvCreate";

/**
 * GMV Max → Post Khas: shop-level customized posts (lib/adsCustomPosts.ts). Pick a video from the shop's TikTok
 * accounts, link ONE product to it; TikTok then adds the post by itself to every ACTIVE Product GMV Max campaign
 * that picks videos automatically and includes that product. Replaces campaign-level customized posts (TikTok
 * removes them on 15 Jan 2027). Reads only when the person opens the page; writes only on "Sahkan".
 */

type ScopeResp = { bid: number; auths: { id: string; demo: boolean; connected: string | null }[]; accounts: ScopeAccount[] };
type Gate = { allowed: boolean; reason: string | null; reasonKey?: string | null; mode: string; demo: boolean; notOpen?: boolean };
type Post = { item_id: string; text: string | null; cover: string | null; user_name: string | null; spus: string[]; gmv: number | null; views: number | null; post_time: string | null };
type Info = {
  source: "tiktok" | "demo" | "none"; note: string | null; currency: string; advertiser_name: string;
  store: { store_id: string; store_name: string; usable: boolean } | null; gates: { create: Gate; delete: Gate }; per_submit: number;
};
type PostsResp = Info & { posts: Post[]; page?: number; total_page?: number; total?: number | null; error?: string };
type VideosResp = Info & { videos: Post[]; page: number; total_page: number };
type ProductsResp = Info & { products: ProductOpt[]; page: number; total_page: number; total: number | null };
type Preview = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[]; gate: Gate; source: string; currency: string;
  request: { path: string; items: { item_id: string; spu: string }[] }; access?: AccessInfo;
};
type Result = { status: "dry_run" | "ok" | "error" | "blocked"; mode: string; code: number | null; message: string | null; requestId: string | null; verified: unknown };

const fmtN = (n: number | null) => (n == null ? "—" : new Intl.NumberFormat("en-MY").format(Math.round(n)));

async function postJson(body: Record<string, unknown>) {
  const r = await fetch("/api/brand/ads/gmv/custom-posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, d };
}

function Cover({ src }: { src: string | null }) {
  return src
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={src} alt="" className="h-16 w-12 shrink-0 rounded-md bg-slate-100 object-cover" loading="lazy" referrerPolicy="no-referrer" />
    : <span className="flex h-16 w-12 shrink-0 items-center justify-center rounded-md bg-slate-100"><Film className="h-4 w-4 text-muted-fg" aria-hidden="true" /></span>;
}

export function GmvPostsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope?for=gmv");
  const [adv, setAdv] = useState("");
  const [list, setList] = useState<PostsResp | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [kw, setKw] = useState("");
  const [adding, setAdding] = useState(false);
  const [del, setDel] = useState<{ item_id: string; spu: string; text: string | null } | null>(null);

  useEffect(() => {
    const d = scope.data;
    if (!d) return;
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.scope.${d.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = pickCreateAccount(d.accounts, saved.adv);
    if (a) setAdv(a.id);
  }, [scope.data]);

  const load = useCallback(async (keyword = "") => {
    if (!adv) return;
    setBusy(true); setErr("");
    try {
      setList(await getJson<PostsResp>(`/api/brand/ads/gmv/custom-posts?part=posts&advertiser_id=${encodeURIComponent(adv)}&keyword=${encodeURIComponent(keyword)}`));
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
  if (!data?.accounts.length) return <GmvNoAccount goTab={goTab} />;
  const gc = list?.gates.create;
  const createBlocked = !gc ? t("Memuatkan…") : !gc.allowed ? gateText(gc.reasonKey, gc.reason) : "";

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
          <button type="button" className="btn-ghost" disabled={!adv || busy} onClick={() => load(kw)}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
          </button>
          <button type="button" className="btn" disabled={!adv || !list?.store || !!createBlocked} onClick={() => setAdding(true)} title={createBlocked || undefined}>
            <Plus className="h-4 w-4" aria-hidden="true" />{t("Cipta post khas")}
          </button>
        </div>
        {createBlocked && list && <p className="text-xs text-muted-fg">{createBlocked}</p>}
        <Note>
          {t("Post khas memautkan SATU produk kepada video daripada akaun TikTok kedai. TikTok terus menambahnya ke setiap kempen Product GMV Max yang AKTIF (pilihan video automatik) yang ada produk itu — lebih banyak video beg kuning, lebih banyak tontonan dan jualan.")}
        </Note>
        <Note>{t("Ganti post khas peringkat kempen yang ditamatkan TikTok pada 15 Jan 2027.")}</Note>
        {list?.store && <p className="text-xs text-muted-fg">{t("Kedai")}: <b className="text-ink">{list.store.store_name}</b></p>}
      </div>

      {err && <ErrorBox text={err} retry={() => load(kw)} />}
      {list?.note && <Note>{list.note}</Note>}

      {list?.store && (
        <div className="card space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-ink">{t("Post khas kedai")}{list.total != null ? ` · ${list.total}` : ""}</h3>
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); load(kw); }}>
              <input className="input !w-56" placeholder={t("Cari kapsyen atau ID post")} value={kw} onChange={(e) => setKw(e.target.value)} />
              <button type="submit" className="btn-ghost" disabled={busy}><Search className="h-4 w-4" aria-hidden="true" />{t("Cari")}</button>
            </form>
          </div>
          {busy && !list.posts.length ? <Loading /> : !list.posts.length ? (
            <p className="text-sm text-muted-fg">{t("Belum ada post khas untuk kedai ini.")}</p>
          ) : (
            <ul className="divide-y divide-line">
              {list.posts.map((p) => (
                <li key={`${p.item_id}:${p.spus.join(",")}`} className="flex items-start gap-3 py-2.5">
                  <Cover src={p.cover} />
                  <div className="min-w-0 flex-1">
                    <p className="pv line-clamp-2 break-words text-sm font-medium text-ink">{p.text || p.item_id}</p>
                    <p className="mt-0.5 text-xs text-muted-fg">
                      {p.user_name ? `@${p.user_name} · ` : ""}{t("Post")} {p.item_id}
                      {p.spus.length ? ` · ${t("Produk")} ${p.spus.join(", ")}` : ""}
                    </p>
                    {(p.gmv != null || p.views != null) && (
                      <p className="text-xs text-muted-fg">{t("Tontonan")} {fmtN(p.views)}{p.gmv != null ? ` · GMV ${fmtN(p.gmv)}` : ""}</p>
                    )}
                  </div>
                  <button type="button" className="btn-ghost !px-2.5 !py-1.5 text-xs !text-red-700" disabled={!list.gates.delete.allowed || !p.spus.length}
                    title={!list.gates.delete.allowed ? gateText(list.gates.delete.reasonKey, list.gates.delete.reason) : undefined}
                    onClick={() => setDel({ item_id: p.item_id, spu: p.spus[0], text: p.text })}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />{t("Buang")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {adding && adv && <CreateModal adv={adv} perSubmit={list?.per_submit ?? 20} onClose={() => setAdding(false)} onDone={() => load(kw)} />}
      {del && adv && (
        <ReviewModal adv={adv} op="delete" items={[{ item_id: del.item_id, spu: del.spu }]} title={t("Buang post khas")}
          onClose={() => setDel(null)} onDone={() => load(kw)} />
      )}
    </div>
  );
}

/* ── Create: pick ONE product, then its eligible videos (TikTok lists eligibility per product) ── */

function CreateModal({ adv, perSubmit, onClose, onDone }: { adv: string; perSubmit: number; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const tx = useText();
  const [products, setProducts] = useState<ProductsResp | null>(null);
  const [prod, setProd] = useState<ProductOpt | null>(null);
  const [videos, setVideos] = useState<VideosResp | null>(null);
  const [vkw, setVkw] = useState("");
  const [pkw, setPkw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  useEscClose(onClose, busy);

  const loadProducts = useCallback(async (keyword = "") => {
    setBusy(true); setErr("");
    try {
      setProducts(await getJson<ProductsResp>(`/api/brand/ads/gmv/custom-posts?part=products&advertiser_id=${encodeURIComponent(adv)}&keyword=${encodeURIComponent(keyword)}`));
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      setBusy(false);
    }
  }, [adv, t, tx]);
  const loadVideos = useCallback(async (spu: string, keyword = "") => {
    setBusy(true); setErr("");
    try {
      setVideos(await getJson<VideosResp>(`/api/brand/ads/gmv/custom-posts?part=eligible&advertiser_id=${encodeURIComponent(adv)}&spu=${encodeURIComponent(spu)}&keyword=${encodeURIComponent(keyword)}`));
    } catch (e: any) {
      setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar."));
    } finally {
      setBusy(false);
    }
  }, [adv, t, tx]);
  useEffect(() => { loadProducts(); }, [loadProducts]);

  const choose = (p: ProductOpt) => { setProd(p); setPicked([]); setVideos(null); setVkw(""); loadVideos(p.spu); };
  const items = prod ? picked.map((item_id) => ({ item_id, spu: prod.spu })) : [];
  const ready = items.length > 0 && items.length <= perSubmit;

  if (review) return <ReviewModal adv={adv} op="create" items={items} title={t("Cipta post khas")} onClose={() => setReview(false)} onDone={() => { onDone(); onClose(); }} />;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-t-2xl bg-white sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h3 className="font-semibold text-ink">{t("Cipta post khas")}</h3>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-sm">
          {!prod ? (
            <>
              <p className="font-medium text-ink">{t("1. Pilih SATU produk")}</p>
              <p className="text-muted-fg">{t("TikTok menyenaraikan video yang layak untuk post khas mengikut produk. Pilih produk dahulu, kemudian tanda video.")}</p>
              <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); loadProducts(pkw); }}>
                <input className="input !w-64" placeholder={t("Cari produk (nama atau SPU)")} value={pkw} onChange={(e) => setPkw(e.target.value)} />
                <button type="submit" className="btn-ghost" disabled={busy}><Search className="h-4 w-4" aria-hidden="true" />{t("Cari produk")}</button>
              </form>
              {err && <ErrorBox text={err} retry={() => loadProducts(pkw)} />}
              {busy && !products ? <Loading /> : !products?.products.length ? (
                <p className="text-muted-fg">{t("Tiada produk dijumpai.")}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {products.products.map((p) => {
                    const off = p.reason === "NOT_AVAILABLE";
                    return (
                      <li key={p.spu}>
                        <button type="button" disabled={off} onClick={() => choose(p)}
                          className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">
                          {p.image
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={p.image} alt="" className="h-10 w-10 shrink-0 rounded-md bg-slate-100 object-cover" loading="lazy" referrerPolicy="no-referrer" />
                            : <span className="h-10 w-10 shrink-0 rounded-md bg-slate-100" />}
                          <span className="min-w-0 flex-1">
                            <span className="pv block truncate font-medium text-ink">{p.title}</span>
                            <span className="block text-xs text-muted-fg">
                              {p.price ? `${p.currency ?? ""} ${p.price} · ` : ""}{t("Terjual")} {fmtN(p.sales)}{off ? ` · ${t("Tidak tersedia")}` : ""}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-slate-50 px-3 py-2">
                <Link2 className="h-4 w-4 shrink-0 text-muted-fg" aria-hidden="true" />
                <span className="pv min-w-0 flex-1 truncate font-medium text-ink">{prod.title}</span>
                <button type="button" className="btn-ghost !py-1 text-xs" disabled={busy} onClick={() => { setProd(null); setPicked([]); setVideos(null); setErr(""); }}>{t("Tukar produk")}</button>
              </div>
              <p className="font-medium text-ink">{t("2. Tanda video untuk produk ini (maksimum {n})", { n: perSubmit })}</p>
              <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); loadVideos(prod.spu, vkw); }}>
                <input className="input !w-64" placeholder={t("Cari kapsyen atau ID post")} value={vkw} onChange={(e) => setVkw(e.target.value)} />
                <button type="submit" className="btn-ghost" disabled={busy}><Search className="h-4 w-4" aria-hidden="true" />{t("Cari video")}</button>
              </form>
              {err && <ErrorBox text={err} retry={() => loadVideos(prod.spu, vkw)} />}
              {busy && !videos ? <Loading /> : !videos?.videos.length ? (
                <p className="text-muted-fg">{t("Tiada video yang layak untuk post khas. Video mesti dari akaun TikTok kedai (atau kod video) dan layak menurut TikTok.")}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {videos.videos.map((v) => {
                    const on = picked.includes(v.item_id);
                    return (
                      <li key={v.item_id}>
                        <label className="flex cursor-pointer items-start gap-3 py-2.5">
                          <input type="checkbox" className="mt-1 h-4 w-4" checked={on} aria-label={t("Pilih video")}
                            onChange={(e) => setPicked((p) => (e.target.checked ? [...p, v.item_id] : p.filter((x) => x !== v.item_id)))} />
                          <Cover src={v.cover} />
                          <span className="min-w-0 flex-1">
                            <span className="pv line-clamp-2 block break-words font-medium text-ink">{v.text || v.item_id}</span>
                            <span className="block text-xs text-muted-fg">{v.user_name ? `@${v.user_name} · ` : ""}{t("Tontonan")} {fmtN(v.views)}{v.gmv != null ? ` · GMV ${fmtN(v.gmv)}` : ""}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">
          {items.length > perSubmit && <p className="mr-auto text-xs text-red-700">{t("Maksimum {n} video sekali hantar.", { n: perSubmit })}</p>}
          <button type="button" className="btn-ghost" onClick={onClose}>{t("Batal")}</button>
          <button type="button" className="btn" disabled={!ready} onClick={() => setReview(true)}>{t("Semak ({n})", { n: items.length })}</button>
        </div>
      </div>
    </div>
  );
}

/* ── Review → Sahkan (create or delete) ──────────────────────────── */

function ReviewModal({ adv, op, items, title, onClose, onDone }: {
  adv: string; op: "create" | "delete"; items: { item_id: string; spu: string }[]; title: string; onClose: () => void; onDone: () => void;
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
      const { ok, d } = await postJson({ step: "preview", advertiser_id: adv, op, items });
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
      const { d } = await postJson({ step: "commit", advertiser_id: adv, op, items });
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
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-2xl bg-white sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h3 className="font-semibold text-ink">{title}</h3>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} disabled={busy} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-sm">
          {busy && !pv && !res && <p className="flex items-center gap-2 text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Menyemak…")}</p>}
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-red-900">{err}</p>}
          {pv && !res && (
            <>
              <BeforeAfter before={pv.before} after={pv.after} cur={pv.currency} />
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
                {res.status === "ok" ? (op === "create" ? t("Post khas dicipta di TikTok.") : t("Post khas dibuang di TikTok."))
                  : res.status === "dry_run" ? t("Ujian sahaja (dry run) — direkod dalam log, tidak dihantar ke TikTok.")
                  : res.message ? tx(res.message) : t("Gagal menghantar perubahan.")}
                {res.code != null && res.status === "error" ? ` (${res.code})` : ""}
              </span>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">
          {res ? <button type="button" className="btn" onClick={onClose}>{t("Tutup")}</button> : (
            <>
              <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t("Batal")}</button>
              <button type="button" className={op === "delete" ? "btn !bg-red-600" : "btn"} disabled={busy || !pv || !!blocked || denied} onClick={commit}>
                {busy && pv && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{op === "delete" ? t("Sahkan buang") : t("Sahkan cipta")}
              </button>
              {blocked && <p className="w-full text-right text-xs text-muted-fg">{blocked}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
