"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Radio, FileText, BarChart3, Plug, Menu, LogOut, Settings, Loader2, AlertCircle, RefreshCw,
  Copy, Download, Eye, Wallet, TrendingUp, ShoppingBag, CheckCircle2, XCircle, Info, ShieldCheck,
  Store, Clock, ArrowLeft, FlaskConical, Unplug, Link2,
} from "lucide-react";
import type { BrandContext } from "@/lib/brand";
import { fmtRM, fmtNum, fmtTime, fmtDate } from "@/lib/format";
import { alertDialog, confirmDialog, toast } from "@/lib/swal";

/* ── Types ──────────────────────────────────────────────────────── */

type Room = {
  id: number; advertiser_id: string; advertiser_name: string | null; store_id: string | null;
  campaign_id: string; campaign_name: string | null; room_id: string; tt_account_name: string | null;
  live_name: string | null; live_status: string | null; duration: string | null; demo: boolean;
  launched_at: string | null; ended_at: string | null; synced_at: string | null;
  live_views: number; cost: number; gross_revenue: number; roi: number; orders: number;
  affiliate: string | null; marketer: string | null;
};
type Connection = {
  demo: boolean; scope: string | null; connected_at: string | null; last_sync_at: string | null;
  last_sync_ok: boolean | null; last_error: string | null;
};
type LinkRow = {
  advertiser_id: string; advertiser_name: string | null; store_id: string; store_name: string | null;
  gmv_max_available: boolean; selected: boolean; rooms: number; last_row: string | null;
};
type DataResp = { configured: boolean; demo_allowed?: boolean; connection: Connection | null; rooms?: Room[]; links?: LinkRow[] };
type Cat = { id: number; name: string };

const TABS = [
  { key: "live", label: "LIVE Sekarang", icon: Radio },
  { key: "report", label: "Report LIVE", icon: FileText },
  { key: "ringkasan", label: "Ringkasan", icon: BarChart3 },
  { key: "sambungan", label: "Sambungan", icon: Plug },
] as const;

/* ── Small helpers ──────────────────────────────────────────────── */

/** Malaysia "today" as YYYY-MM-DD. */
function todayMY(offsetDays = 0): string {
  const d = new Date(Date.now() + 8 * 3600_000 + offsetDays * 86400_000);
  return d.toISOString().slice(0, 10);
}
/** "2026-12-12T14:03:00" -> "14:03" (wall-clock, already Malaysia time). */
const hm = (s: string | null) => (s ? s.slice(11, 16) : "");
const roas = (gmv: number, spend: number) => (spend > 0 ? gmv / spend : 0);
const fmtRoas = (n: number) => (n ? n.toFixed(2) : "0");

