import db from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { addIncident } from "@/lib/dbHealth";
import type { WaKind, WaResult } from "@/lib/waOutbox";

/**
 * Account messages (sign-up received, admin alert, approval, the admin's test) go through the PeningBot
 * gateway via lib/waOutbox.ts, which is best-effort: a failed send never undoes anything, so on
 * its own a dead WhatsApp device would fail silently. The outbox reports every final gateway
 * outcome here (recordWaHealth): the latest one is kept (setting wa_account_health) so the admin
 * approvals tab can say "notifications are not working", and a failure opens a "wa_fail" incident
 * in Kesihatan sistem — at most one every 6 hours, so a dead device does not flood it.
 *
 * A daily-cap skip / wait or the daily total fuse is NOT a gateway failure: it shows in the
 * approvals tab (and the fuse as its own 'wa_fuse' incident), never here.
 */

const KEY = "wa_account_health";
const INCIDENT_EVERY_H = 6;

export type WaHealth = { ok: boolean; at: string; reason: string | null };

/** Plain-words reasons, in this order (an outbox detail is "<reason> · <gateway words>"). */
const REASONS: [RegExp, string][] = [
  [/dicapai 3 hari/i, "had harian dicapai 3 hari"],
  [/keseluruhan/i, "had harian keseluruhan dicapai"],
  [/had harian|\bcap\b/i, "had harian nombor baru dicapai"],
  [/disekat|\b403\b|forbidden/i, "nombor disekat (403)"],
  [/timeout|timed out/i, "dihantar tetapi hasil tidak diketahui (timeout)"],
  [/hasil tidak diketahui/i, "hasil tidak diketahui (tidak diulang)"],
  // The gateway forwards an id it does not know to the old WhaCenter API ("Invalid API Key",
  // "Account Already Expired") or 404s: either way the device id is wrong.
  [/tidak dikenali|unknown device|invalid api key|expired|\b404\b/i, "device ID tidak dikenali"],
  [/tidak bersambung|not connected|is starting/i, "device tidak bersambung"],
  [/tiada peranti|No WhatsApp device|belum ditetapkan/i, "tiada peranti WhatsApp ditetapkan"],
  [/tidak dapat dihubungi|network|fetch failed|ECONN|HTTP 5\d\d/i, "PeningBot tidak dapat dihubungi"],
  [/pautan sahaja/i, "mesej pertama tidak boleh pautan sahaja"],
];

/** The failure in plain words for an admin (never the gateway's raw JSON). */
export function waFailReason(note: string | null | undefined): string {
  const n = String(note ?? "");
  for (const [re, reason] of REASONS) if (re.test(n)) return reason;
  return "gagal dihantar";
}

/** Called by lib/waOutbox.ts after every final gateway outcome. Never throws. */
export async function recordWaHealth(ok: boolean, reason: string | null): Promise<void> {
  try {
    await setSetting(KEY, JSON.stringify({ ok, at: new Date().toISOString(), reason: ok ? null : reason }));
    if (!ok) {
      const recent = await db
        .prepare(`SELECT 1 AS x FROM system_incidents WHERE kind = 'wa_fail' AND at > now() - make_interval(hours => ?)`)
        .get(INCIDENT_EVERY_H);
      if (!recent)
        await addIncident("wa_fail", `Notifikasi WhatsApp akaun gagal: ${reason ?? "gagal dihantar"}`, {
          detail: "Mesej akaun (pendaftaran / kelulusan / notis) tidak dihantar ke WhatsApp (PeningBot). Semak Menunggu kelulusan secara berkala dan maklumkan pendaftar secara manual.",
        });
    }
  } catch {
    /* health bookkeeping is best-effort too */
  }
}

/**
 * An account message to one person, through the outbox (lib/waOutbox.ts):
 *   default          immediate — the person just acted (sign-up confirmation): sent in this
 *                    request (30 s), one queued retry if the device is not connected
 *   { held: true }   a notice to someone who did not just act (approval): queued, sent by the
 *                    drain between 08:00 and 22:00 MYT, cap and spacing applied
 */
export async function sendAccountWa(
  phone: string | null | undefined,
  message: string,
  opts: { kind?: WaKind; refUserId?: number | null; held?: boolean } = {}
): Promise<WaResult> {
  // Loaded on use: lib/waOutbox imports this file for the health bookkeeping.
  const { waQueue, waSendNow } = await import("@/lib/waOutbox");
  return opts.held
    ? waQueue(opts.kind ?? "approved", phone, message, { refUserId: opts.refUserId })
    : waSendNow(opts.kind ?? "signup", phone, message, { refUserId: opts.refUserId });
}

/** The latest account-message outcome, or null when none was recorded yet. */
export async function waHealth(): Promise<WaHealth | null> {
  try {
    const raw = await getSetting(KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    return { ok: !!j.ok, at: String(j.at || ""), reason: j.reason ?? null };
  } catch {
    return null;
  }
}
