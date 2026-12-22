import postgres from "postgres";

/**
 * Postgres (Supabase) data layer.
 *
 * Keeps the same `db.prepare(sql).get/all/run(...)` shape the app already
 * uses — but every call is now async, and SQLite-style `?` placeholders are
 * rewritten to Postgres `$1..$n` so the existing SQL strings work unchanged.
 *
 * The connection is created lazily (never at module import) so `next build`
 * can collect page data without a live database, and so each serverless
 * invocation opens at most one pooled connection.
 */

/**
 * Pool size, and the ceiling on queries in flight at once.
 *
 * These MUST stay equal. Supabase's transaction pooler assigns a server
 * connection per transaction and does not tolerate several queries pipelined
 * onto one client connection: postgres.js, handed more concurrent queries than
 * it has connections, writes the surplus onto the busy sockets and the pooler
 * simply never answers them — the page's Promise.all hangs forever (this is
 * exactly what wedged the leader dashboard's 18 parallel queries). Gating
 * in-flight work to the pool size means every query owns a whole connection
 * for its lifetime, so nothing is ever pipelined. Queries here are ~20ms, so
 * the little bit of queueing this adds is invisible.
 */
const POOL_MAX = 2;

const globalForDb = globalThis as unknown as { _sql?: postgres.Sql };

function client(): postgres.Sql {
  if (globalForDb._sql) return globalForDb._sql;

  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");

  // No await between this check and the assignment below, so concurrent
  // callers after a reset all observe the same freshly-built client rather
  // than each spinning up their own.
  globalForDb._sql = postgres(url, {
    // Supabase's transaction pooler doesn't support prepared statements.
    prepare: false,
    /**
     * One connection per instance, because serverless scales by instance.
     *
     * A burst spins up roughly an instance per concurrent request, so the
     * pooler sees max × instances. Raising this to 3 — never mind 8 — pushed
     * a hundred concurrent users straight through Supavisor's 200-client
     * ceiling and it began refusing clients outright (EMAXCONN), which is far
     * worse than queueing.
     *
     * One apiece keeps the total at roughly the instance count. The
     * serialisation this once caused was really the timeout handler tearing
     * down the shared client; with that fixed, queries simply queue for the
     * few milliseconds these take.
     */
    max: POOL_MAX,
    idle_timeout: 5,
    connect_timeout: 15,
    // A frozen serverless container wakes with a socket the pooler has long
    // since dropped. Keep-alive makes TCP notice the death instead of writing
    // queries into a black hole.
    keep_alive: 10,
    connection: {
      // NOTE: Supavisor's transaction mode (port 6543) drops these startup
      // parameters — the server never sees them. The real server-side backstop
      // is the role default (ALTER ROLE postgres SET statement_timeout = '30s',
      // idle_in_transaction_session_timeout = '60s'), which caps a query the
      // client has already given up on (QUERY_TIMEOUT_MS) instead of letting it
      // hold a pooled connection for the 2-minute server default. Kept here for
      // direct / session-mode connections, where they do apply.
      statement_timeout: 12_000,
      idle_in_transaction_session_timeout: 12_000,
    } as Record<string, number>,
    types: {
      // int8/bigint would otherwise arrive as strings, which silently breaks
      // arithmetic (0 + "12" === "012"). Ids and COUNT()s become numbers.
      bigint: {
        to: 20,
        from: [20],
        serialize: (v: any) => String(v),
        parse: (v: string) => Number(v),
      },
    },
  });
  return globalForDb._sql;
}

/**
 * `?` -> `$1, $2, ...`, ignoring `?` inside quoted strings and comments.
 *
 * Comments matter as much as quotes: an apostrophe in a `-- marketer's copy`
 * comment used to flip the scanner into string mode, so every placeholder
 * after it was left as a literal `?` and Postgres rejected the statement.
 */
