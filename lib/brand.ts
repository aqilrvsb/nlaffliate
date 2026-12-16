import { cookies } from "next/headers";
import db from "@/lib/db";
import { SAMPLE_BRAND, demoPersona } from "@/lib/demoPersona";
import { getRealSession } from "@/lib/session";

/**
 * Brand (BRD-###) context.
 *
 * A brand login is a brand HQ: it sees only the TikTok GMV Max data of its own
 * ad accounts. An admin may "Urus" (manage) a brand from Admin → List Brand,
 * which sets a separate httpOnly cookie. It is deliberately NOT the marketer
 * `act_as` cookie, so getSession (and every marketer endpoint) is untouched:
 * only the /brand page and /api/brand + /api/tiktok-ads routes read this.
 * The admin role is re-checked on every request, so a tampered cookie alone can
 * never open a brand.
 */
export const ACT_AS_BRAND = "act_as_brand";

export type BrandContext = {
  /** users.id of the BRD-### account — the owner of every TikTok row. */
  brandUserId: number;
  name: string;
  staff_id: string;
  /** True when an admin is managing this brand rather than the brand itself. */
  viaAdmin: boolean;
  adminName?: string;
  /** users.brand_group — brands in the same group can switch between each other (Switch Brand). */
  group?: string | null;
  /** True when a marketer the brand granted ("Akses Iklan Marketer") is working on its ads. */
  viaMarketer?: boolean;
  marketerId?: number;
  marketerName?: string;
};

/**
 * opts.marketer: also accept a marketer / leader the brand granted ads access to. Only the brand
 * page and the /api/brand/ads/** + video-preview routes pass it — every other brand API stays
 * brand / admin only, so a granted marketer sees the brand's ads tabs and nothing else.
 */
/**
 * "Akses Iklan Marketer" (a brand granting a marketer its ads tabs). Turned OFF by the owner on
 * 17 Dec 2026 — the brand runs its own ads. Kept behind this flag so it can return: set env
 * MARKETER_ADS_ACCESS=true. While off, getBrandContext({ marketer: true }) never lets a marketer /
 * leader in (every ads route answers 403), the marketer's "Iklan Brand" entry is hidden and
 * grants can't be made. Tables, grants (revoked) and audit history are kept.
 */
export const MARKETER_ADS_ACCESS = process.env.MARKETER_ADS_ACCESS === "true";

export async function getBrandContext(opts?: { marketer?: boolean }): Promise<BrandContext | null> {
  const real = await getRealSession();
  if (!real) return null;

  if (opts?.marketer && MARKETER_ADS_ACCESS && (real.role === "marketer" || real.role === "leader")) {
    const raw = cookies().get(ACT_AS_BRAND)?.value;
    if (!raw || !/^\d+$/.test(raw)) return null;
    // Re-checked every request: revoking the grant (or deactivating either login) ends access at once.
    const b = await db
      .prepare(
        `SELECT b.id, b.name, b.staff_id FROM brand_ads_marketers g
           JOIN users b ON b.id = g.brand_user_id AND b.role = 'brand' AND b.activated
           JOIN users m ON m.id = g.marketer_user_id AND m.activated
          WHERE g.brand_user_id = ? AND g.marketer_user_id = ? AND g.revoked_at IS NULL`
      )
      .get<{ id: number; name: string; staff_id: string | null }>(Number(raw), real.id);
    if (!b) return null;
    return {
      brandUserId: Number(b.id), name: b.name, staff_id: b.staff_id ?? "", viaAdmin: false,
      viaMarketer: true, marketerId: real.id, marketerName: real.name,
    };
  }

  if (real.role === "brand") {
    // Re-checked every request: a brand deactivated or deleted by admin loses
    // access at once, not when its 7-day session cookie expires.
    const me = await db
      .prepare("SELECT name, staff_id, activated, brand_group FROM users WHERE id = ? AND role = 'brand'")
      .get<{ name: string; staff_id: string | null; activated: boolean; brand_group: string | null }>(real.id);
    if (!me || !me.activated) return null;
    return { brandUserId: real.id, name: me.name, staff_id: me.staff_id ?? real.staff_id, viaAdmin: false, group: me.brand_group };
  }

  if (real.role === "admin") {
    const raw = cookies().get(ACT_AS_BRAND)?.value;
    if (!raw || !/^\d+$/.test(raw)) return null;
    const b = await db
      .prepare("SELECT id, name, staff_id FROM users WHERE id = ? AND role = 'brand'")
      .get<{ id: number; name: string; staff_id: string | null }>(Number(raw));
    if (!b) return null;
    return {
      brandUserId: Number(b.id), name: b.name, staff_id: b.staff_id ?? "",
      viaAdmin: true, adminName: real.name,
    };
  }
  return null;
}

/** The admin catalogue brands (KIYORA, Gluvera…) a brand login owns. */
export async function brandCatalogue(brandUserId: number): Promise<{ id: number; name: string; own?: boolean }[]> {
  // The sample-persona demo (TikTok reviewer / listing images) never shows a real catalogue brand.
  if ((await demoPersona(brandUserId)) === "sample") return [{ id: 0, name: SAMPLE_BRAND }];
  const rows = await db
    .prepare(
      `SELECT b.id, b.name FROM brand_user_brands ub
         JOIN brands b ON b.id = ub.brand_id
        WHERE ub.brand_user_id = ? ORDER BY b.name`
    )
    .all<{ id: number; name: string }>(brandUserId);
  if (rows.length) return rows.map((r) => ({ id: Number(r.id), name: r.name }));
  // No catalogue brand linked (e.g. a sandbox test login): show the login's own
  // name, without a trailing "(…)" note — "Test Brand (Sandbox Shop)" → "Test Brand".
  // own = the login's name, not a product: never used as a LIVE's "Produk".
  const me = await db
    .prepare("SELECT name FROM users WHERE id = ? AND role = 'brand'")
    .get<{ name: string }>(brandUserId);
  const own = (me?.name ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  return own ? [{ id: 0, name: own, own: true }] : [];
}
