/**
 * Unit test for the account WhatsApp outbox (lib/waOutbox.ts). Fully stubbed: the database is
 * scripts-test/stub-db.cjs (in memory) and `fetch` is replaced — nothing reaches a real gateway,
 * database or phone. Numbers and the device id below are fake test values.
 *
 *   node scripts-test/wa-outbox.test.cjs
 */
const path = require("path");
const assert = require("assert/strict");

const repo = path.resolve(__dirname, "..");
const stubPath = path.join(__dirname, "stub-db.cjs");
const jitiF = require(path.join(repo, "node_modules/jiti"));
const jiti = jitiF(path.join(repo, "x.js"), {
  alias: { "@/lib/db": stubPath, "@": repo },
  interopDefault: true,
  cache: false, // no transpile cache on disk; the require cache stays on so every module shares one stub
});
const stub = jiti(stubPath);

const outbox = jiti(path.join(repo, "lib/waOutbox.ts"));
const waAccount = jiti(path.join(repo, "lib/waAccount.ts"));
const { waClock, waSendNow, waQueue, drainWaOutbox, notifyAdmins, waStateLabel, waStatesFor, NOTE } = outbox;

/* ── fakes ───────────────────────────────────────────────────────── */

const GATEWAY = "https://gateway.test";
const DEVICE = "TEST-DEVICE-0000";
const ADMIN = "60100000099";
const num = (i) => `601000000${String(i).padStart(2, "0")}`; // fake 60100000001 …

let calls = [];
let reply = () => ({ status: 200, body: { status: true, data: { id: `MSG-${calls.length}` } } });
global.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!u.startsWith(GATEWAY)) throw new Error(`test: unexpected URL ${u}`);
  const form = Object.fromEntries(new URLSearchParams(String(init.body || "")));
  calls.push({ url: u, form });
  const r = reply(form);
  if (r.throw) throw r.throw;
  return new Response(r.body == null ? "not json" : JSON.stringify(r.body), { status: r.status ?? 200 });
};
const timeoutErr = () => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });

let T = 0;
waClock.now = () => new Date(T);
waClock.rand = () => 0.5; // gap = 20 s + 0.5 × 40 s = 40 s
/** Malaysia wall time → the instant. */
const myt = (s) => Date.parse(`${s}+08:00`);

const logs = [];
for (const k of ["log", "warn", "error"]) {
  const orig = console[k];
  console[k] = (...a) => { logs.push(a.map(String).join(" ")); if (process.env.WA_TEST_VERBOSE) orig(...a); };
}

function fresh(at = "2026-12-22T10:00:00") {
  stub.reset();
  calls = [];
  reply = () => ({ status: 200, body: { status: true, data: { id: `MSG-${calls.length}` } } });
  T = myt(at);
  stub.state.settings.set("whacenter_device", DEVICE);
  stub.state.settings.set("peningbot_wa_url", GATEWAY + "/");
  stub.state.settings.set("admin_notify", ADMIN);
}
const row = (id) => stub.state.outbox.find((r) => r.id === id);
const greet = (name, id) => `Notification NLAffliateArmy\n\nTerima kasih ${name}.\n\nID login: ${id}`;

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", name, e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e)]);
  }
}

/* ── cases ───────────────────────────────────────────────────────── */

