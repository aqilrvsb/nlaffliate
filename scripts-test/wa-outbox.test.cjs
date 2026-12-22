/**
 * Unit test for the account WhatsApp outbox (lib/waOutbox.ts). Fully stubbed: the database is
 * scripts-test/stub-db.cjs (in memory) and `fetch` is replaced — nothing reaches a real gateway,
 * database or phone. Numbers, names and the device id below are fake test values.
 *
 *   node scripts-test/wa-outbox.test.cjs
 */
const fs = require("fs");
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
const wa = jiti(path.join(repo, "lib/whatsapp.ts"));
const approval = jiti(path.join(repo, "lib/approval.ts"));
const brandSignup = jiti(path.join(repo, "lib/brandSignup.ts"));
const cronRoute = jiti(path.join(repo, "app/api/cron/wa-outbox/route.ts"));
const { waClock, waSendNow, waQueue, drainWaOutbox, notifyAdmins, waStateLabel, waStatesFor, NOTE } = outbox;
const { outboxStallCheck } = outbox;

/* ── fakes ───────────────────────────────────────────────────────── */

const GATEWAY = "https://gateway.test";
const DEVICE = "TEST-DEVICE-0000";
const ADMIN = "60100000099";
const SECRET = "test-cron-secret-0123456789";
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
  stub.state.now = () => T;
  stub.state.settings.set("whacenter_device", DEVICE);
  stub.state.settings.set("peningbot_wa_url", GATEWAY + "/");
  stub.state.settings.set("admin_notify", ADMIN);
}
const row = (id) => stub.state.outbox.find((r) => r.id === id);
const greet = (name, id) => `Notification NLAffliateArmy\n\nTerima kasih ${name}.\n\nID login: ${id}`;
const firstLine = (i) => calls[i].form.message.split("\n")[0];
const user = (id, name, phone) => stub.state.users.set(id, { id, name, phone });
const incidents = (kind) => stub.state.incidents.filter((i) => i.kind === kind);

