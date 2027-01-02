"use client";

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  Radio, FileText, BarChart3, Plug, Menu, LogOut, Settings, Loader2, RefreshCw, Copy, Download, Eye, EyeOff, Wallet,
  TrendingUp, ShoppingBag, CheckCircle2, XCircle, Info, ShieldCheck, Store, Clock, ArrowLeft, FlaskConical, Unplug, Trash2,
  Bot, Link2, ChevronDown, FileSpreadsheet, Trophy, CalendarClock, ClipboardList, List, PackageSearch, CreditCard,
  Star, ListChecks, Users, Layers, Megaphone, Gauge, History, Video, AlertTriangle, ExternalLink, Award, Search,
  CirclePlus, CopyPlus, Zap, ListTodo, Tag, FolderSearch, Film, Building2, Scan, Sparkle, MessageSquare, ChartNoAxesColumn, Lock, SlidersHorizontal,
} from "lucide-react";
import type { BrandContext } from "@/lib/brand";
import { fmtRM, fmtNum, fmtTime, fmtDate, fmtDmHm } from "@/lib/format";
import { alertDialog, confirmDialog, toast } from "@/lib/swal";
import { LangToggle, useLang, useT, useText } from "@/lib/lang";
import { MarginReminder } from "./marginNote";
import { PrivacyToggle } from "@/lib/privacy";
import type { TFn } from "@/lib/i18n";
import {
  type AdsLink, type Base, type BrandPrefsCtx, type Col, type Prev, AdsHint, Beginner, adsLink, DataTable, DateBar, ErrorBox, Frame, Kpi, Loading, Note, NotConnected,
  BrandName, DemoOn, SpendGmvChart, SyncStamp, TtamOn, WindowBar, fmtRoas, inWindow, roas, shopMain, shopMode, sum, todayMY, useBrandName,
  useJson, useRange, useWindow, winLabel, type TimeWin, prefetchJson,
} from "./kit";
import { KEEP_DAYS } from "@/lib/retentionWindows";
import { creativeBoundary } from "@/lib/creativeWindow";
import type { Room, Action } from "./tabsInsight";
import { AdsBalanceChips, AdsRoleCtx, BADGE, NotifBell, ReconnectAdsButton, tickAllFirst } from "./shellBits";
import { BillingLinks, NoAdAccountGuide } from "./billingLinks";
import { TtamLinksBlock } from "./ttamLinks";
import { BalanceAlerts } from "./balanceAlerts";
import { AccessBanner, type AccessAlert } from "./accessBanner";
import { AccLabel, CreatorAvatar } from "./avatar";
import { SwitchBrand } from "./SwitchBrand";
import { StartHere } from "./startHere";
import { NavInfo } from "./navInfo";
import { FreshnessTag, SyncBanner, SyncBars, SyncProgressProvider } from "./syncProgress";
import { type PaceChip, paceChips, paceIndex } from "./livePace";
import type { Pacing } from "@/lib/livePacing";
import { LiveAdInline, type LiveGate } from "./liveAdInline";
import { AutoAdsAll, AutoAdsCard, type AutoView } from "./autoAds";
import { LiveCardCreate, useCardCheck } from "./liveCardCreate";
import type { CardVerdict } from "@/lib/liveCardCreate";
import { liveRoas, liveRoasText } from "@/lib/liveRoas";
import { SPEND_FRESH_MIN, SPEND_STALL_MIN, burnShows, earlyRoas, stallMinutes } from "@/lib/liveCardRules";
import {
  type LivesResp, type ShopLive, ShopConnectCard, ShopFrame, ShopLiveShare, ShopLivesTab, ShopOverallSection,
  ShopProductsTab, ShopTodayCard, ShopVideosTab, accLabel, hoursMins, liveSecs, useShop,
} from "./tabsShop";

/* ── Tabs: each module loads only when its tab is opened ──────────── */

const lazy = <P,>(load: () => Promise<React.ComponentType<P>>) => dynamic<P>(load, { loading: () => <Loading /> });
const SalesDailyTab = lazy(() => import("./tabsSales").then((m) => m.SalesDailyTab));
const SalesCampaignTab = lazy(() => import("./tabsSales").then((m) => m.SalesCampaignTab));
const ProductCardTab = lazy(() => import("./tabsSales").then((m) => m.ProductCardTab));
const TtamTab = lazy(() => import("./tabsSales").then((m) => m.TtamTab));
const OverallTab = lazy(() => import("./tabsSales").then((m) => m.OverallTab));
const RankingTab = lazy(() => import("./tabsInsight").then((m) => m.RankingTab));
const BestTimeTab = lazy(() => import("./tabsInsight").then((m) => m.BestTimeTab));
const ReportingSheetTab = lazy(() => import("./tabsInsight").then((m) => m.ReportingSheetTab));
const ProductsVideosTab = lazy(() => import("./tabsInsight").then((m) => m.ProductsVideosTab));
const DataQualityTab = lazy(() => import("./tabsInsight").then((m) => m.DataQualityTab));
const CreatorsTab = lazy(() => import("./tabsInsight").then((m) => m.CreatorsTab));
const AffiliateReportTab = lazy(() => import("./tabsAffReport").then((m) => m.AffiliateReportTab));
const GmvCampaignsTab = lazy(() => import("./gmvCampaigns").then((m) => m.GmvCampaignsTab));
const LiveSheetOne = lazy(() => import("./liveSheet").then((m) => m.LiveSheetOne));
const GmvCampaignControl = lazy(() => import("./gmvCampaigns").then((m) => m.GmvCampaignControl));
const GmvReportsTab = lazy(() => import("./gmvReports").then((m) => m.GmvReportsTab));
const GmvCreateTab = lazy(() => import("./gmvCreatePage").then((m) => m.GmvCreateTab));
const GmvBatchTab = lazy(() => import("./gmvBatchPage").then((m) => m.GmvBatchTab));
const AdsControlBlock = lazy(() => import("./adsControlBlock").then((m) => m.AdsControlBlock));
const AdsCampaignsTab = lazy(() => import("./adsCampaigns").then((m) => m.AdsCampaignsTab));
const AdsCreateTab = lazy(() => import("./adsCreatePage").then((m) => m.AdsCreateTab));
const AdsCopyTab = lazy(() => import("./adsCopy").then((m) => m.AdsCopyTab));
const AssetVideosTab = lazy(() => import("./assetVideos").then((m) => m.AssetVideosTab));
const TaskLogTab = lazy(() => import("./iklan").then((m) => m.TaskLogTab));
const AdsLogTab = lazy(() => import("./adsLog").then((m) => m.AdsLogTab));
const AdsRulesTab = lazy(() => import("./ttRules").then((m) => m.AdsRulesTab));
const AdsTemplatesTab = lazy(() => import("./adsTemplates").then((m) => m.AdsTemplatesTab));
const AdsLabelsTab = lazy(() => import("./adsLabels").then((m) => m.AdsLabelsTab));
const AssetSparkTab = lazy(() => import("./assetSpark").then((m) => m.AssetSparkTab));
const AssetBindingTab = lazy(() => import("./assetBc").then((m) => m.AssetBindingTab));
const AssetPixelTab = lazy(() => import("./assetBc").then((m) => m.AssetPixelTab));
const AssetCopyTab = lazy(() => import("./assetCopy").then((m) => m.AssetCopyTab));
const GmvRulesTab = lazy(() => import("./gmvRules").then((m) => m.GmvRulesTab));
const GmvPostsTab = lazy(() => import("./gmvPosts").then((m) => m.GmvPostsTab));
const AdsAudiencesTab = lazy(() => import("./adsAudiences").then((m) => m.AdsAudiencesTab));
const AdsScorecardTab = lazy(() => import("./adsScorecard").then((m) => m.AdsScorecardTab));
const MarketTab = lazy(() => import("./marketInsight").then((m) => m.MarketTab));
const AssetPreReviewTab = lazy(() => import("./assetPreReview").then((m) => m.AssetPreReviewTab));
const AssetCommentsTab = lazy(() => import("./assetComments").then((m) => m.AssetCommentsTab));
const DailySummaryTab = lazy(() => import("./dailySummaryTab").then((m) => m.DailySummaryTab));
const AiChatTab = lazy(() => import("./aiChatTab").then((m) => m.AiChatTab));
const McpTab = lazy(() => import("./mcpCard").then((m) => m.McpTab));

/** A tab's first, fixed-URL read: started together with the tab's code, not after it. */
const TAB_PREFETCH: Record<string, string[]> = {
  "run-gmv": ["/api/brand/ads/gmv"],
};

/* ── Types ──────────────────────────────────────────────────────── */

type LinkRow = {
  advertiser_id: string; advertiser_name: string | null; store_id: string; store_name: string | null;
  gmv_max_available: boolean; selected: boolean; rooms: number; last_row: string | null;
  timezone?: string | null; currency?: string | null;
  link_status?: "linked" | "other_shop" | "no_rate" | "no_store" | "no_shop" | "unknown" | null;
  last_spend?: string | null; spend_30d?: number | null;
  access_lost_at?: string | null;
};
type RoomsResp = Base & {
  rooms?: Room[]; links?: LinkRow[]; prev?: Prev & { lives: number; views: number };
  shops?: { shop_id: string; shop_name: string | null }[]; rates?: { currency: string; per_myr: number }[];
  access_alerts?: AccessAlert[];
  rules_off?: { gmv_max: number; ads: number } | null;
};
/** "UTC+7" for an IANA zone (the ad account's own report timezone). */
function utcLabel(tz: string): string {
  try {
    const n = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" })
      .formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
    return n.replace("GMT", "UTC") || tz;
  } catch {
    return tz;
  }
}
type Cat = { id: number; name: string; own?: boolean };
/** en: exact English label where the Malay key already means something else in the dictionary ("Kempen" → "Campaign"). */
type TabDef = { key: string; label: string; icon: any; dated?: boolean; en?: string };
/** Tabs built on creative rows (kept KEEP_DAYS.creative days, lib/retention.ts): the custom From stops there. */
const CREATIVE_TABS = new Set(["product-card", "produk-video", "creator", "kedai-produk", "kedai-video", "affiliate-report"]);
/** Creative tabs whose readers serve whole months before the boundary when creative_reader_mode = 'mixed'. */
const MONTHLY_TABS = new Set(["produk-video", "creator", "kedai-video", "affiliate-report"]);

/* ── Navigation (same shape as the Marketer sidebar) ───────────── */

type NavGroup = { key: string; label: string; icon: any; children: TabDef[]; en?: string };
type NavEntry = TabDef | NavGroup;
const isGroup = (e: NavEntry): e is NavGroup => "children" in e;
/**
 * Sidebar: small uppercase section headers + collapsible groups (like AdRate). Tab keys and ?tab=
 * URLs never change here — labels only. "Profil" (a link to /profile) is added under TETAPAN.
 */
const SECTIONS: { key: string; label: string | null; items: NavEntry[] }[] = [
  {
    key: "s-main", label: null, items: [
      { key: "live", label: "LIVE Sekarang", icon: Radio },
      { key: "overall", label: "Overall", icon: Layers, dated: true },
    ],
  },
  {
    key: "s-laporan", label: "Laporan", items: [
      {
        key: "g-live", label: "LIVE", icon: Radio, children: [
          { key: "report", label: "Report LIVE", icon: FileText, dated: true },
          { key: "ringkasan", label: "Ringkasan LIVE", icon: Gauge, dated: true },
          { key: "live-organik", label: "LIVE Organik & Iklan", icon: ShoppingBag, dated: true },
          { key: "reporting-sheet", label: "Reporting Sheet", icon: FileSpreadsheet, dated: true },
          { key: "ranking", label: "Ranking Akaun LIVE", icon: Trophy, dated: true },
          { key: "masa-terbaik", label: "Masa Terbaik LIVE", icon: CalendarClock, dated: true },
        ],
      },
      {
        key: "g-sales", label: "Sales", icon: BarChart3, children: [
          { key: "sales-live", label: "Live", icon: Radio, dated: true },
          { key: "sales-live-campaign", label: "Live · Campaign", icon: List, dated: true },
          { key: "sales-product", label: "Product", icon: PackageSearch, dated: true },
          { key: "sales-product-campaign", label: "Product · Campaign", icon: List, dated: true },
          { key: "product-card", label: "Product Card", icon: CreditCard, dated: true },
        ],
      },
      {
        key: "g-produk", label: "Produk & Kreatif", icon: Star, children: [
          { key: "produk-video", label: "Produk & Video Terbaik", icon: Star, dated: true },
          { key: "kedai-produk", label: "Produk Kedai", icon: Store, dated: true },
          { key: "kedai-video", label: "Video Kedai", icon: Video, dated: true },
          { key: "creator", label: "Creator Quantity", icon: Users, dated: true },
          { key: "data-quality", label: "Data Quality", icon: ListChecks, dated: true },
          { key: "pasaran", label: "Pasaran & Kata Kunci", icon: Search },
        ],
      },
      {
        key: "g-affiliate", label: "Affiliate", icon: ClipboardList, children: [
          { key: "affiliate-report", label: "Laporan Affiliate", icon: ClipboardList, dated: true },
        ],
      },
    ],
  },
  // IKLAN = AdRate's three menus (Ads / GMV Max / Assets), same pages in the same order.
  {
    key: "s-iklan", label: "Iklan", items: [
      {
        key: "g-ads", label: "Iklan TTAM", en: "Ads", icon: Megaphone, children: [
          { key: "run-smart", label: "Kempen", en: "Campaigns", icon: Layers },
          // The TTAM report (key kept as "ttam" so old ?tab=ttam links still open it), mirroring GMV Max → Laporan.
          { key: "ttam", label: "Laporan", icon: ChartNoAxesColumn, dated: true },
          { key: "ads-create", label: "Cipta Iklan", icon: CirclePlus },
          { key: "ads-batch", label: "Batch Cipta", icon: CopyPlus },
          { key: "ads-copy", label: "Salin Iklan", icon: Copy },
          { key: "ads-audiences", label: "Audiens", icon: Users },
          { key: "ads-scorecard", label: "Kad Skor Kreatif", icon: Award },
          { key: "ads-log", label: "Log Aktiviti", icon: ListTodo },
          { key: "ads-templates", label: "Templat", icon: FileText },
          { key: "ads-labels", label: "Label", icon: Tag },
        ],
      },
      {
        key: "g-gmv", label: "GMV Max", icon: TrendingUp, children: [
          { key: "run-gmv", label: "Kempen", en: "Campaigns", icon: Layers },
          { key: "gmv-reports", label: "Laporan", icon: ChartNoAxesColumn },
          { key: "gmv-create", label: "Cipta Kempen", icon: CirclePlus },
          { key: "gmv-batch", label: "Batch Cipta", icon: Layers },
          { key: "gmv-posts", label: "Post Khas", icon: Film },
          { key: "gmv-log", label: "Tugasan & Log", icon: ListTodo },
        ],
      },
      {
        key: "g-assets", label: "Aset", icon: FolderSearch, children: [
          { key: "asset-videos", label: "Pustaka Video", icon: Film },
          { key: "asset-copy", label: "Salin Bahan", icon: Copy },
          { key: "asset-prereview", label: "Pra-semak Kreatif", icon: ShieldCheck },
          { key: "asset-comments", label: "Komen Iklan", icon: MessageSquare },
          { key: "asset-binding", label: "Ikatan Akaun Iklan", icon: Building2 },
          { key: "asset-pixel", label: "Pengurusan Pixel", icon: Scan },
          { key: "asset-spark", label: "Spark Ads", icon: Sparkle },
        ],
      },
    ],
  },
  { key: "s-summary", label: null, items: [{ key: "summary", label: "Summary", icon: ClipboardList, dated: true }, { key: "ai-chat", label: "AI Chat", icon: Bot }] },
  { key: "s-tetapan", label: "Tetapan", items: [{ key: "sambungan", label: "Sambungan", icon: Plug }, { key: "mcp", label: "MCP (Sambung AI)", icon: Bot }] },
];
const GROUPS: NavGroup[] = SECTIONS.flatMap((s) => s.items.filter(isGroup));
const ALL_TABS: TabDef[] = SECTIONS.flatMap((s) => s.items.flatMap((e) => (isGroup(e) ? e.children : [e])));
const groupOf = (k: string) => GROUPS.find((g) => g.children.some((c) => c.key === k))?.key;
/** The only tabs a granted marketer opens (their APIs accept a marketer; nothing else does). */
const MARKETER_TABS = new Set(["run-gmv", "run-smart"]);
/** Tabs that follow the time-of-day window (?wf=&wt=): per-LIVE-session tables + LIVE sales. */
const WIN_TABS = new Set(["report", "live-organik", "ranking", "creator", "sales-live", "sales-live-campaign"]);
const TITLES: Record<string, string> = {
  "sales-live": "Sales · Live", "sales-live-campaign": "Sales · Live Campaign", "sales-product": "Sales · Product",
  "sales-product-campaign": "Sales · Product Campaign", "product-card": "Sales · Product Card",
  "live-organik": "LIVE · Organik & Iklan (TikTok Shop)", "kedai-produk": "Produk Kedai · organik + iklan",
  "kedai-video": "Video Kedai · organik + iklan",
  ttam: "Laporan Iklan TTAM",
  // IKLAN: the same item name sits in two groups, so the page title names the group.
  "run-smart": "Kempen TTAM", "ads-create": "Cipta Iklan", "ads-batch": "Batch Cipta Iklan TTAM",
  "ads-copy": "Salin Iklan TTAM", "ads-rules": "Peraturan Auto Iklan TTAM", "ads-log": "Log Aktiviti Iklan TTAM",
  "ads-templates": "Templat Iklan TTAM", "ads-labels": "Label Iklan TTAM", "ads-audiences": "Audiens TTAM", "ads-scorecard": "Kad Skor Kreatif TTAM",
  pasaran: "Pasaran & Kata Kunci",
  "run-gmv": "Kempen GMV Max", "gmv-reports": "Laporan GMV Max", "gmv-create": "Cipta Kempen GMV Max",
  "gmv-batch": "Batch Cipta GMV Max", "gmv-posts": "Post Khas GMV Max", "gmv-rules": "Peraturan Auto GMV Max", "gmv-log": "Tugasan & Log GMV Max",
};

