/**
 * In-memory stand-in for lib/db.ts, for scripts-test/wa-outbox.test.cjs only. It understands the
 * tagged outbox queries (/*wa:<tag>*\/ in lib/waOutbox.ts) plus the few plain ones lib/settings.ts
 * and lib/waAccount.ts / lib/dbHealth.ts run. Never touches a real database.
 * state.queries counts every query (the idle-cron test checks it is exactly one).
 */
const ms = (v) => (v == null ? null : typeof v === "number" ? v : Date.parse(v));

const state = {
  settings: new Map(),
  outbox: [],
  contacts: new Map(),
  incidents: [],
  users: new Map(),
  heartbeat: new Map(),
  queries: 0,
  log: [],
  /** Tags that throw (a database fault, for the cron-failure test). */
  failTags: new Set(),
  seq: 0,
  unknown: [],
  /** The stub's "database now()" (the test drives it with its clock). */
  now: () => Date.now(),
};

function reset() {
  state.settings = new Map();
  state.outbox = [];
  state.contacts = new Map();
  state.incidents = [];
  state.users = new Map();
  state.heartbeat = new Map();
  state.queries = 0;
  state.log = [];
  state.failTags = new Set();
  state.seq = 0;
  state.unknown = [];
}

const digits = (v) => String(v ?? "").replace(/[^0-9]/g, "");

const out = (rows, changes) => Object.assign(rows, { changes: changes ?? rows.length });
const byId = (id) => state.outbox.find((r) => r.id === Number(id));
const pub = (r) => ({ ...r, due_at: r.due_at == null ? null : new Date(r.due_at), claimed_at: r.claimed_at == null ? null : new Date(r.claimed_at) });

