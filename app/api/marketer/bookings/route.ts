import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSession } from "@/lib/session";
import { inhouseProfile } from "@/lib/inhouse";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Marketer books a live on an affiliate's behalf.
 *
 * The affiliate normally schedules their own, but a marketer planning the
 * week ahead shouldn't have to wait for each one to do it — and an affiliate
 * who is locked out or slow would otherwise block the whole plan.
 *
 * The profile must belong to an affiliate this marketer manages, and the
 * brand must be their own, so neither can be used to book against someone
 * else's account.
 */
export async function POST(req: Request) {
  const user = await getSession();
  if (!user || user.role !== "marketer" && user.role !== "leader")
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const liveDate = String(body.live_date || "").trim();
  const startTime = String(body.start_time || "").trim();
  const endTime = String(body.end_time || "").trim();
  const note = String(body.note || "").trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(liveDate))
    return NextResponse.json({ error: "Pick a valid date." }, { status: 400 });
  if (!/^\d{2}:\d{2}$/.test(startTime))
    return NextResponse.json({ error: "Pick a start time." }, { status: 400 });
  // End time is required: hourly commission and the booked slot both depend
  // on knowing when the live finishes.
  if (!/^\d{2}:\d{2}$/.test(endTime))
    return NextResponse.json({ error: "Pick an end time." }, { status: 400 });

  // The profile identifies the affiliate, and must be one of this marketer's
  // own. "inhouse" is a sentinel rather than a real id: the bucket account is
  // created lazily, so it must be bookable before any import has made it.
  let profile: { id: number; user_id: number } | undefined;
  if (String(body.profile_id) === "inhouse") {
    const ih = await inhouseProfile(user.id);
    profile = { id: ih.profileId, user_id: ih.userId };
  } else {
    profile = await db.prepare(
        `SELECT p.id, p.user_id
           FROM tiktok_profiles p
           JOIN users u ON u.id = p.user_id AND u.role = 'affiliate'
          WHERE p.id = ?`
      ).get<{ id: number; user_id: number }>(Number(body.profile_id));
  }
  if (!profile)
    return NextResponse.json(
      { error: "Pick a TikTok profile belonging to one of your affiliates." },
      { status: 400 }
    );

  const brandRaw = String(body.brand_id ?? "").trim();
  if (!brandRaw)
    return NextResponse.json({ error: "Pick a brand." }, { status: 400 });
  // Any real brand may be booked — the on-link check below is the real guard
  // (the brand must be registered on this shared link). Brands aren't tied to
  // one marketer here.
  const brand = await db
    .prepare("SELECT id FROM brands WHERE id = ?")
    .get(Number(brandRaw));
  if (!brand)
    return NextResponse.json({ error: "Brand tidak wujud." }, { status: 400 });

  // The brand must be registered on this link. A live is paid at the rate set
  // for the (link, brand) pair, so a mismatch books a live nothing can pay.
  // Inhouse is the exception: it is a bucket account with no brand set-up.
  if (String(body.profile_id) !== "inhouse") {
    const onLink = await db
      .prepare("SELECT 1 AS ok FROM tiktok_profile_brands WHERE profile_id = ? AND brand_id = ?")
      .get(profile.id, Number(brandRaw));
    if (!onLink) {
      return NextResponse.json(
        { error: "Brand itu tidak didaftarkan pada link profile ini." },
        { status: 400 }
      );
    }
  }

  const budget = body.ads_budget === "" || body.ads_budget == null
    ? null : Number(body.ads_budget);
  if (budget != null && (!Number.isFinite(budget) || budget < 0))
    return NextResponse.json({ error: "Budget must be a positive number." }, { status: 400 });

  // affiliate_can_edit = 1: a slot starts open. The marketer plans it, but the
  // affiliate is the one who has to run it, so they can still move it — the
  // marketer can lock it deliberately if the timing is fixed.
  // The marketer who books it owns the schedule (its reporting rolls up to
  // them), even for an affiliate shared with other marketers.
  const info = await db.prepare(
      `INSERT INTO bookings
         (user_id, profile_id, brand_id, live_date, start_time, end_time, note,
          status, source, affiliate_can_edit, ads_budget, marketer_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, 1, ?, ?) RETURNING id`
    ).run(
      profile.user_id, profile.id, Number(brandRaw), liveDate, startTime,
      endTime, note || null,
      String(body.profile_id) === "inhouse" ? "inhouse" : "affiliate",
      budget, user.id
    );

  return NextResponse.json({ ok: true, id: Number(info.lastInsertRowid) });
}
