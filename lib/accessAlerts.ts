import db from "@/lib/db";
import { notify, postWebhook } from "@/lib/adsRuleEngine";

/**
 * WP-02: tell the BRAND when TikTok access is lost (until now only admin saw it, in Kesihatan Sync).
 *
 * One incident = one open row in brand_access_alerts per brand × source × kind × subject:
 *  - token:   the connection's token is refused (codes 40102 / 40104 / 40105, or Shop 105001 / 105002 / 105005,
 *             or the Shop connection is revoked / expired). The GMV Max one also switches the brand's automatic
 *             rules off (they can't act without a token) and says so.
 *  - scope:   TikTok refused a permission (40001 / 40002, Shop 105003 / 105004). subject = the ad account when known.
 *  - account: an ad account we had dropped out of TikTok's authorised list (subject = advertiser id).
 *  - unauthorized: an ad account in the brand's Business Center that this connection may not read — usually
 *             one created / added to the BC after the brand connected (subject = advertiser id). Only the
 *             owner can grant it (Sambung semula, tick every ad account); found by lib/adsAccounts.ts bcExtras.
 * A new incident posts ONE bell item + ONE webhook line with a "Sambung semula" link; repeats only refresh the row.
 * An incident that closed and reopens within COOLDOWN_H is not announced again (flapping guard).
 * Nothing here calls TikTok, and nothing goes to WhatsApp.
 */
export type AccessSource = "gmvmax" | "shop";
export type AccessKind = "token" | "scope" | "account" | "unauthorized";

export const TOKEN_CODES = new Set([40102, 40104, 40105, 105001, 105002, 105005]);
export const SCOPE_CODES = new Set([40001, 40002, 105003, 105004]);
const COOLDOWN_H = 6;
const SITE = "https://www.nlaffliatearmy.com";
const LINK = "/brand?tab=sambungan#akses";

/** Switch every enabled automatic rule of the brand off, marked so the rules page can say why. */
export async function rulesOff(bid: number, reason: "access_lost" | "disconnect"): Promise<number> {
  const rows = await db
    .prepare(
      `UPDATE ads_rules SET enabled = false, next_run_at = NULL, runner_until = NULL,
              auto_off_reason = ?, auto_off_at = now(), updated_at = now()
        WHERE brand_user_id = ? AND enabled RETURNING id`
    )
    .all<{ id: number }>(reason, bid);
  return rows.length;
}

function message(source: AccessSource, kind: AccessKind, name: string | null, rules: number) {
  if (kind === "token" && source === "gmvmax")
    return rules > 0
      ? { title: "Sambungan iklan TikTok terputus — sambung semula",
          body: rules === 1
            ? "TikTok menolak token akses. Data iklan tidak dikemas kini sehingga anda sambung semula. 1 peraturan automatik telah dimatikan — hidupkan semula selepas sambung semula."
            : "TikTok menolak token akses. Data iklan tidak dikemas kini sehingga anda sambung semula. {n} peraturan automatik telah dimatikan — hidupkan semula selepas sambung semula.",
          hook: `Sambungan iklan TikTok terputus (token ditolak). ${rules} peraturan automatik dimatikan.` }
      : { title: "Sambungan iklan TikTok terputus — sambung semula",
          body: "TikTok menolak token akses. Data iklan tidak dikemas kini dan tindakan iklan tidak dapat dihantar sehingga anda sambung semula.",
          hook: "Sambungan iklan TikTok terputus (token ditolak)." };
  if (kind === "token")
    return { title: "Sambungan TikTok Shop terputus — sambung semula",
      body: "TikTok Shop menolak token akses. Data kedai tidak dikemas kini sehingga anda sambung semula.",
      hook: "Sambungan TikTok Shop terputus (token ditolak / ditarik balik)." };
  if (kind === "scope" && source === "shop")
    return { title: "TikTok Shop menolak kebenaran",
      body: "Sambung semula TikTok Shop dan benarkan semua kebenaran yang diminta.",
      hook: "TikTok Shop menolak kebenaran." };
  if (kind === "scope")
    return name
      ? { title: "TikTok menolak kebenaran untuk akaun {a}",
          body: "Semak akses akaun ini dalam Business Center, atau sambung semula dan benarkan semua kebenaran.",
          hook: `TikTok menolak kebenaran untuk akaun iklan ${name}.` }
      : { title: "TikTok menolak kebenaran akaun iklan",
          body: "Semak akses dalam Business Center, atau sambung semula dan benarkan semua kebenaran.",
          hook: "TikTok menolak kebenaran akaun iklan." };
  if (kind === "unauthorized")
    return { title: "Akaun iklan baru belum dibenarkan: {a}",
      body: "Akaun ini ada dalam Business Center anda tetapi belum dibenarkan untuk NL Affiliate, jadi belanja iklannya belum masuk laporan. Tekan Sambung semula dan tanda SEMUA akaun iklan — selepas itu akaun ini dipadankan dan datanya ditarik sendiri.",
      hook: `Akaun iklan baru belum dibenarkan: ${name ?? "—"}.` };
  return { title: "Akses akaun iklan hilang: {a}",
    body: "Akaun ini tiada lagi dalam senarai TikTok untuk sambungan anda — mungkin dibuang dari Business Center atau kebenaran ditarik. Data lama dikekalkan; sambung semula atau minta akses semula.",
    hook: `Akses akaun iklan hilang: ${name ?? "—"}.` };
}

