import { getSetting } from "@/lib/settings";
import { safeWaText, waGateway } from "@/lib/waGateway";

/**
 * Account WhatsApp messages through the PeningBot gateway (Baileys), the same gateway the LIVE
 * group reports use (base URL: lib/waGateway.ts). api.whacenter.com is gone (expired, 401).
 *
 * The device is the `whacenter_device` setting (name kept): the PeningBot admin device.
 * POST {base}/api/send, form device_id + number (digits with country code, no "+") + message;
 * no api_key. Success = HTTP 200 {"status":true,"data":{"id":…}}. Failures are mostly HTTP 200
 * with status:false ("device not connected (…)", "device is starting — retry …", "send failed: …",
 * "number required"); HTTP 404 "unknown device_id" = wrong id. So we branch on `status`, never on
 * the HTTP code. A true result means "accepted by the WhatsApp gateway" (dihantar ke WhatsApp),
 * not "delivered".
 *
 * sendWhatsApp() is the raw transport: ONE attempt, no retry (a send is not idempotent — a
 * timeout has an unknown outcome). Callers must not use it directly: every account message goes
 * through lib/waOutbox.ts (daily new-number cap, spacing, 08:00–22:00, one retry, the log).
 *
 * Every send is best-effort: a notification failing must never break the action that triggered
 * it. Approving an affiliate or shipping a sample is the real work — the message is a courtesy
 * on top. The device id and the full number never appear in a result or a log line.
 */

/** The gateway may hold a send ~25 s while a device reconnects. */
export const SEND_TIMEOUT_MS = 30_000;

export async function whatsappDeviceId(): Promise<string> {
  return (
    (await getSetting("whacenter_device")) ||
    process.env.WHACENTER_DEVICE_ID ||
    ""
  );
}

/**
 * Normalise a Malaysian number to the gateway's expected form (digits, country code, no "+").
 * "0123456789" -> "60123456789"; "+60 12-345 6789" -> "60123456789".
 */
export function normalisePhone(raw?: string | null): string {
  if (!raw) return "";
  let n = String(raw).replace(/[^0-9]/g, "");
  if (!n) return "";
  if (n.startsWith("60")) return n;
  if (n.startsWith("0")) return `60${n.slice(1)}`;
  return n;
}

/** A number as it may appear in a log line or a stored note: the last 4 digits only. */
export function phoneTail(n: string | null | undefined): string {
  const d = String(n ?? "").replace(/\D/g, "");
  return d ? `…${d.slice(-4)}` : "-";
}

/**
 * How one gateway attempt ended:
 *   sent           accepted by the WhatsApp gateway (msgId = its message id)
 *   retry          "device not connected" / "device is starting" — nothing was sent; may retry once
 *   timeout        no answer in time — the outcome is UNKNOWN, never retried
 *   blocked        WhatsApp 403 / forbidden for this number — stop messaging it
 *   unknown_device the gateway does not know the device id (HTTP 404 / old-WhaCenter fall-through)
 *   unreachable    the gateway could not be reached / answered with an HTTP error page
 *   no_device      no device id set;  no_phone: no number;  failed: any other status:false
 */
export type SendOutcome =
  | "sent" | "retry" | "timeout" | "blocked" | "unknown_device" | "unreachable"
  | "no_device" | "no_phone" | "failed";

export type SendResult = {
  ok: boolean;
  outcome: SendOutcome;
  msgId?: string | null;
  /** Not attempted (no device / no number). */
  skipped?: string;
  /** The gateway's own words, device id and number masked. */
  error?: string;
};

/** One send through PeningBot. Never throws. Raw transport — use lib/waOutbox.ts instead. */
export async function sendWhatsApp(
  phone: string | null | undefined,
  message: string
): Promise<SendResult> {
  const device = await whatsappDeviceId();
  if (!device) return { ok: false, outcome: "no_device", skipped: "No WhatsApp device configured." };

  const number = normalisePhone(phone);
  if (!number) return { ok: false, outcome: "no_phone", skipped: "No phone number on this account." };

  const mask = (s: string) => s.replaceAll(device, "****").replaceAll(number, phoneTail(number));
  try {
    const res = await fetch(`${await waGateway()}/api/send`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ device_id: device, number, message: safeWaText(message) }).toString(),
      // A courtesy message must never hold a request open forever.
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      cache: "no-store",
    });
    const j = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: { id?: unknown } } | null;
    if (j?.status === true) {
      const id = j.data?.id;
      return { ok: true, outcome: "sent", msgId: id == null ? null : String(id).slice(0, 120) };
    }
    const msg = mask(String(j?.message ?? `HTTP ${res.status}`)).slice(0, 200);
    if (res.status === 404 || /unknown device|invalid api key|expired/i.test(msg))
      return { ok: false, outcome: "unknown_device", error: msg };
    if (/not connected|is starting/i.test(msg)) return { ok: false, outcome: "retry", error: msg };
    if (/\b403\b|forbidden/i.test(msg)) return { ok: false, outcome: "blocked", error: msg };
    if (!j) return { ok: false, outcome: "unreachable", error: msg };
    return { ok: false, outcome: "failed", error: msg };
  } catch (e: any) {
    // A timeout may still have been delivered — never retried (the gateway send is not idempotent).
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return timeout
      ? { ok: false, outcome: "timeout", error: "timeout (tidak diulang)" }
      : { ok: false, outcome: "unreachable", error: "network error" };
  }
}

