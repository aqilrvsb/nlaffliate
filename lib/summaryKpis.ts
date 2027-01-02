/**
 * KPIs of the Summary tab, per pillar (NL Team Framework v2, 2 Jan 2027). Pure: used by the server and the screen.
 * Colour rule from that document: GREEN ≥ 90% of target, AMBER 60–89%, RED < 60%. Where lower is better the
 * achievement is target ÷ actual (and a target of 0 is met only by 0). "violation" forces RED whatever the numbers.
 * manual = typed in from Seller Center, unless the shop has given the permission to read it (lib/shopHealth.ts).
 * suggest = the number written in the NL Team playbook; shown as a hint, never applied by itself.
 */
export type KpiUnit = "pct" | "rm" | "num" | "x" | "hour";
export type KpiDef = { code: string; pillar: string; label: string; unit: KpiUnit; lower?: boolean; manual?: boolean; suggest?: number; where?: string };

export const KPIS: KpiDef[] = [
  { code: "chat_resp", pillar: "P0", label: "Balasan chat dalam 12 jam", unit: "pct", manual: true, suggest: 85, where: "Account Health" },
  { code: "cs_rating", pillar: "P0", label: "Rating Customer Service", unit: "x", manual: true, suggest: 4, where: "Store Rating" },
  { code: "store_rating", pillar: "P0", label: "Rating kedai", unit: "x", manual: true, where: "Store Rating" },
  { code: "health_score", pillar: "P0", label: "Markah kesihatan akaun", unit: "num", manual: true, suggest: 200, where: "Account Health" },
  { code: "violation", pillar: "P0", label: "Violation aktif", unit: "num", lower: true, manual: true, suggest: 0, where: "Account Health" },
  { code: "warning", pillar: "P0", label: "Warning belum dibaca", unit: "num", lower: true, manual: true, suggest: 0, where: "Account Health" },
  { code: "fast_dispatch", pillar: "P0", label: "Pos cepat (fast dispatch)", unit: "pct", manual: true, suggest: 80, where: "Post-purchase analytics" },
  { code: "late_ship", pillar: "P0", label: "Lambat pos", unit: "pct", lower: true, manual: true, where: "Post-purchase analytics" },
  { code: "failed_delivery", pillar: "P0", label: "Gagal hantar", unit: "pct", lower: true, manual: true, where: "Post-purchase analytics" },
  { code: "cancel_rate", pillar: "P0", label: "Batal & return", unit: "pct", lower: true, suggest: 5 },
  { code: "aov", pillar: "P1", label: "Purata nilai order", unit: "rm" },
  { code: "low_stock", pillar: "P1", label: "SKU hampir habis stok", unit: "num", lower: true, manual: true, suggest: 0, where: "Products → Manage products" },
  { code: "frozen", pillar: "P1", label: "Produk dibekukan", unit: "num", lower: true, manual: true, suggest: 0, where: "Products → Manage products" },
  { code: "product_rating", pillar: "P1", label: "Rating produk", unit: "x", manual: true, where: "Products → Product rating" },
  { code: "own_video", pillar: "P2", label: "Video sendiri daripada GMV", unit: "pct", suggest: 5 },
  { code: "new_videos", pillar: "P2", label: "Video baru sehari", unit: "num" },
  { code: "gmv_hour", pillar: "P3", label: "Jualan LIVE sejam", unit: "rm" },
  { code: "live_hours", pillar: "P3", label: "Jam LIVE sehari (semua akaun)", unit: "hour" },
  { code: "roi", pillar: "P4", label: "ROI GMV Max", unit: "x" },
  { code: "tacos", pillar: "P4", label: "TACoS (spend ÷ GMV kedai)", unit: "pct", lower: true },
  { code: "aff_share", pillar: "P5", label: "Affiliate daripada GMV", unit: "pct" },
  { code: "aff_selling", pillar: "P5", label: "LIVE affiliate yang ada jualan", unit: "pct", suggest: 50 },
  { code: "sample_pending", pillar: "P5", label: "Sample belum diluluskan", unit: "num", lower: true, manual: true, suggest: 0, where: "Affiliate → Sample requests" },
  { code: "kol_deals", pillar: "P6", label: "Deal KOL aktif", unit: "num", manual: true },
  { code: "campaign_lift", pillar: "P7", label: "Kenaikan GMV hari kempen", unit: "pct" },
  { code: "repeat_share", pillar: "P8", label: "Pembeli berulang", unit: "pct", manual: true, where: "Marketing analytics" },
  { code: "new_followers", pillar: "P8", label: "Follower baru", unit: "num", manual: true, where: "Marketing analytics" },
  { code: "reviews_week", pillar: "P9", label: "Review prestasi seminggu", unit: "num", manual: true, suggest: 1 },
  { code: "top_share", pillar: "P10", label: "Jualan bergantung pada satu akaun", unit: "pct", lower: true, suggest: 60 },
];
export const KPI = new Map(KPIS.map((k) => [k.code, k]));
/** Daily commitment asked of EACH affiliate (P5 table); targets only, not pillar KPIs. */
export const AFF_TARGETS = ["aff_live_hours", "aff_videos"] as const;

export type KpiRag = "red" | "amber" | "green" | "none";
/** Achievement in % of target; null = cannot be worked out. */
export function achieved(k: Pick<KpiDef, "lower">, actual: number | null, target: number | null): number | null {
  if (actual == null || target == null || !Number.isFinite(actual) || !Number.isFinite(target)) return null;
  if (k.lower) return actual <= target ? 100 : target <= 0 ? 0 : (target / actual) * 100;
  return target <= 0 ? null : Math.max(0, (actual / target) * 100);
}
export const ragOf = (pct: number | null): KpiRag => (pct == null ? "none" : pct >= 90 ? "green" : pct >= 60 ? "amber" : "red");

export function kpiText(unit: KpiUnit, v: number | null): string {
  if (v == null) return "—";
  const f = (d: number) => v.toLocaleString("en-US", { maximumFractionDigits: d });
  return unit === "rm" ? `RM${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : unit === "pct" ? `${f(1)}%` : unit === "num" ? f(1) : f(2);
}
