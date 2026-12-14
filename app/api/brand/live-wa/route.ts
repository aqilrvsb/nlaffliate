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
 * Profile → "Report LIVE WhatsApp", every brand login:
 *   - its PeningBot instance (device id), like the PeningBot device card: shown to the brand,
 *     check status, update (verified with the gateway — unknown ids rejected), delete. Stored
 *     encrypted; there is no QR scan here (the brand scans in PeningBot and pastes the id).
 *   - its report: automatic switch (on = send, off), TikTok accounts added / removed one by one,
 *     "Produk" line, closing report, preview and one test post. The WhatsApp groups are set
 *     server-side (names only here); without groups the report cannot be switched on.
 * A brand with no wa_live_reports row gets one on its first change.
 */

const ACC_RE = /^[a-z0-9._]{1,40}$/;
const DEV_RE = /^[A-Za-z0-9-]{8,80}$/;

type Cfg = {
  id: number | null; accounts: string[]; groups: WaGroup[]; mode: "off" | "preview" | "send";
  anchor: string | null; sent: number; last_at: string | null; last_ok: boolean | null; last_error: string | null;
  final_report: boolean; product: string | null; device_enc: string | null;
};

const EMPTY: Cfg = {
  id: null, accounts: [], groups: [], mode: "off", anchor: null, sent: 0, last_at: null, last_ok: null,
  last_error: null, final_report: true, product: null, device_enc: null,
};

async function cfgFor(bid: number): Promise<Cfg | null> {
  const r = await db
    .prepare(
      `SELECT id, accounts, groups, mode, to_char(anchor, 'YYYY-MM-DD HH24:MI') AS anchor, sent,
              to_char(last_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS last_at,
              last_ok, last_error, final_report, product, device_enc
         FROM wa_live_reports WHERE brand_user_id = ?`
    )
    .get<Cfg>(bid);
  if (!r) return null;
  return { ...r, id: Number(r.id), groups: Array.isArray(r.groups) ? r.groups : [], accounts: r.accounts ?? [] };
}

/** The brand's row, created on its first change. */
async function ensureCfg(bid: number): Promise<Cfg & { id: number }> {
  await db.prepare("INSERT INTO wa_live_reports (brand_user_id) VALUES (?) ON CONFLICT (brand_user_id) DO NOTHING").run(bid);
  return (await cfgFor(bid)) as Cfg & { id: number };
}

/** The device card: instance id (to its own brand), WhatsApp name / number and connection. */
async function deviceCard(cfg: Cfg) {
  const instance = cfgDevice(cfg);
  if (!instance) return { instance: null, name: null, number: null, status: null, connected: null };
  const st = await deviceStatus(instance);
  return {
    instance,
    name: st.name ?? null,
    number: st.number ?? null,
    status: st.ok ? st.status ?? null : st.error ?? null,
    connected: st.ok ? /^connected$/i.test(st.status ?? "") : false,
  };
}

export async function GET() {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const cfg = (await cfgFor(ctx.brandUserId)) ?? EMPTY;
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
  const { device_enc, id, ...pub } = cfg;
  return NextResponse.json({
    config: {
      ...pub,
      // Group names only (the JIDs stay server-side).
      groups: cfg.groups.map((g) => g.name),
      log: log.map(({ group_jid, ...l }) => ({ ...l, group: group_jid ? groupName.get(group_jid) ?? "group" : null })),
    },
    suggestions: seen.map((s) => s.u).filter((u) => ACC_RE.test(u) && !cfg.accounts.includes(u)),
    device: await deviceCard(cfg),
  });
}

export async function POST(req: Request) {
  const ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: "Brand sahaja." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const cfg = await ensureCfg(ctx.brandUserId);
  const id = cfg.id;
  const data = { ...cfg, brand_user_id: ctx.brandUserId };

  switch (action) {
    case "device": {
      // Update the PeningBot instance: must be a device the gateway knows.
      const d = String(body.device || "").trim();
      if (!DEV_RE.test(d)) return NextResponse.json({ error: "Instance ID tidak sah." }, { status: 400 });
      const st = await deviceStatus(d);
      if (!st.ok) return NextResponse.json({ error: st.error || "Instance ID tidak dikenali oleh PeningBot." }, { status: 400 });
      await db.prepare("UPDATE wa_live_reports SET device_enc = ?, updated_at = now() WHERE id = ?").run(encryptToken(d), id);
      return NextResponse.json({ ok: true, status: st.status ?? null });
    }
    case "device_check": {
      const dev = cfgDevice(cfg);
      if (!dev) return NextResponse.json({ error: "Tiada instance." }, { status: 400 });
      const st = await deviceStatus(dev);
      return NextResponse.json({ ok: true, status: st.ok ? st.status : st.error, connected: st.ok && /^connected$/i.test(st.status ?? "") });
    }
    case "device_delete": {
      // No instance = nothing can be sent, so the automatic report goes off too.
      await db.prepare("UPDATE wa_live_reports SET device_enc = NULL, mode = 'off', updated_at = now() WHERE id = ?").run(id);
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
        if (!cfgDevice(cfg)) return NextResponse.json({ error: "Tetapkan Instance ID PeningBot dahulu." }, { status: 400 });
        if (!cfg.groups.length) return NextResponse.json({ error: "Tiada group WhatsApp untuk brand ini. Hubungi admin." }, { status: 400 });
        if (!cfg.accounts.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu akaun." }, { status: 400 });
      }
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
      return NextResponse.json({ ok: true, ...(await previewNow(data)) });
    }
    case "test": {
      // One manual post of the report as it is now, to every group.
      const device = cfgDevice(cfg);
      if (!device) return NextResponse.json({ error: "Tetapkan Instance ID PeningBot dahulu." }, { status: 400 });
      if (!cfg.groups.length) return NextResponse.json({ error: "Tiada group WhatsApp untuk brand ini. Hubungi admin." }, { status: 400 });
      if (!cfg.accounts.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu akaun." }, { status: 400 });
      const p = await previewNow(data);
      const text = `(TEST) ${p.lives ? p.text : `${p.text}\n\nTiada LIVE untuk akaun dalam senarai (hari ini / semalam).`}`;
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
