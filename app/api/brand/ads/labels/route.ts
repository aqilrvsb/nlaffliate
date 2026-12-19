import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { getRealSession } from "@/lib/session";
import { serverT } from "@/lib/i18nServer";
import { getConn, smartAccounts } from "@/lib/adsSmart";
import { LABELS_MAX, LABEL_NAME_MAX, detachLabelFromRules, listLabels, ownLabelIds } from "@/lib/adsLabels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Iklan TTAM → Label (A8; key ads-labels). Labels group the brand's TTAM ad accounts; Peraturan Auto can target a label.
 * Nothing here writes to TikTok.
 *   GET                                         labels (+ bound accounts, linked rule count) and the brand's ad accounts
 *   POST { op: "create", name } · { op: "rename", id, name } · { op: "delete", id }
 *   POST { op: "set_accounts", id, advertiser_ids }      exactly these accounts on one label
 *   POST { op: "bind", label_ids, advertiser_ids }       add labels to accounts (Ikat Label)
 *   POST { op: "unbind", label_id, advertiser_id }       remove one label from one account
 * Brand logins and admins manage labels; a marketer may read them (account filter).
 */
const ok = (j: unknown) => NextResponse.json(j, { headers: { "Cache-Control": "no-store" } });

async function brandAccounts(bid: number) {
  const conn = await getConn(bid);
  if (!conn) return { connected: false, demo: false, list: [] as { advertiser_id: string; advertiser_name: string; currency: string }[] };
  return { connected: true, demo: !!conn.demo, list: await smartAccounts(bid, !!conn.demo) };
}

export async function GET() {
  const t = serverT();
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const [labels, acc] = await Promise.all([listLabels(bid), brandAccounts(bid)]);
  return ok({
    labels, connected: acc.connected, demo: acc.demo, can_edit: !ctx.viaMarketer,
    accounts: acc.list.map((a) => ({ advertiser_id: a.advertiser_id, advertiser_name: a.advertiser_name, currency: a.currency })),
  });
}

export async function POST(req: Request) {
  const t = serverT();
  const ctx = await getBrandContext();
  const me = await getRealSession();
  if (!ctx || !me || ctx.viaMarketer) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const bid = ctx.brandUserId;
  const b = await req.json().catch(() => null);
  const op = String(b?.op ?? "");
  const fail = (msg: string, status = 400, p?: Record<string, string | number>) => NextResponse.json({ error: t(msg, p) }, { status });
  const name = () => String(b?.name ?? "").trim().replace(/\s+/g, " ");
  const id = Number(b?.id);

  const ownAccounts = async (ids: unknown): Promise<string[] | null> => {
    const want = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, 200);
    const mine = new Set((await brandAccounts(bid)).list.map((a) => a.advertiser_id));
    return want.every((a) => mine.has(a)) ? want : null;
  };
  const labelExists = async (lid: number) =>
    Number.isInteger(lid) && lid > 0 && !!(await db.prepare("SELECT 1 AS x FROM ads_labels WHERE id = ? AND brand_user_id = ?").get(lid, bid));

  try {
    if (op === "create" || op === "rename") {
      const n = name();
      if (!n) return fail("Beri nama label.");
      if (n.length > LABEL_NAME_MAX) return fail("Nama label maksimum {n} aksara.", 400, { n: LABEL_NAME_MAX });
      const dup = await db
        .prepare("SELECT id FROM ads_labels WHERE brand_user_id = ? AND lower(name) = lower(?) AND id <> ?")
        .get<{ id: number }>(bid, n, op === "rename" ? id : 0);
      if (dup) return fail("Label \"{n}\" sudah wujud.", 400, { n });
      if (op === "create") {
        const c = await db.prepare("SELECT COUNT(*)::int AS n FROM ads_labels WHERE brand_user_id = ?").get<{ n: number }>(bid);
        if ((c?.n ?? 0) >= LABELS_MAX) return fail("Had {n} label dicapai — padam yang tidak digunakan dahulu.", 400, { n: LABELS_MAX });
        const row = await db
          .prepare("INSERT INTO ads_labels (brand_user_id, name, created_by, created_name) VALUES (?, ?, ?, ?) RETURNING id")
          .get<{ id: number }>(bid, n, me.id, me.name);
        return ok({ id: Number(row?.id) });
      }
      const row = await db.prepare("UPDATE ads_labels SET name = ? WHERE id = ? AND brand_user_id = ? RETURNING id").get<{ id: number }>(n, id, bid);
      return row ? ok({ id }) : fail("Label tidak dijumpai.", 404);
    }

    if (op === "delete") {
      if (!(await labelExists(id))) return fail("Label tidak dijumpai.", 404);
      const rules = await detachLabelFromRules(bid, id);
      await db.prepare("DELETE FROM ads_labels WHERE id = ? AND brand_user_id = ?").run(id, bid);
      return ok({ rules });
    }

    if (op === "set_accounts") {
      if (!(await labelExists(id))) return fail("Label tidak dijumpai.", 404);
      const advs = await ownAccounts(b?.advertiser_ids);
      if (!advs) return fail("Akaun iklan ini bukan milik brand ini.");
      await db.prepare("DELETE FROM ads_label_accounts WHERE label_id = ? AND brand_user_id = ? AND NOT (advertiser_id = ANY(?::text[]))").run(id, bid, advs);
      if (advs.length)
        await db
          .prepare(
            `INSERT INTO ads_label_accounts (label_id, brand_user_id, advertiser_id)
             SELECT ?, ?, x FROM unnest(?::text[]) AS x ON CONFLICT (label_id, advertiser_id) DO NOTHING`
          )
          .run(id, bid, advs);
      return ok({ id, accounts: advs.length });
    }

    if (op === "bind") {
      const advs = await ownAccounts(b?.advertiser_ids);
      if (!advs) return fail("Akaun iklan ini bukan milik brand ini.");
      const want = (Array.isArray(b?.label_ids) ? b.label_ids : []).map(Number);
      const labels = await ownLabelIds(bid, want);
      if (!advs.length || !labels.length) return fail("Pilih akaun iklan dan label dahulu.");
      if (labels.length !== new Set(want).size) return fail("Label tidak dijumpai.", 404);
      await db
        .prepare(
          `INSERT INTO ads_label_accounts (label_id, brand_user_id, advertiser_id)
           SELECT l, ?, a FROM unnest(?::bigint[]) AS l CROSS JOIN unnest(?::text[]) AS a
           ON CONFLICT (label_id, advertiser_id) DO NOTHING`
        )
        .run(bid, labels, advs);
      return ok({ labels: labels.length, accounts: advs.length });
    }

    if (op === "unbind") {
      const lid = Number(b?.label_id);
      if (!(await labelExists(lid))) return fail("Label tidak dijumpai.", 404);
      await db.prepare("DELETE FROM ads_label_accounts WHERE label_id = ? AND brand_user_id = ? AND advertiser_id = ?").run(lid, bid, String(b?.advertiser_id ?? ""));
      return ok({ ok: true });
    }

    return fail("Permintaan tidak sah.");
  } catch (e: any) {
    if (String(e?.code) === "23505") return fail("Label \"{n}\" sudah wujud.", 400, { n: name() });
    throw e;
  }
}