function toPg(query: string): string {
  let i = 0;
  let out = "";
  let quote: string | null = null;
  let comment: "line" | "block" | null = null;

  for (let c = 0; c < query.length; c++) {
    const ch = query[c];
    const next = query[c + 1];

    if (comment === "line") {
      out += ch;
      if (ch === "\n") comment = null;
      continue;
    }
    if (comment === "block") {
      out += ch;
      if (ch === "*" && next === "/") { out += next; c++; comment = null; }
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      out += ch;
      continue;
    }

    if (ch === "-" && next === "-") { comment = "line"; out += ch; continue; }
    if (ch === "/" && next === "*") { comment = "block"; out += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; out += ch; continue; }

    out += ch === "?" ? `$${++i}` : ch;
  }
  return out;
}

export type RunResult = {
  changes: number;
  /** Populated when the statement ends with `RETURNING id`. */
  lastInsertRowid: number | null;
};

/**
 * How long any single query may take before we treat the socket as dead.
 *
 * postgres.js has no client-side query timeout: if the socket is dead but
 * still open — which is what a thawed serverless container hands you — the
 * query is written and awaited forever. This MUST stay under the page's
 * `maxDuration` (60s) so it can actually fire, but it also has to be generous
 * enough that a legitimate cold connect — a Supabase compute resume can take
 * several seconds — is NOT mistaken for a dead socket and killed mid-handshake.
 * A warm query here is ~20ms; this window is pure headroom for a cold start,
 * and only a genuinely wedged socket ever reaches it. Two attempts (18s each)
 * plus overhead still sit comfortably inside the 60s function budget.
 */
const QUERY_TIMEOUT_MS = 18_000;

async function withTimeout<T>(work: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`db-timeout:${label}`)),
          QUERY_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Discard a client we believe is wedged so the next query reconnects fresh.
 *
 * Guarded on identity: when a whole page's worth of queries all time out on
 * the same dead socket at once, only the first discards it — the rest are
 * no-ops, and the very next `client()` builds a single replacement they all
 * share. The dead one is drained in the background; we never await it.
 */
function discard(stale: postgres.Sql) {
  if (globalForDb._sql === stale) {
    globalForDb._sql = undefined;
    stale.end({ timeout: 3 }).catch(() => {});
  }
}

/**
 * Concurrency gate: at most POOL_MAX queries run at once (see POOL_MAX). A
 * plain FIFO — acquire before touching a connection, release in a finally.
 */
let inFlight = 0;
const waiters: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (inFlight < POOL_MAX) {
    inFlight++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => waiters.push(resolve));
}

function releaseSlot() {
  const next = waiters.shift();
  if (next) {
    // Hand the slot straight to the next waiter; inFlight stays constant.
    next();
  } else {
    inFlight--;
  }
}

/**
 * Run one query, and if it stalls on a dead pooled socket, reset the client
 * and try exactly once more on a fresh connection. A thawed serverless
 * container routinely hands you a socket the pooler dropped long ago; the
 * first write vanishes into it, the retry lands on a live connection and
 * returns in milliseconds. Without this, a poisoned warm instance timed out
 * every request until it was recycled.
 *
 * The whole thing runs inside one concurrency slot so we never pipeline more
 * queries than the pool has connections (see POOL_MAX).
 */
async function runQuery(q: string, params: any[]): Promise<any> {
  await acquireSlot();
  try {
    const first = client();
    try {
      return await withTimeout(first.unsafe(q, params), "1");
    } catch (e: any) {
      // The server cancelled it (statement_timeout): the query is genuinely slow — running it
      // again doubles the load on a database that is already struggling.
      if (e?.code === "57014") {
        noteTimeout("57014", q);
        throw e;
      }
      discard(first);
      // Retry once on a guaranteed-fresh client. If this also fails, it is a
      // genuine fault (bad SQL, DB down) and the error propagates.
      const second = client();
      try {
        return await withTimeout(second.unsafe(q, params), "2");
      } catch (e2: any) {
        if (e2?.code === "57014" || String(e2?.message || "").startsWith("db-timeout")) noteTimeout(e2?.code === "57014" ? "57014" : "client", q);
        throw e2;
      }
    }
  } finally {
    releaseSlot();
  }
}

/**
 * Which statement timed out, as "<first table>#<hash>" (e.g. "tiktok_gmv_creative_daily#3fa2"): the same SQL text
 * always gives the same tag, whatever its parameters. lib/dbHealth.ts uses it to tell one slow statement repeating
 * (an incident naming it, the lanes keep running) from timeouts across the database (the level goes up).
 */
