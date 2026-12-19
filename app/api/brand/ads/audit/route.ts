import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getBrandContext } from "@/lib/brand";
import { serverT } from "@/lib/i18nServer";
import { AUDIT_ACTION, AUDIT_GROUPS, AUDIT_STATUS, type AuditGroup } from "@/lib/auditLabels";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** jsonb columns can arrive as JSON text: hand the client objects. */
const parsed = (v: unknown) => {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return v; }
};

const DAY_RX = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 100;
const CSV_MAX = 10_000;
const CSV_EXT_MAX = 5_000;

/** "Tindakan" groups (lib/auditLabels.ts) as SQL on ads_write_audit. */
const GROUP_SQL: Record<Exclude<AuditGroup, "external">, string> = {
  ads: "object_type IN ('campaign', 'adgroup', 'ad', 'creative', 'spark_post')",
  assets: "object_type IN ('asset', 'identity', 'cta', 'pixel', 'audience', 'bc_member')",
  rules: "(object_type = 'rule' OR action = 'rules_mode')",
  connection: "(object_type = 'connection' OR action = 'ttam_link')",
  settings: "(object_type IN ('webhook', 'access') OR action IN ('control_toggle', 'guardrails'))",
};

/**
 * The brand's change history ("Sejarah perubahan"): every ads write, rehearsal and blocked attempt, plus the app-side
 * changes of lib/adsAudit.ts (connections, rules, webhook) — and, for GMV Max, what TikTok's change log saw made outside
 * this app. Rows are never deleted by the app (kept at least 1 year).
 *
 * GET ?platform=gmv_max|smart_plus  (rows of platform "all" — the TikTok login, the webhook — show on both)
 *     &group=ads|assets|rules|connection|settings|external  &status=ok|dry_run|blocked|error
 *     &from=YYYY-MM-DD&to=YYYY-MM-DD (Malaysia time)  &object=<campaign id>
 *     &before=<id>&ext_before=<ISO time>|<id>   next page (100 each); app=0 / ext=0 skips a source
 *     &format=csv                                the same filters as a file (up to 10,000 + 5,000 rows)
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const t = serverT(url.searchParams.get("lang"));
  const ctx = await getBrandContext({ marketer: true });
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const sp = url.searchParams;
  const platform = sp.get("platform") === "gmv_max" || sp.get("platform") === "smart_plus" ? sp.get("platform") : null;
  const object = sp.get("object") || null;
  const rawGroup = sp.get("group") ?? "";
  const group = (AUDIT_GROUPS.some(([k]) => k === rawGroup) ? rawGroup : null) as AuditGroup | null;
  const status = sp.get("status") && AUDIT_STATUS[sp.get("status")!] ? sp.get("status") : null;
  const from = DAY_RX.test(sp.get("from") ?? "") ? sp.get("from") : null;
  const to = DAY_RX.test(sp.get("to") ?? "") ? sp.get("to") : null;
  const csv = sp.get("format") === "csv";
  const before = Number(sp.get("before"));
  const extBefore = (sp.get("ext_before") ?? "").match(/^(\d{4}-\d{2}-\d{2}[ T][\d:.]+(?:[+-]\d{2}(?::?\d{2})?|Z)?)\|(\d+)$/);
  const limit = csv ? CSV_MAX : PAGE;
  // "Muat lagi": the source with no more rows is skipped (app=0 / ext=0) instead of starting it again.
  const skipApp = sp.get("app") === "0";
  const skipExt = sp.get("ext") === "0";

  const appRows = group === "external" || skipApp
    ? []
    : await db
        .prepare(
          `SELECT id::int AS id, to_char(at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at, actor_name, actor_role, platform,
                  advertiser_id, object_type, object_id, object_name, action, before, after, warnings, request_path, request_body,
                  mode, status, response_code, response_message, request_id, verified
             FROM ads_write_audit
            WHERE brand_user_id = ? AND (?::text IS NULL OR platform = ?::text OR platform = 'all') AND (?::text IS NULL OR object_id = ?::text)
              AND (NOT ?::boolean OR object_type IS DISTINCT FROM 'access')
              AND (?::text IS NULL OR status = ?::text)
              AND (?::date IS NULL OR at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
              AND (?::date IS NULL OR at < ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
              AND (?::bigint IS NULL OR id < ?::bigint)
              ${group ? `AND ${GROUP_SQL[group as Exclude<AuditGroup, "external">]}` : ""}
            ORDER BY id DESC LIMIT ${limit + 1}`
        )
        // A granted marketer sees ad actions only — not who else has access or the guardrail changes.
        .all<Record<string, any>>(ctx.brandUserId, platform, platform, object, object, !!ctx.viaMarketer, status, status, from, from, to, to,
          Number.isSafeInteger(before) && before > 0 ? before : null, Number.isSafeInteger(before) && before > 0 ? before : null);
  const appMore = appRows.length > limit;
  const rows = appRows.slice(0, limit).map((r) => ({ ...r, before: parsed(r.before), after: parsed(r.after), warnings: parsed(r.warnings),
    request_body: parsed(r.request_body), verified: parsed(r.verified) }));

  // GMV Max: changes made outside this app, from TikTok's change log (lib/adsChangelog.ts). No status — left out when one is picked.
  const wantExt = !skipExt && (platform === "gmv_max" || platform == null) && (!group || group === "external") && !status;
  const extRows = wantExt
    ? await db
        .prepare(
          `SELECT c.id::int AS id, to_char(c.at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS at, c.at::text AS at_raw, c.at_local,
                  c.advertiser_id, c.object_type, c.object_id, c.campaign_id, c.section, c.operator, c.source, c.action, c.field, c.before, c.after, c.kind,
                  (SELECT d.campaign_name FROM tiktok_gmv_campaign_daily d
                    WHERE d.brand_user_id = c.brand_user_id AND d.campaign_id = c.campaign_id ORDER BY d.stat_date DESC LIMIT 1) AS campaign_name
             FROM ads_tt_changelog c
            WHERE c.brand_user_id = ? AND NOT c.ours AND (?::text IS NULL OR c.campaign_id = ?::text)
              AND (?::date IS NULL OR c.at >= (?::date)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
              AND (?::date IS NULL OR c.at < ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
              AND (?::timestamptz IS NULL OR (c.at, c.id) < (?::timestamptz, ?::bigint))
            ORDER BY c.at DESC, c.id DESC LIMIT ${(csv ? CSV_EXT_MAX : PAGE) + 1}`
        )
        .all<Record<string, any>>(ctx.brandUserId, object, object, from, from, to, to,
          extBefore?.[1] ?? null, extBefore?.[1] ?? null, extBefore ? Number(extBefore[2]) : null)
    : [];
  const extLimit = csv ? CSV_EXT_MAX : PAGE;
  const extMore = extRows.length > extLimit;
  const external = extRows.slice(0, extLimit);

  if (csv) return csvResponse(t, rows, external, { platform, from, to });

  const lastApp = rows[rows.length - 1] as Record<string, any> | undefined;
  const lastExt = external[external.length - 1];
  return NextResponse.json(
    {
      rows,
      external: external.map(({ at_raw, ...e }) => e),
      next: {
        before: appMore && lastApp ? lastApp.id : null,
        ext_before: extMore && lastExt ? `${lastExt.at_raw}|${lastExt.id}` : null,
      },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** One CSV for the filtered history (UTF-8 with BOM so Excel reads Malay text and "→" correctly). */
