import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { accKey } from "@/lib/affiliateLabels";
import { encryptToken } from "@/lib/tiktokAds";
import { allWatch, cfgDevice, cleanSchedule, deviceStatus, findGroups, gateText, nextSlot, previewNow, previewParts, reportGate, sendToGroup, windowSlots, type WaGroup, type WaKind, type WaWindow } from "@/lib/liveWaReport";
import { accountProducts } from "@/lib/shopCreatorProducts";
import { DEFAULT_DEVICE_BRAND, DEVICE_SQL } from "@/lib/waDefaultDevice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Profile → "Report LIVE WhatsApp", every brand login:
 *   - its PeningBot instance (device id), like the PeningBot device card: shown to the brand,
 *     check status, update (verified with the gateway — unknown ids rejected), delete. Stored
 *     encrypted; there is no QR scan here (the brand scans in PeningBot and pastes the id).
 *     Or "Guna device default": the brand sends from QASTCADE's instance (the admin PeningBot device,
 *     lib/waDefaultDevice.ts), read at send time; its id is never shown to the brand, and its group
 *     list is not offered (the brand types its group's full name).
 *   - its report: automatic switch (on = send, off), LIVE schedule by session (add / edit / delete,
 *     e.g. 08:00–10:00: reports 08:30, 09:00, 09:30 and REPORT TAMAT LIVE at 10:00), TikTok accounts
 *     added / removed one by one, "Produk" line, preview and one test post.
 *   - its WhatsApp groups, added / removed one by one by FULL group name: the name is looked up in
 *     the groups its instance is in (gateway /api/groups) and the group id kept server-side.
 *   - its kind: "list" (the accounts + schedule above) or "all" = "Semua LIVE": every LIVE of the
 *     shop, each reported every 30 min after its start up to 3 h and at its end (TAMAT); no
 *     accounts or schedule needed (lib/liveWaReport.ts runAll).
 *   - more than one report (up to 3, "Tambah report"; r = its number, 1 = the first one): each its own
 *     kind, groups and switch. A "Semua LIVE" group can take a product (e.g. KIYORA): it then gets only
 *     that product's LIVEs (lib/liveWaReport.ts routeItems). A new report starts OFF as "Semua LIVE",
 *     sending from report 1's device; report 1 never changes because of it.
 * A brand with no wa_live_reports row gets one (report 1) on its first change.
 */

const ACC_RE = /^[a-z0-9._]{1,40}$/;
const DEV_RE = /^[A-Za-z0-9-]{8,80}$/;
/** Reports per brand; r = the report's number (1 = the first one, the default). */
const MAX_REPORTS = 3;
const seqOf = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_REPORTS ? n : 1;
};

type Cfg = {
  id: number | null; seq?: number; accounts: string[]; groups: WaGroup[]; mode: "off" | "preview" | "send";
  schedule: WaWindow[]; last_at: string | null; last_ok: boolean | null; last_error: string | null;
  product: string | null; kind: WaKind;
  /** The instance it sends from (encrypted): its own, or the default one (DEVICE_SQL). */
  device_enc: string | null;
  default_device: boolean;
  /** An own instance is stored (kept while the default is used, so switching back restores it). */
  own_device: boolean;
};

const EMPTY: Cfg = {
  id: null, accounts: [], groups: [], mode: "off", schedule: [], last_at: null, last_ok: null,
  last_error: null, product: null, kind: "list", device_enc: null, default_device: false, own_device: false,
};

async function cfgFor(bid: number, seq = 1): Promise<Cfg | null> {
  const r = await db
    .prepare(
      `SELECT r.id, r.seq, r.accounts, r.groups, r.mode, r.schedule,
              to_char(r.last_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS last_at,
              r.last_ok, r.last_error, r.product, r.kind, ${DEVICE_SQL("r")} AS device_enc,
              r.default_device, (r.device_enc IS NOT NULL) AS own_device
         FROM wa_live_reports r WHERE r.brand_user_id = ? AND r.seq = ?`
    )
    .get<Cfg>(bid, seq);
  if (!r) return null;
  return {
    ...r, id: Number(r.id), groups: Array.isArray(r.groups) ? r.groups : [], accounts: r.accounts ?? [],
    schedule: Array.isArray(r.schedule) ? r.schedule : [], kind: r.kind === "all" ? "all" : "list",
  };
}

