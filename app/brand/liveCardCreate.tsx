"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FlaskConical, Loader2, Lock, Plus, Power, SlidersHorizontal, XCircle } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { fmtRM } from "@/lib/format";
import {
  CARD_AUTO, CARD_PROMO, cardAutoBudgetValue, cardCreateValue, cardMaxToday, cardPromoOn, cardPromoValue,
} from "@/lib/liveCardSpec";
import type { CardDefaults, CardVerdict } from "@/lib/liveCardCreate";
import { money, useAdsRole } from "./shellBits";
import type { LiveGate } from "./liveAdInline";

/**
 * LIVE Sekarang — "Cipta kempen" on a card whose LIVE has no GMV Max ads (owner 22-12-2026). The button shows
 * only when TikTok allows a LIVE campaign for this account now (lib/liveCardCreate.ts cardCheck); otherwise a
 * plain-Malay reason, "Hidupkan semula" for the host's paused campaign, or "Kawal iklan" for one that runs.
 * Sahkan sends the SAME create as GMV Max → Cipta (POST /api/brand/ads/gmv/create, lib/liveCardSpec.ts
 * cardCreateValue), then two follow-up updates through the proven actions: auto budget, then promotion days.
 * Each part reports its own result; a refused part gets a "Cuba lagi".
 */

export type CardCheckResp = { gate: LiveGate; verdicts: Record<string, CardVerdict> };

const lc = (s: string) => s.trim().replace(/^@/, "").toLowerCase();
const newRequestId = () => `${Date.now()}${String(Math.floor(Math.random() * 1e5)).padStart(5, "0")}`;
const num = (s: string) => Number(s.replace(/,/g, ".").trim());
const r1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

