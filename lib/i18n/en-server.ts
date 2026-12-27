/** English for server texts (API errors/notes, stored sync errors, login, claim page). Key = exact Malay text. */
export const EN_SERVER: Record<string, string> = {
  // ── Common API errors ──
  "Brand sahaja.": "Brand accounts only.",
  "Brand tidak sah.": "Invalid brand.",
  "Brand ini tiada dalam kumpulan anda.": "This brand is not in your group.",
  "Tarikh tidak sah.": "Invalid date.",
  "View tidak sah.": "Invalid view.",
  "Kemas kini gagal.": "Sync failed.",

  // ── Run Iklan GMV / ads control (lib/adsGmv.ts, lib/adsWrite.ts) ──
  "Tidak dapat membaca kempen GMV Max.": "Could not read GMV Max campaigns.",
  "Permintaan tidak sah.": "Invalid request.",
  "Kempen tidak dijumpai dalam akaun iklan brand ini.": "Campaign not found in this brand's ad accounts.",
  "Kempen ini sudah dipadam.": "This campaign is already deleted.",
  "Status tidak sah.": "Invalid status.",
  "Kempen sudah aktif.": "The campaign is already on.",
  "Kempen sudah dihentikan sementara.": "The campaign is already paused.",
  "Iklan akan mula berbelanja serta-merta selepas diaktifkan.": "Ads start spending immediately once switched on.",
  "Taip nama kempen dengan tepat untuk mengesahkan padam.": "Type the campaign name exactly to confirm the delete.",
  "Padam tidak boleh dibatalkan — kempen, ad group dan iklan di bawahnya berhenti terus dan tidak boleh dihidupkan semula.": "A delete cannot be undone — the campaign and its ad groups and ads stop at once and cannot be switched on again.",
  "Data prestasi lama kekal dalam laporan.": "Past performance data stays in the reports.",
  "Padam hanya untuk kempen.": "Delete is for campaigns only.",
  "Taip nama kempen untuk sahkan": "Type the campaign name to confirm",
  "Akan dibuka selepas ujian — tindakan ini belum diuji secara langsung dengan TikTok.": "Opens after testing — this action has not been tested live with TikTok yet.",
  "Peraturan Auto belum dibenarkan bertindak sendiri — gunakan Cadangan (anda luluskan setiap tindakan).": "Auto Rules may not act on their own yet — use Suggestions (you approve each action).",
  "Akan dibuka selepas ujian": "Opens after testing",
  "Bajet ini sudah dijadualkan mulai esok.": "This budget is already scheduled from tomorrow.",
  "Kempen atau ad group induknya masih dihentikan sementara — ia tidak berbelanja sehingga induknya diaktifkan.": "Its campaign or ad group is still paused — it won't spend until that is switched on.",
  "{a} hari ini · {b} mulai esok": "{a} today · {b} from tomorrow",
  "Cipta {t} belum diuji secara langsung dengan TikTok.": "Creating {t} has not been tested live with TikTok yet.",
  "Akan dibuka selepas ujian — cipta kempen Produk belum diuji secara langsung dengan TikTok.": "Opens after testing — creating Product campaigns has not been tested live with TikTok yet.",
  "Akan dibuka selepas ujian — Batch Cipta mencipta kempen Produk, yang belum diuji secara langsung dengan TikTok. Anda boleh susun dan semak pelan, tetapi belum boleh hantar.": "Opens after testing — Batch Create makes Product campaigns, which have not been tested live with TikTok yet. You can build and review plans, but you can't send them yet.",
  "Smart+ akan dibuka selepas ujian — pilih Manual untuk cipta iklan sekarang.": "Smart+ opens after testing — choose Manual to create ads now.",
  "Kempen yang dipadam tidak boleh dipulihkan atau diubah lagi.": "A deleted campaign cannot be restored or changed again.",
  "Nama kempen tidak boleh kosong.": "The campaign name cannot be empty.",
  "Nama kempen terlalu panjang (maksimum 512 aksara).": "The campaign name is too long (512 characters max).",
  "Nama sama seperti sekarang.": "Same name as now.",
  "Peratus kenaikan bajet mesti 50–300%.": "The budget increase must be 50–300%.",
  "Had kenaikan mesti 1–10 kali sehari.": "The increase limit must be 1–10 times a day.",
  "Bajet harian mesti lebih daripada 0.": "The daily budget must be more than 0.",
  "Bajet sama seperti sekarang.": "Same budget as now.",
  "Bajet dinaikkan lebih daripada 2× — pastikan baki akaun mencukupi.": "Budget raised more than 2× — make sure the account balance is enough.",
  "Kempen Max Delivery tiada ROI target.": "Max Delivery campaigns have no ROI target.",
  "ROI target mesti lebih daripada 0.": "The ROI target must be more than 0.",
  "ROI target sama seperti sekarang.": "Same ROI target as now.",
  "Disyorkan kekalkan ROI target sekurang-kurangnya 3 hari selepas perubahan supaya sistem TikTok sempat belajar.": "Keep the ROI target for at least 3 days after a change so TikTok's system can learn.",
  "Tiada perubahan.": "No change.",
  "Tindakan tidak dikenali.": "Unknown action.",
  "Sambung akaun iklan TikTok dahulu di tab Sambungan.": "Connect a TikTok ad account in the Connections tab first.",
  "Kawalan iklan dimatikan di pelayan.": "Ads control is switched off on the server.",
  "Admin telah menghentikan semua kawalan iklan buat sementara.": "An admin has paused all ads control for now.",
  "Hidupkan \"Kawalan iklan GMV Max\" di tab Sambungan dahulu.": "Turn on \"GMV Max ads control\" in the Connections tab first.",
  "Hidupkan \"Kawalan iklan TTAM\" di tab Sambungan dahulu.": "Turn on \"TTAM ads control\" in the Connections tab first.",
  "Token TikTok ini belum ada kebenaran kawalan iklan — sila sambung semula akaun iklan TikTok.": "This TikTok token has no ads-control permission yet — please reconnect the TikTok ad account.",
  "Perubahan lain pada akaun ini sedang dihantar — cuba lagi sebentar.": "Another change to this account is being sent — try again in a moment.",
  "Tiada token": "No token",

  // ── Tindakan Hari Ini (stats ?view=actions) ──
  "Bakar duit (LIVE)": "Burning money (LIVE)",
  "Bakar duit (Product)": "Burning money (Product)",
  "sedang berjalan": "ongoing",
  "LIVE masih berjalan tanpa jualan — semak hos, produk yang dipin & harga sekarang; pertimbang hentikan iklan.":
    "LIVE is still running with no sales — check the host, pinned products & prices now; consider stopping the ads.",
  "Semak rakaman LIVE (hos, produk, harga) sebelum LIVE seterusnya; jangan naikkan bajet akaun ini dulu.":
    "Review the LIVE recording (host, products, prices) before the next LIVE; don't raise this account's budget yet.",
  "Semak harga, stok & kreatif kempen ini; tukar kreatif lemah sebelum tambah bajet.":
    "Check this campaign's prices, stock & creatives; replace weak creatives before adding budget.",
  "ROI bawah sasaran ({type})": "ROI below target ({type})",
  "ROI {roi} vs sasaran {target} · Spend {spend} · GMV {gmv}": "ROI {roi} vs target {target} · Spend {spend} · GMV {gmv}",
  "Semak kreatif/hos; turunkan sasaran ROI sedikit atau alihkan bajet ke kempen yang lebih untung.":
    "Check the creatives/host; lower the ROI target slightly or move budget to more profitable campaigns.",
  "SKALA — naikkan bajet": "SCALE — raise budget",
  "ROI {roi} ≥ 1.3× sasaran {target} · Spend {spend} daripada bajet {budget} ({pct}%)":
    "ROI {roi} ≥ 1.3× target {target} · Spend {spend} of {budget} budget ({pct}%)",
  "SKALA — naikkan bajet harian ~20–30% selagi ROI kekal atas sasaran.":
    "SCALE — raise the daily budget ~20–30% while ROI stays above target.",
  "Kreatif: {label}": "Creative: {label}",
  "Video ditolak moderasi TikTok — semak dasar iklan, edit & muat naik semula, atau buat rayuan.":
    "Video rejected by TikTok moderation — check the ad policies, edit & re-upload, or appeal.",
  "Video peribadi/dipadam/akaun digantung — keluarkan dan ganti dengan video lain.":
    "Video is private/deleted or the account is suspended — remove it and replace it with another video.",
  "Minta kod kebenaran video daripada creator supaya video boleh diiklankan.":
    "Ask the creator for the video authorization code so the video can be used in ads.",
  "Video tidak lulus ujian penukaran — ganti hook / buat video baharu.":
    "Video did not pass the conversion test — change the hook / make a new video.",
  "LIVE organik laku": "Organic LIVE selling",
  "1 LIVE tanpa iklan dalam julat ini · GMV kedai {gmv} · {views} views · akaun {type}":
    "1 LIVE without ads in this range · shop GMV {gmv} · {views} views · {type} account",
  "{n} LIVE tanpa iklan dalam julat ini · GMV kedai {gmv} · {views} views · akaun {type}":
    "{n} LIVEs without ads in this range · shop GMV {gmv} · {views} views · {type} account",
  "Akaun ini menjual tanpa iklan — pertimbang jalankan GMV Max LIVE pada slot LIVE akaun ini untuk skala.":
    "This account sells without ads — consider running GMV Max LIVE in this account's LIVE slots to scale.",
  "Jurang iklan (LIVE)": "Ad gap (LIVE)",
  "LIVE {when} · iklan GMV Max tiada spend jam {hours} · GMV kedai {gmv} vs GMV iklan {adGmv}":
    "LIVE {when} · GMV Max ads had no spend at {hours} · shop GMV {gmv} vs ad GMV {adGmv}",
  "Bajet habis sebelum LIVE tamat — naikkan bajet harian kempen LIVE ini atau mulakan LIVE lebih awal.":
    "Budget ran out before the LIVE ended — raise this LIVE campaign's daily budget or start the LIVE earlier.",
  "Kempen dimatikan semasa LIVE masih berjalan — hidupkan semula kempen untuk slot LIVE seterusnya.":
    "The campaign was turned off while the LIVE was still running — turn it back on for the next LIVE slot.",
  "Iklan berhenti tetapi LIVE masih berjalan — semak jadual & bajet kempen GMV Max untuk akaun ini.":
    "Ads stopped but the LIVE was still running — check the GMV Max campaign schedule & budget for this account.",
  // Reasons from lib/shopJoin.ts (ad gap / organic LIVE)
  "Kempen dimatikan (DISABLE)": "Campaign turned off (DISABLE)",
  "Akaun ini tiada kempen GMV Max LIVE": "This account has no GMV Max LIVE campaign",
  "Ada kempen GMV Max LIVE, tetapi tiada spend semasa LIVE ini": "Has a GMV Max LIVE campaign, but no spend during this LIVE",
  "Tiada data spend ikut jam untuk LIVE ini": "No hourly spend data for this LIVE",

  // ── /api/tiktok-ads/* ──
  "Akaun iklan TikTok belum disambung.": "TikTok ad account not connected yet.",
  "Akaun DEMO — tiada akaun iklan sebenar untuk disemak.": "SAMPLE DATA account — no real ad accounts to check.",
  "App TikTok belum dikonfigurasi di server.": "The TikTok app is not configured on the server yet.",
  "Tiada token — sila sambung semula.": "No token — please reconnect.",
  "TikTok: tiada akaun iklan untuk akaun ini.": "TikTok: no ad accounts for this account.",
  "1 akaun iklan": "1 ad account",
  "{n} akaun iklan": "{n} ad accounts",
  "1 kedai GMV Max": "1 GMV Max shop",
  "{n} kedai GMV Max": "{n} GMV Max shops",
  "Kod mata wang tidak sah (3 huruf, cth. IDR).": "Invalid currency code (3 letters, e.g. IDR).",
  "Kadar mesti nombor lebih daripada 0.": "The rate must be a number above 0.",
  "{n} dipadankan dengan kedai anda": "{n} matched to your shop",
  "Sambung TikTok Shop dahulu supaya kami boleh cari akaun iklan anda.": "Connect TikTok Shop first so we can find your ad accounts.",
  "Menunggu kelulusan app TikTok — sambungan akan dibuka sebaik diluluskan.":
    "Waiting for TikTok app approval — connecting opens as soon as it is approved.",
  "Akaun iklan tidak sah.": "Invalid ad account.",
  "Kemas kini sedang berjalan atau belum bersambung.": "A sync is already running, or nothing is connected yet.",

  // ── /api/tiktok-shop/* ──
  "Menunggu konfigurasi app TikTok Shop — sambungan akan dibuka sebaik siap.":
    "Waiting for the TikTok Shop app setup — connecting opens as soon as it is ready.",
  "Kedai tidak sah.": "Invalid shop.",
  "TikTok Shop belum disambung.": "TikTok Shop not connected yet.",
  "Kemas kini sedang berjalan — cuba sebentar lagi.": "Sync in progress — try again shortly.",
  "1 hari": "1 day",
  "{n} hari": "{n} days",
  "1 LIVE": "1 LIVE",
  "{n} LIVE": "{n} LIVEs",
  "1 jam GMV kedai": "1 hour of shop GMV",
  "{n} jam GMV kedai": "{n} hours of shop GMV",
  "1 baris produk": "1 product row",
  "{n} baris produk": "{n} product rows",
  "1 baris video": "1 video row",
  "{n} baris video": "{n} video rows",
  "Selesai — 1 rekod dikemas kini ({parts})": "Done — 1 record updated ({parts})",
  "Selesai — {n} rekod dikemas kini ({parts})": "Done — {n} records updated ({parts})",
  "Selesai — tiada data baharu daripada TikTok lagi (analitik harian ialah T+1).":
    "Done — no new data from TikTok yet (daily analytics are T+1).",
  "{note} (sebahagian data gagal — lihat butiran)": "{note} (some data failed — see details)",
  "Hanya akaun Brand boleh menyambung kedai TikTok Shop.": "Only Brand accounts can connect a TikTok Shop shop.",
  "Pautan tidak sah.": "Invalid link.",
  "Buka pautan ini dalam pelayar yang sama yang digunakan semasa memasang app dari TikTok Shop.":
    "Open this link in the same browser you used to install the app from TikTok Shop.",
  "Pautan ini tamat tempoh atau sudah digunakan. Sambung semula dari tab Sambungan.":
    "This link has expired or has already been used. Reconnect from the Connections tab.",
  "Kedai ini sudah disambung ke brand lain ({who}). Putuskan di sana dahulu.":
    "This shop is already connected to another brand ({who}). Disconnect it there first.",
  "Pautan ini baru sahaja digunakan. Sambung semula dari tab Sambungan.":
    "This link was just used. Reconnect from the Connections tab.",

  // ── Stored sync errors (last_error / reauth_reason / tiktok_gmv_post_daily.error) ──
  "TIKTOK_ADS_APP_ID / TIKTOK_ADS_SECRET belum ditetapkan.": "TIKTOK_ADS_APP_ID / TIKTOK_ADS_SECRET is not set.",
  "TIKTOK_TOKEN_KEY belum ditetapkan.": "TIKTOK_TOKEN_KEY is not set.",
  "TIKTOK_SHOP_APP_SECRET belum ditetapkan.": "TIKTOK_SHOP_APP_SECRET is not set.",
  "Token rosak.": "The token is corrupted.",
  "TikTok tidak memulangkan access token.": "TikTok did not return an access token.",
  "masa tamat": "timed out",
  "Brand ini bukan akaun DEMO.": "This brand is not a SAMPLE DATA account.",
  "Kedai tidak layak GMV Max (store/list)": "Shop not eligible for GMV Max (store/list)",
  "Aplikasi TikTok Shop NL Affiliate Army telah dikemas kini — sila sambung semula TikTok Shop supaya kemas kini diteruskan.":
    "The NL Affiliate Army TikTok Shop app has been updated — please reconnect TikTok Shop so syncing can continue.",
  "Tiada token TikTok Shop — sila sambung semula.": "No TikTok Shop token — please reconnect.",
  "Kebenaran TikTok Shop tamat — sila sambung semula di tab Sambungan.":
    "TikTok Shop authorization has expired — please reconnect in the Connections tab.",
  "Sila sambung semula TikTok Shop — TikTok menolak token semasa dibaharu.":
    "Please reconnect TikTok Shop — TikTok refused the token while refreshing it.",
  "Kebenaran TikTok Shop ditarik balik oleh penjual — sila sambung semula di tab Sambungan.":
    "The seller revoked the TikTok Shop authorization — please reconnect in the Connections tab.",

  // ── Login (label + /api/auth/login errors, translated on the login page) ──
  "ID Staff": "Staff ID",
  "ID Staff dan password diperlukan.": "Staff ID and password are required.",
  "ID Staff atau password salah.": "Wrong Staff ID or password.",
  "Akaun anda belum diaktifkan. Sila tunggu marketer mengaktifkan akaun anda.":
    "Your account is not activated yet. Please wait for your marketer to activate it.",
  "Akaun anda telah dinyahaktifkan. Sila hubungi admin.": "Your account has been deactivated. Please contact the admin.",
  "Pendaftaran anda sedang menunggu kelulusan admin.": "Your registration is waiting for admin approval.",
  "Pendaftaran tidak diluluskan.": "Your registration was not approved.",
  "Anda akan dimaklumkan melalui WhatsApp bila diluluskan.": "You will be told on WhatsApp once it is approved.",

  // ── Self-registration (components/RegisterForm, /api/auth/register, lib/passwordRule, lib/authHits) ──
  "Daftar Affiliate": "Affiliate sign up",
  "Daftar Marketer": "Marketer sign up",
  "Daftar akaun affiliate": "Create an affiliate account",
  "Daftar akaun marketer": "Create a marketer account",
  "Nama penuh": "Full name",
  "No WhatsApp": "WhatsApp number",
  "contoh 0123456789": "e.g. 0123456789",
  "(pilihan)": "(optional)",
  "Ulang password": "Repeat password",
  "Sekurang-kurangnya {n} aksara.": "At least {n} characters.",
  "Password mesti sekurang-kurangnya {n} aksara.": "Password must be at least {n} characters.",
  "Password tidak sama.": "The passwords do not match.",
  "Password tidak boleh sama dengan ID login.": "The password cannot be the same as the login ID.",
  "ID Staff dijana automatik dan dipaparkan selepas daftar. Akaun dibuka selepas diluluskan oleh admin.":
    "Your Staff ID is generated and shown after you sign up. The account opens once an admin approves it.",
  "Mendaftar…": "Signing up…",
  "Sudah ada akaun?": "Already have an account?",
  "Log masuk": "Log in",
  "Pendaftaran diterima": "Registration received",
  "Simpan ID ini — anda log masuk dengan ID ini dan password yang anda tetapkan.":
    "Keep this ID — you log in with it and the password you chose.",
  "Selepas diluluskan, akaun affiliate dibuka bila seorang marketer mengaktifkannya.":
    "After approval, an affiliate account opens when a marketer activates it.",
  "ID Staff telah dihantar melalui WhatsApp.": "Your Staff ID was sent on WhatsApp.",
  "WhatsApp tidak dihantar — sila simpan ID Staff di atas.": "WhatsApp was not sent — please keep the Staff ID above.",
  "WhatsApp dalam giliran — sila simpan ID Staff di atas.": "The WhatsApp is queued — please keep the Staff ID above.",

  // ── Account WhatsApp outbox (lib/waOutbox.ts, lib/waAccount.ts; admin approvals + WhatsApp card) ──
  "dihantar ke WhatsApp": "sent to WhatsApp",
  "dalam giliran": "queued",
  "dalam giliran (dihantar dari 08:00)": "queued (sent from 08:00)",
  "dalam giliran (had harian — akan dihantar esok)": "queued (daily limit — will be sent tomorrow)",
  "dalam giliran (had harian keseluruhan)": "queued (overall daily limit)",
  "had harian dicapai 3 hari": "daily limit reached for 3 days",
  "tidak dihantar — had harian dicapai 3 hari": "not sent — daily limit reached for 3 days",
  "had harian keseluruhan dicapai": "overall daily limit reached",
  "WhatsApp akaun": "Account WhatsApp",
  "Had WhatsApp harian": "Daily WhatsApp limit",
  "Had harian keseluruhan WhatsApp akaun dicapai ({total}/{limit})": "Overall daily account-WhatsApp limit reached ({total}/{limit})",
  "Cron wa-outbox tidak berjalan — {n} mesej WhatsApp akaun menunggu": "The wa-outbox cron is not running — {n} account WhatsApp messages waiting",
  "Cron wa-outbox gagal": "The wa-outbox cron failed",
  "sedang dihantar": "sending",
  "tidak dihantar — had harian dicapai": "not sent — daily limit reached",
  "tidak dihantar — {why}": "not sent — {why}",
  "had harian nombor baru dicapai": "daily new-number limit reached",
  "device tidak bersambung": "device not connected",
  "device tidak bersambung — dicuba semula dalam 30 saat": "device not connected — retrying in 30 seconds",
  "PeningBot tidak dapat dihubungi": "PeningBot cannot be reached",
  "device ID tidak dikenali": "device ID not recognised",
  "device ID tidak dikenali oleh PeningBot": "device ID not recognised by PeningBot",
  "nombor disekat (403)": "number blocked (403)",
  "dihantar tetapi hasil tidak diketahui (timeout)": "sent but the outcome is unknown (timeout)",
  "hasil tidak diketahui (tidak diulang)": "outcome unknown (not retried)",
  "tiada peranti WhatsApp ditetapkan": "no WhatsApp device set",
  "tiada nombor telefon": "no phone number",
  "mesej pertama tidak boleh pautan sahaja": "a first message cannot be a link only",
  "gagal dihantar": "failed to send",
  "Device ID belum ditetapkan": "Device ID not set yet",
  "WhatsApp pendaftaran: {s}": "Sign-up WhatsApp: {s}",
  "WhatsApp kelulusan: {s}": "Approval WhatsApp: {s}",
  "WhatsApp kelulusan {s}. Status terkini dipaparkan dalam Keputusan terkini.":
    "Approval WhatsApp {s}. The latest status shows under Recent decisions.",
  "Pendaftaran diluluskan · WhatsApp kelulusan dihantar ke WhatsApp": "Registration approved · approval WhatsApp sent to WhatsApp",
  "WhatsApp kelulusan akan dihantar ke {phone} (antara 08:00–22:00).":
    "The approval WhatsApp will be sent to {phone} (between 08:00–22:00).",
  "tidak dihantar": "not sent",
  "WhatsApp pendaftaran: {s}.": "Sign-up WhatsApp: {s}.",
  "Password pertama: sama dengan ID Staff": "First password: the same as the Staff ID",
  "Tiada WhatsApp dihantar — sila berikan butiran log masuk kepada mereka sendiri.":
    "No WhatsApp is sent — please give them their login details yourself.",
  "Tiada WhatsApp butiran log masuk dihantar — sila berikan butiran log masuk kepada mereka sendiri.":
    "No login-details WhatsApp is sent — please give them their login details yourself.",
  "Tiada WhatsApp dihantar — berikan butiran log masuk kepada mereka sendiri.":
    "No WhatsApp is sent — give them their login details yourself.",
  "Tiada WhatsApp dihantar — berikan butiran log masuk kepada affiliate sendiri.":
    "No WhatsApp is sent — give the affiliate their login details yourself.",
  "ID Staff ({id}) dijana automatik; password pertama sama dengan ID Staff.":
    "The Staff ID ({id}) is generated automatically; the first password is the same as the Staff ID.",
  "{label} boleh login serta-merta dan tukar password kemudian.": "{label} can log in at once and change the password later.",
  "Akaun belum aktif. Sediakan link TikTok mereka, kemudian tekan \"Aktifkan\" untuk buka dashboard.":
    "The account is not active yet. Set up their TikTok links, then press \"Aktifkan\" to open the dashboard.",
  "Affiliate belum aktif — sediakan link TikTok mereka, kemudian tekan \"Aktifkan\" untuk buka dashboard.":
    "The affiliate is not active yet — set up their TikTok links, then press \"Aktifkan\" to open the dashboard.",
  "Dashboard mereka akan terbuka. Tiada WhatsApp dihantar — maklumkan affiliate sendiri. Pastikan link TikTok sudah disediakan.":
    "Their dashboard will open. No WhatsApp is sent — tell the affiliate yourself. Make sure the TikTok links are set up.",
  "Sebaik sahaja ia siap, dashboard akan terbuka secara automatik.": "As soon as it is ready, the dashboard opens automatically.",
  "Klik Add Affiliate untuk daftar affiliate baharu. Mereka terus boleh login dengan ID Staff (password pertama sama dengan ID Staff). Tiada WhatsApp dihantar — berikan butiran log masuk kepada mereka sendiri.":
    "Click Add Affiliate to register a new affiliate. They can log in at once with their Staff ID (the first password is the same as the Staff ID). No WhatsApp is sent — give them their login details yourself.",
  "Masukkan Device ID sahaja. Hanya empat mesej akaun dihantar: pengesahan pendaftaran kepada pendaftar, amaran pendaftaran baharu kepada nombor admin, notis kelulusan kepada pendaftar, dan mesej ujian admin. Butiran log masuk tidak pernah dihantar melalui WhatsApp.":
    "Enter the Device ID only. Only four account messages are sent: the sign-up confirmation to the registrant, the new-registration alert to the admin numbers, the approval notice to the registrant, and the admin's test message. Login details are never sent on WhatsApp.",
  "Notifikasi WhatsApp akaun gagal: {why}": "Account WhatsApp notification failed: {why}",
  "Perlindungan nombor: maksimum {n} nombor baharu sehari, maksimum {total} mesej akaun sehari (selain amaran admin), jarak 20–60 saat antara nombor baharu, notis kelulusan dihantar 08:00–22:00 sahaja. Nombor admin di bawah dikecualikan.":
    "Number protection: at most {n} new numbers a day, at most {total} account messages a day (admin alerts not counted), 20–60 s between new numbers, approval notices sent 08:00–22:00 only. The admin numbers below are exempt.",
  "Device bersambung": "Device connected",
  "Device tidak sedia:": "Device not ready:",
  "Dihantar ke WhatsApp.": "Sent to WhatsApp.",
  "Semak {to} di WhatsApp.": "Check {to} on WhatsApp.",
  "Dalam giliran:": "Queued:",
  "Tidak dihantar:": "Not sent:",
  "Ke halaman log masuk": "Go to the login page",
  "Pendaftaran gagal.": "Sign-up failed.",
  "Peranan mesti marketer atau affiliate.": "The role must be marketer or affiliate.",
  "Nama dan No WhatsApp diperlukan.": "Name and WhatsApp number are required.",
  "Terlalu banyak pendaftaran dari sambungan ini. Sila cuba lagi kemudian.":
    "Too many sign-ups from this connection. Please try again later.",
  "Affiliate ini sedang menunggu kelulusan admin.": "This affiliate is waiting for admin approval.",
  "Pendaftaran affiliate ini tidak diluluskan oleh admin.": "This affiliate's registration was not approved by the admin.",

  // ── TikTok Shop install claim page (/tiktok-shop/claim) ──
  "Sambung TikTok Shop": "Connect TikTok Shop",
  "Pemasangan app dibatalkan di TikTok Shop.": "The app installation was cancelled on TikTok Shop.",
  "App TikTok Shop belum dikonfigurasi di server. Cuba lagi kemudian.":
    "The TikTok Shop app is not configured on the server yet. Try again later.",
  "TikTok Shop menolak kod kebenaran (mungkin sudah tamat tempoh). Pasang semula app, atau sambung dari tab Sambungan.":
    "TikTok Shop refused the authorization code (it may have expired). Reinstall the app, or connect from the Connections tab.",
  "Tidak dapat membaca kedai yang dibenarkan dari TikTok Shop. Sila cuba lagi.":
    "Couldn't read the authorized shops from TikTok Shop. Please try again.",
  "Akaun Seller Center ini tidak membenarkan sebarang kedai kepada app.":
    "This Seller Center account did not authorize any shop for the app.",
  "Pautan pemasangan tidak lengkap.": "The installation link is incomplete.",
  "Sambung dari Sambungan": "Connect from Connections",
  "Sambungan TikTok Shop gagal.": "TikTok Shop connection failed.",
  "Pautan ini sudah tamat tempoh (30 minit) atau sudah digunakan.":
    "This link has expired (30 minutes) or has already been used.",
  "kedai anda": "your shop",
  "Anda log masuk sebagai": "You are logged in as",
  "Pilih brand yang memiliki kedai": "Choose the brand that owns the shop",
  "Pautan sah sehingga {time}.": "Link valid until {time}.",
  "Kedai TikTok Shop hanya boleh disambung ke akaun": "A TikTok Shop shop can only be connected to a",
  "(BRD-###). Anda log masuk sebagai {who}.": "account (BRD-###). You are logged in as {who}.",
  "Kedai ini sudah disambung ke brand lain ({who}). Putuskan sambungan di sana dahulu.":
    "This shop is already connected to another brand ({who}). Disconnect it there first.",
  "Sambung kedai ini?": "Connect this shop?",
  "Sambungkan kedai": "Connect the shop",
  "ke": "to",
  "Penjual": "Seller",
  "Kedai dibenarkan": "Authorized shops",
  "{shop} dipaparkan dahulu; tukar di tab Sambungan.": "{shop} is shown first; change it in the Connections tab.",
  "Anda (admin {name}) sedang mengurus brand ini.": "You (admin {name}) are managing this brand.",
  "Data kedai DEMO brand ini akan diganti dengan data sebenar dari kedai ini.":
    "This brand's sample shop data will be replaced with real data from this shop.",
  "Analitik kedai sahaja (GMV, LIVE, video, produk) — tiada pesanan, kewangan atau data pembeli.":
    "Shop analytics only (GMV, LIVE, videos, products) — no orders, finance or buyer data.",
  "Sambungan gagal.": "Connection failed.",
  "Menyambung & menarik data…": "Connecting & pulling data…",
  "Ya, sambung kedai ini": "Yes, connect this shop",
  "Batal": "Cancel",
  "Gagal.": "Failed.",
  "Pilih brand": "Select brand",
  "— Pilih brand —": "— Select brand —",
  "Teruskan sebagai brand ini": "Continue as this brand",
  "Brand tidak dijumpai.": "Brand not found.", // /api/admin/act-as-brand error shown by the admin picker
  "Log keluar & log masuk sebagai brand": "Log out & log in as the brand",
  "Bajet hampir habis (LIVE)": "Budget almost used (LIVE)",
  "Spend {spend} daripada bajet {budget} ({pct}%) · ROI {roi} vs sasaran {target}": "Spend {spend} of budget {budget} ({pct}%) · ROI {roi} vs target {target}",
  "Naikkan bajet harian kempen LIVE ini supaya iklan tidak berhenti semasa LIVE masih berjalan.": "Raise this LIVE campaign's daily budget so the ads don't stop while the LIVE is still running.",
  // REPORT Affiliate + Tetapkan nama
  "Akaun TikTok tidak sah.": "Invalid TikTok account.",
  "Affiliate ini bukan affiliate brand anda.": "This affiliate isn't one of your brand's affiliates.",
  "Pilih affiliate atau tulis nama.": "Choose an affiliate or type a name.",
  "Nama terlalu panjang (maksimum 80 aksara).": "Name too long (80 characters max).",
  // First-sync progress (Sambungan bars + banner)
  "Tidak dapat membaca status sync.": "Could not read the sync status.",
  "Kemas kini sedang berjalan — data TTAM akan muncul dalam beberapa minit.": "An update is already running — TTAM data will appear in a few minutes.",
  "Tiada akaun iklan dipadankan lagi — akaun iklan GMV Max dipadankan ikut kedai TikTok Shop di tab Sambungan.": "No ad account linked yet — GMV Max ad accounts are matched by TikTok Shop in the Connections tab.",
  "Tiada akaun iklan dipadankan lagi — pilih akaun iklan di tab Sambungan.": "No ad account linked yet — pick an ad account in the Connections tab.",
  "Tiada akaun iklan dipadankan lagi": "No ad account linked yet",
  "ROI target salinan mesti 0.1–100.": "The copy's ROI target must be 0.1–100.",
  "Perubahan ROI target mesti nombor bulat -90% hingga +300% (bukan 0).": "The ROI target change must be a whole number from -90% to +300% (not 0).",
  "Salin & Bina Semula untuk kempen ini masih berjalan — tunggu tugasan itu selesai.": "A Copy & Rebuild of this campaign is still running — wait for that task to finish.",
  "ROI target kempen sumber tidak diketahui — tetapkan ROI target salinan.": "The source campaign's ROI target is unknown — set the copy's ROI target.",
  "Kempen sumber tidak aktif — Salin & Bina Semula hanya untuk kempen yang sedang berjalan.": "The source campaign is not active — Copy & Rebuild only runs on campaigns that are running.",
  "Maksimum 100 pelan dalam satu batch.": "Maximum 100 plans per batch.",
  "Maksimum 300 produk dalam satu batch.": "Maximum 300 products per batch.",
  "Akaun iklan ini masih dalam semakan TikTok — salinan ke akaun ini akan gagal sehingga diluluskan.": "This ad account is still under TikTok review — copies to it will fail until it is approved.",
  "Akaun iklan ini tidak aktif di TikTok (disekat atau ditolak) — salinan ke akaun ini akan gagal.": "This ad account isn't active on TikTok (blocked or rejected) — copies to it will fail.",
  "Tiada kebenaran pada akaun iklan ini — sambung semula akaun iklan TikTok di tab Sambungan.": "No permission on this ad account — reconnect the TikTok ad account in the Connections tab.",
  "Terlalu banyak permintaan ke TikTok — cuba semula sebentar lagi.": "Too many requests to TikTok — try again in a moment.",
  "Sambungan TikTok tamat atau dibatalkan — sambung semula akaun iklan di tab Sambungan.": "The TikTok connection expired or was revoked — reconnect the ad account in the Connections tab.",
  "Akaun iklan sasaran masih dalam semakan TikTok — tunggu sehingga diluluskan, kemudian cuba semula.": "The target ad account is still under TikTok review — wait until it is approved, then try again.",
  "Akaun iklan sasaran disekat atau dibekukan oleh TikTok — semak status akaun di TikTok Ads Manager.": "TikTok has blocked or frozen the target ad account — check its status in TikTok Ads Manager.",
  "Baki akaun iklan tidak mencukupi — tambah dana di TikTok Ads Manager.": "Not enough ad account balance — add funds in TikTok Ads Manager.",
  "Kebenaran Spark untuk siaran ini tamat tempoh atau dibatalkan — minta kod kebenaran baharu daripada pemilik video (Aset → Spark Ads).": "The Spark authorization for this post has expired or was revoked — ask the video owner for a new authorization code (Assets → Spark Ads).",
  "Identiti (akaun TikTok) tidak wujud atau tiada kebenaran dalam akaun iklan ini — pilih identiti lain.": "The identity (TikTok account) doesn't exist or has no permission in this ad account — pick another identity.",
  "Video tidak dijumpai atau masih diproses dalam akaun iklan ini — cuba semula selepas beberapa minit.": "The video wasn't found or is still processing in this ad account — try again in a few minutes.",
  "Gambar atau kulit video tidak sah untuk akaun iklan ini.": "The image or video cover isn't valid for this ad account.",
  "Pixel tidak wujud atau tiada kebenaran dalam akaun iklan ini — pilih pixel lain.": "The pixel doesn't exist or has no permission in this ad account — pick another pixel.",
  "Acara ini belum wujud pada Pixel — pasang kod Pixel dan pastikan acara itu pernah diterima di Events Manager, atau pilih acara lain.": "This event doesn't exist on the Pixel yet — install the Pixel code and make sure the event has been received in Events Manager, or choose another event.",
  "Acara penukaran ini tidak diterima TikTok untuk objektif ini — pilih acara lain.": "TikTok doesn't accept this conversion event for this objective — choose another event.",
  "Siaran ini ada pautan produk TikTok Shop dan tidak boleh digunakan untuk objektif ini — pilih siaran lain atau guna video.": "This post has a TikTok Shop product link and can't be used for this objective — pick another post or use a video.",
  "Kami tidak dapat sahkan acara Pixel ini. Pilih acara yang Pixel anda pernah terima (Events Manager: Ready for campaign); jika belum, TikTok akan menolak ad group.": "We can't confirm this Pixel's events. Choose an event your Pixel has received (Events Manager: Ready for campaign); if it hasn't, TikTok will reject the ad group.",
  "Instant Page atau borang tidak wujud dalam akaun iklan ini — pilih halaman lain.": "The Instant Page or form doesn't exist in this ad account — pick another page.",
  "Audiens tidak wujud atau tamat dalam akaun iklan ini.": "The audience doesn't exist or has expired in this ad account.",
  "Bajet di bawah minimum TikTok — naikkan bajet.": "The budget is below TikTok's minimum — raise the budget.",
  "Bida atau ROAS sasaran di luar julat yang dibenarkan TikTok.": "The bid or target ROAS is outside the range TikTok allows.",
  "Nama ini sudah digunakan — tukar nama.": "This name is already used — change the name.",
  "Nama terlalu panjang.": "The name is too long.",
  "Masa jadual tidak sah (mungkin sudah lepas) — pilih masa baharu.": "The schedule time isn't valid (it may have passed) — pick a new time.",
  "TikTok tidak lagi menerima tetapan ini untuk jenis kempen ini — cipta semula sebagai Smart+.": "TikTok no longer accepts this setting for this campaign type — recreate it as Smart+.",
  "Produk atau video ini tidak aktif atau tiada stok — pilih produk atau video lain.": "This product or video isn't active or is out of stock — pick another product or video.",
  "Bajet atau bida sudah diubah terlalu kerap hari ini — cuba lagi esok.": "The budget or bid has been changed too many times today — try again tomorrow.",
  "Iklan yang dipilih tiada lagi dalam kempen ini — muat semula senarai iklan.": "The ads you picked are no longer in this campaign — reload the ad list.",
  "Identiti tersuai ini dicipta dalam akaun sasaran dahulu (nama dan avatar yang sama; nama yang sudah ada digunakan semula).": "This custom identity is created in the target account first (same name and avatar; an existing one with that name is reused).",
  "Identiti tersuai ini tiada dalam akaun sasaran — pilih identiti lain, atau cipta identiti yang sama di sana.": "This custom identity is not in the target account — choose another identity, or create the same identity there.",
  "Borang segera ini tiada dalam akaun sasaran — pilih borang akaun ini, atau kongsi borang yang sama melalui Business Center.": "This instant form is not in the target account — choose a form of this account, or share the same form through Business Center.",
  "Instant Page ini tiada dalam akaun sasaran — pilih Instant Page akaun ini.": "This Instant Page is not in the target account — choose an Instant Page of this account.",
  "Halaman ini tidak dijumpai dalam akaun sumber — pilih halaman akaun sasaran.": "This page was not found in the source account — choose a page of the target account.",
  "Akaun ini tiada borang segera — cipta borang atau kongsi borang melalui Business Center dahulu.": "This account has no instant form — create a form or share one through Business Center first.",
  "Akaun ini tiada Instant Page — cipta Instant Page dalam akaun ini dahulu.": "This account has no Instant Page — create an Instant Page in this account first.",
  "Akaun ini tiada Instant Page atau borang segera — cipta dahulu.": "This account has no Instant Page or instant form — create one first.",
  "Ad group ini guna kos terendah (tiada bida) — bida salinan tidak digunakan.": "This ad group uses lowest cost (no bid) — the copy's bid is not used.",
  "Sasaran automatik Smart+ — jantina dan umur salinan dihantar sebagai cadangan audiens sahaja.": "Smart+ automatic targeting — the copy's gender and age are sent as audience suggestions only.",
  "Sasaran automatik Smart+ hanya menerima umur 18+ atau 25+ — umur salinan tidak digunakan.": "Smart+ automatic targeting only takes age 18+ or 25+ — the copy's age is not used.",
  "Sasaran automatik Smart+ tidak menerima jantina — jantina salinan tidak digunakan.": "Smart+ automatic targeting does not take gender — the copy's gender is not used.",
  "Kempen Carian tidak boleh disalin sebagai Smart+.": "Search campaigns can't be copied as Smart+.",
  "Kempen Jualan Produk (katalog / kedai) belum boleh disalin sebagai Smart+ di sini.": "Product Sales campaigns (catalog / shop) can't be copied as Smart+ here yet.",
  "Hanya kempen Manual Jualan, Penukaran laman web, Prospek atau Aplikasi boleh disalin sebagai Smart+.": "Only Manual Sales, Website conversions, Lead or App campaigns can be copied as Smart+.",
  "Ad group ini tiada lagi dalam kempen ini.": "This ad group is no longer in this campaign.",
  "Kempen ini tiada ad group dengan iklan untuk disalin.": "This campaign has no ad group with ads to copy.",
  "Label tidak boleh kosong.": "Label can't be empty.",
  "Video ini sudah dipadam dari Pustaka Video.": "This video was already deleted from the Video Library.",
  "Salinan yang dikongsi melalui ID tidak boleh digunakan untuk iklan — video dimuat naik semula melalui pautan.": "The copy shared by ID can't be used for ads — the video was re-uploaded by link.",
  "Kongsi melalui ID tidak berjaya — video dimuat naik melalui pautan.": "Sharing by ID didn't work — the video was uploaded by link.",
  "TikTok menerima video tetapi tidak memulangkan ID — semak pustaka video akaun iklan.": "TikTok accepted the video but returned no ID — check the ad account's video library.",
  "Smart Fix tidak memulangkan ID tugasan.": "Smart Fix returned no task ID.",
  "Smart Fix tidak dapat disemak — sambungan TikTok tiada.": "Smart Fix couldn't be checked — the TikTok connection is missing.",
  "Smart Fix selesai tetapi TikTok tidak memulangkan ID video yang dibaiki — semak pustaka video akaun iklan.": "Smart Fix finished but TikTok returned no fixed video ID — check the ad account's video library.",
  "Smart Fix TikTok gagal membaiki video ini.": "TikTok Smart Fix could not fix this video.",
  "Masukkan sasaran ROAS antara 0.01 dan 1000.": "Enter a ROAS target between 0.01 and 1000.",
  "ROAS Minimum perlukan Bajet Harian Dinamik — tukar jenis bajet, atau pilih Nilai Tertinggi.": "Minimum ROAS needs a Dynamic Daily Budget — change the budget type, or choose Highest Value.",
  "Pixel ini belum layak untuk Nilai (ROAS) — TikTok perlukan sekurang-kurangnya 20 pembelian yang menghantar nilai & mata wang dalam 7 hari berturut-turut.": "This Pixel doesn't qualify for Value (ROAS) yet — TikTok needs at least 20 purchases that send value & currency within 7 consecutive days.",
  "Pilih Pixel dan acara penukaran dahulu.": "Choose a Pixel and conversion event first.",
  "Strategi bida ini tidak tersedia untuk Pixel ini — pilih strategi lain.": "This bid strategy isn't available for this Pixel — choose another one.",
  "Manual: ROAS Minimum perlukan CBO dengan Bajet Harian di langkah Kempen — atau pilih Nilai Tertinggi.": "Manual: Minimum ROAS needs CBO with a Daily Budget in the Campaign step — or choose Highest Value.",
  "Nilai (ROAS) perlukan acara pembelian (Shopping Complete / Complete Payment) — tukar Acara Penukaran.": "Value (ROAS) needs a purchase event (Shopping Complete / Complete Payment) — change the Conversion Event.",
};

