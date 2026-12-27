import db from "@/lib/db";
import { brandAdsControl, type AdsControl } from "@/lib/adsWrite";
import { rateMap } from "@/lib/fx";
import { makeT, type TFn } from "@/lib/i18n";

/**
 * Marketer access to a brand's ads ("Akses Iklan Marketer" in the brand's Profile).
 *
 * The brand grants named marketers (or leaders). A granted marketer opens the brand's Run Iklan
 * GMV / Run Iklan TTAM tabs only — nothing else of the brand. Every marketer write is still a
 * human click through lib/adsWrite.ts (same gate, same dry_run, same audit); this module only
 * decides, per action, whether the marketer may do it now, must send it to the brand as a
 * proposal, or may not do it at all:
 *
 *   budget           within the brand's caps (max daily budget, max +% / −% per action)
 *   ROI target       lower only (never below the brand's ROI floor); raising it = proposal
 *   pause            yes;  enable: yes when the budget is within the cap
 *   Boost (sessions) yes, budget within the cap;  creatives remove / restore: yes
 *   auto budget / promotion days ON = proposal (they raise spend);  OFF = yes
 *   new campaign     proposal (a draft the brand approves)
 *   delete           brand only
 *   max actions/day  per marketer per brand (writes + proposals), Malaysia day
 *
 * For the brand (or an admin managing it) nothing here blocks: a breach of the caps only adds a
 * warning line, so the brand sees the limit it set for its marketers.
 */

export type Decision = "allow" | "proposal" | "deny";
export type Access = { decision: Decision; reason: string | null; notes: string[] };

export type Grant = {
  marketer_user_id: number; staff_id: string | null; name: string; role: string;
  granted_at: string; granted_name: string | null;
};

export async function listGrants(bid: number): Promise<Grant[]> {
  const rows = await db
    .prepare(
      `SELECT g.marketer_user_id, u.staff_id, u.name, u.role, g.granted_at::text AS granted_at, g.granted_name
         FROM brand_ads_marketers g JOIN users u ON u.id = g.marketer_user_id
        WHERE g.brand_user_id = ? AND g.revoked_at IS NULL ORDER BY u.name`
    )
    .all<Grant>(bid);
  return rows.map((r) => ({ ...r, marketer_user_id: Number(r.marketer_user_id) }));
}

