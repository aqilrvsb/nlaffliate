import db from "@/lib/db";
import { uploadImage } from "@/lib/storage";

/**
 * Video thumbnails (covers) for the brand video galleries.
 *
 * The only official cover source is GMV Max /gmv_max/video/get/ (video_cover_url), and that URL
 * expires and blocks hot-linking. The first time a preview returns a cover, the small JPEG is
 * copied once to our public storage (uploads/vcover/<video id>.<ext>) and its URL kept in
 * tiktok_video_covers, so later page loads show the thumbnail straight away without asking
 * TikTok. Only covers go there; the video file itself is never downloaded or stored.
 */

const MAX_BYTES = 1_500_000;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Stored cover URLs for these video ids. */
export async function coversFor(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const list = [...new Set(ids.filter((x) => /^\d{10,25}$/.test(x)))];
  if (!list.length) return out;
  const rows = await db
    .prepare(
      `SELECT video_id, url FROM tiktok_video_covers
        WHERE video_id IN (SELECT jsonb_array_elements_text(?::text::jsonb))`
    )
    .all<{ video_id: string; url: string }>(JSON.stringify(list));
  for (const r of rows) out.set(r.video_id, r.url);
  return out;
}

/**
 * Copy one cover to storage (once per video). Never throws: a cover that can't be copied
 * just means the card keeps reading it from the live preview.
 */
export async function saveCover(id: string, src: string): Promise<string | null> {
  try {
    if (!/^\d{10,25}$/.test(id) || !/^https:\/\//.test(src)) return null;
    const have = await db.prepare("SELECT url FROM tiktok_video_covers WHERE video_id = ?").get<{ url: string }>(id);
    if (have) return have.url;
    const res = await fetch(src, { signal: AbortSignal.timeout(5000), redirect: "follow" });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const ext = TYPES[type];
    if (!ext) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_BYTES) return null;
    const url = await uploadImage(`vcover/${id}.${ext}`, buf, type);
    await db
      .prepare("INSERT INTO tiktok_video_covers (video_id, url) VALUES (?, ?) ON CONFLICT (video_id) DO NOTHING")
      .run(id, url);
    return url;
  } catch {
    return null;
  }
}
