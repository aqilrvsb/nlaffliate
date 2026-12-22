import db from "@/lib/db";

/**
 * Who a DEMO brand login pretends to be.
 *
 *  - "kiyora" (default, BRD-001): the owner's sales demo, built around the
 *    KIYORA catalogue brand and the handles from the owner's real 12/12 report.
 *  - "sample" (BRD-REVIEW, users.demo_persona = 'sample'): clearly fictional
 *    names only — "Demo Brand", @demo.official, @sample_creator01… and generic
 *    "Sample …" products — because it appears in TikTok's public listing images
 *    and the reviewer's test account; real brands and real people must never sit
 *    next to made-up numbers there.
 *
 * The generators keep producing the same numbers for both; the sample persona
 * only swaps every name (handles, brand, shop, campaigns, products, titles).
 */
export type DemoPersona = "kiyora" | "sample";

export async function demoPersona(bid: number): Promise<DemoPersona> {
  const r = await db
    .prepare("SELECT demo_persona FROM users WHERE id = ? AND role = 'brand' AND brand_demo")
    .get<{ demo_persona: string | null }>(bid);
  return r?.demo_persona === "sample" ? "sample" : "kiyora";
}

/** Catalogue brand shown in the brand header / used as the LIVE "Produk" for the sample persona. */
export const SAMPLE_BRAND = "Demo Brand";
export const SAMPLE_SHOP = "Demo Beauty Store (Sample)";

/** Real handles used by the KIYORA demo → fictional ones (same position, same numbers). */
const SAMPLE_HANDLES: Record<string, string> = {
  "kiyora.official": "demo.official",
  "kiyora.my": "demo.marketing",
  cikgu_alim: "sample_creator01",
  khairulwellness: "sample_creator02",
  hajarr495: "sample_creator03",
  yayasoulmatee_: "sample_creator04",
  ummisoulmatee: "sample_creator05",
  sharingbyheza: "sample_creator06",
  "lovelyn.shop1": "sample_creator07",
  zacyani: "sample_creator08",
  acuuushopp_: "sample_creator09",
  "unclepit.my": "sample_creator10",
  smiledanger77: "sample_creator11",
  mieza777: "sample_creator12",
  "mamareen.kiyora": "sample_creator13",
  beautybyaina: "sample_creator14",
  hanisglowup: "sample_creator15",
  kakmahshop: "sample_creator16",
};

/**
 * LIVE Sekarang QA fixtures (demo only): Seller Center LIVEs on air with no GMV Max room, so the card's
 * "Cipta kempen" block can be checked in practice mode. One host TikTok lists as taken by a LIVE campaign
 * outside the brand's synced data ("elsewhere"), one with no identity at all ("belum dibenarkan").
 */
export const DEMO_ONAIR_ELSEWHERE = "mamareen.kiyora";
export const DEMO_ONAIR_NO_IDENTITY = "beautybyaina";

/**
 * LIVE Sekarang card QA fixtures (demo only) for the GMV Max LIVEs on air in the demo (lib/tiktokSync.ts
 * buildDemo): today's daily budget is set so `used` of it is spent (the +30% / +50% top-up needs ≥ 60%), and
 * the campaign info TikTok would return (lib/livePacing.ts; demo never calls TikTok).
 *  - lovelyn.shop1 (47 min): ROI 4.12 vs target 4 → top-up buttons active; ROI protection on → "Dilindungi";
 *    auto budget on without a maximum_budget (the "boleh naik hingga" line stays hidden); no limiter (first hour).
 *  - zacyani (92 min): ROI 2.86 vs target 4.5 → greyed "ROI di bawah sasaran"; ROI protection on, below target →
 *    credit estimate; limiter "Bilik"; auto budget on with its ceiling, promotion days on.
 *  - sharingbyheza (not listed): 18-min LIVE on its usual RM600 budget → greyed "Bajet hari ini baru x% digunakan"; no info → no strip.
 *  - acuuushopp_ (75 min): ROI 4.2 vs target 3, 93% used → limiter "Bajet", top-up active; auto budget and
 *    promotion days off → "Hidupkan auto bajet".
 *  - mieza777 (110 min): spend unchanged 25 min, 50% used → limiter "Tidak dihantar" (+ "Iklan berhenti"); no info → no chips.
 *  - smiledanger77 (130 min): ROI 4.4 vs target 4, 30% used, selling → limiter "Sasaran ROI"; auto off, promotion days on.
 */
export type DemoOnAirCard = {
  /** Share of today's daily budget spent (the budget is set from today's spend). */
  used?: number;
  roi_protection?: boolean;
  /** Auto budget on / off (TikTok's +50% × 3 when on); `max`: the info carries maximum_budget (budget × 2.5). */
  auto?: { enabled: boolean; max?: boolean };
  /** Promotion days on / off. */
  promo?: boolean;
  /** The LIVE's ad spend last moved this many minutes ago (its room's cost_changed_at, set back after each seed). */
  stall_min?: number;
};
const DEMO_ONAIR_CARD: Record<string, DemoOnAirCard> = {
  "lovelyn.shop1": { used: 0.7, roi_protection: true, auto: { enabled: true }, promo: false },
  zacyani: { used: 0.75, roi_protection: true, auto: { enabled: true, max: true }, promo: true },
  acuuushopp_: { used: 0.93, auto: { enabled: false }, promo: false },
  mieza777: { used: 0.5, stall_min: 25 },
  smiledanger77: { used: 0.3, auto: { enabled: false }, promo: true },
};

