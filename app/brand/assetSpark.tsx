"use client";

/**
 * Aset → Spark Ads (key asset-spark), AdRate "Spark Ads Authorization".
 * Tabs Guna Kod Kebenaran / Siaran Dibenarkan (lib/adsSpark.ts). Codes stay in this page: the browser sends the
 * code × account pairs a few at a time and shows each result; nothing keeps the codes afterwards.
 */
import { useMemo, useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, Film, Loader2, Plug, RotateCcw, Search, Sparkle, Trash2, XCircle } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import type { Gate } from "@/lib/adsWrite";
import type { SparkPost, SparkResult } from "@/lib/adsSpark";
import { confirmDialog, toast } from "@/lib/swal";
import { ErrorBox, Loading, useJson } from "./kit";
import { ModeBanner } from "./tabsAds";

const API = "/api/brand/ads/spark";
type Acc = { advertiser_id: string; advertiser_name: string };
type Meta = { demo: boolean; gate: Gate; accounts: Acc[]; limits: { codes: number; accounts: number; chunk: number; code_len: number } };
type Row = SparkResult & { code: string };

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j as T;
}
const mask = (c: string) => (c.length > 12 ? `${c.slice(0, 6)}…${c.slice(-4)}` : c);
const lines = (s: string) => [...new Set(s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean))];
const myt = (iso: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function AssetSparkTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const meta = useJson<Meta>(API);
  const [tab, setTab] = useState<"apply" | "posts">("apply");
  const d = meta.data;
  if (meta.loading && !d) return <Loading />;
  if (meta.error && !d) return <ErrorBox text={meta.error} retry={meta.reload} />;
  if (!d) return null;
  return (
    <div className="space-y-4">
      <ModeBanner mode={d.gate.mode} demo={d.demo} gate={d.gate} />
      <div role="tablist" className="flex gap-1 border-b border-line">
        {([["apply", "Guna Kod Kebenaran"], ["posts", "Siaran Dibenarkan"]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors ${tab === key ? "border-primary text-primary" : "border-transparent text-muted-fg hover:text-ink"}`}>
            {t(label)}
          </button>
        ))}
      </div>
      {!d.accounts.length ? (
        <div className="glass flex flex-wrap items-center gap-3 rounded-2xl p-4 text-sm text-muted-fg">
          <span className="min-w-0 flex-1">{t("Sambung akaun iklan TikTok dahulu di tab Sambungan.")}</span>
          <button type="button" className="btn-ghost" onClick={() => goTab("sambungan")}><Plug className="h-4 w-4" aria-hidden="true" />{t("Buka Sambungan")}</button>
        </div>
      ) : tab === "apply" ? <ApplyPanel meta={d} goTab={goTab} onPosts={() => setTab("posts")} /> : <PostsPanel accounts={d.accounts} />}
    </div>
  );
}

/* ── Guna Kod Kebenaran ─────────────────────────────────────────── */

function ApplyPanel({ meta, goTab, onPosts }: { meta: Meta; goTab: (k: string) => void; onPosts: () => void }) {
  const t = useT();
  const tx = useText();
  const [text, setText] = useState("");
  const [original, setOriginal] = useState("");
  const [accs, setAccs] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const L = meta.limits;
  const codes = useMemo(() => lines(text), [text]);
  const raw = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).length;
  const bad = codes.filter((c) => /\s/.test(c) || c.length > L.code_len);
  const tooMany = codes.length > L.codes;
  const gate = meta.gate;
  const name = (adv: string) => meta.accounts.find((a) => a.advertiser_id === adv)?.advertiser_name ?? adv;
  const shownAccs = meta.accounts.filter((a) => !q.trim() || `${a.advertiser_name} ${a.advertiser_id}`.toLowerCase().includes(q.trim().toLowerCase()));
  const can = codes.length > 0 && !tooMany && !bad.length && accs.length > 0 && gate.allowed && !busy;

  async function run(pairs: { i: number; code: string; advertiser_id: string }[]) {
    setBusy(true); setErr(""); setDone(0); setTotal(pairs.length);
    const out = new Map<string, Row>();
    const key = (r: { i: number; advertiser_id: string }) => `${r.i}|${r.advertiser_id}`;
    for (const r of rows ?? []) out.set(key(r), r);
    let n = 0;
    try {
      for (let s = 0; s < pairs.length; s += L.chunk) {
        const part = pairs.slice(s, s + L.chunk);
        const res = await post<{ results: SparkResult[] }>({ op: "apply", pairs: part, original: original.trim() || undefined });
        for (const r of res.results) {
          const p = part.find((x) => x.i === r.i && x.advertiser_id === r.advertiser_id);
          out.set(key(r), { ...r, code: p?.code ?? "" });
        }
        n += part.length;
        setDone(n);
        setRows([...out.values()].sort((a, b) => a.i - b.i || a.advertiser_id.localeCompare(b.advertiser_id)));
      }
      const all = [...out.values()];
      const ok = all.filter((r) => r.status === "success" || r.status === "dry_run").length;
      toast(t("{a} daripada {b} berjaya", { a: ok, b: all.length }), ok === all.length ? "success" : "error");
    } catch (e: any) {
      setErr(tx(String(e?.message || e)));
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    const live = gate.mode === "live" && !gate.demo;
    const ok = await confirmDialog({
      title: t("Guna {c} kod pada {a} akaun iklan?", { c: codes.length, a: accs.length }),
      text: `${t("{n} permintaan ke TikTok (kod × akaun iklan).", { n: codes.length * accs.length })} ${live
        ? t("Siaran akan dibenarkan untuk iklan dalam akaun yang dipilih.")
        : t("Mod ujian — kod disemak, tiada kebenaran dihantar ke TikTok.")}`,
      confirmText: t("Guna Kod Kebenaran"), cancelText: t("Batal"),
    });
    if (!ok) return;
    setRows(null);
    const pairs = codes.flatMap((code, i) => accs.map((adv) => ({ i, code, advertiser_id: adv })));
    await run(pairs);
  }
  const failed = (rows ?? []).filter((r) => r.status === "failed");

  return (
    <div className="glass space-y-4 rounded-2xl p-4">
      {!gate.allowed && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="min-w-0 flex-1">{gate.reason ? tx(gate.reason) : t("Dikunci")}</span>
          <button type="button" className="btn-ghost !py-1 text-xs" onClick={() => goTab("sambungan")}><Plug className="h-3.5 w-3.5" aria-hidden="true" />{t("Buka Sambungan")}</button>
        </div>
      )}
      <div>
        <label htmlFor="spark-codes" className="mb-1 block text-sm font-semibold text-ink">{t("Kod Kebenaran")}</label>
        <textarea id="spark-codes" className="input min-h-[140px] w-full font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
          placeholder={t("Tampal kod kebenaran Spark Ads, satu setiap baris, sehingga {n}", { n: L.codes })} />
        <p className="mt-1 text-xs text-muted-fg">{t("Satu kod setiap baris, pendua dibuang automatik; tanda + dikodkan automatik")}</p>
        <p className={`mt-0.5 text-xs ${tooMany || bad.length ? "font-semibold text-danger" : "text-muted-fg"}`} role={tooMany || bad.length ? "alert" : undefined}>
          {tooMany ? t("Maksimum {n} kod — kurangkan senarai.", { n: L.codes })
            : bad.length ? t("{n} kod tidak sah (ada ruang kosong atau terlalu panjang).", { n: bad.length })
            : t("{n} kod", { n: codes.length }) + (raw > codes.length ? ` · ${t("{n} pendua dibuang", { n: raw - codes.length })}` : "")}
        </p>
      </div>
      <details className="rounded-xl border border-line px-3 py-2">
        <summary className="cursor-pointer text-sm font-semibold text-primary">{t("Kod Kebenaran Siaran Asal (pilihan)")}</summary>
        <p className="mt-2 text-xs text-muted-fg">{t("Hanya untuk siaran duet, stitch atau yang menyebut video lain: kod daripada pemilik siaran asal. Digunakan untuk semua kod di atas.")}</p>
        <input className="input mt-2 w-full font-mono text-xs" value={original} onChange={(e) => setOriginal(e.target.value)} spellCheck={false} aria-label={t("Kod Kebenaran Siaran Asal (pilihan)")} />
      </details>
      <div>
        <p className="mb-1 text-sm font-semibold text-ink">{t("Pilih Akaun Iklan Sasaran")} <span className="font-normal text-muted-fg">({accs.length} / {L.accounts})</span></p>
        <label className="relative mb-2 block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
          <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Cari akaun iklan")} aria-label={t("Cari akaun iklan")} />
        </label>
        <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-xl border border-line">
          {shownAccs.map((a) => {
            const on = accs.includes(a.advertiser_id);
            const off = !on && accs.length >= L.accounts;
            return (
              <li key={a.advertiser_id}>
                <label className={`flex items-center gap-2 px-3 py-2 text-xs ${off ? "opacity-50" : "cursor-pointer hover:bg-slate-50"}`}>
                  <input type="checkbox" checked={on} disabled={off}
                    onChange={() => setAccs((s) => (s.includes(a.advertiser_id) ? s.filter((x) => x !== a.advertiser_id) : [...s, a.advertiser_id]))} />
                  <span className="pv min-w-0 flex-1 truncate font-semibold text-ink">{a.advertiser_name}</span>
                  <span className="tabular-nums text-muted-fg">{a.advertiser_id}</span>
                </label>
              </li>
            );
          })}
          {!shownAccs.length && <li className="px-3 py-3 text-center text-xs text-muted-fg">{t("Tiada akaun iklan sepadan.")}</li>}
        </ul>
      </div>
      <details className="rounded-xl border border-line bg-slate-50 px-3 py-2 text-xs">
        <summary className="cursor-pointer font-semibold text-ink">{t("Permintaan tepat ke TikTok")} <span className="font-normal text-muted-fg">· {t("Permintaan: {n}", { n: Math.max(1, codes.length) * Math.max(1, accs.length) })}</span></summary>
        <p className="mt-2 font-mono text-[11px] text-ink">GET /tt_video/info/ · POST /tt_video/authorize/</p>
        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-white p-2 font-mono text-[11px] text-ink">{JSON.stringify({
          advertiser_id: accs[0] ?? meta.accounts[0]?.advertiser_id ?? "ADVERTISER_ID", auth_code: "<kod, + → %2B>",
          ...(original.trim() ? { original_post_auth_code: "<kod siaran asal>" } : {}),
        }, null, 2)}</pre>
        <p className="mt-2 text-[11px] text-muted-fg">{t("Kod kebenaran tidak disimpan — log audit hanya merekod akaun iklan dan siaran.")}</p>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" disabled={!can} onClick={() => void start()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkle className="h-4 w-4" aria-hidden="true" />}{t("Guna Kod Kebenaran")}
        </button>
        {busy && <span className="text-xs tabular-nums text-muted-fg" role="status">{t("{a} / {b} diproses", { a: done, b: total })}</span>}
        {!busy && failed.length > 0 && (
          <button type="button" className="btn-ghost" onClick={() => void run(failed.map((r) => ({ i: r.i, code: r.code, advertiser_id: r.advertiser_id })))}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" />{t("Cuba semula yang gagal ({n})", { n: failed.length })}
          </button>
        )}
        {!busy && rows?.some((r) => r.status === "success") && <button type="button" className="btn-ghost" onClick={onPosts}>{t("Lihat Siaran Dibenarkan")}</button>}
      </div>
      {err && <p className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">{err}</p>}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="bg-slate-50 text-muted-fg">
              <tr><th className="px-3 py-2">{t("Kod")}</th><th className="px-3 py-2">{t("Akaun iklan")}</th><th className="px-3 py-2">{t("Siaran")}</th><th className="px-3 py-2">{t("Status")}</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={`${r.i}|${r.advertiser_id}`} className="align-top">
                  <td className="px-3 py-2 font-mono">{mask(r.code)}</td>
                  <td className="px-3 py-2"><span className="pv font-semibold text-ink">{name(r.advertiser_id)}</span><br /><span className="tabular-nums text-muted-fg">{r.advertiser_id}</span></td>
                  <td className="max-w-[260px] px-3 py-2">
                    {r.item_id ? <><span className="line-clamp-2 text-ink">{r.text || "—"}</span><span className="tabular-nums text-muted-fg">{r.item_id}</span></> : "—"}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`chip inline-flex items-center gap-1 ${r.status === "success" ? "bg-emerald-100 text-emerald-800" : r.status === "dry_run" ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-800"}`}>
                      {r.status === "success" || r.status === "dry_run" ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : <XCircle className="h-3 w-3" aria-hidden="true" />}
                      {r.status === "success" ? t("Dibenarkan") : r.status === "dry_run" ? t("Mod ujian") : r.status === "blocked" ? t("Disekat") : t("Gagal")}
                    </span>
                    {r.error && <p className="mt-1 max-w-[260px] text-red-700">{r.error}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ── Siaran Dibenarkan ──────────────────────────────────────────── */

function PostsPanel({ accounts }: { accounts: Acc[] }) {
  const t = useT();
  const [adv, setAdv] = useState(accounts[0]?.advertiser_id ?? "");
  const [kw, setKw] = useState("");
  const [query, setQuery] = useState({ adv: accounts[0]?.advertiser_id ?? "", kw: "", page: 1 });
  const url = query.adv ? `${API}?view=posts&advertiser_id=${encodeURIComponent(query.adv)}&keyword=${encodeURIComponent(query.kw)}&page=${query.page}` : null;
  const res = useJson<{ posts: SparkPost[]; total: number; page: number; page_size: number }>(url);
  const d = res.data;
  const pages = d ? Math.max(1, Math.ceil(d.total / d.page_size)) : 1;
  const search = () => setQuery({ adv, kw: kw.trim(), page: 1 });
  const [busyId, setBusyId] = useState("");
  // Days until the authorization ends (negative = already ended); null when TikTok gave no end date.
  const left = (end: string | null) => { const ms = end ? Date.parse(end) : NaN; return Number.isFinite(ms) ? Math.floor((ms - Date.now()) / 86400_000) : null; };
  async function unbind(p: SparkPost) {
    const ok = await confirmDialog({
      title: t("Buang siaran ini daripada akaun iklan?"),
      text: t("TikTok tidak boleh membatalkan tindakan ini. Untuk guna semula siaran ini, kreator perlu beri kod kebenaran Spark Ads yang baharu. Iklan yang sedang guna siaran ini mungkin berhenti."),
      confirmText: t("Buang"), danger: true,
    });
    if (!ok) return;
    setBusyId(p.item_id);
    try {
      const r = await post<{ result: { status: string; message: string | null } }>({ op: "unbind", advertiser_id: query.adv, item_id: p.item_id });
      const st = r.result.status;
      toast(st === "ok" ? t("Siaran dibuang daripada akaun iklan") : st === "dry_run" ? t("Mod ujian: tiada perubahan dihantar ke TikTok") : r.result.message || t("Gagal"), st === "ok" || st === "dry_run" ? "success" : "error");
      if (st === "ok") res.reload();
    } catch (e: any) {
      toast(String(e?.message || e), "error");
    } finally {
      setBusyId("");
    }
  }
  return (
    <div className="space-y-3">
      <form className="glass flex flex-wrap items-center gap-2 rounded-2xl p-3" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <select className="input min-h-[40px] w-full !py-1.5 text-sm sm:!w-72" value={adv} onChange={(e) => { setAdv(e.target.value); setQuery({ adv: e.target.value, kw: kw.trim(), page: 1 }); }} aria-label={t("Akaun iklan")}>
          {accounts.map((a) => <option key={a.advertiser_id} value={a.advertiser_id}>{a.advertiser_name} ({a.advertiser_id})</option>)}
        </select>
        <label className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-fg" aria-hidden="true" />
          <input className="input min-h-[40px] w-full !py-1.5 !pl-9 text-sm" value={kw} onChange={(e) => setKw(e.target.value)} placeholder={t("Cari ID siaran atau teks")} aria-label={t("Cari ID siaran atau teks")} />
        </label>
        <button type="submit" className="btn min-h-[40px]"><Search className="h-4 w-4" aria-hidden="true" />{t("Cari")}</button>
      </form>
      {res.loading && !d ? <Loading /> : res.error ? <ErrorBox text={res.error} retry={res.reload} /> : !d?.posts.length ? (
        <div className="glass flex flex-col items-center gap-2 rounded-2xl px-4 py-10 text-center">
          <Film className="h-8 w-8 text-muted-fg" aria-hidden="true" />
          <p className="text-sm font-semibold text-ink">{query.kw ? t("Tiada siaran sepadan") : t("Tiada siaran Spark Ads yang dibenarkan dalam akaun ini")}</p>
          <p className="max-w-md text-xs text-muted-fg">{t("Siaran yang dibenarkan di sini boleh digunakan dengan identiti \"Pengguna kod kebenaran (Spark Ads)\" semasa Cipta Iklan.")}</p>
        </div>
      ) : (
        <>
          <div className={`overflow-x-auto rounded-2xl border border-line bg-white ${res.loading ? "opacity-60" : ""}`}>
            <table className="w-full min-w-[800px] text-left text-sm">
              <thead className="bg-slate-50 text-xs text-muted-fg">
                <tr><th className="px-3 py-2">{t("Siaran")}</th><th className="px-3 py-2">{t("Kreator")}</th><th className="px-3 py-2">{t("Status kebenaran")}</th><th className="px-3 py-2">{t("Tempoh kebenaran")}</th><th className="px-3 py-2"><span className="sr-only">{t("Tindakan")}</span></th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.posts.map((p) => (
                  <tr key={p.item_id} className="align-top">
                    <td className="px-3 py-3">
                      <div className="flex items-start gap-3">
                        {p.cover
                          ? <img src={p.cover} alt="" className="h-16 w-12 shrink-0 rounded-md bg-slate-100 object-cover" loading="lazy" referrerPolicy="no-referrer" />
                          : <span className="flex h-16 w-12 shrink-0 items-center justify-center rounded-md bg-slate-100"><Film className="h-4 w-4 text-muted-fg" aria-hidden="true" /></span>}
                        <div className="min-w-0">
                          <p className="line-clamp-2 max-w-[320px] text-ink">{p.text || "—"}</p>
                          <p className="mt-0.5 text-xs tabular-nums text-muted-fg">{p.item_id}{p.type ? ` · ${p.type === "CAROUSEL" ? t("Karusel") : t("Siaran video")}` : ""}{p.duration ? ` · ${Math.round(p.duration)}s` : ""}</p>
                          {p.preview && <a href={p.preview} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-primary hover:underline">{t("Pratonton")}</a>}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs">
                      <span className="pv font-semibold text-ink">{p.creator ?? "—"}</span>
                      {p.username && <span className="pv block text-muted-fg">@{p.username}</span>}
                    </td>
                    <td className="px-3 py-3 text-xs">
                      <span className={`chip ${/AUTHORIZED|VALID|ACTIVE/i.test(p.status ?? "") && !/UN|EXPIRED|INVALID/i.test(p.status ?? "") ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>
                        {p.status === "AUTHORIZED" ? t("Dibenarkan") : p.status === "EXPIRED" ? t("Tamat tempoh") : p.status ?? "—"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-xs tabular-nums">
                      {myt(p.auth_start)} – {myt(p.auth_end)}
                      {(() => {
                        const n = left(p.auth_end);
                        if (n == null || n > 7) return null;
                        return <span className={`chip mt-1 block w-fit ${n < 0 ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-900"}`}>{n < 0 ? t("Tamat tempoh") : n === 0 ? t("Tamat hari ini") : t("Tamat dalam {n} hari", { n })}</span>;
                      })()}
                    </td>
                    <td className="px-3 py-3 text-right">
                      <button type="button" className="btn-ghost !px-2 !py-1 text-xs text-red-700" disabled={!!busyId} onClick={() => unbind(p)} aria-label={t("Buang siaran {id}", { id: p.item_id })}>
                        {busyId === p.item_id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}{t("Buang")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-xs">
              <span className="tabular-nums text-muted-fg">{t("Halaman {a} / {b}", { a: d.page, b: pages })}</span>
              <button type="button" className="btn-ghost !p-1.5" disabled={d.page <= 1} onClick={() => setQuery((x) => ({ ...x, page: x.page - 1 }))} aria-label={t("Sebelum")}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
              <button type="button" className="btn-ghost !p-1.5" disabled={d.page >= pages} onClick={() => setQuery((x) => ({ ...x, page: x.page + 1 }))} aria-label={t("Seterusnya")}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
