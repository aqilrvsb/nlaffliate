/** English for sales — key = the exact Malay text passed to t(). */
export const EN_SALES: Record<string, string> = {
  // Shared column / KPI labels
  "Tarikh": "Date",
  "Kempen": "Campaign",
  "Produk": "Product",
  "Akaun TikTok": "TikTok account",
  "Akaun iklan": "Ad account",
  "Bajet": "Budget",
  "Bajet (kempen aktif)": "Budget (active campaigns)",
  "Sasaran ROI": "Target ROI",
  "Hari berdata": "Days with data",

  // Sales · LIVE / Product (per day)
  "Spend & GMV harian — {type} GMV Max (RM)": "Daily Spend & GMV — {type} GMV Max (RM)",
  "Sales · {type} — ikut hari": "Sales · {type} — by day",
  "Sumber: TikTok GMV Max report, peringkat kempen ({type}) per hari. ROI = Gross revenue ÷ Cost. Net cost (tolak kredit/kupon iklan) boleh lewat sehingga 11 jam — kosong (—) sehingga TikTok mengeluarkannya.":
    "Source: TikTok GMV Max report, campaign level ({type}) per day. ROI = Gross revenue ÷ Cost. Net cost (minus ad credits/coupons) can be up to 11 hours late — empty (—) until TikTok releases it.",
  "Angka Product tidak termasuk pesanan dari LIVE (definisi TikTok).":
    "Product figures exclude orders from LIVE (TikTok's definition).",

  // Sales · LIVE Campaign / Product Campaign
  "Cari kempen / akaun TikTok…": "Search campaign / TikTok account…",
  "Cari kempen…": "Search campaign…",
  "Cari kempen": "Search campaign",
  "Sales · {type} Campaign — ikut kempen & hari": "Sales · {type} Campaign — by campaign & day",
  "{a} baris teratas daripada {b} dipaparkan; jumlah dikira dari semua baris.": "Showing the top {a} of {b} rows; totals are counted from all rows.",
  "{a} teratas (ikut GMV Max) daripada {b} produk; jumlah dikira dari semua produk.": "Top {a} (by GMV Max) of {b} products; totals are counted from all products.",
  "Sumber: TikTok GMV Max report, peringkat kempen per hari — nama, status on/off, sasaran ROI (roas_bid) dan bajet (target_roi_budget / max_delivery_budget) ialah atribut kempen dari TikTok.":
    "Source: TikTok GMV Max report, campaign level per day — name, on/off status, ROI target (roas_bid) and budget (target_roi_budget / max_delivery_budget) are campaign attributes from TikTok.",

  // Product Card
  "Product Card — Spend & GMV harian (RM)": "Product Card — Daily Spend & GMV (RM)",
  "Product Card — ikut kempen, produk & hari": "Product Card — by campaign, product & day",
  "Sumber: TikTok GMV Max report peringkat kreatif — baris dengan item_id = -1 ialah Product Card (ditetapkan oleh TikTok). TikTok hanya memulangkan kreatif yang ada kos pada hari itu.":
    "Source: TikTok GMV Max report at creative level — rows with item_id = -1 are the Product Card (set by TikTok). TikTok only returns creatives that had cost on that day.",

  // TTAM
  "TTAM — Spend & Gross revenue (Shop) harian (RM)": "TTAM — Daily Spend & Gross revenue (Shop) (RM)",
  "TTAM — iklan bukan GMV Max, ikut akaun iklan & hari": "TTAM — non-GMV Max ads, by ad account & day",
  "Sumber: TikTok /report/integrated/get/ (BASIC, AUCTION_ADVERTISER) — metrik spend, total_onsite_shopping_value (Gross revenue Shop) dan onsite_shopping (Purchases Shop). Menurut dokumentasi TikTok, kempen GMV Max tidak termasuk dalam laporan ini (ia ada di tab Sales).":
    "Source: TikTok /report/integrated/get/ (BASIC, AUCTION_ADVERTISER) — metrics spend, total_onsite_shopping_value (Gross revenue Shop) and onsite_shopping (Purchases Shop). Per TikTok's documentation, GMV Max campaigns are not included in this report (they are in the Sales tab).",

  // Overall
  "Jumlah spend": "Total spend",
  "Jumlah GMV": "Total GMV",
  "Iklan — GMV Max + TTAM": "Ads — GMV Max + TTAM",
  "Pecahan GMV": "GMV split",
  "Overall — Spend & GMV harian (LIVE + Product + TTAM, RM)": "Overall — Daily Spend & GMV (LIVE + Product + TTAM, RM)",
  "Overall — ikut hari": "Overall — by day",
  "Overall iklan = LIVE GMV Max + Product GMV Max (kempen, per hari) + TTAM (laporan BASIC) dari TikTok Marketing API. GMV seluruh kedai (termasuk organik) di atas datang dari TikTok Shop Analytics apabila kedai disambung.":
    "Overall ads = LIVE GMV Max + Product GMV Max (campaigns, per day) + TTAM (BASIC report) from the TikTok Marketing API. Whole-shop GMV (incl. organic) above comes from TikTok Shop Analytics once the shop is connected.",
  // M5 GMV Max vs kedai
  "GMV Max vs kedai — ikut produk": "GMV Max vs shop — by product",
  "Dua sumber, dua cara kira. Baca sebelah-menyebelah — jangan dicampur.":
    "Two sources, two ways of counting. Read them side by side — never add them up.",
  "GMV Max (atribusi iklan)": "GMV Max (ad attribution)",
  "{n} produk · kempen Product": "{n} products · Product campaigns",
  "GMV kedai (Shop Analytics)": "Shop GMV (Shop Analytics)",
  "Produk yang sama · semua saluran": "Same products · all channels",
  "Kedai belum disambung": "Shop not connected",
  "ROI luar biasa — mungkin termasuk jualan organik/affiliate (atribusi 1 hari)":
    "Unusual ROI — may include organic/affiliate sales (1-day attribution)",
  "{n} kempen dengan ROI lebih 120% daripada sasaran (spend sekurang-kurangnya RM{m}). Semak GMV kedai sebelum naikkan bajet.":
    "{n} campaigns with ROI above 120% of target (spend at least RM{m}). Check shop GMV before raising the budget.",
  "sasaran {x} · {p}% daripada sasaran": "target {x} · {p}% of target",
  "Ikut produk — GMV Max dan GMV kedai": "By product — GMV Max and shop GMV",
  "GMV Max (iklan)": "GMV Max (ads)",
  "Jualan yang TikTok kaitkan dengan iklan Product GMV Max (gross revenue, atribusi).":
    "Sales TikTok credits to Product GMV Max ads (gross revenue, attribution).",
  "Semua jualan produk ini dalam Seller Center — iklan, LIVE, organik dan affiliate.":
    "Every sale of this product in Seller Center — ads, LIVE, organic and affiliate.",
  "Pesanan iklan": "Ad orders",
  "GMV Max lebih tinggi daripada GMV kedai — atribusi iklan mengira jualan secara berbeza.":
    "GMV Max is higher than shop GMV — ad attribution counts sales differently.",
  "GMV Max = jualan yang TikTok kaitkan dengan iklan Product GMV Max (atribusi, ikut harga sebelum diskaun). GMV kedai = semua jualan produk itu dalam Seller Center (iklan, LIVE, organik dan affiliate). Cara kira berbeza, jadi dua angka ini tidak boleh dicampur. Kempen LIVE tidak dipecahkan ikut produk.":
    "GMV Max = sales TikTok credits to Product GMV Max ads (attribution, at the pre-discount price). Shop GMV = every sale of that product in Seller Center (ads, LIVE, organic and affiliate). They are counted differently, so the two numbers must never be added together. LIVE campaigns are not split by product.",
  "Angka GMV Max berwarna jingga dengan ▲ = lebih tinggi daripada GMV kedai.": "An orange GMV Max figure with ▲ = higher than shop GMV.",
  "Data produk kedai sehingga {d} (TikTok kemas kini T+1).": "Shop product data up to {d} (TikTok updates T+1).",
  // M7 Growth Reinvestment radar
  "Had: USD 250 = {rm} (kadar tetap anda)": "Limit: USD 250 = {rm} (your fixed rate)",
  "Had: USD 250 ≈ {rm} (anggaran — tetapkan kadar USD di Profil untuk angka tepat)":
    "Limit: USD 250 ≈ {rm} (estimate — set a USD rate in Profile for an exact figure)",
  "Radar Growth Reinvestment": "Growth Reinvestment radar",
  "30 hari penuh lepas ({f} – {to}) · tidak ikut tarikh di atas": "Last 30 full days ({f} – {to}) · not tied to the dates above",
  "Berisiko auto-enrol pada 15hb ({d})": "At risk of auto-enrolment on the 15th ({d})",
  "Tidak berisiko": "Not at risk",
  "Belum dapat dinilai": "Cannot be assessed yet",
  "Purata GMV kedai sehari": "Average daily shop GMV",
  "Melebihi had": "Above the limit",
  "Bawah had": "Below the limit",
  "{n} hari data": "{n} days of data",
  "Kadar iklan": "Ad take rate",
  "Bawah 5%": "Below 5%",
  "5% atau lebih": "5% or more",
  "Akaun iklan GMV Max belum disambung": "GMV Max ad account not connected",
  "Spend GMV Max {s} ÷ GMV kedai {g} · had 5% (3% jika kategori utama elektronik)":
    "GMV Max spend {s} ÷ shop GMV {g} · limit 5% (3% if the main category is electronics)",
  "Perlu data kedai untuk dikira": "Needs shop data to compute",
  "Spend akaun iklan {c} tidak dikira (tiada kadar tukaran) — kadar iklan sebenar mungkin lebih tinggi.":
    "Spend of the {c} ad account is not counted (no exchange rate) — the real take rate may be higher.",
  "TikTok menghentikan sementara 2+ kempen GMV Max anda pada hari yang sama — kemungkinan kedai dimasukkan ke program.":
    "TikTok paused 2+ of your GMV Max campaigns on the same day — the shop may have been enrolled in the program.",
  "Cara keluar program (opt-out)": "How to leave the program (opt-out)",
  "Semak e-mel dan notifikasi Seller Center tentang \"Growth Reinvestment Program\".":
    "Check your email and Seller Center notifications about the \"Growth Reinvestment Program\".",
  "Hubungi Account Manager TikTok Shop anda, atau hantar tiket di Seller Center (Bantuan → Hubungi kami).":
    "Contact your TikTok Shop Account Manager, or submit a ticket in Seller Center (Help → Contact us).",
  "Minta keluar (opt-out) daripada program. TikTok mengambil masa sehingga 15 hari bekerja.":
    "Ask to opt out of the program. TikTok takes up to 15 business days.",
  "Selepas diluluskan, hidupkan semula kempen GMV Max anda di tab Kempen GMV Max.":
    "Once approved, turn your GMV Max campaigns back on in the GMV Max Campaigns tab.",
  "Peraturan TikTok Shop Malaysia (mulai 15 Sep 2026): kedai dengan purata GMV harian 30 hari melebihi USD 250 dan kadar iklan bawah 5% (3% elektronik) boleh dimasukkan secara automatik pada 15hb; 3–5% GMV dilaburkan semula ke kempen GMV Max automatik dan kempen GMV Max sedia ada dihentikan sementara. TikTok tiada API untuk status program, jadi radar ini hanya kemungkinan, dikira dari data kedai dan akaun iklan yang disambung.":
    "TikTok Shop Malaysia rules (from 15 Sep 2026): shops with a 30-day average daily GMV above USD 250 and an ad take rate below 5% (3% for electronics) can be enrolled automatically on the 15th; 3–5% of GMV is reinvested into an automatic GMV Max campaign and existing GMV Max campaigns are paused. TikTok has no API for program status, so this radar is only a possibility, computed from the connected shop and ad accounts.",
  "Belum dapat dinilai — tetapkan kadar {c} di Profil → Tukaran Mata Wang": "Cannot be assessed — set the {c} rate in Profile → Currency Conversion",
};
