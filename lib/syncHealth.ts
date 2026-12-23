import db from "@/lib/db";

/**
 * Sync health (admin → Semakan Data → Kesihatan Sync, and the brand freshness tag).
 *
 * Every GMV Max / Seller Center sync run records its outcome per brand × source × job in
 * sync_health; each failure is also logged (sync_failures, 30 days) with its kind
 * (token / scope / rate / other) and TikTok's code when there is one, never a secret.
 *
 * Alerts (sync_alerts, one open per brand × source × job × kind, kept 30 days):
 *  - fails: 3 failed runs in a row;
 *  - stale: no successful full sync for 30 min, or no successful LIVE pull for 15 min while the
 *    brand has a LIVE on air;
 *  - token: the connection needs a reconnect (revoked / expired / refused token).
 * A successful run closes that job's fails + stale alerts (and the source's token alert).
 */
export type HealthSource = "gmvmax" | "shop";
/** week / deep / recent: passes inside a full run that are due again until they finish (leak guard). */
export type HealthJob = "full" | "live" | "history" | "repair" | "recon" | "week" | "deep" | "recent" | "gap" | "cre_backlog" | "cinfo";
export type FailKind = "token" | "scope" | "rate" | "other";

export const FAILS_TO_ALERT = 3;
export const STALE_FULL_MIN = 30;
/** 15 (was 10): an unwatched brand's LIVE ads pull runs every ~6 min (lib/livePull liveGaps). */
export const STALE_LIVE_MIN = 15;

const TOKEN_CODES = new Set([40102, 40104, 40105, 105001, 105002, 105005]);
const SCOPE_CODES = new Set([40001, 40002, 105003, 105004]);
const RATE_CODES = new Set([40100, 36009004]);

const RE_TOKEN =
  /access[_ ]?token|refresh[_ ]?token|token (is |has )?(invalid|expired|revoked|ditolak)|tiada token|sambung semula|ditarik balik|reauth/i;
const RE_SCOPE = /\bscope|permission|not authori[sz]ed|unauthori[sz]ed|forbidden|no auth/i;
const RE_RATE = /hadkan permintaan|too (many|frequent)|rate.?limit/i;
const RE_TIMEOUT = /masa tamat|time ?out|sebahagian sahaja/i;

const kindOf = (msg: string, code?: number): FailKind => {
  if ((code && TOKEN_CODES.has(code)) || RE_TOKEN.test(msg)) return "token";
  if ((code && SCOPE_CODES.has(code)) || RE_SCOPE.test(msg)) return "scope";
  if ((code && RATE_CODES.has(code)) || RE_RATE.test(msg)) return "rate";
  return "other";
};
const RANK: Record<FailKind, number> = { token: 0, scope: 1, rate: 2, other: 3 };

/** Strip anything that could be a credential before a message is stored. */
export function scrub(msg: string): string {
  return msg
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/bearer\s+\S+/gi, "Bearer ***")
    .replace(/(access_token|refresh_token|app_secret|secret|sign|auth_code)\s*[=:]\s*\S+/gi, "$1=***")
    .replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, "***")
    .slice(0, 300);
}

/** The worst kind among the run's error parts, and its TikTok code when known. */
export function classify(error: string, codes: number[] = []): { kind: FailKind; code: string | null } {
  const parts = error.split(" · ").map((s) => s.trim()).filter(Boolean);
  let kind: FailKind = "other";
  let best = 9;
  for (const p of parts.length ? parts : [error]) {
    const k = kindOf(p);
    if (RANK[k] < best) { best = RANK[k]; kind = k; }
  }
  for (const c of codes) {
    const k = kindOf("", c);
    if (k !== "other" && RANK[k] < best) { best = RANK[k]; kind = k; }
  }
  const code = codes.find((c) => kindOf("", c) === kind) ?? codes[0]
    ?? Number(/(?:kod|code)\s*[:=]?\s*(\d{4,9})/i.exec(error)?.[1] ?? NaN);
  return { kind, code: Number.isFinite(code) ? String(code) : null };
}

