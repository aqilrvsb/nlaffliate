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
  { re: /(advertiser|account)[^.]{0,40}(disabled|suspended|banned|frozen|restricted|closed)/i,
    reason: "Akaun iklan sasaran disekat atau dibekukan oleh TikTok — semak status akaun di TikTok Ads Manager." },
  { re: /(insufficient|not enough)[^.]{0,30}(balance|fund)|balance[^.]{0,30}(insufficient|not enough|low)/i,
    reason: "Baki akaun iklan tidak mencukupi — tambah dana di TikTok Ads Manager." },
  { re: /(auth(orization)?[_ ]?code|spark|post authori[sz]ation|ad authori[sz]ation)[^.]{0,60}(expire|invalid|revoke|cancel|not (exist|found|authori))/i,
    reason: "Kebenaran Spark untuk siaran ini tamat tempoh atau dibatalkan — minta kod kebenaran baharu daripada pemilik video (Aset → Spark Ads)." },
  { re: /(expire|revoke)[^.]{0,40}(auth(orization)?[_ ]?code|spark)/i,
    reason: "Kebenaran Spark untuk siaran ini tamat tempoh atau dibatalkan — minta kod kebenaran baharu daripada pemilik video (Aset → Spark Ads)." },
  { re: /identity[^.]{0,60}(not exist|not found|invalid|no permission|not authori|unavailable)/i,
    reason: "Identiti (akaun TikTok) tidak wujud atau tiada kebenaran dalam akaun iklan ini — pilih identiti lain." },
  { re: /(video|material)[^.]{0,60}(not exist|not found|invalid|transcod|processing|not ready|expired)/i,
    reason: "Video tidak dijumpai atau masih diproses dalam akaun iklan ini — cuba semula selepas beberapa minit." },
  { re: /(image|cover|picture)[^.]{0,60}(not exist|not found|invalid|size|ratio)/i,
    reason: "Gambar atau kulit video tidak sah untuk akaun iklan ini." },
  { re: /pixel[^.]{0,60}(not exist|not found|invalid|no permission|not belong)/i,
    reason: "Pixel tidak wujud atau tiada kebenaran dalam akaun iklan ini — pilih pixel lain." },
  { re: /(instant page|page_id|form)[^.]{0,60}(not exist|not found|invalid|no permission)/i,
    reason: "Instant Page atau borang tidak wujud dalam akaun iklan ini — pilih halaman lain." },
  { re: /(audience)[^.]{0,60}(not exist|not found|invalid|no permission|expired)/i,
    reason: "Audiens tidak wujud atau tamat dalam akaun iklan ini." },
  { re: /budget[^.]{0,60}(less than|lower than|below|minimum|at least|too low|greater than|not less)/i,
    reason: "Bajet di bawah minimum TikTok — naikkan bajet." },
  { re: /(bid|roas)[^.]{0,60}(less than|lower than|below|minimum|greater than|exceed|range|invalid)/i,
    reason: "Bida atau ROAS sasaran di luar julat yang dibenarkan TikTok." },
  { re: /(name)[^.]{0,40}(exist|duplicate|already)/i,
    reason: "Nama ini sudah digunakan — tukar nama." },
  { re: /(name)[^.]{0,40}(too long|length|exceed)/i,
    reason: "Nama terlalu panjang." },
  { re: /(schedule|start time|end time|start_time|end_time)[^.]{0,60}(earlier|before|past|invalid|later)/i,
    reason: "Masa jadual tidak sah (mungkin sudah lepas) — pilih masa baharu." },
  { re: /(no longer supported|not supported|deprecated|offline)/i,
    reason: "TikTok tidak lagi menerima tetapan ini untuk jenis kempen ini — cipta semula sebagai Smart+." },
  { re: /(too many|frequen|rate limit|qps)/i,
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