/** The brand's report: the first one is created on its first change, another only by "Tambah report". */
async function ensureCfg(bid: number, seq = 1): Promise<(Cfg & { id: number }) | null> {
  if (seq === 1) await db.prepare("INSERT INTO wa_live_reports (brand_user_id) VALUES (?) ON CONFLICT (brand_user_id, seq) DO NOTHING").run(bid);
  return (await cfgFor(bid, seq)) as (Cfg & { id: number }) | null;
}

/** Can other brands use the default instance (QASTCADE has its own one stored)? */
async function defaultAvailable(): Promise<boolean> {
  const r = await db
    .prepare("SELECT 1 AS x FROM wa_live_reports WHERE brand_user_id = ? AND seq = 1 AND NOT default_device AND device_enc IS NOT NULL")
    .get(DEFAULT_DEVICE_BRAND);
  return !!r;
}

/** The device card: instance id (its own only), WhatsApp name / number and connection, default or own. */
async function deviceCard(cfg: Cfg, bid: number) {
  const base = {
    default: cfg.default_device,
    can_default: bid !== DEFAULT_DEVICE_BRAND && (cfg.default_device || (await defaultAvailable())),
    own: cfg.own_device,
  };
  const instance = cfgDevice(cfg);
  if (!instance) return { ...base, has: false, instance: null, name: null, number: null, status: null, connected: null };
  const st = await deviceStatus(instance);
  return {
    ...base,
    has: true,
    // The default instance is QASTCADE's (the admin device): its id never goes to another brand.
    instance: cfg.default_device ? null : instance,
    name: st.name ?? null,
    number: st.number ?? null,
    status: st.ok ? st.status ?? null : st.error ?? null,
    connected: st.ok ? /^connected$/i.test(st.status ?? "") : false,
  };
}

export async function GET(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const seq = seqOf(new URL(req.url).searchParams.get("r"));
  // A report number that is gone (deleted in another tab) shows report 1.
  const cfg = (await cfgFor(ctx.brandUserId, seq)) ?? (seq > 1 ? await cfgFor(ctx.brandUserId, 1) : null) ?? EMPTY;
  const reports = await db
    .prepare(
      `SELECT seq, kind, mode, CASE WHEN jsonb_typeof(groups) = 'array' THEN jsonb_array_length(groups) ELSE 0 END AS groups
         FROM wa_live_reports WHERE brand_user_id = ? ORDER BY seq`
    )
    .all<{ seq: number; kind: string; mode: string; groups: number }>(ctx.brandUserId);
  const log = cfg.id
    ? await db
        .prepare(
          `SELECT to_char(created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at,
                  to_char(slot, 'HH24:MI') AS slot, mode, lives, ok, detail, group_jid, attempt
             FROM wa_live_report_log WHERE report_id = ? ORDER BY created_at DESC LIMIT 12`
        )
        .all<{ at: string; slot: string; mode: string; lives: number; ok: boolean; detail: string | null; group_jid: string | null; attempt: number }>(cfg.id)
    : [];
  // This brand's TikTok accounts seen LIVE in the last 60 days — suggestions for "Tambah".
  const seen = await db
    .prepare(
      `SELECT lower(creator_username) AS u, COUNT(*)::int AS n FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND NOT demo AND creator_username IS NOT NULL AND stat_date >= current_date - 60
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 200`
    )
    .all<{ u: string; n: number }>(ctx.brandUserId);
  const groupName = new Map(cfg.groups.map((g) => [g.jid, g.name]));
  // Paused unless BOTH TikTok Ads (GMV Max) and TikTok Shop (Seller Center) are connected (runLiveWaReports skips it).
  const gate = await reportGate(ctx.brandUserId);
  const { device_enc, id, default_device, own_device, ...pub } = cfg;
  return NextResponse.json({
    config: {
      ...pub,
      // Group names only (the JIDs stay server-side).
      groups: cfg.groups.map((g) => g.name),
      // "Semua LIVE": each group's product (null = every LIVE), same order as groups.
      group_products: cfg.groups.map((g) => g.product ?? null),
      // Each session with its report times (every 30 min, TAMAT at the end).
      schedule: cfg.schedule.map((w) => ({ ...w, slots: windowSlots(w) })),
      next: cfg.kind === "all" ? null : nextSlot(cfg.schedule),
      // "Semua LIVE": the LIVEs being followed now and the next report time.
      watch: cfg.kind === "all" && cfg.id ? await allWatch({ id: cfg.id, brand_user_id: ctx.brandUserId }) : null,
      log: log.map(({ group_jid, ...l }) => ({ ...l, group: group_jid ? groupName.get(group_jid) ?? "group" : null })),
    },
    suggestions: seen.map((s) => s.u).filter((u) => ACC_RE.test(u) && !cfg.accounts.includes(u)),
    device: await deviceCard(cfg, ctx.brandUserId),
    gate,
    // The brand's reports (tabs on the card) and, for "Semua LIVE", the products learned from its LIVE sales.
    reports: reports.map((r) => ({ seq: Number(r.seq), kind: r.kind === "all" ? "all" : "list", mode: r.mode, groups: Number(r.groups) })),
    products: cfg.kind === "all"
      ? [...new Set([...(await accountProducts(ctx.brandUserId).catch(() => new Map<string, string>())).values()].flatMap((l) => l.split(" + ")))].sort()
      : [],
  });
}

