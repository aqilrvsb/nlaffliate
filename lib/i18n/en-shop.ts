/** English for shop — key = the exact Malay text passed to t(). */
export const EN_SHOP: Record<string, string> = {
  // ── Common words / labels
  "DEMO": "SAMPLE DATA",
  "Memuatkan": "Loading",
  "Memuatkan…": "Loading…",
  "Memuatkan data TikTok Shop…": "Loading TikTok Shop data…",
  "Semalam": "Yesterday",
  "7 hari": "7 days",
  "Jumlah": "Total",
  "Tarikh": "Date",
  "Sambung": "Connect",
  "Sambungan": "Connections",
  "Pergi ke Sambungan": "Go to Connections",
  "masa nyata": "real time",
  "dikemas kini": "updated",
  "data sehingga": "data up to",
  "Semua": "All",
  "Semua akaun": "All accounts",
  "Iklan": "Ads",
  "Organik": "Organic",
  "Organik (beg kuning)": "Organic (Yellow Basket)",
  "Diiklankan": "Promoted",
  "Sumber": "Source",
  "Akaun": "Account",
  "Akaun {acc}": "{acc} account",
  "Jenis": "Type",
  "Produk": "Product",
  "Klik": "Clicks",
  "Klik→pesanan": "Click→order",
  "Klik produk": "Product clicks",
  "Komen": "Comments",
  "Share": "Shares",
  "Likes (dalam tempoh)": "Likes (in range)",
  "Komen (dalam tempoh)": "Comments (in range)",
  "Share (dalam tempoh)": "Shares (in range)",
  "Dikira dalam julat tarikh dipilih sahaja — bukan jumlah sepanjang hayat video di TikTok.":
    "Counted within the selected date range only — not the video's lifetime total on TikTok.",
  "Likes, Komen & Share (dalam tempoh) = dikira dalam julat tarikh dipilih sahaja, bukan jumlah sepanjang hayat video di TikTok.":
    "Likes, Comments & Shares (in range) = counted within the selected date range only, not the video's lifetime total on TikTok.",
  "Dipos": "Posted",
  "Pesanan": "Orders",
  "Pesanan SKU": "SKU orders",
  "Item terjual": "Items sold",
  "Pelanggan": "Customers",
  "Pelawat": "Visitors",
  "Penonton": "Viewers",
  "{n} item": "{n} items",
  "{n} pelawat": "{n} visitors",
  "{n} video": "{n} videos",

  // ── Account types (ACC / accLabel)
  "Rasmi": "Official",

  // ── GMV / spend labels
  "GMV kedai": "Shop GMV",
  "GMV iklan": "Ad GMV",
  "Spend iklan": "Ad spend",
  "Spend GMV Max": "GMV Max spend",
  "Spend GMV Max LIVE": "GMV Max LIVE spend",
  "Spend iklan LIVE": "LIVE ad spend",
  "ROAS gabungan": "Blended ROAS",
  "ROAS iklan": "Ad ROAS",
  "Organik (anggaran)": "Organic (est.)",
  "GMV organik (anggaran)": "Organic GMV (est.)",
  "GMV dari iklan": "GMV from ads",
  "GMV kedai ÷ spend": "Shop GMV ÷ spend",
  "Spend ÷ GMV kedai": "Spend ÷ shop GMV",
  "{p} daripada GMV kedai": "{p} of shop GMV",
  "creator {c} · kedai {k}": "creator {c} · shop {k}",
  "Kad produk": "Product card",
  "Lain-lain": "Others",

  // ── "what" phrases (ShopHint / ShopFrame / ShopBaseHint — also passed from other tabs)
  "data organik": "organic data",
  "GMV seluruh kedai (termasuk organik) & ROAS gabungan": "whole-shop GMV (including organic) & blended ROAS",
  "GMV kad produk organik": "organic product card GMV",
  "jumlah LIVE seluruh kedai hari ini (termasuk LIVE organik)": "today's whole-shop LIVE total (including organic LIVEs)",
  "GMV seluruh kedai ikut jam (termasuk organik)": "whole-shop GMV by hour (including organic)",
  "ranking creator seluruh kedai (LIVE + video, organik + iklan)": "the whole-shop creator ranking (LIVE + video, organic + ads)",
  "Reporting Sheet 20 minit (LIVE rasmi & marketing)": "the 20-minute Reporting Sheet (official & marketing LIVEs)",
  "produk & video seluruh kedai (organik + affiliate)": "whole-shop products & videos (organic + affiliate)",
  "bahagian LIVE organik vs iklan": "the organic vs ad share of LIVE",
  "setiap LIVE (rasmi, marketing & affiliate) dengan tanda Iklan / Organik": "every LIVE (official, marketing & affiliate) tagged Ads / Organic",
  "prestasi setiap produk (organik + iklan)": "performance of every product (organic + ads)",
  "prestasi setiap video (organik + iklan, termasuk affiliate)": "performance of every video (organic + ads, including affiliate)",
  "amaran Jurang iklan & LIVE organik laku": "ad gap & selling organic LIVE alerts",

  // ── T+1 pending / hints
  "Data harian TikTok Shop dikemas kini esok (T+1) — pilih Semalam atau 7 hari.": "TikTok Shop daily data updates tomorrow (T+1) — select Yesterday or 7 days.",
  "Data harian TikTok Shop untuk julat ini belum siap (T+1) — data terkini sehingga {d}. Pilih 7 hari.": "TikTok Shop daily data for this range isn't ready yet (T+1) — latest data up to {d}. Select 7 days.",
  "TikTok Shop disambung tetapi tiada kedai dipilih — pilih kedai di tab Sambungan untuk {what}.": "TikTok Shop is connected but no shop is selected — select a shop on the Connections tab for {what}.",
  "TikTok Shop: menunggu konfigurasi app — {what} akan muncul di sini secara automatik selepas kedai disambung.": "TikTok Shop: waiting for the app setup — {what} will appear here automatically once the shop is connected.",
  "Sambung TikTok Shop untuk {what}.": "Connect TikTok Shop for {what}.",
  "Pilih kedai": "Select a shop",
  "TikTok Shop belum disambung": "TikTok Shop not connected yet",
  "Menunggu konfigurasi app TikTok Shop — {what} akan muncul di sini secara automatik selepas kedai disambung.": "Waiting for the TikTok Shop app setup — {what} will appear here automatically once the shop is connected.",
  "Pilih kedai TikTok Shop anda di tab Sambungan.": "Select your shop on the Connections tab.",
  "Sambung TikTok Shop (Seller Center) untuk {what}. Hanya analitik dibaca — tiada data pembeli.": "Connect TikTok Shop (Seller Center) for {what}. Only analytics are read — no buyer data.",
  "Data kedai bermula {d}.": "Shop data starts {d}.",
  "Termasuk jualan organik & affiliate (TikTok Shop):": "Includes organic & affiliate sales (TikTok Shop):",
  "Produk Kedai": "Shop Products",
  "Video Kedai": "Shop Videos",

  // ── Shop stamp (header strip)
  "kemas kini terakhir ada ralat": "last sync had errors",
  "data {list} gagal dikemas kini (lihat Sambungan)": "{list} data failed to sync (see Connections)",
  "Sila sambung semula TikTok Shop": "Please reconnect TikTok Shop",
  "Data di bawah ialah data terakhir yang dikemas kini; sambung semula di tab Sambungan.": "The data below is the last data synced; reconnect on the Connections tab.",
  "Sedang tarik sejarah data kedai… (90 hari terakhir, 7 hari setiap ~10 minit)": "Pulling shop data history… (last 90 days, 7 days every ~10 min)",
  "Analitik kedai TikTok ialah T+1 — hari selepas {d} belum tersedia.": "TikTok shop analytics are T+1 — days after {d} aren't available yet.",

  // ── Failed sync parts (LABEL_MS)
  "prestasi kedai harian": "daily shop performance",
  "produk": "product",
  "GMV ikut jam": "hourly GMV",
  "LIVE hari ini": "today's LIVE",
  "LIVE ikut minit": "per-minute LIVE",
  "LIVE rasmi": "official LIVE",
  "LIVE marketing": "marketing LIVE",
  "LIVE affiliate": "affiliate LIVE",

  // ── Reconnect reasons (REAUTH_SHORT / REAUTH_FULL)
  "aplikasi TikTok Shop NL Affiliate Army telah dikemas kini.": "the NL Affiliate Army TikTok Shop app has been updated.",
  "TikTok menolak token semasa dibaharu.": "TikTok rejected the token during renewal.",
  "kebenaran ditarik balik oleh penjual.": "the seller revoked the authorization.",
  "kebenaran telah tamat.": "the authorization has expired.",
  "Sambungan TikTok Shop kini menggunakan aplikasi rasmi baharu \"NL Affiliate Army\" (TikTok Shop Partner Center, kategori Marketing › Analytics & Reporting). Kebenaran lama diberi kepada aplikasi sebelum ini dan tidak boleh digunakan lagi — klik Sambung semula dan luluskan kebenaran sekali lagi di Seller Center. Kebenaran yang diminta sama: maklumat kedai + TikTok Shop Analytics sahaja.":
    "The TikTok Shop connection now uses the new official \"NL Affiliate Army\" app (TikTok Shop Partner Center, category Marketing › Analytics & Reporting). The old authorization was granted to the previous app and can no longer be used — click Reconnect and approve the authorization again in Seller Center. The permissions requested are the same: shop information + TikTok Shop Analytics only.",
  "TikTok menolak token sambungan ini semasa cuba membaharuinya, jadi kemas kini dihentikan. Sambung semula dan luluskan kebenaran sekali lagi di Seller Center.":
    "TikTok rejected this connection's token while trying to renew it, so syncing has stopped. Reconnect and approve the authorization again in Seller Center.",
  "Penjual telah menarik balik kebenaran aplikasi di Seller Center. Sambung semula untuk meneruskan kemas kini.": "The seller revoked the app's authorization in Seller Center. Reconnect to resume syncing.",
  "Tempoh kebenaran TikTok Shop telah tamat. Sambung semula untuk meneruskan kemas kini.": "The TikTok Shop authorization has expired. Reconnect to resume syncing.",

  // ── Connect errors (SHOP_ERR, ?shop_err=)
  "Kebenaran TikTok Shop dibatalkan. Jika app masih menunggu kelulusan TikTok, kedai sebenar belum boleh disambung.": "TikTok Shop authorization was cancelled. If the app is still awaiting TikTok approval, real shops can't be connected yet.",
  "Pautan sambungan TikTok Shop tamat tempoh atau tidak sah. Sila cuba lagi.": "The TikTok Shop connection link has expired or is invalid. Please try again.",
  "Sesi log masuk tidak sepadan. Log masuk sebagai brand ini dan cuba lagi.": "The login session does not match. Log in as this brand and try again.",
  "App TikTok Shop belum dikonfigurasi di server.": "The TikTok Shop app isn't configured on the server yet.",
  "TikTok Shop menolak kod kebenaran. Sila cuba sambung semula.": "TikTok Shop rejected the authorization code. Please try reconnecting.",
  "Tidak dapat membaca senarai kedai yang dibenarkan. Sila cuba lagi.": "Couldn't read the list of authorized shops. Please try again.",
  "Akaun ini tidak membenarkan sebarang kedai kepada app.": "This account didn't authorize any shop for the app.",
  "Sambungan TikTok Shop gagal.": "TikTok Shop connection failed.",
  "(kod TikTok {c})": "(TikTok code {c})",

  // ── Connections card (ShopConnectCard)
  "TikTok Shop disambung — sejarah 90 hari sedang ditarik.": "TikTok Shop connected — pulling 90 days of history.",
  "Sambung kedai TikTok Shop anda untuk data": "Connect your TikTok Shop for",
  "organik": "organic",
  ": setiap LIVE (rasmi, marketing, affiliate — beg kuning), video, kad produk & GMV seluruh kedai.": " data: every LIVE (official, marketing, affiliate — Yellow Basket), videos, product cards & whole-shop GMV.",
  "Hanya": "Only",
  "analitik": "analytics",
  "dibaca — tiada pesanan, kewangan atau data pembeli.": "are read — no orders, finances or buyer data.",
  "Menunggu konfigurasi app TikTok Shop — sambungan akan dibuka sebaik siap.": "Waiting for the TikTok Shop app setup — connecting opens as soon as it is ready.",
  "Menunggu konfigurasi app TikTok Shop": "Waiting for the TikTok Shop app setup",
  "Sambung TikTok Shop": "Connect TikTok Shop",
  "Sambung TikTok Shop (MOD DEMO)": "Connect TikTok Shop (SAMPLE DATA)",
  "App TikTok Shop belum dikonfigurasi — butang ini menyambung kedai DEMO dengan data contoh.": "The TikTok Shop app isn't configured yet — this button connects a sample shop with example data.",
  "Log masuk Seller Center sebagai pemilik kedai (atau pengguna dengan akses kebenaran app).": "Log in to Seller Center as the shop owner (or a user with app authorization access).",
  "Kebenaran yang diminta: maklumat kedai yang dibenarkan + TikTok Shop Analytics sahaja.": "Permissions requested: authorized shop information + TikTok Shop Analytics only.",
  "Perlu sambung semula": "Needs reconnecting",
  "Bersambung": "Connected",
  "Kemas kini ada ralat": "Sync has errors",
  "Sebahagian data gagal": "Some data failed",
  "Sedang tarik sejarah…": "Pulling history…",
  "Kedai": "Shop",
  "Penjual": "Seller",
  "Dikemas kini pada": "Last updated",
  "Data sehingga (T+1)": "Data up to (T+1)",
  "Data bermula": "Data starts",
  "Kebenaran tamat": "Authorization expires",
  "Jawapan TikTok:": "TikTok's response:",
  "Selepas disambung semula, sejarah 90 hari ditarik semula secara automatik.": "After reconnecting, the 90-day history is pulled again automatically.",
  "Sambung semula TikTok Shop": "Reconnect TikTok Shop",
  "Data lain berjaya dikemas kini; yang gagal:": "Other data synced successfully; failed:",
  "Pilih kedai yang mahu dipaparkan di bawah untuk mula kemas kini.": "Select the shop to show below to start syncing.",
  "Kedai dibenarkan ({n}) — pilih satu:": "Authorized shops ({n}) — select one:",
  "Memuatkan kedai…": "Loading shops…",
  "Sedang mengemas kini data TikTok Shop… {n}s": "Syncing with TikTok Shop… {n}s",
  "Menyemak kebenaran & token…": "Checking authorization & token…",
  "Menarik LIVE hari ini & GMV kedai ikut jam…": "Pulling today's LIVEs & hourly shop GMV…",
  "Menarik senarai harian LIVE, produk & video (T+1)…": "Pulling the daily LIVE, product & video lists (T+1)…",
  "Boleh ambil masa sehingga 45 saat.": "It can take up to 45 seconds.",
  "Refreshing…": "Refreshing…",
  "Sambung kedai sebenar": "Connect real shop",
  "Sambung semula": "Reconnect",
  "Putuskan": "Disconnect",
  "Kemas kini automatik setiap ~10 minit: jumlah LIVE hari ini (masa nyata) setiap kali; senarai harian (T+1) setiap 3 jam; sambungan pertama menarik sejarah 90 hari (ikut jam & seminit: 7 hari terakhir — had TikTok; selepas itu disimpan setiap hari). Token dibaharu automatik sebelum tamat (7 hari).":
    "Automatic sync every ~10 min: today's LIVE total (real time) every time; daily lists (T+1) every 3 hours; the first connection pulls 90 days of history (hourly & per-minute: last 7 days — TikTok's limit; stored every day after that). The token renews automatically before it expires (7 days).",
  "Data dari TikTok Shop Analytics —": "Data from TikTok Shop Analytics —",
  "GMV, LIVE, video, produk;": "GMV, LIVE, videos, products;",
  "tiada maklumat pembeli disimpan.": "no buyer information is stored.",
  // dialogs / toasts
  "Gagal.": "Failed.",
  "Ralat.": "Error.",
  "Tidak berjaya": "Not successful",
  "Kedai DEMO disambung": "Sample-data shop connected",
  "Kemas kini selesai": "Sync complete",
  "Kemas kini gagal.": "Sync failed.",
  "Kemas kini gagal": "Sync failed",
  "Putuskan TikTok Shop?": "Disconnect TikTok Shop?",
  "Token akan dipadam dan SEMUA data TikTok Shop yang disimpan untuk brand ini akan dipadam. Tindakan ini tidak boleh dibatalkan.": "The token will be deleted and ALL TikTok Shop data synced for this brand will be deleted. This action can't be undone.",
  "Putuskan & padam": "Disconnect & delete",
  "TikTok Shop diputuskan, data dipadam": "TikTok Shop disconnected, data deleted",
  "Kedai dipilih — sejarah 90 hari ditarik semula": "Shop selected — pulling the 90-day history again",

  // ── Overall (whole shop, organic + ads)
  "Seluruh kedai — organik + iklan (TikTok Shop)": "Whole shop — organic + ads (TikTok Shop)",
  "GMV kedai ikut sumber — harian (RM)": "Shop GMV by source — daily (RM)",
  "GMV kedai ikut sumber, harian": "Shop GMV by source, daily",
  "Seluruh kedai — ikut hari": "Whole shop — by day",
  "Tiada data kedai dalam julat ini (analitik TikTok Shop ialah T+1).": "No shop data in this range (TikTok Shop analytics are T+1).",
  "GMV kedai, pecahan LIVE / Video / Kad produk dan pesanan dari TikTok Shop Analytics (Get Shop Performance). Spend & GMV iklan = GMV Max (LIVE + Product) + TTAM pada hari yang sama. Organik (anggaran) = GMV kedai − GMV iklan (minimum 0) — atribusi TikTok Shop dan iklan berbeza, jadi ia anggaran. Dikira hanya untuk hari yang ada data kedai.":
    "Shop GMV, the LIVE / Video / Product card split and orders come from TikTok Shop Analytics (Get Shop Performance). Ad spend & GMV = GMV Max (LIVE + Product) + TTAM on the same day. Organic (est.) = shop GMV − ad GMV (minimum 0) — TikTok Shop and ad attribution differ, so it is an estimate. Counted only for days with shop data.",

  // ── Product card comparison
  "Kad produk — seluruh kedai (organik + iklan)": "Product card — whole shop (organic + ads)",
  "GMV kad produk (kedai)": "Product card GMV (shop)",
  "Kad kedai": "Shop card",
  "Kad affiliate": "Affiliate card",
  "Spend iklan kad": "Card ad spend",
  "GMV iklan kad": "Card ad GMV",
  "GMV kad (kedai)": "Card GMV (shop)",
  "GMV kad dari iklan": "Card GMV from ads",
  "{p} daripada kad": "{p} of card GMV",
  "Tiada data kedai dalam julat ini (T+1).": "No shop data in this range (T+1).",
  "GMV kad produk kedai (product_card_attributed_gmv) dari TikTok Shop Analytics; iklan kad = kreatif \"product card\" GMV Max (item -1). Organik = kedai − iklan, minimum 0 (anggaran).":
    "Shop product card GMV (product_card_attributed_gmv) from TikTok Shop Analytics; card ads = GMV Max \"product card\" creatives (item -1). Organic = shop − ads, minimum 0 (estimate).",

  // ── Today's real-time cards
  "Semua LIVE kedai hari ini (termasuk organik)": "All shop LIVEs today (including organic)",
  "TikTok Shop Analytics (overview hari ini, semua akaun)": "TikTok Shop Analytics (today's overview, all accounts)",
  "TikTok tidak memberi jumlah views dalam data masa nyata hari ini.":
    "TikTok doesn't return a views total in today's real-time data.",
  "LIVE hari ini disenaraikan dalam ~10 minit di LIVE → LIVE Organik & Iklan; angkanya sementara sehingga esok.":
    "Today's LIVEs are listed within ~10 minutes under LIVE → Organic & Ad LIVEs; the numbers are provisional until the next day.",
  "Tiada LIVE kedai dalam julat ini (LIVE hari ini disenaraikan dalam ~10 minit).":
    "No shop LIVEs in this range (today's LIVEs are listed within ~10 minutes).",
  // GMV Max not connected / not synced: no Organik vs Iklan split (lib/shopJoin adsReady).
  "Sambung GMV Max": "Connect GMV Max",
  "Iklan belum disambung": "Ads not connected",
  "GMV kedai {g} · {n} item": "Shop GMV {g} · {n} items",
  "GMV kedai {g}": "Shop GMV {g}",
  "Belum ada bacaan hari ini — dikemas kini setiap ~10 minit.": "No reading yet today — updated every ~10 min.",
  "Seluruh kedai hari ini (semua sumber)": "Whole shop today (all sources)",
  "GMV kedai hari ini ikut jam": "Shop GMV today by hour",
  "GMV kedai ikut jam — hala tetikus / tab ke bar untuk butiran.": "Shop GMV by hour — hover or tab to a bar for details.",
  "TikTok Shop Analytics (prestasi kedai ikut jam) · data sehingga {time} (waktu Malaysia).": "TikTok Shop Analytics (shop performance by hour) · data up to {time} (Malaysia time).",
  "Pecahan LIVE / Video / Kad produk, produk & video muncul esok (T+1).": "The LIVE / Video / Product card split, products & videos appear tomorrow (T+1).",
  "Belum ada data hari ini daripada TikTok — data ikut jam terkini: {s}.": "No data for today from TikTok yet — latest hourly data: {s}.",

  // ── Whole shop by hour (Best LIVE Times)
  "Seluruh kedai ikut jam — GMV kedai vs spend GMV Max LIVE": "Whole shop by hour — shop GMV vs GMV Max LIVE spend",
  "Belum ada data kedai ikut jam untuk hari ini daripada TikTok": "No hourly shop data for today from TikTok yet",
  "data terkini: {s}": "latest data: {s}",
  "Hari-hari sebelumnya dipaparkan di bawah.": "Earlier days are shown below.",
  "Pilih Semalam atau 7 hari.": "Select Yesterday or 7 days.",
  "Tiada data kedai ikut jam dalam julat ini. TikTok hanya memberi prestasi kedai ikut jam untuk 7 hari terakhir — sistem menyimpannya setiap hari sejak kedai disambung":
    "No hourly shop data in this range. TikTok only provides hourly shop performance for the last 7 days — the system stores it every day since the shop was connected",
  "data bermula {d}": "data starts {d}",
  "jam kedai": "shop hour",
  "GMV kedai {g} · spend LIVE {c}": "Shop GMV {g} · LIVE spend {c}",
  "GMV kedai vs spend GMV Max LIVE — ikut jam (RM, {n} hari)": "Shop GMV vs GMV Max LIVE spend — by hour (RM, {n} days)",
  "GMV kedai dan spend GMV Max LIVE ikut jam": "Shop GMV and GMV Max LIVE spend by hour",
  "GMV kedai {g}, spend {c}": "Shop GMV {g}, spend {c}",
  "GMV kedai {g} · spend GMV Max LIVE {c} · GMV iklan LIVE {ad} · ROAS gabungan {r} · {n} item": "Shop GMV {g} · GMV Max LIVE spend {c} · LIVE ad GMV {ad} · blended ROAS {r} · {n} items",
  "Hala tetikus / tab ke jam untuk butiran.": "Hover or tab to an hour for details.",
  "GMV kedai ikut jam = TikTok Shop Analytics (Get Shop Performance Per Hour — semua sumber, termasuk organik, masa nyata untuk hari ini; TikTok beri 7 hari terakhir, sistem simpan setiap hari sejak sambungan). Spend = laporan GMV Max LIVE ikut jam (stat_time_hour); kempen Product GMV Max tiada laporan ikut jam. Dijumlah ikut jam-dalam-hari untuk julat yang dipilih.":
    "Shop GMV by hour = TikTok Shop Analytics (Get Shop Performance Per Hour — all sources, including organic, real time for today; TikTok gives the last 7 days, the system stores every day since connecting). Spend = GMV Max LIVE hourly report (stat_time_hour); Product GMV Max campaigns have no hourly report. Summed by hour of day for the selected range.",

  // ── Shop-wide creator ranking
  "Jam LIVE": "LIVE hours",
  "Post video": "Video posts",
  "GMV video": "Video GMV",
  "Ranking creator — seluruh kedai (TikTok Shop)": "Creator ranking — whole shop (TikTok Shop)",
  "Creator — LIVE & video (organik + iklan)": "Creator — LIVE & video (organic + ads)",
  "Tiada LIVE atau video kedai dalam julat ini.": "No shop LIVEs or videos in this range.",
  "Sumber: TikTok Shop Analytics — setiap LIVE (akaun rasmi, marketing & affiliate) dan setiap video kedai, ikut creator_username. Jam LIVE = tamat − mula. Penonton = jumlah penonton unik setiap LIVE. Spend iklan LIVE & ROAS iklan = room GMV Max LIVE pada akaun TikTok yang sama; GMV LIVE ÷ spend = semua GMV LIVE (organik + iklan) berbanding spend itu. Post video = bilangan video kedai creator itu yang ada data dalam julat.":
    "Source: TikTok Shop Analytics — every LIVE (official, marketing & affiliate accounts) and every shop video, by creator_username. LIVE hours = end − start. Viewers = total unique viewers of each LIVE. LIVE ad spend & ad ROAS = GMV Max LIVE rooms on the same TikTok account; GMV LIVE ÷ spend = all LIVE GMV (organic + ads) against that spend. Video posts = number of the creator's shop videos with data in the range.",

  // ── Reporting Sheet (20-minute slots)
  "Reporting Sheet — slot 20 minit (LIVE rasmi & marketing)": "Reporting Sheet — 20-minute slots (official & marketing LIVEs)",
  "tiada data seminit": "no per-minute data",
  "Tunjuk semua 12 sesi": "Show all 12 sessions",
  "Puncak penonton": "Peak viewers",
  "{h}j {m}m": "{h}h {m}m",
  "Tiada LIVE akaun rasmi / marketing pada {d}.": "No official / marketing account LIVEs on {d}.",
  "{n} LIVE pada {d} belum ada data seminit — TikTok hanya beri selepas LIVE tamat; dikemas kini dalam ~10 minit.": "{n} LIVE(s) on {d} have no per-minute data yet — TikTok only provides it after the LIVE ends; it syncs within ~10 min.",
  "TikTok tiada data seminit untuk LIVE pada {d}.": "TikTok has no per-minute data for LIVEs on {d}.",
  "Reporting Sheet {d} — slot 20 minit": "Reporting Sheet {d} — 20-minute slots",
  "Sesi": "Session",
  "Masa": "Time",
  "Purata penonton seminit dalam slot": "Average viewers per minute in the slot",
  "Sasaran ROAS kempen GMV Max LIVE (ikut jam)": "GMV Max LIVE campaign ROAS target (by hour)",
  "Spend GMV Max LIVE ikut jam": "GMV Max LIVE spend by hour",
  "Tiada dalam API TikTok": "Not available in the TikTok API",
  "Puncak {p} · {v} views": "Peak {p} · {v} views",
  "GMV iklan LIVE {v}": "LIVE ad GMV {v}",
  "puncak {n}": "peak {n}",
  "GMV Max LIVE juga berbelanja {c} pada {d} untuk akaun lain (bukan akaun LIVE rasmi / marketing kedai, cth. affiliate) — tidak dikira dalam Cost & ROI di atas. Lihat jadual ikut jam di bawah.":
    "GMV Max LIVE also spent {c} on {d} for other accounts (not the shop's official / marketing LIVE accounts, e.g. affiliate) — not counted in Cost & ROI above. See the hourly table below.",
  "sedang LIVE": "still LIVE",
  "belum tamat": "not ended yet",
  "menunggu data seminit": "waiting for per-minute data",
  "TikTok tiada data seminit": "TikTok has no per-minute data",
  "gagal — cuba semula dalam 6 jam": "failed — retrying within 6 hours",
  "Sumber: TikTok Shop Analytics (LIVE Performance Per Minute) — hanya LIVE akaun rasmi & marketing yang sudah tamat (7 hari terakhir semasa disambung, kemudian setiap LIVE baharu); LIVE affiliate tiada data seminit. C.Viewers = purata penonton seminit dalam slot (LIVE serentak dijumlahkan; puncak dalam tooltip). G.Revenue = GMV LIVE semua sumber (organik + iklan). D.Time = minit LIVE dalam slot. Cost & R.Target ikut jam (GMV Max LIVE, stat_time_hour) bagi kempen pada akaun LIVE rasmi / marketing kedai sahaja — satu nilai untuk 3 slot jam itu; R.Target = sasaran ROAS kempen (roas_bid). V.Boost / C.V.Boost: tiada dalam API TikTok.":
    "Source: TikTok Shop Analytics (LIVE Performance Per Minute) — only ended LIVEs on official & marketing accounts (the last 7 days when connected, then every new LIVE); affiliate LIVEs have no per-minute data. C.Viewers = average viewers per minute in the slot (simultaneous LIVEs are summed; peak in the tooltip). G.Revenue = LIVE GMV from all sources (organic + ads). D.Time = LIVE minutes in the slot. Cost & R.Target are by hour (GMV Max LIVE, stat_time_hour) for campaigns on the shop's official / marketing LIVE accounts only — one value for that hour's 3 slots; R.Target = campaign ROAS target (roas_bid). V.Boost / C.V.Boost: not available in the TikTok API.",

  // ── Organic vs ad LIVE split (Summary) + Organic & Ad LIVEs tab
  "LIVE seluruh kedai — organik vs iklan": "Whole-shop LIVE — organic vs ads",
  "LIVE kedai": "Shop LIVEs",
  "LIVE dengan iklan": "LIVEs with ads",
  "GMV kedai {g} · iklan {a}": "Shop GMV {g} · ads {a}",
  "LIVE organik": "Organic LIVEs",
  "{p} daripada GMV LIVE kedai": "{p} of shop LIVE GMV",
  "Jurang iklan": "Ad gap",
  "LIVE berjalan tanpa spend iklan": "LIVEs running without ad spend",
  "Iklan {a}, organik {o}": "Ads {a}, organic {o}",
  "Dari iklan GMV Max {p}": "From GMV Max ads {p}",
  "Lihat setiap LIVE →": "See every LIVE →",
  "Tiada spend {h}": "No spend {h}",
  "Padanan iklan": "Ad match",
  "ID LIVE sama": "Same LIVE ID",
  "akaun + masa": "account + time",
  "{n} LIVE · {a} dengan iklan · {o} organik": "{n} LIVE · {a} with ads · {o} organic",
  "Setiap LIVE kedai": "Every shop LIVE",
  "{n} daripada {total} LIVE": "{n} of {total} LIVE",
  "Tiada LIVE kedai dalam julat ini (senarai LIVE TikTok Shop ialah T+1).": "No shop LIVEs in this range (the TikTok Shop LIVE list is T+1).",
  "Senarai LIVE dari TikTok Shop Analytics (Get Shop LIVE Performance List) untuk akaun rasmi, marketing & affiliate. Dipadankan dengan LIVE GMV Max ikut ID LIVE, atau akaun TikTok + masa bertindih. Tiada spend GMV Max = Organik. Organik (anggaran) = GMV kedai − GMV iklan (minimum 0). Jurang iklan = jam dalam LIVE tanpa spend kempen selepas iklan sudah berjalan (laporan GMV Max ikut jam); sebab hanya dinyatakan jika ada dalam data (bajet harian habis / kempen DISABLE / tiada kempen).":
    "LIVE list from TikTok Shop Analytics (Get Shop LIVE Performance List) for official, marketing & affiliate accounts. Matched to GMV Max LIVEs by LIVE ID, or by TikTok account + overlapping time. No GMV Max spend = Organic. Organic (est.) = shop GMV − ad GMV (minimum 0). Ad gap = hours in a LIVE with no campaign spend after the ads had started (GMV Max hourly report); a reason is shown only when the data has one (daily budget used up / campaign DISABLE / no campaign).",
  // (reasons / gap_note composed by lib/shopJoin are rendered via useText(); their English lives in en-server.ts)

  // ── Shop Products
  "Produk terjual": "Products sold",
  "{n} produk ada trafik": "{n} products with traffic",
  "GMV produk (kedai)": "Product GMV (shop)",
  "{p} daripada GMV produk": "{p} of product GMV",
  "Produk — seluruh kedai": "Products — whole shop",
  "Prestasi produk dari TikTok Shop Analytics (Get Shop Product Performance List, semua sumber trafik — top 200 produk sehari). Spend & GMV iklan = laporan produk GMV Max untuk ID produk yang sama. Organik = GMV kedai − GMV iklan, minimum 0 (anggaran).":
    "Product performance from TikTok Shop Analytics (Get Shop Product Performance List, all traffic sources — top 200 products a day). Ad spend & GMV = GMV Max product report for the same product ID. Organic = shop GMV − ad GMV, minimum 0 (estimate).",

  // ── Shop Videos
  "Video ada jualan/views": "Videos with sales/views",
  "Diiklankan (GMV Max)": "Promoted (GMV Max)",
  "Video — seluruh kedai": "Videos — whole shop",
  "Video dari TikTok Shop Analytics (Get Shop Video Performance List, semua jenis akaun termasuk affiliate — top 200 sehari). \"Iklan\" = video yang sama ada spend dalam laporan kreatif GMV Max pada julat ini.":
    "Videos from TikTok Shop Analytics (Get Shop Video Performance List, all account types including affiliate — top 200 a day). \"Ads\" = the same video has spend in the GMV Max creative report in this range.",

  // ── Shop mode (TikTok Shop connected, GMV Max not): shop data on every tab, one ads hint
  "Spend & ROAS keluar selepas GMV Max disambung.": "Spend & ROAS appear after GMV Max is connected.",
  "Tersedia selepas GMV Max disambung": "Available after GMV Max is connected",
  "Tab ini ialah data iklan GMV Max (kempen, spend, ROAS). Data TikTok Shop anda ada di tab LIVE, Sales, Produk & Kreatif dan Overall.":
    "This tab is GMV Max ad data (campaigns, spend, ROAS). Your TikTok Shop data is in the LIVE, Sales, Products & Creative and Overall tabs.",
  "LIVE hari ini dikemas kini setiap ~10 minit; angkanya sementara sehingga esok.":
    "Today's LIVEs update every ~10 minutes; their numbers are provisional until the next day.",
  "Senarai LIVE dari TikTok Shop Analytics (Get Shop LIVE Performance List) untuk akaun rasmi, marketing & affiliate; LIVE hari ini disenaraikan dalam ~10 minit dan angkanya sementara sehingga esok.":
    "LIVE list from TikTok Shop Analytics (Get Shop LIVE Performance List) for official, marketing & affiliate accounts; today's LIVEs are listed within ~10 minutes and their numbers are provisional until the next day.",
  "Klik ÷ impressions": "Clicks ÷ impressions",
  "Creator video": "Video creators",
  "Slot 20 minit perlukan LIVE dari akaun rasmi atau marketing kedai sendiri. Semua {n} LIVE kedai ini dalam julat ini ialah LIVE affiliate — TikTok tidak memberi data seminit untuk LIVE affiliate.":
    "20-minute slots need LIVEs from the shop's own official or marketing accounts. All {n} shop LIVEs in this range are affiliate LIVEs — TikTok gives no per-minute data for affiliate LIVEs.",
  "Lihat setiap LIVE di Report LIVE →": "See every LIVE in LIVE Report →",

  // ── Sales · Live / Product from the shop (no GMV Max)
  "GMV LIVE": "LIVE GMV",
  "LIVE creator": "Creator LIVE",
  "% GMV kedai": "% of shop GMV",
  "Pesanan LIVE": "LIVE orders",
  "GMV LIVE harian — seluruh kedai (RM)": "Daily LIVE GMV — whole shop (RM)",
  "Sales · LIVE — ikut hari (TikTok Shop)": "Sales · LIVE — by day (TikTok Shop)",
  "Sumber: TikTok Shop Analytics — GMV LIVE seluruh kedai sehari (semua sumber, organik + iklan; LIVE creator = affiliate, LIVE kedai = akaun rasmi / marketing). Bilangan LIVE, views, penonton & pesanan dari senarai LIVE kedai.":
    "Source: TikTok Shop Analytics — whole-shop LIVE GMV per day (all sources, organic + ads; creator LIVE = affiliate, shop LIVE = official / marketing accounts). LIVE count, views, viewers & orders come from the shop LIVE list.",
  "Video + kad produk": "Video + product card",
  "Video creator": "Creator videos",
  "Video kedai": "Shop videos",
  "Pesanan kedai": "Shop orders",
  "GMV video + kad produk harian — seluruh kedai (RM)": "Daily video + product card GMV — whole shop (RM)",
  "Sales · Product — ikut hari (TikTok Shop)": "Sales · Product — by day (TikTok Shop)",
  "Sumber: TikTok Shop Analytics — GMV video & kad produk seluruh kedai sehari (semua sumber, organik + iklan), setara Sales · Product GMV Max (video + kad produk). Jualan LIVE tidak termasuk.":
    "Source: TikTok Shop Analytics — whole-shop video & product card GMV per day (all sources, organic + ads), the counterpart of Sales · Product in GMV Max (video + product card). LIVE sales are not included.",
  "10 teratas daripada {n}": "Top 10 of {n}",
  "Sumber: TikTok Shop Analytics — prestasi produk dan video seluruh kedai (semua sumber, organik + iklan, termasuk affiliate). Senarai penuh di Produk Kedai & Video Kedai.":
    "Source: TikTok Shop Analytics — whole-shop product and video performance (all sources, organic + ads, including affiliates). Full lists in Shop Products & Shop Videos.",

  // ── Masa Terbaik from the shop
  "Peta haba kedai: hari × jam (GMV kedai, semua sumber)": "Shop heatmap: day × hour (shop GMV, all sources)",
  "Top 3 slot kedai (ikut GMV kedai)": "Top 3 shop slots (by shop GMV)",
  "{n} LIVE bermula · {d} hari berdata": "{n} LIVEs started · {d} days with data",
  "{n} LIVE bermula": "{n} LIVEs started",
  "Sumber: TikTok Shop Analytics — GMV seluruh kedai ikut jam (semua sumber, organik + iklan; TikTok beri 7 hari terakhir, sistem simpan setiap hari sejak sambungan), dijumlah ikut hari-dalam-minggu × jam. Nombor dalam petak = bilangan LIVE kedai yang bermula pada jam itu.":
    "Source: TikTok Shop Analytics — whole-shop GMV by hour (all sources, organic + ads; TikTok gives the last 7 days, the system keeps every day since connecting), summed by day of week × hour. The number in a cell = shop LIVEs that started in that hour.",

  // ── Tindakan Hari Ini from the shop (lib/shopActions)
  "Peraturan (data TikTok Shop sahaja): LIVE tanpa jualan = akaun LIVE ≥ 2 jam dalam julat dengan GMV kedai RM0 · Akaun LIVE terbaik = GMV sejam tertinggi (≥ 2 LIVE, ≥ 2 jam, GMV ≥ RM300) · Jam laku tanpa LIVE = antara 6 jam paling laku (GMV kedai ikut jam) tanpa LIVE kedai berjalan · Produk laris = 3 produk teratas ikut GMV · Video laku = video dengan GMV ≥ RM200 (5 teratas). Amaran iklan (spend tanpa GMV, ROI bawah sasaran, jurang iklan) muncul selepas GMV Max disambung.":
    "Rules (TikTok Shop data only): LIVE with no sales = a LIVE account with ≥ 2 hours in the range and RM0 shop GMV · Best LIVE account = highest GMV per hour (≥ 2 LIVEs, ≥ 2 hours, GMV ≥ RM300) · Selling hour with no LIVE = one of the 6 best-selling hours (shop GMV by hour) with no shop LIVE running · Best-selling product = top 3 products by GMV · Selling video = videos with GMV ≥ RM200 (top 5). Ad alerts (spend with no GMV, ROI below target, ad gaps) appear once GMV Max is connected.",
  "LIVE tanpa jualan": "LIVE with no sales",
  "{n} LIVE · {h} jam · GMV kedai RM0 · {views} views · akaun {type}": "{n} LIVE · {h} hours · shop GMV RM0 · {views} views · {type} account",
  "LIVE berjalan lama tanpa jualan — semak produk yang dipin, harga/voucher dan skrip host akaun ini.":
    "Long LIVEs with no sales — check this account's pinned products, prices/vouchers and host script.",
  "Akaun LIVE terbaik": "Best LIVE account",
  "{n} LIVE · {h} jam · GMV kedai {gmv} · {perHour} sejam · akaun {type}": "{n} LIVE · {h} hours · shop GMV {gmv} · {perHour} an hour · {type} account",
  "GMV sejam tertinggi dalam julat — tambah slot LIVE untuk akaun ini atau tiru format LIVE-nya.":
    "Highest GMV per hour in the range — add LIVE slots for this account or copy its LIVE format.",
  "Jam laku tanpa LIVE": "Selling hour with no LIVE",
  "GMV kedai {gmv} pada jam ini ({d} hari berdata) · tiada LIVE kedai berjalan pada jam ini dalam julat":
    "Shop GMV {gmv} in this hour ({d} days with data) · no shop LIVE ran in this hour in the range",
  "Jam ini antara yang paling laku tanpa sebarang LIVE — jadualkan LIVE pada slot ini.":
    "One of the best-selling hours with no LIVE at all — schedule a LIVE in this slot.",
  "Produk laris": "Best-selling product",
  "GMV kedai {gmv} · {orders} pesanan · ID {id}": "Shop GMV {gmv} · {orders} orders · ID {id}",
  "Antara produk paling laku — pastikan stok cukup, pin dalam LIVE dan minta creator buat lebih banyak video.":
    "One of the best-selling products — keep stock up, pin it in LIVEs and ask creators for more videos.",
  "Video laku": "Selling video",
  "creator @{c} · GMV kedai {gmv} · {views} views · ID {id}": "creator @{c} · shop GMV {gmv} · {views} views · ID {id}",
  "Video ini menjual — minta creator buat video serupa; selepas GMV Max disambung, ia calon untuk diiklankan.":
    "This video sells — ask the creator for similar videos; once GMV Max is connected, it's a candidate to promote.",

  // ── LIVE Sekarang wall · Report LIVE / Ringkasan from the shop
  "Tiada LIVE sedang berjalan": "No LIVE on air right now",
  "TikTok Shop menyenaraikan LIVE kedai setiap ~10 minit — kad LIVE muncul di sini sebaik TikTok melaporkannya.":
    "TikTok Shop lists the shop's LIVEs every ~10 minutes — a LIVE card appears here as soon as TikTok reports it.",
  "Tamat hari ini": "Ended today",
  "{n} LIVE · terbaru di atas": "{n} LIVE · newest first",
  "Belum ada LIVE yang tamat hari ini.": "No LIVE has ended today yet.",
  "Senarai LIVE kedai (rasmi, marketing & affiliate) dari TikTok Shop Analytics, dikemas kini setiap ~10 minit; angka hari ini sementara sehingga esok.":
    "Shop LIVE list (official, marketing & affiliate) from TikTok Shop Analytics, updated every ~10 minutes; today's numbers are provisional until the next day.",
  "Status LIVE (ONGOING/END), spend & ROAS terus dari laporan GMV Max TikTok.":
    "LIVE status (ONGOING/END), spend & ROAS come straight from TikTok's GMV Max report.",
  "Halaman ini dimuat semula setiap 60 saat.": "This page refreshes every 60 seconds.",
  "Iklan GMV Max": "GMV Max ads",
  "Tiada iklan": "No ads",
  "Tempoh setakat ini": "Duration so far",
  "Item": "Items",
  "Report LIVE — setiap sesi (TikTok Shop)": "LIVE Report — every session (TikTok Shop)",
  "Tiada LIVE kedai dalam julat ini.": "No shop LIVEs in this range.",
  "Setiap LIVE kedai (rasmi, marketing & affiliate) dari TikTok Shop Analytics. Format WhatsApp guna View & GMV kedai; Spend & ROAS \"—\" sehingga GMV Max disambung.":
    "Every shop LIVE (official, marketing & affiliate) from TikTok Shop Analytics. The WhatsApp format uses shop View & GMV; Spend & ROAS are \"—\" until GMV Max is connected.",
  "LIVE kedai — GMV ikut hari (RM)": "Shop LIVEs — GMV by day (RM)",
  "LIVE kedai — GMV ikut minggu (RM)": "Shop LIVEs — GMV by week (RM)",
  "LIVE kedai — GMV ikut bulan (RM)": "Shop LIVEs — GMV by month (RM)",
  "LIVE kedai ikut tempoh": "Shop LIVEs by period",
  "Top akaun LIVE (ikut GMV)": "Top LIVE accounts (by GMV)",

  // ── Video player (in-page TikTok embed)
  "Main video": "Play video",
  "Video contoh (demo) — tiada video sebenar": "Sample video (demo) — no real video",
  "Video tidak tersedia": "Video unavailable",
  "Video TikTok": "TikTok video",
  "Besarkan": "Enlarge",
  "Tutup": "Close",
  "Buka di TikTok": "Open in TikTok",
  "Salin URL": "Copy URL",
  "Dimainkan dengan pemain rasmi TikTok. Video peribadi atau dipadam tidak boleh dimainkan.":
    "Played with TikTok's official player. Private or deleted videos can't be played.",
  "Pratonton rasmi TikTok (GMV Max). Video yang bukan post GMV Max dibuka di TikTok.":
    "Official TikTok preview (GMV Max). Videos that aren't GMV Max posts open on TikTok.",
  "Video ini tidak boleh dimainkan di sini.": "This video can't be played here.",
  "Main di TikTok": "Play on TikTok",
  "Memuatkan video…": "Loading video…",
  "ID video tidak sah.": "Invalid video ID.",
  "Jadual": "Table",
  "Kad video": "Video cards",
  "{n} video · klik ▶ untuk main": "{n} videos · click ▶ to play",
  "tekan ▶ pada kad untuk main di sini": "press ▶ on a card to play it here",
  "Tunjuk lagi ({n} lagi)": "Show more ({n} more)",
  "GMV Max sudah disambung — pilih akaun iklan & kedai di tab Sambungan; spend & ROAS keluar selepas data iklan dikemas kini.":
    "GMV Max is linked — pick your ad account & shop in the Connections tab; spend & ROAS appear once the ad data has synced.",
  "Tersedia selepas akaun iklan GMV Max dipilih & dikemas kini": "Available once a GMV Max ad account is picked & synced",
  "Pilih akaun iklan": "Pick ad account",
  // Beg Kuning video gallery (/brand/videos)
  "Buka galeri video Beg Kuning akaun ini": "Open this account's Yellow Basket video gallery",
  "Galeri video Beg Kuning": "Yellow Basket video gallery",
  "Profil TikTok": "TikTok profile",
  "Dashboard Brand": "Brand dashboard",
  "Akaun tidak sah.": "Invalid account.",
  "Video": "Videos",
  "{n} dipos dalam julat": "{n} posted in range",
  "Boleh dimainkan di sini": "Playable here",
  "Susun": "Sort",
  "Terbaru dipos": "Newest posted",
  "Tiada video Beg Kuning untuk akaun ini dalam julat ini.": "No Yellow Basket videos for this account in this range.",
  "Baru dipos": "Newly posted",
  "Ada jualan": "With sales",
  "Dipos dalam julat": "Posted in range",
  "Jumlah di atas sama dengan SALES BEG KUNING, TOTAL ORDER dan BIL CONTENT akaun ini dalam tab Affiliate (julat tarikh yang sama).":
    "The totals above match this account's SALES BEG KUNING, TOTAL ORDER and BIL CONTENT in the Affiliate tab (same date range).",
  "{n} daripada {m} video boleh dimainkan terus di kad (post GMV Max, dengan gambar depan). Video lain tiada pratonton rasmi dari TikTok — butang Main di TikTok membukanya di TikTok.":
    "{n} of {m} videos play right in the card (GMV Max posts, with a cover image). Other videos have no official TikTok preview — the Play on TikTok button opens them on TikTok.",
  "Data video TikTok Shop T+1 — sehingga {d}.": "TikTok Shop video data is T+1 — up to {d}.",
};