/** Brands this marketer may open (granted + brand login still active). */
export async function marketerBrands(uid: number): Promise<{ id: number; name: string; staff_id: string | null }[]> {
  const rows = await db
    .prepare(
      `SELECT u.id, u.name, u.staff_id FROM brand_ads_marketers g
         JOIN users u ON u.id = g.brand_user_id AND u.role = 'brand' AND u.activated
        WHERE g.marketer_user_id = ? AND g.revoked_at IS NULL ORDER BY u.name`
    )
    .all<{ id: number; name: string; staff_id: string | null }>(uid);
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

export async function hasGrant(bid: number, uid: number): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT 1 AS ok FROM brand_ads_marketers g
         JOIN users b ON b.id = g.brand_user_id AND b.role = 'brand' AND b.activated
         JOIN users m ON m.id = g.marketer_user_id AND m.role IN ('marketer','leader') AND m.activated
        WHERE g.brand_user_id = ? AND g.marketer_user_id = ? AND g.revoked_at IS NULL`
    )
    .get<{ ok: number }>(bid, uid);
  return !!r;
}

/** Grant by exact staff ID (MNL-… / LMNL-…). Returns an error text (BM) or the new grant's user. */
export async function grantByStaffId(bid: number, staffId: string, by: { id: number; name: string }):
  Promise<{ error: string } | { user: { id: number; name: string; staff_id: string } }> {
  const sid = staffId.trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,20}$/.test(sid)) return { error: "ID staf tidak sah." };
  const u = await db
    .prepare("SELECT id, name, staff_id, role, activated FROM users WHERE upper(staff_id) = ?")
    .get<{ id: number; name: string; staff_id: string; role: string; activated: boolean }>(sid);
  if (!u) return { error: "ID staf tidak dijumpai." };
  if (u.role !== "marketer" && u.role !== "leader") return { error: "Hanya marketer atau leader boleh diberi akses iklan." };
  if (!u.activated) return { error: "Akaun marketer ini tidak aktif." };
  const n = await db.prepare("SELECT COUNT(*)::int AS n FROM brand_ads_marketers WHERE brand_user_id = ? AND revoked_at IS NULL").get<{ n: number }>(bid);
  if ((n?.n ?? 0) >= 20) return { error: "Maksimum 20 marketer bagi setiap brand." };
  await db
    .prepare(
      `INSERT INTO brand_ads_marketers (brand_user_id, marketer_user_id, granted_by, granted_name)
       VALUES (?, ?, ?, ?) ON CONFLICT (brand_user_id, marketer_user_id) DO UPDATE
         SET revoked_at = NULL, revoked_reason = NULL, granted_by = EXCLUDED.granted_by, granted_name = EXCLUDED.granted_name, granted_at = now()
         WHERE brand_ads_marketers.revoked_at IS NOT NULL`
    )
    .run(bid, u.id, by.id, by.name);
  return { user: { id: Number(u.id), name: u.name, staff_id: u.staff_id } };
}

export async function revokeGrant(bid: number, uid: number): Promise<boolean> {
  const r = await db
    .prepare("DELETE FROM brand_ads_marketers WHERE brand_user_id = ? AND marketer_user_id = ? RETURNING marketer_user_id")
    .get<{ marketer_user_id: number }>(bid, uid);
  if (r) {
    // Their open proposals go with the access.
    await db
      .prepare("UPDATE ads_proposals SET status = 'cancelled', decided_at = now(), decision_note = 'Akses ditarik balik' WHERE brand_user_id = ? AND marketer_user_id = ? AND status = 'pending'")
      .run(bid, uid);
  }
  return !!r;
}

export type Guardrails = Omit<AdsControl, "gmv_enabled" | "smart_enabled">;

/** Validate + save the brand's guardrails. Returns an error text (BM) or the saved values. */
export async function saveGuardrails(bid: number, v: any, by: number): Promise<{ error: string } | { saved: Guardrails }> {
  const num = (x: unknown) => (x === null || x === undefined || String(x).trim() === "" ? null : Number(x));
  const cap = num(v?.max_daily_budget);
  const raise = num(v?.max_raise_pct) ?? 100;
  const cut = num(v?.max_cut_pct) ?? 50;
  const floor = num(v?.roi_floor);
  const acts = num(v?.max_actions_day);
  if (cap !== null && !(cap > 0 && cap <= 10_000_000)) return { error: "Bajet harian maksimum mesti lebih daripada 0." };
  if (!Number.isInteger(raise) || raise < 1 || raise > 1000) return { error: "Had naik bajet mesti 1–1000%." };
  if (!Number.isInteger(cut) || cut < 1 || cut > 100) return { error: "Had turun bajet mesti 1–100%." };
  if (floor !== null && !(floor >= 0.1 && floor <= 100)) return { error: "Lantai ROI mesti antara 0.1 dan 100." };
  if (acts !== null && (!Number.isInteger(acts) || acts < 1 || acts > 500)) return { error: "Had tindakan sehari mesti 1–500." };
  const saved: Guardrails = {
    max_daily_budget: cap === null ? null : Math.round(cap * 100) / 100, max_raise_pct: raise, max_cut_pct: cut,
    roi_floor: floor === null ? null : Math.round(floor * 100) / 100, max_actions_day: acts,
  };
  await db
    .prepare(
      `INSERT INTO brand_ads_control (brand_user_id, max_daily_budget, max_raise_pct, max_cut_pct, roi_floor, max_actions_day, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, now(), ?)
       ON CONFLICT (brand_user_id) DO UPDATE SET max_daily_budget = EXCLUDED.max_daily_budget, max_raise_pct = EXCLUDED.max_raise_pct,
         max_cut_pct = EXCLUDED.max_cut_pct, roi_floor = EXCLUDED.roi_floor, max_actions_day = EXCLUDED.max_actions_day,
         updated_at = now(), updated_by = EXCLUDED.updated_by`
    )
    .run(bid, saved.max_daily_budget, saved.max_raise_pct, saved.max_cut_pct, saved.roi_floor, saved.max_actions_day, by);
  return { saved };
}

/** Marketer's actions on this brand today (Malaysia day): writes run + proposals sent. */
export async function actionsToday(bid: number, uid: number): Promise<number> {
  const r = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM ads_write_audit
                WHERE brand_user_id = ? AND actor_user_id = ? AND status IN ('ok','dry_run')
                  AND (at AT TIME ZONE 'Asia/Kuala_Lumpur')::date = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date)
            + (SELECT COUNT(*) FROM ads_proposals
                WHERE brand_user_id = ? AND marketer_user_id = ?
                  AND (created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date = (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date) AS n`
    )
    .get<{ n: number }>(bid, uid, bid, uid);
  return Number(r?.n ?? 0);
}

