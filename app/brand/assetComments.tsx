"use client";

import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff, Loader2, MessageSquareReply, Pin, Plus, RefreshCw, X } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { confirmDialog, toast } from "@/lib/swal";
import { ErrorBox, Loading, Note, useJson } from "./kit";
import { useGateText } from "./adsAccessUi";
import { acctLabel, type ScopeAccount } from "./iklan";
import { getJson } from "./gmvCreate";

/**
 * Aset → Komen Iklan (lib/adsComments.ts): read the comments under one ad group's video ads (live, never stored),
 * hide / show them, reply as a TikTok account, and keep the account's blocked-word list. Writes only on "Sahkan".
 */

const API = "/api/brand/ads/comments";
type ScopeResp = { bid: number; accounts: ScopeAccount[] };
type Gate = { allowed: boolean; reason: string | null; reasonKey?: string | null; mode: string; demo: boolean };
type Ag = { id: string; name: string; campaign: string; kind: "manual" | "smart"; status: string };
type Cm = { comment_id: string; text: string; author: string | null; created: string | null; likes: number; replies: number; hidden: boolean; pinned: boolean; type: string; ad_id: string; item_id: string; ad_name: string | null };
type Ident = { identity_id: string; identity_type: string; name: string };
type Op = "hide" | "show" | "reply" | "word_add" | "word_del";

