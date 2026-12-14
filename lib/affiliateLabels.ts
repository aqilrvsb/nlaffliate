import db from "@/lib/db";
import { handleFromUrl } from "@/lib/tiktok";
import { brandAccountKeys } from "@/lib/brandAgg";

/**
 * The name shown for a TikTok account. `affiliate` is the display text ("Name (STAFF)" for a
 * registered affiliate, or the brand's own label); `custom` = a brand label, not a login.
 */
export type AffLabel = { affiliate: string; marketer: string | null; affiliate_id: number | null; custom?: boolean };

/**
 * The names a TikTok account is shown under. Display only — never used in any total.
 * The Brand dashboard no longer calls this (brand "Tetapkan nama" names are retired; it uses
 * affiliateTags below). Kept with /api/brand/names (unused by the UI) for a later cleanup.
 *   - With a brand id: only the brand's own brand_account_names mappings.
 *   - Without (pickableAffiliates): TikTok handle (lowercase, no "@") → the affiliate
 *     registered with that TikTok link.
 */
export async function affiliateLabels(brandUserId?: number): Promise<Map<string, AffLabel>> {
  if (brandUserId) return brandNames(brandUserId);
  const rows = await db
    .prepare(
      `SELECT p.url, p.label, u.id AS aff_id, u.name AS aff, u.staff_id AS aff_staff, m.name AS mk
         FROM tiktok_profiles p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN users m ON m.id = u.marketer_id`
    )
    .all<{ url: string | null; label: string | null; aff_id: number; aff: string; aff_staff: string | null; mk: string | null }>();
  const map = new Map<string, AffLabel>();
  for (const r of rows) {
    const v: AffLabel = { affiliate: affName(r.aff, r.aff_staff), marketer: r.mk, affiliate_id: Number(r.aff_id) };
    for (const h of [handleFromUrl(r.url), r.label ?? ""]) {
      const k = accKey(h);
      if (k && k !== "tiktok" && !map.has(k)) map.set(k, v);
    }
  }
  return map;
}

/** "Name (AFL-001)". */
export const affName = (name: string, staff: string | null | undefined) => `${name}${staff ? ` (${staff})` : ""}`;

/** The brand's own account → name mappings ("Tetapkan nama"), keyed like accKey. */
export async function brandNames(brandUserId: number): Promise<Map<string, AffLabel>> {
  const rows = await db
    .prepare(
      `SELECT n.acc_key, n.label, n.affiliate_id, u.name AS aff, u.staff_id AS aff_staff, m.name AS mk
         FROM brand_account_names n
         LEFT JOIN users u ON u.id = n.affiliate_id
         LEFT JOIN users m ON m.id = u.marketer_id
        WHERE n.brand_user_id = ?`
    )
    .all<{ acc_key: string; label: string | null; affiliate_id: number | null; aff: string | null; aff_staff: string | null; mk: string | null }>(brandUserId);
  const map = new Map<string, AffLabel>();
  for (const r of rows) {
    if (r.affiliate_id && r.aff)
      map.set(r.acc_key, { affiliate: affName(r.aff, r.aff_staff), marketer: r.mk, affiliate_id: Number(r.affiliate_id) });
    else if (r.label)
      map.set(r.acc_key, { affiliate: r.label, marketer: null, affiliate_id: null, custom: true });
  }
  return map;
}

/**
 * Affiliates a brand login may name an account after: everyone with a TikTok link on one
 * of its catalogue brands (or a marketer's copy of it), plus anyone it already mapped.
 */
