/**
 * Labels of the ads audit log ("Sejarah perubahan" and its CSV export): BM text = the i18n key.
 * Pure data — safe in client and server code.
 */
export const AUDIT_ACTION: Record<string, string> = {
  status: "Status", delete: "Padam", budget_roi: "Bajet & ROI", rename: "Nama", end_time: "Masa tamat", auto_budget: "Auto bajet",
  promotion_days: "Hari promosi", control_toggle: "Suis kawalan iklan", budget: "Bajet", creative_status: "Kreatif", appeal: "Rayuan",
  creative: "Video kempen", affiliate_posts: "Video affiliate", accelerate_testing: "Uji video baru", session_create: "Mula boost", session_update: "Ubah boost", session_delete: "Tamat boost", create: "Kempen baharu",
  upload: "Muat naik aset", authorize: "Kebenaran Spark Ads", pixel_link: "Pautan Pixel", bc_assign: "Ikat akaun iklan",
  bc_unassign: "Nyahikat akaun iklan", identity_create: "Identiti baharu", audience_share: "Kongsi audiens",
  marketer_grant: "Akses marketer diberi", marketer_revoke: "Akses marketer ditarik balik", guardrails: "Had marketer",
  // WP-21: app-side changes
  bid: "Bida", ad_edit: "Edit iklan", ttam_link: "Akaun TTAM dipaut", rules_mode: "Mod peraturan",
  connect: "Sambung", reconnect: "Sambung semula", disconnect: "Putuskan",
  rule_create: "Peraturan baharu", rule_update: "Peraturan diubah", rule_toggle: "Peraturan dihidupkan / dimatikan",
  rule_delete: "Peraturan dipadam", rule_import: "Peraturan diimport",
  webhook_set: "Webhook disimpan", webhook_remove: "Webhook dibuang",
};

/** "Tindakan" filter groups of the change history (SQL in app/api/brand/ads/audit/route.ts). */
export const AUDIT_GROUPS = [
  ["ads", "Kempen, ad group & iklan"],
  ["assets", "Aset"],
  ["rules", "Peraturan auto"],
  ["connection", "Sambungan TikTok"],
  ["settings", "Tetapan & akses"],
  ["external", "Diubah di luar app (TikTok)"],
] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number][0];

export const AUDIT_STATUS: Record<string, string> = { ok: "Berjaya", dry_run: "Ujian", blocked: "Disekat", error: "Gagal" };

/** The audit log is never pruned by the app; the page states the promise. */
export const AUDIT_RETENTION_NOTE = "Sejarah perubahan disimpan sekurang-kurangnya 1 tahun.";