/**
 * Record one run. ok = the sync's own verdict. History and repair runs that only stopped for the
 * shared rate budget or the time budget are not failures (they resume next slot): recorded as
 * ok + partial. Never throws.
 */
export async function recordSync(
  bid: number, source: HealthSource, job: HealthJob,
  r: {
    ok: boolean; error?: string | null; codes?: number[];
    /** A row that proves nothing about the token (a DB-only step, or a note): it never resolves an alert or an access
     *  incident, and never opens one. */
    noResolve?: boolean;
  }
): Promise<void> {
  try {
    const err = (r.error ?? "").trim();
    const parts = err ? err.split(" · ").map((s) => s.trim()).filter(Boolean) : [];
    let ok = r.ok;
    if (!ok && (job === "history" || job === "repair") && parts.length
        && parts.every((p) => RE_RATE.test(p) || RE_TIMEOUT.test(p))) ok = true;
    const partial = ok && parts.length > 0;
    const c = err ? classify(err, r.codes) : null;
    const msg = err ? scrub(err) : null;
    const row = await db
      .prepare(
        `INSERT INTO sync_health AS h (brand_user_id, source, job, last_run_at, last_ok_at, last_fail_at, consec_fails,
                                       partial, last_kind, last_code, last_error)
         VALUES (?, ?, ?, now(), CASE WHEN ? THEN now() END, CASE WHEN ? THEN NULL ELSE now() END,
                 CASE WHEN ? THEN 0 ELSE 1 END, ?, ?, ?, ?)
         ON CONFLICT (brand_user_id, source, job) DO UPDATE SET
           last_run_at = now(),
           last_ok_at = COALESCE(EXCLUDED.last_ok_at, h.last_ok_at),
           last_fail_at = COALESCE(EXCLUDED.last_fail_at, h.last_fail_at),
           consec_fails = CASE WHEN EXCLUDED.consec_fails = 0 THEN 0 ELSE h.consec_fails + 1 END,
           partial = EXCLUDED.partial,
           last_kind = COALESCE(EXCLUDED.last_kind, h.last_kind),
           last_code = CASE WHEN EXCLUDED.last_error IS NULL THEN h.last_code ELSE EXCLUDED.last_code END,
           last_error = COALESCE(EXCLUDED.last_error, h.last_error)
         RETURNING consec_fails`
      )
      .get<{ consec_fails: number }>(bid, source, job, ok, ok, ok, partial, c?.kind ?? null, c?.code ?? null, msg);
    // WP-02: tell the brand (bell + webhook) when TikTok refuses the token or a permission — by TikTok's code
    // only, never by guessing from the text. A run that worked closes the connection-level incident.
    const codes = r.codes ?? [];
    const tokenCode = codes.find((x) => TOKEN_CODES.has(x));
    const scopeCode = codes.find((x) => SCOPE_CODES.has(x));
    if (r.noResolve) {
      /* a note, not proof of anything about the token */
    } else if (!ok && (tokenCode || scopeCode)) {
      const { accessLost } = await import("@/lib/accessAlerts");
      await accessLost(bid, source, tokenCode ? "token" : "scope", { code: tokenCode ?? scopeCode, detail: msg });
    } else if (ok && !tokenCode && !scopeCode) {
      const { accessRestored } = await import("@/lib/accessAlerts");
      await accessRestored(bid, source, ["token", "scope"], [""]);
    }
    if (!ok) {
      await db
        .prepare("INSERT INTO sync_failures (brand_user_id, source, job, kind, code, message) VALUES (?, ?, ?, ?, ?, ?)")
        .run(bid, source, job, c?.kind ?? "other", c?.code ?? null, msg);
      if ((row?.consec_fails ?? 0) >= FAILS_TO_ALERT)
        await openAlert(bid, source, job, "fails", `${row?.consec_fails} kali gagal berturut-turut (${c?.kind ?? "other"}): ${msg ?? ""}`);
    } else if (!r.noResolve) {
      await db
        .prepare(
          `UPDATE sync_alerts SET resolved_at = now()
            WHERE resolved_at IS NULL AND brand_user_id = ? AND source = ?
              AND ((job = ? AND kind IN ('fails', 'stale')) OR kind = 'token')`
        )
        .run(bid, source, job);
    }
  } catch {
    /* health is best-effort: never break a sync */
  }
}

