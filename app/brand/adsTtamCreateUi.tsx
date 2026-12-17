"use client";

/**
 * IKLAN → Ads → Campaigns → "Cipta kempen": a Manual (TTAM) Spark Ads campaign without opening TikTok Ads Manager.
 * Form (account, name, daily budget, goal, gender, TikTok account, post, start) → "Semak" (the 3 exact TikTok requests,
 * warnings, nothing written) → "Sahkan" (one task: campaign → ad group → ad; lib/adsTtamCreate.ts, lib/adsBatch.ts).
 */
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Film, Loader2, Plus, Search, X } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import type { TtamIdentity, TtamPost } from "@/lib/adsTtamCreate";
import { Loading, useJson } from "./kit";
import { BeforeAfter, ModeBanner, money } from "./tabsAds";

type Ctx = {
  source: "demo" | "tiktok"; advertiser_name: string | null; currency: string; identities: TtamIdentity[]; error: string | null;
  gate: Gate; rid: { campaign: string; adgroup: string }; min_budget: { amount: number; currency: string } | null;
};
type Preview = {
  after: Record<string, unknown>; warnings: string[]; access: { decision: string; reason: string | null }; gate: Gate;
  requests: { step: string; path: string; body: unknown }[]; value: Record<string, unknown>; currency: string; source: string;
};
type PostsPage = { posts: TtamPost[]; cursor: string | null; has_more: boolean; source: string };

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}

const STEP_LABEL: Record<string, string> = { campaign: "1. Kempen", adgroup: "2. Ad group", ad: "3. Iklan" };
const today = () => {
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const mmss = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);