export function AssetCommentsTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const tx = useText();
  const gateText = useGateText();
  const scope = useJson<ScopeResp>("/api/brand/ads/scope");
  const [adv, setAdv] = useState("");
  const [ags, setAgs] = useState<{ adgroups: Ag[]; gates: { status: Gate; reply: Gate } } | null>(null);
  const [gid, setGid] = useState("");
  const [days, setDays] = useState(7);
  const [cms, setCms] = useState<Cm[] | null>(null);
  const [words, setWords] = useState<{ words: string[]; max: number; gates: { add: Gate; del: Gate } } | null>(null);
  const [idents, setIdents] = useState<Ident[] | null>(null);
  const [replyTo, setReplyTo] = useState<Cm | null>(null);
  const [replyText, setReplyText] = useState("");
  const [replyAs, setReplyAs] = useState("");
  const [newWords, setNewWords] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    const d = scope.data;
    if (!d) return;
    let saved: { adv?: string } = {};
    try { saved = JSON.parse(localStorage.getItem(`nl.iklan.ttam.${d.bid}`) || localStorage.getItem(`nl.iklan.scope.${d.bid}`) || "{}") || {}; } catch { /* private mode */ }
    const a = d.accounts.find((x) => x.id === saved.adv) ?? (d.accounts.length === 1 ? d.accounts[0] : undefined);
    if (a) setAdv(a.id);
  }, [scope.data]);

  const fail = useCallback((e: any) => setErr(e?.message ? tx(e.message) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.")), [t, tx]);
  const loadAccount = useCallback(async () => {
    if (!adv) return;
    setBusy("acc"); setErr(""); setAgs(null); setWords(null); setCms(null); setGid("");
    try {
      const [a, w] = await Promise.all([
        getJson<{ adgroups: Ag[]; gates: { status: Gate; reply: Gate } }>(`${API}?part=adgroups&advertiser_id=${encodeURIComponent(adv)}`),
        getJson<{ words: string[]; max: number; gates: { add: Gate; del: Gate } }>(`${API}?part=words&advertiser_id=${encodeURIComponent(adv)}`),
      ]);
      setAgs(a); setWords(w);
    } catch (e) { fail(e); } finally { setBusy(""); }
  }, [adv, fail]);
  useEffect(() => { loadAccount(); }, [loadAccount]);

  const loadComments = useCallback(async () => {
    if (!adv || !gid) return;
    setBusy("cm"); setErr("");
    try {
      setCms((await getJson<{ comments: Cm[] }>(`${API}?part=comments&advertiser_id=${encodeURIComponent(adv)}&adgroup_id=${gid}&days=${days}`)).comments);
    } catch (e) { fail(e); setCms([]); } finally { setBusy(""); }
  }, [adv, gid, days, fail]);
  useEffect(() => { setCms(null); if (gid) loadComments(); }, [gid, days, loadComments]);

  /** Preview → confirm (TikTok-facing warnings) → commit. */
  const act = async (op: Op, value: Record<string, unknown>, title: string) => {
    const post = async (step: string) => {
      const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step, advertiser_id: adv, op, value }) });
      return { ok: r.ok, d: await r.json().catch(() => ({})) };
    };
    setBusy(op);
    try {
      const pv = await post("preview");
      if (!pv.ok) throw new Error(typeof pv.d.error === "string" ? tx(pv.d.error) : t("Gagal menyemak perubahan."));
      if (!pv.d.gate?.allowed) throw new Error(gateText(pv.d.gate?.reasonKey, pv.d.gate?.reason));
      if (pv.d.access?.decision === "deny") throw new Error(pv.d.access.reason);
      const mode = pv.d.gate.demo || pv.d.gate.mode === "dry_run" ? t("Ujian (dry run) — tidak dihantar ke TikTok") : t("Langsung ke TikTok");
      const ok = await confirmDialog({ title, text: [...(pv.d.warnings ?? []), `${t("Mod")}: ${mode}`].join("\n"), confirmText: t("Sahkan"), danger: op === "word_del" });
      if (!ok) return;
      const c = await post("commit");
      const res = c.d.result;
      if (!res || res.status === "error" || res.status === "blocked") throw new Error(res?.message ? tx(res.message) + (res.code ? ` (${res.code})` : "") : typeof c.d.error === "string" ? tx(c.d.error) : t("Gagal menghantar perubahan."));
      toast(res.status === "dry_run" ? t("Ujian sahaja (dry run) — direkod dalam log, tidak dihantar ke TikTok.") : t("Dihantar ke TikTok."));
      if (op === "word_add" || op === "word_del") { setNewWords(""); const w = await getJson<any>(`${API}?part=words&advertiser_id=${encodeURIComponent(adv)}`); setWords(w); }
      else { setReplyTo(null); setReplyText(""); await loadComments(); }
    } catch (e: any) {
      toast(e?.message || t("Gagal menghantar perubahan."), "error");
    } finally {
      setBusy("");
    }
  };

  const openReply = async (c: Cm) => {
    setReplyTo(c); setReplyText("");
    if (!idents) {
      try {
        const r = await getJson<{ identities: Ident[] }>(`${API}?part=identities&advertiser_id=${encodeURIComponent(adv)}`);
        setIdents(r.identities);
        if (r.identities.length) setReplyAs(`${r.identities[0].identity_type}:${r.identities[0].identity_id}`);
      } catch (e) { fail(e); }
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
  const statusBlock = ags && !ags.gates.status.allowed ? gateText(ags.gates.status.reasonKey, ags.gates.status.reason) : "";
  const replyBlock = ags && !ags.gates.reply.allowed ? gateText(ags.gates.reply.reasonKey, ags.gates.reply.reason) : "";
  const addBlock = words && !words.gates.add.allowed ? gateText(words.gates.add.reasonKey, words.gates.add.reason) : "";
  const delBlock = words && !words.gates.del.allowed ? gateText(words.gates.del.reasonKey, words.gates.del.reason) : "";
  const [rType, rId] = replyAs ? [replyAs.slice(0, replyAs.indexOf(":")), replyAs.slice(replyAs.indexOf(":") + 1)] : ["", ""];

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
          <button type="button" className="btn-ghost" disabled={!adv || !!busy} onClick={loadAccount}>
            {busy === "acc" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{t("Muat semula")}
          </button>
        </div>
        <Note>{t("Baca komen di bawah iklan video (berbayar dan Spark), sembunyikan komen negatif, balas soalan pembeli, dan sekat perkataan — komen yang mengandungi perkataan disekat hanya dilihat oleh penulisnya. Komen dibaca terus daripada TikTok dan tidak disimpan.")}</Note>
      </div>

      {err && <ErrorBox text={err} retry={loadAccount} />}

      {ags && (
        <div className="card space-y-3 p-4">
          <h3 className="font-semibold text-ink">{t("Komen iklan")}</h3>
          <div className="flex flex-wrap items-end gap-2">
            <label className="block min-w-[16rem] flex-1">
              <span className="label">{t("Ad group")}</span>
              <select className="input" value={gid} onChange={(e) => setGid(e.target.value)}>
                <option value="">{ags.adgroups.length ? t("Pilih ad group") : t("Tiada ad group dalam akaun ini")}</option>
                {ags.adgroups.map((g) => <option key={g.id} value={g.id}>{g.name}{g.campaign ? ` · ${g.campaign}` : ""}{g.kind === "smart" ? " · Smart+" : ""}</option>)}
              </select>
            </label>
            <label className="block w-40">
              <span className="label">{t("Tempoh")}</span>
              <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[1, 7, 14, 30].map((d) => <option key={d} value={d}>{t("{n} hari lepas", { n: d })}</option>)}
              </select>
            </label>
          </div>
          {statusBlock && <p className="text-xs text-muted-fg">{statusBlock}</p>}
          {gid && (busy === "cm" && !cms ? <Loading /> : cms && !cms.length ? <p className="text-sm text-muted-fg">{t("Tiada komen dalam tempoh ini.")}</p> : cms && (
            <ul className="divide-y divide-line">
              {cms.map((c) => (
                <li key={c.comment_id} className={`py-2.5 ${c.hidden ? "opacity-60" : ""}`}>
                  <p className="pv whitespace-pre-wrap break-words text-sm text-ink">{c.text || "—"}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-fg">
                    {c.pinned && <Pin className="h-3 w-3" aria-label={t("Disematkan")} />}
                    <span className="pv">{c.author ? `@${c.author}` : t("Pengguna TikTok")}</span>
                    {c.created && <span>· {c.created}</span>}
                    <span>· {t("{n} suka", { n: c.likes })}</span>
                    {c.type === "REPLY" && <span>· {t("balasan")}</span>}
                    {c.hidden && <span className="text-amber-700">· {t("Disembunyikan")}</span>}
                    {c.ad_name && <span className="pv">· {c.ad_name}</span>}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs" disabled={!!busy || !!statusBlock} title={statusBlock || undefined}
                      onClick={() => act(c.hidden ? "show" : "hide", { comment_ids: [c.comment_id], preview: c.text }, c.hidden ? t("Paparkan komen") : t("Sembunyikan komen"))}>
                      {c.hidden ? <Eye className="h-3.5 w-3.5" aria-hidden="true" /> : <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />}{c.hidden ? t("Paparkan") : t("Sembunyikan")}
                    </button>
                    {c.type !== "REPLY" && (
                      <button type="button" className="btn-ghost !px-2.5 !py-1 text-xs" disabled={!!busy || !!replyBlock} title={replyBlock || undefined} onClick={() => openReply(c)}>
                        <MessageSquareReply className="h-3.5 w-3.5" aria-hidden="true" />{t("Balas")}
                      </button>
                    )}
                  </div>
                  {replyTo?.comment_id === c.comment_id && (
                    <div className="mt-2 space-y-2 rounded-lg bg-slate-50 p-2.5">
                      {idents && !idents.length ? <p className="text-xs text-muted-fg">{t("Tiada akaun TikTok yang boleh membalas (akaun Business Center tidak dibenarkan oleh TikTok untuk membalas komen).")}</p> : (
                        <>
                          <select className="input" value={replyAs} onChange={(e) => setReplyAs(e.target.value)}>
                            {(idents ?? []).map((i) => <option key={`${i.identity_type}:${i.identity_id}`} value={`${i.identity_type}:${i.identity_id}`}>{i.name}</option>)}
                          </select>
                          <textarea className="input" rows={2} maxLength={150} value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder={t("Tulis balasan (maksimum 150 aksara)")} />
                          <div className="flex justify-end gap-2">
                            <button type="button" className="btn-ghost" onClick={() => setReplyTo(null)}>{t("Batal")}</button>
                            <button type="button" className="btn" disabled={!replyText.trim() || !replyAs || !!busy}
                              onClick={() => act("reply", { comment_id: c.comment_id, ad_id: c.ad_id, item_id: c.item_id, text: replyText, identity_type: rType, identity_id: rId, preview: c.text }, t("Hantar balasan"))}>
                              {busy === "reply" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Hantar balasan")}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ))}
        </div>
      )}

      {words && (
        <div className="card space-y-3 p-4">
          <h3 className="font-semibold text-ink">{t("Perkataan disekat")} · {words.words.length}/{words.max}</h3>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (newWords.trim()) act("word_add", { words: newWords }, t("Sekat perkataan")); }}>
            <input className="input min-w-[16rem] flex-1" value={newWords} onChange={(e) => setNewWords(e.target.value)} placeholder={t("cth. scam, tipu, penipu (pisahkan dengan koma)")} />
            <button type="submit" className="btn" disabled={!newWords.trim() || !!busy || !!addBlock} title={addBlock || undefined}>
              {busy === "word_add" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}{t("Sekat")}
            </button>
          </form>
          {addBlock && <p className="text-xs text-muted-fg">{addBlock}</p>}
          {!words.words.length ? <p className="text-sm text-muted-fg">{t("Belum ada perkataan disekat.")}</p> : (
            <ul className="flex flex-wrap gap-1.5">
              {words.words.map((w) => (
                <li key={w} className="flex items-center gap-1 rounded-full bg-slate-100 py-1 pl-3 pr-1 text-sm">
                  <span className="pv">{w}</span>
                  <button type="button" className="rounded-full p-1 hover:bg-slate-200" disabled={!!busy || !!delBlock} title={delBlock || t("Buang")} aria-label={t("Buang")}
                    onClick={() => act("word_del", { words: [w] }, t("Buang perkataan disekat"))}>
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
