import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { XCircle } from "lucide-react";
import AuthShell from "@/components/AuthShell";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverLang } from "@/lib/i18nServer";
import { makeT } from "@/lib/i18n";
import { oauthOrigin, parseAuthReq } from "@/lib/mcpOauth";
import { Consent } from "./Consent";

export const dynamic = "force-dynamic";

const KEYS = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"];

/** An AI app (claude.ai, ChatGPT, Cursor…) asks for this brand's data: log in, then allow or refuse. */
export default async function AuthorizePage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const lang = serverLang(searchParams.lang);
  const t = makeT(lang);
  const params: Record<string, string> = {};
  for (const k of KEYS) { const v = searchParams[k]; if (typeof v === "string") params[k] = v; }
  const a = parseAuthReq(params, oauthOrigin(new Request("http://x", { headers: new Headers(headers()) })));
  const here = `/oauth/authorize?${new URLSearchParams(params).toString()}`;
  const login = `/login?next=${encodeURIComponent(here)}`;
  const problem = (text: string, relogin: boolean) => (
    <AuthShell subtitle={t("Sambungan AI (MCP)")}>
      <div className="card space-y-4">
        <p className="flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger" role="alert"><XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{text}</p>
        <Link href={relogin ? login : "/brand?tab=mcp"} className="btn w-full">{relogin ? t("Log masuk sebagai brand") : t("Buka tab MCP")}</Link>
      </div>
    </AuthShell>
  );
  if (!a) return problem(t("Permintaan sambungan tidak sah. Mulakan semula dari app AI anda."), false);
  if (!(await getRealSession())) redirect(login);
  const ctx = await getBrandContext();
  if (!ctx) return problem(t("Akaun ini bukan akaun brand. Log masuk dengan akaun brand untuk sambungkan AI."), true);
  const u = new URL(a.redirect);
  return (
    <AuthShell subtitle={t("Sambungan AI (MCP)")}>
      <Consent lang={lang} params={params} brand={ctx.brandUserId} brandName={ctx.name} staffId={ctx.staff_id} app={a.client.name} host={u.host || u.protocol} propose={a.wantsPropose} login={login} />
    </AuthShell>
  );
}