/** One check for all on-air hosts without ads: on change of that set, and every 3 min. */
export function useCardCheck(enabled: boolean, users: string[]) {
  const key = [...new Set(users.map(lc))].sort().join(",");
  const [data, setData] = useState<CardCheckResp | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled || !key) { setData(null); return; }
    let live = true;
    const run = () => {
      fetch(`/api/brand/ads/gmv/card-create?part=check&u=${encodeURIComponent(key)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (live && d?.verdicts) setData(d); })
        .catch(() => null);
    };
    run();
    const id = setInterval(run, 3 * 60_000);
    return () => { live = false; clearInterval(id); };
  }, [enabled, key, n]);
  return { data, reload: () => setN((x) => x + 1) };
}

type Part = { tone: "ok" | "test" | "sent" | "bad"; text: string; retry?: () => void };
type Done = {
  create: Part; auto: Part | null; promo: Part | null;
  campaign: { adv: string; cid: string } | null;
  readback: string | null;
};

async function post(url: string, body: Record<string, unknown>) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, d };
}

export function LiveCardCreate({ username, v, gate, onOpen, onDone }: {
  username: string;
  v: CardVerdict | undefined;
  /** The wall's gate for status / budget changes (Hidupkan semula); the create has its own in the verdict. */
  gate: LiveGate;
  /** Open the full campaign dialog (GMV Max → Kawal iklan). */
  onOpen: (adv: string, cid: string) => void;
  /** After a write: re-read the wall and the check. */
  onDone: () => void;
}) {
  const t = useT();
  const tx = useText();
  const role = useAdsRole();
  const [open, setOpen] = useState(false);
  const [opt, setOpt] = useState(0);
  const [d, setD] = useState<CardDefaults | null>(null);
  const [budget, setBudget] = useState("");
  const [roi, setRoi] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [wake, setWake] = useState<"ask" | Part | null>(null);

  const options = v?.state === "ok" ? v.options : [];
  const choice = options[opt] ?? options[0];

  // Defaults for the chosen ad account (read fresh when the form opens or the account changes).
  useEffect(() => {
    if (!open || !choice) return;
    let live = true;
    setD(null); setErr("");
    fetch(`/api/brand/ads/gmv/card-create?part=defaults&adv=${encodeURIComponent(choice.advertiser_id)}&store=${encodeURIComponent(choice.store_id)}&u=${encodeURIComponent(username)}`)
      .then(async (r) => ({ ok: r.ok, j: await r.json().catch(() => ({})) }))
      .then(({ ok, j }) => {
        if (!live) return;
        if (!ok || !j.defaults) { setErr(typeof j.error === "string" ? tx(j.error) : t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.")); return; }
        const x = j.defaults as CardDefaults;
        setD(x);
        setBudget(String(x.budget));
        setRoi(x.roi != null ? x.roi.toFixed(1) : "");
      })
      .catch(() => { if (live) setErr(t("Tidak dapat membaca data TikTok. Cuba lagi sebentar.")); });
    return () => { live = false; };
  }, [open, choice?.advertiser_id, choice?.store_id, username]); // eslint-disable-line react-hooks/exhaustive-deps

  const testMode = !!gate && (gate.mode !== "live" || gate.demo);
  const box = "mt-2 space-y-1 rounded-lg border border-line bg-white/70 p-1.5 text-xs";
  const tone = (p: Part) => (p.tone === "ok" ? "text-emerald-800" : p.tone === "bad" ? "text-red-800" : p.tone === "sent" ? "text-sky-800" : "text-amber-900");
  const icon = (p: Part) => p.tone === "ok" ? <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
    : p.tone === "bad" ? <XCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
    : <FlaskConical className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />;
  const line = (p: Part, k: string) => (
    <div key={k} className={`flex items-start gap-1 text-[11px] ${tone(p)}`}>
      {icon(p)}<span className="min-w-0 break-words">{p.text}</span>
      {p.retry && <button type="button" disabled={busy} onClick={p.retry} className="ml-auto shrink-0 font-semibold text-primary underline">{t("Cuba lagi")}</button>}
    </div>
  );
  const ctlBtn = (adv: string, cid: string) => (
    <button type="button" onClick={() => onOpen(adv, cid)} className="btn-ghost mt-1 w-full justify-center !py-1 text-xs">
      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("Kawal iklan")}
    </button>
  );

  /* ── After a create: the result per part + the control button ── */
  if (done) {
    return (
      <div className={box}>
        {line(done.create, "c")}
        {done.auto && line(done.auto, "a")}
        {done.promo && line(done.promo, "p")}
        {done.readback && <p className="text-[11px] text-ink">{done.readback}</p>}
        {done.create.tone === "ok" && <p className="text-[11px] font-semibold text-amber-900">{t("Hari pertama: jangan nilai, jangan ubah ROI.")}</p>}
        {done.campaign && ctlBtn(done.campaign.adv, done.campaign.cid)}
      </div>
    );
  }

  if (!v) return null;

  /* ── Not "ok": the reason, or the host's own campaign ── */
  if (v.state === "running" && v.campaign) {
    return (
      <div className={box}>
        <p className="text-[11px] text-muted-fg">{v.reason}</p>
        {ctlBtn(v.campaign.advertiser_id, v.campaign.campaign_id)}
      </div>
    );
  }
  if (v.state === "paused" && v.campaign) {
    const c = v.campaign;
    const wakeUp = async () => {
      if (inFlight.current) return;
      inFlight.current = true; setBusy(true);
      try {
        const { ok, d: j } = await post("/api/brand/ads/gmv/action", {
          step: "commit", advertiser_id: c.advertiser_id, campaign_id: c.campaign_id, action: "status", value: { operation_status: "ENABLE" },
        });
        const r = j?.result;
        setWake(!r ? { tone: "bad", text: typeof j?.error === "string" ? tx(j.error) : t("Gagal menghantar perubahan.") }
          : r.status === "ok" ? { tone: "ok", text: t("Kempen dihidupkan semula.") }
          : r.status === "dry_run" ? { tone: "test", text: t("Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan ini hanya direkod dalam log.") }
          : r.status === "proposed" ? { tone: "sent", text: t("Cadangan dihantar kepada brand untuk kelulusan.") }
          : { tone: "bad", text: r.message ? tx(r.message) : t("Gagal menghantar perubahan.") });
        if (ok && r?.status === "ok") onDone();
      } finally {
        inFlight.current = false; setBusy(false);
      }
    };
    return (
      <div className={box}>
        <p className="break-words text-[11px] text-muted-fg">{v.reason} <span className="text-ink">{c.name}</span></p>
        {wake && wake !== "ask" && line(wake, "w")}
        {wake === "ask" ? (
          <div className="space-y-1 rounded-md bg-sky-50 px-1.5 py-1">
            <p className="text-[11px] text-ink">{t("Iklan akan mula berbelanja serta-merta selepas diaktifkan.")}</p>
            {testMode && <p className="text-[11px] text-amber-900">{t("Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan ini hanya direkod dalam log.")}</p>}
            <div className="flex gap-1.5">
              <button type="button" disabled={busy} onClick={wakeUp} className="btn min-h-[36px] flex-1 justify-center !px-2 !py-1.5 text-xs">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}{t("Sahkan")}
              </button>
              <button type="button" disabled={busy} onClick={() => setWake(null)} className="btn-ghost min-h-[36px] flex-1 justify-center !px-2 !py-1.5 text-xs">{t("Batal")}</button>
            </div>
          </div>
        ) : !(wake && wake.tone === "ok") && (
          <div className="flex gap-1.5">
            <button type="button" onClick={() => setWake("ask")} className="btn mt-1 min-h-[36px] flex-1 justify-center !px-2 !py-1 text-xs">
              <Power className="h-3.5 w-3.5" aria-hidden="true" />{t("Hidupkan semula")}
            </button>
            <button type="button" onClick={() => onOpen(c.advertiser_id, c.campaign_id)} className="btn-ghost mt-1 min-h-[36px] justify-center !px-2 !py-1 text-xs" title={t("Kawal iklan")}>
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    );
  }
  if (v.state !== "ok") {
    return (
      <p className="mt-2 flex items-start gap-1 text-[11px] leading-snug text-muted-fg">
        {v.state === "locked" && <Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 break-words">{v.reason}</span>
      </p>
    );
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="btn mt-2 min-h-[36px] w-full justify-center !py-1 text-xs">
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />{t("Cipta kempen")}
      </button>
    );
  }

  /* ── The form: agreed defaults, one confirm box, Sahkan ── */
  const cur = d?.currency ?? choice?.currency ?? "MYR";
  const bVal = num(budget);
  const rVal = num(roi);
  const bBad = !(bVal > 0);
  const rBad = !(rVal > 0 && rVal <= 100);
  const maxToday = bBad ? null : cardMaxToday(bVal);
  const promoOn = !rBad && (d?.break_even != null ? cardPromoOn(rVal, d.break_even) : !!d?.promo_on);
  const maxRm = maxToday != null && d ? maxToday / (d.per_myr || 1) : null;
  const lowBal = d?.balance_rm != null && maxRm != null && d.balance_rm < maxRm;
  const rec = d?.recommend?.roas_bid ?? null;

  const commit = async (requestId: string) => {
    if (!d || !choice || bBad || rBad || inFlight.current) return;
    inFlight.current = true; setBusy(true); setErr("");
    try {
      const value = cardCreateValue({
        advertiser_id: d.advertiser_id, store_id: d.store_id, identity_id: d.identity_id, campaign_name: d.name,
        budget: bVal, roas_bid: Math.round(rVal * 10) / 10, request_id: requestId,
      });
      const { d: j } = await post("/api/brand/ads/gmv/create", { step: "commit", value });
      const r = j?.result;
      if (!r) { setErr(typeof j?.error === "string" ? tx(j.error) : t("Gagal menghantar perubahan.")); return; }
      if (r.status !== "ok") {
        const create: Part = r.status === "dry_run" ? { tone: "test", text: t("Mod ujian — kempen tidak dihantar ke TikTok. Tindakan ini hanya direkod dalam log.") }
          : r.status === "proposed" ? { tone: "sent", text: t("Cadangan dihantar kepada brand untuk kelulusan.") }
          : r.status === "pending" ? { tone: "sent", text: t("Kempen sedang dicipta — semak Tugasan & Log.") }
          : { tone: "bad", text: t("Kempen tidak dicipta: {m}", { m: r.message ? tx(r.message) : t("Gagal menghantar perubahan.") }) };
        if (create.tone === "bad") create.retry = () => { setDone(null); void commit(newRequestId()); };
        // Practice: say what a real Sahkan does next, so the whole chain is seen (the follow-ups are not rehearsed).
        const next: Part | null = r.status !== "dry_run" ? null : {
          tone: "test", text: promoOn ? t("Dalam mod sebenar: kempen dicipta, kemudian auto bajet dan hari promosi dipasang.")
            : t("Dalam mod sebenar: kempen dicipta, kemudian auto bajet dipasang (hari promosi kekal tutup — ROI hari promosi di bawah pulang modal)."),
        };
        setDone({ create, auto: next, promo: null, campaign: null, readback: null });
        return;
      }
      const cid = String(r.verified?.campaign_id ?? r.verified?.id ?? "");
      const camp = cid ? { adv: d.advertiser_id, cid } : null;
      let readback = r.verified ?? null;
      const state: Done = { create: { tone: "ok", text: t("Kempen dicipta") }, auto: null, promo: null, campaign: camp, readback: null };
      const step = async (action: "auto_budget" | "promotion_days", value: Record<string, unknown>): Promise<Part> => {
        if (!camp) return { tone: "bad", text: t("ID kempen tiada dalam jawapan TikTok — buka Kawal iklan.") };
        const { d: a } = await post("/api/brand/ads/gmv/action", { step: "commit", advertiser_id: camp.adv, campaign_id: camp.cid, action, value });
        const x = a?.result;
        if (x?.status === "ok" && x.verified) readback = { ...(readback ?? {}), ...x.verified };
        const label = action === "auto_budget" ? t("Auto bajet") : t("Hari promosi");
        return !x ? { tone: "bad", text: `${label}: ${typeof a?.error === "string" ? tx(a.error) : t("Gagal menghantar perubahan.")}` }
          : x.status === "ok" ? { tone: "ok", text: `${label}: ${t("dihidupkan")}` }
          : x.status === "dry_run" ? { tone: "test", text: `${label}: ${t("mod ujian, tidak dihantar")}` }
          : x.status === "proposed" ? { tone: "sent", text: `${label}: ${t("cadangan dihantar kepada brand")}` }
          : { tone: "bad", text: `${label}: ${t("ditolak TikTok")} (${x.message ? tx(x.message) : x.code ?? "?"})` };
      };
      const show = () => setDone({ ...state, readback: readbackLine(readback) });
      const runAuto = async () => {
        state.auto = await step("auto_budget", cardAutoBudgetValue());
        if (state.auto.tone === "bad") state.auto.retry = () => void retry("auto");
      };
      const runPromo = async () => {
        state.promo = await step("promotion_days", cardPromoValue());
        if (state.promo.tone === "bad") state.promo.retry = () => void retry("promo");
      };
      const retry = async (which: "auto" | "promo") => {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true);
        try { await (which === "auto" ? runAuto() : runPromo()); show(); }
        finally { inFlight.current = false; setBusy(false); }
      };
      await runAuto();
      if (promoOn) await runPromo();
      else state.promo = { tone: "test", text: t("Hari promosi: tidak dihidupkan — ROI hari promosi di bawah pulang modal.") };
      show();
      onDone();
    } catch {
      setErr(t("Gagal menghantar perubahan."));
    } finally {
      inFlight.current = false; setBusy(false);
    }
  };

  // TikTok's own read-back: stored ROI, today's promotion-days ROI, auto budget's ceiling, ROI protection.
  function readbackLine(x: any): string | null {
    if (!x) return null;
    const parts: string[] = [];
    if (x.roas_bid != null) parts.push(t("ROI {r}", { r: Number(x.roas_bid).toFixed(1) }));
    const adj = x.promotion_days?.adjusted_roas_bid ?? x.adjusted_roas_bid;
    if (adj != null) parts.push(t("ROI hari promosi {r}", { r: Number(adj).toFixed(1) }));
    const maxB = x.auto_budget?.maximum_budget;
    if (maxB != null) parts.push(t("bajet maksimum hari ini {m}", { m: money(Number(maxB), cur) }));
    if (typeof x.roi_protection_enabled === "boolean") parts.push(x.roi_protection_enabled ? t("perlindungan ROI: ada") : t("perlindungan ROI: tiada"));
    return parts.length ? `${t("TikTok")}: ${parts.join(" · ")}` : null;
  }

  const input = "w-full min-w-0 rounded-md border border-line bg-white px-1.5 py-1 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/40 aria-[invalid]:border-red-400";
  return (
    <div className={box}>
      {options.length > 1 && (
        <label className="block">
          <span className="text-[11px] text-muted-fg">{t("Akaun iklan")}</span>
          <select className={input} value={opt} disabled={busy} onChange={(e) => setOpt(Number(e.target.value))}>
            {options.map((o, i) => <option key={`${o.advertiser_id}|${o.store_id}`} value={i}>{o.advertiser_name}</option>)}
          </select>
        </label>
      )}
      {!d && !err && <p className="flex items-center gap-1 text-[11px] text-muted-fg"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />{t("Membaca cadangan TikTok…")}</p>}
      {d && (
        <>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="min-w-0">
              <span className="text-[11px] text-muted-fg">{t("Bajet harian")} ({cur === "MYR" ? "RM" : cur})</span>
              <input className={input} inputMode="decimal" value={budget} aria-invalid={bBad || undefined} disabled={busy} onChange={(e) => setBudget(e.target.value)} />
            </label>
            <label className="min-w-0">
              <span className="text-[11px] text-muted-fg">{t("Sasaran ROI")}</span>
              <input className={input} inputMode="decimal" value={roi} aria-invalid={rBad || undefined} disabled={busy} onChange={(e) => setRoi(e.target.value)} />
            </label>
          </div>
          {/* Where the defaults came from */}
          {d.roi_src === "tiktok" && <p className="text-[11px] text-muted-fg">{t("ROI = cadangan TikTok untuk akaun ini.")}</p>}
          {d.roi_src === "breakeven" && rec != null && (
            <p className="flex items-start gap-1 text-[11px] text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              {d.break_even != null
                ? t("Cadangan TikTok {x} di bawah pulang modal {y}.", { x: r1(rec), y: d.roi != null ? d.roi.toFixed(1) : "—" })
                : t("Cadangan TikTok {x} di bawah pulang modal brand.", { x: r1(rec) })}{" "}
              {t("Sasaran di atas cadangan boleh memperlahankan iklan.")}
            </p>
          )}
          {d.roi_src === "host7d" && <p className="text-[11px] text-muted-fg">{t("Tiada cadangan TikTok — ROI = ROI LIVE akaun ini 7 hari.")}</p>}
          {d.roi_src === "median" && <p className="text-[11px] text-muted-fg">{t("Tiada cadangan TikTok — ROI = median kempen LIVE brand yang aktif.")}</p>}
          {d.roi_src == null && <p className="text-[11px] text-amber-900">{t("Tiada cadangan TikTok — isi sasaran ROI.")}</p>}
          {d.budget_src === "history" && <p className="text-[11px] text-muted-fg">{t("Bajet = 2 × median belanja LIVE harian akaun ini (14 hari).")}</p>}
          {d.budget_src === "tiktok" && <p className="text-[11px] text-muted-fg">{t("Bajet = cadangan TikTok.")}</p>}
          {d.budget_src === "floor" && <p className="text-[11px] text-muted-fg">{t("Bajet minimum {m}.", { m: money(d.budget, cur) })}</p>}

          {/* The one confirm box */}
          {!bBad && !rBad && (
            <div className="space-y-1 rounded-md bg-sky-50 px-1.5 py-1">
              <p className="break-words font-semibold text-ink">
                {t("Bajet {b} · ROI {r} · Auto bajet boleh naikkan belanja hari ini sehingga {m} · Tiada masa tamat · Iklan terus berjalan",
                  { b: money(bVal, cur), r: r1(rVal), m: money(maxToday!, cur) })}
              </p>
              <p className="text-[11px] text-ink">
                {promoOn
                  ? t("Hari promosi: hidup — ROI {r} dan bajet +{p}% × {n} pada hari promosi TikTok.", { r: r1((rVal * CARD_PROMO.mult) / 100), p: CARD_PROMO.pct, n: CARD_PROMO.limit })
                  : t("Hari promosi: tutup — ROI hari promosi ({r}) di bawah pulang modal.", { r: r1((rVal * CARD_PROMO.mult) / 100) })}
              </p>
              <p className="text-[11px] text-muted-fg">{t("Auto bajet: +{p}% setiap kali, sehingga {n} kali sehari.", { p: CARD_AUTO.pct, n: CARD_AUTO.limit })}</p>
              {lowBal && (
                <p className="flex items-start gap-1 text-[11px] text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                  {t("Baki akaun iklan {b} — kurang daripada belanja maksimum hari ini ({m}).", { b: fmtRM(d.balance_rm!), m: fmtRM(maxRm!) })}
                </p>
              )}
              {d.shop_ads && (
                <p className="flex items-start gap-1 text-[11px] text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                  {t("Akaun TikTok ini juga digunakan oleh Shopping Ads lain yang aktif — semak di TikTok Ads Manager.")}
                </p>
              )}
              <p className="text-[11px] font-semibold text-amber-900">{t("Hari pertama: jangan nilai, jangan ubah ROI.")}</p>
              {testMode && <p className="flex items-start gap-1 text-[11px] text-amber-900"><FlaskConical className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{t("Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan ini hanya direkod dalam log.")}</p>}
              {role === "marketer" && <p className="text-[11px] text-muted-fg">{t("Sebagai marketer, perubahan mungkin dihantar sebagai cadangan kepada brand.")}</p>}
            </div>
          )}
        </>
      )}
      {err && <p className="flex items-start gap-1 text-[11px] text-red-800"><XCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{err}</p>}
      <div className="flex gap-1.5">
        <button type="button" disabled={busy || !d || bBad || rBad} onClick={() => d && void commit(d.request_id)}
          className="btn min-h-[36px] flex-1 justify-center !px-2 !py-1.5 text-xs">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}{t("Sahkan")}
        </button>
        <button type="button" disabled={busy} onClick={() => { setOpen(false); setErr(""); }} className="btn-ghost min-h-[36px] flex-1 justify-center !px-2 !py-1.5 text-xs">{t("Batal")}</button>
      </div>
    </div>
  );
}
