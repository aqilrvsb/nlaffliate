import { redirect } from "next/navigation";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { brandCatalogue, getBrandContext } from "@/lib/brand";
import { tiktokConfigured } from "@/lib/tiktokAds";
import { serverLang } from "@/lib/i18nServer";
import { LangProvider } from "@/lib/lang";
import BrandShell from "./BrandShell";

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
  const ctx = await getBrandContext();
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
  return (
    <LangProvider lang={serverLang(searchParams?.lang)}>
      <BrandShell ctx={ctx} catalogue={catalogue} configured={tiktokConfigured()} initialDemo={!!conn?.demo} shopLive={shopLive} />
    </LangProvider>
  );
}