function useBrandData(query: string | null) {
  const [data, setData] = useState<DataResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!query) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/brand/data?${query}`, { cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal memuatkan data.");
      setData(d);
    } catch (e: any) {
      setError(e?.message || "Gagal memuatkan data.");
    } finally {
      setLoading(false);
    }
  }, [query]);
  useEffect(() => { load(); }, [load]);
  return { data, loading, error, reload: load };
}

/** The "Produk" of a room: the catalogue brand named in its campaign, else the first one. */
function productOf(r: Room, catalogue: Cat[]): string {
  const name = (r.campaign_name || r.live_name || "").toLowerCase();
  const hit = catalogue.find((c) => name.includes(c.name.toLowerCase()));
  return (hit ?? catalogue[0])?.name?.toUpperCase() ?? "—";
}

async function copyText(text: string) {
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
  toast("Disalin ke clipboard");
}

/* ── Shell ──────────────────────────────────────────────────────── */

export default function BrandShell({
  ctx, catalogue, configured,
}: { ctx: BrandContext; catalogue: Cat[]; configured: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const tab = (params.get("tab") as (typeof TABS)[number]["key"]) || "live";
  const active = TABS.find((t) => t.key === tab) ?? TABS[0];
  const [navOpen, setNavOpen] = useState(false);
  // Whether the account is on DEMO data — learnt from whichever tab loads first.
  const [demo, setDemo] = useState<boolean | null>(null);

  function goTab(key: string) {
    router.push(key === "live" ? "/brand" : `/brand?tab=${key}`);
    setNavOpen(false);
  }
  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }
  async function stopManaging() {
    await fetch("/api/admin/act-as-brand", { method: "DELETE" });
    window.location.href = "/admin?tab=brandacc";
  }

  return (
    <div className="flex min-h-screen">
      <aside className={`fixed inset-y-0 left-0 z-40 w-64 shrink-0 transform border-r border-line bg-white/80 backdrop-blur transition-transform duration-200 md:static md:translate-x-0 ${navOpen ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex h-full flex-col p-4">
          <div className="mb-4 flex items-center gap-2.5 px-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-primary-fg shadow-lift">
              <Radio className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="truncate text-base font-extrabold tracking-tight text-ink">NL Affiliate Army</span>
          </div>
          <span className="mb-1 px-2 text-[11px] font-bold uppercase tracking-widest text-muted-fg">Brand</span>
          <div className="mb-3 flex flex-wrap gap-1 px-2">
            {catalogue.map((c) => (
              <span key={c.id} className="chip bg-primary/10 text-primary">{c.name}</span>
            ))}
          </div>

          <nav className="flex flex-1 flex-col gap-1">
            {TABS.map((t) => {
              const Icon = t.icon;
              const on = t.key === active.key;
              return (
                <button key={t.key} onClick={() => goTab(t.key)}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors duration-200 ${
                    on ? "bg-primary text-primary-fg shadow-lift" : "text-ink hover:bg-primary/10"
                  }`}>
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {t.label}
                </button>
              );
            })}
          </nav>

          <div className="border-t border-line pt-3">
            {ctx.viaAdmin ? (
              <button onClick={stopManaging} className="btn-ghost mb-2 w-full !py-2">
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />Kembali ke Admin
              </button>
            ) : (
              <Link href="/profile"
                className="mb-2 flex cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 transition-colors duration-200 hover:bg-primary/10"
                title="Profile & password">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-primary to-secondary text-sm font-bold text-white">
                  {ctx.name.charAt(0).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-ink">{ctx.name}</p>
                  <p className="truncate font-mono text-xs text-muted-fg">{ctx.staff_id}</p>
                </div>
                <Settings className="h-3.5 w-3.5 shrink-0 text-muted-fg" aria-hidden="true" />
              </Link>
            )}
            <button onClick={logout} className="btn-ghost w-full !py-2">
              <LogOut className="h-4 w-4" aria-hidden="true" />Log out
            </button>
          </div>
        </div>
      </aside>

      {navOpen && (
        <div className="fixed inset-0 z-30 bg-ink/30 backdrop-blur-sm md:hidden" onClick={() => setNavOpen(false)} aria-hidden="true" />
      )}

      <main className="min-w-0 flex-1">
        <div className="glass sticky top-0 z-20 flex items-center gap-3 rounded-none border-x-0 border-t-0 px-4 py-3">
          <button onClick={() => setNavOpen(true)}
            className="cursor-pointer rounded-lg p-2 text-ink hover:bg-primary/10 md:hidden" aria-label="Menu">
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-extrabold tracking-tight text-ink">{active.label}</h1>
            <p className="hidden text-xs text-muted-fg sm:block">
              {ctx.name} · {ctx.staff_id} · Data automatik dari TikTok GMV Max
            </p>
          </div>
          {demo && (
            <span className="chip ml-auto bg-amber-100 text-amber-800">
              <FlaskConical className="h-3 w-3" aria-hidden="true" />DEMO
            </span>
          )}
        </div>

        <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-8">
          {ctx.viaAdmin && (
            <p className="rounded-xl border border-accent/30 bg-accent/5 px-4 py-2 text-sm text-ink">
              Anda (admin {ctx.adminName}) sedang mengurus brand <b>{ctx.name}</b> ({ctx.staff_id}).
            </p>
          )}
          {demo && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                <b>MOD DEMO</b> — semua angka di sini ialah data contoh, bukan data TikTok sebenar.
                {configured
                  ? " Sambung akaun iklan TikTok sebenar di tab Sambungan untuk menggantikannya."
                  : " Integrasi TikTok Marketing API sedang menunggu kelulusan aplikasi; data sebenar akan menggantikan ini selepas disambung."}
              </p>
            </div>
          )}

          {active.key === "live" && <LiveTab catalogue={catalogue} onDemo={setDemo} goTab={goTab} />}
          {active.key === "report" && <ReportTab catalogue={catalogue} onDemo={setDemo} goTab={goTab} />}
          {active.key === "ringkasan" && <SummaryTab onDemo={setDemo} goTab={goTab} />}
          {active.key === "sambungan" && <ConnectionTab configured={configured} onDemo={setDemo} />}
        </div>
      </main>
    </div>
  );
}

/* ── Shared bits ────────────────────────────────────────────────── */

function Loading() {
  return (
    <div className="flex items-center gap-2 py-10 text-muted-fg">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading…
    </div>
  );
}
function ErrorBox({ text, retry }: { text: string; retry: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">
      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="flex-1">{text}</span>
      <button className="btn-ghost !py-1" onClick={retry}>Cuba lagi</button>
    </div>
  );
}
function NotConnected({ goTab, pending }: { goTab: (k: string) => void; pending?: boolean }) {
  return (
    <div className="glass rounded-2xl p-8 text-center">
      <Plug className="mx-auto mb-3 h-8 w-8 text-primary" aria-hidden="true" />
      <p className="font-semibold text-ink">Belum disambung</p>
      <p className="mb-4 text-sm text-muted-fg">
        {pending
          ? "Menunggu kelulusan app TikTok — sambungan akan dibuka sebaik diluluskan. Data LIVE akan muncul di sini secara automatik selepas akaun iklan disambung."
          : "Sambung akaun iklan GMV Max anda untuk melihat LIVE dan report secara automatik."}
      </p>
      <button className="btn" onClick={() => goTab("sambungan")}>
        <Link2 className="h-4 w-4" aria-hidden="true" />Pergi ke Sambungan
      </button>
    </div>
  );
}
function SyncStamp({ c }: { c: Connection | null }) {
  if (!c) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-fg">
      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
      Data TikTok dikemas kini {c.last_sync_at ? `${hm(c.last_sync_at)} (${fmtDate(c.last_sync_at.slice(0, 10))})` : "—"}
      {c.last_sync_ok === false && <span className="ml-1 text-danger">· segerak terakhir gagal</span>}
    </span>
  );
}
function Stat({ Icon, label, value, sub }: { Icon: any; label: string; value: string; sub?: string }) {
  return (
    <div className="glass rounded-2xl p-4">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-fg">
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />{label}
      </p>
      <p className="mt-1 break-words text-lg font-extrabold tabular-nums text-ink xl:text-xl">{value}</p>
      {sub && <p className="text-xs text-muted-fg">{sub}</p>}
    </div>
  );
}
function Totals({ rooms }: { rooms: Room[] }) {
  const t = rooms.reduce(
    (a, r) => ({ views: a.views + r.live_views, spend: a.spend + r.cost, gmv: a.gmv + r.gross_revenue, orders: a.orders + r.orders }),
    { views: 0, spend: 0, gmv: 0, orders: 0 }
  );
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      <Stat Icon={Radio} label="LIVE" value={fmtNum(rooms.length)} />
      <Stat Icon={Eye} label="Views" value={fmtNum(t.views)} />
      <Stat Icon={Wallet} label="Spend" value={fmtRM(t.spend)} />
      <Stat Icon={TrendingUp} label="GMV" value={fmtRM(t.gmv)} sub={`ROAS ${fmtRoas(roas(t.gmv, t.spend))}`} />
      <Stat Icon={ShoppingBag} label="Orders" value={fmtNum(t.orders)} />
    </div>
  );
}

/* ── LIVE Sekarang ──────────────────────────────────────────────── */

function LiveTab({ catalogue, onDemo, goTab }: { catalogue: Cat[]; onDemo: (b: boolean) => void; goTab: (k: string) => void }) {
  const { data, loading, error, reload } = useBrandData("view=live");
  useEffect(() => { if (data) onDemo(!!data.connection?.demo); }, [data, onDemo]);
  // TikTok data refreshes every ~10 min; re-read ours every 5.
  useEffect(() => {
    const t = setInterval(reload, 5 * 60_000);
    return () => clearInterval(t);
  }, [reload]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!data?.connection) return <NotConnected goTab={goTab} pending={!data?.configured && !data?.demo_allowed} />;
  const rooms = data.rooms ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-3xl font-extrabold tracking-tight text-ink">
            <span className="mr-2 inline-block h-3 w-3 animate-pulse rounded-full bg-red-500 align-middle" aria-hidden="true" />
            {rooms.length} LIVE sedang berjalan
          </p>
          <SyncStamp c={data.connection} />
        </div>
        <button className="btn-ghost !py-2" onClick={reload} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />Muat semula
        </button>
      </div>

      {rooms.length > 0 && <Totals rooms={rooms} />}

      {rooms.length === 0 ? (
        <div className="glass rounded-2xl p-8 text-center text-sm text-muted-fg">
          Tiada LIVE GMV Max yang sedang berjalan menurut TikTok.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {rooms.map((r) => (
            <div key={r.id} className="glass min-w-0 rounded-2xl p-4">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-extrabold text-ink">@{r.tt_account_name || "—"}</p>
                  {r.affiliate && (
                    <p className="truncate text-xs text-muted-fg">Affiliate: {r.affiliate}{r.marketer ? ` · Marketer: ${r.marketer}` : ""}</p>
                  )}
                </div>
                <span className="chip shrink-0 bg-red-100 text-red-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden="true" />LIVE
                </span>
              </div>
              <p className="truncate text-xs text-muted-fg" title={r.campaign_name ?? ""}>
                {productOf(r, catalogue)} · {r.campaign_name || r.campaign_id}
              </p>
              <p className="mb-3 truncate text-xs text-muted-fg">{r.advertiser_name || r.advertiser_id}</p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 [&>div]:min-w-0 [&_dd]:break-words">
                <div><dt className="text-[11px] uppercase text-muted-fg">Mula</dt><dd className="font-semibold tabular-nums">{fmtTime(hm(r.launched_at))}</dd></div>
                <div><dt className="text-[11px] uppercase text-muted-fg">Tempoh</dt><dd className="font-semibold tabular-nums">{r.duration || "—"}</dd></div>
                <div><dt className="text-[11px] uppercase text-muted-fg">Views</dt><dd className="font-semibold tabular-nums">{fmtNum(r.live_views)}</dd></div>
                <div><dt className="text-[11px] uppercase text-muted-fg">Spend</dt><dd className="font-semibold tabular-nums">{fmtRM(r.cost)}</dd></div>
                <div><dt className="text-[11px] uppercase text-muted-fg">GMV</dt><dd className="font-semibold tabular-nums">{fmtRM(r.gross_revenue)}</dd></div>
                <div><dt className="text-[11px] uppercase text-muted-fg">ROAS</dt><dd className="font-semibold tabular-nums">{fmtRoas(r.roi)}</dd></div>
              </dl>
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-fg">
        Status LIVE (ONGOING/END) terus dari laporan GMV Max TikTok. Halaman ini dimuat semula setiap 5 minit.
      </p>
    </div>
  );
}

/* ── Report LIVE ────────────────────────────────────────────────── */

function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (f: string, t: string) => void }) {
  const presets: [string, string, string][] = [
    ["Hari ini", todayMY(), todayMY()],
    ["Semalam", todayMY(-1), todayMY(-1)],
    ["7 hari", todayMY(-6), todayMY()],
    ["30 hari", todayMY(-29), todayMY()],
    ["Bulan ini", `${todayMY().slice(0, 8)}01`, todayMY()],
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      {presets.map(([label, f, t]) => (
        <button key={label} onClick={() => onChange(f, t)}
          className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${from === f && to === t ? "bg-primary text-primary-fg" : "bg-white/70 text-ink hover:bg-primary/10"}`}>
          {label}
        </button>
      ))}
      <input type="date" className="input !w-auto !py-1.5 text-xs" value={from} max={to}
        onChange={(e) => e.target.value && onChange(e.target.value, to)} aria-label="Dari" />
      <span className="text-xs text-muted-fg">–</span>
      <input type="date" className="input !w-auto !py-1.5 text-xs" value={to} min={from}
        onChange={(e) => e.target.value && onChange(from, e.target.value)} aria-label="Hingga" />
    </div>
  );
}

