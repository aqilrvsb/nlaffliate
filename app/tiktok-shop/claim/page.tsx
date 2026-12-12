import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import Link from "next/link";
import { Store, XCircle, Clock, Link2, ShieldCheck, FlaskConical } from "lucide-react";
import AuthShell from "@/components/AuthShell";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { getBrandContext } from "@/lib/brand";
import { CLAIM_COOKIE, defaultShop, isClaimId, openClaim, shopTakenBy } from "@/lib/shopConnect";
import { ClaimConfirm, PickBrand, SwitchAccount } from "./ClaimActions";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Store-initiated TikTok Shop install: the seller installed the app from the
 * TikTok Shop App & Service Store, the callback parked the authorisation as a
 * claim, and here a brand confirms it is theirs.
 */
const ERR: Record<string, string> = {
  denied: "Pemasangan app dibatalkan di TikTok Shop.",
  config: "App TikTok Shop belum dikonfigurasi di server. Cuba lagi kemudian.",
  token: "TikTok Shop menolak kod kebenaran (mungkin sudah tamat tempoh). Pasang semula app, atau sambung dari tab Sambungan.",
  shops: "Tidak dapat membaca kedai yang dibenarkan dari TikTok Shop. Sila cuba lagi.",
  noshop: "Akaun Seller Center ini tidak membenarkan sebarang kedai kepada app.",
  missing: "Pautan pemasangan tidak lengkap.",
};

function Problem({ text, loggedIn = true }: { text: string; loggedIn?: boolean }) {
  return (
    <AuthShell subtitle="Sambung TikTok Shop">
      <div className="card space-y-4">
        <p className="flex items-start gap-2 rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{text}
        </p>
        <Link href={loggedIn ? "/brand?tab=sambungan" : "/login"} className="btn w-full">
          <Link2 className="h-4 w-4" aria-hidden="true" />Sambung dari Sambungan
        </Link>
      </div>
    </AuthShell>
  );
}

export default async function ClaimPage({ searchParams }: { searchParams: { c?: string; err?: string } }) {
  const real = await getRealSession();
  if (searchParams.err) return <Problem text={ERR[searchParams.err] ?? "Sambungan TikTok Shop gagal."} loggedIn={!!real} />;

  const id = searchParams.c ?? "";
  const claim = isClaimId(id) ? await openClaim(id) : null;
  if (!claim)
    return <Problem text="Pautan ini sudah tamat tempoh (30 minit) atau sudah digunakan." loggedIn={!!real} />;

  const here = `/tiktok-shop/claim?c=${id}`;
  if (!real) redirect(`/login?next=${encodeURIComponent(here)}`);

  if (cookies().get(CLAIM_COOKIE)?.value !== id)
    return <Problem text="Buka pautan ini dalam pelayar yang sama yang digunakan semasa memasang app dari TikTok Shop." />;

  const shopName = defaultShop(claim.shops)?.name || claim.shops[0]?.name || claim.seller_name || "kedai anda";
  const ctx = await getBrandContext();

  if (!ctx) {
    if (real.role === "admin") {
      const brands = await db
        .prepare(
          `SELECT id, name, staff_id FROM users WHERE role = 'brand' AND activated ORDER BY staff_id`
        )
        .all<{ id: number; name: string; staff_id: string | null }>();
      return (
        <AuthShell subtitle="Sambung TikTok Shop">
          <div className="card space-y-4">
            <p className="text-sm text-ink">
              Anda log masuk sebagai <b>admin</b>. Pilih brand yang memiliki kedai <b>{shopName}</b>:
            </p>
            <PickBrand brands={brands.map((b) => ({ id: Number(b.id), label: `${b.staff_id ?? ""} · ${b.name}` }))} />
            <p className="flex items-center gap-1.5 text-xs text-muted-fg">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />Pautan sah sehingga {claim.expires_at}.
            </p>
          </div>
        </AuthShell>
      );
    }
    return (
      <AuthShell subtitle="Sambung TikTok Shop">
        <div className="card space-y-4">
          <p className="text-sm text-ink">
            Kedai TikTok Shop hanya boleh disambung ke akaun <b>Brand</b> (BRD-###). Anda log masuk sebagai {real.staff_id || real.name}.
          </p>
          <SwitchAccount next={here} />
        </div>
      </AuthShell>
    );
  }

  const taken = await shopTakenBy(ctx.brandUserId, claim.shops.map((s) => s.id));
  if (taken.length)
    return (
      <Problem text={`Kedai ini sudah disambung ke brand lain (${taken.map((t) => t.staff_id || t.name).join(", ")}). Putuskan sambungan di sana dahulu.`} />
    );

  const demo = await db
    .prepare("SELECT demo FROM tiktok_shop_connections WHERE brand_user_id = ?")
    .get<{ demo: boolean }>(ctx.brandUserId);

  return (
    <AuthShell subtitle="Sambung TikTok Shop">
      <div className="card space-y-4">
        <div className="flex items-center gap-2">
          <Store className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-lg font-bold text-ink">Sambung kedai ini?</h2>
        </div>
        <p className="text-sm text-ink">
          Sambungkan kedai <b>{shopName}</b> ke <b>{ctx.name}</b> ({ctx.staff_id})?
        </p>
        <dl className="grid grid-cols-2 gap-2 text-sm [&_dd]:break-words">
          <div><dt className="text-xs text-muted-fg">Penjual</dt><dd className="font-semibold">{claim.seller_name || "—"}</dd></div>
          <div><dt className="text-xs text-muted-fg">Kedai dibenarkan</dt><dd className="font-semibold">{claim.shops.length}</dd></div>
        </dl>
        {claim.shops.length > 1 && (
          <p className="text-xs text-muted-fg">
            {claim.shops.map((s) => `${s.name} (${s.region})`).join(", ")} — {shopName} dipaparkan dahulu; tukar di tab Sambungan.
          </p>
        )}
        {ctx.viaAdmin && (
          <p className="rounded-xl border border-accent/30 bg-accent/5 px-3 py-2 text-xs text-ink">
            Anda (admin {ctx.adminName}) sedang mengurus brand ini.
          </p>
        )}
        {demo?.demo && (
          <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <FlaskConical className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Data kedai DEMO brand ini akan diganti dengan data sebenar dari kedai ini.
          </p>
        )}
        <ClaimConfirm c={id} />
        <p className="flex items-start gap-1.5 text-xs text-muted-fg">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
          Analitik kedai sahaja (GMV, LIVE, video, produk) — tiada pesanan, kewangan atau data pembeli. Pautan sah sehingga {claim.expires_at}.
        </p>
      </div>
    </AuthShell>
  );
}
