/**
 * GMV Max rule actions: the action codes of AdRate's GMV Max engine, in the order of the
 * Tasks & Logs "Action" filter. Labels are Malay source text (lib/i18n/en-iklan.ts has the
 * English). Shared by Tasks & Logs (P1) and the rule engine / editor (P2).
 */
export type GmvActionScope = "campaign" | "product" | "creative" | "live_room";

export const GMV_RULE_ACTIONS: { code: string; label: string; scopes: GmvActionScope[] }[] = [
  { code: "ENABLE", label: "Hidupkan kempen", scopes: ["campaign", "live_room"] },
  { code: "DISABLE", label: "Henti sementara kempen", scopes: ["campaign", "live_room"] },
  { code: "DELETE", label: "Padam kempen", scopes: ["campaign", "live_room"] },
  { code: "budget:inc:$", label: "Bajet + jumlah tetap", scopes: ["campaign", "live_room"] },
  { code: "budget:inc:%", label: "Bajet + peratus", scopes: ["campaign", "live_room"] },
  { code: "budget:dec:$", label: "Bajet − jumlah tetap", scopes: ["campaign", "live_room"] },
  { code: "budget:dec:%", label: "Bajet − peratus", scopes: ["campaign", "live_room"] },
  { code: "budget:set:$", label: "Tetapkan bajet baharu", scopes: ["campaign", "live_room"] },
  { code: "roas:set", label: "Tetapkan sasaran ROI", scopes: ["campaign", "live_room"] },
  { code: "roas:inc:$", label: "ROI + nilai tetap", scopes: ["campaign", "live_room"] },
  { code: "roas:inc:%", label: "ROI + peratus", scopes: ["campaign", "live_room"] },
  { code: "roas:dec:$", label: "ROI − nilai tetap", scopes: ["campaign", "live_room"] },
  { code: "roas:dec:%", label: "ROI − peratus", scopes: ["campaign", "live_room"] },
  { code: "product_session:create_no_bid", label: "Cipta Max Delivery", scopes: ["product"] },
  { code: "product_session:update_no_bid", label: "Kemas kini Max Delivery", scopes: ["product"] },
  { code: "product_session:delete_no_bid", label: "Padam Max Delivery", scopes: ["product"] },
  { code: "creative:remove", label: "Keluarkan kreatif", scopes: ["creative"] },
  { code: "creative:add_back", label: "Tambah semula kreatif", scopes: ["creative"] },
  { code: "creative_session:create_heat", label: "Cipta sesi heating", scopes: ["creative"] },
  { code: "creative_session:update_heat", label: "Kemas kini sesi heating", scopes: ["creative"] },
  { code: "creative_session:delete_heat", label: "Padam sesi heating", scopes: ["creative"] },
  { code: "heat_budget:inc:$", label: "Bajet heating + jumlah tetap", scopes: ["creative"] },
  { code: "heat_budget:inc:%", label: "Bajet heating + peratus", scopes: ["creative"] },
  { code: "heat_budget:dec:$", label: "Bajet heating − jumlah tetap", scopes: ["creative"] },
  { code: "heat_budget:dec:%", label: "Bajet heating − peratus", scopes: ["creative"] },
  { code: "notify:webhook", label: "Hantar notifikasi", scopes: ["campaign", "product", "creative", "live_room"] },
  { code: "campaign:copy_rebuild", label: "Salin & bina semula kempen", scopes: ["campaign"] },
];

/** Rule scopes (Tasks & Logs "Scope" filter, rule list "Scope" column). */
export const GMV_RULE_SCOPES: { key: GmvActionScope; label: string }[] = [
  { key: "campaign", label: "Kempen" },
  { key: "product", label: "Produk" },
  { key: "creative", label: "Kreatif" },
  { key: "live_room", label: "Bilik LIVE" },
];

/** Rule execution results: AdRate's four + our two (suggest mode). */
export const RULE_RESULTS: { key: string; label: string }[] = [
  { key: "success", label: "Berjaya" },
  { key: "failed", label: "Gagal" },
  { key: "partial", label: "Berjaya sebahagian" },
  { key: "skipped", label: "Dilangkau" },
  { key: "pending_approval", label: "Belum diluluskan" },
  { key: "expired", label: "Tamat tempoh" },
  { key: "rejected", label: "Ditolak" },
];
