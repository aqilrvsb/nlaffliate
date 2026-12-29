/** English for insight — key = the exact Malay text passed to t(). */
export const EN_INSIGHT: Record<string, string> = {
  // ── Shared column / chip labels
  "Akaun TikTok": "TikTok account",
  "Akaun iklan": "Ad account",
  "Tarikh": "Date",
  "Jam": "Hour",
  "Kempen": "Campaign",
  "Produk": "Product",
  "Kreatif": "Creative",
  "Jenis": "Type",
  "Video berbelanja": "Videos with spend",

  // ── Weekdays (heatmap)
  "Isnin": "Mon",
  "Selasa": "Tue",
  "Rabu": "Wed",
  "Khamis": "Thu",
  "Jumaat": "Fri",
  "Sabtu": "Sat",
  "Ahad": "Sun",

  // ── Tindakan Hari Ini
  "Tinggi": "High",
  "Sederhana": "Medium",
  "Peluang": "Opportunity",
  "Tiada tindakan diperlukan dalam julat ini menurut data TikTok.": "No actions needed in this range according to TikTok data.",
  "Cadangan:": "Recommendation:",
  "Peraturan (semua dari data TikTok): spend ≥ RM50 dengan GMV RM0 · ROI di bawah sasaran ROI TikTok (roas_bid) selepas spend ≥ RM100 · ROI ≥ 1.3× sasaran dengan ≥ 80% bajet harian digunakan · kreatif berstatus Authorization needed / Rejected / Not delivering / Unavailable. Dengan TikTok Shop disambung: Jurang iklan (LIVE masih berjalan selepas spend GMV Max berhenti) & LIVE organik laku (akaun tanpa kempen GMV Max LIVE, GMV kedai ≥ RM300 dalam julat).":
    "Rules (all from TikTok data): spend ≥ RM50 with GMV RM0 · ROI below the TikTok target ROI (roas_bid) after spend ≥ RM100 · ROI ≥ 1.3× target with ≥ 80% of the daily budget used · creatives with status Authorization needed / Rejected / Not delivering / Unavailable. With TikTok Shop connected: Ad gap (LIVE still running after GMV Max spend stopped) & Selling organic LIVE (accounts with no GMV Max LIVE campaign, shop GMV ≥ RM300 in the range).",
  "amaran Jurang iklan & LIVE organik laku": "ad gap & selling organic LIVE alerts",

  // ── Ranking Akaun LIVE
  "Bintang": "Star",
  "Atas sasaran": "On target",
  "Perlu coaching": "Needs coaching",
  "Sasaran ROI": "Target ROI",
  "GMV / jam": "GMV / hour",
  "Akaun LIVE": "LIVE accounts",
  "{a} Bintang · {b} atas sasaran · {c} perlu coaching": "Star: {a} · On target: {b} · Needs coaching: {c}",
  "Ranking akaun LIVE (klik tajuk lajur untuk susun)": "LIVE account ranking (click a column header to sort)",
  "Tiada LIVE GMV Max dalam julat tarikh ini.": "No GMV Max LIVEs in this date range.",
  "Sumber: room LIVE dari TikTok GMV Max (tempoh = live_duration). Sasaran = sasaran ROI TikTok akaun itu (jika tiada sasaran: 1).":
    "Source: LIVE rooms from TikTok GMV Max (duration = live_duration). Target = the account's TikTok target ROI (1 if it has none).",
  "= GMV dalam suku teratas dan ROAS ≥ sasaran.": "= GMV in the top quartile and ROAS ≥ target.",
  "= ROAS ≥ sasaran tetapi GMV bukan suku teratas.": "= ROAS ≥ target but GMV not in the top quartile.",
  "= ada spend dan ROAS < 0.7 × sasaran, atau ROAS < 1.": "= has spend and ROAS < 0.7 × target, or ROAS < 1.",

  // ── Masa Terbaik LIVE (heatmap)
  "Top 3 slot (ikut GMV)": "Top 3 slots (by GMV)",
  "Tiada data LIVE ikut jam dalam julat ini.": "No hourly LIVE data in this range.",
  "{n} hari berdata · {o} orders": "{n} day(s) with data · {o} orders",
  "Peta haba: hari × jam ({m})": "Heatmap: day × hour ({m})",
  "Rendah": "Low",
  "{n} hari": "{n} days",
  "Hala tetikus / tab ke petak untuk butiran.": "Hover over or tab to a cell for details.",
  "Sumber: TikTok GMV Max, kempen LIVE ikut jam (stat_time_hour), dijumlahkan mengikut hari-dalam-minggu × jam untuk julat yang dipilih (cadangan: 30 hari). Mod ROAS hanya mewarnakan petak dengan spend ≥ RM{min}.":
    "Source: TikTok GMV Max, LIVE campaigns by hour (stat_time_hour), summed by day of week × hour for the selected range (suggested: 30 days). ROAS mode only colors cells with spend ≥ RM{min}.",

  // ── Reporting Sheet (LIVE per jam)
  "Reporting Sheet — LIVE ikut jam & akaun": "Reporting Sheet — LIVE by hour & account",
  "Sumber: TikTok GMV Max, kempen LIVE ikut jam (stat_time_hour) — setiap kempen LIVE terikat pada satu akaun TikTok. Slot 20 minit ada di bahagian atas.":
    "Source: TikTok GMV Max, LIVE campaigns by hour (stat_time_hour) — each LIVE campaign is tied to one TikTok account. 20-minute slots are in the section above.",

  // ── Produk & Video Terbaik
  "Terbaik": "Best",
  "Lemah": "Weak",
  "Prestasi": "Performance",
  "Klik produk %": "Product CTR %",
  "GMV produk": "Product GMV",
  "Lemah (perlu semak)": "Weak (needs review)",
  "Tunjuk yang lemah sahaja": "Show weak only",
  "Produk terbaik (ikut GMV)": "Top products (by GMV)",
  "Laporan peringkat produk TikTok mengira spend sedikit kurang daripada laporan kempen (biasanya bawah 1%). Angka kempen ialah rujukan.": "TikTok's product-level report attributes slightly less spend than its campaign report (usually under 1%). The campaign figure is the reference.",
  "Video terbaik (ikut GMV)": "Top videos (by GMV)",
  "{a} teratas (ikut GMV) daripada {b}; jumlah dikira dari semua.": "Top {a} (by GMV) of {b}; totals are counted from all.",
  "{a} teratas (ikut spend) daripada {b} yang lemah; jumlah dikira dari semua.": "Top {a} (by spend) of {b} weak ones; totals are counted from all.",
  "Sumber: TikTok GMV Max peringkat produk (item_group_id, product_name) dan kreatif (item_id, title, tt_account_name, creative_delivery_status).":
    "Source: TikTok GMV Max at product level (item_group_id, product_name) and creative level (item_id, title, tt_account_name, creative_delivery_status).",
  "= 3 produk / 5 video teratas ikut GMV.": "= top 3 products / top 5 videos by GMV.",
  "= ROAS < 1 selepas spend ≥ RM50 (produk) atau ≥ RM30 (video). Product Card ada di tab sendiri.":
    "= ROAS < 1 after spend ≥ RM50 (product) or ≥ RM30 (video). Product Card has its own tab.",

  // ── Data Quality
  "Terakhir dilihat": "Last seen",
  "Liputan semakan status hari ini:": "Today's status check coverage:",
  "pasangan kempen × produk yang berbelanja dalam julat ini (semua pasangan yang berbelanja dalam 30 hari disemak sekali sehari, yang belum disemak hari ini didahulukan setiap jam).":
    "campaign × product pairs with spend in this range (every pair with spend in the last 30 days is checked once a day; pairs not yet checked today go first every hour).",
  "Status kreatif ikut produk": "Creative status by product",
  "Status kreatif ikut hari × produk (snapshot harian)": "Creative status by day × product (daily snapshot)",
  "Tiada snapshot status harian dalam julat ini — snapshot bermula {d}.": "No daily status snapshots in this range — snapshots start {d}.",
  "Tiada snapshot status harian dalam julat ini — snapshot pertama diambil pada kemas kini seterusnya.":
    "No daily status snapshots in this range — the first snapshot is taken at the next sync.",
  "Butiran kreatif": "Creative details",
  "Sumber: TikTok GMV Max peringkat kreatif — creative_delivery_status (label rasmi TikTok). API hanya beri status semasa, jadi kami rekod snapshot setiap hari (semakan terakhir {last}).":
    "Source: TikTok GMV Max at creative level — creative_delivery_status (TikTok's official labels). The API only gives the current status, so we record a snapshot every day (last check {last}).",
  "Kad & jadual produk = set kreatif yang sama dengan jadual ikut hari, pada status terkini dalam julat (julat 1 hari = sama dengan baris hari itu). Julat sebelum snapshot pertama: kreatif yang dilihat dalam julat, status semasa.":
    "Cards & product table = the same set of creatives as the by-day table, at their latest status in the range (a 1-day range = the same as that day's rows). Ranges before the first snapshot: creatives seen in the range, current status.",
  "Exploring / Explored / Outstanding / Performing: tidak disediakan oleh API TikTok.":
    "Exploring / Explored / Outstanding / Performing: not provided by the TikTok API.",

  // ── Creator Quantity — Beg Kuning (Yellow Basket)
  "Beg Kuning": "Yellow Basket",
  "Beg Kuning — post dibenarkan GMV Max (Post & Creator)": "Yellow Basket — GMV Max authorized posts (Post & Creator)",
  "Tiada snapshot Beg Kuning dalam julat ini — snapshot terkini {d}.": "No Yellow Basket snapshot in this range — latest snapshot {d}.",
  "Belum ada snapshot Beg Kuning — diambil sekali sehari semasa kemas kini untuk setiap akaun iklan × kedai yang dipilih.":
    "No Yellow Basket snapshot yet — taken once a day during sync for each selected ad account × shop.",
  "Gagal": "Failed",
  "Separa": "Partial",
  "Dilangkau": "Skipped",
  "Had halaman dicapai — sebahagian post sahaja": "Page limit reached — only some posts",
  "Kedai tidak layak GMV Max (store/list) — tiada permintaan dihantar": "Shop not eligible for GMV Max (store/list) — no request sent",
  "Jenis identiti": "Identity type",
  "Post berpautan": "Posts with links",
  "Ya": "Yes",
  "GMV (julat)": "GMV (range)",
  "Spend (julat)": "Spend (range)",
  "Mula dilihat": "First seen",
  "TikTok menolak permintaan post dibenarkan GMV Max pada {d}: {e}. Dicuba semula setiap 3 jam.":
    "TikTok rejected the GMV Max authorized posts request on {d}: {e}. Retrying every 3 hours.",
  "Snapshot {d} dilangkau — TikTok (store/list) menyatakan kedai yang dipilih tidak layak GMV Max, jadi tiada post diminta.":
    "Snapshot {d} skipped — TikTok (store/list) says the selected shop is not eligible for GMV Max, so no posts were requested.",
  "Snapshot {d} separa — TikTok menolak sebahagian permintaan: {e}.": "Snapshot {d} partial — TikTok rejected part of the request: {e}.",
  "Snapshot {d} separa — had halaman dicapai, sebahagian post sahaja.": "Snapshot {d} partial — page limit reached, only some posts.",
  "Snapshot {d} · perbandingan dengan {p}": "Snapshot {d} · compared with {p}",
  "Snapshot {d}": "Snapshot {d}",
  "Beg Kuning — ikut hari": "Yellow Basket — by day",
  "Creator post dibenarkan (snapshot terkini)": "Creators with authorized posts (latest snapshot)",
  "Sumber: TikTok GMV Max — /gmv_max/identity/get/ (identiti dengan product_gmv_max_available) dan /gmv_max/video/get/ (need_auth_code_video + identity_list), sekali sehari setiap akaun iklan × kedai, unik ikut item_id. Total authorized posts = bilangan post; Posts with links = post yang ada spu_id_list; Total creators = akaun TikTok berbeza; Creators with mass authorization = creator yang kreatifnya berjenis AFFILIATE (tt_account_authorization_type). Gross revenue = GMV video GMV Max hari itu. Kiraan unik merentas semua akaun iklan × kedai (post hadir pada hari itu = dilihat sebelum/pada hari itu dan masih ada pada snapshot seterusnya).":
    "Source: TikTok GMV Max — /gmv_max/identity/get/ (identities with product_gmv_max_available) and /gmv_max/video/get/ (need_auth_code_video + identity_list), once a day per ad account × shop, unique by item_id. Total authorized posts = number of posts; Posts with links = posts that have an spu_id_list; Total creators = distinct TikTok accounts; Creators with mass authorization = creators whose creatives are of type AFFILIATE (tt_account_authorization_type). Gross revenue = that day's GMV Max video GMV. Counts are unique across all ad accounts × shops (a post present on a day = seen on or before that day and still there in the next snapshot).",
  // Identity / authorization types (AUTH_LABEL)
  "Akaun rasmi TikTok Shop": "TikTok Shop official account",
  "Kod video": "Video code",

  // ── Creator Quantity
  "Creator aktif": "Active creators",
  "Akaun rasmi": "Official accounts",
  "Lain-lain": "Others",
  "(belum diketahui)": "(not known yet)",
  "Jenis kebenaran": "Authorization type",
  "Hari aktif": "Active days",
  "Creator Quantity — video yang berbelanja": "Creator Quantity — videos with spend",
  "Creator (julat)": "Creators (range)",
  "GMV dari video": "GMV from videos",
  "Creator Quantity — ikut hari": "Creator Quantity — by day",
  "Creator — ikut GMV": "Creators — by GMV",
  "Sumber: TikTok GMV Max peringkat kreatif — video yang ada spend (item_id) dipadankan dengan tt_account_name & tt_account_authorization_type kreatif itu. Butiran creator dikemas kini setiap ~2.5 jam untuk produk yang aktif; {n} video-hari belum ada butiran creator. Product Card tidak dikira.":
    "Source: TikTok GMV Max at creative level — videos with spend (item_id) are matched to that creative's tt_account_name & tt_account_authorization_type. Creator details are updated every ~2.5 h for active products; {n} video-days don't have creator details yet. Product Cards are not counted.",
  "Sumber: TikTok GMV Max peringkat kreatif — video yang ada spend (item_id) dipadankan dengan tt_account_name & tt_account_authorization_type kreatif itu. Butiran creator dikemas kini setiap ~2.5 jam untuk produk yang aktif. Product Card tidak dikira.":
    "Source: TikTok GMV Max at creative level — videos with spend (item_id) are matched to that creative's tt_account_name & tt_account_authorization_type. Creator details are updated every ~2.5 h for active products. Product Cards are not counted.",

  // ── Unknown
  "LIVE terakhir": "Last LIVE",
  "Akaun tanpa padanan": "Unmatched accounts",
  "Akaun LIVE dari TikTok yang tiada padanan affiliate": "TikTok LIVE accounts with no affiliate match",
  "Semua akaun LIVE dalam julat ini sepadan dengan affiliate.": "All LIVE accounts in this range match an affiliate.",
  "Baca sahaja. Akaun & angka dari TikTok GMV Max; \"tiada padanan\" bermaksud nama akaun TikTok itu tidak sama dengan mana-mana pautan TikTok affiliate dalam sistem (label sahaja, tidak mengubah sebarang angka).":
    "Read only. Accounts & numbers come from TikTok GMV Max; \"no match\" means that TikTok account name doesn't match any affiliate TikTok link in the system (a label only, it doesn't change any numbers).",
  // Affiliate tab
  "Affiliate": "Affiliate",
  "NAMA AKAUN": "Account Name",
  "TOTAL DURATION": "Total Duration",
  "TOTAL GMV (LIVE)": "Total GMV (LIVE)",
  "SALES BEG KUNING": "Yellow-Basket Sales",
  "TOTAL ORDER": "Total Orders",
  "VIEWER": "Viewers",
  "BIL CONTENT": "No. of Content",
  "TOTAL SALES": "Total Sales",
  "TOTAL SPEND": "Total Spend",
  "ROI (%)": "ROI (%)",
  "TOTAL": "TOTAL",
  "Total Sales": "Total Sales",
  "Beg Kuning & Content: data TikTok T+1 (sehingga {d}).": "Yellow Basket & Content: TikTok T+1 data (up to {d}).",
  "Format WhatsApp disalin.": "WhatsApp format copied.",
  "Tidak dapat menyalin — benarkan akses papan keratan.": "Couldn't copy — allow clipboard access.",
  "Export CSV": "Export CSV",
  "Salin format WhatsApp": "Copy WhatsApp format",
  "{n} dipilih": "{n} selected",
  "Tetapkan nama": "Set name",
  "Sales, Order, Viewer & Content dari TikTok Shop (Seller Center). TOTAL SPEND dari GMV Max: spend LIVE yang dipadankan (sama seperti Report LIVE) + spend video kempen produk bagi akaun itu (mata wang lain ditukar ikut kadar Profile). ROI (%) = TOTAL SPEND ÷ TOTAL SALES × 100.":
    "Sales, Orders, Viewers & Content come from TikTok Shop (Seller Center). TOTAL SPEND comes from GMV Max: matched LIVE spend (same as Report LIVE) + that account's product-campaign video spend (other currencies converted at the Profile rate). ROI (%) = TOTAL SPEND ÷ TOTAL SALES × 100.",
  "Spend video {rm} tidak dapat dipadankan dengan mana-mana akaun (tidak dikira dalam baris).": "Video spend of {rm} could not be tied to any account (not counted in the rows).",
  "LIVE (Tempoh, GMV LIVE, Viewer) hampir masa nyata; LIVE hari ini dikemas kini setiap ~10 minit.": "LIVE (Duration, LIVE GMV, Viewers) is near real time; today's LIVEs update every ~10 minutes.",
  "Beg Kuning, Order video & Bil Content ialah data TikTok T+1 (sehingga {d}).": "Yellow Basket, video orders & No. of Content are TikTok T+1 data (up to {d}).",
  "TOTAL ORDER = pesanan SKU LIVE + video. VIEWER = LIVE views GMV Max bila LIVE itu beriklan, jika tidak views Seller Center (sama seperti Report LIVE). Bil Content = video yang dipos dalam julat ini.": "Total Orders = LIVE + video SKU orders. Viewers = GMV Max LIVE views when the LIVE had ads, otherwise Seller Center views (same as the LIVE Report). No. of Content = videos posted in this range.",
  "Akaun Affiliate": "Affiliate Accounts",
  "Tiada padanan.": "No matches.",
  "Pilih semua": "Select all",
  "Kosongkan": "Clear",
  "Buang": "Remove",
  "GMV LIVE": "LIVE GMV",
  "Tiada LIVE atau video dalam julat ini.": "No LIVEs or videos in this range.",
  "{n} akaun tiada aktiviti dalam julat ini.": "{n} accounts had no activity in this range.",
  "Satu baris bagi setiap akaun TikTok (@username) dalam data kedai untuk julat ini.": "One row per TikTok account (@username) in the shop data for this range.",
  "Cari @akaun atau nama": "Search @account or name",
  "report setiap akaun TikTok (LIVE + video Beg Kuning)": "a report per TikTok account (LIVE + Yellow-Basket videos)",
  "Sumber: TikTok GMV Max, kempen LIVE ikut jam (stat_time_hour) — setiap kempen LIVE terikat pada satu akaun TikTok. Slot 10–30 minit ada di bahagian atas.": "Source: TikTok GMV Max, LIVE campaigns by hour (stat_time_hour) — each LIVE campaign is tied to one TikTok account. The 10–30 minute slots are at the top.",
  "{h} JAM {m} MIN": "{h} HR {m} MIN",
  "{h} JAM": "{h} HR",
  "{m} MIN": "{m} MIN",
  "Reporting Sheet LIVE": "LIVE Reporting Sheet",
  "Livehost / akaun": "Livehost / account",
  "Semua akaun ({n})": "All accounts ({n})",
  "Setiap": "Every",
  "Angka": "Figures",
  "Terkumpul": "Cumulative",
  "Dalam slot": "Within slot",
  "JUMLAH": "TOTAL",
  "SETAKAT INI": "SO FAR",
  "Puncak {n}": "Peak {n}",
  "Seller Center: {v}": "Seller Center: {v}",
  "Tunjuk lagi ({n} LIVE)": "Show more ({n} LIVEs)",
  "Tiada LIVE pada {d}.": "No LIVE on {d}.",
  "Jumlah Viewer Boost tidak dapat dibaca dari TikTok sekarang — tekan Muat semula sebentar lagi.": "Viewer Boost totals can't be read from TikTok right now — press Refresh in a moment.",
  "{n} LIVE pada {d}, tetapi tiada satu pun ada iklan GMV Max atau data seminit dari TikTok.": "{n} LIVEs on {d}, but none has GMV Max ads or per-minute data from TikTok.",
  "{n} LIVE lain pada hari ini tidak disenaraikan: tiada iklan GMV Max dan tiada data seminit dari TikTok.": "{n} other LIVEs on this day are not listed: no GMV Max ads and no per-minute data from TikTok.",
  "C.Viewers = bilangan penonton sebenar pada minit itu, bukan purata (Seller Center); baris Jumlah = puncak. TikTok hanya beri selepas LIVE tamat, dan hanya untuk akaun rasmi / marketing kedai — LIVE affiliate dan LIVE yang sedang berjalan papar —.": "C.Viewers = the actual number of viewers at that minute, not an average (Seller Center); the Total row = the peak. TikTok gives it only after the LIVE ends, and only for the shop's official / marketing accounts — affiliate LIVEs and LIVEs still on air show —.",
  "G.Revenue, Cost & ROI = GMV Max LIVE, direkod setiap beberapa minit semasa LIVE (data TikTok lewat ~30 minit; baris terakhir guna angka muktamad). LIVE tanpa rekod itu: G.Revenue dari Seller Center dan Cost hanya pada baris Jumlah. Rekod disimpan 35 hari, bermula 27-12-2026.": "G.Revenue, Cost & ROI = LIVE GMV Max, recorded every few minutes during the LIVE (TikTok data lags ~30 minutes; the last row uses the final figures). LIVEs without those records: G.Revenue comes from Seller Center and Cost shows only on the Total row. Records are kept 35 days, starting 27-12-2026.",
  "V.Boost = bajet Viewer Boost, C.V.Boost = kosnya (sudah termasuk dalam Cost). Pecahan ikut slot direkod mulai 29-12-2026; LIVE sebelum itu papar jumlah sahaja. D.Time = tempoh LIVE pada saat itu.": "V.Boost = Viewer Boost budget, C.V.Boost = its cost (already included in Cost). The per-slot breakdown is recorded from 29-12-2026; earlier LIVEs show the total only. D.Time = how long the LIVE had been running at that moment.",
  "Penonton sebenar pada minit itu": "Actual viewers at that minute",
  "ROI sasaran kempen GMV Max LIVE": "Target ROI of the LIVE GMV Max campaign",
  "Jualan kasar GMV Max LIVE": "LIVE GMV Max gross revenue",
  "Belanja GMV Max LIVE, termasuk Viewer Boost": "LIVE GMV Max spend, including Viewer Boost",
  "G.Revenue ÷ Cost": "G.Revenue ÷ Cost",
  "Bajet Viewer Boost": "Viewer Boost budget",
  "Kos Viewer Boost": "Viewer Boost cost",
  "Tempoh LIVE pada saat itu": "How long the LIVE had been running at that moment",
};