export function statementTag(q: string): string {
  const flat = q.replace(/\s+/g, " ").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < flat.length; i++) h = Math.imul(h ^ flat.charCodeAt(i), 0x01000193) >>> 0;
  const table = /\b(?:FROM|UPDATE|INTO|JOIN)\s+([a-z_][a-z0-9_.]*)/i.exec(flat)?.[1] ?? "sql";
  return `${table.toLowerCase()}#${(h & 0xffff).toString(16).padStart(4, "0")}`;
}

/**
 * Query timeouts for the back-pressure watch (lib/dbHealth.ts reads db_timeouts): batched per instance,
 * at most one flush per 5 s (one row per statement), fire-and-forget — it never waits on or fails the caller.
 * Label "<kind>:<statement tag>", kind = "client" (our 18 s timer) or "57014" (the server's statement_timeout).
 * DB_TIMEOUT_LOG=off (test servers pointed at the production database only): nothing is recorded, so test
 * traffic can never move the production level.
 */
const timeoutPending = new Map<string, number>();
let timeoutFlushAt = 0;
function noteTimeout(kind: string, q: string) {
  if (process.env.DB_TIMEOUT_LOG === "off") return;
  const label = `${kind}:${statementTag(q)}`.slice(0, 120);
  timeoutPending.set(label, (timeoutPending.get(label) ?? 0) + 1);
  if (Date.now() < timeoutFlushAt) return;
  timeoutFlushAt = Date.now() + 5_000;
  setTimeout(() => {
    const rows = [...timeoutPending.entries()];
    timeoutPending.clear();
    for (const [l, n] of rows)
      runQuery("INSERT INTO db_timeouts (n, label) VALUES ($1, $2)", [n, l]).catch(() => {});
  }, 5_000).unref?.();
}

function prepare(query: string) {
  const q = toPg(query);
  return {
    async get<T = any>(...params: any[]): Promise<T | undefined> {
      const rows = await runQuery(q, params);
      return rows[0] as T | undefined;
    },
    async all<T = any>(...params: any[]): Promise<T[]> {
      const rows = await runQuery(q, params);
      return rows as unknown as T[];
    },
    async run(...params: any[]): Promise<RunResult> {
      const rows: any = await runQuery(q, params);
      return {
        changes: typeof rows.count === "number" ? rows.count : rows.length ?? 0,
        lastInsertRowid: rows?.[0]?.id != null ? Number(rows[0].id) : null,
      };
    },
  };
}

/** A query inside db.tx(): same `?` placeholders, returns the rows. */
export type TxQuery = <R = any>(query: string, ...params: any[]) => Promise<R[]>;

/**
 * Several statements in ONE transaction on one pooled connection (all-or-nothing
 * swap of pre-aggregated rows). Holds a single gate slot for the whole
 * transaction, so the POOL_MAX ceiling still holds. No automatic retry: a
 * failed transaction rolls back and the caller decides.
 */
async function tx<T>(fn: (q: TxQuery) => Promise<T>): Promise<T> {
  await acquireSlot();
  try {
    const out = await client().begin(async (sql) =>
      fn(async (query: string, ...params: any[]) => (await sql.unsafe(toPg(query), params)) as any)
    );
    return out as T;
  } finally {
    releaseSlot();
  }
}

/**
 * One maintenance statement (plain VACUUM (ANALYZE) after the night clean-up, lib/retention.ts): inside the
 * concurrency gate, ONE attempt, its own client-side limit. No retry and no back-pressure timeout note — a
 * slow vacuum is expected work, not a sign of trouble; the server's statement_timeout still caps it.
 */
async function maintenance(query: string, timeoutMs: number): Promise<void> {
  await acquireSlot();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      client().unsafe(query),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("db-timeout:maintenance")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    releaseSlot();
  }
}

export const db = {
  prepare,
  tx,
  maintenance,
  async exec(query: string): Promise<void> {
    await client().unsafe(query);
  },
};

export default db;
