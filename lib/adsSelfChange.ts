import db from "@/lib/db";
import { makeT, type TFn } from "@/lib/i18n";

/**
 * Run Iklan GMV banner: what changed OUTSIDE this app in the last 24 hours, from TikTok's change
 * log (ads_tt_changelog, our own writes excluded), with the likely cause in plain Malay.
 *
 *   budget_up      a GMV Max campaign's budget went up — Promotion days / auto budget / TikTok
 *                  itself, or a person in TikTok Ads Manager
 *   paused         a GMV Max campaign was paused outside this app (TikTok itself, or a person)
 *   manual_paused  2+ non-GMV-Max (manual) campaigns paused within 30 minutes of each other —
 *                  possibly Growth Reinvestment / GMV Max taking over the same products
 *   program_paused 2+ of the brand's own GMV Max campaigns paused by TikTok (not a person) on the
 *                  same Malaysia day — possibly enrolled in Growth Reinvestment (M7); replaces
 *                  those campaigns' single "paused" items
 *
 * Read only. The cause is a best guess from the change log's Operator / Source / field text
 * ("kemungkinan"), never a fact we invent; the raw TikTok words are shown in small grey text.
 */
export type SelfChangeKind = "budget_up" | "paused" | "manual_paused" | "program_paused";
export type SelfChange = {
  key: string; kind: SelfChangeKind; at: string; at_label: string; advertiser_id: string;
  campaign_id: string | null; campaign_name: string | null;
  before: string | null; after: string | null; pct: number | null; count: number;
  who: "promo" | "auto" | "system" | "person"; operator: string | null; source: string | null;
  cause: string; raw: string;
};

type Row = {
  id: number; at: string; at_label: string; advertiser_id: string; object_type: string | null; object_id: string | null;
  campaign_id: string | null; operator: string | null; source: string | null; section: string | null; field: string | null;
  before: string | null; after: string | null; kind: string; campaign_name: string | null; day: string;
};

const num = (s: string | null) => {
  const m = /-?\d+(?:\.\d+)?/.exec((s ?? "").replace(/,/g, ""));
  return m ? Number(m[0]) : null;
};

/** Who / what made the change, from TikTok's own words. */
export function whoOf(r: { operator: string | null; source: string | null; section: string | null; field: string | null }): SelfChange["who"] {
  const all = `${r.operator ?? ""} ${r.source ?? ""} ${r.section ?? ""} ${r.field ?? ""}`.toLowerCase();
  if (/promotion|promo day|campaign day|mega sale/.test(all)) return "promo";
  if (/auto[ -]?budget|budget boost|automatic budget|budget increase/.test(all)) return "auto";
  const op = (r.operator ?? "").trim().toLowerCase();
  if (!op || /^(system|tiktok|automat|auto|rule|-)/.test(op) || /system|automated rule|platform/.test((r.source ?? "").toLowerCase())) return "system";
  return "person";
}

