/**
 * TikTok Ads Manager deep links (no API calls). Safe for client and server code.
 * Each per-account link opens that ad account by its ID (`aadvid`).
 */
const enc = (adv: string) => encodeURIComponent(adv);

/** TikTok Ads Manager sign-up, for brands with no ad account yet. */
export const TTAM_SIGNUP_URL = "https://ads.tiktok.com/i18n/signup";
/** Payment page of one ad account: add balance, payment methods ("Tambah baki"). */
export const ttamPaymentUrl = (adv: string) => `https://ads.tiktok.com/i18n/account/payment?aadvid=${enc(adv)}`;
/** Account info of one ad account: billing details / default payer ("Tetapan bil"). */
export const ttamBillingInfoUrl = (adv: string) => `https://ads.tiktok.com/i18n/account/info?aadvid=${enc(adv)}`;
/** Only real TikTok ad account IDs get links (demo IDs look like "DEMO-…"). */
export const isRealAdv = (adv: string | null | undefined) => !!adv && /^\d{5,25}$/.test(adv);