/** One-line page purpose under the title (AdRate's wording, in BM). */
const PAGE_DESC: Record<string, string> = {
  "run-gmv": "Pantau prestasi dan trend kempen, terokai produk dan kreatif",
  "gmv-reports": "Laporan harian ikut kedai, tapis berbilang kedai dan terokai kempen",
  "gmv-posts": "Pautkan produk kepada video kedai — TikTok terus menggunakannya dalam kempen Product GMV Max yang aktif",
  "run-smart": "Senarai kempen merentas akaun iklan dengan kawalan status dan bajet secara pukal",
  pasaran: "Apa yang laris dan dicari di pasaran — produk, creator, video, LIVE teratas, kata kunci carian, ranking kedai dan promosi",
  "ads-scorecard": "Nilai setiap iklan — hook 2 saat, tahan 6 saat, tonton habis, CTR dan CPA — berbanding iklan lain dalam akaun",
  "ads-audiences": "Bina kolam audiens — pembeli kedai, penonton LIVE dan video, lookalike — untuk disasarkan dalam ad group",
  "ads-templates": "Simpan konfigurasi sebagai templat semasa cipta iklan untuk guna semula dengan cepat",
  "ads-labels": "Kumpul akaun iklan dengan label; Peraturan Auto boleh menyasarkan label",
  "asset-videos": "Urus aset video pasukan, muat naik dan guna semasa cipta iklan",
  "asset-copy": "Salin identiti tersuai dan video antara akaun iklan",
  "asset-prereview": "Semak video, gambar, teks dan URL dengan polisi iklan TikTok sebelum digunakan",
  "asset-comments": "Sembunyi dan balas komen di bawah iklan video, dan sekat perkataan",
  "asset-binding": "Tetapkan akaun iklan kepada pengguna dalam Business Center",
  "asset-pixel": "Urus aset Pixel Business Center dan kongsi dengan akaun iklan",
  "asset-spark": "Urus kod kebenaran Spark Ads dan siaran yang dibenarkan",
};
/** Sidebar ⓘ: one plain sentence per tab on what it is for (hover on desktop, tap on a phone). */
const NAV_INFO: Record<string, string> = {
  live: "Akaun yang sedang LIVE sekarang — jualan, penonton, spend iklan dan ROI, dikemas kini setiap beberapa minit",
  overall: "Ringkasan keseluruhan kedai untuk tarikh dipilih — GMV, spend iklan, ROI dan trend harian",
  report: "Senarai setiap sesi LIVE — Total Sales, penonton, item, tempoh, spend dan ROI, dengan salinan untuk WhatsApp",
  ringkasan: "Ringkasan prestasi LIVE ikut tempoh — jumlah sesi, jualan, spend dan ROI",
  "live-organik": "GMV setiap LIVE dipecah kepada jualan organik dan jualan dari iklan (data TikTok Shop)",
  "reporting-sheet": "Jadual setiap LIVE, setiap 15 minit — cost per view, ROI, revenue, cost dan viewer boost, macam sheet laporan harian",
  ranking: "Susun akaun LIVE ikut Total Sales untuk melihat akaun mana paling banyak menjual",
  "masa-terbaik": "Hari dan jam yang paling banyak jualan LIVE — untuk pilih jadual LIVE terbaik",
  "sales-live": "Spend, GMV dan ROI harian kempen GMV Max LIVE",
  "sales-live-campaign": "Spend, GMV dan ROI setiap kempen GMV Max LIVE",
  "sales-product": "Spend, GMV dan ROI harian kempen GMV Max Produk",
  "sales-product-campaign": "Spend, GMV dan ROI setiap kempen GMV Max Produk",
  "product-card": "Jualan dan spend dari Kad Produk (pembeli beli terus dari halaman produk)",
  "produk-video": "Produk dan video yang paling banyak menjana GMV dalam kempen GMV Max",
  "kedai-produk": "Setiap produk kedai — jualan organik dan jualan dari iklan",
  "kedai-video": "Setiap video kedai — tontonan dan jualan organik berbanding iklan",
  creator: "Bilangan creator dan video yang berbelanja dalam kempen GMV Max, ikut hari",
  "data-quality": "Semak produk dan video GMV Max yang rugi (ROAS bawah 1 selepas belanja) dan status penghantaran kreatif",
  pasaran: "Apa yang laris dan dicari di pasaran — produk, creator, video, LIVE teratas, kata kunci carian, ranking kedai dan promosi",
  "affiliate-report": "Prestasi affiliate — siapa menjual produk anda, jualan dan komisen",
  "run-smart": "Semua kempen iklan TTAM — hidup/matikan, ubah bajet dan lihat prestasi",
  ttam: "Laporan harian iklan TTAM — spend, tera, klik dan penukaran",
  "ads-create": "Cipta iklan TTAM baharu langkah demi langkah",
  "ads-batch": "Cipta banyak iklan TTAM sekali gus",
  "ads-copy": "Salin kempen atau iklan TTAM sedia ada ke akaun lain",
  "ads-audiences": "Bina kolam audiens — pembeli kedai, penonton LIVE dan video, lookalike — untuk disasarkan dalam ad group",
  "ads-scorecard": "Nilai setiap iklan — hook 2 saat, tahan 6 saat, tonton habis, CTR dan CPA — berbanding iklan lain dalam akaun",
  "ads-rules": "Peraturan automatik untuk iklan TTAM — contohnya matikan iklan rugi atau naikkan bajet iklan untung",
  "ads-log": "Rekod setiap perubahan yang dibuat pada iklan — siapa, bila dan apa",
  "ads-templates": "Simpan tetapan iklan sebagai templat untuk guna semula dengan cepat",
  "ads-labels": "Kumpul akaun iklan dengan label; Peraturan Auto boleh menyasarkan label",
  "run-gmv": "Semua kempen GMV Max — hidup/matikan, ubah bajet dan ROI, lihat produk dan kreatif",
  "gmv-reports": "Laporan harian GMV Max ikut kedai dan kempen",
  "gmv-create": "Cipta kempen GMV Max baharu (Produk atau LIVE)",
  "gmv-batch": "Cipta banyak kempen GMV Max sekali gus",
  "gmv-posts": "Pautkan produk kepada video kedai supaya TikTok guna video itu dalam kempen Product GMV Max",
  "gmv-rules": "Peraturan automatik untuk GMV Max — contohnya ubah bajet atau ROI ikut prestasi",
  "gmv-log": "Tugasan berjadual dan rekod setiap perubahan pada kempen GMV Max",
  "asset-videos": "Pustaka video pasukan — muat naik dan guna semasa cipta iklan",
  "asset-copy": "Salin identiti dan video antara akaun iklan",
  "asset-prereview": "Semak video, gambar, teks dan URL dengan polisi iklan TikTok sebelum digunakan",
  "asset-comments": "Sembunyi dan balas komen di bawah iklan video, dan sekat perkataan",
  "asset-binding": "Tetapkan akaun iklan kepada pengguna dalam Business Center",
  "asset-pixel": "Urus Pixel Business Center dan kongsi dengan akaun iklan",
  "asset-spark": "Urus kod kebenaran Spark Ads dan siaran creator yang dibenarkan",
  summary: "Rumusan kedai ikut 11 pillar untuk tarikh dipilih: mana yang merah, apa masalahnya dan apa yang perlu dibuat dulu",
  "ai-chat": "Tanya AI tentang kedai anda; jawapan dibentangkan sebagai slaid atau dokumen dengan graf, jadual dan gambar produk",
  sambungan: "Sambung atau semak TikTok Shop dan TikTok Ads, serta status tarikan data",
  mcp: "Sambungkan AI anda (Claude, ChatGPT, Cursor dan lain-lain) kepada data brand ini — tanya jualan, semak iklan dan hantar cadangan",
};
/** IKLAN / GMV Max / Aset pages: a demo brand gets ONE compact "DEMO · Mod ujian" line (pages drop their own). */
const IKLAN_KEYS = new Set(GROUPS.filter((g) => ["g-ads", "g-gmv", "g-assets"].includes(g.key)).flatMap((g) => g.children.map((c) => c.key)));

/* ── Small helpers ──────────────────────────────────────────────── */

/** "2026-12-12T14:03:00" -> "14:03" (wall-clock, already Malaysia time). */
const hm = (s: string | null) => (s ? s.slice(11, 16) : "");

/**
 * The "Produk" of a room: the catalogue brand named in its campaign, else the first one.
 * A login with no catalogue brand (only its own name, `own`) has no known product → "—".
 */
function productOf(r: Room, catalogue: Cat[]): string {
  return productName(r.campaign_name || r.live_name, catalogue);
}
/** Same, from a campaign / LIVE name (no ad campaign → the first catalogue brand). */
function productName(name: string | null | undefined, catalogue: Cat[]): string {
  const real = catalogue.filter((c) => !c.own);
  const n = (name || "").toLowerCase();
  const hit = real.find((c) => n.includes(c.name.toLowerCase()));
  return (hit ?? real[0])?.name?.toUpperCase() ?? "—";
}

async function copyText(text: string, t: TFn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast(t("Disalin ke clipboard"));
}

/**
 * A translated sentence with one inline element (<b>, <i>, a name) at its {el}
 * marker, so the element can sit where each language needs it.
 */
function inline(text: string, el: ReactNode) {
  const [a, b = ""] = text.split("{el}");
  return <>{a}{el}{b}</>;
}

/* ── Shell ──────────────────────────────────────────────────────── */

