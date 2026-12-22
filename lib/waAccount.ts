import db from "@/lib/db";
import { sendWhatsApp, type SendResult } from "@/lib/whatsapp";
import { getSetting, setSetting } from "@/lib/settings";
import { addIncident } from "@/lib/dbHealth";

/**
 * Account messages (sign-up received, approval) go through lib/whatsapp.ts,
 * which is best-effort: a failed send never undoes anything, so on its own a
 * dead WhatsApp service would fail silently. This wrapper keeps the outcome of
 * the latest send (setting wa_account_health) so the admin approvals tab can
 * say "notifications are not working", and opens a "wa_fail" incident in
 * Kesihatan sistem — at most one every 6 hours, so a dead service does not
 * flood it.
 */

const KEY = "wa_account_health";
const INCIDENT_EVERY_H = 6;

export type WaHealth = { ok: boolean; at: string; reason: string | null };

/** The failure in plain words for an admin (never the gateway's raw JSON). */
export function waFailReason(note: string | null | undefined): string {
  const n = String(note ?? "");
  if (/expired/i.test(n)) return "perkhidmatan WhatsApp tamat tempoh";
  if (/No WhatsApp device/i.test(n)) return "tiada peranti WhatsApp ditetapkan";
  return "gagal dihantar";
}

export async function sendAccountWa(phone: string | null | undefined, message: string): Promise<SendResult> {
  let res: SendResult;
  try {
    res = await sendWhatsApp(phone, message);
  } catch (e: any) {
    res = { ok: false, error: String(e?.message || e) };
  }
  // A registrant without a phone says nothing about the WhatsApp service.
  if (!res.ok && /No phone number/i.test(res.skipped || "")) return res;
  try {
    const reason = res.ok ? null : waFailReason(res.error || res.skipped);
    await setSetting(KEY, JSON.stringify({ ok: res.ok, at: new Date().toISOString(), reason }));
    if (!res.ok) {
      const recent = await db
        .prepare(`SELECT 1 AS x FROM system_incidents WHERE kind = 'wa_fail' AND at > now() - make_interval(hours => ?)`)
        .get(INCIDENT_EVERY_H);
      if (!recent)
        await addIncident("wa_fail", `Notifikasi WhatsApp akaun gagal: ${reason}`, {
          detail: "Mesej pendaftaran / kelulusan tidak sampai. Semak Menunggu kelulusan secara berkala dan maklumkan pendaftar secara manual.",
        });
    }
  } catch {
    /* health bookkeeping is best-effort too */
  }
  return res;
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
