import { NextResponse, type NextRequest } from "next/server";

/**
 * ?lang=en|bm on the brand dashboard, login or TikTok Shop claim page → the
 * nl_lang cookie, so a shared English link (e.g. for TikTok's reviewer) stays
 * English for every page and every API call that follows. Nothing else here.
 */
export function middleware(req: NextRequest) {
  const lang = req.nextUrl.searchParams.get("lang");
  const res = NextResponse.next();
  if (lang === "en" || lang === "bm")
    res.cookies.set("nl_lang", lang, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  return res;
}

export const config = { matcher: ["/brand/:path*", "/brand", "/login", "/tiktok-shop/claim"] };