export function TtamCreateDialog({ accounts, initial, onClose, onJob }: {
  accounts: { id: string; name: string | null; currency: string }[];
  initial: string | null;
  onClose: () => void;
  onJob: (id: number) => void;
}) {
  const t = useT();
  const tx = useText();
  const [adv, setAdv] = useState(initial && accounts.some((a) => a.id === initial) ? initial : accounts[0]?.id ?? "");
  const ctx = useJson<Ctx>(adv ? `/api/brand/ads/campaigns/create?advertiser_id=${encodeURIComponent(adv)}` : null);
  const [name, setName] = useState(() => `${t("Tontonan video")} ${today()}`);
  const [budget, setBudget] = useState("");
  const [goal, setGoal] = useState<"ENGAGED_VIEW" | "ENGAGED_VIEW_FIFTEEN">("ENGAGED_VIEW");
  const [gender, setGender] = useState<"GENDER_UNLIMITED" | "GENDER_FEMALE" | "GENDER_MALE">("GENDER_UNLIMITED");
  const [identKey, setIdentKey] = useState("");
  const [posts, setPosts] = useState<TtamPost[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [postsBusy, setPostsBusy] = useState(false);
  const [postsErr, setPostsErr] = useState("");
  const [post, setPost] = useState<TtamPost | null>(null);
  const [startNow, setStartNow] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [showReq, setShowReq] = useState(false);
  const [busy, setBusy] = useState<"" | "preview" | "commit">("");
  const [err, setErr] = useState("");

  const c = ctx.data;
  const ident = c?.identities.find((i) => `${i.identity_type}:${i.identity_id}` === identKey) ?? null;
  const cur = c?.currency ?? accounts.find((a) => a.id === adv)?.currency ?? "MYR";
  const minB = c?.min_budget ?? null;
  const budgetNum = Number(budget.replace(",", "."));
  const spendBase = budgetNum > 0 && Number.isFinite(budgetNum) ? budgetNum : minB?.amount ?? 0;

  // A new account → start the form's account-specific parts again.
  useEffect(() => { setIdentKey(""); setPosts([]); setPost(null); setPreview(null); setErr(""); }, [adv]);
  useEffect(() => {
    if (c && !identKey && c.identities.length) {
      const first = c.identities.find((i) => i.can_pull) ?? c.identities[0];
      setIdentKey(`${first.identity_type}:${first.identity_id}`);
    }
  }, [c, identKey]);

  const loadSeq = useRef(0);
  async function loadPosts(next: string | null) {
    if (!ident) return;
    const seq = ++loadSeq.current;
    setPostsBusy(true); setPostsErr("");
    try {
      const q = new URLSearchParams({ advertiser_id: adv, part: "posts", identity_id: ident.identity_id, identity_type: ident.identity_type });
      if (next) q.set("cursor", next);
      const r = await fetch(`/api/brand/ads/campaigns/create?${q}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      if (seq !== loadSeq.current) return;
      const pg = j as PostsPage;
      setPosts((p) => (next ? [...p, ...pg.posts.filter((x) => !p.some((y) => y.item_id === x.item_id))] : pg.posts));
      setCursor(pg.cursor); setMore(pg.has_more);
    } catch (e: any) {
      if (seq === loadSeq.current) setPostsErr(String(e?.message || e));
    }
    if (seq === loadSeq.current) setPostsBusy(false);
  }
  useEffect(() => { setPosts([]); setPost(null); setPreview(null); if (ident) void loadPosts(null); }, [identKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [busy, onClose]);

  const b = Number(budget.replace(",", "."));
  const value = c && ident && post ? {
    advertiser_id: adv, campaign_name: name.trim(), budget: b, goal, gender,
    identity_id: ident.identity_id, identity_type: ident.identity_type, identity_bc_id: ident.bc_id,
    identity_name: ident.username ? ident.username : ident.name,
    item_id: post.item_id, post_text: post.text.slice(0, 160), start_now: startNow, rid: c.rid,
  } : null;
  const ready = !!value && name.trim().length > 0 && b > 0 && !(minB && b < minB.amount);
  const edit = () => setPreview(null);

  async function doPreview() {
    if (!value) return;
    setBusy("preview"); setErr(""); setPreview(null);
    try { setPreview(await postJson<Preview>("/api/brand/ads/campaigns/create", { step: "preview", value })); }
    catch (e: any) { setErr(String(e?.message || e)); }
    setBusy("");
  }
  async function doCommit() {
    if (!preview) return;
    setBusy("commit"); setErr("");
    try {
      const r = await postJson<{ job_id: number }>("/api/brand/ads/campaigns/create", { step: "commit", value: preview.value });
      onJob(r.job_id);
    } catch (e: any) { setErr(String(e?.message || e)); setBusy(""); }
  }

  const gate = preview?.gate ?? c?.gate ?? null;
  const lab = "flex flex-col gap-1 text-xs font-semibold text-muted-fg";
  const seg = (on: boolean) => `rounded-lg px-3 py-1.5 text-xs font-semibold ${on ? "bg-primary text-primary-fg" : "bg-slate-100 text-ink hover:bg-slate-200"}`;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t("Cipta kempen")} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            <p className="font-extrabold text-ink">{t("Cipta kempen")}</p>
            <p className="text-xs text-muted-fg">{t("Kempen Manual · Tontonan video · Iklan Spark dari siaran TikTok")}</p>
          </div>
          <button type="button" className="btn-ghost !p-1.5" onClick={onClose} disabled={!!busy} aria-label={t("Tutup")}><X className="h-4 w-4" aria-hidden="true" /></button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm">
          {gate && <ModeBanner mode={gate.mode} demo={gate.demo} />}
          {gate && !gate.allowed && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{gate.reason ? tx(gate.reason) : t("Dikunci")}</p>
          )}

          {!preview ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className={lab}>
                  {t("Akaun Iklan")}
                  <select className="input min-h-[40px] !py-1.5 text-sm" value={adv} onChange={(e) => setAdv(e.target.value)} disabled={!!busy}>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name ? `${a.name} · ${a.id}` : a.id}</option>)}
                  </select>
                </label>
                <label className={lab}>
                  {t("Nama kempen")}
                  <input className="input pv min-h-[40px] !py-1.5 text-sm" value={name} maxLength={480} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className={lab}>
                  {t("Bajet harian ({c})", { c: cur })}
                  <input className="input min-h-[40px] !py-1.5 text-sm tabular-nums" inputMode="decimal" placeholder={minB ? String(minB.amount) : "20"} value={budget}
                    onChange={(e) => setBudget(e.target.value.replace(/[^\d.,]/g, ""))} />
                  <span className="font-normal">{minB
                    ? t("Minimum TikTok: {m} sehari.", { m: money(minB.amount, cur) })
                    : t("TikTok menetapkan bajet harian minimum dalam mata wang akaun ini — jika terlalu rendah, mesej TikTok dipaparkan.")}</span>
                  {minB && budgetNum > 0 && budgetNum < minB.amount && (
                    <span className="font-semibold text-red-700">{t("Bajet minimum TikTok ialah {m} sehari.", { m: money(minB.amount, cur) })}</span>
                  )}
                  <span className="font-normal text-muted-fg">{spendBase > 0
                    ? t("TikTok boleh belanja sehingga 125% bajet pada hari tertentu ({b} → maks {x}), tetapi purata = bajet harian dan maks 7× seminggu.",
                      { b: money(spendBase, cur), x: money(spendBase * 1.25, cur) })
                    : t("TikTok boleh belanja sehingga 125% bajet pada hari tertentu, tetapi purata = bajet harian dan maks 7× seminggu.")}</span>
                </label>
                <div className={lab}>
                  {t("Matlamat")}
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" className={seg(goal === "ENGAGED_VIEW")} aria-pressed={goal === "ENGAGED_VIEW"} onClick={() => setGoal("ENGAGED_VIEW")}>{t("Tontonan 6 saat")}</button>
                    <button type="button" className={seg(goal === "ENGAGED_VIEW_FIFTEEN")} aria-pressed={goal === "ENGAGED_VIEW_FIFTEEN"} onClick={() => setGoal("ENGAGED_VIEW_FIFTEEN")}>{t("Tontonan 15 saat")}</button>
                  </div>
                </div>
                <div className={lab}>
                  {t("Sasaran")}
                  <div className="flex flex-wrap gap-1.5">
                    {([["GENDER_UNLIMITED", "Semua jantina"], ["GENDER_FEMALE", "Wanita"], ["GENDER_MALE", "Lelaki"]] as const).map(([k, l]) => (
                      <button key={k} type="button" className={seg(gender === k)} aria-pressed={gender === k} onClick={() => setGender(k)}>{t(l)}</button>
                    ))}
                  </div>
                  <span className="font-normal">{t("Malaysia · umur 18+ · penempatan TikTok · bida maksimum penghantaran")}</span>
                </div>
                <div className={lab}>
                  {t("Selepas dicipta")}
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" className={seg(!startNow)} aria-pressed={!startNow} onClick={() => setStartNow(false)}>{t("Kekal dijeda (disyorkan)")}</button>
                    <button type="button" className={seg(startNow)} aria-pressed={startNow} onClick={() => setStartNow(true)}>{t("Mula sebaik dicipta")}</button>
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-line p-3">
                <p className="text-xs font-semibold text-muted-fg">{t("Akaun TikTok & siaran")}</p>
                {ctx.loading && !c ? <Loading /> : ctx.error && !c ? (
                  <p className="text-xs text-red-700">{tx(ctx.error)}</p>
                ) : c?.error ? (
                  <p className="text-xs text-red-700">{tx(c.error)}</p>
                ) : c && !c.identities.length ? (
                  <p className="text-xs text-amber-900">{t("Tiada akaun TikTok dipautkan ke akaun iklan ini. Pautkan akaun TikTok di Business Center (Aset → Akaun TikTok) dan tetapkan kepada akaun iklan ini, kemudian buka semula.")}</p>
                ) : c ? (
                  <>
                    <label className="relative block">
                      <select className="input pv min-h-[40px] w-full appearance-none !py-1.5 pr-8 text-sm" value={identKey} onChange={(e) => setIdentKey(e.target.value)} aria-label={t("Akaun TikTok")}>
                        {c.identities.map((i) => (
                          <option key={`${i.identity_type}:${i.identity_id}`} value={`${i.identity_type}:${i.identity_id}`} disabled={!i.can_pull}>
                            {i.username ? `@${i.username}` : i.name} · {i.identity_type === "BC_AUTH_TT" ? t("melalui Business Center") : t("akaun TikTok")}{!i.can_pull ? ` · ${t("tidak boleh diguna")}` : ""}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2.5 top-3 h-4 w-4 text-muted-fg" aria-hidden="true" />
                    </label>
                    {postsErr && <p className="text-xs text-red-700">{tx(postsErr)}</p>}
                    {postsBusy && !posts.length ? <p className="flex items-center gap-2 text-xs text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Membaca siaran…")}</p>
                      : !posts.length && !postsErr ? <p className="text-xs text-muted-fg">{t("Tiada siaran video untuk akaun TikTok ini.")}</p> : null}
                    {posts.length > 0 && (
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                        {posts.map((p) => {
                          const on = post?.item_id === p.item_id;
                          return (
                            <button key={p.item_id} type="button" aria-pressed={on} onClick={() => setPost(on ? null : p)}
                              className={`group relative overflow-hidden rounded-lg text-left ring-2 ${on ? "ring-primary" : "ring-transparent hover:ring-slate-300"}`}>
                              <div className="relative aspect-[9/16] bg-slate-100">
                                {p.poster ? <img src={p.poster} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
                                  : <Film className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 text-muted-fg" aria-hidden="true" />}
                                {p.duration != null && <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1 text-[10px] font-semibold text-white">{mmss(p.duration)}</span>}
                                {on && <span className="absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-fg"><Check className="h-3.5 w-3.5" aria-hidden="true" /></span>}
                              </div>
                              <p className="pv line-clamp-2 px-1 py-1 text-[11px] leading-tight text-ink">{p.text || p.item_id}</p>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {more && (
                      <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" disabled={postsBusy} onClick={() => void loadPosts(cursor)}>
                        {postsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}{t("Muat lagi")}
                      </button>
                    )}
                  </>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <BeforeAfter before={{}} after={preview.after} cur={preview.currency} />
              {preview.warnings.length > 0 && (
                <ul className="list-disc space-y-1 rounded-xl border border-amber-200 bg-amber-50 py-2 pl-7 pr-3 text-xs text-amber-900">
                  {preview.warnings.map((w) => <li key={w}>{tx(w)}</li>)}
                </ul>
              )}
              {preview.access.decision !== "allow" && preview.access.reason && <p className="text-xs text-amber-900">{tx(preview.access.reason)}</p>}
              <div className="rounded-xl border border-line">
                <button type="button" className="flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-ink" aria-expanded={showReq} onClick={() => setShowReq((x) => !x)}>
                  {t("Permintaan TikTok ({n})", { n: preview.requests.length })}
                  <ChevronDown className={`h-4 w-4 transition-transform ${showReq ? "rotate-180" : ""}`} aria-hidden="true" />
                </button>
                {showReq && (
                  <div className="space-y-2 border-t border-line px-3 py-2">
                    {preview.requests.map((r) => (
                      <div key={r.step}>
                        <p className="text-xs font-semibold text-muted-fg">{t(STEP_LABEL[r.step] ?? r.step)} · <span className="font-mono">POST {r.path}</span></p>
                        <pre className="pv mt-1 max-h-56 overflow-auto rounded-lg bg-slate-50 p-2 text-[11px] leading-snug">{JSON.stringify(r.body, null, 2)}</pre>
                      </div>
                    ))}
                    <p className="text-xs text-muted-fg">{t("NEW_CAMPAIGN_ID dan NEW_ADGROUP_ID diganti dengan ID sebenar yang TikTok pulangkan pada langkah sebelumnya.")}</p>
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-fg">{t("Bajet harian {b}. Semua langkah dijalankan satu demi satu sebagai tugasan di Tugasan & Log.", { b: money(Number(preview.after.budget), preview.currency) })}</p>
            </>
          )}
          {err && <p className="text-xs text-red-700">{tx(err)}</p>}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3">
          {preview ? (
            <>
              <button type="button" className="btn-ghost" onClick={edit} disabled={!!busy}>{t("Ubah")}</button>
              <button type="button" className="btn" disabled={!!busy || !preview.gate.allowed || preview.access.decision !== "allow"} onClick={() => void doCommit()}>
                {busy === "commit" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {preview.gate.mode === "live" && !preview.gate.demo ? t("Sahkan & cipta di TikTok") : t("Sahkan (mod ujian)")}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-ghost" onClick={onClose} disabled={!!busy}>{t("Batal")}</button>
              <button type="button" className="btn" disabled={!ready || !!busy} onClick={() => void doPreview()}>
                {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}{t("Semak")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