/** "5 PETANG" style label for an hour of the day (0–23). */
function slotLabel(h: number): string {
  if (h === 0) return "12 TENGAH MALAM";
  if (h < 12) return `${h} PAGI`;
  if (h === 12) return "12 TENGAH HARI";
  if (h < 19) return `${h - 12} PETANG`;
  return `${h - 12} MALAM`;
}
const waMoney = (n: number) => `RM${Number.isInteger(Math.round(n * 100) / 100) ? Math.round(n) : n.toFixed(2)}`;

/**
 * Group finished rooms by the hour they ended (rounded to the nearest hour),
 * producing the owner's WhatsApp format, one block per account.
 */
function waGroups(rooms: Room[], catalogue: Cat[]) {
  const groups = new Map<string, { key: string; title: string; rooms: Room[] }>();
  for (const r of rooms) {
    if (r.live_status !== "END" || !r.ended_at) continue;
    const e = new Date(`${r.ended_at}Z`);
    e.setUTCMinutes(e.getUTCMinutes() + 30);
    const h = e.getUTCHours();
    const key = `${e.toISOString().slice(0, 10)} ${String(h).padStart(2, "0")}`;
    const title = `REPORT TAMAT LIVE ${slotLabel(h)} (${e.getUTCDate()}/${e.getUTCMonth() + 1})`;
    if (!groups.has(key)) groups.set(key, { key, title, rooms: [] });
    groups.get(key)!.rooms.push(r);
  }
  return [...groups.values()]
    .sort((a, b) => b.key.localeCompare(a.key))
    .map((g) => ({
      ...g,
      text: [
        g.title,
        ...g.rooms.map((r) => [
          "",
          `Produk: ${productOf(r, catalogue)}`,
          `Acc : ${r.tt_account_name || "—"}`,
          `View : ${Math.round(r.live_views)}`,
          `Spend: RM${r.cost.toFixed(2)}`,
          `GMV: ${waMoney(r.gross_revenue)}`,
          `ROAS: ${fmtRoas(r.roi)}`,
        ].join("\n")),
      ].join("\n"),
    }));
}