/**
 * Record a lost-access incident; announce it once (bell + webhook). Best-effort: never throws.
 * Returns true when a new incident was announced.
 */
export async function accessLost(
  bid: number, source: AccessSource, kind: AccessKind,
  o: { subject?: string; name?: string | null; code?: number | null; detail?: string | null } = {}
): Promise<boolean> {
  try {
    const subject = o.subject ?? "";
    const named = o.name ?? (subject && source === "gmvmax"
      ? (await db.prepare("SELECT advertiser_name FROM tiktok_ads_links WHERE brand_user_id = ? AND advertiser_id = ? LIMIT 1")
          .get<{ advertiser_name: string | null }>(bid, subject).catch(() => null))?.advertiser_name ?? null
      : null);
    const row = await db
      .prepare(
        `INSERT INTO brand_access_alerts (brand_user_id, source, kind, subject, subject_name, code, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (brand_user_id, source, kind, subject) WHERE resolved_at IS NULL
         DO UPDATE SET last_seen_at = now(), code = COALESCE(EXCLUDED.code, brand_access_alerts.code),
                       detail = COALESCE(EXCLUDED.detail, brand_access_alerts.detail)
         RETURNING id, (xmax = 0) AS inserted`
      )
      .get<{ id: number; inserted: boolean }>(bid, source, kind, subject, named, o.code ?? null, (o.detail ?? "").slice(0, 300) || null);
    if (!row?.inserted) return false;
    const recent = await db
      .prepare(
        `SELECT 1 AS x FROM brand_access_alerts
          WHERE brand_user_id = ? AND source = ? AND kind = ? AND subject = ? AND id <> ?
            AND notified_at > now() - make_interval(hours => ?) LIMIT 1`
      )
      .get<{ x: number }>(bid, source, kind, subject, row.id, COOLDOWN_H);
    if (recent) return false;
    const rules = kind === "token" && source === "gmvmax" ? await rulesOff(bid, "access_lost").catch(() => 0) : 0;
    const name = subject ? (named && named !== subject ? `${named} (${subject})` : subject) : null;
    const m = message(source, kind, name, rules);
    await db.prepare("UPDATE brand_access_alerts SET notified_at = now(), rules_off = ? WHERE id = ?").run(rules, row.id);
    await notify(bid, { kind: "access_lost", title: m.title, body: m.body, params: { a: name ?? "", n: rules }, link: LINK });
    await postWebhook(bid, `⚠ ${m.hook} Sambung semula: ${SITE}${LINK}`).catch(() => null);
    return true;
  } catch {
    return false;
  }
}