export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const seq = seqOf(body.r);
  if (action === "add_report") {
    // Another report: "Semua LIVE", OFF, sending from the same device as report 1 (which does not change).
    const have = (await db.prepare("SELECT seq FROM wa_live_reports WHERE brand_user_id = ?").all<{ seq: number }>(ctx.brandUserId)).map((r) => Number(r.seq));
    if (!have.includes(1)) return NextResponse.json({ error: "Tetapkan report pertama dahulu." }, { status: 400 });
    const next = [2, 3].find((n) => !have.includes(n));
    if (!next) return NextResponse.json({ error: `Maksimum ${MAX_REPORTS} report.` }, { status: 400 });
    await db
      .prepare(
        `INSERT INTO wa_live_reports (brand_user_id, seq, kind, mode, default_device, device_enc)
         SELECT brand_user_id, ?, 'all', 'off', default_device, device_enc FROM wa_live_reports WHERE brand_user_id = ? AND seq = 1
         ON CONFLICT (brand_user_id, seq) DO NOTHING`
      )
      .run(next, ctx.brandUserId);
    return NextResponse.json({ ok: true, seq: next });
  }
  if (action === "delete_report") {
    if (seq === 1) return NextResponse.json({ error: "Report pertama tidak boleh dipadam." }, { status: 400 });
    // Its log and followed LIVEs go with it (ON DELETE CASCADE).
    await db.prepare("DELETE FROM wa_live_reports WHERE brand_user_id = ? AND seq = ?").run(ctx.brandUserId, seq);
    return NextResponse.json({ ok: true });
  }
  const cfg = await ensureCfg(ctx.brandUserId, seq);
  if (!cfg) return NextResponse.json({ error: "Report ini sudah tiada. Muat semula halaman." }, { status: 404 });
  const id = cfg.id;
  const data = { ...cfg, brand_user_id: ctx.brandUserId };

  switch (action) {
    case "device": {
      // Update the PeningBot instance: must be a device the gateway knows.
      const d = String(body.device || "").trim();
      if (!DEV_RE.test(d)) return NextResponse.json({ error: "Instance ID tidak sah." }, { status: 400 });
      const st = await deviceStatus(d);
      if (!st.ok) return NextResponse.json({ error: st.error || "Instance ID tidak dikenali oleh PeningBot." }, { status: 400 });
      // Its own instance from now on (the default is no longer used).
      await db.prepare("UPDATE wa_live_reports SET device_enc = ?, default_device = false, updated_at = now() WHERE id = ?").run(encryptToken(d), id);
      return NextResponse.json({ ok: true, status: st.status ?? null });
    }
    case "device_default": {
      if (body.on === true) {
        if (ctx.brandUserId === DEFAULT_DEVICE_BRAND)
          return NextResponse.json({ error: "Akaun ini ialah sumber device default." }, { status: 400 });
        if (!(await defaultAvailable())) return NextResponse.json({ error: "Device default belum tersedia." }, { status: 400 });
        await db.prepare("UPDATE wa_live_reports SET default_device = true, updated_at = now() WHERE id = ?").run(id);
        // Groups added through another number: name the ones the default number is not in.
        const now = await cfgFor(ctx.brandUserId, seq);
        const dev = now ? cfgDevice(now) : null;
        let missing: string[] = [];
        if (dev && cfg.groups.length) {
          const r = await findGroups(dev, "");
          if (r.ok) {
            const member = new Set(r.groups.filter((g) => g.member).map((g) => g.jid));
            missing = cfg.groups.filter((g) => !member.has(g.jid)).map((g) => g.name);
          }
        }
        return NextResponse.json({ ok: true, missing });
      }
      // Back to its own instance; none stored = nothing can be sent, so the automatic report goes off.
      await db
        .prepare("UPDATE wa_live_reports SET default_device = false, mode = CASE WHEN device_enc IS NULL THEN 'off' ELSE mode END, updated_at = now() WHERE id = ?")
        .run(id);
      return NextResponse.json({ ok: true });
    }
    case "device_check": {
      const dev = cfgDevice(cfg);
      if (!dev) return NextResponse.json({ error: "Tiada instance." }, { status: 400 });
      const st = await deviceStatus(dev);
      return NextResponse.json({ ok: true, status: st.ok ? st.status : st.error, connected: st.ok && /^connected$/i.test(st.status ?? "") });
    }
    case "device_delete": {
      // No instance = nothing can be sent, so the automatic report goes off too (not while the default is used).
      await db
        .prepare("UPDATE wa_live_reports SET device_enc = NULL, mode = CASE WHEN default_device THEN mode ELSE 'off' END, updated_at = now() WHERE id = ?")
        .run(id);
      return NextResponse.json({ ok: true });
    }
    case "add_account": {
      const acc = accKey(body.acc);
      if (!ACC_RE.test(acc)) return NextResponse.json({ error: "Username TikTok tidak sah (contoh: cikgu_alim)." }, { status: 400 });
      if (cfg.accounts.includes(acc)) return NextResponse.json({ error: `@${acc} sudah ada dalam senarai.` }, { status: 400 });
      if (cfg.accounts.length >= 50) return NextResponse.json({ error: "Maksimum 50 akaun." }, { status: 400 });
      await db
        .prepare("UPDATE wa_live_reports SET accounts = array_append(accounts, ?), updated_at = now() WHERE id = ? AND NOT (? = ANY(accounts))")
        .run(acc, id, acc);
      return NextResponse.json({ ok: true, acc });
    }
    case "remove_account": {
      const acc = accKey(body.acc);
      await db.prepare("UPDATE wa_live_reports SET accounts = array_remove(accounts, ?), updated_at = now() WHERE id = ?").run(acc, id);
      return NextResponse.json({ ok: true, acc });
    }
    case "mode": {
      const mode = String(body.mode);
      if (!["off", "preview", "send"].includes(mode)) return NextResponse.json({ error: "Mod tidak sah." }, { status: 400 });
      if (mode === "send") {
        if (!cfgDevice(cfg)) return NextResponse.json({ error: "Tetapkan Instance ID PeningBot dahulu, atau pilih Guna device default." }, { status: 400 });
        if (!cfg.groups.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu group WhatsApp." }, { status: 400 });
        // "Semua LIVE" follows every LIVE of the shop: no schedule or account list.
        if (cfg.kind === "list") {
          if (!cfg.schedule.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu sesi jadual LIVE." }, { status: 400 });
          if (!cfg.accounts.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu akaun." }, { status: 400 });
        }
      }
      await db.prepare("UPDATE wa_live_reports SET mode = ?, updated_at = now() WHERE id = ?").run(mode, id);
      return NextResponse.json({ ok: true });
    }
    case "kind": {
      const kind = body.kind === "all" ? "all" : body.kind === "list" ? "list" : null;
      if (!kind) return NextResponse.json({ error: "Jenis report tidak sah." }, { status: 400 });
      if (kind === cfg.kind) return NextResponse.json({ ok: true });
      if (kind === "list" && cfg.mode === "send" && (!cfg.schedule.length || !cfg.accounts.length))
        return NextResponse.json({ error: "Tambah sesi jadual dan akaun dahulu, atau matikan report automatik sebelum tukar." }, { status: 400 });
      // A fresh start for the new kind: report times / followed LIVEs of the other kind are dropped.
      await db.prepare("UPDATE wa_live_reports SET kind = ?, last_slot = NULL, updated_at = now() WHERE id = ?").run(kind, id);
      await db.prepare("DELETE FROM wa_live_jobs WHERE report_id = ?").run(id);
      return NextResponse.json({ ok: true, kind });
    }
    case "group_list": {
      // Names of the groups this brand's instance is in (suggestions for "Tambah group").
      const dev = cfgDevice(cfg);
      if (!dev) return NextResponse.json({ error: "Tetapkan Instance ID PeningBot dahulu." }, { status: 400 });
      // The default number's groups belong to the admin: not listed (the brand types its group's full name).
      if (cfg.default_device) return NextResponse.json({ ok: true, names: [] });
      const r = await findGroups(dev, "");
      if (!r.ok) return NextResponse.json({ error: r.error || "Tidak dapat baca group." }, { status: 400 });
      const have = new Set(cfg.groups.map((g) => g.jid));
      return NextResponse.json({ ok: true, names: [...new Set(r.groups.filter((g) => g.member && !have.has(g.jid)).map((g) => g.subject))].sort() });
    }
    case "add_group": {
      // Exact group name as in WhatsApp (only leading / trailing whitespace from copy-paste is dropped).
      const name = String(body.name ?? "").trim();
      if (!name) return NextResponse.json({ error: "Tulis nama penuh group WhatsApp." }, { status: 400 });
      const dev = cfgDevice(cfg);
      if (!dev) return NextResponse.json({ error: "Tetapkan Instance ID PeningBot dahulu." }, { status: 400 });
      if (cfg.groups.length >= 10) return NextResponse.json({ error: "Maksimum 10 group." }, { status: 400 });
      const r = await findGroups(dev, name);
      if (!r.ok) return NextResponse.json({ error: r.error || "Tidak dapat baca group." }, { status: 400 });
      const hit = r.groups.filter((g) => g.subject.trim() === name);
      if (!hit.length)
        return NextResponse.json({
          error: `Group "${name}" tidak dijumpai. Nama mesti sama tepat seperti dalam WhatsApp (huruf besar/kecil dan jarak), dan nombor instance ini mesti ahli group itu.`,
        }, { status: 400 });
      if (hit.length > 1) return NextResponse.json({ error: `Ada ${hit.length} group bernama "${name}". Tukar nama salah satu di WhatsApp dahulu.` }, { status: 400 });
      const g = hit[0];
      if (!g.member) return NextResponse.json({ error: `Nombor instance ini bukan ahli group "${g.subject}".` }, { status: 400 });
      if (cfg.groups.some((x) => x.jid === g.jid)) return NextResponse.json({ error: `Group "${g.subject}" sudah ada.` }, { status: 400 });
      const groups = [...cfg.groups, { jid: g.jid, name: g.subject }];
      await db.prepare("UPDATE wa_live_reports SET groups = ?::text::jsonb, updated_at = now() WHERE id = ?").run(JSON.stringify(groups), id);
      return NextResponse.json({ ok: true, name: g.subject });
    }
    case "group_product": {
      // "Semua LIVE": this group gets only the LIVEs of this product (empty = every LIVE).
      const i = Number(body.index);
      if (!Number.isInteger(i) || i < 0 || i >= cfg.groups.length) return NextResponse.json({ error: "Group tidak dijumpai." }, { status: 400 });
      const p = String(body.product ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toUpperCase().slice(0, 40);
      const groups = cfg.groups.map((g, j) => (j === i ? { jid: g.jid, name: g.name, ...(p ? { product: p } : {}) } : g));
      await db.prepare("UPDATE wa_live_reports SET groups = ?::text::jsonb, updated_at = now() WHERE id = ?").run(JSON.stringify(groups), id);
      return NextResponse.json({ ok: true, product: p || null });
    }
    case "remove_group": {
      const i = Number(body.index);
      if (!Number.isInteger(i) || i < 0 || i >= cfg.groups.length) return NextResponse.json({ error: "Group tidak dijumpai." }, { status: 400 });
      if (cfg.groups.length === 1 && cfg.mode === "send")
        return NextResponse.json({ error: "Matikan report automatik dahulu sebelum buang group terakhir." }, { status: 400 });
      const groups = cfg.groups.filter((_, j) => j !== i);
      await db.prepare("UPDATE wa_live_reports SET groups = ?::text::jsonb, updated_at = now() WHERE id = ?").run(JSON.stringify(groups), id);
      return NextResponse.json({ ok: true });
    }
    case "schedule": {
      // The whole session list (the card adds / edits / deletes one session and sends the list).
      const c = cleanSchedule(body.schedule);
      if (!c.ok) return NextResponse.json({ error: c.error }, { status: 400 });
      if (!c.windows.length && cfg.mode === "send")
        return NextResponse.json({ error: "Matikan report automatik dahulu sebelum buang semua sesi." }, { status: 400 });
      await db.prepare("UPDATE wa_live_reports SET schedule = ?::text::jsonb, updated_at = now() WHERE id = ?").run(JSON.stringify(c.windows), id);
      return NextResponse.json({ ok: true });
    }
    case "product": {
      const v = String(body.product ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      await db.prepare("UPDATE wa_live_reports SET product = ?, updated_at = now() WHERE id = ?").run(v || null, id);
      return NextResponse.json({ ok: true });
    }
    case "preview": {
      return NextResponse.json({ ok: true, ...(await previewNow(data)) });
    }
    case "test": {
      // One manual post of the report as it is now, to every group.
      const device = cfgDevice(cfg);
      if (!device) return NextResponse.json({ error: "Tetapkan Instance ID PeningBot dahulu." }, { status: 400 });
      if (!cfg.groups.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu group WhatsApp." }, { status: 400 });
      if (cfg.kind === "list" && !cfg.accounts.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu akaun." }, { status: 400 });
      const gate = await reportGate(ctx.brandUserId);
      if (!gate.ok) return NextResponse.json({ error: gateText(gate) }, { status: 400 });
      // Each group its report ("Semua LIVE": a product group only its product's LIVEs), as the automatic one.
      const p = await previewParts(data, cfg.groups);
      const none = cfg.kind === "all" ? "Tiada LIVE di kedai ini (hari ini / semalam)." : "Tiada LIVE untuk akaun dalam senarai (hari ini / semalam).";
      const all = (
        await Promise.all(
          p.parts.map((part) => {
            const text = `(TEST) ${part.lives ? part.text : `${part.text}\n\n${none}`}`;
            return Promise.all(part.groups.map((g) => sendToGroup(device, g.jid, text).then((r) => ({ g, r, text, lives: part.lives }))));
          })
        )
      ).flat();
      for (const { g, r, text, lives } of all) {
        await db
          .prepare(
            `INSERT INTO wa_live_report_log (report_id, slot, mode, lives, ok, detail, body, group_jid, attempt, retryable)
             VALUES (?, ?::timestamp, 'test', ?, ?, ?, ?, ?, 1, false)`
          )
          .run(id, p.slot, lives, r.ok, r.detail, text, g.jid)
          .catch(() => null);
      }
      const results = all.map(({ g, r }) => ({ name: g.name, ok: r.ok, detail: r.ok ? "" : r.detail }));
      return NextResponse.json({ ok: results.every((r) => r.ok), results });
    }
  }
  return NextResponse.json({ error: "Tindakan tidak sah." }, { status: 400 });
}
