/** English for kit — key = the exact Malay text passed to t(). */
export const EN_KIT: Record<string, string> = {
  // DateBar presets + custom range inputs
  "Hari ini": "Today",
  "Semalam": "Yesterday",
  "7 hari": "7 days",
  "30 hari": "30 days",
  "Bulan ini": "This month",
  "Bulan lepas": "Last month",
  "Dari tarikh": "From date",
  "Data kreatif disimpan {n} hari": "Creative data is kept for {n} days",
  "Sebelum {d}: data kreatif ikut bulan penuh": "Before {d}: creative data is by whole month",
  "Sejarah status disimpan {n} hari": "Status history is kept for {n} days",
  "Hingga tarikh": "To date",

  // Fetching / status blocks
  "Gagal memuatkan data.": "Failed to load data.",
  "Sambungan terputus, atau penyekat iklan pelayar menyekat permintaan ini. Cuba lagi.": "Connection lost, or the browser's ad blocker blocked this request. Try again.",
  "Cuba lagi": "Try again",
  "Memuatkan": "Loading",
  "Belum disambung": "Not connected",
  "Menunggu kelulusan app TikTok — sambungan akan dibuka sebaik diluluskan. Data akan muncul di sini secara automatik selepas akaun iklan disambung.":
    "Waiting for TikTok app approval — connecting opens as soon as it is approved. Data will appear here automatically once an ad account is connected.",
  "Sambung akaun iklan GMV Max anda untuk melihat data ini secara automatik.":
    "Connect your GMV Max ad account to see this data automatically.",
  "Pergi ke Sambungan": "Go to Connections",

  // Sync stamp
  "Data TikTok dikemas kini {at}": "TikTok data updated {at}",
  "· kemas kini terakhir ada ralat": "· last sync had an error",

  // Range notes
  "Akaun TikTok yang disambung tiada akaun iklan GMV Max — tiada data untuk ditarik. Semak tab Sambungan.":
    "The connected TikTok account has no GMV Max ad account — there is no data to pull. Check the Connections tab.",
  "Tiada akaun iklan dipilih — tandakan akaun iklan & kedai anda di tab Sambungan.":
    "No ad account selected — tick your ad accounts & shop in the Connections tab.",
  "Sedang tarik sejarah data… (90 hari terakhir, sedikit demi sedikit setiap ~10 minit)":
    "Pulling data history… (last 90 days, a little at a time every ~10 min)",
  "Data bermula {d}.": "Data starts {d}.",
  "Data bermula {d} — hari sebelum itu tiada data TikTok.": "Data starts {d} — days before that have no TikTok data.",

  // KPI deltas
  "Berbanding tempoh sebelum yang sama panjang": "Compared with the previous period of the same length",
  "vs tempoh sebelum": "vs previous period",
  "tiada data tempoh sebelum": "no data for previous period",

  // DataTable
  "Tiada data dalam julat tarikh ini.": "No data in this date range.",
  "Senarai dipotong: {a} baris teratas daripada {b}. Angka di halaman ini hanya untuk baris yang dipaparkan — pilih julat tarikh yang lebih pendek.": "List cut: top {a} rows of {b}. The figures on this page cover only the listed rows — pick a shorter date range.",
  "Jumlah": "Total",
  "Termasuk akaun iklan yang ditukar ke RM pada kadar tetap ({rates})": "Includes ad accounts converted to RM at a fixed rate ({rates})",
  "≈ Angka iklan dalam RM termasuk akaun bermata wang lain yang ditukar pada kadar tetap: {rates}.": "≈ RM ad figures include accounts in another currency, converted at a fixed rate: {rates}.",
  "Ubah di Profil → Tukaran Mata Wang": "Change it in Profile → Currency Convert",
  "Akaun iklan {cur} tidak dikira.": "{cur} ad accounts are not counted.",
  "Tetapkan kadar untuk {cur} di Profil → Tukaran Mata Wang": "Set a rate for {cur} in Profile → Currency Convert",

  // Sign up as Brand (app/registerbrand/page.tsx); "Daftar" is in en-ads
  "Daftar akaun brand": "Brand account sign-up",
  "Pendaftaran Brand": "Brand Sign Up",
  "Brand": "Brand",
  "Untuk kedai TikTok Shop Malaysia (tempatan) sahaja.": "For local TikTok Shop Malaysia stores only.",
  "Nama brand / syarikat": "Brand / company name",
  "ID login": "Login ID",
  "4–20 aksara: A–Z, 0–9, - atau _": "4–20 characters: A–Z, 0–9, - or _",
  "Password": "Password",
  "Sekurang-kurangnya 10 aksara dan tidak sama dengan ID login.": "At least 10 characters and not the same as the login ID.",
  "Ulang password": "Repeat password",
  "No WhatsApp": "WhatsApp No.",
  "cth. 0123456789": "e.g. 0123456789",
  "Kedai saya ialah kedai TikTok Shop Malaysia (tempatan)": "My store is a local TikTok Shop Malaysia store",
  "Mendaftar…": "Signing up…",
  "Sudah ada akaun?": "Already have an account?",
  "Log masuk": "Log in",
  "Password tidak sepadan.": "The passwords do not match.",
  "Pendaftaran diterima": "Registration received",
  "Pendaftaran anda sedang menunggu kelulusan admin.": "Your registration is waiting for admin approval.",
  "Anda akan dimaklumkan melalui WhatsApp bila diluluskan.": "You will be notified on WhatsApp once it is approved.",
  "Ke halaman log masuk": "Go to the login page",
  "Nombor WhatsApp ini sudah didaftarkan sebagai {role} ({id}). Sila log masuk, atau hubungi admin jika ingin menukar peranan.":
    "This WhatsApp number is already registered as {role} ({id}). Please log in, or contact the admin to change roles.",
  // POST /api/auth/register-brand errors (lib/brandSignup.ts, lib/passwordRule.ts, lib/authHits.ts)
  "Pendaftaran gagal. Sila cuba lagi.": "Sign-up failed. Please try again.",
  "Nama brand / syarikat diperlukan.": "The brand / company name is required.",
  "Nama brand / syarikat terlalu panjang (maksimum 80 aksara).": "The brand / company name is too long (maximum 80 characters).",
  "ID login diperlukan.": "The login ID is required.",
  "ID login mesti 4–20 aksara: A–Z, 0–9, - atau _.": "The login ID must be 4–20 characters: A–Z, 0–9, - or _.",
  "ID login ini tidak dibenarkan.": "This login ID is not allowed.",
  "ID login sudah digunakan.": "This login ID is already taken.",
  "No WhatsApp diperlukan.": "The WhatsApp number is required.",
  "No WhatsApp tidak sah. Contoh: 0123456789": "Invalid WhatsApp number. Example: 0123456789",
  "Pendaftaran ini untuk kedai TikTok Shop Malaysia (tempatan) sahaja.": "This sign-up is for local TikTok Shop Malaysia stores only.",
  "Password mesti sekurang-kurangnya 10 aksara.": "The password must be at least 10 characters.",
  "Password tidak boleh sama dengan ID login.": "The password cannot be the same as the login ID.",
  "Terlalu banyak pendaftaran dari sambungan ini. Sila cuba lagi kemudian.": "Too many sign-ups from this connection. Please try again later.",
};
