import db from "@/lib/db";
import { handleFromUrl } from "@/lib/tiktok";

export type AffLabel = { affiliate: string; marketer: string | null };

/**
 * TikTok handle (lowercase, no "@") → the affiliate registered with that TikTok link.
 * Display only — never used in any total.
 */
export async function affiliateLabels(): Promise<Map<string, AffLabel>> {
  const rows = await db
    .prepare(
      `SELECT p.url, p.label, u.name AS aff, u.staff_id AS aff_staff, m.name AS mk
         FROM tiktok_profiles p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN users m ON m.id = u.marketer_id`
    )
    .all<{ url: string | null; label: string | null; aff: string; aff_staff: string | null; mk: string | null }>();
  const map = new Map<string, AffLabel>();
  for (const r of rows) {
    const v = { affiliate: `${r.aff}${r.aff_staff ? ` (${r.aff_staff})` : ""}`, marketer: r.mk };
    for (const h of [handleFromUrl(r.url), r.label ?? ""]) {
      const k = accKey(h);
      if (k && k !== "tiktok" && !map.has(k)) map.set(k, v);
    }
  }
  return map;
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