export type AccessInput = {
  platform: "gmv_max" | "smart_plus";
  /** GMV action, Smart+ action, or "create". */
  action: string;
  before: Record<string, unknown>; after: Record<string, unknown>;
  /** Account currency of the budget numbers. */
  currency: string;
  /** Current budget of the object (enable within the cap); null = none / unknown. */
  budgetNow?: number | null;
  /** Lifetime (total) budget: the daily cap does not apply. */
  lifetime?: boolean;
  /** GMV Max: this change would lose today's ROI protection (a marketer may not). */
  losesProtection?: boolean;
};

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const fmt = (v: number) => (Math.round(v * 100) / 100).toLocaleString("en-MY", { maximumFractionDigits: 2 });

/** The brand's caps in the account's currency (the cap is set in RM). */
async function capsIn(bid: number, c: AdsControl, currency: string): Promise<{ cap: number | null; label: string | null; noRate: boolean }> {
  if (c.max_daily_budget == null) return { cap: null, label: null, noRate: false };
  const cur = (currency || "MYR").toUpperCase();
  if (cur === "MYR") return { cap: c.max_daily_budget, label: `RM${fmt(c.max_daily_budget)}`, noRate: false };
  const per = (await rateMap(bid)).get(cur);
  if (!per) return { cap: null, label: null, noRate: true };
  return { cap: c.max_daily_budget * per, label: `RM${fmt(c.max_daily_budget)} (≈ ${cur} ${fmt(c.max_daily_budget * per)})`, noRate: false };
}

/** Budget rules: [deny reason | null]. */
async function budgetProblems(t: TFn, bid: number, c: AdsControl, x: AccessInput, from: number | null, to: number | null): Promise<string[]> {
  const out: string[] = [];
  if (to == null) return out;
  if (!x.lifetime) {
    const caps = await capsIn(bid, c, x.currency);
    if (caps.noRate) out.push(t("Kadar tukaran {c} belum ditetapkan — had bajet brand tidak dapat disemak.", { c: x.currency }));
    else if (caps.cap != null && to > caps.cap + 0.005) out.push(t("Bajet melebihi had brand: maksimum {cap} sehari bagi setiap kempen.", { cap: caps.label }));
  }
  if (from != null && from > 0) {
    if (to > from * (1 + c.max_raise_pct / 100) + 0.005) out.push(t("Kenaikan bajet melebihi had brand: maksimum +{p}% setiap tindakan.", { p: c.max_raise_pct }));
    if (to < from * (1 - c.max_cut_pct / 100) - 0.005) out.push(t("Penurunan bajet melebihi had brand: maksimum −{p}% setiap tindakan.", { p: c.max_cut_pct }));
  }
  return out;
}

const PROPOSE = {
  create: "Kempen baharu oleh marketer dihantar sebagai draf — brand perlu meluluskannya.",
  roi_up: "Menaikkan sasaran ROI perlu kelulusan brand — ia akan dihantar sebagai cadangan.",
  auto_budget: "Menghidupkan bajet automatik perlu kelulusan brand — ia akan dihantar sebagai cadangan.",
  promotion_days: "Menghidupkan Hari promosi perlu kelulusan brand — ia akan dihantar sebagai cadangan.",
  end_time_off: "Membuang masa tamat kempen perlu kelulusan brand — ia akan dihantar sebagai cadangan.",
  accelerate_on: "Menghidupkan uji video baru perlu kelulusan brand (jualan boleh turun sementara) — ia akan dihantar sebagai cadangan.",
};

/**
 * Decide one action. `marketerId` null = the brand itself / an admin (never blocked; caps → notes).
 */
