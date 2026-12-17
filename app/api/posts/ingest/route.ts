import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getSetting } from "@/lib/settings";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

/**
 * Machine-to-machine ingest: PeningLab pushes a finished video here and
 * assigns it to an affiliate. Shows up in that affiliate's Pending Post.
 *
 *   POST /api/posts/ingest
 *   Authorization: Bearer <ingest_key>
 *
 * Accepts PeningLab's NATIVE shape:
 *   {
 *     "staff_id": "AFL-009",             // ID Staff — replaces email
 *     "output_url": "https://.../out.mp4",
 *     "caption": "…",
 *     "metadata": {
 *       "cover_title": "RAMAI BELI?",
 *       "cover_subtitle": "PATUTLAH RAMBUT DAH TAK GUGUR",
 *       "cover_thumbnail_url": "https://.../cover.png"
 *     },
 *     "date": "2026-07-21",              // optional, defaults to today (KL)
 *     "source_id": "peninglab-history-id" // optional, prevents duplicates
 *   }
 *
 * Flat aliases also work: affiliate_staff_id/affiliate_id, video_url,
 * cover_title/cover_subtitle/cover_thumbnail_url, post_date.
 * tiktok_url starts NULL and status starts 'pending'.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function ingestKey() {
  return (await getSetting("ingest_key")) || process.env.INGEST_API_KEY || "";
}

function bearer(req: Request) {
  return (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
}

/**
 * GET /api/posts/ingest
 *
 * Without a key: returns the contract, so PeningLab can self-serve the spec.
 * With a valid key:
 *   • ?staff_id=AFL-009 (or ?affiliate_id=12) → single lookup: PeningLab enters
 *     just the ID Staff and gets back { id, name, staff_id, phone } to save.
 *   • no query → the full affiliate roster (id + name + staff_id + phone) so
 *     PeningLab can map a video to the right account before pushing it.
 */
export async function GET(req: Request) {
  const spec = {
    endpoint: "POST /api/posts/ingest",
    auth: "Authorization: Bearer <INGEST_API_KEY>",
    content_type: "application/json",
    lookup: "GET /api/posts/ingest?staff_id=AFL-009  → { ok, affiliate: { id, name, staff_id, phone } }",
    body: {
      staff_id: "AFL-009  (required — ID Staff; or affiliate_id)",
      output_url: "https://.../video.mp4  (required)",
      caption: "TikTok caption (optional)",
      metadata: {
        cover_title: "RAMAI BELI? (optional)",
        cover_subtitle: "PATUTLAH RAMBUT DAH TAK GUGUR (optional)",
        cover_thumbnail_url: "https://.../cover.png (optional)",
      },
      date: "YYYY-MM-DD (optional, defaults to today in Asia/Kuala_Lumpur)",
      source_id: "peninglab history id (optional but recommended — makes retries idempotent)",
    },
    responses: {
      "200": '{ "ok": true, "id": 123 }  — or { "ok": true, "id": 123, "duplicate": true }',
      "400": "video link missing",
      "401": "bad ingest key",
      "404": "affiliate not found for that staff_id/id",
      "503": "ingest key not configured",
    },
    notes: [
      "The post lands in the affiliate's Pending Post tab with status 'pending'.",
      "Once the affiliate pastes the TikTok link, it moves itself to Done Post.",
      "Send source_id so a network retry cannot create a duplicate post.",
    ],
  };

  const key = await ingestKey();
  if (!key || bearer(req) !== key) {
    return NextResponse.json({ ok: true, spec });
  }

  // Single-affiliate lookup: PeningLab types only the ID Staff and gets the
  // name + WhatsApp number back to store on its side. `phone` is the canonical
  // WhatsApp number (60XXXXXXXXX).
  const url = new URL(req.url);
  const lookupStaff = String(url.searchParams.get("staff_id") ?? "").trim().toUpperCase();
  const lookupId = url.searchParams.get("affiliate_id") ?? url.searchParams.get("id");
  if (lookupStaff || lookupId) {
    const affiliate = lookupId
      ? await db.prepare("SELECT id, name, staff_id, phone FROM users WHERE id = ? AND role = 'affiliate'").get(lookupId)
      : await db.prepare("SELECT id, name, staff_id, phone FROM users WHERE staff_id = ? AND role = 'affiliate'").get(lookupStaff);
    if (!affiliate) {
      return NextResponse.json(
        { ok: false, error: "Affiliate not found for that staff_id/id." },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true, affiliate });
  }

  // Full roster keyed by staff_id — email is no longer collected, so PeningLab
  // maps a video to the right account by ID Staff (AFL-###). Includes the
  // WhatsApp number so an import fills name + phone in one shot.
  const affiliates = await db
    .prepare("SELECT id, name, staff_id, phone FROM users WHERE role = 'affiliate' ORDER BY name")
    .all();

  return NextResponse.json({ ok: true, spec, affiliates });
}

export async function POST(req: Request) {
  const key = await ingestKey();
  if (!key) {
    return NextResponse.json(
      { error: "Ingest key not configured. Set it in Admin → Integrations." },
      { status: 503 }
    );
  }

  if (bearer(req) !== key) {
    return NextResponse.json({ error: "Invalid ingest key." }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) || {};
  const meta = body.metadata || {};

  // Accept both PeningLab's native keys and our flat aliases. The affiliate is
  // identified by ID Staff now that email is gone.
  const staff_id = String(body.staff_id || body.affiliate_staff_id || "").trim().toUpperCase();
  const affiliate_id = body.affiliate_id;
  const video_url = body.output_url || body.video_url;
  const caption = body.caption;
  const cover_title = meta.cover_title ?? body.cover_title;
  const cover_subtitle = meta.cover_subtitle ?? body.cover_subtitle;
  const cover_thumbnail_url = meta.cover_thumbnail_url ?? body.cover_thumbnail_url;
  const post_date = body.date || body.post_date;
  const source_id = body.source_id;

  if (!video_url) {
    return NextResponse.json(
      { error: "Video link required (output_url / video_url)." },
      { status: 400 }
    );
  }

  // Resolve the affiliate by ID Staff (preferred) or internal id.
  const affiliate = affiliate_id
    ? await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'affiliate'").get(affiliate_id)
    : staff_id
      ? await db.prepare("SELECT id FROM users WHERE staff_id = ? AND role = 'affiliate'").get(staff_id)
      : null;

  if (!affiliate) {
    return NextResponse.json(
      { error: "Affiliate not found (pass staff_id or affiliate_id)." },
      { status: 404 }
    );
  }

  // Idempotent on source_id so a retry from PeningLab can't double-post.
  if (source_id) {
    const dupe = await db.prepare("SELECT id FROM posts WHERE source_id = ?")
      .get(source_id) as any;
    if (dupe) {
      return NextResponse.json({ ok: true, id: dupe.id, duplicate: true });
    }
  }

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());

  const info = await db.prepare(
      `INSERT INTO posts
         (user_id, post_date, video_url, caption, cover_title, cover_subtitle,
          cover_thumbnail_url, tiktok_url, status, source_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?) RETURNING id`
    )
    .run(
      (affiliate as any).id,
      post_date || today,
      video_url,
      caption || null,
      cover_title || null,
      cover_subtitle || null,
      cover_thumbnail_url || null,
      source_id || null
    );

  return NextResponse.json({ ok: true, id: Number(info.lastInsertRowid) });
}