export async function brandAffiliates(brandUserId: number): Promise<{ id: number; name: string; staff_id: string | null; marketer: string | null }[]> {
  const rows = await db
    .prepare(
      `WITH cat AS (
         SELECT b.id FROM brand_user_brands ub
           JOIN brands b ON b.id = ub.brand_id OR b.catalogue_id = ub.brand_id
          WHERE ub.brand_user_id = ?),
       ids AS (
         SELECT p.user_id AS id FROM tiktok_profile_brands pb
           JOIN tiktok_profiles p ON p.id = pb.profile_id
          WHERE pb.brand_id IN (SELECT id FROM cat)
         UNION
         SELECT p.user_id FROM tiktok_profiles p WHERE p.brand_id IN (SELECT id FROM cat)
         UNION
         SELECT affiliate_id FROM brand_account_names WHERE brand_user_id = ? AND affiliate_id IS NOT NULL)
       SELECT u.id, u.name, u.staff_id, m.name AS marketer
         FROM users u JOIN ids ON ids.id = u.id
         LEFT JOIN users m ON m.id = u.marketer_id
        WHERE u.role = 'affiliate'
        ORDER BY u.name`
    )
    .all<{ id: number; name: string; staff_id: string | null; marketer: string | null }>(brandUserId, brandUserId);
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

/**
 * Affiliates "Tetapkan nama" may pick: the brand's own (brandAffiliates) plus every affiliate
 * whose TikTok link already matches an account in this brand's data (LIVE, video, GMV Max
 * room) — names the brand already sees in its reports, never the whole affiliate list.
 */
export async function pickableAffiliates(brandUserId: number, agg = false): Promise<{ id: number; name: string }[]> {
  const own = await brandAffiliates(brandUserId);
  const accs = await brandAccountKeys(brandUserId, agg);
  const auto = await affiliateLabels();
  const out = new Map<number, string>(own.map((a) => [a.id, affName(a.name, a.staff_id)]));
  for (const k of accs) {
    const hit = auto.get(accKey(k));
    if (hit?.affiliate_id && !out.has(hit.affiliate_id)) out.set(hit.affiliate_id, hit.affiliate);
  }
  return [...out].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Normalised account key: lowercase, no "@", trimmed. */
export const accKey = (s: string | null | undefined) => String(s ?? "").replace(/^@/, "").trim().toLowerCase();

/** The first label that matches any of the given names (@username, display name…). */
export function labelFor(map: Map<string, AffLabel>, ...names: (string | null | undefined)[]): AffLabel | null {
  for (const n of names) {
    const hit = map.get(accKey(n));
    if (hit) return hit;
  }
  return null;
}

/**
 * TikTok handle (lowercase, no "@") → "Name (AFL-…)" of the registered affiliate whose TikTok
 * link it is (role affiliate only). The Brand dashboard shows it above the @username of that
 * account (owner's format); other accounts show @username only. Per account — never groups
 * accounts, never in any total. Memoised 60 s per server instance.
 */
let staffMemo: { at: number; p: Promise<Map<string, string>> } | null = null;
export function affiliateTags(): Promise<Map<string, string>> {
  const now = Date.now();
  if (staffMemo && now - staffMemo.at < 60_000) return staffMemo.p;
  const p = db
    .prepare(
      `SELECT p.url, p.label, u.name, u.staff_id
         FROM tiktok_profiles p JOIN users u ON u.id = p.user_id
        WHERE u.role = 'affiliate'
        ORDER BY p.id`
    )
    .all<{ url: string | null; label: string | null; name: string; staff_id: string | null }>()
    .then((rows) => {
      const map = new Map<string, string>();
      for (const r of rows)
        for (const h of [handleFromUrl(r.url), r.label ?? ""]) {
          const k = accKey(h);
          if (k && k !== "tiktok" && !map.has(k)) map.set(k, affName(r.name, r.staff_id));
        }
      return map;
    });
  staffMemo = { at: now, p };
  p.catch(() => { if (staffMemo?.p === p) staffMemo = null; });
  return p;
}

/** The affiliate tag for the first of the given names (@username, display name…) that has one. */
export function affTag(map: Map<string, string>, ...names: (string | null | undefined)[]): string | null {
  for (const n of names) {
    const hit = map.get(accKey(n));
    if (hit) return hit;
  }
  return null;
}