export default function BrandShell({
  ctx, catalogue, configured, initialDemo, shopLive = false, ttam = true, prefs, creativeMonthly = false,
}: { ctx: BrandContext; catalogue: Cat[]; configured: boolean; initialDemo: boolean; shopLive?: boolean; ttam?: boolean; prefs?: BrandPrefsCtx; creativeMonthly?: boolean }) {
  const t = useT();
  const en = useLang() === "en";
  const navLabel = (x: { label: string; en?: string }) => (en && x.en ? x.en : t(x.label));
  const router = useRouter();
  const params = useSearchParams();
  // Old ?tab=tindakan links (the removed "Tindakan hari ini" section) land on LIVE Sekarang.
  // "Unknown" (accounts with no affiliate) → the Affiliate tab, which lists every account.
  const rawTab = params.get("tab") || "live";
  const key = rawTab === "tindakan" ? "live" : rawTab === "unknown" ? "affiliate-report" : rawTab;
  useEffect(() => {
    if (rawTab !== "tindakan") return;
    const q = new URLSearchParams(params.toString());
    q.delete("tab");
    router.replace(q.toString() ? `/brand?${q.toString()}` : "/brand", { scroll: false });
  }, [rawTab, params, router]);
  // A marketer the brand granted ads access ("Akses Iklan Marketer") sees only the two ads tabs.
  const mk = !!ctx.viaMarketer;
  // TTAM is hidden for a brand with no TTAM spend in the last 90 days (see page.tsx).
  const shown = (tab: TabDef) => (mk ? MARKETER_TABS.has(tab.key) : ttam || tab.key !== "ttam");
  const active = ALL_TABS.filter(shown).find((tab) => tab.key === key) ?? (mk ? ALL_TABS.find((tab) => tab.key === "run-gmv")! : ALL_TABS[0]);
  if (typeof window !== "undefined") for (const u of TAB_PREFETCH[active.key] ?? []) prefetchJson(u);
  const [navOpen, setNavOpen] = useState(false);
  const [demo, setDemo] = useState<boolean>(initialDemo);
  // "Brand" column of the marketer tables: the catalogue brand(s), else the login's own name.
  const brandLabel = (catalogue.filter((c) => !c.own).map((c) => c.name).join(" / ") || catalogue[0]?.name || "").toUpperCase();
  const { from, to, setRange } = useRange();
  // Open/closed groups, remembered per brand login (localStorage); the group of the active tab always opens.
  const navStore = `nl.brandNav.${ctx.brandUserId}${mk ? ".mk" : ""}`;
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    const g = groupOf(active.key);
    return g ? { [g]: true } : {};
  });
  const navReady = useRef(false);
  useEffect(() => {
    let saved: Record<string, boolean> = {};
    try { saved = JSON.parse(localStorage.getItem(navStore) || "{}") || {}; } catch { /* private mode */ }
    const g = groupOf(active.key);
    setOpen((o) => ({ ...o, ...saved, ...(g ? { [g]: true } : {}) }));
    navReady.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navStore]);
  useEffect(() => {
    const g = groupOf(active.key);
    if (g) setOpen((o) => (o[g] ? o : { ...o, [g]: true }));
  }, [active.key]);
  useEffect(() => {
    if (!navReady.current) return;
    try { localStorage.setItem(navStore, JSON.stringify(open)); } catch { /* private mode */ }
  }, [open, navStore]);

  /** Switch tab, keeping the selected date range (?from=&to=) and time window (?wf=&wt=&ws=). */
  function goTab(k: string) {
    const q = new URLSearchParams();
    if (k !== "live") q.set("tab", k);
    for (const p of ["from", "to", "wf", "wt", "ws"]) {
      const v = params.get(p);
      if (v) q.set(p, v);
    }
    const s = q.toString();
    router.push(s ? `/brand?${s}` : "/brand");
    setNavOpen(false);
  }
  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }
  async function backToMarketer() {
    await fetch("/api/marketer/brand-ads", { method: "DELETE" });
    window.location.href = "/marketer";
  }
  async function stopManaging() {
    await fetch("/api/admin/act-as-brand", { method: "DELETE" });
    window.location.href = "/admin?tab=brandacc";
  }

  const item = (tab: TabDef, child = false) => {
    const Icon = tab.icon;
    const on = tab.key === active.key;
    const info = NAV_INFO[tab.key];
    return (
      <div key={tab.key} className="relative">
        <button type="button" onClick={() => goTab(tab.key)} aria-current={on ? "page" : undefined}
          className={`w-full ${info ? "pr-8" : ""} ${child
            ? `flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors duration-200 ${on ? "bg-primary text-primary-fg shadow-lift" : "text-muted-fg hover:bg-primary/10 hover:text-ink"}`
            : `flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold transition-colors duration-200 ${on ? "bg-primary text-primary-fg shadow-lift" : "text-ink hover:bg-primary/10"}`}`}>
          <Icon className={`${child ? "h-3.5 w-3.5" : "h-4 w-4"} shrink-0`} aria-hidden="true" />
          {navLabel(tab)}
        </button>
        {info && <NavInfo label={navLabel(tab)} text={t(info)} on={on} />}
      </div>
    );
  };
  const group = (g: NavGroup) => {
    const kids = g.children.filter(shown);
    const inGroup = kids.some((c) => c.key === active.key);
    const isOpen = !!open[g.key];
    return (
      <div key={g.key} className="flex flex-col gap-1">
        <button type="button" onClick={() => setOpen((o) => ({ ...o, [g.key]: !o[g.key] }))} aria-expanded={isOpen}
          className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors duration-200 ${inGroup ? "text-primary" : "text-ink hover:bg-primary/10"}`}>
          <g.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1 text-left">{navLabel(g)}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 transition-transform duration-200 ${isOpen ? "" : "-rotate-90"}`} aria-hidden="true" />
        </button>
        {isOpen && (
          <div className="ml-4 flex flex-col gap-1 border-l border-line pl-3">
            {kids.map((c) => item(c, true))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="touch-40 flex min-h-screen">
      <aside className={`fixed inset-y-0 left-0 z-40 w-64 shrink-0 transform border-r border-line bg-white/80 backdrop-blur transition-transform duration-200 max-md:h-[100dvh] md:sticky md:top-0 md:h-screen md:translate-x-0 ${navOpen ? "translate-x-0" : "-translate-x-full"}`}>
        {/* Phone: account + Tukar Brand / Log out sit under the brand (order-4), above the menu, so the
            browser's bottom bar can never hide them; desktop keeps them at the bottom (md:order-6). */}
        <div className="flex h-full flex-col p-4 max-md:overflow-y-auto">
          <div className="order-1 mb-4 flex items-center gap-2.5 px-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-primary-fg shadow-lift">
              <Radio className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="pv truncate text-base font-extrabold tracking-tight text-ink">NL Affiliate Army</span>
          </div>
          <span className="order-2 mb-1 px-2 text-xs font-bold uppercase tracking-widest text-muted-fg">Brand</span>
          <div className="order-3 mb-3 flex flex-wrap gap-1 px-2">
            {catalogue.map((c) => (
              <span key={c.id} className="pv chip bg-primary/10 text-primary">{c.name}</span>
            ))}
          </div>

          <nav className="order-5 -mx-1 flex flex-col gap-1 px-1 pb-2 md:flex-1 md:overflow-y-auto">
            {SECTIONS.map((s) => {
              const items = s.items.filter((e) => (isGroup(e) ? e.children.some(shown) : shown(e)));
              // Profil under TETAPAN for the brand itself (not an admin managing it, not a marketer).
              const profile = s.key === "s-tetapan" && !mk && !ctx.viaAdmin;
              if (!items.length && !profile) return null;
              return (
                <div key={s.key} className="flex flex-col gap-1">
                  {s.label && <p className="px-3 pb-0.5 pt-3 text-[11px] font-bold uppercase tracking-[0.14em] text-muted-fg">{t(s.label)}</p>}
                  {items.map((e) => (isGroup(e) ? group(e) : item(e)))}
                  {profile && (
                    <Link href="/profile" className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-ink transition-colors duration-200 hover:bg-primary/10">
                      <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />{t("Profil")}
                    </Link>
                  )}
                </div>
              );
            })}
          </nav>

          <div className="order-4 border-line max-md:mb-3 max-md:border-b max-md:pb-3 md:order-6 md:border-t md:pt-3">
            {mk ? (
              <button onClick={backToMarketer} className="btn-ghost mb-2 w-full !py-2">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali ke dashboard marketer")}
              </button>
            ) : ctx.viaAdmin ? (
              <button onClick={stopManaging} className="btn-ghost mb-2 w-full !py-2">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />{t("Kembali ke Admin")}
              </button>
            ) : (
              <Link href="/profile"
                className="mb-2 flex cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 transition-colors duration-200 hover:bg-primary/10"
                title="Profile & password">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-primary to-secondary text-sm font-bold text-white">
                  {ctx.name.charAt(0).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="pv truncate text-sm font-semibold text-ink">{ctx.name}</p>
                  <p className="pv truncate font-mono text-xs text-muted-fg">{ctx.staff_id}</p>
                </div>
                <Settings className="h-3.5 w-3.5 shrink-0 text-muted-fg" aria-hidden="true" />
              </Link>
            )}
            {!ctx.viaAdmin && !mk && ctx.group ? (
              // Switch Brand beside Log out (brands of the same group only; the menu opens down on a phone, up on desktop).
              <div className="relative grid grid-cols-2 gap-2">
                <SwitchBrand />
                <button onClick={logout} className="btn-ghost w-full !px-2 !py-2">
                  <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />Log out
                </button>
              </div>
            ) : (
              <button onClick={logout} className="btn-ghost w-full !py-2">
                <LogOut className="h-4 w-4" aria-hidden="true" />Log out
              </button>
            )}
          </div>
        </div>
      </aside>

      {navOpen && (
        <div className="fixed inset-0 z-30 bg-ink/30 backdrop-blur-sm md:hidden" onClick={() => setNavOpen(false)} aria-hidden="true" />
      )}

      <main className="min-w-0 flex-1">
        <div className="glass sticky top-0 z-20 flex items-center gap-3 rounded-none border-x-0 border-t-0 px-4 py-3">
          <button onClick={() => setNavOpen(true)}
            className="cursor-pointer rounded-lg p-2.5 text-ink hover:bg-primary/10 md:hidden" aria-label="Menu">
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-extrabold tracking-tight text-ink">{t(TITLES[active.key] ?? active.label)}</h1>
            <p className="hidden text-xs text-muted-fg sm:block">
              <span className="pv inline-block">{ctx.name} · {ctx.staff_id}</span> · {PAGE_DESC[active.key] ? t(PAGE_DESC[active.key]) : t("Data automatik dari TikTok Marketing API & TikTok Shop")}
            </p>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <NotifBell />
            <PrivacyToggle label={t("Kaburkan nama brand & akaun (untuk screenshot)")} />
            <LangToggle />
            {demo && (
              <span className="chip hidden shrink-0 bg-amber-100 text-amber-800 sm:inline-flex">
                <FlaskConical className="h-3 w-3" aria-hidden="true" />{t("DEMO")}
              </span>
            )}
          </div>
        </div>

        <SyncProgressProvider>
        <div className={`mx-auto space-y-4 p-4 ${active.key === "ai-chat" ? "max-w-[1900px] md:p-5" : "max-w-7xl md:p-8"}`}>
          {PAGE_DESC[active.key] && <p className="-mb-1 text-xs text-muted-fg sm:hidden">{t(PAGE_DESC[active.key])}</p>}
          {mk && (
            <p className="rounded-xl border border-accent/30 bg-accent/5 px-4 py-2 text-sm text-ink">
              {inline(
                t("Anda (marketer {m}) sedang mengurus iklan brand {el}. Perubahan tertentu dihantar sebagai cadangan untuk kelulusan brand.", { m: ctx.marketerName }),
                <b className="pv">{ctx.name}</b>
              )}
            </p>
          )}
          {ctx.viaAdmin && (
            <p className="rounded-xl border border-accent/30 bg-accent/5 px-4 py-2 text-sm text-ink">
              {inline(
                t("Anda (admin {a}) sedang mengurus brand {el} ({id}).", { a: ctx.adminName, id: ctx.staff_id }),
                <b className="pv">{ctx.name}</b>
              )}
            </p>
          )}
          {demo && IKLAN_KEYS.has(active.key) && (
            <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <FlaskConical className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span><b>{t("DEMO · Mod ujian")}</b> — {t("data contoh; tindakan hanya direkod dalam log, tiada apa dihantar ke TikTok.")}</span>
            </p>
          )}
          {demo && !IKLAN_KEYS.has(active.key) && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                <b>{t("MOD DEMO")}</b> —{" "}
                {shopLive
                  ? t("Angka iklan GMV Max ialah data contoh; data TikTok Shop diambil terus dari kedai yang anda sambungkan.")
                  : t("semua angka di sini ialah data contoh, bukan data TikTok sebenar.")}
                {" "}
                {configured
                  ? t("Sambung akaun iklan TikTok sebenar di tab Sambungan untuk menggantikannya.")
                  : t("Integrasi TikTok Marketing API sedang menunggu kelulusan aplikasi; data sebenar akan menggantikan ini selepas disambung.")}
              </p>
            </div>
          )}

          {!mk && active.key !== "ai-chat" && <StartHere goTab={goTab} here={active.key} />}
          {active.key !== "sambungan" && active.key !== "ai-chat" && !mk && <SyncBanner goTab={goTab} />}
          {active.dated && (
            <DateBar from={from} to={to} onChange={setRange} extra={<FreshnessTag live={false} goTab={goTab} />}
              minFrom={CREATIVE_TABS.has(active.key) ? todayMY(-(KEEP_DAYS.creative - 1)) : undefined}
              note={CREATIVE_TABS.has(active.key)
                ? t("Data kreatif disimpan {n} hari", { n: KEEP_DAYS.creative })
                : active.key === "data-quality" ? t("Sejarah status disimpan {n} hari", { n: KEEP_DAYS.status }) : undefined}
              snapBefore={creativeMonthly && MONTHLY_TABS.has(active.key) ? creativeBoundary(todayMY()) : undefined} />
          )}
          {active.key === "live" && (
            <div className="relative z-10 flex flex-wrap items-center justify-end gap-2">
              <AdsBalanceChips goTab={goTab} /><FreshnessTag live goTab={goTab} />
            </div>
          )}
          {WIN_TABS.has(active.key) && <WindowBar />}

          <AdsRoleCtx.Provider value={mk ? "marketer" : "brand"}>
          <Beginner.Provider value={prefs ?? { beginner: true, checklist_hidden: false, can_edit: !mk }}>
          <TtamOn.Provider value={ttam}>
          <DemoOn.Provider value={!!demo}>
          <BrandName.Provider value={brandLabel}>
          {active.key === "live" && !mk && <MarginReminder />}
          {active.key === "live" && <LiveTab catalogue={catalogue} goTab={goTab} />}
          {active.key === "report" && <ReportTab catalogue={catalogue} goTab={goTab} />}
          {active.key === "live-organik" && <ShopLivesTab goTab={goTab} />}
          {active.key === "reporting-sheet" && <ReportingSheetTab goTab={goTab} />}
          {active.key === "ranking" && <RankingTab goTab={goTab} />}
          {active.key === "masa-terbaik" && <BestTimeTab goTab={goTab} />}
          {active.key === "affiliate-report" && <AffiliateReportTab goTab={goTab} />}
          {active.key === "sales-live" && <SalesDailyTab key="sl" type="LIVE" goTab={goTab} />}
          {active.key === "sales-live-campaign" && <SalesCampaignTab key="slc" type="LIVE" goTab={goTab} />}
          {active.key === "sales-product" && <SalesDailyTab key="sp" type="PRODUCT" goTab={goTab} />}
          {active.key === "sales-product-campaign" && <SalesCampaignTab key="spc" type="PRODUCT" goTab={goTab} />}
          {active.key === "product-card" && <ProductCardTab goTab={goTab} />}
          {active.key === "produk-video" && <ProductsVideosTab goTab={goTab} />}
          {active.key === "data-quality" && <DataQualityTab goTab={goTab} />}
          {active.key === "pasaran" && <MarketTab goTab={goTab} />}
          {active.key === "creator" && <CreatorsTab goTab={goTab} />}
          {active.key === "kedai-produk" && <ShopProductsTab goTab={goTab} />}
          {active.key === "kedai-video" && <ShopVideosTab goTab={goTab} />}
          {active.key === "overall" && <OverallTab goTab={goTab} />}
          {active.key === "ttam" && <TtamTab goTab={goTab} />}
          {active.key === "ringkasan" && <SummaryTab goTab={goTab} />}
          {active.key === "run-gmv" && <GmvCampaignsTab goTab={goTab} />}
          {active.key === "gmv-reports" && <GmvReportsTab goTab={goTab} />}
          {active.key === "gmv-create" && <GmvCreateTab goTab={goTab} />}
          {active.key === "gmv-batch" && <GmvBatchTab goTab={goTab} />}
          {active.key === "run-smart" && <AdsCampaignsTab goTab={goTab} />}
          {active.key === "ads-create" && <AdsCreateTab goTab={goTab} />}
          {active.key === "ads-batch" && <AdsCreateTab key="ads-batch" goTab={goTab} batch />}
          {active.key === "ads-rules" && <AdsRulesTab goTab={goTab} />}
          {active.key === "ads-templates" && <AdsTemplatesTab goTab={goTab} />}
          {active.key === "ads-labels" && <AdsLabelsTab goTab={goTab} />}
          {active.key === "ads-log" && <AdsLogTab goTab={goTab} />}
          {active.key === "ads-copy" && <AdsCopyTab goTab={goTab} />}
          {active.key === "ads-audiences" && <AdsAudiencesTab goTab={goTab} />}
          {active.key === "ads-scorecard" && <AdsScorecardTab goTab={goTab} />}
          {active.key === "asset-videos" && <AssetVideosTab goTab={goTab} />}
          {active.key === "asset-spark" && <AssetSparkTab goTab={goTab} />}
          {active.key === "asset-pixel" && <AssetPixelTab goTab={goTab} />}
          {active.key === "asset-binding" && <AssetBindingTab goTab={goTab} />}
          {active.key === "asset-copy" && <AssetCopyTab goTab={goTab} />}
          {active.key === "asset-prereview" && <AssetPreReviewTab goTab={goTab} />}
          {active.key === "asset-comments" && <AssetCommentsTab goTab={goTab} />}
          {active.key === "gmv-posts" && <GmvPostsTab goTab={goTab} />}
          {active.key === "gmv-rules" && <GmvRulesTab goTab={goTab} />}
          {active.key === "gmv-log" && <TaskLogTab platform="gmv_max" />}
          {active.key === "summary" && <DailySummaryTab goTab={goTab} />}
          {active.key === "ai-chat" && <AiChatTab goTab={goTab} />}
          {active.key === "mcp" && <McpTab />}
          {active.key === "sambungan" && <ConnectionTab configured={configured} onDemo={setDemo} />}
          </BrandName.Provider>
          </DemoOn.Provider>
          </TtamOn.Provider>
          </Beginner.Provider>
          </AdsRoleCtx.Provider>
        </div>
        </SyncProgressProvider>
      </main>
    </div>
  );
}

/* ── Room KPI row ───────────────────────────────────────────────── */

function RoomTotals({ rooms, prev, noAds }: { rooms: Room[]; prev?: (Prev & { lives: number; views: number }) | null; noAds?: boolean }) {
  const t = rooms.reduce(
    (a, r) => ({ views: a.views + r.live_views, spend: a.spend + r.cost, gmv: a.gmv + r.gross_revenue, orders: a.orders + r.orders }),
    { views: 0, spend: 0, gmv: 0, orders: 0 }
  );
  const p = prev ?? undefined;
  return (
    <div className={`grid grid-cols-2 gap-3 md:grid-cols-3 ${noAds ? "xl:grid-cols-4" : "xl:grid-cols-6"}`}>
      <Kpi Icon={Radio} label="LIVE" value={fmtNum(rooms.length)} cur={p && rooms.length} prev={p?.lives} />
      <Kpi Icon={Eye} label="Views" value={fmtNum(t.views)} cur={p && t.views} prev={p?.views} />
      {!noAds && <Kpi Icon={Wallet} label="Spend" value={fmtRM(t.spend)} cur={p && t.spend} prev={p?.spend} neutral />}
      <Kpi Icon={TrendingUp} label="GMV" value={fmtRM(t.gmv)} cur={p && t.gmv} prev={p?.gmv} />
      {!noAds && <Kpi Icon={Gauge} label="ROAS" value={fmtRoas(roas(t.gmv, t.spend))} cur={p && roas(t.gmv, t.spend)} prev={p ? roas(p.gmv, p.spend) : undefined} />}
      <Kpi Icon={ShoppingBag} label="Orders" value={fmtNum(t.orders)} cur={p && t.orders} prev={p?.orders} />
    </div>
  );
}

/* ── LIVE Sekarang: a monitoring wall, one card per LIVE on air ──── */

/** Malaysia wall clock now, "YYYY-MM-DDTHH:MM:SS" (same form as the stored start / end times). */
const nowWall = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 19);
/** "2026-12-14 11:07:36" | "2026-12-14T11:07:36" → "2026-12-14T11:07:36". */
const wallT = (s: string | null | undefined) => (s ? s.replace(" ", "T").slice(0, 19) : null);
const wallMs = (s: string) => Date.parse(`${s}Z`);
/** Seconds → "1:05:09" (running timer). */
const clock = (secs: number) => {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
/** A shop LIVE TikTok still reports as on air: no end time yet, or one in the future. */
const onAir = (r: ShopLive, now: string) => !r.ended_at || (wallT(r.ended_at) ?? "") > now;
const accKey = (s: string | null | undefined) => (s ?? "").trim().replace(/^@/, "").toLowerCase();

type WallCard = {
  key: string; account: string; nickname: string | null; username: string | null; type: string | null; started: string;
  gmv: number; views: number; viewers: number | null; orders: number; items: number | null;
  /** GMV Max room for this LIVE (spend / ROAS); null = no ad room matched. */
  room: Room | null; product: string; updated: string | null; demo: boolean;
  /** The campaign rows merged into `room` (one LIVE can run under several campaigns / ad accounts). */
  camps: Room[];
  /** "Name (AFL-…)" of the registered affiliate linked to this account (display only). */
  aff: string | null;
};

/**
 * One LIVE can run under several GMV Max campaigns (or ad accounts) at once; TikTok then reports
 * the same room once per campaign, often with an idle RM0 row next to the one that spends. Merge
 * them into one room per LIVE (same room id, or same account starting within 15 min): spend / GMV /
 * orders summed, views the largest, ROAS = total GMV ÷ total spend, "last spend change" from the
 * campaigns that spend. The campaign that spent most leads (its name and pacing chips).
 */
function mergeRooms(rooms: Room[]): { room: Room; camps: Room[] }[] {
  const groups: Room[][] = [];
  const near = (a: string | null, b: string | null) => !!a && !!b && Math.abs(wallMs(a) - wallMs(b)) <= 15 * 60_000;
  for (const r of rooms) {
    const g = groups.find((x) => x.some((y) => (r.room_id && y.room_id === r.room_id)
      || (!!accKey(r.tt_account_name) && accKey(y.tt_account_name) === accKey(r.tt_account_name) && near(y.launched_at, r.launched_at))));
    if (g) g.push(r);
    else groups.push([r]);
  }
  const latest = (xs: (string | null | undefined)[]) => (xs.filter(Boolean) as string[]).sort().pop() ?? null;
  return groups.map((parts) => {
    if (parts.length === 1) return { room: parts[0], camps: parts };
    const lead = [...parts].sort((a, b) => b.cost - a.cost || b.live_views - a.live_views)[0];
    const cents = (f: (r: Room) => number) => Math.round(parts.reduce((a, r) => a + (Number(f(r)) || 0), 0) * 100) / 100;
    const cost = cents((r) => r.cost), gross = cents((r) => r.gross_revenue);
    const spending = parts.filter((r) => r.cost > 0);
    return {
      room: {
        ...lead, cost, gross_revenue: gross, roi: cost > 0 ? gross / cost : 0,
        orders: parts.reduce((a, r) => a + (Number(r.orders) || 0), 0),
        live_views: Math.max(...parts.map((r) => Number(r.live_views) || 0)),
        launched_at: (parts.map((r) => r.launched_at).filter(Boolean) as string[]).sort()[0] ?? lead.launched_at,
        ended_at: parts.every((r) => r.ended_at) ? latest(parts.map((r) => r.ended_at)) : null,
        synced_at: latest(parts.map((r) => r.synced_at)),
        cost_changed_at: latest((spending.length ? spending : parts).map((r) => r.cost_changed_at)),
      },
      camps: parts,
    };
  });
}

/** Re-renders every `ms` so the running timers move. */
function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const id = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
}

/** Viewers right now per LIVE id (accounts that agreed only): read once a minute while the page is visible; a reading over 3 minutes old is dropped. */
type Watching = { n: number | null; on: boolean; invite: string | null };
function useViewersNow(): (liveId: string, username: string | null) => Watching {
  const [m, setM] = useState<Map<string, { n: number; at: number }>>(() => new Map());
  const [acc, setAcc] = useState<{ on: Set<string>; invite: string | null }>(() => ({ on: new Set(), invite: null }));
  useEffect(() => {
    let stop = false, busy = false, last = 0;
    const load = async () => {
      if (busy || document.hidden || Date.now() - last < 50_000) return;
      busy = true;
      last = Date.now();
      try {
        const res = await fetch("/api/brand/live-now", { signal: AbortSignal.timeout(40_000) });
        const j = res.ok ? await res.json() : null;
        if (!stop && Array.isArray(j?.lives)) {
          setAcc({ on: new Set<string>(j.on ?? []), invite: j.invite ?? null });
          setM(new Map(j.lives.map((x: { live_id: string; n: number; age: number }) => [x.live_id, { n: x.n, at: Date.now() - x.age * 1000 }])));
        }
      } catch { /* the last reading stays until it is 3 minutes old */ } finally {
        busy = false;
      }
    };
    void load();
    const id = setInterval(() => void load(), 60_000);
    const seen = () => void load();
    document.addEventListener("visibilitychange", seen);
    return () => { stop = true; clearInterval(id); document.removeEventListener("visibilitychange", seen); };
  }, []);
  return (id, username) => {
    const x = m.get(id);
    const n = x && Date.now() - x.at < 180_000 ? x.n : null;
    return { n, on: n != null || (!!username && acc.on.has(username)), invite: acc.invite };
  };
}

function LiveTab({ catalogue, goTab }: { catalogue: Cat[]; goTab: (k: string) => void }) {
  const t = useT();
  const today = todayMY();
  const ads = useJson<RoomsResp & { pulled_at?: string | null; pacing?: Pacing[]; ads_gate?: LiveGate; boosts?: BoostsNow | null }>("/api/brand/data?view=live");
  /** "Kawal iklan" on a card: the GMV Max campaign dialog for that LIVE's campaign. */
  const [ctl, setCtl] = useState<{ adv: string; cid: string; live?: { room: string | null; account: string; start: string } } | null>(null);
  const shopRes = useShop<LivesResp>("lives", today, today);
  const acts = useJson<Base & { rows: Action[] }>(`/api/brand/stats?view=actions&from=${today}&to=${today}`);
  const reloadAds = ads.reload, reloadShop = shopRes.reload, reloadActs = acts.reload;
  const [pulling, setPulling] = useState(false);
  const pullingRef = useRef(false);
  const watching = useViewersNow();

  /**
   * Ask TikTok for this brand's LIVEs now (server-side: once a minute per brand), then
   * re-read. Manual clicks get a toast; the 60 s auto-refresh stays quiet. On opening the tab the
   * three reads have just run, so when the server did not pull (gate not open yet) they are not repeated.
   */
  const refresh = useCallback(async (manual: boolean, opening = false) => {
    if (pullingRef.current) return;
    pullingRef.current = true;
    setPulling(true);
    const t0 = Date.now();
    try {
      const res = await fetch("/api/brand/live-refresh", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ manual }),
        signal: AbortSignal.timeout(28_000),
      });
      const j = await res.json().catch(() => ({}));
      if (!(opening && res.ok && !j.pulled)) await Promise.all([reloadAds(), reloadShop(), reloadActs()]);
      if (manual) {
        if (!res.ok) toast(t("Gagal menghubungi TikTok — cuba lagi"));
        else if (!j.pulled) toast(t("Data terkini — cuba lagi dalam {n}s", { n: j.wait ?? 60 }));
        else if (j.changed) toast(t("Dikemas kini {at}", { at: String(j.at ?? "").slice(11, 19) }));
        else toast(t("Tiada data baru dari TikTok"));
      }
    } catch {
      if (manual) toast(t("Gagal menghubungi TikTok — cuba lagi"));
    } finally {
      // Keep the spinner visible long enough to be seen.
      const wait = 600 - (Date.now() - t0);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      pullingRef.current = false;
      setPulling(false);
    }
  }, [reloadAds, reloadShop, reloadActs, t]);

  // Pull once on open, then every 60 s (the server throttles TikTok calls per brand). The effect runs
  // once (latest refresh via a ref); a remount / reload within 10 s of the last open-pull skips it.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    let recent = false;
    try {
      recent = Date.now() - Number(sessionStorage.getItem("nl-live-pull") || 0) < 10_000;
      sessionStorage.setItem("nl-live-pull", String(Date.now()));
    } catch {}
    if (!recent) refreshRef.current(false, true);
    const id = setInterval(() => refreshRef.current(false), 60_000);
    return () => clearInterval(id);
  }, []);
  useTick(1000);

  const data = ads.data;
  const shop = shopRes.data?.shop?.shop_id ? shopRes.data : null;
  const lives = useMemo(() => shop?.rows ?? [], [shop]);
  const rooms = useMemo(() => data?.rooms ?? [], [data]);
  const pace = useMemo(() => paceIndex(data?.pacing), [data]);
  const now = nowWall();

  // Merge GMV Max rooms (ONGOING) with the shop's on-air LIVEs: one card per LIVE. A LIVE leaves the
  // wall as soon as either source gives it an end time.
  const cards = useMemo(() => {
    const used = new Set<string>();
    const near = (a: string | null, b: string | null) => !!a && !!b && Math.abs(wallMs(a) - wallMs(b)) <= 15 * 60_000;
    const out: WallCard[] = [];
    for (const { room: r, camps } of mergeRooms(rooms)) {
      // Same LIVE: the GMV Max room id IS the shop LIVE id; else account (GMV Max uses the display
      // name, the shop the @username — either) + start within 15 min.
      const s = lives.find((x) => !used.has(x.live_id) && x.live_id === r.room_id)
        ?? lives.find((x) => !used.has(x.live_id)
          && [accKey(x.creator_username), accKey(x.creator_nickname)].includes(accKey(r.tt_account_name))
          && near(wallT(x.started_at), r.launched_at));
      if (s) used.add(s.live_id);
      if (s && !onAir(s, now)) continue; // Seller Center already has its end time
      const upd = [s?.synced_at ? wallT(s.synced_at) : null, r.synced_at].filter(Boolean).sort().pop() ?? null;
      out.push({
        key: `l${s?.live_id ?? r.room_id ?? r.id}`, account: s?.creator_username || r.tt_account_name || "—",
        nickname: s?.creator_nickname ?? (s ? null : null), username: s?.creator_username ?? null,
        type: s?.account_type ?? null, started: r.launched_at || wallT(s?.started_at) || now,
        // Sales = Seller Center (TikTok LIVE Dashboard "Attributed GMV", after discounts). GMV Max
        // gross is the pre-discount price (e.g. RM1,000 vs RM800), so it is only the fallback while
        // Seller Center has no row for this LIVE yet.
        gmv: s ? s.gmv : r.gross_revenue, views: Math.max(r.live_views, s?.views ?? 0),
        viewers: s ? s.viewers : null, orders: Math.max(r.orders, s?.orders ?? 0), items: s ? s.items_sold : null,
        room: r, product: productOf(r, catalogue), updated: upd, demo: r.demo, aff: s?.aff ?? r.aff ?? null, camps,
      });
    }
    for (const s of lives) {
      if (used.has(s.live_id) || !onAir(s, now)) continue;
      used.add(s.live_id);
      out.push({
        key: `l${s.live_id}`, account: s.creator_username || "—", nickname: s.creator_nickname ?? null,
        username: s.creator_username ?? null, type: s.account_type,
        started: wallT(s.started_at)!, gmv: s.gmv, views: s.views, viewers: s.viewers, orders: s.orders, items: s.items_sold,
        room: null, product: "—", updated: wallT(s.synced_at), demo: !!shop?.shop?.demo, aff: s.aff ?? null, camps: [],
      });
    }
    out.sort((a, b) => b.gmv - a.gmv);
    return out;
    // `now` moves every second; the merge only needs to follow the data (an end time passing is picked up on the next poll).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms, lives, catalogue, shop]);

  // Today's LIVE-account actions → badges on that account's card (any of its names).
  const badges = useMemo(() => {
    const m = new Map<string, Action[]>();
    for (const a of acts.data?.rows ?? []) {
      if (!a.badge || !BADGE[a.badge] || !a.acc) continue;
      const k = accKey(a.acc);
      const list = m.get(k) ?? [];
      if (!list.some((x) => x.badge === a.badge)) list.push(a);
      m.set(k, list);
    }
    return m;
  }, [acts.data]);
  const cardActs = (c: WallCard) => {
    const out: Action[] = [];
    // The ROI badges come from the account's campaigns today; on a card they must also hold for THIS
    // LIVE's own ad numbers: never on a RM0 card, and "scale" only while its ROAS meets the target.
    const r = c.room;
    // The target TikTok aims for today (promotion days lowers it) decides "scale".
    const pc = r ? pace.byCamp.get(r.campaign_id) : undefined;
    const target = pc ? pc.promo_target ?? pc.target ?? null : null;
    const spent = !!r && r.cost > 0;
    // This LIVE's ROAS as the tile shows it: "ROAS rendah" only while TikTok's own figure is in and below
    // the target (the badge itself judges the campaign's whole day, earlier LIVEs included).
    const ro = r ? liveRoas(r.gross_revenue, c.gmv, r.cost) : null;
    // "gap" (an earlier finished hour with no spend) is left to the actions list: the card shows the
    // live spend state instead (Iklan berjalan / Iklan berhenti, from the last 10 minutes).
    for (const k of new Set([c.username, c.account, c.nickname, c.room?.tt_account_name].map(accKey).filter(Boolean)))
      for (const a of badges.get(k) ?? []) {
        if (a.badge === "gap" || out.some((x) => x.badge === a.badge)) continue;
        // "Spend tanpa jualan" judges the account's whole day too (an earlier LIVE may have burnt it): only on a card
        // whose own LIVE has ad spend (owner 22-12-2026), same gate as "ROAS rendah".
        if ((a.badge === "scale" || a.badge === "low_roas" || a.badge === "burn") && !spent) continue;
        // …and only while this LIVE itself has spend above a floor and no sales at all (lib/liveCardRules.ts burnShows).
        if (a.badge === "burn" && !burnShows({ cost: r!.cost, gross: r!.gross_revenue, gmv: c.gmv, orders: c.orders })) continue;
        if (a.badge === "scale" && !(target && target > 0 && ro && !ro.est && ro.v >= target)) continue;
        if (a.badge === "low_roas" && !(ro && !ro.est && ro.v > 0 && (!target || ro.v < target))) continue;
        out.push(a);
      }
    return out;
  };

  // Ended LIVEs fade out before they drop off; new ones fade in (live-card-in).
  const [shown, setShown] = useState<(WallCard & { leaving?: boolean })[]>([]);
  useEffect(() => {
    setShown((prev) => {
      const keep = new Set(cards.map((c) => c.key));
      return [...cards, ...prev.filter((c) => !keep.has(c.key) && !c.leaving).map((c) => ({ ...c, leaving: true }))];
    });
    const id = setTimeout(() => setShown((p) => p.filter((c) => !c.leaving)), 700);
    return () => clearTimeout(id);
  }, [cards]);

  // "Cipta kempen" on cards without ads: one check for all those hosts (lib/liveCardCreate.ts).
  const adsOn = !!data?.connection && !shopMode(data);
  // Auto Ads switch, rules and what the bot does on each LIVE; re-read with every refresh of the wall.
  const auto = useJson<AutoView>(adsOn ? "/api/brand/auto-ads" : null);
  const reloadAuto = auto.reload;
  useEffect(() => { if (adsOn) void reloadAuto(); }, [ads.data, adsOn, reloadAuto]);
  const noAdUsers = useMemo(() => cards.filter((c) => !c.room && c.username).map((c) => c.username!), [cards]);
  const check = useCardCheck(adsOn, noAdUsers);

  if (ads.loading && !data) return <Loading />;
  if (ads.error && !data) return <ErrorBox text={ads.error} retry={ads.reload} />;
  const shopOnly = shopMode(data);
  if (!data?.connection && !shopOnly)
    return (
      <div className="space-y-4">
        <NotConnected goTab={goTab} pending={!data?.configured && !data?.demo_allowed} />
        <ShopTodayCard goTab={goTab} quiet />
      </div>
    );
  // GMV Max with ad data (not just linked): spend / ROAS on the cards.
  const withAds = !!data?.connection && !shopOnly;
  const busy = pulling || ads.loading || shopRes.loading;
  const pulledAt = data?.pulled_at ?? null;

  return (
    <div className="space-y-4">
      {shopOnly && <AdsHint goTab={goTab} linked={adsLink(data)} />}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-3xl font-extrabold tracking-tight text-ink">
            <span className="relative mr-2 inline-flex h-3 w-3 align-middle" aria-hidden="true">
              {cards.length > 0 && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />}
              <span className={`relative inline-flex h-3 w-3 rounded-full ${cards.length > 0 ? "bg-red-500" : "bg-slate-300"}`} />
            </span>
            {t("{n} LIVE sedang berjalan", { n: cards.length })}
          </p>
          <p className="mt-1 text-xs text-muted-fg tabular-nums">
            {pulledAt
              ? t("Data TikTok dikemas kini {at} (MYT)", { at: `${pulledAt.slice(11, 19)} · ${fmtDate(pulledAt.slice(0, 10))}` })
              : t("Belum ada data dari TikTok")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {withAds && <AutoAdsAll view={auto.data} reload={() => void reloadAuto()} />}
          <button className="btn-ghost !py-2" onClick={() => refresh(true)} disabled={pulling} aria-busy={pulling}>
            <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} aria-hidden="true" />{pulling ? t("Memuat semula…") : t("Muat semula")}
          </button>
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="glass rounded-2xl p-8 text-center">
          <Radio className="mx-auto mb-2 h-7 w-7 text-muted-fg" aria-hidden="true" />
          <p className="font-semibold text-ink">{t("Tiada LIVE sedang berjalan")}</p>
          <p className="mx-auto mt-1 max-w-xl text-sm text-muted-fg">
            {withAds
              ? t("LIVE beriklan GMV Max muncul serta-merta; LIVE tanpa iklan muncul dalam ~5 minit dari TikTok Shop (GMV-nya keluar selepas LIVE tamat).")
              : shop
                ? t("LIVE muncul dalam ~5 minit dari TikTok Shop (GMV-nya keluar selepas LIVE tamat).")
                : t("Tiada LIVE GMV Max yang sedang berjalan menurut TikTok.")}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
          {shown.map((c) => <WallTile key={c.key} c={c} watching={watching(c.key.slice(1), c.username)} auto={auto.data} reloadAuto={() => void reloadAuto()} boosts={ads.data?.boosts ?? null} withAds={withAds} loading={pulling} acts={cardActs(c)}
            pace={c.leaving ? [] : paceChips(c, pace, withAds, now, t)}
            ctl={withAds && c.room?.campaign_id && !c.leaving ? {
              p: pace.byCamp.get(c.room.campaign_id), locked: !data?.ads_gate?.allowed, gate: data?.ads_gate ?? null,
              onOpen: () => setCtl({ adv: c.room!.advertiser_id, cid: c.room!.campaign_id, live: { room: c.room!.room_id ?? null, account: c.username || c.account, start: c.started } }),
              onDone: () => void reloadAds(),
            } : undefined}
            create={withAds && !c.room && c.username && !c.leaving ? {
              v: check.data?.verdicts[c.username.trim().replace(/^@/, "").toLowerCase()], gate: check.data?.gate ?? data?.ads_gate ?? null,
              onOpen: (adv, cid) => setCtl({ adv, cid }),
              onDone: () => { void reloadAds(); check.reload(); },
            } : undefined} />)}
        </div>
      )}
      {ctl && <GmvCampaignControl adv={ctl.adv} campaignId={ctl.cid} top={ctl.live ? <Suspense fallback={<Loading />}><LiveSheetOne {...ctl.live} /></Suspense> : undefined} onClose={() => { setCtl(null); void reloadAds(); }} />}

      <div className="space-y-1">
        {withAds && <Note>{t("Spend & ROAS iklan dari laporan GMV Max TikTok (lag ~5–15 min); GMV dari Seller Center. LIVE tanpa iklan dari TikTok Shop — GMV-nya dikemas kini selepas LIVE tamat.")}</Note>}
        {withAds && <Note>{t("Cip amaran pada kad hanya memberitahu (tiada perubahan dibuat): bajet lebih 80%, RM0 iklan 20+ min, ROI bawah 90% sasaran, iklan tak sampai LIVE, Max Delivery tanpa masa tamat. Tekan cip untuk sebab.")}</Note>}
        <Note>{t("Halaman ini dimuat semula setiap 60 saat. Semasa ada LIVE: jualan, views & pesanan (Seller Center) dikemas kini setiap 60 saat; iklan (spend, ROAS) setiap 2 minit.")}</Note>
        <Note>{t("LIVE yang sudah tamat: lihat Report LIVE atau LIVE Organik & Iklan.")}</Note>
      </div>
    </div>
  );
}

