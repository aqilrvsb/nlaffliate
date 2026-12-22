"use client";

import { useState } from "react";
import { AlertTriangle, Check, CheckCircle2, FlaskConical, Gauge, Loader2, Lock, Send, ShieldAlert, ShieldCheck, ShieldOff, X, XCircle, Zap } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { fmtRM } from "@/lib/format";
import type { Pacing } from "@/lib/livePacing";
import {
  LIMIT_BUDGET_ROI_SHARE, LIMIT_BUDGET_USED_PCT, LIMIT_ROOM_ROI_SHARE, LIMIT_UNDERUSED_PCT, PROT_MIN_ORDERS, SPEND_STALL_MIN,
  autoChips, budgetLine, limiter, protStrip, topUpState, type Limiter, type TopUpCheck,
} from "@/lib/liveCardRules";
import { CARD_AUTO, cardAutoBudgetValue } from "@/lib/liveCardSpec";
import { useAdsRole } from "./shellBits";
import { fmtRoas } from "./kit";

/**
 * LIVE Sekarang — the GMV Max controls right on the card (owner 22-12-2026: "semua memang default under
 * control"): on/off, daily budget and ROI target, always shown and filled with the current values.
 * Touching nothing changes nothing. A change shows one confirm line on the card (old → new · Sahkan /
 * Batal); only Sahkan sends it, through the same /api/brand/ads/gmv/action preview → commit as the full
 * dialog (lib/adsWrite.ts gate, audit, read-back). One tap: the preview's notes (e.g. TikTok's "keep the
 * ROI target 3 days") are shown on the confirm line and with the result; only a change that ends today's
 * ROI protection asks a second tap ("Faham, sahkan") — owner 22-12-2026, direct control. Kept out of
 * tabsAds.tsx so the wall stays light.
 *
 * Card rules (lib/liveCardRules.ts, owner 22-12-2026): "+30%" / "+50%" beside Bajet harian only FILL the
 * field (Sahkan still sends it, same path); the ROI-protection strip shows only when TikTok's campaign
 * info says protection is on. Both sit inside this block, so they reach exactly the roles that see it.
 * Deploy B (same file of rules): "Apa yang menghadkan sekarang" (one label, after the LIVE's first hour), the
 * Auto bajet / Hari promosi chips from TikTok's campaign info, and "Hidupkan auto bajet" (50% × 3), which only
 * stages the existing auto_budget action on the confirm line — Sahkan sends it, same preview → commit.
 */

/** TikTok's learning note the server adds to every ROI change (lib/adsGmv.ts planGmvAction). */
const ROI_NOTE = "Disyorkan kekalkan ROI target sekurang-kurangnya 3 hari selepas perubahan supaya sistem TikTok sempat belajar.";

/** The wall's gate: may this brand change GMV Max campaigns now (status + budget/ROI), and if not, why. */
export type LiveGate = { allowed: boolean; mode: string; demo: boolean; reasonKey?: string | null; reason?: string | null } | null;

type Gate = { allowed: boolean; mode: string; demo: boolean; reason: string | null; reasonKey: string | null };
type Plan = {
  before: Record<string, unknown>; after: Record<string, unknown>; warnings: string[]; gate: Gate; currency: string;
  protection?: { loses: boolean; reason: string | null } | null; access?: { decision: string; reason: string | null } | null;
};
type Result = { status: "dry_run" | "ok" | "error" | "blocked" | "proposed"; code?: number | null; message?: string | null };
type Act = "status" | "budget_roi" | "auto_budget";