function csvResponse(t: ReturnType<typeof serverT>, rows: Record<string, any>[], external: Record<string, any>[],
  f: { platform: string | null; from: string | null; to: string | null }) {
  const cell = (v: unknown) => {
    if (v == null) return "";
    const s = typeof v === "string" ? v : JSON.stringify(v);
    // Spreadsheet formula injection: a cell starting with = + - @ is shown as text.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const platformTxt = (p: string) => (p === "gmv_max" ? "GMV Max" : p === "smart_plus" ? "Smart+" : t("Semua"));
  const head = [t("Masa"), t("Sumber"), t("Platform"), t("Jenis tindakan"), t("Kod tindakan"), t("Objek"), t("ID objek"), t("Akaun iklan"),
    t("Nilai sebelum"), t("Nilai selepas"), t("Status"), t("Mod"), t("Oleh"), t("Peranan"), t("Kod respons"), t("Mesej"), "request_id"];
  const lines: string[][] = [];
  for (const r of rows)
    lines.push([r.at, t("App ini"), platformTxt(r.platform), AUDIT_ACTION[r.action] ? t(AUDIT_ACTION[r.action]) : r.action, r.action,
      r.object_name, r.object_id, r.advertiser_id, r.before, r.after, AUDIT_STATUS[r.status] ? t(AUDIT_STATUS[r.status]) : r.status,
      !r.request_path ? "—" : r.mode === "live" ? t("Sebenar") : t("Ujian"), r.actor_name, r.actor_role, r.response_code, r.response_message, r.request_id]);
  for (const e of external)
    lines.push([e.at, t("TikTok (di luar app)"), "GMV Max", e.section ?? e.field ?? e.kind, e.kind, e.campaign_name, e.campaign_id ?? e.object_id,
      e.advertiser_id, e.field ? `${e.field}: ${e.before ?? ""}` : e.before, e.field ? `${e.field}: ${e.after ?? ""}` : e.after, "", "",
      e.operator, e.source, "", "", ""]);
  lines.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0));
  const body = "﻿" + [head, ...lines].map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
  const name = `sejarah-perubahan-${f.platform ?? "semua"}-${f.from ?? "awal"}_${f.to ?? "kini"}.csv`;
  return new NextResponse(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