/** A number that flashes green (up) / red (down) for a moment when it changes. */
function Flash({ value, children }: { value: number | null | undefined; children: ReactNode }) {
  const prev = useRef(value);
  const [cls, setCls] = useState("");
  useEffect(() => {
    const p = prev.current;
    prev.current = value;
    if (p == null || value == null || p === value) return;
    setCls(value > p ? "live-flash-up" : "live-flash-down");
    const id = setTimeout(() => setCls(""), 1600);
    return () => clearTimeout(id);
  }, [value]);
  return <span className={cls}>{children}</span>;
}

/** Spend unchanged this long while on air = the LIVE's ads have stopped (lib/liveCardRules.ts, also the card's "Tidak dihantar"). */
const AD_IDLE_MS = SPEND_STALL_MIN * 60_000;

/** This LIVE's own ad spend under one campaign (its matched room rows for that campaign; the merged room when only one). */
const liveSpendOf = (c: WallCard, campaignId: string): number | null => {
  if (!c.room) return null;
  const mine = c.camps.filter((x) => x.campaign_id === campaignId);
  return mine.length ? Math.round(mine.reduce((a, x) => a + (Number(x.cost) || 0), 0) * 100) / 100 : c.room.cost;
};

type BoostsNow = { rooms: string[]; list: { room_id: string; mode: "viewer" | "creative" | "max"; budget: number; cost: number }[] };
const BOOSTS = [["viewer", "Viewer Boost"], ["creative", "Creative Boost"], ["max", "Max Delivery"]] as const;
/** Viewer Boost / Creative Boost / Max Delivery of this LIVE as TikTok reports them. TikTok has no API to set them on a
 *  LIVE campaign (checked 29-12-2026), so "Set" opens the ad account in TikTok Ads Manager. */