async function postAction(body: Record<string, unknown>) {
  const r = await fetch("/api/brand/ads/gmv/action", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  return { ok: r.ok, d };
}

/** "500" / "500.5" for an input (no RM, no thousands separator). */
const plain = (n: number | null | undefined) => (n == null ? "" : String(Math.round(n * 100) / 100));
const num = (s: string) => Number(s.replace(/,/g, ".").trim());
const same = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && Math.round(a * 100) === Math.round(b * 100);
/** Short RM for the budget line: "RM360", "RM25", "RM17.23", "RM0.18" (whole ringgit from RM100). */
const rmShort = (n: number) => {
  const c = Math.round(n * 100) / 100;
  return Number.isInteger(c) || c >= 100 ? `RM${Math.round(c).toLocaleString("en-MY")}` : `RM${c.toFixed(2)}`;
};

export function LiveAdInline({ p, roi, roiIn, roiKnown, liveSpend, ageMin, stallMin, selling, early, gate, onDone, onMore }: {
  p: Pacing;
  /** This LIVE's GMV Max ROI so far (TikTok's figure, what the target is judged against). */
  roi: number;
  /** TikTok's GMV Max ROI has arrived for this LIVE (gross > 0) — not the sales ÷ spend estimate (lib/liveRoas.ts). */
  roiIn: boolean;
  /** The card's ROAS is not an estimate: TikTok's ROI is in, or there is no gross and no sales (ROI 0 is real). */
  roiKnown: boolean;
  /** This LIVE's own ad spend under this campaign (the card's matched room), for "LIVE ini: RMx". */
  liveSpend: number | null;
  /** Minutes since the LIVE started (the limiter label stays hidden in the first hour). */
  ageMin: number;
  /** Minutes the LIVE's ad spend has not moved (lib/liveCardRules.ts stallMinutes); null = unknown. */
  stallMin: number | null;
  /** The LIVE has sales or orders. */
  selling: boolean;
  /** The card's "awal" state (lib/liveCardRules.ts earlyRoas): this LIVE's own ROI isn't judged for a top-up. */
  early: boolean;
  gate: LiveGate;
  /** After a change: re-read the wall (its pacing carries the read-back). */
  onDone: () => void;
  /** "Lagi": the full dialog (name, end time, videos, boost sessions). */
  onMore: () => void;
}) {
  const t = useT();
  const tx = useText();
  const role = useAdsRole();
  const maxDel = p.bid_type === "NO_BID";
  const on = p.status === "ENABLE";
  const changes = p.roi_changes_today ?? null;
  const roiCap = !maxDel && changes != null && changes >= 2;
  const locked = !gate?.allowed;
  const testMode = !!gate && (gate.mode !== "live" || gate.demo);
  // null = untouched (the field shows the current value and follows the wall's refresh).
  const [budget, setBudget] = useState<string | null>(null);
  const [roiT, setRoiT] = useState<string | null>(null);
  const [flip, setFlip] = useState(false);
  // "Hidupkan auto bajet" staged on the confirm line (CARD_AUTO: +50% × 3); only Sahkan sends it.
  const [autoOn, setAutoOn] = useState(false);
  // The limiter label's one-line explanation (tap the label to show it).
  const [why, setWhy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null); // a preview waiting for the second tap
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ tone: "ok" | "test" | "sent" | "bad"; text: string; notes: string[] } | null>(null);

  const lockText = (key: string | null | undefined, reason: string | null | undefined) => {
    if (role === "marketer") {
      if (key === "toggle") return t("Brand belum menghidupkan kawalan iklan untuk tab ini (tab Sambungan brand).");
      if (key === "scope") return t("Akaun iklan TikTok brand perlu disambung semula oleh brand.");
      if (key === "no_account") return t("Brand belum memadankan akaun iklan di tab Sambungan.");
      if (key === "no_conn") return t("Brand belum menyambung akaun iklan TikTok.");
    }
    return reason ? tx(reason) : t("Kawalan iklan dikunci");
  };

  const bVal = budget == null ? null : num(budget);
  const rVal = roiT == null ? null : num(roiT);
  const bBad = budget != null && budget.trim() !== "" && !(bVal! > 0);
  const rBad = roiT != null && roiT.trim() !== "" && !(rVal! > 0 && rVal! <= 100);
  const bDirty = budget != null && budget.trim() !== "" && !bBad && !same(bVal, p.budget);
  const rDirty = !maxDel && roiT != null && roiT.trim() !== "" && !rBad && !same(rVal, p.target);
  const act: Act | null = flip ? "status" : autoOn ? "auto_budget" : bDirty || rDirty ? "budget_roi" : null;
  // Today's budget as amounts (lib/liveCardRules.ts budgetLine): the campaign's whole day, this LIVE apart.
  const line = budgetLine({ budget: p.budget, spendToday: p.spend_today, spendCampaign: p.spend_campaign, spendRooms: p.spend_rooms, liveSpend });
  // Promotion days: the field edits the base target; TikTok aims for the adjusted one today (a note, and
  // what "ROI low" is judged against). mult = TikTok's multiplier (90 / 80 / 70 %), from the two targets.
  const promo = !maxDel && p.promo_target != null && p.target != null && p.target > 0 ? p.promo_target : null;
  const mult = promo != null ? Math.round((promo / p.target!) * 10) * 10 : null;
  const aim = promo ?? p.target;
  const roiLow = !maxDel && !!aim && aim > 0 && roi > 0 && roi < aim;
  // Card rules: today's target = the promotion-days one while it applies, else the base one.
  const todayTarget = maxDel ? null : p.promo_target ?? p.target;
  // In the "awal" state the top-up judges the campaign's ROI today (its synced day row), not this young LIVE's.
  const dayRoi = p.day && p.day.cost > 0 ? p.day.gross / p.day.cost : null;
  const top = topUpState({ budget: p.budget, spendToday: line?.spent ?? p.spend_today, maxDel, target: todayTarget, roi, roiIn, topups: p.topups_today, early, dayRoi });
  const prot = protStrip({ enabled: p.roi_protection, bidType: p.bid_type, status: p.status, counts: p.prot_counts, target: todayTarget, day: p.day });
  // The top-up's conditions as a checklist with live numbers (owner 22-12-2026: "syarat … kelihatan supaya faham").
  const checkText = (c: TopUpCheck) =>
    c.key === "budget" ? t("Bajet {x}% (perlu ≥{m}%)", { x: c.used, m: c.need })
    : c.key === "topups" ? t("Top-up {n}/{m} hari ini", { n: c.n, m: c.max })
    : c.value == null ? (c.day ? t("ROI hari ini belum ada (perlu ≥{m})", { m: c.need.toFixed(2) }) : t("ROI TikTok belum masuk (perlu ≥{m})", { m: c.need.toFixed(2) }))
    : c.day ? t("ROI hari ini {x} (perlu ≥{m})", { x: c.value.toFixed(2), m: c.need.toFixed(2) })
    : t("ROI {x} (perlu ≥{m})", { x: c.value.toFixed(2), m: c.need.toFixed(2) });
  // Deploy B — what limits this LIVE now: one label, none in its first hour (lib/liveCardRules.ts limiter).
  const lim = limiter({ ageMin, status: p.status, maxDel, used: line?.pct ?? null, target: todayTarget, roi, roiKnown, liveSpend, stallMin, selling });
  const limLabel = (l: Limiter) => l === "budget" ? t("Bajet") : l === "stall" ? t("Tidak dihantar") : l === "room" ? t("Bilik") : t("Sasaran ROI");
  const limCls = (l: Limiter) => l === "budget" ? "bg-emerald-100 text-emerald-800" : l === "stall" ? "bg-red-100 text-red-800"
    : l === "room" ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-800";
  const limWhy = (l: Limiter) =>
    l === "budget" ? t("ROI melebihi {r}% sasaran dan bajet hari ini lebih {u}% digunakan — bajet yang menghadkan.", { r: Math.round(LIMIT_BUDGET_ROI_SHARE * 100), u: LIMIT_BUDGET_USED_PCT })
    : l === "stall" ? t("Spend tidak bergerak {n} minit walaupun LIVE dan kempen hidup — iklan tidak dihantar.", { n: Math.floor(stallMin ?? SPEND_STALL_MIN) })
    : l === "room" ? t("Spend berjalan tetapi ROI di bawah {r}% sasaran — bilik LIVE yang menghadkan.", { r: Math.round(LIMIT_ROOM_ROI_SHARE * 100) })
    : t("LIVE sedang menjual tetapi bajet hari ini kurang {u}% digunakan — sasaran ROI mungkin terlalu tinggi.", { u: LIMIT_UNDERUSED_PCT });
  // Auto bajet / Hari promosi chips: TikTok's campaign info only (absent = no chip, no guess).
  const chips = autoChips({ maxDel, auto: p.auto_budget, promo: p.promo_days, maxBudget: p.max_budget });
  const autoLine = t("Auto bajet: +{p}% setiap kali, sehingga {n} kali sehari.", { p: CARD_AUTO.pct, n: CARD_AUTO.limit });

  const reset = () => { setBudget(null); setRoiT(null); setFlip(false); setAutoOn(false); setPlan(null); setErr(""); };
  const edited = () => { setPlan(null); setErr(""); setDone(null); };

  const value = (a: Act) => a === "status"
    ? { operation_status: on ? "DISABLE" : "ENABLE" }
    : a === "auto_budget" ? cardAutoBudgetValue()
    : { budget: bDirty ? bVal : null, roas_bid: rDirty ? rVal : null };

  async function confirm() {
    if (!act || busy) return;
    const ids = { advertiser_id: p.advertiser_id, campaign_id: p.campaign_id, action: act };
    setBusy(true); setErr("");
    try {
      let plan0 = plan;
      if (!plan0) {
        const { ok, d } = await postAction({ ...ids, step: "preview", value: value(act) });
        if (!ok) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menyemak perubahan."));
        if (!d.gate?.allowed) { setErr(lockText(d.gate?.reasonKey, d.gate?.reason)); return; }
        if (d.access?.decision === "deny") { setErr(d.access.reason ? tx(d.access.reason) : t("Kawalan iklan dikunci")); return; }
        // Ends today's ROI protection: show it on the card and ask a second tap. Other notes go with the result.
        if (d.protection?.loses) { setPlan(d); return; }
        plan0 = d;
      }
      const { d } = await postAction({ ...ids, step: "commit", value: value(act) });
      const r: Result | undefined = d.result;
      if (!r) throw new Error(typeof d.error === "string" ? tx(d.error) : t("Gagal menghantar perubahan."));
      // The ROI note was already on the confirm line; keep only the other notes with the result.
      const notes = (plan0?.warnings ?? []).filter((w) => w !== plan0?.protection?.reason && w !== ROI_NOTE).map((w) => tx(w));
      setDone(
        r.status === "ok" ? { tone: "ok", text: t("Berjaya dihantar ke TikTok."), notes }
        : r.status === "dry_run" ? { tone: "test", text: t("Direkod dalam log (mod ujian). Tiada perubahan dihantar ke TikTok."), notes }
        : r.status === "proposed" ? { tone: "sent", text: t("Cadangan dihantar kepada brand. Ia dijalankan hanya selepas brand meluluskannya — lihat \"Cadangan marketer\"."), notes }
        : r.status === "blocked" ? { tone: "bad", text: r.message ? tx(r.message) : t("Kawalan iklan dikunci"), notes: [] }
        : { tone: "bad", text: `${t("TikTok menolak perubahan ini.")}${r.code != null ? ` (${r.code})` : ""}${r.message ? ` ${r.message}` : ""}`, notes: [] });
      reset();
      onDone();
    } catch (e: any) {
      setErr(e?.message || t("Gagal menghantar perubahan."));
    } finally {
      setBusy(false);
    }
  }

  const disabled = locked || busy;
  const input = "input !min-h-0 w-full !px-2 !py-1 text-sm font-semibold tabular-nums disabled:opacity-60";
  const summary = act === "status"
    ? (on ? t("Henti sementara kempen") : t("Aktifkan kempen"))
    : act === "auto_budget" ? t("Hidupkan auto bajet")
    : [bDirty ? `${t("Bajet")} ${p.budget != null ? fmtRM(p.budget) : "—"} → ${fmtRM(bVal!)}` : "",
       rDirty ? `ROI ${p.target != null ? fmtRoas(p.target) : "—"} → ${fmtRoas(rVal!)}` : ""].filter(Boolean).join(" · ");
  const danger = act === "status" && on;

  return (
    <div className="mt-2 space-y-1.5 rounded-lg border border-line bg-white/70 p-1.5 text-xs">
      {/* On / off + "Lagi" */}
      <div className="flex items-center justify-between gap-1.5">
        <button type="button" role="switch" aria-checked={on} disabled={disabled || flip}
          onClick={() => { edited(); setBudget(null); setRoiT(null); setAutoOn(false); setFlip(true); }}
          title={locked ? lockText(gate?.reasonKey, gate?.reason) : on ? t("Henti sementara") : t("Aktifkan")}
          className="flex min-w-0 items-center gap-1.5 rounded-md py-0.5 disabled:cursor-not-allowed">
          <span className={`relative inline-flex h-4 w-7 shrink-0 rounded-full transition-colors ${on ? "bg-emerald-500" : "bg-slate-300"} ${locked ? "opacity-60" : ""}`} aria-hidden="true">
            <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${on ? "left-3.5" : "left-0.5"}`} />
          </span>
          <span className={`truncate font-semibold ${on ? "text-emerald-800" : "text-slate-600"}`}>{on ? t("Iklan berjalan") : t("Dihentikan sementara")}</span>
        </button>
        <button type="button" onClick={onMore} className="-my-1.5 -mr-1 inline-flex min-h-[36px] min-w-[40px] shrink-0 items-center justify-end px-1 font-semibold text-primary hover:underline">
          {locked && <Lock className="mr-0.5 inline h-3 w-3" aria-hidden="true" />}{t("Lagi")}
        </button>
      </div>

      {/* What limits this LIVE now (after its first hour): one label; tap for the one-line reason. */}
      {lim && (
        <div>
          <button type="button" onClick={() => setWhy((v) => !v)} aria-expanded={why} title={t("Apa yang menghadkan sekarang")}
            className="-my-1 flex min-h-[36px] w-full min-w-0 items-center gap-1 text-left">
            <Gauge className="h-3 w-3 shrink-0 text-muted-fg" aria-hidden="true" />
            {/* Short so it always fits the card (owner screenshot: "Apa yang mengh…"); the full phrase is the tooltip. */}
            <span className="shrink-0 text-[11px] text-muted-fg">{t("Had sekarang")}:</span>
            <span className={`chip shrink-0 !px-1.5 !py-0 text-[11px] font-semibold ${limCls(lim)}`}>{limLabel(lim)}</span>
          </button>
          {why && <p className="text-[11px] leading-tight text-ink">{limWhy(lim)}</p>}
        </div>
      )}

      {/* Budget + ROI target, side by side */}
      <div className="grid grid-cols-2 gap-1.5">
        <div className="min-w-0">
          <label className="block">
            <span className="block truncate text-[11px] text-muted-fg">{t("Bajet harian")}</span>
            <span className="relative block">
              <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-muted-fg" aria-hidden="true">RM</span>
              <input className={`${input} !pl-7`} inputMode="decimal" disabled={disabled || flip || autoOn} aria-invalid={bBad || undefined}
                value={budget ?? plain(p.budget)} onChange={(e) => { edited(); setBudget(e.target.value); }}
                onKeyDown={(e) => { if (e.key === "Enter") void confirm(); if (e.key === "Escape") reset(); }} />
            </span>
          </label>
          {/* Top-up: fills the field only — Sahkan below sends it (same preview → commit). */}
          {top && (
            <span className="mt-1 flex flex-wrap gap-1">
              {top.steps.map((s) => {
                const label = t("Tambah bajet {p}% → {b}", { p: s.pct, b: fmtRM(s.budget) });
                return (
                  <button key={s.pct} type="button" disabled={disabled || flip || autoOn || !top.ok} title={label} aria-label={label}
                    onClick={() => { edited(); setBudget(plain(s.budget)); }}
                    className="inline-flex min-h-[36px] min-w-[44px] flex-1 items-center justify-center rounded-md border border-emerald-300 bg-emerald-50 px-1 text-xs font-bold tabular-nums text-emerald-800 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:border-line disabled:bg-slate-50 disabled:text-slate-400">
                    +{s.pct}%
                  </button>
                );
              })}
            </span>
          )}
        </div>
        <label className="min-w-0">
          <span className="block truncate text-[11px] text-muted-fg">{t("Sasaran ROI")}</span>
          {maxDel ? (
            <span className="block rounded-lg border border-line bg-slate-50 px-2 py-1 text-sm font-semibold text-slate-600">{t("Max Delivery")}</span>
          ) : (
            <input className={input} inputMode="decimal" disabled={disabled || flip || autoOn || roiCap} aria-invalid={rBad || undefined}
              title={roiCap ? t("Had 2 perubahan ROI hari ini sudah dicapai.") : undefined}
              value={roiT ?? plain(p.target)} onChange={(e) => { edited(); setRoiT(e.target.value); }}
              onKeyDown={(e) => { if (e.key === "Enter") void confirm(); if (e.key === "Escape") reset(); }} />
          )}
          <span className="block text-[11px] leading-tight tabular-nums text-muted-fg">
            <span className={roiLow ? "text-red-700" : ""}>ROI {fmtRoas(roi)}</span>{!maxDel && changes != null && <span className={changes >= 2 ? "text-red-700" : ""}> · {changes}/2 {t("hari ini")}</span>}
          </span>
          {promo != null && <span className="block text-[11px] leading-tight text-amber-800">{t("Hari promosi: {x} hari ini", { x: fmtRoas(promo) })}</span>}
        </label>
      </div>
      {/* The top-up's conditions, always shown right under the buttons: green tick = met, grey cross = not yet.
          All ticked ⇔ the buttons are live (same computation, lib/liveCardRules.ts topUpState). */}
      {top && (
        <ul className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] leading-tight tabular-nums"
          title={t("Butang top-up aktif bila ketiga-tiga syarat dipenuhi. Anda masih boleh taip bajet sendiri bila-bila masa.")}
          aria-label={t("Syarat top-up")}>
          {top.checks.map((c) => (
            <li key={c.key} className={`inline-flex items-center gap-0.5 ${c.ok ? "text-emerald-700" : "text-slate-500"}`}>
              {c.ok ? <Check className="h-3 w-3 shrink-0" aria-hidden="true" /> : <X className="h-3 w-3 shrink-0" aria-hidden="true" />}
              <span className="sr-only">{c.ok ? t("Dipenuhi") : t("Belum dipenuhi")}: </span>
              {checkText(c)}
            </li>
          ))}
        </ul>
      )}
      {/* Today's budget under Bajet harian, full width (one line each even at 390 px): the campaign's day, then this LIVE. */}
      {line && (
        <div className="text-[11px] leading-tight tabular-nums">
          <p className={line.pct >= 80 ? "text-red-700" : "text-muted-fg"} title={t("termasuk LIVE lain kempen ini hari ini")}>
            {t("Hari ini: {s} / {b} ({n}%)", { s: rmShort(line.spent), b: rmShort(line.budget), n: line.pct })}
          </p>
          {line.live != null && <p className="text-muted-fg">{t("LIVE ini: {x}", { x: rmShort(line.live) })}</p>}
        </div>
      )}
      {roiCap && <p className="text-[11px] text-red-700">{t("Had 2 perubahan ROI hari ini sudah dicapai.")}</p>}
      {(bBad || rBad) && <p className="text-[11px] text-red-700">{rBad ? t("ROI target mesti 0.1–100.") : t("Bajet mesti lebih daripada 0.")}</p>}

      {/* Auto bajet / Hari promosi (TikTok's campaign info) + "Hidupkan auto bajet" (stages the auto_budget action). */}
      {(chips.auto || chips.promo != null) && (
        <div className="flex flex-wrap items-center gap-1 text-[11px] leading-tight">
          {chips.auto && (
            <span className={`chip !px-1.5 !py-0 text-[11px] font-semibold ${chips.auto.on ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}
              title={chips.auto.on && chips.auto.pct != null && chips.auto.limit != null
                ? t("Auto bajet: +{p}% setiap kali, sehingga {n} kali sehari.", { p: chips.auto.pct, n: chips.auto.limit }) : undefined}>
              {t("Auto bajet")}: {chips.auto.on ? t("Hidup") : t("Mati")}
            </span>
          )}
          {chips.max != null && <span className="tabular-nums text-muted-fg">{t("boleh naik hingga {x} hari ini", { x: rmShort(chips.max) })}</span>}
          {chips.promo != null && (
            <span className={`chip !px-1.5 !py-0 text-[11px] font-semibold ${chips.promo ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
              {t("Hari promosi")}: {chips.promo ? t("Hidup") : t("Mati")}
            </span>
          )}
          {chips.offerAuto && (
            <button type="button" disabled={disabled || flip || autoOn} title={autoLine}
              onClick={() => { edited(); setBudget(null); setRoiT(null); setAutoOn(true); }}
              className="ml-auto inline-flex min-h-[36px] items-center gap-1 rounded-md border border-sky-300 bg-sky-50 px-2 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:cursor-not-allowed disabled:border-line disabled:bg-slate-50 disabled:text-slate-400">
              <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("Hidupkan auto bajet")}
            </button>
          )}
        </div>
      )}

      {/* ROI protection: TikTok's campaign info says off → one grey line; unknown → nothing. */}
      {prot?.state === "none" && (
        <p className="flex items-center gap-1 rounded-md bg-slate-50 px-1.5 py-1 text-[11px] leading-tight text-slate-600">
          <ShieldOff className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{t("Perlindungan ROI")}: {t("tiada pada kempen ini")}</span>
        </p>
      )}
      {prot && prot.state !== "none" && (
        <div className={`rounded-md px-1.5 py-1 text-[11px] leading-tight ${prot.state === "lost" ? "bg-red-50 text-red-800" : prot.state === "risk" ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900"}`}>
          <p className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
            {prot.state === "lost" ? <ShieldOff className="h-3 w-3 shrink-0" aria-hidden="true" />
              : prot.state === "risk" ? <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
              : <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />}
            <span className="font-semibold">
              {t("Perlindungan ROI")}: {prot.state === "lost" ? t("Hilang hari ini") : prot.state === "risk" ? t("Berisiko") : t("Dilindungi")}
            </span>
            {prot.orders != null && <span className="tabular-nums">· {t("{n} / {m} pesanan hari ini", { n: prot.orders, m: PROT_MIN_ORDERS })}</span>}
            {prot.credit != null && <span className="tabular-nums">· {t("Kredit {v}", { v: fmtRM(prot.credit) })} ({t("anggaran")})</span>}
          </p>
          {prot.eligible === false && prot.orders != null && (
            <p className="mt-0.5">{t("Belum layak kredit — perlu lebih {m} pesanan hari ini (kini {n})", { m: PROT_MIN_ORDERS, n: prot.orders })}</p>
          )}
          {prot.reason && <p className="mt-0.5">{tx(prot.reason)}</p>}
        </div>
      )}

      {/* The one confirm line */}
      {act && (
        <div className={`space-y-1 rounded-md px-1.5 py-1 ${danger ? "bg-red-50" : "bg-sky-50"}`}>
          <p className="break-words font-semibold text-ink">{summary}</p>
          {act === "auto_budget" && <p className="text-[11px] text-ink">{autoLine}</p>}
          {act === "auto_budget" && role === "marketer" && <p className="text-[11px] text-muted-fg">{t("Sebagai marketer, perubahan mungkin dihantar sebagai cadangan kepada brand.")}</p>}
          {rDirty && act === "budget_roi" && mult != null && (
            <p className="text-[11px] text-amber-900">{t("Hari promosi: TikTok guna ROI {y} hari ini ({m}% daripada sasaran).", { y: fmtRoas(Math.round(rVal! * mult) / 100), m: mult })}</p>
          )}
          {danger && (
            <p className="flex items-start gap-1 text-[11px] font-semibold text-red-800"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{t("Henti sementara membatalkan perlindungan ROI TikTok untuk hari ini. Iklan LIVE berhenti sendiri bila host tamat LIVE.")}</p>
          )}
          {rDirty && act === "budget_roi" && changes === 0 && (
            <p className="flex items-start gap-1 text-[11px] text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{t("TikTok syorkan paling banyak 1 perubahan ROI sehari.")}</p>
          )}
          {rDirty && act === "budget_roi" && changes === 1 && (
            <p className="flex items-start gap-1 text-[11px] font-semibold text-red-800"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{t("Ini perubahan ke-2 hari ini. Perubahan ke-3 membatalkan perlindungan ROI hari ini.")}</p>
          )}
          {rDirty && act === "budget_roi" && p.target != null && rVal != null && rVal < p.target && (
            <p className="flex items-start gap-1 text-[11px] text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{t("Menurunkan ROI juga merendahkan sasaran yang dilindungi hari ini.")}</p>
          )}
          {rDirty && act === "budget_roi" && !plan && (
            <p className="flex items-start gap-1 text-[11px] text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{tx(ROI_NOTE)}</p>
          )}
          {plan?.protection?.loses && (
            <p className="flex items-start gap-1 text-[11px] font-semibold text-red-800">
              <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{t("Perubahan ini akan menggugurkan ROI protection hari ini")}
            </p>
          )}
          {plan?.warnings.filter((w) => w !== plan.protection?.reason).map((w) => (
            <p key={w} className="flex items-start gap-1 text-[11px] text-amber-900"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{tx(w)}</p>
          ))}
          {testMode && <p className="flex items-start gap-1 text-[11px] text-amber-900"><FlaskConical className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{t("Mod ujian — tiada perubahan dihantar ke TikTok. Tindakan ini hanya direkod dalam log.")}</p>}
          <div className="flex gap-1.5">
            <button type="button" disabled={busy} onClick={() => void confirm()}
              className={`btn min-h-[36px] flex-1 justify-center !px-2 !py-1.5 text-xs ${danger ? "!bg-red-600 hover:!bg-red-700" : ""}`}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {plan ? (plan.access?.decision === "proposal" ? t("Hantar cadangan") : t("Faham, sahkan")) : t("Sahkan")}
            </button>
            <button type="button" disabled={busy} onClick={reset} className="btn-ghost min-h-[36px] !px-3 !py-1.5 text-xs">{t("Batal")}</button>
          </div>
        </div>
      )}

      {locked && <p className="flex items-start gap-1 text-[11px] text-slate-700"><Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{lockText(gate?.reasonKey, gate?.reason)}</p>}
      {err && <p className="flex items-start gap-1 text-[11px] text-red-700"><XCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{err}</p>}
      {done && !act && (
        <p className={`flex items-start gap-1 text-[11px] ${done.tone === "ok" ? "text-emerald-800" : done.tone === "test" ? "text-amber-900" : done.tone === "sent" ? "text-sky-900" : "text-red-700"}`}>
          {done.tone === "ok" ? <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            : done.tone === "test" ? <FlaskConical className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            : done.tone === "sent" ? <Send className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            : <XCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />}
          <span>{done.text}{done.notes.map((w) => <span key={w} className="block text-amber-900">{w}</span>)}</span>
        </p>
      )}
    </div>
  );
}