async function openAlert(bid: number, source: HealthSource, job: HealthJob, kind: "fails" | "stale" | "token", detail: string) {
  await db
    .prepare(
      `INSERT INTO sync_alerts (brand_user_id, source, job, kind, detail) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (brand_user_id, source, job, kind) WHERE resolved_at IS NULL
       DO UPDATE SET last_seen_at = now(), detail = EXCLUDED.detail`
    )
    .run(bid, source, job, kind, detail.slice(0, 300));
}

async function closeAlert(bid: number, source: HealthSource, job: HealthJob, kind: "fails" | "stale" | "token") {
  await db
    .prepare(
      `UPDATE sync_alerts SET resolved_at = now()
        WHERE resolved_at IS NULL AND brand_user_id = ? AND source = ? AND job = ? AND kind = ?`
    )
    .run(bid, source, job, kind);
}

const myt = (iso: string | null) =>
  iso ? new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ") : "-";

/**
 * Stale / token checks. "full" (every 10 min): connections needing a reconnect, and full syncs
 * with no success for 30 min. "live" (every 2 min): brands on air with no successful LIVE pull
 * (or full sync) for STALE_LIVE_MIN (15) min — by any caller: syncBrand / syncShop record it, page pulls included; brands no longer on air get their LIVE alert closed.
 */
