/**
 * TikTok Marketing API refusals → a plain reason a beginner can act on (BM; EN in lib/i18n/en-server.ts).
 * Used for task items (lib/adsBatch.ts): "<plain reason> · TikTok <code>: <TikTok's own text>" — the parts are joined
 * with " · " so translateText() translates the reason and keeps TikTok's English as it is. Unknown refusals keep
 * TikTok's text only. Never includes tokens or request bodies.
 */

type Rule = { re: RegExp; reason: string };

const BY_CODE: Record<number, string> = {
  40001: "Tiada kebenaran pada akaun iklan ini — sambung semula akaun iklan TikTok di tab Sambungan.",
  40100: "Terlalu banyak permintaan ke TikTok — cuba semula sebentar lagi.",
  40102: "Sambungan TikTok tamat atau dibatalkan — sambung semula akaun iklan di tab Sambungan.",
  40104: "Sambungan TikTok tamat atau dibatalkan — sambung semula akaun iklan di tab Sambungan.",
  40105: "Sambungan TikTok tamat atau dibatalkan — sambung semula akaun iklan di tab Sambungan.",
};

/** Checked in order against TikTok's message (English). The first match wins. */
const BY_TEXT: Rule[] = [
  { re: /(advertiser|account)[^.]{0,40}(under review|in review|pending (review|verification|confirm)|not (yet )?(approved|verified)|unaudited)/i,
    reason: "Akaun iklan sasaran masih dalam semakan TikTok — tunggu sehingga diluluskan, kemudian cuba semula." },
  { re: /\b(advertiser|account)\b (is|has been|was|got) (disabled|suspended|banned|frozen|restricted|closed)/i,
    reason: "Akaun iklan sasaran disekat atau dibekukan oleh TikTok — semak status akaun di TikTok Ads Manager." },
  { re: /(insufficient|not enough)[^.]{0,30}(balance|fund)|balance[^.]{0,30}(insufficient|not enough|low)/i,
    reason: "Baki akaun iklan tidak mencukupi — tambah dana di TikTok Ads Manager." },
  { re: /(auth(orization)?[_ ]?code|spark|post authori[sz]ation|ad authori[sz]ation)[^.]{0,60}(expire|invalid|revoke|cancel|not (exist|found|authori))/i,
    reason: "Kebenaran Spark untuk siaran ini tamat tempoh atau dibatalkan — minta kod kebenaran baharu daripada pemilik video (Aset → Spark Ads)." },
  { re: /(expire|revoke)[^.]{0,40}(auth(orization)?[_ ]?code|spark)/i,
    reason: "Kebenaran Spark untuk siaran ini tamat tempoh atau dibatalkan — minta kod kebenaran baharu daripada pemilik video (Aset → Spark Ads)." },
  // Retired campaign types — only clear deprecation wording (not "not supported" in general).
  { re: /(no longer (supported|available|accepted)|deprecated|been retired|use smart\+|smart\+ (only|instead))/i,
    reason: "TikTok tidak lagi menerima tetapan ini untuk jenis kempen ini — cipta semula sebagai Smart+." },
  { re: /\b(product|item|sku|video|post)s?\b[^.]{0,40}(offline|out of stock|sold out|not on sale|delisted|taken down|been removed)/i,
    reason: "Produk atau video ini tidak aktif atau tiada stok — pilih produk atau video lain." },
  { re: /identity[^.]{0,60}(not exist|not found|invalid|no permission|not authori|unavailable)/i,
    reason: "Identiti (akaun TikTok) tidak wujud atau tiada kebenaran dalam akaun iklan ini — pilih identiti lain." },
  { re: /(video|material)[^.]{0,60}(not exist|not found|invalid|transcod|processing|not ready|expired)/i,
    reason: "Video tidak dijumpai atau masih diproses dalam akaun iklan ini — cuba semula selepas beberapa minit." },
  { re: /(image|cover|picture)[^.]{0,60}(not exist|not found|invalid|size|ratio)/i,
    reason: "Gambar atau kulit video tidak sah untuk akaun iklan ini." },
  // Before the general Pixel rule: "This pixel event type does not exist…" is about the event, not the Pixel.
  { re: /pixel event[^.]{0,40}(not exist|not found)/i,
    reason: "Acara ini belum wujud pada Pixel — pasang kod Pixel dan pastikan acara itu pernah diterima di Events Manager, atau pilih acara lain." },
  { re: /optimization_event[^.]{0,40}not one of the allowed values/i,
    reason: "Acara penukaran ini tidak diterima TikTok untuk objektif ini — pilih acara lain." },
  { re: /pixel[^.]{0,60}(not exist|not found|invalid|no permission|not belong)/i,
    reason: "Pixel tidak wujud atau tiada kebenaran dalam akaun iklan ini — pilih pixel lain." },
  { re: /product anchor/i,
    reason: "Siaran ini ada pautan produk TikTok Shop dan tidak boleh digunakan untuk objektif ini — pilih siaran lain atau guna video." },
  { re: /(instant page|page_id|form)[^.]{0,60}(not exist|not found|invalid|no permission)/i,
    reason: "Instant Page atau borang tidak wujud dalam akaun iklan ini — pilih halaman lain." },
  { re: /(audience)[^.]{0,60}(not exist|not found|invalid|no permission|expired)/i,
    reason: "Audiens tidak wujud atau tamat dalam akaun iklan ini." },
  // A daily change cap is not a short wait: before the budget and rate rules.
  { re: /(budget|bid|roas)[^.]{0,60}(modif|chang|adjust|updat)[^.]{0,40}(too (many|often|frequent)|times|limit)/i,
    reason: "Bajet atau bida sudah diubah terlalu kerap hari ini — cuba lagi esok." },
  { re: /budget[^.]{0,60}(greater than or equal|not (be )?less than|at least|minimum|too low)/i,
    reason: "Bajet di bawah minimum TikTok — naikkan bajet." },
  { re: /(bid|roas)[^.]{0,60}(less than|lower than|below|minimum|greater than|exceed|range|invalid)/i,
    reason: "Bida atau ROAS sasaran di luar julat yang dibenarkan TikTok." },
  { re: /\bname\b[^.]{0,40}(already exist|duplicat|already (in use|used|taken))/i,
    reason: "Nama ini sudah digunakan — tukar nama." },
  { re: /\bname\b[^.]{0,40}(too long|length|exceed)/i,
    reason: "Nama terlalu panjang." },
  { re: /(schedule|start time|end time|start_time|end_time)[^.]{0,60}(earlier|before|past|invalid|later)/i,
    reason: "Masa jadual tidak sah (mungkin sudah lepas) — pilih masa baharu." },
  { re: /(too many requests|too frequent|rate limit|qps)/i,
    reason: "Terlalu banyak permintaan ke TikTok — cuba semula sebentar lagi." },
];

/** The plain reason for one TikTok refusal, or null when we don't recognise it. */
export function ttReason(code: number | null | undefined, message: string | null | undefined): string | null {
  const m = String(message ?? "");
  for (const r of BY_TEXT) if (r.re.test(m)) return r.reason;
  if (code != null && BY_CODE[code]) return BY_CODE[code];
  return null;
}

/** A task item's error from a lib/adsWrite.ts result: the plain reason first, then TikTok's own code and text. */
export function writeError(r: { status: string; code?: number | null; message?: string | null }): string {
  if (r.status !== "error") return r.message || r.status;
  const raw = String(r.message ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const why = ttReason(r.code ?? null, raw);
  const tt = r.code ? `TikTok ${r.code}: ${raw}` : raw;
  return (why ? `${why} · ${tt}` : tt || r.status).slice(0, 500);
}
