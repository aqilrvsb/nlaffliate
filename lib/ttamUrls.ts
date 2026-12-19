/**
 * TikTok Ads Manager deep links (no API calls). Safe for client and server code.
 * Each per-account link opens that ad account by its ID (`aadvid`). Paths are the ones TikTok's own
 * Ads Manager sidebar uses ("Pengebilan" / "Tetapan akaun"), checked logged in on 19 Dec 2026.
 */
const enc = (adv: string) => encodeURIComponent(adv);

/** TikTok Ads Manager sign-up, for brands with no ad account yet. */
export const TTAM_SIGNUP_URL = "https://ads.tiktok.com/i18n/signup";
/** Billing of one ad account: payment method, auto-payment threshold, add balance, invoices ("Pengebilan"). */
export const ttamPaymentUrl = (adv: string) => `https://ads.tiktok.com/i18n/account/payment?aadvid=${enc(adv)}`;
/** Account settings of one ad account: details, ad account verification, linked business ("Tetapan akaun"). */
export const ttamAccountSettingsUrl = (adv: string) => `https://ads.tiktok.com/i18n/verification-center/setting?aadvid=${enc(adv)}`;
/** Only real TikTok ad account IDs get links (demo IDs look like "DEMO-…"). */
export const isRealAdv = (adv: string | null | undefined) => !!adv && /^\d{5,25}$/.test(adv);