function exportCsv(rooms: Room[], catalogue: Cat[], from: string, to: string) {
  const head = ["Tarikh", "Mula", "Tamat", "Status", "Produk", "Akaun TikTok", "Akaun Iklan", "Kempen", "Room ID",
    "Views", "Spend (RM)", "GMV (RM)", "ROAS", "Orders", "Affiliate (padanan)", "Data"];
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = rooms.map((r) => [
    r.launched_at?.slice(0, 10), hm(r.launched_at), hm(r.ended_at), r.live_status, productOf(r, catalogue),
    r.tt_account_name, r.advertiser_name || r.advertiser_id, r.campaign_name, r.room_id,
    Math.round(r.live_views), r.cost.toFixed(2), r.gross_revenue.toFixed(2), r.roi.toFixed(2), r.orders,
    r.affiliate ?? "", r.demo ? "DEMO" : "TikTok API",
  ].map(esc).join(","));
  const blob = new Blob(["﻿" + [head.map(esc).join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `report-live-${from}_${to}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function ReportTab({ catalogue, onDemo, goTab }: { catalogue: Cat[]; onDemo: (b: boolean) => void; goTab: (k: string) => void }) {
  const [range, setRange] = useState({ from: todayMY(), to: todayMY() });
  const { data, loading, error, reload } = useBrandData(`view=report&from=${range.from}&to=${range.to}`);
  useEffect(() => { if (data) onDemo(!!data.connection?.demo); }, [data, onDemo]);
  const [showWa, setShowWa] = useState(false);
  const rooms = data?.rooms ?? [];
  const groups = useMemo(() => waGroups(rooms, catalogue), [rooms, catalogue]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!data?.connection) return <NotConnected goTab={goTab} pending={!data?.configured && !data?.demo_allowed} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f, to: t })} />
        <div className="flex flex-wrap gap-2">
          <button className="btn !py-2" onClick={() => setShowWa((v) => !v)} disabled={groups.length === 0}
            title={groups.length === 0 ? "Tiada LIVE yang sudah tamat dalam julat ini" : ""}>
            <Copy className="h-4 w-4" aria-hidden="true" />Salin format WhatsApp
          </button>
          <button className="btn-ghost !py-2" onClick={() => exportCsv(rooms, catalogue, range.from, range.to)} disabled={rooms.length === 0}>
            <Download className="h-4 w-4" aria-hidden="true" />Export CSV
          </button>
        </div>
      </div>
      <SyncStamp c={data.connection} />

      {showWa && groups.length > 0 && (
        <div className="glass space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-ink">Report ikut slot tamat LIVE — salin & tampal ke WhatsApp</p>
            <button className="btn-ghost !py-1.5 text-xs" onClick={() => copyText(groups.map((g) => g.text).join("\n\n\n"))}>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />Salin semua
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {groups.map((g) => (
              <div key={g.key} className="rounded-xl border border-line bg-white/70 p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-ink">{g.title} · {g.rooms.length} akaun</p>
                  <button className="btn !px-2.5 !py-1 text-xs" onClick={() => copyText(g.text)}>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />Salin
                  </button>
                </div>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-xs text-ink">{g.text}</pre>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-fg">Hanya menyalin teks — tiada mesej dihantar.</p>
        </div>
      )}

      {rooms.length > 0 && <Totals rooms={rooms} />}

      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[980px] text-sm">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted-fg">
            <tr>
              <th className="px-3 py-3 font-semibold">Tarikh</th>
              <th className="px-3 py-3 font-semibold">Produk</th>
              <th className="px-3 py-3 font-semibold">Acc</th>
              <th className="px-3 py-3 text-right font-semibold">View</th>
              <th className="px-3 py-3 text-right font-semibold">Spend</th>
              <th className="px-3 py-3 text-right font-semibold">GMV</th>
              <th className="px-3 py-3 text-right font-semibold">ROAS</th>
              <th className="px-3 py-3 text-right font-semibold">Orders</th>
              <th className="px-3 py-3 font-semibold">Mula – Tamat</th>
              <th className="px-3 py-3 font-semibold">Akaun Iklan</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={10} className="px-4 py-8 text-center text-muted-fg">
                <Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden="true" />Loading…
              </td></tr>
            ) : rooms.length === 0 ? (
              <tr><td colSpan={10} className="px-4 py-8 text-center text-muted-fg">Tiada LIVE GMV Max dalam julat tarikh ini.</td></tr>
            ) : rooms.map((r) => (
              <tr key={r.id} className="border-b border-line/60 last:border-0 hover:bg-primary/[0.03]">
                <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">{fmtDate(r.launched_at?.slice(0, 10))}</td>
                <td className="px-3 py-2.5">
                  <p className="font-semibold text-ink">{productOf(r, catalogue)}</p>
                  <p className="max-w-[200px] truncate text-xs text-muted-fg" title={r.campaign_name ?? ""}>{r.campaign_name}</p>
                </td>
                <td className="px-3 py-2.5">
                  <p className="font-semibold text-ink">@{r.tt_account_name || "—"}</p>
                  {r.affiliate && <p className="max-w-[200px] truncate text-xs text-muted-fg">Affiliate: {r.affiliate}</p>}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(r.live_views)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fmtRM(r.cost)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fmtRM(r.gross_revenue)}</td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{fmtRoas(r.roi)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(r.orders)}</td>
                <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
                  {fmtTime(hm(r.launched_at))} – {r.live_status === "ONGOING"
                    ? <span className="chip bg-red-100 text-red-700">LIVE</span>
                    : fmtTime(hm(r.ended_at)) || "—"}
                </td>
                <td className="max-w-[180px] truncate px-3 py-2.5 text-xs text-muted-fg" title={r.advertiser_id}>{r.advertiser_name || r.advertiser_id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
function periodLabel(key: string, g: Gran): string {
  if (g === "month") {
    const [y, m] = key.split("-");
    return `${["Jan", "Feb", "Mac", "Apr", "Mei", "Jun", "Jul", "Ogo", "Sep", "Okt", "Nov", "Dis"][Number(m) - 1]} ${y}`;
  }
  const [, m, d] = key.split("-");
  return g === "week" ? `Mgg ${d}/${Number(m)}` : `${Number(d)}/${Number(m)}`;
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

function SummaryTab({ onDemo, goTab }: { onDemo: (b: boolean) => void; goTab: (k: string) => void }) {
  const [range, setRange] = useState({ from: todayMY(-13), to: todayMY() });
  const [gran, setGran] = useState<Gran>("day");
  const { data, loading, error, reload } = useBrandData(`view=report&from=${range.from}&to=${range.to}`);
  useEffect(() => { if (data) onDemo(!!data.connection?.demo); }, [data, onDemo]);
  const rooms = data?.rooms ?? [];

  const periods = useMemo(
    () => aggregate(rooms, (r) => periodKey(r.launched_at?.slice(0, 10) || "", gran)).sort((a, b) => a.key.localeCompare(b.key)),
    [rooms, gran]
  );
  const byAcc = useMemo(
    () => aggregate(rooms, (r) => r.tt_account_name || "—").sort((a, b) => b.gmv - a.gmv),
    [rooms]
  );
  const byAdv = useMemo(
    () => aggregate(rooms, (r) => r.advertiser_name || r.advertiser_id).sort((a, b) => b.spend - a.spend),
    [rooms]
  );

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;
  if (!data?.connection) return <NotConnected goTab={goTab} pending={!data?.configured && !data?.demo_allowed} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DateRange from={range.from} to={range.to} onChange={(f, t) => setRange({ from: f, to: t })} />
        <div className="flex rounded-xl bg-white/70 p-1">
          {([["day", "Harian"], ["week", "Mingguan"], ["month", "Bulanan"]] as [Gran, string][]).map(([g, l]) => (
            <button key={g} onClick={() => setGran(g)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold ${gran === g ? "bg-primary text-primary-fg" : "text-ink hover:bg-primary/10"}`}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <SyncStamp c={data.connection} />

      <Totals rooms={rooms} />

      <div className="glass rounded-2xl p-4">
        <p className="mb-1 text-sm font-bold text-ink">Spend & GMV ikut {gran === "day" ? "hari" : gran === "week" ? "minggu" : "bulan"} (RM)</p>
        <SpendGmvChart periods={periods} gran={gran} />
      </div>

      <div className="glass overflow-x-auto rounded-2xl">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted-fg">
            <tr>
              <th className="px-3 py-3 font-semibold">Tempoh</th>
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
              <tr><td colSpan={7} className="px-4 py-8 text-center text-muted-fg">Tiada data dalam julat ini.</td></tr>
            ) : [...periods].reverse().map((p) => (
              <tr key={p.key} className="border-b border-line/60 last:border-0">
                <td className="px-3 py-2 font-semibold text-ink">{periodLabel(p.key, gran)}</td>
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
        <AggTable title="Top akaun TikTok (ikut GMV)" rows={byAcc.slice(0, 15)} label={(k) => `@${k}`} />
        <AggTable title="Ikut akaun iklan" rows={byAdv} label={(k) => k} />
      </div>
    </div>
  );
}

function AggTable({ title, rows, label }: { title: string; rows: Agg[]; label: (k: string) => string }) {
  return (
    <div className="glass overflow-x-auto rounded-2xl">
      <p className="border-b border-line px-4 py-3 text-sm font-bold text-ink">{title}</p>
      <table className="w-full min-w-[480px] text-sm">
        <thead className="text-left text-xs uppercase tracking-wide text-muted-fg">
          <tr>
            <th className="px-3 py-2 font-semibold">Akaun</th>
            <th className="px-3 py-2 text-right font-semibold">LIVE</th>
            <th className="px-3 py-2 text-right font-semibold">Spend</th>
            <th className="px-3 py-2 text-right font-semibold">GMV</th>
            <th className="px-3 py-2 text-right font-semibold">ROAS</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={5} className="px-4 py-6 text-center text-muted-fg">Tiada data.</td></tr>
          ) : rows.map((a) => (
            <tr key={a.key} className="border-t border-line/60">
              <td className="max-w-[220px] truncate px-3 py-2 font-semibold text-ink" title={a.key}>{label(a.key)}</td>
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

/**
 * Grouped bars, one RM axis (Spend and GMV share the unit). Spend = blue,
 * GMV = rose — validated pair (CVD ΔE 25.8). Legend + per-period hover
 * tooltip; the table above is the accessible view of the same numbers.
 */
function SpendGmvChart({ periods, gran }: { periods: Agg[]; gran: Gran }) {
  const [hover, setHover] = useState<number | null>(null);
  if (periods.length === 0) return <p className="py-8 text-center text-sm text-muted-fg">Tiada data untuk carta.</p>;

  const W = 720, H = 240, L = 56, R = 8, T = 12, B = 28;
  const max = Math.max(1, ...periods.map((p) => Math.max(p.spend, p.gmv)));
  const raw = max / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const pw = (W - L - R) / periods.length;
  const bw = Math.max(2, Math.min(22, (pw - 6) / 2 - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const bar = (x: number, v: number) => {
    const y0 = H - B, y1 = y(v), h = y0 - y1;
    if (h <= 0) return "";
    const r = Math.min(4, h, bw / 2);
    return `M${x},${y0} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y0} Z`;
  };
  const every = Math.ceil(periods.length / 10);
  const hp = hover != null ? periods[hover] : null;

  return (
    <div className="relative">
      <div className="mb-2 flex gap-4 text-xs text-ink">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#2563eb" }} />Spend</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: "#e11d48" }} />GMV</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img"
        aria-label="Carta Spend dan GMV mengikut tempoh" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#fecdd3" strokeWidth={1} />
            <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize={10} fill="#64748b">
              {t >= 1000 ? `${(t / 1000).toFixed(t % 1000 ? 1 : 0)}k` : Number.isInteger(t) ? t : t.toFixed(1)}
            </text>
          </g>
        ))}
        {periods.map((p, i) => {
          const cx = L + pw * i + pw / 2;
          return (
            <g key={p.key}>
              {hover === i && <rect x={L + pw * i} y={T} width={pw} height={H - T - B} fill="#e11d48" opacity={0.05} />}
              <path d={bar(cx - bw - 1, p.spend)} fill="#2563eb" />
              <path d={bar(cx + 1, p.gmv)} fill="#e11d48" />
              {i % every === 0 && (
                <text x={cx} y={H - 10} textAnchor="middle" fontSize={10} fill="#64748b">{periodLabel(p.key, gran)}</text>
              )}
              <rect x={L + pw * i} y={T} width={pw} height={H - T} fill="transparent"
                onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} />
            </g>
          );
        })}
      </svg>
      {hp && hover != null && (
        <div className="pointer-events-none absolute top-8 z-10 rounded-xl border border-line bg-white px-3 py-2 text-xs shadow-lift"
          style={{ left: `${Math.min(80, Math.max(0, ((L + pw * hover + pw / 2) / W) * 100 - 8))}%` }}>
          <p className="mb-1 font-bold text-ink">{periodLabel(hp.key, gran)}</p>
          <p className="text-ink">Spend: <b>{fmtRM(hp.spend)}</b></p>
          <p className="text-ink">GMV: <b>{fmtRM(hp.gmv)}</b></p>
          <p className="text-ink">ROAS: <b>{fmtRoas(roas(hp.gmv, hp.spend))}</b> · {hp.lives} LIVE</p>
        </div>
      )}
    </div>
  );
}

/* ── Sambungan ──────────────────────────────────────────────────── */

const CB_ERRORS: Record<string, string> = {
  state: "Pautan sambungan tamat tempoh atau tidak sah. Sila cuba lagi.",
  session: "Sesi log masuk tidak sepadan. Log masuk sebagai brand ini dan cuba lagi.",
  config: "Integrasi TikTok belum dikonfigurasi di server.",
  token: "TikTok menolak kod kebenaran. Sila cuba sambung semula.",
};

function ConnectionTab({ configured, onDemo }: { configured: boolean; onDemo: (b: boolean) => void }) {
  const params = useSearchParams();
  const { data, loading, error, reload } = useBrandData("view=connection");
  useEffect(() => { if (data) onDemo(!!data.connection?.demo); }, [data, onDemo]);
  const [busy, setBusy] = useState<string | null>(null);
  const conn = data?.connection ?? null;
  const links = data?.links ?? [];
  const cbErr = params.get("err");
  // A real (non-demo) brand while the TikTok app is unapproved: nothing to connect yet.
  const pending = !configured && !data?.demo_allowed;

  async function connect() {
    setBusy("connect");
    try {
      const res = await fetch("/api/tiktok-ads/connect", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal.");
      if (d.url) { window.location.href = d.url; return; }
      toast("Akaun DEMO disambung");
      await reload();
    } catch (e: any) {
      await alertDialog({ title: "Tidak berjaya", text: e?.message || "Ralat.", variant: "warning" });
    } finally {
      setBusy(null);
    }
  }
  async function disconnect() {
    const ok = await confirmDialog({
      title: "Putuskan sambungan TikTok?",
      text: "Token akan dibatalkan dan SEMUA data TikTok yang disegerak untuk brand ini akan dipadam. Tindakan ini tidak boleh dibatalkan.",
      confirmText: "Putuskan & padam",
      danger: true,
    });
    if (!ok) return;
    setBusy("disconnect");
    try {
      const res = await fetch("/api/tiktok-ads/disconnect", { method: "POST" });
      if (!res.ok) throw new Error("Gagal memutuskan sambungan.");
      onDemo(false);
      toast("Sambungan diputuskan, data dipadam");
      await reload();
    } catch (e: any) {
      await alertDialog({ title: "Tidak berjaya", text: e?.message || "Ralat.", variant: "warning" });
    } finally {
      setBusy(null);
    }
  }
  async function syncNow() {
    setBusy("sync");
    try {
      const res = await fetch("/api/tiktok-ads/sync", { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Segerak gagal.");
      toast(d.note || `Segerak selesai · ${d.rooms ?? 0} LIVE`);
      await reload();
    } catch (e: any) {
      await alertDialog({ title: "Segerak gagal", text: e?.message || "Ralat.", variant: "warning" });
    } finally {
      setBusy(null);
    }
  }
  async function pick(l: LinkRow, selected: boolean) {
    setBusy(`${l.advertiser_id}:${l.store_id}`);
    try {
      const res = await fetch("/api/tiktok-ads/links", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ advertiser_id: l.advertiser_id, store_id: l.store_id, selected }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal.");
      await reload();
    } catch (e: any) {
      await alertDialog({ title: "Tidak berjaya", text: e?.message || "Ralat.", variant: "warning" });
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorBox text={error} retry={reload} />;

  return (
    <div className="space-y-4">
      {params.get("connected") === "1" && (
        <p className="flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />Akaun iklan TikTok disambung. Tandakan akaun iklan & kedai milik brand anda di bawah.
        </p>
      )}
      {cbErr && (
        <p className="flex items-center gap-2 rounded-xl bg-danger/10 px-4 py-2 text-sm text-danger">
          <XCircle className="h-4 w-4" aria-hidden="true" />{CB_ERRORS[cbErr] || "Sambungan gagal."}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Ads account card */}
        <div className="glass rounded-2xl p-5">
          <div className="mb-3 flex items-center gap-2">
            <Plug className="h-5 w-5 text-primary" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-ink">Akaun Iklan TikTok (GMV Max)</h2>
          </div>
          {!conn ? (
            <>
              <p className="mb-4 text-sm text-muted-fg">
                Sambung akaun iklan TikTok anda. Kami hanya <b>membaca</b> laporan GMV Max LIVE — tiada iklan diubah.
              </p>
              {pending ? (
                <>
                  <p className="mb-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    Menunggu kelulusan app TikTok — sambungan akan dibuka sebaik diluluskan.
                  </p>
                  <button className="btn" disabled title="Menunggu kelulusan app TikTok">
                    <Link2 className="h-4 w-4" aria-hidden="true" />Sambung Akaun Iklan TikTok
                  </button>
                </>
              ) : (
                <>
                  <button className="btn" onClick={connect} disabled={busy === "connect"}>
                    {busy === "connect" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
                    {configured ? "Sambung Akaun Iklan TikTok" : "Sambung Akaun Iklan TikTok (MOD DEMO)"}
                  </button>
                  {!configured && (
                    <p className="mt-2 text-xs text-muted-fg">
                      Aplikasi TikTok masih menunggu kelulusan — butang ini menyambung akaun DEMO dengan data contoh.
                    </p>
                  )}
                </>
              )}
              <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-fg">
                <li>Log masuk guna akaun TikTok for Business yang menjalankan iklan GMV Max kedai ini — bukan kata laluan Seller Center.</li>
                <li>Orang yang sambung mesti ada akses Admin/Operator pada akaun iklan tersebut dalam Business Center.</li>
              </ul>
            </>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {conn.demo
                  ? <span className="chip bg-amber-100 text-amber-800"><FlaskConical className="h-3 w-3" aria-hidden="true" />DEMO</span>
                  : <span className="chip bg-emerald-100 text-emerald-800"><CheckCircle2 className="h-3 w-3" aria-hidden="true" />Bersambung</span>}
                {conn.last_sync_ok === false && <span className="chip bg-danger/10 text-danger">Segerak gagal</span>}
              </div>
              <dl className="mb-4 grid grid-cols-2 gap-2 text-sm">
                <div><dt className="text-xs text-muted-fg">Disambung</dt><dd className="font-semibold">{conn.connected_at ? `${fmtDate(conn.connected_at.slice(0, 10))} ${hm(conn.connected_at)}` : "—"}</dd></div>
                <div><dt className="text-xs text-muted-fg">Segerak terakhir</dt><dd className="font-semibold">{conn.last_sync_at ? `${fmtDate(conn.last_sync_at.slice(0, 10))} ${hm(conn.last_sync_at)}` : "—"}</dd></div>
              </dl>
              {conn.last_error && <p className="mb-3 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{conn.last_error}</p>}
              <div className="flex flex-wrap gap-2">
                <button className="btn !py-2" onClick={syncNow} disabled={!!busy}>
                  <RefreshCw className={`h-4 w-4 ${busy === "sync" ? "animate-spin" : ""}`} aria-hidden="true" />Segerak sekarang
                </button>
                {configured && conn.demo && (
                  <button className="btn-ghost !py-2" onClick={connect} disabled={!!busy}>
                    <Link2 className="h-4 w-4" aria-hidden="true" />Sambung akaun sebenar
                  </button>
                )}
                <button className="btn-ghost !py-2 text-danger" onClick={disconnect} disabled={!!busy}>
                  <Unplug className="h-4 w-4" aria-hidden="true" />Putuskan
                </button>
              </div>
              <p className="mt-2 text-xs text-muted-fg">Segerak automatik setiap ~10 minit (hari ini + semalam).</p>
            </>
          )}
        </div>

        {/* TikTok Shop — later */}
        <div className="glass rounded-2xl p-5 opacity-80">
          <div className="mb-3 flex items-center gap-2">
            <Store className="h-5 w-5 text-muted-fg" aria-hidden="true" />
            <h2 className="text-base font-extrabold text-ink">Sambung TikTok Shop</h2>
            <span className="chip bg-muted text-muted-fg">Akan datang</span>
          </div>
          <p className="mb-4 text-sm text-muted-fg">Data pesanan & produk terus dari TikTok Shop Partner API.</p>
          <button className="btn" disabled>Akan datang</button>
        </div>
      </div>

      {conn && (
        <div className="glass overflow-x-auto rounded-2xl">
          <div className="border-b border-line px-4 py-3">
            <p className="text-sm font-bold text-ink">Akaun iklan & kedai GMV Max</p>
            <p className="text-xs text-muted-fg">
              Tandakan setiap pasangan (akaun iklan, kedai) milik brand anda. Segerak meliputi semua yang ditanda; report menjumlahkan semuanya.
            </p>
          </div>
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-muted-fg">
              <tr>
                <th className="px-4 py-2 font-semibold">Guna</th>
                <th className="px-4 py-2 font-semibold">Akaun Iklan</th>
                <th className="px-4 py-2 font-semibold">Kedai (GMV Max)</th>
                <th className="px-4 py-2 text-right font-semibold">LIVE disegerak</th>
              </tr>
            </thead>
            <tbody>
              {links.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-6 text-center text-muted-fg">Tiada akaun iklan yang dibenarkan.</td></tr>
              ) : links.map((l) => {
                const usable = !!l.store_id && l.gmv_max_available;
                const key = `${l.advertiser_id}:${l.store_id}`;
                return (
                  <tr key={key} className="border-t border-line/60">
                    <td className="px-4 py-2.5">
                      <input type="checkbox" checked={l.selected} disabled={!usable || busy === key}
                        onChange={(e) => pick(l, e.target.checked)} aria-label={`Guna ${l.advertiser_name ?? l.advertiser_id}`} />
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-ink">{l.advertiser_name || l.advertiser_id}</p>
                      <p className="font-mono text-xs text-muted-fg">{l.advertiser_id}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      {l.store_id ? (
                        <>
                          <p className="font-semibold text-ink">{l.store_name || l.store_id}</p>
                          <p className="font-mono text-xs text-muted-fg">
                            {l.store_id}{!l.gmv_max_available && " · GMV Max tidak tersedia"}
                          </p>
                        </>
                      ) : <span className="text-xs text-muted-fg">Tiada kedai GMV Max</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{fmtNum(l.rooms)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="glass rounded-2xl p-5 text-sm">
          <p className="mb-2 flex items-center gap-2 font-bold text-ink"><Info className="h-4 w-4 text-accent" aria-hidden="true" />Perkara belum disahkan</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-fg">
            <li>Kependaman data: laporan GMV Max mungkin lewat beberapa minit; <i>net cost</i> boleh lewat sehingga 11 jam (kami guna <i>cost</i>).</li>
            <li>Sama ada <i>live_views</i> API sama dengan angka &quot;views&quot; di dashboard LIVE TikTok.</li>
            <li>Metrik per-room (ROAS, orders, GMV) bergantung pada sokongan laporan GMV Max untuk setiap LIVE.</li>
            <li>Zon waktu akaun iklan dianggap waktu Malaysia (UTC+8); mata wang dianggap MYR.</li>
            <li>Butiran aliran OAuth akan disahkan pada sambungan sebenar pertama.</li>
          </ul>
        </div>
        <div className="glass rounded-2xl p-5 text-sm">
          <p className="mb-2 flex items-center gap-2 font-bold text-ink"><ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />Keselamatan data</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-fg">
            <li>Akses <b>baca sahaja</b> — laporan GMV Max & maklumat akaun iklan.</li>
            <li>Token disulitkan (AES-256-GCM) sebelum disimpan.</li>
            <li>Tiada data peribadi pembeli disimpan.</li>
            <li>&quot;Putuskan&quot; membatalkan token & memadam semua data TikTok brand ini.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
