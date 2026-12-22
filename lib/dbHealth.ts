import db from "@/lib/db";

/**
 * Database back-pressure (22 Dec 2026). Once a minute the cron dispatcher (app/api/cron/tiktok-sync:
 * the full sync on even minutes, the LIVE pass on odd ones) takes one reading of the database and sets
 * a level that the background lanes obey. Brand pages and the WhatsApp report slots never give way.
 *
 *  amber — CPU ≥ 60% for 2 readings, or ≥ 6 active queries, or the oldest active query ≥ 10 s:
 *          the 90-day back-fills and the night repair jobs wait.
 *  red   — CPU ≥ 80%, or ≥ 8 active, or ≥ 2 query timeouts in 5 min, or < 200 MB free memory:
 *          the full sync runs light (today / yesterday only: no products + creatives pass, no week
 *          re-pull, no 3-day shop window); the history lane and the spend check skip.
 *  black — CPU ≥ 95%, or ≥ 5 timeouts in 5 min: the LIVE pass runs every other turn and the full sync skips.
 *
 * A level steps up at once and down after 2 healthy readings. Each change is an incident
 * (admin → Semakan Data → Kesihatan sistem); so is a gap with no reading.
 *
 * One slow statement never moves the level (22 Dec 2026: eight timeouts of a single page query from one caller
 * took the sync lanes to black). A statement that runs into a timeout is itself the old, CPU-heavy active query,
 * so its timeouts and its age count only with breadth behind them: timeouts from ≥ 2 different statements
 * (lib/db.ts tags each one), ≥ 3 active queries, or CPU ≥ 60% for 2 readings. Without that, repeated timeouts
 * of one statement raise a "Query perlahan" incident naming it, and the lanes carry on. Page reads never give
 * way, and one slow page cannot make the syncs give way.
 *
 * Signals: Supabase's privileged metrics endpoint (CPU, iowait, free memory), pg_stat_activity, and
 * the query timeouts lib/db.ts records (db_timeouts).
 */
export type Level = "green" | "amber" | "red" | "black";
export const LEVELS: Level[] = ["green", "amber", "red", "black"];
export const rank = (l: Level) => LEVELS.indexOf(l);
export const atLeast = (l: Level, min: Level) => rank(l) >= rank(min);

/** Every threshold in one place. */
export const HEALTH = {
  AMBER_CPU: 60, AMBER_CPU_READINGS: 2, AMBER_ACTIVE: 6, AMBER_OLDEST_S: 10,
  RED_CPU: 80, RED_ACTIVE: 8, RED_TIMEOUTS_5M: 2, RED_FREE_MB: 200,
  BLACK_CPU: 95, BLACK_TIMEOUTS_5M: 5,
  /** Timeouts / an old query count toward the level only with breadth: this many different statements timing out, */
  TIMEOUT_STMTS: 2,
  /** or this many active queries (or the CPU hot streak). */
  BROAD_ACTIVE: 3,
  /** One "Query perlahan" incident per statement per this many minutes. */
  SLOW_DEDUPE_MIN: 30,
  /** Healthy readings before a level steps down. */
  STEP_DOWN_READINGS: 2,
  /** One reading per this many seconds at most (two crons a minute share it). */
  SAMPLE_S: 50,
  /** No reading for this long = a monitoring gap (incident). */
  GAP_MIN: 5,
  /** Readings / timeouts kept. */
  KEEP_READINGS_DAYS: 3,
  KEEP_INCIDENTS_DAYS: 30,
} as const;

export const LEVEL_LABEL: Record<Level, string> = { green: "Hijau", amber: "Amber", red: "Merah", black: "Hitam" };

export type Reading = {
  at: string; level: Level; raw: Level;
  cpu: number | null; iowait: number | null; mem_free_mb: number | null;
  active: number; oldest_s: number; timeouts_5m: number; metrics_ok: boolean;
  /** Different statements among the timeouts (lib/db.ts statementTag), and the one with the most. */
  timeout_stmts_5m: number; timeout_top: string | null;
  why: string[];
};

type Counters = { busy: number; all: number; iow: number; t: number };
type StateRow = {
  level: Level; raw_prev: Level | null; ok_streak: number; hot_streak: number;
  counters: Counters | null; at: Date | null; fresh: boolean; last_cpu: number | null;
};

let cache: { at: number; level: Level } | null = null;

