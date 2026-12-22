import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getSetting, setSetting } from "@/lib/settings";
import { deviceStatus, normalisePhone } from "@/lib/whatsapp";
import { waSendNow } from "@/lib/waOutbox";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_CAP = 20;
const DEFAULT_FUSE = 200;

async function numSetting(key: string, dflt: number): Promise<number> {
  const raw = ((await getSetting(key)) ?? "").trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
}

/**
 * Admin reads/sets the account WhatsApp device (WhatsApp (PeningBot) admin device; setting
 * `whacenter_device`, name kept) and the admin alert numbers, and can test it: the status check
 * asks PeningBot (/api/statusDevice, read-only); a test message is sent ONLY when the admin
 * presses Send test with a number (through the outbox, logged like every other send).
 */
export async function GET() {
  const user = await getSession();
  if (!user || user.role !== "admin")
    return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const saved = await getSetting("whacenter_device");
  const device = saved || process.env.WHACENTER_DEVICE_ID || "";
  return NextResponse.json({
    device_set: !!device,
    device_hint: device ? `****${device.slice(-6)}` : "",
    source: saved ? "admin" : device ? "env" : "none",
    admin_notify: (await getSetting("admin_notify")) || "",
    new_number_cap: await numSetting("wa_new_number_cap", DEFAULT_CAP),
    daily_total_cap: await numSetting("wa_daily_total_cap", DEFAULT_FUSE),
  });
}

export async function POST(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "admin")
    return NextResponse.json({ error: "Admin only." }, { status: 403 });

  const body = await req.json().catch(() => ({}));

  // A status check proves PeningBot knows the device and it is connected; a send (only when a
  // number is given) proves it delivers to WhatsApp.
  if (body.action === "test") {
    const device = String(body.device || "").trim() || undefined;
    const status = await deviceStatus(device);
    if (body.phone && status.ok) {
      const sent = await waSendNow(
        "admin_test",
        String(body.phone),
        "Test dari NL Affiliate Army - WhatsApp notification sudah berfungsi."
      );
      return NextResponse.json({ status, sent, to: normalisePhone(String(body.phone)) });
    }
    return NextResponse.json({ status });
  }

  // Save the device (blank keeps the existing one) and/or the admin notify list.
  if (typeof body.device === "string" && body.device.trim()) {
    await setSetting("whacenter_device", body.device.trim());
  }
  if (typeof body.admin_notify === "string") {
    await setSetting("admin_notify", body.admin_notify.trim());
  }
  return NextResponse.json({ ok: true });
}