/** Several ad accounts dropped out at once → one announcement for all of them. */
export async function accountsLost(bid: number, accounts: { id: string; name: string | null }[]): Promise<number> {
  const fresh: { id: string; name: string | null }[] = [];
  for (const a of accounts) {
    try {
      const row = await db
        .prepare(
          `INSERT INTO brand_access_alerts (brand_user_id, source, kind, subject, subject_name)
           VALUES (?, 'gmvmax', 'account', ?, ?)
           ON CONFLICT (brand_user_id, source, kind, subject) WHERE resolved_at IS NULL
           DO UPDATE SET last_seen_at = now()
           RETURNING id, (xmax = 0) AS inserted`
        )
        .get<{ id: number; inserted: boolean }>(bid, a.id, a.name);
      if (!row?.inserted) continue;
      const recent = await db
        .prepare(
          `SELECT 1 AS x FROM brand_access_alerts WHERE brand_user_id = ? AND source = 'gmvmax' AND kind = 'account'
              AND subject = ? AND id <> ? AND notified_at > now() - make_interval(hours => ?) LIMIT 1`
        )
        .get<{ x: number }>(bid, a.id, row.id, COOLDOWN_H);
      if (recent) continue;
      await db.prepare("UPDATE brand_access_alerts SET notified_at = now() WHERE id = ?").run(row.id);
      fresh.push(a);
    } catch {
      /* best-effort */
    }
  }
  if (!fresh.length) return 0;
  const label = (a: { id: string; name: string | null }) => (a.name && a.name !== a.id ? `${a.name} (${a.id})` : a.id);
  try {
    if (fresh.length === 1) {
      const m = message("gmvmax", "account", label(fresh[0]), 0);
      await notify(bid, { kind: "access_lost", title: m.title, body: m.body, params: { a: label(fresh[0]) }, link: LINK });
      await postWebhook(bid, `⚠ ${m.hook} Sambung semula: ${SITE}${LINK}`).catch(() => null);
    } else {
      const list = fresh.map(label).join(", ");
      await notify(bid, {
        kind: "access_lost", title: "Akses {n} akaun iklan hilang",
        body: "{list}. Akaun ini tiada lagi dalam senarai TikTok untuk sambungan anda. Data lama dikekalkan; sambung semula atau minta akses semula.",
        params: { n: fresh.length, list }, link: LINK,
      });
      await postWebhook(bid, `⚠ Akses ${fresh.length} akaun iklan hilang: ${list}. Sambung semula: ${SITE}${LINK}`).catch(() => null);
    }
  } catch {
    /* best-effort */
  }
  return fresh.length;
}

/**
 * Business Center ad accounts this connection may not read (lib/adsAccounts.ts bcExtras): open + announce each
 * once; after a COMPLETE scan, close the ones no longer refused (now authorised, or gone from the BC). Best-effort.
 */
export async function unauthorizedAccounts(bid: number, refused: { id: string; name: string | null }[], complete: boolean): Promise<void> {
  for (const a of refused.slice(0, 20)) await accessLost(bid, "gmvmax", "unauthorized", { subject: a.id, name: a.name });
  if (!complete) return;
  try {
    await db
      .prepare(
        `UPDATE brand_access_alerts SET resolved_at = now()
          WHERE resolved_at IS NULL AND brand_user_id = ? AND source = 'gmvmax' AND kind = 'unauthorized'
            AND NOT (subject = ANY(?::text[]))`
      )
      .run(bid, refused.map((a) => a.id));
  } catch {
    /* best-effort */
  }
}

/** Close open incidents (a sync that worked, a reconnect, an account that came back). Best-effort. */
export async function accessRestored(bid: number, source: AccessSource, kinds: AccessKind[], subjects?: string[]): Promise<void> {
  try {
    if (subjects && !subjects.length) return;
    await db
      .prepare(
        `UPDATE brand_access_alerts SET resolved_at = now()
          WHERE resolved_at IS NULL AND brand_user_id = ? AND source = ? AND kind = ANY(?::text[])
            ${subjects ? "AND subject = ANY(?::text[])" : ""}`
      )
      .run(...([bid, source, kinds, ...(subjects ? [subjects] : [])] as unknown[]));
  } catch {
    /* best-effort */
  }
}

/** The Sambungan banner: open incidents, newest first. */
export async function openAccessAlerts(bid: number) {
  return db
    .prepare(
      `SELECT id, source, kind, subject, subject_name, code, rules_off,
              to_char(opened_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS opened_at
         FROM brand_access_alerts WHERE brand_user_id = ? AND resolved_at IS NULL ORDER BY opened_at DESC LIMIT 20`
    )
    .all<{ id: number; source: AccessSource; kind: AccessKind; subject: string; subject_name: string | null; code: number | null; rules_off: number; opened_at: string }>(bid);
}
