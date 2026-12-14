import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getRealSession } from "@/lib/session";
import { getSetting, setSetting } from "@/lib/settings";
import { accKey } from "@/lib/affiliateLabels";
import { groupCheck, previewNow, sendToGroup, waDevice, waGateway, type WaGroup } from "@/lib/liveWaReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin — "Report LIVE WhatsApp" (lib/liveWaReport.ts): which TikTok accounts of a brand are
 * reported, to which WhatsApp groups (PeningBot admin device), and whether it sends.
 * The device id is never returned (only "set" + its source).
 */
async function admin() {
  const u = await getRealSession();
  return u && u.role === "admin" ? u : null;
}

const ACC_RE = /^[a-z0-9._]{1,40}$/;
const JID_RE = /^\d{6,30}@g\.us$/;

type CfgRow = {
  id: number; brand_user_id: number; brand_name: string; brand_staff: string | null; name: string; accounts: string[];
  groups: WaGroup[]; mode: string; anchor: string | null; sent: number; last_slot: string | null; last_at: string | null;
  last_ok: boolean | null; last_error: string | null; final_report: boolean; product: string | null;
};

async function loadCfg(id: number): Promise<CfgRow | null> {
  const r = await db
    .prepare(
      `SELECT c.id, c.brand_user_id, u.name AS brand_name, u.staff_id AS brand_staff, c.name, c.accounts, c.groups, c.mode,
              to_char(c.anchor, 'YYYY-MM-DD HH24:MI') AS anchor, c.sent,
              to_char(c.last_slot, 'YYYY-MM-DD HH24:MI') AS last_slot,
              to_char(c.last_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS last_at, c.last_ok, c.last_error, c.final_report, c.product
         FROM wa_live_reports c JOIN users u ON u.id = c.brand_user_id WHERE c.id = ?`
    )
    .get<CfgRow>(id);
  return r ?? null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const ids = await db.prepare("SELECT id FROM wa_live_reports ORDER BY id").all<{ id: number }>();
  const configs: (CfgRow & { log: unknown[] })[] = [];
  for (const { id } of ids) {
    const c = await loadCfg(Number(id));
    if (!c) continue;
    const log = await db
      .prepare(
        `SELECT to_char(created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at,
                to_char(slot, 'HH24:MI') AS slot, mode, lives, ok, detail, group_jid, attempt
           FROM wa_live_report_log WHERE report_id = ? ORDER BY created_at DESC LIMIT 12`
      )
      .all(c.id);
    configs.push({ ...c, groups: Array.isArray(c.groups) ? c.groups : [], log });
  }
  const brands = await db
    .prepare("SELECT id, name, staff_id FROM users WHERE role = 'brand' ORDER BY name")
    .all<{ id: number; name: string; staff_id: string | null }>();
  const saved = await getSetting("peningbot_wa_device");
  const device = await waDevice();
  return NextResponse.json({
    configs,
    brands: brands.map((b) => ({ ...b, id: Number(b.id) })),
    device: { set: !!device, source: process.env.PENINGBOT_WA_DEVICE ? "env" : saved ? "admin" : "none" },
    gateway: await waGateway(),
  });
}

