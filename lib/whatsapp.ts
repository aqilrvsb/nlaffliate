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
 * it. Registering or approving is the real work — the message is a courtesy on top. The device
 * id and the full number never appear in a result or a log line.
 *
 * Owner decision (22 Dec 2026, "hapuskan"): only four account messages remain — the sign-up
 * confirmation, the admin "Pendaftaran … Baharu" alert, the approval notice, the admin's test.
 * Login details, "sistem sedia", assignment, sample-shipped and schedule / results alerts were
 * removed (no template, no send).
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

function compose(...blocks: (string | string[])[]) {
  const lines: string[] = [HEADER, ""];
  for (const b of blocks) lines.push(...(Array.isArray(b) ? b : [b]));
  return lines.join("\n");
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
