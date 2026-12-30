import { getBrandContext } from "@/lib/brand";
import { creatorLiveNow, esc, page } from "@/lib/creatorLive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Test page (brand login): current viewers TikTok reports for the accounts that agreed, to compare with TikTok's screen. */
export async function GET() {
  const ctx = await getBrandContext();
  if (!ctx) return page("Log masuk dahulu", `<div class="c">Log masuk sebagai brand, kemudian buka semula halaman ini. <a href="/login">Log masuk</a></div>`, 403);
  const r = await creatorLiveNow(ctx.brandUserId);
  const at = new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kuala_Lumpur" });
  const ok = r.rows.filter((x) => !x.error);
  const cards = ok.map((x) => `<div class="c"><small>${esc(x.live)}</small><div class="n">${x.current ?? "–"}</div>sedang menonton sekarang<br><small>Graf minit terakhir: ${
    x.trend ?? "–"} · Paling ramai: ${x.peak ?? "–"} · Jumlah view: ${x.views ?? "–"}</small></div>`).join("");
  const bad = r.rows.filter((x) => x.error).map((x) => `<li>${esc(x.live)}: ${esc(x.error)}</li>`).join("");
  return page("Ujian penonton semasa", `<p><small>Dikemas kini ${at}, setiap 30 saat.</small></p>
<div class="c">Akaun yang sudah setuju: <b>${r.accounts.length ? r.accounts.map(esc).join(", ") : "belum ada"}</b><br>LIVE yang sedang berjalan: <b>${
    r.onAir.length ? r.onAir.map(esc).join(", ") : "tiada"}</b></div>${cards}${
    bad ? `<div class="c"><small>TikTok tidak beri nombor untuk LIVE ini (biasanya milik akaun lain):</small><ul>${bad}</ul></div>` : ""}`, 200, 30);
}
