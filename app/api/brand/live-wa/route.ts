import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { accKey } from "@/lib/affiliateLabels";
import { encryptToken } from "@/lib/tiktokAds";
import { cfgDevice, deviceStatus, previewNow, sendToGroup, type WaGroup } from "@/lib/liveWaReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Profile → "Report LIVE WhatsApp" for the brand that has one (wa_live_reports row; QASTCADE).
 * The brand manages its own list of TikTok accounts (add / remove one by one), the automatic
 * report switch (on = send, off), the "Produk" line and the closing report, can preview / send
 * one test, and can set its own PeningBot Device / Instance ID (verified with the gateway,
 * stored encrypted, never returned) — until then a report allowed to (default_device) sends
 * from the default PeningBot admin device. The WhatsApp groups are fixed server-side (names
 * only here). A brand without a report row sees nothing.
 */

const ACC_RE = /^[a-z0-9._]{1,40}$/;

type Cfg = {
  id: number; accounts: string[]; groups: WaGroup[]; mode: "off" | "preview" | "send";
  anchor: string | null; sent: number; last_at: string | null; last_ok: boolean | null; last_error: string | null;
  final_report: boolean; product: string | null; device_enc: string | null; default_device: boolean;
};

async function cfgFor(bid: number): Promise<Cfg | null> {
  const r = await db
    .prepare(
      `SELECT id, accounts, groups, mode, to_char(anchor, 'YYYY-MM-DD HH24:MI') AS anchor, sent,
              to_char(last_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS last_at,
              last_ok, last_error, final_report, product, device_enc, default_device
         FROM wa_live_reports WHERE brand_user_id = ? ORDER BY id LIMIT 1`
    )
    .get<Cfg>(bid);
  if (!r) return null;
  return { ...r, id: Number(r.id), groups: Array.isArray(r.groups) ? r.groups : [], accounts: r.accounts ?? [] };
}

export async function GET() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const cfg = await cfgFor(ctx.brandUserId);
  if (!cfg) return NextResponse.json({ config: null });
  const log = await db
    .prepare(
      `SELECT to_char(created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at,
              to_char(slot, 'HH24:MI') AS slot, mode, lives, ok, detail, group_jid, attempt
         FROM wa_live_report_log WHERE report_id = ? ORDER BY created_at DESC LIMIT 12`
    )
    .all<{ at: string; slot: string; mode: string; lives: number; ok: boolean; detail: string | null; group_jid: string | null; attempt: number }>(cfg.id);
  // This brand's TikTok accounts seen LIVE in the last 60 days — suggestions for "Tambah".
  const seen = await db
    .prepare(
      `SELECT lower(creator_username) AS u, COUNT(*)::int AS n FROM tiktok_shop_lives
        WHERE brand_user_id = ? AND NOT demo AND creator_username IS NOT NULL AND stat_date >= current_date - 60
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 200`
    )
    .all<{ u: string; n: number }>(ctx.brandUserId);
  const groupName = new Map(cfg.groups.map((g) => [g.jid, g.name]));
  const dev = await cfgDevice(cfg);
  const st = dev.device ? await deviceStatus(dev.device) : null;
  const { device_enc, ...pub } = cfg;
  return NextResponse.json({
    config: {
      ...pub,
      has_own_device: !!device_enc,
      // Group names only (the JIDs stay server-side).
      groups: cfg.groups.map((g) => g.name),
      log: log.map(({ group_jid, ...l }) => ({ ...l, group: group_jid ? groupName.get(group_jid) ?? "group" : null })),
    },
    suggestions: seen.map((s) => s.u).filter((u) => ACC_RE.test(u) && !cfg.accounts.includes(u)),
    device: {
      source: dev.source,
      connected: st?.ok ? /^connected$/i.test(st.status ?? "") : null,
      status: st?.ok ? st.status : st?.error ?? null,
      // Only the brand's own device shows its number (the default one is the admin's).
      number: dev.source === "own" ? st?.number ?? null : null,
    },
  });
}

