import { redirect } from "next/navigation";
import { getRealSession } from "@/lib/session";
import { brandCatalogue, getBrandContext } from "@/lib/brand";
import { tiktokConfigured } from "@/lib/tiktokAds";
import BrandShell from "./BrandShell";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Brand (BRD-###) dashboard. The page itself only resolves who is looking and
 * which catalogue brands they own; every tab loads its TikTok data client-side
 * from /api/brand/data, so a slow sync can never block this render.
 */
export default async function BrandPage() {
  const ctx = await getBrandContext();
  if (!ctx) {
    const real = await getRealSession();
    if (!real) redirect("/login");
    if (real.role === "admin") redirect("/admin?tab=brandacc");
    redirect("/");
  }
  const catalogue = await brandCatalogue(ctx.brandUserId);
  return <BrandShell ctx={ctx} catalogue={catalogue} configured={tiktokConfigured()} />;
}
