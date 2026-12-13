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
};