/** The current level (one DB read per 20 s per instance). Unknown → green: back-pressure only ever holds work back. */
export async function currentLevel(): Promise<Level> {
  if (cache && Date.now() - cache.at < 20_000) return cache.level;
  const r = await db.prepare("SELECT level FROM db_health_state WHERE id = 1").get<{ level: Level }>().catch(() => null);
  const level = r && LEVELS.includes(r.level) ? r.level : cache?.level ?? "green";
  cache = { at: Date.now(), level };
  return level;
}

/** Supabase privileged metrics: CPU counters of the database machine and its free memory. */
async function machineMetrics(): Promise<{ c: Counters; memFreeMb: number } | null> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const base = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  if (!key || !base) return null;
  try {
    const res = await fetch(`${base}/customer/v1/privileged/metrics`, {
      headers: { Authorization: "Basic " + Buffer.from(`service_role:${key}`).toString("base64") },
      cache: "no-store", signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const txt = await res.text();
    let busy = 0, all = 0, iow = 0, mem = NaN;
    for (const l of txt.split("\n")) {
      const m = /^node_cpu_seconds_total\{.*service_type="db".*mode="(\w+)"\} ([\d.e+]+)/.exec(l);
      if (m) {
        const v = Number(m[2]);
        all += v;
        if (m[1] !== "idle") busy += v;
        if (m[1] === "iowait") iow += v;
      } else if (Number.isNaN(mem) && l.startsWith("node_memory_MemAvailable_bytes")) {
        mem = Number(l.trim().split(" ").pop());
      }
    }
    if (!all) return null;
    return { c: { busy, all, iow, t: Date.now() }, memFreeMb: Number.isFinite(mem) ? Math.round(mem / 1048576) : NaN };
  } catch {
    return null;
  }
}

const wall = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(11, 16);

export async function addIncident(kind: string, title: string, opts: { level?: Level | null; detail?: string | null; data?: unknown } = {}) {
  await db
    .prepare("INSERT INTO system_incidents (kind, level, title, detail, data) VALUES (?, ?, ?, ?, ?::text::jsonb)")
    .run(kind, opts.level ?? null, title.slice(0, 200), opts.detail ? opts.detail.slice(0, 600) : null, JSON.stringify(opts.data ?? null))
    .catch(() => null);
}

/** The level one reading alone points to (exported for tests). */
export function rawLevel(
  r: Omit<Reading, "level" | "raw" | "why" | "at">, hot: number
): { raw: Level; why: string[]; slow: string | null } {
  const H = HEALTH;
  const why: string[] = [];
  const cpu = r.cpu ?? 0;
  // Breadth: more going on than the one slow statement (see the header).
  const broad = (r.timeout_stmts_5m ?? 0) >= H.TIMEOUT_STMTS || r.active >= H.BROAD_ACTIVE || hot >= H.AMBER_CPU_READINGS;
  const timeouts = broad ? r.timeouts_5m : 0;
  const slow = !broad && r.timeouts_5m >= H.RED_TIMEOUTS_5M ? r.timeout_top || "?" : null;
  if (cpu >= H.BLACK_CPU) why.push(`CPU ${cpu}% ≥ ${H.BLACK_CPU}%`);
  if (timeouts >= H.BLACK_TIMEOUTS_5M) why.push(`${timeouts} query timeout dalam 5 minit (${r.timeout_stmts_5m} statement)`);
  if (why.length) return { raw: "black", why, slow };
  if (cpu >= H.RED_CPU) why.push(`CPU ${cpu}% ≥ ${H.RED_CPU}%`);
  if (r.active >= H.RED_ACTIVE) why.push(`${r.active} query aktif ≥ ${H.RED_ACTIVE}`);
  if (timeouts >= H.RED_TIMEOUTS_5M) why.push(`${timeouts} query timeout dalam 5 minit (${r.timeout_stmts_5m} statement)`);
  if (r.mem_free_mb != null && r.mem_free_mb < H.RED_FREE_MB) why.push(`memori bebas ${r.mem_free_mb} MB < ${H.RED_FREE_MB} MB`);
  if (why.length) return { raw: "red", why, slow };
  if (hot >= H.AMBER_CPU_READINGS) why.push(`CPU ≥ ${H.AMBER_CPU}% untuk ${hot} bacaan`);
  if (r.active >= H.AMBER_ACTIVE) why.push(`${r.active} query aktif ≥ ${H.AMBER_ACTIVE}`);
  if (r.oldest_s >= H.AMBER_OLDEST_S && r.active >= H.BROAD_ACTIVE) why.push(`query paling lama ${r.oldest_s} s ≥ ${H.AMBER_OLDEST_S} s`);
  return { raw: why.length ? "amber" : "green", why, slow };
}

/**
 * Take this minute's reading if nobody has (claimed in db_health_state) and return the level.
 * Never throws: a failed reading keeps the last level.
 */
export async function sampleDbHealth(): Promise<Level> {
  try {
    const st = await db
      .prepare(
        `WITH prev AS (SELECT at FROM db_health_state WHERE id = 1)
         UPDATE db_health_state SET claimed_at = now()
          WHERE id = 1 AND (claimed_at IS NULL OR claimed_at < now() - make_interval(secs => ?))
         RETURNING level, raw_prev, ok_streak, hot_streak, counters, (SELECT at FROM prev) AS at, true AS fresh,
                   (reading->>'cpu_used')::float8 AS last_cpu`
      )
      .get<StateRow>(HEALTH.SAMPLE_S);
    if (!st) return currentLevel();
    const H = HEALTH;
    const m = await machineMetrics();
    const act = await db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE state = 'active')::int AS active,
                COALESCE(MAX(EXTRACT(EPOCH FROM clock_timestamp() - query_start)) FILTER (WHERE state = 'active'), 0)::int AS oldest_s,
                (SELECT COALESCE(SUM(n), 0)::int FROM db_timeouts WHERE at > now() - interval '5 minutes') AS timeouts_5m,
                (SELECT COUNT(DISTINCT label)::int FROM db_timeouts WHERE at > now() - interval '5 minutes') AS timeout_stmts_5m,
                (SELECT label FROM db_timeouts WHERE at > now() - interval '5 minutes'
                  GROUP BY label ORDER BY SUM(n) DESC, label LIMIT 1) AS timeout_top
           FROM pg_stat_activity
          WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()`
      )
      .get<{ active: number; oldest_s: number; timeouts_5m: number; timeout_stmts_5m: number; timeout_top: string | null }>();
    const prev = st.counters;
    let cpu: number | null = null, iowait: number | null = null;
    if (m && prev && m.c.t - prev.t < 5 * 60_000 && m.c.all > prev.all) {
      const d = m.c.all - prev.all;
      cpu = Math.round((1000 * (m.c.busy - prev.busy)) / d) / 10;
      iowait = Math.round((1000 * (m.c.iow - prev.iow)) / d) / 10;
    }
    // Supabase refreshes the CPU counters every ~61 s, not on our minute: now and then two readings in a row see
    // the same counters. Such a reading has no new CPU figure — the level uses the last measured one, and it
    // neither extends nor resets the hot streak, nor counts as a healthy reading for stepping down.
    const stale = cpu == null && !!m && !!prev && m.c.all === prev.all && st.last_cpu != null;
    const cpuUsed = stale ? st.last_cpu : cpu;
    const base = {
      cpu, iowait, mem_free_mb: m && Number.isFinite(m.memFreeMb) ? m.memFreeMb : null,
      active: Number(act?.active ?? 0), oldest_s: Number(act?.oldest_s ?? 0), timeouts_5m: Number(act?.timeouts_5m ?? 0),
      timeout_stmts_5m: Number(act?.timeout_stmts_5m ?? 0), timeout_top: act?.timeout_top ?? null,
      metrics_ok: !!m,
    };
    const cur: Level = LEVELS.includes(st.level) ? st.level : "green";
    const { level, raw, why, okStreak, hot, slow } = nextLevel(st, { ...base, cpu: cpuUsed }, stale);
    await db
      .prepare(
        `UPDATE db_health_state
            SET level = ?, raw_prev = ?, ok_streak = ?, hot_streak = ?, counters = ?::text::jsonb, reading = ?::text::jsonb, at = now(),
                changed_at = CASE WHEN level <> ? THEN now() ELSE changed_at END
          WHERE id = 1`
      )
      .run(level, raw, okStreak, hot, JSON.stringify(m?.c ?? prev ?? null), JSON.stringify({ ...base, cpu_used: cpuUsed, cpu_stale: stale, raw, why }), level);
    await db
      .prepare(
        `INSERT INTO db_health_readings (level, raw, cpu, iowait, mem_free_mb, active, oldest_s, timeouts_5m, metrics_ok)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(level, raw, cpu, iowait, base.mem_free_mb, base.active, base.oldest_s, base.timeouts_5m, base.metrics_ok);
    const now = new Date();
    if (st.at && now.getTime() - new Date(st.at).getTime() > H.GAP_MIN * 60_000)
      await addIncident("gap", `Tiada semakan ${wall(new Date(st.at))}–${wall(now)}`, {
        detail: "Tiada bacaan kesihatan DB dalam tempoh ini (cron tidak berjalan atau gagal).",
      });
    if (level !== cur)
      await addIncident("level", `Tahap DB: ${LEVEL_LABEL[cur]} → ${LEVEL_LABEL[level]}`, {
        level, detail: rank(level) > rank(cur) ? why.join(" · ") : `${H.STEP_DOWN_READINGS} bacaan sihat berturut-turut`, data: base,
      });
    if (slow) await slowQueryIncident(slow, base.timeouts_5m);
    cache = { at: Date.now(), level };
    return level;
  } catch {
    return cache?.level ?? "green";
  }
}

