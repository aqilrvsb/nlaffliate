import { redirect } from "next/navigation";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { brandCatalogue, getBrandContext } from "@/lib/brand";
import { tiktokConfigured } from "@/lib/tiktokAds";
import { serverLang } from "@/lib/i18nServer";
import { LangProvider } from "@/lib/lang";
import BrandShell from "./BrandShell";
import { getPrefs } from "@/lib/brandPrefs";
import { creativeMode } from "@/lib/creativeSource";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function generateMetadata({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  return {
    title: serverLang(searchParams?.lang) === "en"
      ? "NL Affiliate Army — Brand dashboard (TikTok Shop & GMV Max analytics)"
      : "NL Affiliate Army — Dashboard Brand (analitik TikTok Shop & GMV Max)",
  };
}

/**
 * Brand (BRD-###) dashboard. The page itself only resolves who is looking and
 * which catalogue brands they own; every tab loads its TikTok data client-side
 * from /api/brand/data, so a slow sync can never block this render.
 */
export default async function BrandPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  // A granted marketer may open the brand page (it then shows only the ads tabs).
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) {
    const real = await getRealSession();
    if (!real) redirect("/login");
    if (real.role === "admin") redirect("/admin?tab=brandacc");
    // A brand session whose account was deactivated/deleted: "/" would send it
    // straight back here (loop), so go to the login page instead.
    if (real.role === "brand") redirect("/login");
    redirect("/");
  }
  const catalogue = await brandCatalogue(ctx.brandUserId);
  const conn = await db
    .prepare("SELECT demo FROM tiktok_ads_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(ctx.brandUserId);
  // A real (non-demo, not revoked) TikTok Shop on a demo-ads login: the demo
  // banner must not claim the shop numbers are sample data too.
  const shop = await db
    .prepare("SELECT demo, revoked_at IS NULL AS active FROM tiktok_shop_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean; active: boolean }>(ctx.brandUserId);
  const shopLive = !!shop && !shop.demo && !!shop.active;
  // TTAM (non-GMV-Max ads) only shows once the linked ad accounts have TTAM spend in the last
  // 90 days — it reappears by itself when one starts. Demo logins always keep it.
  const tt = await db
    .prepare(
      `SELECT u.brand_demo OR EXISTS (SELECT 1 FROM tiktok_ads_links l WHERE l.brand_user_id = u.id AND l.ttam_linked) OR EXISTS (
                SELECT 1 FROM tiktok_ttam_daily d
                 WHERE d.brand_user_id = u.id AND d.stat_date >= CURRENT_DATE - 90 AND (d.spend > 0 OR d.shop_gross_revenue > 0)
              ) AS ttam
         FROM users u WHERE u.id = ?`
    )
    .get<{ ttam: boolean }>(ctx.brandUserId);
  // Beginner mode is the brand's setting; a granted marketer sees it but cannot change it.
  const prefs = { ...(await getPrefs(ctx.brandUserId)), can_edit: !ctx.viaMarketer };
  // Data diet step 4: in 'mixed' mode the creative tabs' picker snaps ranges before the boundary to whole months.
  const creativeMonthly = (await creativeMode().catch(() => "daily")) === "mixed";
  return (
    <LangProvider lang={serverLang(searchParams?.lang)}>
      <BrandShell ctx={ctx} catalogue={catalogue} configured={tiktokConfigured()} initialDemo={!!conn?.demo} shopLive={shopLive} ttam={!!tt?.ttam} prefs={prefs} creativeMonthly={creativeMonthly} />
    </LangProvider>
  );
}