/** GMV Max sync step labels (lib/tiktokSync.ts) → English. Shop sync labels are already English and stay as-is. */
const ADS_STEP_LABELS: [string, string][] = [
  ["Status kreatif", "Creative status"],
  ["Kempen LIVE", "LIVE campaigns"],
  ["Kempen Product", "Product campaigns"],
  ["Room LIVE", "LIVE rooms"],
  ["LIVE ikut jam", "LIVE by hour"],
  ["Produk", "Products"],
  ["Kreatif", "Creatives"],
];

/**
 * Composed / stored messages: regex over the whole part → English ($1… = captured parts).
 * Only the matched part is replaced, so a prefix pattern keeps the rest (TikTok's own message,
 * request_id …) untouched. First match wins — specific patterns come before generic ones.
 */
export const EN_SERVER_PATTERNS: [RegExp, string][] = [
  // Salin Iklan pre-send check (lib/adsCopy.ts preSendChecks) — "<account> · <this>"
  [/^Kebenaran Spark siaran (\d+) tamat pada ([\d/]+) \(kurang 3 hari lagi\) — iklan salinan akan berhenti selepas itu; minta kod kebenaran baharu lebih awal\.$/, "The Spark authorization for post $1 ends on $2 (less than 3 days away) — the copied ads will stop after that; ask for a new authorization code early."],
  [/^Kebenaran Spark siaran (\d+) tamat pada ([\d/]+) — minta kod kebenaran baharu daripada pemilik video \(Aset → Spark Ads\)\.$/, "The Spark authorization for post $1 ended on $2 — ask the video owner for a new authorization code (Assets → Spark Ads)."],
  // Salin Iklan (lib/adsCopy.ts) — "<account> · <campaign> · <message>"; each part translates on its own
  [/^Bajet ad group "(.+)" \(([A-Z]{3} [\d.]+)\) melebihi bajet kempen \(([A-Z]{3} [\d.]+)\) — TikTok menghadkan belanja kepada bajet kempen; penghantaran boleh terjejas\.$/, 'Ad group "$1" budget ($2) is above the campaign budget ($3) — TikTok caps spend at the campaign budget; delivery may suffer.'],
  [/^Maksimum (\d+) kempen sekali gus\.$/, "Up to $1 campaigns at once."],
  [/^Maksimum (\d+) akaun sasaran\.$/, "Up to $1 target accounts."],
  // Salin Bahan (lib/adsMaterial.ts) and Business Center assets (lib/adsBc.ts)
  [/^Maksimum (\d+) akaun iklan sasaran\.$/, "Up to $1 target ad accounts."],
  [/^Akaun sumber ada lebih daripada (\d+) video — Salin Bahan menyalin semua video; ini melebihi had satu tugasan\.$/, "The source account has more than $1 videos — Material Copy copies every video; this is over one task's limit."],
  [/^Terlalu banyak salinan \((\d+)\) — maksimum (\d+) setiap tugasan\. Kurangkan akaun sasaran\.$/, "Too many copies ($1) — max $2 per task. Use fewer target accounts."],
  [/^Terlalu banyak salinan \((\d+)\) — maksimum (\d+) sekali gus\. Kurangkan akaun sasaran\.$/, "Too many copies ($1) — max $2 at once. Use fewer target accounts."],
  // Pustaka Video push (lib/adsVideos.ts)
  [/^Fail melebihi (\d+) MB\.$/, "File exceeds $1 MB."],
  [/^Storan (\d+) GB penuh — padam video lama dahulu\.$/, "$1 GB storage is full — delete old videos first."],
  // Create Ad — Value (ROAS) eligibility read failed (lib/adsWizard.ts vboCheck)
  [/^Tidak dapat menyemak kelayakan Nilai \(ROAS\) dengan TikTok: (.+)$/s, "Couldn't check Value (ROAS) eligibility with TikTok: $1"],
  [/^Maksimum (\d+) tolakan setiap tugasan \(video × akaun iklan\)\.$/, "Up to $1 pushes per task (video × ad account)."],
  [/^Smart Fix TikTok gagal membaiki video ini: (.+)$/s, "TikTok Smart Fix could not fix this video: $1"],
  [/^Smart Fix tidak dapat disemak: (.+)$/s, "Smart Fix could not be checked: $1"],
  [/^Smart Fix tidak selesai dalam (\d+) minit — semak pustaka video akaun iklan di TikTok\.$/, "Smart Fix did not finish within $1 minutes — check the ad account's video library in TikTok."],
  [/^Maksimum (\d+) akaun iklan setiap permintaan\.$/, "Up to $1 ad accounts per request."],
  [/^Maksimum (\d+) pasangan setiap permintaan\.$/, "Up to $1 pairs per request."],
  [/^Maksimum (\d+) akaun iklan sekali gus\.$/, "Up to $1 ad accounts at once."],
  [/^Maksimum (\d+) salinan sekali gus \(sekarang (\d+)\)\.$/, "Up to $1 copies at once (now $2)."],
  [/^Maksimum (\d+) ad group\.$/, "Up to $1 ad groups."],
  [/^Mata wang (\S+) — hanya akaun (\S+) boleh menerima salinan\.$/, "Currency $1 — only $2 accounts can receive copies."],
  [/^Terlalu banyak langkah \((\d+)\) — kurangkan kempen, akaun atau salinan \(maksimum (\d+)\)\.$/, "Too many steps ($1) — use fewer campaigns, accounts or copies (max $2)."],
  [/^Kempen ini ada (\d+) ad group — maksimum (\d+)\.$/, "This campaign has $1 ad groups — max $2."],
  [/^Ad group "(.+)" ada (\d+) iklan — maksimum (\d+)\.$/, "Ad group \"$1\" has $2 ads — max $3."],
  [/^Ad group "(.+)" tiada bajet sendiri — salin ke kempen CBO atau Kempen baharu\.$/, "Ad group \"$1\" has no budget of its own — copy it into a CBO campaign or a New campaign."],
  [/^Ad group "(.+)" guna bajet sepanjang hayat — jadual tersuai perlukan tarikh tamat\.$/, "Ad group \"$1\" uses a lifetime budget — a custom schedule needs an end date."],
  [/^Jadual ad group "(.+)" sudah tamat — guna Salin Tersuai dengan jadual sendiri\.$/, "Ad group \"$1\"'s schedule has ended — use Custom Copy with its own schedule."],
  [/^Identiti "(.+)" tiada dalam akaun ini — sambungkan identiti itu dahulu\.$/, "Identity \"$1\" isn't in this account — connect that identity first."],
  [/^Akaun ini tiada Pixel "(.+)" — sediakan Pixel dalam akaun sasaran dahulu\.$/, "This account has no Pixel \"$1\" — set up the Pixel in the target account first."],
  [/^Tetapan (\S+) khusus akaun sumber — salin ke akaun yang sama sahaja\.$/, "Setting $1 belongs to the source account — copy to the same account only."],
  [/^Iklan "(.+)" tiada kreatif untuk disalin\.$/, "Ad \"$1\" has no creative to copy."],
  [/^Audiens tiada: (.+) — dibuang dari salinan\.$/, "Audiences not found: $1 — removed from the copy."],
  [/^(\d+) ad group Smart Creative\/ACO tidak disalin \(TikTok membina iklannya sendiri\)\.$/, "$1 Smart Creative/ACO ad groups not copied (TikTok builds their ads itself)."],
  [/^1 ad group Smart Creative\/ACO tidak disalin \(TikTok membina iklannya sendiri\) — guna "Salin sebagai Smart\+" untuk membinanya semula\.$/, "1 Smart Creative/ACO ad group not copied (TikTok builds its ads itself) — use \"Copy as Smart+\" to rebuild it."],
  [/^1 ad group Smart Creative\/ACO tidak disalin \(TikTok membina iklannya sendiri\)\.$/, "1 Smart Creative/ACO ad group not copied (TikTok builds its ads itself)."],
  [/^(\d+) ad group Smart Creative\/ACO tidak disalin \(TikTok membina iklannya sendiri\) — guna "Salin sebagai Smart\+" untuk membinanya semula\.$/, "$1 Smart Creative/ACO ad groups not copied (TikTok builds their ads itself) — use \"Copy as Smart+\" to rebuild them."],
  [/^Ad group "(.+)" tiada iklan — tidak disalin\.$/, "Ad group \"$1\" has no ads — not copied."],
  [/^(\d+) salinan$/, "$1 copies"],
  // Edit iklan: a patch_update body with a field TikTok refuses in patch mode (lib/adsManualEdit.ts)
  [/^Permintaan kemas kini iklan tidak sah \(medan tidak dibenarkan dalam mod patch: (.+)\)\. Tiada apa dihantar\.$/, "Invalid ad update request (fields not allowed in patch mode: $1). Nothing was sent."],
  // Cipta kempen: minimum ad group daily budget (lib/adsTtamCreate.ts)
  [/^Bajet minimum TikTok ialah (.+) sehari\.$/, "TikTok's minimum budget is $1 a day."],
  [/^Muat naik gagal \(HTTP (\d+)\)$/, "Upload failed (HTTP $1)"],
  [/^ID siaran mesti nombor sahaja: (.+)$/, "Post IDs must be numbers only: $1"],
  // Batch Cipta (lib/adsBatchCreate.ts) — "<account> · <message>"; each part translates on its own
  [/^Maksimum (\d+) akaun iklan\.$/, "Up to $1 ad accounts."],
  [/^Salinan setiap akaun: 1–(\d+)\.$/, "Copies per account: 1–$1."],
  [/^Maksimum (\d+) salinan sekali gus\.$/, "Up to $1 copies at once."],
  [/^Mata wang (\S+) — hanya akaun (\S+) boleh ditambah\.$/, "Currency $1 — only $2 accounts can be added."],
  [/^Audiens tiada dalam akaun ini \((.+)\) — buang audiens itu untuk akaun ini\.$/, "Audiences not in this account ($1) — remove them for this account."],
  [/^Lokasi tidak disokong \((.+)\) — buang lokasi itu atau buang akaun ini\.$/, "Locations not supported ($1) — remove them or remove this account."],
  [/^Terlalu banyak langkah \((\d+)\) — kurangkan salinan atau video \(maksimum (\d+)\)\.$/, "Too many steps ($1) — use fewer copies or videos (max $2)."],
  [/^Siaran Spark \(kod kebenaran\) (.*?)belum dibenarkan dalam akaun iklan ini — buang akaun ini atau masukkan kod kebenaran di TikTok Ads Manager dahulu\.$/,
    "Spark posts (authorization code) $1aren't authorized in this ad account — remove this account or enter the authorization code in TikTok Ads Manager first."],
  [/^Akaun TikTok (.*?)tidak dipautkan dalam akaun iklan ini — siaran TikTok yang dipilih hanya boleh diiklankan oleh akaun itu\. Buang akaun ini atau pautkan akaun TikTok itu dahulu\.$/,
    "TikTok account $1isn't linked in this ad account — the selected TikTok posts can only be advertised by that account. Remove this account or link that TikTok account first."],
  [/^Bajet sepanjang hayat minimum TikTok untuk (\d+) hari ialah (.+) \((.+) × (\d+)\)\.$/, "TikTok's minimum lifetime budget for $1 days is $2 ($3 × $4)."],
  // Auto Rules: Copy & Rebuild protection days (lib/adsRuleEngine.ts)
  [/^Hari perlindungan Salin & Bina Semula sehingga (\S+)\.$/, "Copy & Rebuild protection days until $1."],
  // Copy & Rebuild protection days (lib/adsBatch.ts)
  [/^Kempen ini hasil Salin & Bina Semula dan dilindungi sehingga (\S+)\.$/, "This campaign was made by Copy & Rebuild and is protected until $1."],
  // TikTok Shop refresh-token refusal (reauth_reason)
  [/^Token TikTok Shop ditolak semasa dibaharu: (.*) \(kod (-?\d+)\)$/, "TikTok Shop refused the token while refreshing it: $1 (code $2)"],
  [/^Token TikTok Shop ditolak semasa dibaharu: /, "TikTok Shop refused the token while refreshing it: "],
  // Ad-account listing (accounts_error / accounts_info, lib/adsAccounts.ts)
  [/^TikTok menolak senarai akaun iklan: (.*) \(kod (-?\d+)/, "TikTok refused the ad account list: $1 (code $2"],
  [/^TikTok menolak senarai akaun iklan: /, "TikTok refused the ad account list: "],
  [/^Senarai kedai GMV Max \((.*?)\): (.*) \(kod (-?\d+)/, "GMV Max shop list ($1): $2 (code $3"],
  [/^Senarai kedai GMV Max \((.*?)\): /, "GMV Max shop list ($1): "],
  [/^advertiser\/get: 1 akaun iklan/, "advertiser/get: 1 ad account"],
  [/^advertiser\/get: (\d+) akaun iklan/, "advertiser/get: $1 ad accounts"],
  [/^advertiser\/get gagal; (\d+) ID akaun dari token$/, "advertiser/get failed; $1 account IDs from the token"],
  [/^1 kedai GMV Max \((\d+) boleh dipilih\)$/, "1 GMV Max shop ($1 selectable)"],
  [/^(\d+) kedai GMV Max \((\d+) boleh dipilih\)$/, "$1 GMV Max shops ($2 selectable)"],
  [/^1 kedai GMV Max$/, "1 GMV Max shop"],
  [/^(\d+) kedai GMV Max$/, "$1 GMV Max shops"],
  [/^(\d+) dipadankan dengan kedai anda$/, "$1 matched to your shop"],
  [/^\+(\d+) dari Business Center$/, "+$1 from Business Center"],
  [/^Zon waktu \/ mata wang akaun iklan: (.*) \(kod (-?\d+)/, "Ad account time zone / currency: $1 (code $2"],
  [/^Zon waktu \/ mata wang akaun iklan: /, "Ad account time zone / currency: "],
  // "Beg Kuning" post snapshot (tiktok_gmv_post_daily.error): one refused identity batch
  [/^kumpulan (\d+): (.*) \(kod (-?\d+)/, "batch $1: $2 (code $3"],
  [/^kumpulan (\d+): /, "batch $1: "],
  // Per-account history step that ran out of time on a single day (lib/tiktokSync.ts pullHistory)
  [/^Sejarah (.*) (\d{4}-\d{2}-\d{2}): sebahagian sahaja \(masa tamat\)$/, "History $1 $2: partial only (time ran out)"],
  // GMV Max sync steps: "<label>: masa tamat", then "<label>: <TikTok's message>"
  ...ADS_STEP_LABELS.map(([bm, en]): [RegExp, string] => [new RegExp(`^${bm}: masa tamat$`), `${en}: timed out`]),
  ...ADS_STEP_LABELS.map(([bm, en]): [RegExp, string] => [new RegExp(`^${bm}: `), `${en}: `]),
  // Shop sync steps keep their English label: "<label>: masa tamat"
  [/^([A-Za-z_ ]+): masa tamat$/, "$1: timed out"],
  // GMV Max Salin & Bina Semula (lib/adsBatch.ts): a source with more hand-picked posts than a new campaign takes
  [/^Video pilihan manual: hanya 50 daripada (\d+) disalin \(had TikTok untuk kempen baharu\)$/, "Manually picked videos: only 50 of $1 copied (TikTok's limit for a new campaign)"],
  // Smart+ active-campaign quota (lib/adsSmartQuota.ts) — Salin Iklan / Batch Cipta / Cipta Iklan previews
  [/^Kuota kempen Smart\+ aktif: baki (\d+) daripada (\d+) — (\d+) salinan akan dihidupkan\. Yang melebihi baki gagal dihidupkan; hentikan sementara kempen Smart\+ lama dahulu, atau cipta salinan dalam keadaan tidak aktif\.$/, "Smart+ active campaign quota: $1 of $2 free — $3 copies will be turned on. Those over the free quota fail to turn on; pause an older Smart+ campaign first, or create the copies turned off."],
  [/^Kuota kempen Smart\+ aktif: baki (\d+) daripada (\d+) — salinan yang tidak aktif hanya boleh dihidupkan selepas ada ruang\.$/, "Smart+ active campaign quota: $1 of $2 free — copies created turned off can only be turned on once there is room."],
  // TikTok Manual sunset (lib/adsSunset.ts) — countdown warnings in Cipta Iklan / Salin Iklan previews
  [/^TikTok berhenti menerima kempen Manual \(legacy\) untuk objektif Jualan, Aplikasi dan Prospek mulai 1 Jan 2027 \((\d+) hari lagi\) — selepas tarikh itu gunakan Smart\+\.$/, "TikTok stops accepting Manual (legacy) campaigns for the Sales, App and Lead objectives from 1 Jan 2027 ($1 days left) — after that, use Smart+."],
  [/^Kempen Manual Jualan\/Prospek\/Aplikasi: TikTok berhenti menerima salinan mulai 1 Jan 2027 \((\d+) hari lagi\) — selepas itu cipta semula sebagai Smart\+\.$/, "Manual Sales/Lead/App campaign: TikTok stops accepting copies from 1 Jan 2027 ($1 days left) — after that, recreate it as Smart+."],
  // Low-balance alerts (lib/adsBalance.ts) — reading / save errors
  [/^Tiada kadar tukaran untuk ([A-Z]{3}) — tetapkan di Profil → Tukaran Mata Wang\.$/, "No exchange rate for $1 — set it in Profile → Currency Exchange."],
  [/^Had baki mesti antara RM0\.01 dan RM([\d,.]+)\.$/, "The balance floor must be between RM0.01 and RM$1."],
  [/^Had hari mesti antara 0\.1 dan ([\d.]+) hari\.$/, "The days floor must be between 0.1 and $1 days."],
  [/^Baki akaun dalam Business Center (.+?) tidak dapat dibaca: (.+)$/, "Ad account balances in Business Center $1 can't be read: $2"],
  [/^Bajet Business Center tidak dapat dibaca: (.+)$/, "The Business Center budget can't be read: $1"],
  [/^Pengguna yang menyambung TikTok tiada peranan kewangan dalam Business Center (.+?) — minta Admin BC beri peranan Finance Manager atau Finance Analyst, kemudian semak semula\.$/, "The TikTok user who connected has no finance role in Business Center $1 — ask a BC Admin to grant Finance Manager or Finance Analyst, then check again."],
  [/^Baki Business Center (.+?) tidak dapat dibaca: (.+)$/, "Business Center $1 balance can't be read: $2"],
  [/^Akaun ini dibiayai Business Center — senarai Business Center tidak dapat dibaca: (.+)$/, "This account is funded by a Business Center — the Business Center list can't be read: $1"],
  [/^Nisbah (\d+)×(\d+) tidak disokong — TikTok terima 9:16, 1:1 atau 16:9$/, "Ratio $1×$2 is not supported — TikTok accepts 9:16, 1:1 or 16:9"],
  [/^Resolusi (\d+)×(\d+) terlalu rendah — minimum (\d+)×(\d+) untuk (9:16|1:1|16:9)$/, "Resolution $1×$2 is too low — minimum $3×$4 for $5"],
  [/^Durasi ([\d.]+) saat terlalu pendek — minimum 5 saat$/, "Duration $1 s is too short — minimum 5 seconds"],
  // Lib shopJoin reason with amounts
  [/^Bajet harian kempen habis \(RM([\d.,]+) \/ RM([\d.,]+)\)$/, "Campaign daily budget used up (RM$1 / RM$2)"],
  // lib/passwordRule (server side, any minimum)
  [/^Password mesti sekurang-kurangnya (\d+) aksara\.$/, "Password must be at least $1 characters."],
  // lib/accounts phoneClashError
  [/^Nombor WhatsApp ini sudah didaftarkan sebagai (.+) \((.+)\)\. Sila log masuk, atau hubungi admin jika ingin menukar peranan\.$/,
    "This WhatsApp number is already registered as $1 ($2). Please log in, or contact the admin to change role."],
  // Generic TikTok answer + our "(kod N, request_id …)" suffix
  [/^(.*) \(kod (-?\d+)/, "$1 (code $2"],
];