/** The fixture for a demo on-air host (its KIYORA handle or the sample persona's name for it), else null. */
export function demoOnAirCard(acc: string | null | undefined): DemoOnAirCard | null {
  const h = (acc ?? "").trim().replace(/^@/, "");
  if (!h) return null;
  const raw = DEMO_ONAIR_CARD[h] ? h : Object.keys(SAMPLE_HANDLES).find((k) => SAMPLE_HANDLES[k] === h) ?? h;
  return DEMO_ONAIR_CARD[raw] ?? null;
}

/** Demo video / post titles (Malay) → English for the sample persona. */
const SAMPLE_PHRASES: [string, string][] = [
  ["Review jujur lepas 7 hari", "Honest review after 7 days"],
  ["Unboxing + cara guna", "Unboxing + how to use"],
  ["Promo 12.12 jangan lepas", "12.12 promo — don't miss it"],
  ["Testimoni pelanggan", "Customer testimonial"],
  ["Tips harian", "Daily tips"],
  ["Highlight LIVE semalam", "Yesterday's LIVE highlights"],
  ["Perbandingan harga", "Price comparison"],
  ["(organik)", "(organic)"],
];

/**
 * The fixed texts the demo generators compose names from. kiyora = exactly
 * what the generators always produced, so BRD-001 does not change.
 */
export type DemoText = {
  brand: string;
  advName: (n: number) => string;
  storeName: string;
  campName: (acc: string) => string;
  liveName: (acc: string) => string;
  pcampName: (kind: "Hero" | "Bundle" | "Produk Baru") => string;
  products: [string, string, string, string];
  /** The part of each product name used in creative titles ("<short> — <video title>"). */
  shorts: [string, string, string, string];
  official: string;
  hashtag: string;
};

export function demoText(persona: DemoPersona, brand: string, baseProduct: string): DemoText {
  if (persona === "sample")
    return {
      brand: "Demo",
      advName: (n) => `Demo Brand — Ad Account ${n} (Sample)`,
      storeName: SAMPLE_SHOP,
      campName: (acc) => `Demo LIVE GMV Max — ${acc}`,
      liveName: (acc) => `Demo LIVE with @${acc}`,
      pcampName: (k) => `Demo PRODUCT GMV Max — ${k === "Produk Baru" ? "New Product" : k}`,
      products: ["Sample Serum 30ml", "Sample Sunscreen SPF50", "Sample Cleanser 100ml", "Sample Toner 150ml"],
      shorts: ["Sample Serum 30ml", "Sample Sunscreen SPF50", "Sample Cleanser 100ml", "Sample Toner 150ml"],
      official: "kiyora.official", // renamed to demo.official with the other handles
      hashtag: "demobrand",
    };
  const suffix = ["1 Kotak (30 keping)", "Bundle 3 Kotak", "Travel Pack (10 keping)", "Combo Keluarga"] as const;
  return {
    brand,
    advName: (n) => `${brand} HQ — Akaun Iklan ${n} (DEMO)`,
    storeName: `${brand} Official Shop (DEMO)`,
    campName: (acc) => `${brand} LIVE GMV Max — ${acc}`,
    liveName: (acc) => `${brand} LIVE bersama @${acc}`,
    pcampName: (k) => `${brand} PRODUCT GMV Max — ${k}`,
    products: suffix.map((s) => `${baseProduct} — ${s}`) as DemoText["products"],
    shorts: [...suffix] as DemoText["shorts"],
    official: `${brand.toLowerCase().replace(/[^a-z0-9]/g, "")}.official`,
    hashtag: brand.toLowerCase().replace(/[^a-z0-9]/g, ""),
  };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HANDLE_RE = new RegExp(
  `(?<![A-Za-z0-9_.])(${Object.keys(SAMPLE_HANDLES).sort((a, b) => b.length - a.length).map(esc).join("|")})(?![A-Za-z0-9_])`,
  "g"
);

/** Swap every real handle and Malay demo title inside one string (sample persona). */
export function sampleRename(s: string): string {
  let out = s.replace(HANDLE_RE, (m) => SAMPLE_HANDLES[m] ?? m);
  for (const [from, to] of SAMPLE_PHRASES) out = out.split(from).join(to);
  return out;
}

/** One demo handle as the brand's persona shows it. */
export function personaHandle(persona: DemoPersona, h: string): string {
  return persona === "sample" ? sampleRename(h) : h;
}

/** Rename every string value of demo rows in place — identity for the kiyora persona. */
export function personaRows<T extends Record<string, unknown>>(persona: DemoPersona, rows: T[]): T[] {
  if (persona !== "sample") return rows;
  for (const r of rows)
    for (const k of Object.keys(r)) {
      const v = r[k];
      if (typeof v === "string") (r as Record<string, unknown>)[k] = sampleRename(v);
    }
  return rows;
}
