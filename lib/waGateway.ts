import { getSetting } from "@/lib/settings";

/**
 * The PeningBot WhatsApp gateway (Baileys). One base URL for everything that talks to it: the
 * LIVE group reports (lib/liveWaReport.ts) and the account messages (lib/whatsapp.ts →
 * lib/waOutbox.ts). Kept tiny on purpose so account code does not pull in the report engine.
 *
 * Base URL: setting `peningbot_wa_url`, then env PENINGBOT_WA_URL, then the default below.
 */

export const WA_GATEWAY_DEFAULT = "https://dev-muse-automaton-production.up.railway.app";

export async function waGateway(): Promise<string> {
  return ((await getSetting("peningbot_wa_url")) || process.env.PENINGBOT_WA_URL || WA_GATEWAY_DEFAULT).replace(/\/+$/, "");
}

/** The gateway turns "[BUTTON:" / "[LINK:" into WhatsApp buttons — never let account text produce them. */
export const safeWaText = (s: string) => s.replace(/\[(?=\s*(BUTTON|LINK)\s*:)/gi, "(");