/** One slow statement timing out again and again: name it for the admin, once per SLOW_DEDUPE_MIN. Lanes untouched. */
async function slowQueryIncident(label: string, n: number) {
  const seen = await db
    .prepare(`SELECT 1 AS x FROM system_incidents WHERE kind = 'slow_query' AND data->>'key' = ? AND at > now() - make_interval(mins => ?) LIMIT 1`)
    .get<{ x: number }>(label, HEALTH.SLOW_DEDUPE_MIN)
    .catch(() => ({ x: 1 }));
  if (seen) return;
  await addIncident("slow_query", `Query perlahan: ${label} (${n} timeout dalam 5 minit)`, {
    detail: "Satu statement sahaja yang timeout berulang kali; tahap DB tidak dinaikkan dan sync berjalan seperti biasa. "
      + "Semak halaman / query yang membaca jadual ini (index atau had baris).",
    data: { key: label, n },
  });
}

/**
 * The level after one reading (pure, exported for tests). Up at once; down only after STEP_DOWN_READINGS healthy
 * readings in a row, and then to max(this raw, the one before). stale = no new CPU figure this reading (r.cpu is the
 * last measured one): it can still raise the level but neither moves the hot streak nor counts as healthy.
 */
export function nextLevel(
  st: { level: Level; raw_prev: Level | null; ok_streak: number; hot_streak: number },
  r: Omit<Reading, "level" | "raw" | "why" | "at">,
  stale: boolean
): { level: Level; raw: Level; why: string[]; okStreak: number; hot: number; slow: string | null } {
  const H = HEALTH;
  const hot = stale ? st.hot_streak || 0 : r.cpu != null && r.cpu >= H.AMBER_CPU ? (st.hot_streak || 0) + 1 : 0;
  const { raw, why, slow } = rawLevel(r, hot);
  const cur: Level = LEVELS.includes(st.level) ? st.level : "green";
  let level = cur, okStreak = stale ? st.ok_streak || 0 : 0;
  if (rank(raw) > rank(cur)) { level = raw; okStreak = 0; }
  else if (rank(raw) < rank(cur) && !stale) {
    okStreak = (st.ok_streak || 0) + 1;
    if (okStreak >= H.STEP_DOWN_READINGS) {
      const p = st.raw_prev && LEVELS.includes(st.raw_prev) ? st.raw_prev : raw;
      level = rank(p) > rank(raw) ? p : raw;
      okStreak = 0;
    }
  }
  return { level, raw, why, okStreak, hot, slow };
}

/** Housekeeping (every 10 min): old readings, timeouts and incidents. */
export async function pruneDbHealth() {
  await db.prepare("DELETE FROM db_health_readings WHERE at < now() - make_interval(days => ?)").run(HEALTH.KEEP_READINGS_DAYS).catch(() => null);
  await db.prepare("DELETE FROM db_timeouts WHERE at < now() - interval '1 day'").run().catch(() => null);
  await db.prepare("DELETE FROM system_incidents WHERE at < now() - make_interval(days => ?)").run(HEALTH.KEEP_INCIDENTS_DAYS).catch(() => null);
}

/** Admin bell: incidents not cleared yet in the last 24 h that need a look (red / black, gaps, WA retries, failures). */
export async function openIncidentCount(): Promise<number> {
  const r = await db
    .prepare(
      `SELECT COUNT(*)::int AS n FROM system_incidents
        WHERE NOT cleared AND at > now() - interval '24 hours'
          AND (level IN ('red', 'black') OR kind IN ('gap', 'wa_retry', 'heal_fail', 'wa_fail', 'slow_query'))`
    )
    .get<{ n: number }>()
    .catch(() => null);
  return Number(r?.n ?? 0);
}
