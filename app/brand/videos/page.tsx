import { redirect } from "next/navigation";
import { getRealSession } from "@/lib/session";
import { getBrandContext } from "@/lib/brand";
import { serverLang } from "@/lib/i18nServer";
import { LangProvider } from "@/lib/lang";
import AccVideos from "./AccVideos";
import { creativeMode } from "@/lib/creativeSource";

export const dynamic = "force-dynamic";

export async function generateMetadata({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const acc = typeof searchParams?.acc === "string" ? searchParams.acc.replace(/^@/, "").slice(0, 64) : "";
  const en = serverLang(searchParams?.lang) === "en";
  return { title: `${acc ? `@${acc} · ` : ""}${en ? "Yellow Basket video gallery" : "Galeri video Beg Kuning"} — NL Affiliate Army` };
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

/**
 * /brand/videos?acc=<username>&from=YYYY-MM-DD&to=YYYY-MM-DD — one account's shop videos
 * ("Beg Kuning") as a card gallery, opened in a new tab from the Affiliate tab's
 * SALES BEG KUNING amount. Data: /api/brand/shop?view=accvideos (same rows as that amount).
 */
export default async function AccVideosPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const ctx = await getBrandContext();
  if (!ctx) {
    const real = await getRealSession();
    redirect(real ? "/" : "/login");
  }
  const creativeMonthly = (await creativeMode().catch(() => "daily")) === "mixed";
  return (
    <LangProvider lang={serverLang(searchParams?.lang)}>
      <AccVideos acc={one(searchParams.acc)} from={one(searchParams.from)} to={one(searchParams.to)} creativeMonthly={creativeMonthly} />
    </LangProvider>
  );
}