(async () => {
  await test("immediate send success: logged with msg_id, contact recorded, markers stripped, no api_key", async () => {
    fresh();
    const r = await waSendNow("signup", "0100000001", greet("Ali", "AFL-001") + "\n[BUTTON: Klik]", { refUserId: 7 });
    assert.equal(r.status, "sent");
    assert.equal(r.ok, true);
    assert.equal(r.msgId, "MSG-1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${GATEWAY}/api/send`);
    assert.deepEqual(Object.keys(calls[0].form).sort(), ["device_id", "message", "number"]);
    assert.equal(calls[0].form.number, num(1));
    assert.ok(!calls[0].form.message.includes("[BUTTON:"), "button marker must be stripped");
    const o = row(r.id);
    assert.equal(o.status, "sent");
    assert.equal(o.msg_id, "MSG-1");
    assert.equal(o.attempts, 1);
    assert.equal(o.immediate, true);
    assert.equal(o.ref_user_id, 7);
    assert.ok(stub.state.contacts.get(num(1)).first_sent_at, "contact first_sent_at");
    assert.ok(logs.some((l) => l.includes("id=MSG-1") && l.includes("…0001")), "msg id logged with last 4 digits");
    assert.equal(JSON.parse(stub.state.settings.get("wa_account_health")).ok, true);
  });

  await test("not connected → one queued retry ~30 s later, then failed (no third try)", async () => {
    fresh();
    reply = () => ({ status: 200, body: { status: false, message: `device not connected (${DEVICE})` } });
    const r = await waSendNow("signup", num(2), greet("Abu", "AFL-002"), { refUserId: 8 });
    assert.equal(r.status, "queued");
    assert.equal(r.note, NOTE.retry);
    const o = row(r.id);
    assert.equal(o.status, "queued");
    assert.equal(o.attempts, 1);
    assert.equal(o.due_at, T + 30_000);
    assert.ok(!o.detail.includes(DEVICE), "device id masked in detail");
    T += 10_000;
    await drainWaOutbox();
    assert.equal(calls.length, 1, "not due yet");
    T += 21_000;
    const d = await drainWaOutbox();
    assert.equal(calls.length, 2, "retried once");
    assert.equal(o.status, "failed");
    assert.equal(o.attempts, 2);
    assert.equal(d.items[0].status, "failed");
    assert.equal(waAccount.waFailReason(o.detail), "device tidak bersambung");
    assert.equal(JSON.parse(stub.state.settings.get("wa_account_health")).reason, "device tidak bersambung");
    assert.equal(stub.state.incidents.filter((i) => i.kind === "wa_fail").length, 1);
    T += 120_000;
    await drainWaOutbox();
    assert.equal(calls.length, 2, "never a third attempt");
  });

  await test("not connected → retry succeeds on the drain", async () => {
    fresh();
    reply = () => ({ status: 200, body: { status: false, message: "device is starting — retry in a few seconds" } });
    const r = await waSendNow("signup", num(3), greet("Siti", "AFL-003"));
    reply = () => ({ status: 200, body: { status: true, data: { id: "MSG-RETRY" } } });
    T += 31_000;
    await drainWaOutbox();
    assert.equal(row(r.id).status, "sent");
    assert.equal(row(r.id).msg_id, "MSG-RETRY");
    assert.equal(calls.length, 2);
  });

  await test("timeout → failed (outcome unknown), never retried", async () => {
    fresh();
    reply = () => ({ throw: timeoutErr() });
    const r = await waSendNow("signup", num(4), greet("Ah Kow", "MNL-004"));
    assert.equal(r.status, "failed");
    assert.equal(r.note, "dihantar tetapi hasil tidak diketahui (timeout)");
    assert.equal(row(r.id).status, "failed");
    T += 5 * 60_000;
    await drainWaOutbox();
    assert.equal(calls.length, 1, "no retry after a timeout");
    assert.equal(waStateLabel(row(r.id)).label, "dihantar tetapi hasil tidak diketahui (timeout)");
  });

  await test("daily new-number cap reached → skipped (no send, not a gateway failure)", async () => {
    fresh();
    stub.state.settings.set("wa_new_number_cap", "2");
    assert.equal((await waSendNow("signup", num(5), greet("A", "AFL-005"))).status, "sent");
    assert.equal((await waSendNow("signup", num(6), greet("B", "AFL-006"))).status, "sent");
    const c = await waSendNow("signup", num(7), greet("C", "AFL-007"), { refUserId: 70 });
    assert.equal(c.status, "skipped");
    assert.equal(c.note, NOTE.cap);
    assert.equal(row(c.id).status, "skipped");
    assert.equal(calls.length, 2);
    // A number already messaged is not new: it still goes.
    assert.equal((await waSendNow("signup", num(5), greet("A", "AFL-005"))).status, "sent");
    // A held notice to a new number while today's cap is used up: skipped at once, said honestly.
    const q = await waQueue("approved", num(8), greet("D", "AFL-008"));
    assert.equal(q.status, "skipped");
    assert.equal(calls.length, 3);
    assert.equal(stub.state.incidents.length, 0, "a cap skip raises no wa_fail");
    assert.equal(JSON.parse(stub.state.settings.get("wa_account_health")).ok, true);
    const st = await waStatesFor([70]);
    assert.equal(st.get(70).label, "tidak dihantar — had harian dicapai");
    // The next MYT day the cap starts again.
    T = myt("2026-12-23T09:00:00");
    assert.equal((await waSendNow("signup", num(9), greet("E", "AFL-009"))).status, "sent");
  });

  await test("held kind at 23:00 MYT → due 08:00, sent only from 08:00", async () => {
    fresh("2026-12-22T23:00:00");
    const r = await waQueue("approved", num(10), greet("Mei", "MNL-010"), { refUserId: 11 });
    assert.equal(r.status, "queued");
    assert.equal(r.note, NOTE.queuedMorning);
    assert.equal(row(r.id).due_at, myt("2026-12-23T08:00:00"));
    assert.equal((await waStatesFor([11])).get(11).label, "dalam giliran (dihantar dari 08:00)");
    T = myt("2026-12-22T23:30:00");
    await drainWaOutbox();
    T = myt("2026-12-23T07:59:00");
    await drainWaOutbox();
    assert.equal(calls.length, 0, "nothing before 08:00");
    T = myt("2026-12-23T08:00:30");
    await drainWaOutbox();
    assert.equal(calls.length, 1);
    assert.equal(row(r.id).status, "sent");
    // Queued at 07:00 → today's 08:00; a row due 21:59 but drained at 22:01 is held to 08:00.
    fresh("2026-12-23T07:00:00");
    const e = await waQueue("welcome", num(11), greet("Raj", "AFL-011"));
    assert.equal(row(e.id).due_at, myt("2026-12-23T08:00:00"));
    fresh("2026-12-23T21:59:00");
    const l = await waQueue("sample_shipped", num(12), greet("Lin", "AFL-012"));
    assert.equal(row(l.id).due_at, T);
    T = myt("2026-12-23T22:01:00");
    const d = await drainWaOutbox();
    assert.equal(calls.length, 0);
    assert.equal(d.items[0].status, "held");
    assert.equal(row(l.id).due_at, myt("2026-12-24T08:00:00"));
  });

  await test("spacing: two new numbers go ≥ 20 s apart (one new number per run, random 20–60 s gate)", async () => {
    fresh();
    const a = await waQueue("account_created", num(13), greet("N1", "AFL-013"));
    const b = await waQueue("account_created", num(14), greet("N2", "AFL-014"));
    const t0 = T;
    await drainWaOutbox();
    assert.equal(calls.length, 1, "only one new number per run");
    assert.equal(row(a.id).status, "sent");
    assert.equal(row(b.id).status, "queued");
    T = t0 + 30_000; // gate = 40 s (rand 0.5)
    await drainWaOutbox();
    assert.equal(calls.length, 1, "gap not over yet");
    T = t0 + 41_000;
    await drainWaOutbox();
    assert.equal(calls.length, 2);
    assert.equal(row(b.id).status, "sent");
    assert.ok(row(b.id).sent_at - row(a.id).sent_at >= 20_000, "≥ 20 s between new numbers");
    // A known number is not held back by the gate.
    const k = await waQueue("schedule", num(13), greet("N1", "AFL-013"));
    const c = await waQueue("account_created", num(15), greet("N3", "AFL-015"));
    T += 1_000;
    await drainWaOutbox();
    assert.equal(row(k.id).status, "sent");
    assert.equal(row(c.id).status, "queued", "new number still waits for the gate");
    // The sign-up confirmation to someone who just registered goes at once regardless.
    const s = await waSendNow("signup", num(16), greet("N4", "AFL-016"));
    assert.equal(s.status, "sent");
  });

  await test("403 → number blocked for good; later sends skipped without calling the gateway", async () => {
    fresh();
    const early = await waQueue("schedule", num(17), greet("Zed", "MNL-017")); // queued before the block
    reply = () => ({ status: 200, body: { status: false, message: "send failed: 403 forbidden" } });
    const r = await waSendNow("signup", num(17), greet("Zed", "MNL-017"));
    assert.equal(r.status, "failed");
    assert.equal(r.note, "nombor disekat (403)");
    assert.ok(stub.state.contacts.get(num(17)).blocked_at, "contact blocked");
    reply = () => ({ status: 200, body: { status: true, data: { id: "SHOULD-NOT" } } });
    const again = await waSendNow("signup", num(17), greet("Zed", "MNL-017"));
    assert.equal(again.status, "skipped");
    assert.equal(again.note, NOTE.blocked);
    assert.equal((await waQueue("approved", num(17), greet("Zed", "MNL-017"))).status, "skipped");
    await drainWaOutbox();
    assert.equal(row(early.id).status, "skipped", "queued row for a blocked number is dropped");
    assert.equal(calls.length, 1, "only the one 403 attempt reached the gateway");
  });

  await test("admin alert numbers: exempt from the cap and the hours, never held", async () => {
    fresh("2026-12-22T23:30:00");
    stub.state.settings.set("wa_new_number_cap", "0");
    await notifyAdmins("Notification NLAffliateArmy\n\nPendaftaran Affiliate Baharu\n\nNama: Ali");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].form.number, ADMIN);
    const adminRow = stub.state.outbox[0];
    assert.equal(adminRow.kind, "admin_alert");
    assert.equal(adminRow.status, "sent");
    const q = await waQueue("schedule", ADMIN, "Notification NLAffliateArmy\n\nJadual Live Baru\n\nAffiliate: Ali");
    assert.equal(q.status, "queued");
    assert.equal(row(q.id).due_at, T, "not held to 08:00");
    await drainWaOutbox();
    assert.equal(row(q.id).status, "sent");
    // A regular new number at the same moment, with cap 0, is skipped.
    assert.equal((await waSendNow("signup", num(18), greet("Late", "AFL-018"))).status, "skipped");
    assert.equal(calls.length, 2);
  });

  await test("row stuck in 'sending' > 10 min → failed (unknown outcome), never re-sent", async () => {
    fresh();
    stub.state.outbox.push({
      id: ++stub.state.seq, kind: "approved", phone: num(19), message: greet("S", "AFL-019"), ref_user_id: 19,
      immediate: false, due_at: T - 11 * 60_000, status: "sending", detail: null, msg_id: null, attempts: 1,
      sent_at: null, claimed_at: T - 11 * 60_000,
    });
    const d = await drainWaOutbox();
    assert.equal(d.recovered, 1);
    assert.equal(row(1).status, "failed");
    assert.equal(row(1).detail, NOTE.stuck);
    assert.equal(calls.length, 0);
    assert.equal((await waStatesFor([19])).get(19).label, NOTE.stuck);
  });

  await test("unknown device (HTTP 404) and gateway down: plain reasons; run stops", async () => {
    fresh();
    reply = () => ({ status: 404, body: { status: false, message: "unknown device_id" } });
    const r = await waSendNow("signup", num(20), greet("U", "AFL-020"));
    assert.equal(r.note, "device ID tidak dikenali");
    reply = () => ({ status: 502, body: null });
    await waQueue("welcome", num(21), greet("V", "AFL-021"));
    await waQueue("welcome", num(5), greet("W", "AFL-005"));
    stub.state.contacts.set(num(5), { phone: num(5), first_sent_at: new Date(T - 86_400_000).toISOString(), last_sent_at: null, blocked_at: null, blocked_reason: null });
    const d = await drainWaOutbox();
    assert.equal(d.items.filter((i) => i.status === "failed").length, 1, "stops after a device-level failure");
    assert.equal(d.items[0].note, "PeningBot tidak dapat dihubungi");
  });

  await test("link-only first message to a new number is refused", async () => {
    fresh();
    const r = await waSendNow("signup", num(22), "Notification NLAffliateArmy\n\nhttps://www.nlaffliatearmy.com/login");
    assert.equal(r.status, "skipped");
    assert.equal(r.note, NOTE.linkOnly);
    assert.equal(calls.length, 0);
  });

  await test("sendAccountWa routes through the outbox (immediate and held)", async () => {
    fresh();
    const a = await waAccount.sendAccountWa(num(23), greet("P", "AFL-023"), { kind: "signup", refUserId: 23 });
    assert.equal(a.status, "sent");
    const b = await waAccount.sendAccountWa(num(23), greet("P", "AFL-023"), { kind: "approved", refUserId: 23, held: true });
    assert.equal(b.status, "queued");
    assert.equal(row(b.id).immediate, false);
    assert.equal((await waStatesFor([23])).get(23).kind, "approved");
    assert.deepEqual(outbox.waReply(b), { notified: null, notify_note: NOTE.queued, wa_status: "queued" });
  });

  await test("labels for the approvals tab", async () => {
    const now = new Date(myt("2026-12-22T12:00:00"));
    assert.equal(waStateLabel({ status: "sent", detail: null }, now).label, "dihantar ke WhatsApp");
    assert.equal(waStateLabel({ status: "queued", detail: null, due_at: new Date(now.getTime() + 30_000) }, now).label, "dalam giliran");
    assert.equal(waStateLabel({ status: "skipped", detail: NOTE.cap }, now).label, "tidak dihantar — had harian dicapai");
    assert.equal(waStateLabel({ status: "failed", detail: "device tidak bersambung · device not connected (****)" }, now).label, "tidak dihantar — device tidak bersambung");
    assert.equal(waStateLabel({ status: "failed", detail: "PeningBot tidak dapat dihubungi · network error" }, now).label, "tidak dihantar — PeningBot tidak dapat dihubungi");
  });

  await test("no log line carries a full phone number or the device id", async () => {
    const full = logs.filter((l) => /60100000\d{3}/.test(l) || l.includes(DEVICE));
    assert.deepEqual(full, []);
    assert.deepEqual(stub.state.unknown, []);
  });

  for (const [s, n, e] of results) console.info(`${s}  ${n}${e ? `\n      ${e}` : ""}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.info(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