export async function decideAccess(bid: number, marketerId: number | null, x: AccessInput, t: TFn = makeT("bm")): Promise<Access> {
  const c = await brandAdsControl(bid);
  const problems: string[] = [];
  let propose: string | null = null;
  const a = x.action;
  const st = (o: Record<string, unknown>) => String(o.operation_status ?? "");

  if (x.platform === "gmv_max") {
    if (a === "delete") {
      if (marketerId != null) return { decision: "deny", reason: t("Hanya brand boleh memadam kempen."), notes: [] };
    } else if (a === "create") {
      propose = t(PROPOSE.create);
      problems.push(...(await budgetProblems(t, bid, c, x, null, n(x.after.budget))));
      const roi = n(x.after.roas_bid);
      if (c.roi_floor != null && roi != null && roi < c.roi_floor) problems.push(t("Sasaran ROI di bawah lantai brand ({f}).", { f: fmt(c.roi_floor) }));
    } else if (a === "status") {
      if (st(x.after) === "ENABLE") problems.push(...(await budgetProblems(t, bid, c, x, null, x.budgetNow ?? null)));
    } else if (a === "budget_roi") {
      if ("budget" in x.after) problems.push(...(await budgetProblems(t, bid, c, x, n(x.before.budget), n(x.after.budget))));
      if ("roas_bid" in x.after) {
        const from = n(x.before.roas_bid), to = n(x.after.roas_bid);
        if (to != null && c.roi_floor != null && to < c.roi_floor) problems.push(t("Sasaran ROI di bawah lantai brand ({f}).", { f: fmt(c.roi_floor) }));
        if (to != null && from != null && to > from) propose = t(PROPOSE.roi_up);
      }
      if (x.losesProtection) problems.push(t("Perubahan ini akan menghilangkan perlindungan ROI hari ini — hanya brand boleh membuatnya."));
    } else if (a === "auto_budget") {
      const ab = x.after.auto_budget as Record<string, unknown> | undefined;
      if (ab?.auto_budget_enabled) propose = t(PROPOSE.auto_budget);
    } else if (a === "promotion_days") {
      const pd = x.after.promotion_days as Record<string, unknown> | undefined;
      if (pd?.is_enabled) propose = t(PROPOSE.promotion_days);
    } else if (a === "session_create" || a === "session_update") {
      problems.push(...(await budgetProblems(t, bid, c, x, null, n(x.after.budget))));
    } else if (a === "end_time") {
      if (x.after.end_local === "SCHEDULE_FROM_NOW") propose = t(PROPOSE.end_time_off);
    } else if (a === "accelerate_testing") {
      if (x.after.accelerate_testing === "ON") propose = t(PROPOSE.accelerate_on);
    }
    // rename, creative, session_delete, end_time (set or move), affiliate_posts: allowed.
  } else {
    if (a === "status") {
      if (st(x.after) === "ENABLE") problems.push(...(await budgetProblems(t, bid, c, x, null, x.budgetNow ?? null)));
    } else if (a === "budget") {
      problems.push(...(await budgetProblems(t, bid, c, x, n(x.before.budget), n(x.after.budget))));
    } else if (a === "create") {
      propose = t(PROPOSE.create);
      problems.push(...(await budgetProblems(t, bid, c, x, null, n(x.after.budget))));
    }
    // rename, creative_status, appeal: allowed.
  }

  if (marketerId == null) {
    // The brand's own click: its marketer limits are shown, never enforced.
    return { decision: "allow", reason: null, notes: problems.map((p) => t("Had marketer: {p}", { p })) };
  }
  if (problems.length) return { decision: "deny", reason: problems[0], notes: problems };
  if (c.max_actions_day != null && (await actionsToday(bid, marketerId)) >= c.max_actions_day)
    return { decision: "deny", reason: t("Had tindakan harian marketer ({n}) untuk brand ini sudah dicapai. Cuba esok.", { n: c.max_actions_day }), notes: [] };
  if (propose) return { decision: "proposal", reason: propose, notes: [] };
  return { decision: "allow", reason: null, notes: [] };
}

export type ProposalInput = {
  bid: number; marketer: { id: number; name: string }; platform: "gmv_max" | "smart_plus";
  advertiserId: string; objectType: string; objectId: string | null; objectName: string | null; level?: string | null;
  action: string; value: unknown; before: unknown; after: unknown; warnings: string[]; reason?: string | null; currency?: string | null;
};

export async function createProposal(p: ProposalInput): Promise<number> {
  const r = await db
    .prepare(
      `INSERT INTO ads_proposals (brand_user_id, marketer_user_id, marketer_name, platform, advertiser_id, object_type, object_id,
          object_name, level, action, value, before, after, warnings, reason, currency)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?::text::jsonb, ?, ?) RETURNING id`
    )
    .get<{ id: number }>(
      p.bid, p.marketer.id, p.marketer.name, p.platform, p.advertiserId, p.objectType, p.objectId, p.objectName, p.level ?? null,
      p.action, JSON.stringify(p.value ?? {}), JSON.stringify(p.before ?? null), JSON.stringify(p.after ?? null),
      JSON.stringify(p.warnings ?? []), p.reason?.slice(0, 300) ?? null, p.currency ?? null
    );
  return Number(r?.id);
}