const results = [];
async function test(name, fn) {
  try {
    await fn();
    assert.deepEqual(stub.state.unknown, [], "every query the code ran is one the stub understands");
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
    assert.equal(incidents("wa_fail").length, 1);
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

  await test("[1] daily new-number cap: signup skipped; approved rolls over to tomorrow 08:00", async () => {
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
    // The approval notice to a new number while today's cap is used up: kept, for tomorrow.
    const q = await waQueue("approved", num(8), greet("D", "AFL-008"), { refUserId: 80 });
    assert.equal(q.status, "queued");
    assert.equal(q.note, "dalam giliran (had harian — akan dihantar esok)");
    assert.equal(row(q.id).due_at, myt("2026-12-23T08:00:00"));
    assert.deepEqual(outbox.waReply(q), { notified: null, notify_note: q.note, wa_status: "queued" });
    assert.equal(calls.length, 3);
    assert.equal(stub.state.incidents.length, 0, "a cap skip / roll-over raises no wa_fail");
    assert.equal(JSON.parse(stub.state.settings.get("wa_account_health")).ok, true);
    const st = await waStatesFor([70, 80]);
    assert.equal(st.get(70).label, "tidak dihantar — had harian dicapai");
    assert.equal(st.get(80).label, "dalam giliran (had harian — akan dihantar esok)");
    // The next MYT day the cap starts again and the rolled-over notice goes.
    T = myt("2026-12-23T08:00:30");
    await drainWaOutbox();
    assert.equal(row(q.id).status, "sent");
    assert.equal(calls.length, 4);
  });

  await test("[1] cap roll-over in the drain: approved waits day by day, failed after 3 days", async () => {
    fresh("2026-12-22T23:00:00");
    stub.state.settings.set("wa_new_number_cap", "0");
    const q = await waQueue("approved", num(30), greet("Roll", "AFL-030"), { refUserId: 30 });
    assert.equal(q.status, "queued");
    assert.equal(row(q.id).due_at, myt("2026-12-23T08:00:00"), "held to 08:00 first");
    for (const [day, next] of [["23", "24"], ["24", "25"], ["25", "26"]]) {
      T = myt(`2026-12-${day}T08:00:30`);
      const d = await drainWaOutbox();
      assert.equal(row(q.id).status, "queued", `still waiting on the ${day}th`);
      assert.equal(row(q.id).due_at, myt(`2026-12-${next}T08:00:00`));
      assert.equal(d.items[0].note, NOTE.capDefer);
    }
    assert.equal((await waStatesFor([30])).get(30).label, "dalam giliran (had harian — akan dihantar esok)");
    T = myt("2026-12-26T08:00:30");
    await drainWaOutbox();
    assert.equal(row(q.id).status, "failed");
    assert.equal(row(q.id).detail, "had harian dicapai 3 hari");
    assert.equal((await waStatesFor([30])).get(30).label, "tidak dihantar — had harian dicapai 3 hari");
    assert.equal(calls.length, 0);
  });

  await test("approval notice at 23:00 MYT → due 08:00, sent only from 08:00", async () => {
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
    const e = await waQueue("approved", num(11), greet("Raj", "AFL-011"));
    assert.equal(row(e.id).due_at, myt("2026-12-23T08:00:00"));
    fresh("2026-12-23T21:59:00");
    const l = await waQueue("approved", num(12), greet("Lin", "AFL-012"));
    assert.equal(row(l.id).due_at, T);
    T = myt("2026-12-23T22:01:00");
    const d = await drainWaOutbox();
    assert.equal(calls.length, 0);
    assert.equal(d.items[0].status, "held");
    assert.equal(row(l.id).due_at, myt("2026-12-24T08:00:00"));
  });

  await test("spacing: two new numbers go ≥ 20 s apart (one new number per run, random 20–60 s gate)", async () => {
    fresh();
    const a = await waQueue("approved", num(13), greet("N1", "AFL-013"));
    const b = await waQueue("approved", num(14), greet("N2", "AFL-014"));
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
    const k = await waQueue("approved", num(13), greet("N1", "AFL-013"));
    const c = await waQueue("approved", num(15), greet("N3", "AFL-015"));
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
    const early = await waQueue("approved", num(17), greet("Zed", "MNL-017")); // queued before the block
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

  await test("admin alert numbers: exempt from the cap, the hours and the identity line, never held", async () => {
    fresh("2026-12-22T23:30:00");
    stub.state.settings.set("wa_new_number_cap", "0");
    await notifyAdmins("Notification NLAffliateArmy\n\nPendaftaran Affiliate Baharu\n\nNama: Ali");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].form.number, ADMIN);
    assert.equal(firstLine(0), "Notification NLAffliateArmy", "admin first contact keeps the header");
    const adminRow = stub.state.outbox[0];
    assert.equal(adminRow.kind, "admin_alert");
    assert.equal(adminRow.status, "sent");
    const q = await waQueue("approved", ADMIN, "Notification NLAffliateArmy\n\nTahniah Admin.\n\nID login: HQNL");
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
    assert.equal(incidents("heal").length, 1);
  });

  await test("unknown device (HTTP 404) and gateway down: plain reasons; run stops", async () => {
    fresh();
    reply = () => ({ status: 404, body: { status: false, message: "unknown device_id" } });
    const r = await waSendNow("signup", num(20), greet("U", "AFL-020"));
    assert.equal(r.note, "device ID tidak dikenali");
    reply = () => ({ status: 502, body: null });
    await waQueue("approved", num(21), greet("V", "AFL-021"));
    await waQueue("approved", num(5), greet("W", "AFL-005"));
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

  await test("[3] first contact: 'NL Affiliate Army — <name>' (ref user / by phone / fallback); repeat keeps the text", async () => {
    fresh();
    user(40, "Farah Aina", "0100000040");
    user(41, "Hakim", "010-000 0041"); // stored raw, with separators
    user(42, "Bukan Penerima", "0100000088");
    user(44, "Nurul", "60100000044");
    // ref_user_id is the recipient → its name.
    await waSendNow("signup", "0100000040", greet("Farah Aina", "AFL-040"), { refUserId: 40 });
    assert.equal(firstLine(0), "NL Affiliate Army — Farah Aina");
    assert.ok(!calls[0].form.message.includes("Notification NLAffliateArmy"), "header replaced, not doubled");
    assert.equal(calls[0].form.message.split("\n")[2], "Terima kasih Farah Aina.");
    // ref_user_id is someone else's account → name found by phone (digits only, 0… form).
    await waSendNow("signup", num(41), greet("Hakim", "AFL-041"), { refUserId: 42 });
    assert.equal(firstLine(1), "NL Affiliate Army — Hakim");
    // Nobody on file → the generic line; a text without the header gets it prepended.
    await waSendNow("signup", num(43), "Terima kasih.\n\nID login: AFL-043");
    assert.equal(calls[2].form.message, "NL Affiliate Army — notifikasi akaun anda\n\nTerima kasih.\n\nID login: AFL-043");
    // A repeat contact keeps the text as it is.
    await waSendNow("signup", "0100000040", greet("Farah Aina", "AFL-040"), { refUserId: 40 });
    assert.equal(firstLine(3), "Notification NLAffliateArmy");
    // The drain path does the same, and the stored row keeps the original text.
    const q = await waQueue("approved", num(44),
      approval.approvedWa({ name: "Nurul", loginId: "AFL-044", role: "affiliate" }), { refUserId: 44 });
    T += 41_000; // past the 20–60 s gate the sign-ups opened
    await drainWaOutbox();
    assert.equal(row(q.id).status, "sent");
    assert.equal(firstLine(4), "NL Affiliate Army — Nurul");
    assert.ok(row(q.id).message.startsWith("Notification NLAffliateArmy"), "identity is applied at send, not stored");
  });

  await test("[2] removed kinds are gone; no remaining template carries a password", async () => {
    for (const name of ["welcomeMessage", "accountCreatedMessage", "affiliateAssignedMessage", "scheduleAlert",
      "resultsAlert", "sampleShippedMessage", "marketerContact"])
      assert.ok(!(name in wa), `lib/whatsapp no longer exports ${name}`);
    assert.ok(!fs.existsSync(path.join(repo, "lib/notify.ts")), "lib/notify.ts deleted");
    const texts = [
      approval.registeredPendingWa({ name: "Ali", loginId: "AFL-001" }),
      approval.approvedWa({ name: "Ali", loginId: "AFL-001", role: "affiliate" }),
      approval.approvedWa({ name: "Mira", loginId: "MNL-001", role: "marketer" }),
      approval.approvedWa({ name: "Kedai", loginId: "kedai01", role: "brand" }),
      wa.newRegistrationMessage({ role: "affiliate", name: "Ali", staffId: "AFL-001", phone: num(1), via: "daftar sendiri" }),
      brandSignup.newBrandSignupMessage({ name: "Kedai", loginId: "kedai01", phone: num(2) }),
      "Test dari NL Affiliate Army - WhatsApp notification sudah berfungsi.",
    ];
    for (const t of texts) {
      assert.ok(!/^\s*(password|kata laluan|pw)\s*[:=]/im.test(t), `no password line in: ${t.split("\n")[2]}`);
      assert.ok(!t.includes("•••"));
    }
  });

  await test("[4] daily total fuse: all but admin alerts wait for 08:00 tomorrow; one incident a day", async () => {
    fresh();
    stub.state.settings.set("wa_daily_total_cap", "2");
    const e = await waQueue("approved", num(65), greet("E", "AFL-065"), { refUserId: 65 }); // queued before the fuse
    assert.equal((await waSendNow("signup", num(61), greet("A", "AFL-061"))).status, "sent");
    assert.equal((await waSendNow("signup", num(62), greet("B", "AFL-062"))).status, "sent");
    // The drain meets the fuse: the queued notice moves to tomorrow 08:00.
    T += 1_000;
    const d = await drainWaOutbox();
    assert.equal(d.items[0].status, "held");
    assert.equal(d.items[0].note, NOTE.fuse);
    assert.equal(row(e.id).due_at, myt("2026-12-23T08:00:00"));
    assert.equal(incidents("wa_fuse").length, 1);
    // An immediate sign-up at the fuse: queued for tomorrow 08:00, said honestly.
    const c = await waSendNow("signup", num(63), greet("C", "AFL-063"), { refUserId: 63 });
    assert.equal(c.status, "queued");
    assert.equal(c.note, "dalam giliran (had harian keseluruhan)");
    assert.equal(row(c.id).immediate, true);
    assert.equal(row(c.id).due_at, myt("2026-12-23T08:00:00"));
    assert.equal((await waStatesFor([63])).get(63).label, "dalam giliran (had harian keseluruhan)");
    // A held approval at the fuse: moved there too.
    const q = await waQueue("approved", num(64), greet("D", "AFL-064"), { refUserId: 64 });
    assert.equal(q.status, "queued");
    assert.equal(row(q.id).due_at, myt("2026-12-23T08:00:00"));
    // Admin alerts pass the fuse.
    await notifyAdmins("Notification NLAffliateArmy\n\nPendaftaran Affiliate Baharu\n\nNama: C");
    assert.equal(calls.length, 3);
    assert.equal(calls[2].form.number, ADMIN);
    assert.equal(incidents("wa_fuse").length, 1, "tripped three times today, one incident");
    assert.equal(incidents("wa_fuse")[0].level, "red");
    assert.equal(stub.state.incidents.filter((i) => i.kind === "wa_fail").length, 0, "the fuse is not a gateway failure");
    // Tomorrow: two go (the fuse counts per MYT day), the third waits again → a new day's incident.
    T = myt("2026-12-23T08:00:30");
    await drainWaOutbox();
    assert.equal(row(e.id).status, "sent");
    assert.equal(row(c.id).status, "sent");
    assert.equal(row(q.id).status, "queued");
    assert.equal(row(q.id).due_at, myt("2026-12-24T08:00:00"));
    assert.deepEqual(incidents("wa_fuse").map((i) => i.data.key), ["wa_fuse:2026-12-22", "wa_fuse:2026-12-23"]);
  });

  await test("[5] cron: idle = ONE query (with the heartbeat); stuck sweep only when something is stuck", async () => {
    fresh();
    stub.state.queries = 0;
    const d = await drainWaOutbox({ heartbeat: "outbox:vercel" });
    assert.deepEqual(d, { recovered: 0, items: [] });
    assert.equal(stub.state.queries, 1);
    assert.deepEqual(stub.state.log, ["probe_hb"]);
    assert.equal(stub.state.heartbeat.get("outbox:vercel").n, 1);
    // A row held for later is not "due": still one query.
    await waQueue("approved", num(50), greet("Later", "AFL-050"));
    row(1).due_at = T + 3_600_000;
    stub.state.queries = 0;
    stub.state.log = [];
    await drainWaOutbox({ heartbeat: "outbox:vercel" });
    assert.equal(stub.state.queries, 1);
    assert.equal(stub.state.heartbeat.get("outbox:vercel").n, 2);
    // Without a heartbeat (tests / manual): the plain probe.
    stub.state.log = [];
    await drainWaOutbox();
    assert.deepEqual(stub.state.log, ["probe"]);
    // The heartbeat part failing never stops the drain: it falls back to the plain probe.
    stub.state.failTags.add("probe_hb");
    stub.state.log = [];
    await drainWaOutbox({ heartbeat: "outbox:vercel" });
    assert.deepEqual(stub.state.log, ["probe_hb", "probe"]);
    stub.state.failTags.clear();
    // Something stuck: the sweep runs (and only then).
    stub.state.outbox.push({
      id: ++stub.state.seq, kind: "signup", phone: num(51), message: greet("X", "AFL-051"), ref_user_id: null,
      immediate: true, due_at: T - 20 * 60_000, status: "sending", detail: null, msg_id: null, attempts: 1,
      sent_at: null, claimed_at: T - 20 * 60_000,
    });
    stub.state.log = [];
    const s = await drainWaOutbox({ heartbeat: "outbox:vercel" });
    assert.equal(s.recovered, 1);
    assert.ok(stub.state.log.includes("stuck"));
    assert.ok(!stub.state.log.includes("candidates"), "nothing due: no claim");
    assert.equal(calls.length, 0);
  });

  await test("[5] watchdog: messages waiting while the outbox heartbeat is stale → red heal_fail, hourly", async () => {
    fresh();
    const quiet = await outboxStallCheck();
    assert.equal(quiet.stalled, false, "nothing waiting: no alarm even without a heartbeat");
    await waQueue("approved", num(52), greet("W", "AFL-052"));
    row(1).due_at = T - 20 * 60_000;
    const a = await outboxStallCheck();
    assert.deepEqual(a, { stalled: true, waiting: 1, stuck: 0 });
    assert.equal(incidents("heal_fail").length, 1);
    assert.equal(incidents("heal_fail")[0].level, "red");
    assert.equal(incidents("heal_fail")[0].data.key, "wa_outbox:stalled");
    assert.ok(incidents("heal_fail")[0].title.startsWith("Cron wa-outbox tidak berjalan"));
    await outboxStallCheck();
    assert.equal(incidents("heal_fail").length, 1, "not again within the hour");
    T += 61 * 60_000;
    await outboxStallCheck();
    assert.equal(incidents("heal_fail").length, 2, "again after an hour");
    // A fresh heartbeat (the cron is running, just spacing / cap-bound): no alarm.
    stub.state.heartbeat.set("outbox:vercel", { src: "outbox:vercel", at: T - 60_000, n: 9 });
    assert.equal((await outboxStallCheck()).stalled, false);
    assert.equal(incidents("heal_fail").length, 2);
  });

  await test("[5] cron route: Bearer auth, vercel-cron heartbeat src, a throwing drain → 500 + one incident", async () => {
    fresh();
    stub.state.settings.set("cron_secret", SECRET);
    const req = (auth) => new Request("https://app.test/api/cron/wa-outbox", {
      headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), "user-agent": "vercel-cron/1.0" },
    });
    assert.equal((await cronRoute.GET(req(null))).status, 401);
    assert.equal((await cronRoute.GET(req("wrong-secret-0123456789"))).status, 401);
    const ok = await cronRoute.GET(req(SECRET));
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).ok, true);
    assert.equal(stub.state.heartbeat.get("outbox:vercel").n, 1);
    stub.state.failTags.add("probe_hb");
    stub.state.failTags.add("probe");
    const bad = await cronRoute.GET(req(SECRET));
    assert.equal(bad.status, 500);
    assert.equal((await bad.json()).ok, false);
    await cronRoute.GET(req(SECRET));
    const inc = incidents("heal_fail");
    assert.equal(inc.length, 1, "once an hour");
    assert.equal(inc[0].data.key, "wa_outbox:error");
    assert.equal(inc[0].level, "red");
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
    const later = new Date(now.getTime() + 20 * 3_600_000);
    assert.equal(waStateLabel({ status: "sent", detail: null }, now).label, "dihantar ke WhatsApp");
    assert.equal(waStateLabel({ status: "queued", detail: null, due_at: new Date(now.getTime() + 30_000) }, now).label, "dalam giliran");
    assert.equal(waStateLabel({ status: "queued", detail: null, due_at: later }, now).label, "dalam giliran (dihantar dari 08:00)");
    assert.equal(waStateLabel({ status: "queued", detail: "had harian — akan dihantar esok", due_at: later }, now).label, "dalam giliran (had harian — akan dihantar esok)");
    assert.equal(waStateLabel({ status: "queued", detail: "had harian keseluruhan", due_at: later }, now).label, "dalam giliran (had harian keseluruhan)");
    assert.equal(waStateLabel({ status: "skipped", detail: NOTE.cap }, now).label, "tidak dihantar — had harian dicapai");
    assert.equal(waStateLabel({ status: "failed", detail: NOTE.capDays }, now).label, "tidak dihantar — had harian dicapai 3 hari");
    assert.equal(waStateLabel({ status: "failed", detail: "device tidak bersambung · device not connected (****)" }, now).label, "tidak dihantar — device tidak bersambung");
    assert.equal(waStateLabel({ status: "failed", detail: "PeningBot tidak dapat dihubungi · network error" }, now).label, "tidak dihantar — PeningBot tidak dapat dihubungi");
  });

  await test("no log line carries a full phone number or the device id; every query understood", async () => {
    const full = logs.filter((l) => /60100000\d{3}/.test(l) || l.includes(DEVICE));
    assert.deepEqual(full, []);
    assert.deepEqual(stub.state.unknown, []);
  });

  for (const [s, n, e] of results) console.info(`${s}  ${n}${e ? `\n      ${e}` : ""}`);
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.info(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