function BoostRow({ boosts, room }: { boosts: BoostsNow | null; room: Room }) {
  const t = useT();
  const how = t("Set di TikTok: GMV Max → LIVE → kempen ini → Boost tools. TikTok belum benarkan sistem luar set boost LIVE.");
  return (
    <div className="mt-1.5 rounded-lg border border-line bg-white/70 px-1.5 py-1 text-[11px] leading-tight">
      {BOOSTS.map(([k, label]) => {
        const b = boosts?.list.find((x) => x.room_id === room.room_id && x.mode === k);
        if (!b) return null; // only boosts that run (owner 29-12-2026)
        return (
          <div key={k} className="flex min-h-[24px] items-center justify-between gap-1">
            <span className="text-muted-fg">{label}</span>
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-semibold tabular-nums text-ink" title={t("Kos / bajet")}>
                {b.budget > 0 ? `${fmtRM(b.cost)} / ${fmtRM(b.budget)}` : fmtRM(b.cost)}</span>
              <a href={`https://ads.tiktok.com/i18n/dashboard?aadvid=${encodeURIComponent(room.advertiser_id)}`} target="_blank" rel="noopener noreferrer" title={how}
                aria-label={`${label}: ${how}`} className="touch-link inline-flex shrink-0 items-center gap-0.5 font-semibold text-primary hover:underline">Set<ExternalLink className="h-3 w-3" aria-hidden="true" /></a>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** "Menonton kini": green eye + number once the host has agreed; otherwise a grey button that copies the invite link for the host. */
function WatchingCell({ w }: { w: Watching }) {
  const t = useT();
  const tip = w.on ? t("Orang yang sedang menonton LIVE ini sekarang — dikemas kini setiap minit")
    : t("Belum aktif. Tekan untuk salin link, hantar kepada host akaun ini, dan minta host tekan setuju.");
  return (
    <div className="min-w-0" title={tip}>
      <dt className={`flex items-center gap-0.5 text-xs uppercase lg:text-[10px] ${w.on ? "text-emerald-700" : "text-muted-fg"}`}>
        {w.on ? <Eye className="h-3 w-3 shrink-0" aria-hidden="true" /> : <EyeOff className="h-3 w-3 shrink-0" aria-hidden="true" />}
        <span className="truncate">{t("Menonton")}</span>
      </dt>
      <dd className={`truncate font-semibold tabular-nums ${w.on ? "text-emerald-700" : ""}`}>
        {w.on ? <Flash value={w.n}>{w.n == null ? "—" : fmtNum(w.n)}</Flash>
          : w.invite ? (
            <button type="button" aria-label={tip} onClick={() => void copyInvite(w.invite!, t)}
              className="touch-link inline-flex max-w-full items-center gap-0.5 rounded-md bg-slate-100 px-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200">
              <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" /><span className="truncate">{t("Salin link")}</span>
            </button>
          ) : "—"}
      </dd>
    </div>
  );
}

async function copyInvite(url: string, t: TFn) {
  try {
    await navigator.clipboard.writeText(url);
    toast(t("Link disalin — hantar kepada host. Host log masuk TikTok akaun LIVE dan tekan setuju."));
  } catch {
    window.prompt(t("Salin link"), url); // clipboard blocked by the browser: show it to copy by hand
  }
}

/** One LIVE on the wall. */
function WallTile({ c, watching, withAds, loading, acts = [], pace = [], ctl, create, boosts, auto, reloadAuto }: {
  auto?: AutoView | null; reloadAuto: () => void;
  watching: Watching;
  boosts?: BoostsNow | null; c: WallCard & { leaving?: boolean }; withAds: boolean; loading: boolean; acts?: Action[]; pace?: PaceChip[];
  /** A LIVE with a GMV Max campaign: on/off, budget and ROI right on the card; "Lagi" opens the full dialog. */
  ctl?: { p: Pacing | undefined; locked: boolean; gate: LiveGate; onOpen: () => void; onDone: () => void };
  /** A LIVE without ads: "Cipta kempen" (or why not / the host's own paused or running campaign). */
  create?: { v: CardVerdict | undefined; gate: LiveGate; onOpen: (adv: string, cid: string) => void; onDone: () => void };
}) {
  const t = useT();
  const [tip, setTip] = useState<string | null>(null);
  const secs = (wallMs(nowWall()) - wallMs(c.started)) / 1000;
  const r = c.room;
  // Several campaigns spending on this one LIVE: a chip with the per-campaign split.
  const spendCamps = c.camps.filter((x) => x.cost > 0).sort((a, b) => b.cost - a.cost);
  const campLine = (x: Room) => t("{c}: spend {s} · ROAS {r}",
    { c: x.campaign_name || x.campaign_id, s: fmtRM(x.cost), r: fmtRoas(x.cost > 0 ? x.gross_revenue / x.cost : 0) });
  // Ad spend state: stopped once a pull made 10+ min after the last spend change still shows the same
  // spend (so ≥ 2 unchanged pulls even at the ~6-min cadence of an unwatched brand), else running.
  // Judged only on fresh data (synced in the last 8 min) so a stalled sync doesn't read as "stopped".
  const ad = (() => {
    if (!withAds || !r?.cost_changed_at || !r.synced_at || r.ended_at) return null;
    const now = wallMs(nowWall());
    if (now - wallMs(r.synced_at) > SPEND_FRESH_MIN * 60_000) return null;
    const idle = Math.max(0, wallMs(r.synced_at) - wallMs(r.cost_changed_at));
    const at = fmtTime(r.cost_changed_at.slice(11, 16));
    return idle >= AD_IDLE_MS
      ? { on: false, label: t("Iklan berhenti"), cls: "bg-red-100 text-red-800",
          tip: t("Spend tidak berubah sejak {time} ({n} minit) — semak bajet & status kempen GMV Max akaun ini.", { time: at, n: Math.floor(Math.max(0, now - wallMs(r.cost_changed_at)) / 60_000) }) }
      : { on: true, label: t("Iklan berjalan"), cls: "bg-emerald-100 text-emerald-800",
          tip: t("Spend masih naik — kali terakhir berubah {time}.", { time: at }) };
  })();
  const cell = (label: string, value: string, n?: number | null) => (
    <div className="min-w-0"><dt className="truncate text-xs lg:text-[10px] uppercase text-muted-fg">{label}</dt>
      <dd className="truncate font-semibold tabular-nums"><Flash value={n}>{value}</Flash></dd>
    </div>
  );
  const myBoosts = boosts?.list.filter((x) => x.room_id === r?.room_id) ?? [];
  // TikTok's GMV Max ROI; sales ÷ spend marked "anggaran" while TikTok's gross has not arrived (lib/liveRoas.ts).
  const ro = r ? liveRoas(r.gross_revenue, c.gmv, r.cost) : null;
  // First hour / small spend: the ROAS still moves a lot while the ad spend catches up (lib/liveCardRules.ts).
  const early = !!r && earlyRoas(secs / 60, r.cost);
  // Minutes the ad spend has not moved (fresh pulls only; null = unknown) — the card's "Tidak dihantar" label.
  const stallMin = r ? stallMinutes({
    nowMs: wallMs(nowWall()), syncedMs: r.synced_at ? wallMs(r.synced_at) : null,
    changedMs: r.cost_changed_at ? wallMs(r.cost_changed_at) : null, startedMs: wallMs(c.started), cost: r.cost, ended: !!r.ended_at,
  }) : null;
  return (
    <div className={`glass flex min-w-0 flex-col rounded-2xl p-2.5 ${c.leaving ? "live-card-out" : "live-card-in"} ${loading && !c.leaving ? "live-shimmer" : ""}`}>
      <div className="flex items-start justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <CreatorAvatar username={c.username || c.account} size="lg" />
          <AccLabel username={c.account} aff={c.aff} className="text-sm font-extrabold"
            sub={c.nickname && c.nickname !== c.account ? c.nickname : null} />
        </div>
        <span className="chip shrink-0 bg-red-100 !px-1.5 text-red-700">
          <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-red-500" />
          </span>LIVE
        </span>
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        {c.type && <span className="chip bg-slate-100 !px-1.5 !py-0 text-xs lg:text-[10px] text-slate-700">{accLabel(t, c.type)}</span>}
        {withAds && (r
          ? <span className="chip bg-sky-100 !px-1.5 !py-0 text-xs lg:text-[10px] text-sky-800" title={r.campaign_name ?? ""}>{t("Iklan GMV Max")}</span>
          : <span className="chip bg-yellow-100 !px-1.5 !py-0 text-xs lg:text-[10px] text-yellow-800">{t("Tiada iklan")}</span>)}
        {withAds && spendCamps.length > 1 && (
          <button type="button" onClick={() => setTip((v) => (v === "camps" ? null : "camps"))} aria-expanded={tip === "camps"}
            title={spendCamps.map(campLine).join("\n")}
            className="chip cursor-pointer bg-sky-100 !px-1.5 !py-0 text-xs lg:text-[10px] font-semibold text-sky-800">
            {t("{n} kempen", { n: spendCamps.length })}
          </button>
        )}
        {c.demo && <span className="chip bg-amber-100 !px-1.5 !py-0 text-xs lg:text-[10px] text-amber-800">{t("DEMO")}</span>}
      </div>
      {(acts.length > 0 || ad || pace.length > 0) && (
        <div className="mt-1 flex flex-wrap gap-1">
          {pace.map((p) => (
            <button key={p.key} type="button" onClick={() => setTip((v) => (v === `p-${p.key}` ? null : `p-${p.key}`))} title={p.tip}
              aria-expanded={tip === `p-${p.key}`}
              className={`chip cursor-pointer !px-1.5 !py-0 text-xs lg:text-[10px] font-semibold ${p.red ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-900"}`}>
              <AlertTriangle className="mr-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{p.label}
            </button>
          ))}
          {ad && (
            <button type="button" onClick={() => setTip((v) => (v === "ad" ? null : "ad"))} title={ad.tip} aria-expanded={tip === "ad"}
              className={`chip cursor-pointer !px-1.5 !py-0 text-xs lg:text-[10px] font-semibold ${ad.cls}`}>
              <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${ad.on ? "bg-emerald-500" : "bg-red-500"}`} aria-hidden="true" />{ad.label}
            </button>
          )}
          {acts.map((a) => (
            <button key={a.badge} type="button" onClick={() => setTip((v) => (v === a.badge ? null : a.badge!))}
              title={`${a.kind}: ${a.action}`} aria-expanded={tip === a.badge}
              className={`chip cursor-pointer !px-1.5 !py-0 text-xs lg:text-[10px] font-semibold ${BADGE[a.badge!].cls}`}>
              {t(BADGE[a.badge!].label)}
            </button>
          ))}
        </div>
      )}
      {tip === "ad" && ad && <p className="mt-1 rounded-lg bg-white/80 p-1.5 text-xs text-ink">{ad.tip}</p>}
      {tip === "camps" && (
        <ul className="mt-1 space-y-0.5 rounded-lg bg-white/80 p-1.5 text-xs text-ink">
          {spendCamps.map((x) => <li key={`${x.advertiser_id}|${x.campaign_id}`} className="break-words">{campLine(x)}</li>)}
        </ul>
      )}
      {tip?.startsWith("p-") && (() => {
        const p = pace.find((x) => `p-${x.key}` === tip);
        return p ? <p className="mt-1 rounded-lg bg-white/80 p-1.5 text-xs text-ink">{p.tip}</p> : null;
      })()}
      {tip && tip !== "ad" && !tip.startsWith("p-") && (() => {
        const a = acts.find((x) => x.badge === tip);
        return a ? <p className="mt-1 rounded-lg bg-white/80 p-1.5 text-xs text-ink"><b>{a.kind}</b> — {a.action}</p> : null;
      })()}
      {/* Three rows (owner 29-12-2026: shorter card): sales + time, then views / viewers / orders, then items / spend / ROAS. */}
      <div className="mt-1.5 flex items-end justify-between gap-2">
        <p className="min-w-0 truncate text-xl font-extrabold leading-tight tabular-nums text-ink"><Flash value={c.gmv}>{fmtRM(c.gmv)}</Flash></p>
        <p className="shrink-0 text-right text-[11px] leading-tight tabular-nums text-muted-fg">
          {t("Mula")} {fmtTime(c.started.slice(11, 16))}
          <span className="block font-semibold text-ink" title={t("Tempoh")}>{clock(secs)}</span>
        </p>
      </div>
      <dl className="mt-1 grid grid-cols-[0.8fr_1.3fr_0.9fr] gap-x-1 gap-y-0.5 text-xs">
        {cell("Views", fmtNum(c.views), c.views)}
        {/* Watching right now, in place of the unique-viewer total (owner 30-12-2026). */}
        <WatchingCell w={c.demo ? { ...watching, invite: null } : watching} />
        {cell(t("Pesanan"), fmtNum(c.orders), c.orders)}
        {cell(t("Item"), c.items == null ? "—" : fmtNum(c.items), c.items)}
        {withAds && cell("Spend", r ? fmtRM(r.cost) : "—", r?.cost)}
        {/* Same ROAS as the WhatsApp report. */}
        {withAds && cell("ROAS", ro ? fmtRoas(ro.v) : "—", ro ? ro.v : null)}
      </dl>
      {/* One note under the numbers. */}
      {withAds && r && (
        <p className={`text-[11px] leading-tight lg:text-[10px] ${ro?.est ? "text-amber-800" : "text-muted-fg"}`}>
          {ro?.est ? t("anggaran — jualan ÷ belanja; ROI TikTok belum masuk") : early ? t("awal — belanja iklan masih menyusul") : t("iklan: lag ~5–15 min")}
        </p>
      )}
      {c.product !== "—" && <p className="mt-0.5 truncate text-xs text-muted-fg" title={c.product}>{t("Produk")}: <span className="pv">{c.product}</span></p>}
      {/* One ROI on the card: the ROAS tile's (TikTok gross ÷ spend, lib/liveRoas.ts), not the room's own roi field. */}
      {ctl && r && ctl.p && <LiveAdInline p={ctl.p} roi={ro && !ro.est ? ro.v : r.roi} roiKnown={!!ro && !ro.est}
        liveSpend={liveSpendOf(c, ctl.p.campaign_id)} ageMin={secs / 60} stallMin={stallMin} selling={c.gmv > 0 || c.orders > 0}
        gate={ctl.gate} onDone={ctl.onDone} onMore={ctl.onOpen} />}
      {withAds && r && !c.leaving && <AutoAdsCard view={auto ?? null} reload={reloadAuto} account={r.tt_account_name} campaignId={r.campaign_id} roomId={r.room_id ?? null} />}
      {withAds && r && !c.demo && myBoosts.length > 0 && <BoostRow boosts={boosts ?? null} room={r} />}
      {create && c.username && <LiveCardCreate username={c.username} v={create.v} gate={create.gate} onOpen={create.onOpen} onDone={create.onDone} />}
      {/* No synced row for this campaign yet (e.g. paused before today): ROI only + the full dialog. */}
      {ctl && r && !ctl.p && (
        <div className="mt-2 space-y-0.5 rounded-lg border border-line bg-white/70 p-1.5 text-xs">
          <p className="flex justify-between gap-1"><span className="text-muted-fg">ROI</span>
            <span className="truncate font-semibold tabular-nums">{fmtRoas(ro && !ro.est ? ro.v : r.roi)}</span></p>
          <button type="button" onClick={ctl.onOpen} title={ctl.locked ? t("Kawalan iklan dikunci — buka untuk lihat sebabnya.") : undefined}
            className="btn-ghost mt-1 w-full justify-center !py-1 text-xs">
            {ctl.locked ? <Lock className="h-3.5 w-3.5" aria-hidden="true" /> : <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
            {t("Kawal iklan")}
          </button>
        </div>
      )}
      <div className="mt-auto flex items-center justify-between gap-1 pt-1">
        <p className="text-xs lg:text-[10px] text-muted-fg tabular-nums">{c.updated ? `${t("dikemas kini")} ${c.updated.slice(11, 19)}` : ""}</p>
        {c.username && !c.demo && (
          <a href={`https://www.tiktok.com/@${encodeURIComponent(c.username)}/live`} target="_blank" rel="noopener noreferrer"
            className="touch-link inline-flex items-center gap-0.5 text-xs lg:text-[10px] font-semibold text-primary hover:underline" title={t("Buka LIVE di TikTok")}>
            TikTok<ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  );
}

/* ── Report LIVE ────────────────────────────────────────────────── */

/** "5 PETANG" style label for an hour of the day (0–23). */
function slotLabel(h: number, t: TFn): string {
  if (h === 0) return t("12 TENGAH MALAM");
  if (h < 12) return t("{h} PAGI", { h });
  if (h === 12) return t("12 TENGAH HARI");
  if (h < 19) return t("{h} PETANG", { h: h - 12 });
  return t("{h} MALAM", { h: h - 12 });
}
const waMoney = (n: number) => `RM${Number.isInteger(Math.round(n * 100) / 100) ? Math.round(n) : n.toFixed(2)}`;

/**
 * One LIVE in the report — the marketer's "Reporting Affiliate" columns. Seller Center is the main
 * source (Total Sales, Viewers, Items, time); GMV Max only adds Budget / Spend / Gross / ROI.
 */
type RepRow = {
  key: string; user: string; sub: string | null; date: string; start: string; end: string | null;
  /** "Name (AFL-…)" of the registered affiliate linked to the account (display + WhatsApp). */
  aff: string | null;
  sales: number | null; viewers: number | null; items: number | null; secs: number;
  budget: number | null; spend: number | null; gross: number | null;
  /** WhatsApp "View" (= the Viewers column): GMV Max LIVE views when the LIVE has an ad match, else the shop's views. */
  views: number; adAccount: string | null; product: string;
};
const repRoi = (r: RepRow) => (r.spend && r.gross != null ? r.gross / r.spend : null);

/** A Seller Center LIVE (+ its GMV Max match when ads are connected). */
function scRow(l: ShopLive, ads: boolean, catalogue: Cat[]): RepRow {
  const matched = ads && !!l.ad_match;
  const nick = l.creator_nickname && l.creator_nickname !== l.creator_username ? l.creator_nickname : null;
  return {
    key: `s${l.live_id}`, user: l.creator_username || l.creator_nickname || "—",
    sub: nick, aff: l.aff ?? null,
    date: l.date, start: l.started_at, end: l.ended_at,
    sales: l.gmv, viewers: matched && (l.ad_views ?? 0) > 0 ? l.ad_views! : l.views, items: l.items_sold, secs: liveSecs(l),
    budget: matched ? l.ad_budget ?? null : null, spend: matched ? l.ad_cost : null, gross: matched ? l.ad_gmv : null,
    views: matched && (l.ad_views ?? 0) > 0 ? l.ad_views! : l.views, adAccount: matched ? l.ad_account ?? null : null,
    product: productName(l.campaign_name, catalogue),
  };
}

/** A GMV Max room (brand with ads but no TikTok Shop connected: no Seller Center figures). */
function roomRow(r: Room, catalogue: Cat[]): RepRow {
  const start = (r.launched_at || "").replace("T", " ");
  const end = r.live_status === "END" && r.ended_at ? r.ended_at.replace("T", " ") : null;
  const secs = start ? Math.max(0, ((end ? wallMs(end) : wallMs(nowWall())) - wallMs(start)) / 1000) : 0;
  return {
    key: `r${r.id}`, user: r.tt_account_name || "—", sub: null, aff: r.aff ?? null,
    date: start.slice(0, 10), start, end, sales: null, viewers: null, items: null, secs,
    budget: null, spend: r.cost, gross: r.gross_revenue, views: r.live_views,
    adAccount: r.advertiser_name || r.advertiser_id, product: productOf(r, catalogue),
  };
}

/** The marketer columns, in the marketer's order (+ Ad Account last). */
function repCols(t: TFn, brand: string): Col<RepRow>[] {
  return [
    { key: "user", label: "Live User", get: (r) => r.user, render: (r) => (
      <span className="flex max-w-[220px] items-center gap-2">
        <CreatorAvatar username={r.user} />
        <AccLabel username={r.user} aff={r.aff} sub={r.sub} />
      </span>
    ) },
    { key: "brand", label: "Brand", get: () => brand || "—", className: "pv whitespace-nowrap" },
    { key: "date", label: t("Tarikh"), get: (r) => r.date, fmt: "date", className: "whitespace-nowrap tabular-nums" },
    { key: "time", label: t("Masa"), get: (r) => `${hm(r.start.replace(" ", "T"))}–${r.end ? hm(r.end.replace(" ", "T")) : "LIVE"}`,
      render: (r) => (
        <span className="whitespace-nowrap tabular-nums">
          {fmtTime(r.start.slice(11, 16))} – {r.end ? fmtTime(r.end.slice(11, 16)) : <span className="chip bg-red-100 text-red-700">LIVE</span>}
        </span>
      ) },
    { key: "sales", label: "Total Sales", get: (r) => r.sales, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "viewers", label: "Viewers", get: (r) => r.viewers, fmt: "num", right: true, total: true },
    { key: "items", label: "Items", get: (r) => r.items, fmt: "num", right: true, total: true },
    { key: "dur", label: t("Tempoh"), get: (r) => r.secs, fmt: "dur", right: true, total: true },
    { key: "budget", label: "Budget", get: (r) => r.budget, fmt: "rm", right: true },
    { key: "spend", label: "Spend", get: (r) => r.spend, fmt: "rm", right: true, total: true },
    { key: "gross", label: "Gross", get: (r) => r.gross, fmt: "rm", right: true, total: true },
    { key: "roi", label: "ROI", get: repRoi, fmt: "roas", right: true, className: "font-semibold",
      total: (rows) => { const s = sum(rows, (r) => r.spend ?? 0); return s > 0 ? roas(sum(rows, (r) => r.gross ?? 0), s) : null; } },
    { key: "adacc", label: t("Akaun Iklan"), get: (r) => r.adAccount, className: "pv max-w-[180px] truncate text-xs text-muted-fg" },
  ];
}

/**
 * Group finished LIVEs by the hour they ended (rounded to the nearest hour) into the owner's
 * WhatsApp format, one block per account. GMV = Total Sales (Seller Center) when the shop is
 * connected; ROAS = TikTok's GMV Max ROI, else that GMV ÷ Spend marked "(anggaran)" (lib/liveRoas.ts; "—" only
 * when the LIVE has no ad data, like its Spend line).
 */
function waGroups(rows: RepRow[], t: TFn, win?: TimeWin, en = false) {
  const groups = new Map<string, { key: string; title: string; rows: RepRow[] }>();
  for (const r of rows) {
    if (!r.end) continue;
    // A time window: one block per MYT start date, titled with the window ("12:00–2:00 PTG").
    if (win?.on) {
      const d = r.date || r.start.slice(0, 10);
      const title = t("REPORT TAMAT LIVE {slot} ({d}/{m})", { slot: winLabel(win, en), d: Number(d.slice(8, 10)), m: Number(d.slice(5, 7)) });
      if (!groups.has(d)) groups.set(d, { key: d, title, rows: [] });
      groups.get(d)!.rows.push(r);
      continue;
    }
    const e = new Date(`${r.end.replace(" ", "T").slice(0, 19)}Z`);
    e.setUTCMinutes(e.getUTCMinutes() + 30);
    const h = e.getUTCHours();
    const key = `${e.toISOString().slice(0, 10)} ${String(h).padStart(2, "0")}`;
    const title = t("REPORT TAMAT LIVE {slot} ({d}/{m})", { slot: slotLabel(h, t), d: e.getUTCDate(), m: e.getUTCMonth() + 1 });
    if (!groups.has(key)) groups.set(key, { key, title, rows: [] });
    groups.get(key)!.rows.push(r);
  }
  return [...groups.values()]
    .sort((a, b) => b.key.localeCompare(a.key))
    .map((g) => ({
      key: g.key, title: g.title, n: g.rows.length,
      text: [
        g.title,
        ...g.rows.map((r) => {
          return [
            "",
            `${t("Produk")}: ${r.product}`,
            `Acc : ${r.user}${r.aff ? ` (${r.aff.replace(/\s*\([^)]*\)$/, "")})` : ""}`,
            `View : ${Math.round(r.views)}`,
            `Spend: ${r.spend == null ? "—" : `RM${r.spend.toFixed(2)}`}`,
            `GMV: ${waMoney(r.sales ?? r.gross ?? 0)}`,
            `ROAS: ${r.spend == null ? "—" : liveRoasText(liveRoas(r.gross, r.sales ?? r.gross ?? 0, r.spend), t("anggaran"))}`,
          ].join("\n");
        }),
      ].join("\n"),
    }));
}

/** LIVE count, Total Sales, Viewers, hours; + Spend / Gross / ROI / Items once GMV Max is in. */
function ReportKpis({ rows, prev, ads }: { rows: RepRow[]; prev?: { lives?: number; gmv?: number; spend?: number }; ads: boolean }) {
  const t = useT();
  const shop = rows.some((r) => r.sales != null);
  const sales = sum(rows, (r) => r.sales ?? 0), spend = sum(rows, (r) => r.spend ?? 0), gross = sum(rows, (r) => r.gross ?? 0);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Kpi Icon={Radio} label="LIVE" value={fmtNum(rows.length)} cur={prev?.lives != null ? rows.length : undefined} prev={prev?.lives} />
      {shop && <Kpi Icon={TrendingUp} label="Total Sales" value={fmtRM(sales)} cur={prev?.gmv != null ? sales : undefined} prev={prev?.gmv} />}
      {shop && <Kpi Icon={Users} label="Viewers" value={fmtNum(sum(rows, (r) => r.viewers ?? 0))} />}
      <Kpi Icon={Clock} label={t("Jam LIVE")} value={t("{h}j {m}m", hoursMins(sum(rows, (r) => r.secs)))} />
      {ads && <Kpi Icon={Wallet} label="Spend" value={fmtRM(spend)} cur={prev?.spend != null ? spend : undefined} prev={prev?.spend} neutral />}
      {ads && <Kpi Icon={TrendingUp} label="Gross" value={fmtRM(gross)} />}
      {ads && <Kpi Icon={Gauge} label="ROI" value={spend > 0 ? fmtRoas(roas(gross, spend)) : "—"} />}
      {shop && <Kpi Icon={ShoppingBag} label="Items" value={fmtNum(sum(rows, (r) => r.items ?? 0))} />}
    </div>
  );
}

/** Buttons + WhatsApp block + KPIs + table, shared by both sources. */
function ReportBody({ rows: all, prev, ads, from, to }: {
  rows: RepRow[]; prev?: { lives?: number; gmv?: number; spend?: number }; ads: boolean; from: string; to: string;
}) {
  const t = useT();
  const en = useLang() === "en";
  const brand = useBrandName();
  const { win } = useWindow();
  const [showWa, setShowWa] = useState(false);
  const rows = useMemo(() => (win.on ? all.filter((r) => inWindow(win, r.start, r.end)) : all), [all, win]);
  const groups = useMemo(() => waGroups(rows, t, win, en), [rows, t, win, en]);
  const cols = useMemo(() => repCols(t, brand), [t, brand]);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button className="btn !py-2" onClick={() => setShowWa((v) => !v)} disabled={groups.length === 0}
          title={groups.length === 0 ? t("Tiada LIVE yang sudah tamat dalam julat ini") : ""}>
          <Copy className="h-4 w-4" aria-hidden="true" />{t("Salin format WhatsApp")}
        </button>
      </div>
      {showWa && groups.length > 0 && <WaBlock groups={groups} />}
      <ReportKpis rows={rows} prev={win.on ? undefined : prev} ads={ads} />
      <DataTable title={t("Report LIVE — setiap sesi")} rows={rows} cols={cols} rowKey={(r) => r.key} minWidth={1320}
        csvName={`report-live-${from}_${to}.csv`} empty={t("Tiada LIVE dalam julat tarikh ini.")} />
    </>
  );
}

function ReportTab({ catalogue, goTab }: { catalogue: Cat[]; goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useJson<RoomsResp>(`/api/brand/data?view=report&from=${from}&to=${to}`);
  const rows = useMemo(() => (res.data?.rooms ?? []).map((r) => roomRow(r, catalogue)), [res.data, catalogue]);
  // A connected TikTok Shop is the main source: every LIVE (ads or not), GMV Max matched onto it.
  if (shopMain(res.data))
    return <ScReport catalogue={catalogue} goTab={goTab} linked={adsLink(res.data)} />;
  return (
    <Frame res={res} from={from} to={to} goTab={goTab}>
      {(d) => (
        <>
          <ReportBody rows={rows} prev={d.prev} ads from={from} to={to} />
          <Note>{t("Tiada TikTok Shop disambung: setiap LIVE datang dari GMV Max (Spend, Gross, ROI). Sambung TikTok Shop untuk Total Sales, Viewers & Items dari Seller Center.")}</Note>
        </>
      )}
    </Frame>
  );
}

/** Report LIVE from the Seller Center LIVE list, with GMV Max spend / gross / ROI matched in. */
function ScReport({ catalogue, goTab, linked }: { catalogue: Cat[]; goTab: (k: string) => void; linked: AdsLink }) {
  const t = useT();
  const { from, to } = useRange();
  const res = useShop<LivesResp>("lives", from, to);
  const ads = !!res.data?.ads_ready;
  const rows = useMemo(() => (res.data?.rows ?? []).map((l) => scRow(l, ads, catalogue)), [res.data, ads, catalogue]);
  return (
    <div className="space-y-4">
      {res.data && !ads && <AdsHint goTab={goTab} linked={linked} />}
      <ShopFrame res={res} goTab={goTab} from={from} to={to} lives uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE"]}
        what="setiap LIVE kedai (rasmi, marketing & affiliate)">
        {(d) => (
          <>
            <ReportBody rows={rows} prev={d.prev} ads={ads} from={from} to={to} />
            <Note>
              {ads
                ? t("Total Sales & Items = Seller Center (setiap LIVE kedai). Budget, Spend, Gross & ROI = GMV Max, dipadankan ikut ID LIVE, atau akaun + masa; \"—\" = LIVE tanpa iklan. Viewers = LIVE views GMV Max bila LIVE ada iklan, jika tidak views Seller Center (sama seperti View dalam WhatsApp). ROI = Gross ÷ Spend. Format WhatsApp: GMV = Total Sales, ROAS = ROI.")
                : !linked.linked
                  ? t("Setiap LIVE kedai (rasmi, marketing & affiliate) dari TikTok Shop Analytics. Format WhatsApp guna View & GMV kedai; Spend & ROAS \"—\" sehingga GMV Max disambung.")
                  : linked.picked
                    ? t("Setiap LIVE kedai (rasmi, marketing & affiliate) dari TikTok Shop Analytics. Format WhatsApp guna View & GMV kedai; Spend & ROAS \"—\" sehingga kempen GMV Max mula berjalan.")
                    : t("Setiap LIVE kedai (rasmi, marketing & affiliate) dari TikTok Shop Analytics. Format WhatsApp guna View & GMV kedai; Spend & ROAS \"—\" sehingga akaun iklan & kedai dipilih di tab Sambungan.")}
            </Note>
          </>
        )}
      </ShopFrame>
    </div>
  );
}

/* ── Ringkasan ──────────────────────────────────────────────────── */

type Gran = "day" | "week" | "month";

function periodKey(date: string, g: Gran): string {
  if (g === "day") return date;
  if (g === "month") return date.slice(0, 7);
  // ISO-ish week: the Monday that starts it.
  const d = new Date(`${date}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
function periodLabel(key: string, g: Gran, t: TFn): string {
  if (g === "month") {
    const [y, m] = key.split("-");
    return `${t(["Jan", "Feb", "Mac", "Apr", "Mei", "Jun", "Jul", "Ogo", "Sep", "Okt", "Nov", "Dis"][Number(m) - 1])} ${y}`;
  }
  const [, m, d] = key.split("-");
  return g === "week" ? t("Mgg {d}/{m}", { d, m: Number(m) }) : `${Number(d)}/${Number(m)}`;
}

type Agg = { key: string; lives: number; views: number; spend: number; gmv: number; orders: number };
function aggregate(rooms: Room[], keyOf: (r: Room) => string): Agg[] {
  const m = new Map<string, Agg>();
  for (const r of rooms) {
    const k = keyOf(r);
    const a = m.get(k) ?? { key: k, lives: 0, views: 0, spend: 0, gmv: 0, orders: 0 };
    a.lives += 1; a.views += r.live_views; a.spend += r.cost; a.gmv += r.gross_revenue; a.orders += r.orders;
    m.set(k, a);
  }
  return [...m.values()];
}

function SummaryTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const [gran, setGran] = useState<Gran>("day");
  const res = useJson<RoomsResp>(`/api/brand/data?view=report&from=${from}&to=${to}`);
  const rooms = res.data?.rooms ?? [];
  const periods = useMemo(
    () => aggregate(rooms, (r) => periodKey(r.launched_at?.slice(0, 10) || "", gran)).sort((a, b) => a.key.localeCompare(b.key)),
    [rooms, gran]
  );
  const byAcc = useMemo(() => aggregate(rooms, (r) => r.tt_account_name || "—").sort((a, b) => b.gmv - a.gmv), [rooms]);
  const byAdv = useMemo(() => aggregate(rooms, (r) => r.advertiser_name || r.advertiser_id).sort((a, b) => b.spend - a.spend), [rooms]);

  return (
    <Frame res={res} from={from} to={to} goTab={goTab} shop={() => <ShopSummary goTab={goTab} />}>
      {(d) => (
        <>
          <div className="flex rounded-xl bg-white/70 p-1 sm:w-fit">
            {([["day", "Harian"], ["week", "Mingguan"], ["month", "Bulanan"]] as [Gran, string][]).map(([g, l]) => (
              <button key={g} onClick={() => setGran(g)}
                className={`flex-1 cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold ${gran === g ? "bg-primary text-primary-fg" : "text-ink hover:bg-primary/10"}`}>
                {t(l)}
              </button>
            ))}
          </div>

          <RoomTotals rooms={rooms} prev={d.prev} />

          <ShopLiveShare goTab={goTab} />

          <SpendGmvChart title={gran === "day" ? t("LIVE — Spend & GMV ikut hari (RM)") : gran === "week" ? t("LIVE — Spend & GMV ikut minggu (RM)") : t("LIVE — Spend & GMV ikut bulan (RM)")}
            periods={periods.map((p) => ({ key: p.key, label: periodLabel(p.key, gran, t), spend: p.spend, gmv: p.gmv, note: `${p.lives} LIVE` }))} />

          <div className="glass overflow-x-auto rounded-2xl">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted-fg">
                <tr>
                  {/* {ctx} is an empty marker: same BM "Tempoh", but EN "Period" here (LIVE cards: "Duration"). */}
                  <th className="px-3 py-3 font-semibold">{t("Tempoh{ctx}", { ctx: "" })}</th>
                  <th className="px-3 py-3 text-right font-semibold">LIVE</th>
                  <th className="px-3 py-3 text-right font-semibold">Views</th>
                  <th className="px-3 py-3 text-right font-semibold">Spend</th>
                  <th className="px-3 py-3 text-right font-semibold">GMV</th>
                  <th className="px-3 py-3 text-right font-semibold">ROAS</th>
                  <th className="px-3 py-3 text-right font-semibold">Orders</th>
                </tr>
              </thead>
              <tbody>
                {periods.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-fg">{t("Tiada data dalam julat ini.")}</td></tr>
                ) : [...periods].reverse().map((p) => (
                  <tr key={p.key} className="border-b border-line/60 last:border-0">
                    <td className="px-3 py-2 font-semibold text-ink">{periodLabel(p.key, gran, t)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{p.lives}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtNum(p.views)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtRM(p.spend)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtRM(p.gmv)}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmtRoas(roas(p.gmv, p.spend))}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtNum(p.orders)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid gap-4 2xl:grid-cols-2">
            <AggTable title={t("Top akaun TikTok (ikut GMV)")} rows={byAcc.slice(0, 15)} label={(k) => `@${k}`} />
            <AggTable title={t("Ikut akaun iklan")} rows={byAdv} label={(k) => k} />
          </div>
        </>
      )}
    </Frame>
  );
}

function AggTable({ title, rows, label }: { title: string; rows: Agg[]; label: (k: string) => string }) {
  const t = useT();
  return (
    <div className="glass overflow-x-auto rounded-2xl">
      <p className="border-b border-line px-4 py-3 text-sm font-bold text-ink">{title}</p>
      <table className="w-full min-w-[480px] text-sm">
        <thead className="text-left text-xs uppercase tracking-wide text-muted-fg">
          <tr>
            <th className="px-3 py-2 font-semibold">{t("Akaun")}</th>
            <th className="px-3 py-2 text-right font-semibold">LIVE</th>
            <th className="px-3 py-2 text-right font-semibold">Spend</th>
            <th className="px-3 py-2 text-right font-semibold">GMV</th>
            <th className="px-3 py-2 text-right font-semibold">ROAS</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={5} className="px-4 py-6 text-center text-muted-fg">{t("Tiada data.")}</td></tr>
          ) : rows.map((a) => (
            <tr key={a.key} className="border-t border-line/60">
              <td className="pv max-w-[220px] truncate px-3 py-2 font-semibold text-ink" title={a.key}>{label(a.key)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{a.lives}</td>
              <td className="px-3 py-2 text-right tabular-nums">{fmtRM(a.spend)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{fmtRM(a.gmv)}</td>
              <td className="px-3 py-2 text-right font-semibold tabular-nums">{fmtRoas(roas(a.gmv, a.spend))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Report LIVE & Ringkasan from the TikTok Shop LIVE list (no GMV Max) ── */

/** The WhatsApp copy block (one card per end-of-LIVE slot). */
function WaBlock({ groups }: { groups: { key: string; title: string; n: number; text: string }[] }) {
  const t = useT();
  return (
    <div className="glass space-y-3 rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">{t("Report ikut slot tamat LIVE — salin & tampal ke WhatsApp")}</p>
        <button className="btn-ghost !py-1.5 text-xs" onClick={() => copyText(groups.map((g) => g.text).join("\n\n\n"), t)}>
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin semua")}
        </button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {groups.map((g) => (
          <div key={g.key} className="min-w-0 rounded-xl border border-line bg-white/70 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="min-w-0 text-xs font-bold text-ink">{g.title} · {t("{n} akaun", { n: g.n })}</p>
              <button className="btn shrink-0 !px-2.5 !py-1 text-xs" onClick={() => copyText(g.text, t)}>
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />{t("Salin")}
              </button>
            </div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-xs text-ink">
              {/* Product & account names are privacy-blurred; the copied text is unchanged. */}
              {g.text.split("\n").map((line, i) => {
                const head = ["Acc : ", `${t("Produk")}: `].find((p) => line.startsWith(p));
                return <Fragment key={i}>{i > 0 && "\n"}{head ? <>{head}<span className="pv">{line.slice(head.length)}</span></> : line}</Fragment>;
              })}
            </pre>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-fg">{t("Hanya menyalin teks — tiada mesej dihantar.")}</p>
    </div>
  );
}

/** LIVE totals from shop sessions (no spend / ROAS). */
function ShopLiveKpis({ rows, prev }: { rows: ShopLive[]; prev?: { lives: number; gmv: number } }) {
  const t = useT();
  const gmv = sum(rows, (r) => r.gmv);
  const secs = sum(rows, liveSecs);
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Kpi Icon={Radio} label="LIVE" value={fmtNum(rows.length)} cur={prev && rows.length} prev={prev?.lives} />
      <Kpi Icon={Clock} label={t("Jam LIVE")} value={t("{h}j {m}m", hoursMins(secs))} />
      <Kpi Icon={Eye} label="Views" value={fmtNum(sum(rows, (r) => r.views))} />
      <Kpi Icon={Users} label={t("Penonton")} value={fmtNum(sum(rows, (r) => r.viewers))} />
      <Kpi Icon={TrendingUp} label="GMV" value={fmtRM(gmv)} cur={prev && gmv} prev={prev?.gmv} />
      <Kpi Icon={ShoppingBag} label="Orders" value={fmtNum(sum(rows, (r) => r.orders))} />
    </div>
  );
}

type ShopAgg = { key: string; lives: number; views: number; viewers: number; gmv: number; orders: number; secs: number; type: string };
function aggShop(rows: ShopLive[], keyOf: (r: ShopLive) => string): ShopAgg[] {
  const m = new Map<string, ShopAgg>();
  for (const r of rows) {
    const k = keyOf(r);
    const a = m.get(k) ?? { key: k, lives: 0, views: 0, viewers: 0, gmv: 0, orders: 0, secs: 0, type: r.account_type };
    a.lives += 1; a.views += r.views; a.viewers += r.viewers; a.gmv += r.gmv; a.orders += r.orders; a.secs += liveSecs(r);
    m.set(k, a);
  }
  return [...m.values()];
}

/** Ringkasan without GMV Max: whole-shop totals + LIVE totals from the shop sessions. */
function ShopSummary({ goTab }: { goTab: (k: string) => void }) {
  const t = useT();
  const { from, to } = useRange();
  const [gran, setGran] = useState<Gran>("day");
  const res = useShop<LivesResp>("lives", from, to);
  const lives = useMemo(() => res.data?.rows ?? [], [res.data]);
  const periods = useMemo(() => aggShop(lives, (r) => periodKey(r.date, gran)).sort((a, b) => a.key.localeCompare(b.key)), [lives, gran]);
  const byAcc = useMemo(() => aggShop(lives, (r) => r.creator_username || "—").sort((a, b) => b.gmv - a.gmv).slice(0, 15), [lives]);
  const pCols: Col<ShopAgg>[] = [
    // {ctx} is an empty marker: same BM "Tempoh", but EN "Period" here (LIVE cards: "Duration").
    { key: "key", label: t("Tempoh{ctx}", { ctx: "" }), get: (a) => a.key, render: (a) => <span className="font-semibold text-ink">{periodLabel(a.key, gran, t)}</span> },
    { key: "lives", label: "LIVE", get: (a) => a.lives, fmt: "num", right: true, total: true },
    { key: "secs", label: t("Jam LIVE"), get: (a) => a.secs, fmt: "dur", right: true, total: true },
    { key: "views", label: "Views", get: (a) => a.views, fmt: "num", right: true, total: true },
    { key: "gmv", label: "GMV", get: (a) => a.gmv, fmt: "rm", right: true, total: true, className: "font-semibold" },
    { key: "orders", label: t("Pesanan"), get: (a) => a.orders, fmt: "num", right: true, total: true },
  ];
  const aCols: Col<ShopAgg>[] = [
    { key: "key", label: t("Akaun"), get: (a) => a.key, render: (a) => (
      <span className="block max-w-[200px]"><span className="pv block truncate font-semibold text-ink">@{a.key}</span>
        <span className="text-xs text-muted-fg">{accLabel(t, a.type)}</span></span>
    ) },
    { key: "lives", label: "LIVE", get: (a) => a.lives, fmt: "num", right: true },
    { key: "secs", label: t("Jam LIVE"), get: (a) => a.secs, fmt: "dur", right: true },
    { key: "views", label: "Views", get: (a) => a.views, fmt: "num", right: true },
    { key: "gmv", label: "GMV", get: (a) => a.gmv, fmt: "rm", right: true, className: "font-semibold" },
    { key: "orders", label: t("Pesanan"), get: (a) => a.orders, fmt: "num", right: true },
  ];
  return (
    <div className="space-y-4">
      <ShopOverallSection goTab={goTab} />
      <h2 className="flex items-center gap-2 pt-2 text-sm font-extrabold text-ink">
        <Radio className="h-4 w-4 text-primary" aria-hidden="true" />{t("Setiap LIVE kedai")}
      </h2>
      <ShopFrame res={res} goTab={goTab} from={from} to={to} lives bare uses={["live OFFICIAL", "live MARKETING", "live AFFILIATE"]}
        what="ringkasan LIVE kedai">
        {(d) => (
          <>
            <div className="flex rounded-xl bg-white/70 p-1 sm:w-fit">
              {([["day", "Harian"], ["week", "Mingguan"], ["month", "Bulanan"]] as [Gran, string][]).map(([g, l]) => (
                <button key={g} onClick={() => setGran(g)}
                  className={`flex-1 cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold ${gran === g ? "bg-primary text-primary-fg" : "text-ink hover:bg-primary/10"}`}>
                  {t(l)}
                </button>
              ))}
            </div>
            <ShopLiveKpis rows={lives} prev={d.prev} />
            <SpendGmvChart gmvOnly
              title={gran === "day" ? t("LIVE kedai — GMV ikut hari (RM)") : gran === "week" ? t("LIVE kedai — GMV ikut minggu (RM)") : t("LIVE kedai — GMV ikut bulan (RM)")}
              periods={periods.map((p) => ({ key: p.key, label: periodLabel(p.key, gran, t), spend: 0, gmv: p.gmv, note: t(p.lives === 1 ? "1 LIVE" : "{n} LIVE", { n: p.lives }) }))} />
            <DataTable title={t("LIVE kedai ikut tempoh")} rows={[...periods].reverse()} cols={pCols} rowKey={(a) => a.key} minWidth={640}
              csvName={`ringkasan-live-${from}_${to}.csv`} empty={t("Tiada LIVE kedai dalam julat ini.")} />
            <DataTable title={t("Top akaun LIVE (ikut GMV)")} rows={byAcc} cols={aCols} rowKey={(a) => a.key} minWidth={640}
              defaultSort={{ key: "gmv", dir: -1 }} empty={t("Tiada data.")} />
          </>
        )}
      </ShopFrame>
    </div>
  );
}

/* ── Sambungan ──────────────────────────────────────────────────── */

const CB_ERRORS: Record<string, string> = {
  state: "Pautan sambungan tamat tempoh atau tidak sah. Sila cuba lagi.",
  session: "Sesi log masuk tidak sepadan. Log masuk sebagai brand ini dan cuba lagi.",
  config: "Integrasi TikTok belum dikonfigurasi di server.",
  token: "TikTok menolak kod kebenaran. Sila cuba sambung semula.",
  other_account: "Akaun TikTok for Business ini tiada akses kepada akaun iklan yang sedang disambung, jadi token lama dikekalkan. Sambung semula guna akaun yang sama (akses Admin/Operator), atau Putuskan dahulu jika mahu tukar akaun.",
  no_shop: "Sambung TikTok Shop (Langkah 1) dahulu. Akaun iklan GMV Max dipadankan ikut kedai, jadi ia hanya boleh disambung selepas Seller Center bersambung.",
  other_account_paused: "Akaun TikTok for Business ini tiada akses kepada akaun iklan yang disambung sebelum ini, jadi sambungan masih diputuskan (data disimpan). Sambung semula guna akaun yang sama (akses Admin/Operator), atau tekan \"Padam semua data\" dahulu jika mahu tukar kepada akaun lain.",
};

function ConnectionTab({ configured, onDemo }: { configured: boolean; onDemo: (b: boolean) => void }) {
  const t = useT();
  const tx = useText();
  const params = useSearchParams();
  const { data, loading, error, reload } = useJson<RoomsResp>("/api/brand/data?view=connection");
  useEffect(() => { if (data) onDemo(!!data.connection?.demo); }, [data, onDemo]);
  const [busy, setBusy] = useState<string | null>(null);
  const conn = data?.connection ?? null;
  // Disconnected with the data kept: frozen card, "Sambung semula" / "Padam semua data" only.
  const off = !!conn && !conn.demo && !!conn.disconnected_at;
  const links = data?.links ?? [];
  const shops = data?.shops ?? [];
  const rates = data?.rates ?? [];
  const shopNames = shops.map((s) => s.shop_name || s.shop_id).join(", ");
  // A first real connection waits for Seller Center (the server says the same: /api/tiktok-ads/connect).
  const needShop = configured && !conn && !shops.length;
  // This shop's ad accounts first; the rest of the TikTok login (other shops / no GMV Max shop) is listed
  // collapsed, as not counted. No shop connected (e.g. demo) → everything is "this shop".
  // (A demo ads connection is never split: its sample accounts don't carry a real shop id.)
  const shopIds = new Set(shops.map((x) => x.shop_id));
  const split = shopIds.size > 0 && !conn?.demo;
  const mine = split ? links.filter((l) => shopIds.has(l.store_id)) : links;
  const others = split ? links.filter((l) => !shopIds.has(l.store_id)) : [];
  const linkRow = (l: LinkRow) => {
                const k = `${l.advertiser_id}:${l.store_id}`;
                const cur = l.currency || "MYR";
                const foreign = cur !== "MYR";
                const rate = rates.find((r) => r.currency === cur);
                const status = l.link_status ?? (l.selected ? "linked" : null);
                return (
                  <tr key={k} className={`border-t border-line/60 ${l.selected ? "" : "text-muted-fg"}`}>
                    <td className="px-4 py-2.5">
                      <p className={`pv font-semibold ${l.selected ? "text-ink" : ""}`}>{l.advertiser_name || l.advertiser_id}</p>
                      <p className="font-mono text-xs text-muted-fg">{l.advertiser_id}</p>
                      <BillingLinks adv={l.advertiser_id} className="mt-1" />
                    </td>
                    <td className="px-4 py-2.5">
                      {l.store_id ? (
                        <>
                          <p className={`pv font-semibold ${l.selected ? "text-ink" : ""}`}>{l.store_name || l.store_id}</p>
                          <p className="font-mono text-xs text-muted-fg">
                            {l.store_id}{!l.gmv_max_available && ` · ${t("GMV Max tidak tersedia")}`}
                          </p>
                        </>
                      ) : <span className="text-xs">{t("Tiada kedai GMV Max")}</span>}
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      <p>{l.timezone ? `${l.timezone} · ${utcLabel(l.timezone)}` : "—"}</p>
                      <p className="font-semibold">{l.currency ?? "—"}</p>
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      {l.access_lost_at && (
                        <p className="mb-1"><span className="chip bg-red-100 text-red-800" title={t("Akaun ini tiada lagi dalam senarai TikTok untuk sambungan anda — data lama dikekalkan.")}>
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />{t("Akses hilang sejak {at}", { at: fmtDmHm(l.access_lost_at) })}
                        </span></p>
                      )}
                      {status === "linked" ? (
                        <>
                          <span className="chip bg-emerald-100 text-emerald-800"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />{foreign ? t("Disambung · ditukar") : t("Disambung")}</span>
                          {!l.gmv_max_available && <p className="mt-1">{t("Laporan sahaja — GMV Max tidak tersedia untuk akaun ini")}</p>}
                          {foreign && (
                            <p className="mt-1">
                              <Link href="/profile#currency" className="underline decoration-dotted hover:text-primary">
                                {rate ? t("{cur} · ditukar pada 1 MYR = {rate} {cur}", { cur, rate: fmtNum(rate.per_myr) }) : t("{cur} · ditukar", { cur })}
                              </Link>
                            </p>
                          )}
                        </>
                      ) : status === "no_rate" ? (
                        <>
                          <span className="chip bg-danger/10 text-danger">{t("Tidak dikira")}</span>
                          <p className="mt-1">
                            <Link href="/profile#currency" className="font-semibold text-danger underline">
                              {t("Tetapkan kadar untuk {cur} di Profil → Tukaran Mata Wang", { cur })}
                            </Link>
                          </p>
                        </>
                      ) : status === "other_shop" ? <span>{t("Kedai lain — tidak disambung")}</span>
                        : status === "no_store" ? <span>{t("Tiada kedai GMV Max")}</span>
                        : status === "no_shop" ? <span>{t("Menunggu TikTok Shop disambung")}</span>
                        : status === "unknown" ? <span>{t("Mata wang akaun belum diketahui — disemak setiap jam")}</span>
                        : <span>—</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {l.selected ? <span title={foreign && rate ? t("Ditukar dari {cur} pada 1 MYR = {rate} {cur}", { cur, rate: fmtNum(rate.per_myr) }) : undefined}>{foreign ? "≈ " : ""}{fmtRM(l.spend_30d ?? 0)}</span> : "—"}
                    </td>
                    <td className="px-4 py-2.5 text-right text-xs tabular-nums">{l.last_spend ? fmtDate(l.last_spend) : "—"}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{fmtNum(l.rooms)}</td>
                  </tr>
                );
  };
  const cbErr = params.get("err");
  // A real (non-demo) brand while the TikTok app is unapproved: nothing to connect yet.
  const pending = !configured && !data?.demo_allowed;

  async function connect() {
    if (!(await tickAllFirst(t))) return;
    setBusy("connect");
    try {
      const res = await fetch("/api/tiktok-ads/connect", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || t("Gagal."));
      if (d.url) { window.location.href = d.url; return; }
      toast(t("Akaun DEMO disambung"));
      await reload();
    } catch (e: any) {
      await alertDialog({ title: t("Tidak berjaya"), text: tx(e?.message) || t("Ralat."), variant: "warning" });
    } finally {
      setBusy(null);
    }
  }
  // purge = also DELETE the stored data (always so for DEMO). Otherwise the data stays and only
  // the token goes: sync, the WhatsApp LIVE report and rules pause until "Sambung semula".
  async function disconnect(purge = false) {
    const wipe = purge || !!conn?.demo;
    const ok = await confirmDialog(
      purge && !conn?.demo
        ? {
            title: t("Padam semua data TikTok Ads?"),
            text: t("SEMUA data TikTok Ads yang disimpan untuk brand ini (sejarah 90 hari, bilik LIVE, akaun iklan dipadankan) akan dipadam. Tindakan ini tidak boleh dibatalkan."),
            confirmText: t("Padam semua data"),
            danger: true,
          }
        : wipe
          ? {
              title: t("Putuskan sambungan TikTok?"),
              text: t("Token akan dibatalkan dan SEMUA data TikTok yang disimpan untuk brand ini akan dipadam. Peraturan automatik yang hidup akan dimatikan. Tindakan ini tidak boleh dibatalkan."),
              confirmText: t("Putuskan & padam"),
              danger: true,
            }
          : {
              title: t("Putuskan sambungan TikTok Ads?"),
              text: t("Token dibatalkan dan kemas kini data iklan dihentikan. Data 90 hari, laporan dan tetapan DISIMPAN. Report LIVE WhatsApp dihentikan sementara dan peraturan automatik yang hidup dimatikan. Tekan Sambung semula (akaun TikTok for Business yang sama) untuk teruskan — data yang tertinggal ditarik semula secara automatik."),
              confirmText: t("Putuskan (simpan data)"),
              danger: true,
            }
    );
    if (!ok) return;
    setBusy("disconnect");
    try {
      const res = await fetch("/api/tiktok-ads/disconnect", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purge }),
      });
      if (!res.ok) throw new Error(t("Gagal memutuskan sambungan."));
      const d = await res.json().catch(() => ({}));
      if (!d?.data_kept) onDemo(false);
      const done = d?.data_kept ? t("Sambungan diputuskan — data disimpan") : t("Sambungan diputuskan, data dipadam");
      if (Number(d?.rules_off) > 0)
        await alertDialog({
          title: done,
          text: Number(d.rules_off) === 1
            ? t("1 peraturan automatik telah dimatikan kerana tiada sambungan TikTok. Selepas sambung semula, hidupkan semula di tab Peraturan Auto.")
            : t("{n} peraturan automatik telah dimatikan kerana tiada sambungan TikTok. Selepas sambung semula, hidupkan semula di tab Peraturan Auto.", { n: Number(d.rules_off) }),
          variant: "info",
        });
      else toast(done);
      await reload();
    } catch (e: any) {
      await alertDialog({ title: t("Tidak berjaya"), text: tx(e?.message) || t("Ralat."), variant: "warning" });
    } finally {
      setBusy(null);
    }
  }
  async function syncNow() {
    setBusy("sync");
    try {
      const res = await fetch("/api/tiktok-ads/sync", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || t("Kemas kini gagal."));
      toast(tx(d.note) || t("Kemas kini selesai · {n} LIVE", { n: d.rooms ?? 0 }));
      await reload();
    } catch (e: any) {
      await alertDialog({ title: t("Kemas kini gagal"), text: tx(e?.message) || t("Ralat."), variant: "warning" });
    } finally {
      setBusy(null);
    }
  }
  /** Re-list ad accounts + GMV Max stores with the stored token (no new OAuth). */
  async function recheckAccounts() {
    setBusy("accounts");
    try {
      const res = await fetch("/api/tiktok-ads/accounts", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || t("Gagal menyemak akaun iklan."));
      toast(tx(d.note) || t("Akaun iklan disemak"));
    } catch (e: any) {
      await alertDialog({ title: t("TikTok menolak"), text: tx(e?.message) || t("Ralat."), variant: "warning" });
    } finally {
      await reload();
      setBusy(null);
    }
  }
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;

  return (
    <div className="space-y-4">
      {params.get("reconnected") === "1" && (
        <p className="flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />{t("Akaun iklan TikTok disambung semula — token baharu digunakan, semua data dan sejarah dikekalkan.")}
        </p>
      )}
      {params.get("connected") === "1" && (
        <p className="flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />{t("Akaun iklan TikTok disambung. Akaun iklan kedai anda dipadankan automatik — lihat senarai di bawah.")}
        </p>
      )}
      {Number(params.get("unticked")) > 0 && (() => {
        const n = Number(params.get("unticked"));
        const names = (params.get("ut") || "").split("|").filter(Boolean);
        return (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
            <p className="flex items-start gap-2 font-extrabold">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {t("{n} akaun iklan dalam Business Center kedai anda tidak ditanda semasa sambung", { n })}
            </p>
            {names.length > 0 && (
              <p className="mt-1 text-xs"><span className="pv font-semibold">{names.join(", ")}</span>{n > names.length ? ` +${n - names.length}` : ""}</p>
            )}
            <p className="mt-1 text-xs">
              {t("Belanja iklan akaun ini tidak dapat dibaca dan tidak masuk laporan. Tekan Sambung semula dan tanda SEMUA akaun iklan — abaikan jika memang sengaja tidak ditanda.")}
            </p>
            <ReconnectAdsButton className="btn mt-2 !py-2" />
          </div>
        );
      })()}
      {cbErr && (
        <p className="flex items-center gap-2 rounded-xl bg-danger/10 px-4 py-2 text-sm text-danger">
          <XCircle className="h-4 w-4" aria-hidden="true" />{t(CB_ERRORS[cbErr] || "Sambungan gagal.")}
        </p>
      )}
      <AccessBanner alerts={data?.access_alerts ?? []} rulesOff={data?.rules_off ?? null} />

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Step 1: TikTok Shop (Seller Center) — the ad accounts below are matched by its shop id */}
        <ShopConnectCard />

        {/* Step 2: Ads account card */}
        <div className="glass rounded-2xl p-5">
          <div className="mb-3 flex items-center gap-2">
            <Plug className="h-5 w-5 text-primary" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-ink">{t("Akaun Iklan TikTok (GMV Max)")}</h2>
            <span className="chip shrink-0 whitespace-nowrap bg-primary/10 text-primary">{t("Langkah 2")}</span>
          </div>
          {!conn ? (
            <>
              {needShop && (
                <p className="mb-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900" role="status">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("Sambung TikTok Shop (Langkah 1) dahulu. Akaun iklan GMV Max dipadankan ikut kedai, jadi ia hanya boleh disambung selepas Seller Center bersambung.")}
                </p>
              )}
              <p className="mb-4 text-sm text-muted-fg">
                {t("Sambung akaun iklan TikTok anda untuk laporan GMV Max + TTAM.")}{" "}
                {inline(
                  t("Kawalan iklan (henti sementara, bajet, ROI, cipta kempen) {el} secara automatik selepas bersambung, jika TikTok sahkan token ada kebenarannya. Setiap tindakan tetap perlu klik pengesahan."),
                  <b>{t("DIHIDUPKAN")}</b>
                )}
              </p>
              {pending ? (
                <>
                  <p className="mb-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    {t("Menunggu kelulusan app TikTok — sambungan akan dibuka sebaik diluluskan.")}
                  </p>
                  <button className="btn" disabled title={t("Menunggu kelulusan app TikTok")}>
                    <Link2 className="h-4 w-4" aria-hidden="true" />{t("Sambung Akaun Iklan TikTok")}
                  </button>
                </>
              ) : (
                <>
                  <button className="btn" onClick={connect} disabled={busy === "connect" || needShop}
                    title={needShop ? t("Sambung TikTok Shop (Langkah 1) dahulu") : undefined}>
                    {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
                    {configured ? t("Sambung Akaun Iklan TikTok") : t("Sambung Akaun Iklan TikTok (MOD DEMO)")}
                  </button>
                  {!configured && (
                    <p className="mt-2 text-xs text-muted-fg">
                      {t("Aplikasi TikTok masih menunggu kelulusan — butang ini menyambung akaun DEMO dengan data contoh.")}
                    </p>
                  )}
                </>
              )}
              <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-fg">
                <li>{t("Log masuk guna akaun TikTok for Business yang menjalankan iklan GMV Max kedai ini — bukan kata laluan Seller Center.")}</li>
                <li>{t("Orang yang sambung mesti ada akses Admin/Operator pada akaun iklan tersebut dalam Business Center.")}</li>
              </ul>
              <NoAdAccountGuide className="mt-3" />
            </>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {conn.demo
                  ? <span className="chip bg-amber-100 text-amber-800"><FlaskConical className="h-3 w-3" aria-hidden="true" />{t("DEMO")}</span>
                  : off
                    ? <span className="chip bg-line text-ink"><Unplug className="h-3 w-3" aria-hidden="true" />{t("Diputuskan")}</span>
                    : <span className="chip bg-emerald-100 text-emerald-800"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />{t("Bersambung")}</span>}
                {!off && conn.last_sync_ok === false && <span className="chip bg-danger/10 text-danger">{t("Kemas kini ada ralat")}</span>}
              </div>
              <dl className="mb-4 grid grid-cols-2 gap-2 text-sm">
                <div><dt className="text-xs text-muted-fg">{t("Disambung")}</dt><dd className="font-semibold">{conn.connected_at ? `${fmtDate(conn.connected_at.slice(0, 10))} ${hm(conn.connected_at)}` : "—"}</dd></div>
                <div><dt className="text-xs text-muted-fg">{t("Dikemas kini pada")}</dt><dd className="font-semibold">{conn.last_sync_at ? `${fmtDate(conn.last_sync_at.slice(0, 10))} ${hm(conn.last_sync_at)}` : "—"}</dd></div>
                <div><dt className="text-xs text-muted-fg">{t("Data bermula")}</dt><dd className="font-semibold">{data?.data_from ? fmtDate(data.data_from) : "—"}</dd></div>
              </dl>
              {off && conn.disconnected_at && (
                <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
                  <p className="flex items-start gap-2 font-extrabold">
                    <Unplug className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    {t("Diputuskan pada {d} {h} — data iklan disimpan", { d: fmtDate(conn.disconnected_at.slice(0, 10)), h: hm(conn.disconnected_at) })}
                  </p>
                  <p className="mt-1 text-xs">
                    {t("Kemas kini data iklan, Report LIVE WhatsApp dan peraturan automatik dihentikan sementara. Tab lain masih papar data sehingga tarikh ini.")}
                  </p>
                  <p className="mt-1 text-xs">
                    {t("Tekan Sambung semula dengan akaun TikTok for Business yang sama — data dari tarikh ini hingga hari ini ditarik semula secara automatik, dan Report LIVE WhatsApp berjalan semula ikut jadual.")}
                  </p>
                  <ReconnectAdsButton className="btn mt-2 !py-2" />
                </div>
              )}
              {/* Remounts (re-reads its lock reason) when the linked accounts change. */}
              {!off && <AdsControlBlock key={`ctl-${conn.links_selected ?? 0}-${conn.links_ttam ?? 0}`} />}
              {!conn.demo && conn.upgrade?.needed && configured && (
                <div id="ads-upgrade" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
                  <p className="flex items-start gap-2 font-extrabold">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    {conn.upgrade.retry
                      ? t("Token baharu masih belum ada kebenaran kawalan iklan")
                      : t("Kebenaran baharu TikTok tersedia — sambung semula untuk aktifkan kawalan iklan (bajet, on/off, Smart+, baki)")}
                  </p>
                  <p className="mt-1 text-xs">
                    {conn.upgrade.retry
                      ? t("Semasa sambung semula, tanda SEMUA kebenaran yang diminta dan guna akaun TikTok for Business yang ada akses Admin/Operator pada akaun iklan ini.")
                      : t("Data, laporan dan sejarah 90 hari dikekalkan — hanya token ditukar. Ambil masa ~1 minit.")}
                  </p>
                  {!conn.upgrade.retry && (
                    <p className="mt-1 text-xs">{t("Selepas sambung semula, akaun iklan baru dalam Business Center anda dikesan setiap jam — dan dimasukkan sendiri jika TikTok membenarkan.")}</p>
                  )}
                  <ReconnectAdsButton className="btn mt-2 !py-2" />
                </div>
              )}
              {!conn.demo && !off && <SyncBars sources={["ads", "creatives"]} />}
              {!off && conn.last_error && <p className="mb-3 break-words rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{tx(conn.last_error)}</p>}
              {!conn.demo && links.length === 0 && (conn.accounts_error ? (
                <div className="mb-3 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
                  <p className="font-semibold">{t("TikTok menolak permintaan senarai akaun iklan")}</p>
                  <p className="mt-1 break-words text-xs">{tx(conn.accounts_error)}</p>
                  {conn.accounts_checked_at && (
                    <p className="mt-1 text-xs">{t("Disemak {d} {h}.", { d: fmtDate(conn.accounts_checked_at.slice(0, 10)), h: hm(conn.accounts_checked_at) })}</p>
                  )}
                </div>
              ) : (
                <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <p className="font-semibold">{t("Tiada akaun iklan ditemui")}</p>
                  <p className="mt-1 text-xs">
                    {t("Akaun TikTok for Business yang disambung tiada akaun iklan (atau tiada akses Admin/Operator padanya). Putuskan sambungan, kemudian sambung semula menggunakan akaun yang menjalankan iklan GMV Max kedai anda.")}
                  </p>
                  {conn.accounts_info && (
                    <p className="mt-1 break-words text-xs">
                      {t("Jawapan TikTok:")} {tx(conn.accounts_info)}
                      {conn.accounts_checked_at ? ` · ${t("disemak {d} {h}", { d: fmtDate(conn.accounts_checked_at.slice(0, 10)), h: hm(conn.accounts_checked_at) })}` : ""}.
                    </p>
                  )}
                </div>
              ))}
              {!conn.demo && links.length === 0 && !conn.accounts_error && <NoAdAccountGuide open className="mb-3" />}
              {!conn.demo && links.length > 0 && conn.accounts_error && (
                <p className="mb-3 break-words rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <b>{t("Sebahagian senarai gagal dibaca:")}</b> {tx(conn.accounts_error)}
                </p>
              )}
              {!conn.demo && links.length > 0 && (conn.links_selected ?? 0) === 0 && (conn.links_ttam ?? 0) === 0 && (
                <p className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {shops.length
                    ? inline(t("Tiada akaun iklan dalam akaun TikTok for Business ini yang menjalankan GMV Max untuk {shop}.", { shop: "{el}" }), <span className="pv">{shopNames}</span>)
                    : t("Tiada akaun iklan dipadankan lagi. GMV Max perlukan TikTok Shop; untuk iklan TTAM, pilih akaun di bahagian \"Akaun iklan tanpa kedai\" di bawah.")}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {!off && (
                  <button className="btn !py-2" onClick={syncNow} disabled={!!busy}>
                    <RefreshCw className={`h-4 w-4 ${busy === "sync" ? "animate-spin" : ""}`} aria-hidden="true" />{t("Refresh")}
                  </button>
                )}
                {configured && conn.demo && (
                  <button className="btn-ghost !py-2" onClick={connect} disabled={!!busy}>
                    <Link2 className="h-4 w-4" aria-hidden="true" />{t("Sambung akaun sebenar")}
                  </button>
                )}
                {!conn.demo && !off && (
                  <button className="btn-ghost !py-2" onClick={recheckAccounts} disabled={!!busy}>
                    <RefreshCw className={`h-4 w-4 ${busy === "accounts" ? "animate-spin" : ""}`} aria-hidden="true" />{t("Semak semula akaun iklan")}
                  </button>
                )}
                {off ? (
                  <button className="btn-ghost !py-2 text-danger" onClick={() => disconnect(true)} disabled={!!busy}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />{t("Padam semua data")}
                  </button>
                ) : (
                  <button className="btn-ghost !py-2 text-danger" onClick={() => disconnect()} disabled={!!busy}>
                    <Unplug className="h-4 w-4" aria-hidden="true" />{t("Putuskan")}
                  </button>
                )}
              </div>
              <p className="mt-2 text-xs text-muted-fg">
                {t("Kemas kini automatik (hari ini + semalam): setiap ~10 minit semasa ada LIVE, 15–30 minit bila tiada LIVE, sejam pada waktu malam; produk, kreatif & TTAM setiap ~2.5 jam (setiap 3 jam pada waktu malam); 7 hari lepas dikemas kini sekali setiap malam. Sambungan pertama menarik sejarah 90 hari (ikut jam: 30 hari).")}
              </p>
            </>
          )}
        </div>


      </div>

      {conn && (
        <div className="glass overflow-x-auto rounded-2xl">
          <div className="border-b border-line px-4 py-3">
            <p className="text-sm font-bold text-ink">
              {shopNames ? inline(t("Akaun iklan ditemui untuk {shop}", { shop: "{el}" }), <span className="pv">{shopNames}</span>) : t("Akaun iklan & kedai GMV Max")}
            </p>
            <p className="text-xs text-muted-fg">
              {t("Dipadankan automatik ikut ID kedai TikTok Shop (Seller Center) — tiada pilihan manual. Report menjumlahkan semua akaun yang disambung; akaun bermata wang lain ditukar ke RM pada kadar tetap di Profil → Tukaran Mata Wang.")}
            </p>
          </div>
          {!conn.demo && !shops.length ? (
            <p className="flex items-start gap-2 px-4 py-5 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {links.length
                ? t("Akaun iklan GMV Max dipadankan ikut kedai TikTok Shop — sambung TikTok Shop untuk GMV Max. Akaun untuk iklan TTAM boleh dipilih di bawah.")
                : t("Sambung TikTok Shop dahulu supaya kami boleh cari akaun iklan anda.")}
            </p>
          ) : (
          <table className="w-full min-w-[860px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-muted-fg">
              <tr>
                <th className="px-4 py-2 font-semibold">{t("Akaun Iklan")}</th>
                <th className="px-4 py-2 font-semibold">{t("Kedai (GMV Max)")}</th>
                <th className="px-4 py-2 font-semibold">{t("Zon waktu · Mata wang")}</th>
                <th className="px-4 py-2 font-semibold">{t("Status")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("Spend 30 hari")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("Spend terakhir")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("LIVE dikemas kini")}</th>
              </tr>
            </thead>
            <tbody>
              {mine.length === 0 ? (
                <tr><td colSpan={7} className="px-4 py-6 text-center text-muted-fg">
                  {links.length === 0 ? t("Tiada akaun iklan ditemui untuk akaun TikTok ini.") : t("Tiada akaun iklan untuk kedai ini dalam log masuk TikTok ini.")}
                </td></tr>
              ) : mine.map(linkRow)}
            </tbody>
          </table>
          )}
          {!conn.demo && <TtamLinksBlock onChanged={reload} />}
          {others.length > 0 && (
            <details className="border-t border-line">
              <summary className="cursor-pointer px-4 py-3 text-xs font-semibold text-muted-fg hover:text-ink">
                {t("Akaun iklan lain dalam log masuk TikTok ini — tidak dikira ({n})", { n: others.length })}
              </summary>
              <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-sm opacity-80">
                <thead className="text-left text-xs uppercase tracking-wide text-muted-fg">
                  <tr>
                    <th className="px-4 py-2 font-semibold">{t("Akaun Iklan")}</th>
                    <th className="px-4 py-2 font-semibold">{t("Kedai (GMV Max)")}</th>
                    <th className="px-4 py-2 font-semibold">{t("Zon waktu · Mata wang")}</th>
                    <th className="px-4 py-2 font-semibold">{t("Status")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("Spend 30 hari")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("Spend terakhir")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("LIVE dikemas kini")}</th>
                  </tr>
                </thead>
                <tbody>
                  {others.map(linkRow)}
                </tbody>
              </table>
              </div>
            </details>
          )}
        </div>
      )}

      {conn && <BalanceAlerts />}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="glass rounded-2xl p-5 text-sm">
          <p className="mb-2 flex items-center gap-2 font-bold text-ink"><Info className="h-4 w-4 text-accent" aria-hidden="true" />{t("Nota data")}</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-fg">
            <li>{inline(t("Kependaman data: laporan GMV Max mungkin lewat beberapa minit; {el} boleh lewat sehingga 11 jam."), <i>net cost</i>)}</li>
            <li>{t("Butiran creator & status kreatif ditarik beberapa produk setiap ~2.5 jam — produk baharu mungkin ambil masa untuk lengkap.")}</li>
            <li>{t("Semua masa dalam waktu Malaysia (MYT): masa LIVE GMV Max ditukar dari UTC, jam laporan ditukar dari zon waktu setiap akaun iklan; akaun bermata wang lain ditukar ke RM pada kadar tetap di Profil → Tukaran Mata Wang.")}</li>
            <li>{t("TikTok Shop: analitik ialah T+1 (jumlah LIVE hari ini sahaja masa nyata); zon waktu kedai dianggap UTC+8; organik = GMV kedai − GMV iklan ialah anggaran.")}</li>
          </ul>
        </div>
        <div className="glass rounded-2xl p-5 text-sm">
          <p className="mb-2 flex items-center gap-2 font-bold text-ink"><ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />{t("Keselamatan data")}</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-fg">
            <li>{inline(t("Kawalan iklan {el} secara automatik selepas TikTok Ads bersambung; setiap tindakan perlu klik pengesahan dan direkod dalam log."), <b>{t("DIHIDUPKAN")}</b>)}</li>
            <li>{t("Token disulitkan (AES-256-GCM) sebelum disimpan.")}</li>
            <li>{t("Tiada data peribadi pembeli disimpan.")}</li>
            <li>{t("TikTok Shop: hanya kebenaran maklumat kedai + Analytics — tiada API pesanan, penghantaran atau kewangan.")}</li>
            <li>{t('"Putuskan" membatalkan token dan menghentikan sementara kemas kini — data disimpan sehingga anda sambung semula atau tekan "Padam semua data".')}</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