function handle(sql, p) {
  state.queries++;
  const tag = (/\/\*wa:(\w+)\*\//.exec(sql) || [])[1];
  state.log.push(tag || sql.slice(0, 40));
  if (tag && state.failTags.has(tag)) throw new Error(`stub-db: simulated fault on ${tag}`);
  switch (tag) {
    case "contact": {
      const c = state.contacts.get(p[0]);
      return out(c ? [{ ...c }] : []);
    }
    case "contacts":
      return out(p[0].map((ph) => state.contacts.get(ph)).filter(Boolean).map((c) => ({ ...c })));
    case "newtoday": {
      const since = ms(p[0]);
      const ex = new Set(p[1]);
      let n = 0;
      for (const c of state.contacts.values()) if (c.first_sent_at != null && ms(c.first_sent_at) >= since && !ex.has(c.phone)) n++;
      return out([{ n }]);
    }
    case "insert": {
      const [created_at, kind, phone, message, ref_user_id, immediate, due_at, status, detail, attempts, claimed_at] = p;
      const row = {
        id: ++state.seq, created_at: ms(created_at), kind, phone, message, ref_user_id, immediate: !!immediate,
        due_at: ms(due_at), status, detail, msg_id: null, attempts: Number(attempts), sent_at: null, claimed_at: ms(claimed_at),
      };
      state.outbox.push(row);
      return out([{ id: row.id }]);
    }
    case "sent": {
      const r = byId(p[2]);
      Object.assign(r, { status: "sent", msg_id: p[0], sent_at: ms(p[1]), detail: null });
      return out([], 1);
    }
    case "requeue": {
      const r = byId(p[2]);
      Object.assign(r, { status: "queued", due_at: ms(p[0]), detail: p[1] });
      return out([], 1);
    }
    case "fail":
      Object.assign(byId(p[1]), { status: "failed", detail: p[0] });
      return out([], 1);
    case "skip":
      Object.assign(byId(p[1]), { status: "skipped", detail: p[0] });
      return out([], 1);
    case "hold":
      byId(p[1]).due_at = ms(p[0]);
      return out([], 1);
    case "defer":
      Object.assign(byId(p[2]), { due_at: ms(p[0]), detail: p[1] });
      return out([], 1);
    case "claim": {
      const r = byId(p[1]);
      Object.assign(r, { status: "sending", claimed_at: ms(p[0]), attempts: r.attempts + 1 });
      return out([], 1);
    }
    case "contact_sent": {
      const c = state.contacts.get(p[0]) || { phone: p[0], first_sent_at: null, last_sent_at: null, blocked_at: null, blocked_reason: null };
      c.last_sent_at = p[2];
      c.first_sent_at = c.first_sent_at ?? p[1];
      state.contacts.set(p[0], c);
      return out([], 1);
    }
    case "contact_block": {
      const c = state.contacts.get(p[0]) || { phone: p[0], first_sent_at: null, last_sent_at: null, blocked_at: null, blocked_reason: null };
      c.blocked_at = c.blocked_at ?? p[1];
      c.blocked_reason = c.blocked_reason ?? p[2];
      state.contacts.set(p[0], c);
      return out([], 1);
    }
    case "gate_get": {
      const v = state.settings.get("wa_outbox_new_gate");
      return out(v == null ? [] : [{ value: v }]);
    }
    case "gate_push": {
      const cur = state.settings.get("wa_outbox_new_gate");
      const next = /^[0-9]+$/.test(cur || "") ? String(Math.max(Number(cur), Number(p[0]))) : String(p[0]);
      state.settings.set("wa_outbox_new_gate", next);
      return out([], 1);
    }
    case "stuck": {
      const cutoff = ms(p[1]);
      let n = 0;
      for (const r of state.outbox) if (r.status === "sending" && r.claimed_at < cutoff) { r.status = "failed"; r.detail = p[0]; n++; }
      return out([], n);
    }
    case "probe_hb":
    case "probe": {
      let i = 0;
      if (tag === "probe_hb") {
        const src = p[i++];
        const at = ms(p[i++]);
        const h = state.heartbeat.get(src);
        state.heartbeat.set(src, { src, at, n: h ? h.n + 1 : 1 });
      }
      const now = ms(p[i++]);
      const cutoff = ms(p[i++]);
      return out([{
        due: state.outbox.some((r) => r.status === "queued" && r.due_at <= now),
        stuck: state.outbox.some((r) => r.status === "sending" && r.claimed_at < cutoff),
        ...(tag === "probe_hb" ? { hb: 1 } : {}),
      }]);
    }
    case "stall": {
      const late = ms(p[0]);
      const cutoff = ms(p[1]);
      const hbs = [...state.heartbeat.values()].filter((h) => h.src.startsWith("outbox:")).map((h) => h.at);
      return out([{
        hb: hbs.length ? new Date(Math.max(...hbs)) : null,
        waiting: state.outbox.filter((r) => r.status === "queued" && r.due_at <= late).length,
        stuck: state.outbox.filter((r) => r.status === "sending" && r.claimed_at < cutoff).length,
      }]);
    }
    case "today_total": {
      const since = ms(p[0]);
      return out([{
        n: state.outbox.filter((r) => r.kind !== "admin_alert" &&
          ((r.status === "sent" && r.sent_at >= since) || (r.status === "sending" && r.claimed_at >= since))).length,
      }]);
    }
    case "user": {
      const u = state.users.get(Number(p[0]));
      return out(u ? [{ ...u }] : []);
    }
    case "user_by_phone": {
      const want = new Set([p[0], p[1]]);
      const u = [...state.users.values()].sort((a, b) => a.id - b.id).find((x) => want.has(digits(x.phone)));
      return out(u ? [{ name: u.name }] : []);
    }
    case "incident_seen": {
      const since = ms(p[2]);
      return out(state.incidents.some((i) => i.kind === p[0] && i.data && i.data.key === p[1] && i.at > since) ? [{ x: 1 }] : []);
    }
    case "lock":
      return out([{}]);
    case "candidates": {
      const now = ms(p[0]);
      return out(
        state.outbox
          .filter((r) => r.status === "queued" && r.due_at <= now)
          .sort((a, b) => a.due_at - b.due_at || a.id - b.id)
          .slice(0, 50)
          .map((r) => ({
            id: r.id, created_at: new Date(r.created_at), kind: r.kind, phone: r.phone, message: r.message,
            ref_user_id: r.ref_user_id, immediate: r.immediate, attempts: r.attempts,
          }))
      );
    }
    case "ref_state": {
      const ids = new Set(p[0].map(Number));
      const latest = new Map();
      for (const r of state.outbox)
        if (ids.has(Number(r.ref_user_id)) && (r.kind === "signup" || r.kind === "approved"))
          if (!latest.has(r.ref_user_id) || latest.get(r.ref_user_id).id < r.id) latest.set(r.ref_user_id, r);
      return out([...latest.values()].map(pub));
    }
  }
  // Untagged queries from lib/settings.ts, lib/waAccount.ts, lib/dbHealth.ts.
  if (/SELECT value FROM settings WHERE key = \?/.test(sql)) {
    const v = state.settings.get(p[0]);
    return out(v == null ? [] : [{ value: v }]);
  }
  if (/INSERT INTO settings \(key, value\) VALUES \(\?, \?\)/.test(sql)) {
    state.settings.set(p[0], String(p[1]));
    return out([], 1);
  }
  if (/FROM system_incidents WHERE kind = 'wa_fail'/.test(sql))
    return out(state.incidents.filter((i) => i.kind === "wa_fail").length ? [{ x: 1 }] : []);
  if (/INSERT INTO system_incidents/.test(sql)) {
    state.incidents.push({ kind: p[0], level: p[1], title: p[2], detail: p[3], data: JSON.parse(p[4] || "null"), at: state.now() });
    return out([], 1);
  }
  state.unknown.push(sql.slice(0, 80));
  throw new Error(`stub-db: unhandled query: ${sql.slice(0, 80)}`);
}

function prepare(sql) {
  return {
    async get(...p) { return handle(sql, p)[0]; },
    async all(...p) { return [...handle(sql, p)]; },
    async run(...p) {
      const rows = handle(sql, p);
      return { changes: rows.changes, lastInsertRowid: rows[0] && rows[0].id != null ? Number(rows[0].id) : null };
    },
  };
}

async function tx(fn) {
  return fn(async (sql, ...p) => [...handle(sql, p)]);
}

const db = { prepare, tx, async exec() {}, async maintenance() {} };

module.exports = { __esModule: true, default: db, db, state, reset };