export async function selfChanges(bid: number, t: TFn = makeT("bm")): Promise<SelfChange[]> {
  const rows = await db
    .prepare(
      `SELECT c.id, c.at::text AS at, to_char(c.at AT TIME ZONE 'Asia/Kuala_Lumpur', 'DD/MM HH24:MI') AS at_label, c.advertiser_id,
              to_char(c.at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD') AS day,
              c.object_type, c.object_id, c.campaign_id, c.operator, c.source, c.section, c.field, c.before, c.after, c.kind,
              (SELECT d.campaign_name FROM tiktok_gmv_campaign_daily d
                WHERE d.brand_user_id = c.brand_user_id AND d.campaign_id = c.campaign_id ORDER BY d.stat_date DESC LIMIT 1) AS campaign_name
         FROM ads_tt_changelog c
        WHERE c.brand_user_id = ? AND NOT c.ours AND c.at >= now() - interval '24 hours' AND c.kind IN ('budget', 'pause')
        ORDER BY c.at DESC LIMIT 300`
    )
    .all<Row>(bid);

  const out: SelfChange[] = [];
  const rawOf = (r: Row) => [r.operator, r.source].filter(Boolean).join(" · ");
  const base = (r: Row) => ({ at: r.at, at_label: r.at_label, advertiser_id: r.advertiser_id, operator: r.operator, source: r.source, raw: rawOf(r) });

  for (const r of rows) {
    if (!r.campaign_id) continue; // GMV Max campaigns only here; manual ones below
    const who = whoOf(r);
    if (r.kind === "budget") {
      const b = num(r.before), a = num(r.after);
      if (b == null || a == null || !(a > b)) continue;
      const cause = who === "promo" ? t("Kemungkinan Hari promosi — TikTok menaikkan bajet secara automatik pada hari promosi.")
        : who === "auto" ? t("Kemungkinan auto bajet — TikTok menaikkan bajet apabila kempen berprestasi baik.")
        : who === "system" ? t("Diubah oleh TikTok sendiri — bukan dari app ini. Semak Hari promosi dan auto bajet kempen ini.")
        : t("Diubah terus di TikTok Ads Manager oleh {op} — bukan dari app ini.", { op: r.operator ?? "—" });
      out.push({ key: `b${r.id}`, kind: "budget_up", campaign_id: r.campaign_id, campaign_name: r.campaign_name, before: r.before, after: r.after,
        pct: b > 0 ? Math.round(((a - b) / b) * 100) : null, count: 1, who, cause, ...base(r) });
    } else {
      const cause = who === "person"
        ? t("Dihentikan sementara terus di TikTok Ads Manager oleh {op} — bukan dari app ini.", { op: r.operator ?? "—" })
        : t("Dihenti sementara oleh TikTok sendiri — biasanya baki akaun habis, produk / kedai tidak layak, atau iklan ditolak semakan.");
      out.push({ key: `p${r.id}`, kind: "paused", campaign_id: r.campaign_id, campaign_name: r.campaign_name, before: r.before, after: r.after,
        pct: null, count: 1, who: who === "person" ? "person" : "system", cause, ...base(r) });
    }
  }

  // The brand's own GMV Max campaigns paused by TikTok on the same day: one grouped item instead.
  for (const day of new Set(rows.map((r) => r.day))) {
    const hit = rows.filter((r) => r.day === day && r.kind === "pause" && r.campaign_id && whoOf(r) !== "person");
    const ids = new Set(hit.map((r) => r.campaign_id));
    if (ids.size < 2) continue;
    const drop = new Set(hit.map((r) => `p${r.id}`));
    for (let i = out.length - 1; i >= 0; i--) if (drop.has(out[i].key)) out.splice(i, 1);
    const last = hit[0];
    out.push({
      key: `g${last.id}`, kind: "program_paused", campaign_id: null,
      campaign_name: [...new Set(hit.map((r) => r.campaign_name || r.campaign_id))].slice(0, 4).join(", "),
      before: null, after: null, pct: null, count: ids.size, who: "system",
      cause: t("Kemungkinan Growth Reinvestment — TikTok menghentikan sementara kempen GMV Max yang anda cipta apabila kedai dimasukkan ke program ini. Lihat Radar Growth Reinvestment di tab Overall untuk cara keluar."),
      ...base(last),
    });
  }

  // Manual (non-GMV-Max) campaigns paused close together: one item per burst of 2+.
  const manual = rows
    .filter((r) => r.kind === "pause" && !r.campaign_id && /campaign/i.test(r.object_type ?? "") && r.object_id)
    .sort((x, y) => Date.parse(x.at.replace(" ", "T").replace(/\+00$/, "Z")) - Date.parse(y.at.replace(" ", "T").replace(/\+00$/, "Z")));
  let burst: Row[] = [];
  const flush = () => {
    const ids = new Set(burst.map((r) => r.object_id));
    if (ids.size >= 2) {
      const last = burst[burst.length - 1];
      out.push({
        key: `m${burst[0].id}`, kind: "manual_paused", campaign_id: null, campaign_name: null, before: null, after: null, pct: null,
        count: ids.size, who: whoOf(last) === "person" ? "person" : "system",
        cause: whoOf(last) === "person"
          ? t("Dihentikan sementara serentak di TikTok Ads Manager oleh {op}.", { op: last.operator ?? "—" })
          : t("Kemungkinan Growth Reinvestment — TikTok menghentikan sementara kempen manual yang bersaing dengan GMV Max untuk produk yang sama. Semak di TikTok Ads Manager."),
        ...base(last),
      });
    }
    burst = [];
  };
  for (const r of manual) {
    const prev = burst[burst.length - 1];
    if (prev && Date.parse(r.at.replace(" ", "T").replace(/\+00$/, "Z")) - Date.parse(prev.at.replace(" ", "T").replace(/\+00$/, "Z")) > 30 * 60_000) flush();
    burst.push(r);
  }
  flush();

  return out.sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 20);
}

export type ProgramPause = { day: string; day_label: string; count: number; campaigns: string[]; raw: string };

/** M7: days on which TikTok (not a person, not this app) paused 2+ of the brand's own GMV Max campaigns. */
export async function programPauses(bid: number, days: number): Promise<ProgramPause[]> {
  const rows = await db
    .prepare(
      `SELECT c.campaign_id, c.operator, c.source, c.section, c.field,
              to_char(c.at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD') AS day,
              (SELECT d.campaign_name FROM tiktok_gmv_campaign_daily d
                WHERE d.brand_user_id = c.brand_user_id AND d.campaign_id = c.campaign_id ORDER BY d.stat_date DESC LIMIT 1) AS campaign_name
         FROM ads_tt_changelog c
        WHERE c.brand_user_id = ? AND NOT c.ours AND c.kind = 'pause' AND c.campaign_id IS NOT NULL
          AND c.at >= now() - make_interval(days => ?)
        ORDER BY c.at DESC LIMIT 1000`
    )
    .all<{ campaign_id: string; operator: string | null; source: string | null; section: string | null; field: string | null; day: string; campaign_name: string | null }>(bid, days);
  const byDay = new Map<string, typeof rows>();
  for (const r of rows) if (whoOf(r) !== "person") byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const out: ProgramPause[] = [];
  for (const [day, list] of byDay) {
    const names = new Map(list.map((r) => [r.campaign_id, r.campaign_name || r.campaign_id]));
    if (names.size < 2) continue;
    out.push({ day, day_label: `${day.slice(8, 10)}/${day.slice(5, 7)}`, count: names.size, campaigns: [...names.values()].slice(0, 6),
      raw: [list[0].operator, list[0].source].filter(Boolean).join(" · ") });
  }
  return out.sort((a, b) => (a.day < b.day ? 1 : -1));
}