export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const cfg = await cfgFor(ctx.brandUserId);
  if (!cfg) return NextResponse.json({ error: "Tiada report untuk brand ini." }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const id = cfg.id;

  switch (String(body.action || "")) {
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
    case "device": {
      // Own PeningBot Device / Instance ID: must be known to the gateway before it is saved.
      const d = String(body.device || "").trim();
      if (!/^[A-Za-z0-9-]{8,80}$/.test(d)) return NextResponse.json({ error: "Device ID tidak sah." }, { status: 400 });
      const st = await deviceStatus(d);
      if (!st.ok) return NextResponse.json({ error: st.error || "Device ID tidak dikenali oleh PeningBot." }, { status: 400 });
      await db.prepare("UPDATE wa_live_reports SET device_enc = ?, updated_at = now() WHERE id = ?").run(encryptToken(d), id);
      return NextResponse.json({ ok: true, status: st.status ?? null, number: st.number ?? null });
    }
    case "device_default": {
      if (!cfg.default_device) return NextResponse.json({ error: "Brand ini tiada device default." }, { status: 400 });
      await db.prepare("UPDATE wa_live_reports SET device_enc = NULL, updated_at = now() WHERE id = ?").run(id);
      return NextResponse.json({ ok: true });
    }
    case "mode": {
      const mode = String(body.mode);
      if (!["off", "preview", "send"].includes(mode)) return NextResponse.json({ error: "Mod tidak sah." }, { status: 400 });
      if (mode === "send" && !(await cfgDevice(cfg)).device) return NextResponse.json({ error: "Tetapkan Device ID PeningBot dahulu." }, { status: 400 });
      if (mode === "send" && !cfg.groups.length) return NextResponse.json({ error: "Tiada group WhatsApp. Hubungi admin." }, { status: 400 });
      if (mode === "send" && !cfg.accounts.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu akaun." }, { status: 400 });
      await db.prepare("UPDATE wa_live_reports SET mode = ?, updated_at = now() WHERE id = ?").run(mode, id);
      return NextResponse.json({ ok: true });
    }
    case "final": {
      await db.prepare("UPDATE wa_live_reports SET final_report = ?, updated_at = now() WHERE id = ?").run(!!body.on, id);
      return NextResponse.json({ ok: true });
    }
    case "product": {
      const v = String(body.product ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      await db.prepare("UPDATE wa_live_reports SET product = ?, updated_at = now() WHERE id = ?").run(v || null, id);
      return NextResponse.json({ ok: true });
    }
    case "preview": {
      return NextResponse.json({ ok: true, ...(await previewNow({ ...cfg, brand_user_id: ctx.brandUserId })) });
    }
    case "test": {
      // One manual post of the report as it is now, to every group.
      if (!cfg.groups.length) return NextResponse.json({ error: "Tiada group WhatsApp." }, { status: 400 });
      if (!cfg.accounts.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu akaun." }, { status: 400 });
      const p = await previewNow({ ...cfg, brand_user_id: ctx.brandUserId });
      const text = `(TEST) ${p.lives ? p.text : `${p.text}\n\nTiada LIVE untuk akaun dalam senarai (hari ini / semalam).`}`;
      const { device } = await cfgDevice(cfg);
      if (!device) return NextResponse.json({ error: "Tetapkan Device ID PeningBot dahulu." }, { status: 400 });
      const all = await Promise.all(cfg.groups.map((g) => sendToGroup(device, g.jid, text).then((r) => ({ g, r }))));
      for (const { g, r } of all) {
        await db
          .prepare(
            `INSERT INTO wa_live_report_log (report_id, slot, mode, lives, ok, detail, body, group_jid, attempt, retryable)
             VALUES (?, ?::timestamp, 'test', ?, ?, ?, ?, ?, 1, false)`
          )
          .run(id, p.slot, p.lives, r.ok, r.detail, text, g.jid)
          .catch(() => null);
      }
      const results = all.map(({ g, r }) => ({ name: g.name, ok: r.ok, detail: r.ok ? "" : r.detail }));
      return NextResponse.json({ ok: results.every((r) => r.ok), results });
    }
  }
  return NextResponse.json({ error: "Tindakan tidak sah." }, { status: 400 });
}