export type DeviceStatus = {
  ok: boolean;
  /** false = the gateway does not know this device id. */
  known: boolean;
  status?: string;
  /** Last 4 digits of the device's WhatsApp number. */
  number_tail?: string;
  error?: string;
};

/**
 * Gateway status of the account device (read-only, sends nothing): GET {base}/api/statusDevice,
 * same reading as lib/liveWaReport.ts deviceStatus. Used by the admin WhatsApp test.
 */
export async function deviceStatus(deviceId?: string): Promise<DeviceStatus> {
  const device = deviceId || (await whatsappDeviceId());
  if (!device) return { ok: false, known: false, error: "Device ID belum ditetapkan" };
  try {
    const q = new URLSearchParams({ device_id: device });
    const res = await fetch(`${await waGateway()}/api/statusDevice?${q}`, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
    const j = (await res.json().catch(() => null)) as any;
    const msg = String(j?.message ?? `HTTP ${res.status}`).replaceAll(device, "****").slice(0, 160);
    if (res.status === 404 || /invalid api key|expired|unknown device/i.test(msg))
      return { ok: false, known: false, error: "device ID tidak dikenali oleh PeningBot" };
    if (!j?.status) return { ok: false, known: true, error: msg };
    const nomor = String(j.data?.nomor ?? "").replace(/\D/g, "");
    return { ok: true, known: true, status: String(j.data?.status ?? ""), number_tail: nomor ? nomor.slice(-4) : undefined };
  } catch {
    return { ok: false, known: true, error: "PeningBot tidak dapat dihubungi" };
  }
}

/* ── Message templates ─────────────────────────────────── */

/**
 * Every automated message opens the same way, so a recipient can tell at a
 * glance that it came from the system rather than from a person.
 */
const HEADER = "Notification NLAffliateArmy";
const LOGIN_URL = "https://www.nlaffliatearmy.com/login";

function compose(...blocks: (string | string[])[]) {
  const lines: string[] = [HEADER, ""];
  for (const b of blocks) lines.push(...(Array.isArray(b) ? b : [b]));
  return lines.join("\n");
}

export function welcomeMessage(name: string) {
  return compose([
    `Selamat Datang ${name}`,
    "",
    "Anda Sudah Boleh Akses kepada Sistem",
    "",
    LOGIN_URL,
  ]);
}

/**
 * Sent when an account is provisioned. The staff member never chose a Staff ID
 * or a password, so the account is unusable unless we hand both over.
 */
export function accountCreatedMessage(opts: {
  name: string; staffId: string; password: string;
}) {
  return compose([
    `Selamat Datang ${opts.name}`,
    "",
    "Akaun anda sudah dibuka. Butiran log masuk:",
    "",
    `ID Staff: ${opts.staffId}`,
    `Password: ${opts.password}`,
    "",
    `Link login: ${LOGIN_URL}`,
    "",
    "Sila tukar password anda selepas log masuk.",
  ]);
}

/* ── Admin alerts ──────────────────────────────────────── */

/**
 * The admin numbers to alert. Stored as a comma/space separated list in the
 * `admin_notify` setting so HQ can watch more than one phone.
 */
export async function adminNotifyNumbers(): Promise<string[]> {
  const raw = (await getSetting("admin_notify")) || "";
  const seen = new Set<string>();
  for (const part of raw.split(/[,;\s]+/)) {
    const n = normalisePhone(part);
    if (n) seen.add(n);
  }
  return [...seen];
}

// notifyAdmins() lives in lib/waOutbox.ts (immediate, logged, exempt from the cap and the hours).

/** Alert HQ that a new account exists, and how it was created. */
export function newRegistrationMessage(opts: {
  role: "marketer" | "affiliate";
  name: string;
  staffId: string;
  phone?: string | null;
  via: string; // e.g. "daftar sendiri di website", "didaftar oleh MarketerA"
}) {
  const roleLabel = opts.role === "marketer" ? "Marketer" : "Affiliate";
  return compose([
    `Pendaftaran ${roleLabel} Baharu`,
    "",
    `Nama: ${opts.name}`,
    `ID Staff: ${opts.staffId}`,
    `Phone: ${opts.phone || "-"}`,
    `Cara: ${opts.via}`,
    "",
    "Sila semak di Admin Console.",
  ]);
}

/* ── Marketer alerts ───────────────────────────────────── */

/** Tell a marketer that admin just handed them a new affiliate to set up. */
export function affiliateAssignedMessage(opts: {
  affiliateName: string; affiliateStaffId?: string | null;
}) {
  return compose([
    "Affiliate Baharu Ditugaskan",
    "",
    `Anda baru sahaja diberikan affiliate:`,
    `${opts.affiliateName}${opts.affiliateStaffId ? ` (${opts.affiliateStaffId})` : ""}`,
    "",
    "Sila set up akaun mereka dan tekan Activate supaya mereka boleh log masuk.",
    "",
    LOGIN_URL,
  ]);
}

/**
 * The marketer's phone, looked up from any affiliate of theirs.
 *
 * Returned as null when unassigned or when the marketer has no number on
 * file, so callers can skip quietly rather than guess.
 */
export async function marketerContact(affiliateId: number) {
  const { default: db } = await import("@/lib/db");
  return db
    .prepare(
      `SELECT m.id AS marketer_id, m.name AS marketer_name, m.phone AS marketer_phone, a.name AS affiliate_name
         FROM users a JOIN users m ON m.id = a.marketer_id
        WHERE a.id = ?`
    )
    .get<{ marketer_id: number; marketer_name: string; marketer_phone: string | null; affiliate_name: string }>(
      affiliateId
    );
}

export type LiveSummary = {
  affiliate: string;
  brand?: string | null;
  profile?: string | null;
  date: string;
  start?: string | null;
  end?: string | null;
  note?: string | null;
};

function summaryLines(s: LiveSummary): string[] {
  const lines = [`Affiliate: ${s.affiliate}`];
  if (s.brand) lines.push(`Brand: ${s.brand}`);
  if (s.profile) lines.push(`Profile: ${s.profile}`);
  lines.push(`Tarikh: ${s.date}`);
  if (s.start) lines.push(`Masa: ${s.start}${s.end ? ` - ${s.end}` : ""}`);
  if (s.note) lines.push(`Nota: ${s.note}`);
  return lines;
}

/** Told to the marketer when an affiliate books, changes or drops a live. */
export function scheduleAlert(
  kind: "created" | "updated" | "deleted",
  s: LiveSummary
) {
  const head = {
    created: "Jadual Live Baru",
    updated: "Jadual Live Dikemaskini",
    deleted: "Jadual Live Dipadam",
  }[kind];
  return compose([head, "", ...summaryLines(s)]);
}

/** Told to the marketer when results land, with the figures that arrived. */
export function resultsAlert(
  s: LiveSummary,
  r: {
    gmv?: number | null;
    viewers?: number | null;
    items_sold?: number | null;
    duration?: string | null;
    title?: string | null;
  }
) {
  const lines = [HEADER, "", "Screenshot Live Dimuat Naik", ""];
  if (r.title) lines.push(`Live: ${r.title}`);
  lines.push(...summaryLines(s), "");
  lines.push(`GMV: ${r.gmv != null ? `RM${r.gmv}` : "-"}`);
  lines.push(`Viewers: ${r.viewers ?? "-"}`);
  lines.push(`Items Sold: ${r.items_sold ?? "-"}`);
  lines.push(`Duration: ${r.duration || "-"}`);
  return lines.join("\n");
}

export function sampleShippedMessage(opts: {
  brand?: string | null;
  products: string[];
  courier?: string | null;
  tracking?: string | null;
  link?: string | null;
}) {
  const lines = [HEADER, "", "Request Sample Anda Sudah Dihantar", ""];
  if (opts.brand) lines.push(`Brand: ${opts.brand}`);
  if (opts.products.length)
    lines.push(`Produk: ${opts.products.join(", ")}`);
  if (opts.tracking)
    lines.push(
      `Tracking: ${opts.courier ? `${opts.courier} — ` : ""}${opts.tracking}`
    );
  if (opts.link) lines.push(`Link: ${opts.link}`);
  return lines.join("\n");
}