export async function POST(req: Request) {
  if (!(await admin())) return NextResponse.json({ error: "Admin only." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const id = Number(body.id) || 0;

  if (action === "device") {
    const d = String(body.device || "").trim();
    if (!/^[A-Za-z0-9-]{8,80}$/.test(d)) return NextResponse.json({ error: "Device ID tidak sah." }, { status: 400 });
    await setSetting("peningbot_wa_device", d);
    return NextResponse.json({ ok: true });
  }

  if (action === "check_groups") {
    const r = await groupCheck(String(body.subject ?? ""));
    return NextResponse.json(r);
  }

  if (action === "create") {
    const bid = Number(body.brand_user_id);
    const b = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'brand'").get(bid);
    if (!b) return NextResponse.json({ error: "Brand tidak sah." }, { status: 400 });
    const r = await db
      .prepare("INSERT INTO wa_live_reports (brand_user_id, name) VALUES (?, ?) RETURNING id")
      .get<{ id: number }>(bid, String(body.name || "Report LIVE").slice(0, 80));
    return NextResponse.json({ ok: true, id: r?.id });
  }

  const cfg = id ? await loadCfg(id) : null;
  if (!cfg) return NextResponse.json({ error: "Report tidak dijumpai." }, { status: 404 });

  switch (action) {
    case "mode": {
      const mode = String(body.mode);
      if (!["off", "preview", "send"].includes(mode)) return NextResponse.json({ error: "Mod tidak sah." }, { status: 400 });
      if (mode === "send" && !(await waDevice()))
        return NextResponse.json({ error: "Tetapkan Device ID PeningBot dahulu." }, { status: 400 });
      if (mode === "send" && !cfg.groups.length) return NextResponse.json({ error: "Tambah sekurang-kurangnya satu group." }, { status: 400 });
      await db.prepare("UPDATE wa_live_reports SET mode = ?, updated_at = now() WHERE id = ?").run(mode, id);
      return NextResponse.json({ ok: true });
    }
    case "product": {
      const v = String(body.product ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      await db.prepare("UPDATE wa_live_reports SET product = ?, updated_at = now() WHERE id = ?").run(v || null, id);
      return NextResponse.json({ ok: true });
    }
    case "final": {
      await db.prepare("UPDATE wa_live_reports SET final_report = ?, updated_at = now() WHERE id = ?").run(!!body.on, id);
      return NextResponse.json({ ok: true });
    }
    case "add_account": {
      const acc = accKey(body.acc);
      if (!ACC_RE.test(acc)) return NextResponse.json({ error: "Akaun TikTok tidak sah (contoh: cikgu_alim)." }, { status: 400 });
      if (cfg.accounts.includes(acc)) return NextResponse.json({ error: `@${acc} sudah ada dalam senarai.` }, { status: 400 });
      if (cfg.accounts.length >= 50) return NextResponse.json({ error: "Maksimum 50 akaun." }, { status: 400 });
      await db.prepare("UPDATE wa_live_reports SET accounts = array_append(accounts, ?), updated_at = now() WHERE id = ?").run(acc, id);
      return NextResponse.json({ ok: true, acc });
    }
    case "remove_account": {
      const acc = accKey(body.acc);
      await db.prepare("UPDATE wa_live_reports SET accounts = array_remove(accounts, ?), updated_at = now() WHERE id = ?").run(acc, id);
      return NextResponse.json({ ok: true, acc });
    }
    case "add_group": {
      const jid = String(body.jid || "").trim();
      const name = String(body.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
      if (!JID_RE.test(jid)) return NextResponse.json({ error: "Group ID tidak sah (contoh: 120363…@g.us)." }, { status: 400 });
      if (cfg.groups.some((g) => g.jid === jid)) return NextResponse.json({ error: "Group ini sudah ada." }, { status: 400 });
      const groups = [...cfg.groups, { jid, name: name || jid }];
      await db.prepare("UPDATE wa_live_reports SET groups = ?::text::jsonb, updated_at = now() WHERE id = ?").run(JSON.stringify(groups), id);
      return NextResponse.json({ ok: true });
    }
    case "remove_group": {
      const groups = cfg.groups.filter((g) => g.jid !== String(body.jid || ""));
      await db.prepare("UPDATE wa_live_reports SET groups = ?::text::jsonb, updated_at = now() WHERE id = ?").run(JSON.stringify(groups), id);
      return NextResponse.json({ ok: true });
    }
    case "preview": {
      return NextResponse.json({ ok: true, ...(await previewNow(cfg)) });
    }
    case "test": {
      // One manual post of the report as it is now, to every group (owner watching).
      if (!cfg.groups.length) return NextResponse.json({ error: "Tiada group." }, { status: 400 });
      const p = await previewNow(cfg);
      const text = `(TEST) ${p.text}`;
      const results: { name: string; ok: boolean; detail: string }[] = [];
      const all = await Promise.all(cfg.groups.map((g) => sendToGroup(g.jid, text).then((r) => ({ g, r }))));
      for (const { g, r } of all) {
        results.push({ name: g.name, ok: r.ok, detail: r.detail });
        await db
          .prepare(
            `INSERT INTO wa_live_report_log (report_id, slot, mode, lives, ok, detail, body, group_jid, attempt, retryable)
             VALUES (?, ?::timestamp, 'test', ?, ?, ?, ?, ?, 1, false)`
          )
          .run(id, p.slot, p.lives, r.ok, r.detail, text, g.jid)
          .catch(() => null);
      }
      return NextResponse.json({ ok: results.every((r) => r.ok), results, text });
    }
    case "delete": {
      await db.prepare("DELETE FROM wa_live_reports WHERE id = ?").run(id);
      return NextResponse.json({ ok: true });
    }
  }
  return NextResponse.json({ error: "Tindakan tidak sah." }, { status: 400 });
}