export async function evaluateAlerts(scope: "full" | "live", onAir: number[] = []): Promise<void> {
  try {
    if (scope === "full") {
      const conns = await db
        .prepare(
          `SELECT 'gmvmax' AS source, c.brand_user_id AS bid,
                  CASE WHEN c.access_token_enc IS NULL THEN 'Tiada token GMV Max — perlu sambung semula' END AS token_issue,
                  COALESCE(h.last_ok_at, c.connected_at)::text AS last_ok,
                  (c.access_token_enc IS NULL AND c.disconnected_at IS NOT NULL) AS paused
             FROM tiktok_ads_connections c
             LEFT JOIN sync_health h ON h.brand_user_id = c.brand_user_id AND h.source = 'gmvmax' AND h.job = 'full'
            WHERE NOT c.demo
           UNION ALL
           SELECT 'shop', c.brand_user_id,
                  CASE WHEN c.revoked_at IS NOT NULL THEN 'Kebenaran TikTok Shop ditarik balik'
                       WHEN c.access_token_enc IS NULL THEN 'Tiada token TikTok Shop'
                       WHEN c.refresh_expires_at IS NOT NULL AND c.refresh_expires_at < now() THEN 'Token TikTok Shop tamat'
                       WHEN c.reauth_reason IS NOT NULL THEN 'Perlu sambung semula TikTok Shop' END,
                  COALESCE(h.last_ok_at, c.connected_at)::text,
                  false
             FROM tiktok_shop_connections c
             LEFT JOIN sync_health h ON h.brand_user_id = c.brand_user_id AND h.source = 'shop' AND h.job = 'full'
            WHERE NOT c.demo`
        )
        .all<{ source: HealthSource; bid: number; token_issue: string | null; last_ok: string | null; paused: boolean }>();
      for (const c of conns) {
        const bid = Number(c.bid);
        // "Putuskan" that kept the data: paused on purpose — no token / stale alarm until it reconnects.
        if (c.paused) {
          await closeAlert(bid, c.source, "full", "token");
          await closeAlert(bid, c.source, "full", "stale");
          continue;
        }
        if (c.token_issue) {
          await openAlert(bid, c.source, "full", "token", c.token_issue);
          // WP-02: a revoked / expired / missing token is a brand incident too (announced once).
          const { accessLost } = await import("@/lib/accessAlerts");
          await accessLost(bid, c.source, "token", { detail: c.token_issue });
        }
        else await closeAlert(bid, c.source, "full", "token");
        const age = c.last_ok ? (Date.now() - new Date(c.last_ok).getTime()) / 60_000 : Infinity;
        // A connection waiting for a reconnect is the token alert, not a second "stale" one.
        if (!c.token_issue && age > STALE_FULL_MIN)
          await openAlert(bid, c.source, "full", "stale", `Tiada segerak berjaya sejak ${myt(c.last_ok)} MYT`);
        else await closeAlert(bid, c.source, "full", "stale");
      }
      return;
    }
    // LIVE: last success of the LIVE pull or the full sync, per source, for brands on air.
    const rows = onAir.length
      ? await db
          .prepare(
            `SELECT x.bid, x.source, GREATEST(l.last_ok_at, f.last_ok_at)::text AS last_ok
               FROM (SELECT b AS bid, s AS source FROM unnest(?::bigint[]) b CROSS JOIN unnest(ARRAY['gmvmax', 'shop']) s) x
               LEFT JOIN sync_health l ON l.brand_user_id = x.bid AND l.source = x.source AND l.job = 'live'
               LEFT JOIN sync_health f ON f.brand_user_id = x.bid AND f.source = x.source AND f.job = 'full'
              WHERE EXISTS (SELECT 1 FROM tiktok_ads_connections c WHERE x.source = 'gmvmax' AND c.brand_user_id = x.bid AND NOT c.demo AND c.access_token_enc IS NOT NULL)
                 OR EXISTS (SELECT 1 FROM tiktok_shop_connections c WHERE x.source = 'shop' AND c.brand_user_id = x.bid AND NOT c.demo AND c.revoked_at IS NULL AND c.access_token_enc IS NOT NULL)`
          )
          .all<{ bid: number; source: HealthSource; last_ok: string | null }>(onAir)
      : [];
    for (const r of rows) {
      const age = r.last_ok ? (Date.now() - new Date(r.last_ok).getTime()) / 60_000 : Infinity;
      if (age > STALE_LIVE_MIN)
        await openAlert(Number(r.bid), r.source, "live", "stale", `LIVE sedang berjalan tetapi tiada tarikan berjaya sejak ${myt(r.last_ok)} MYT`);
      else await closeAlert(Number(r.bid), r.source, "live", "stale");
    }
    // Off air: nothing to be late for.
    await db
      .prepare(
        `UPDATE sync_alerts SET resolved_at = now()
          WHERE resolved_at IS NULL AND job = 'live' AND kind = 'stale' AND NOT (brand_user_id = ANY(?::bigint[]))`
      )
      .run(onAir);
  } catch {
    /* best-effort */
  }
}

/** 30-day retention. */
export async function pruneHealth(): Promise<void> {
  await db.prepare("DELETE FROM sync_failures WHERE at < now() - interval '30 days'").run().catch(() => null);
  await db
    .prepare("DELETE FROM sync_alerts WHERE resolved_at IS NOT NULL AND resolved_at < now() - interval '30 days'")
    .run()
    .catch(() => null);
}

/** Open alerts (admin badge): sync alerts + TikTok API limit alerts (lib/apiUsage.ts). */
export async function openAlertCount(): Promise<number> {
  const r = await db
    .prepare("SELECT ((SELECT COUNT(*) FROM sync_alerts WHERE resolved_at IS NULL) + (SELECT COUNT(*) FROM tt_limit_alerts WHERE resolved_at IS NULL))::int AS n")
    .get<{ n: number }>()
    .catch(() => null);
  return r?.n ?? 0;
}
