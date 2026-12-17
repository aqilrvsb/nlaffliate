import { randomUUID } from "node:crypto";
import db from "@/lib/db";
import { storageAdmin } from "@/lib/storage";
import { runWrite, writeGate, type Actor, type Gate } from "@/lib/adsWrite";
import { getConn, smartAccounts } from "@/lib/adsSmart";

/**
 * Aset → Pustaka Video (key asset-videos): the brand's own video assets (AdRate "Video Library").
 *  - Files live in the PRIVATE Storage bucket `ad-videos` at `<brand>/<uuid>.<ext>`; the browser uploads straight to
 *    Storage with a one-time signed upload URL (Vercel never carries the bytes), then the row is written here.
 *  - "Tolak" (Push) = POST /file/video/ad/upload/ UPLOAD_BY_URL to one or more of the brand's ad accounts, through
 *    lib/adsWrite.ts (gate, dry-run, audit). TikTok downloads the file from a 15-minute signed read URL; the audit
 *    row keeps the URL with its token masked. Every push is a row in ads_video_pushes (the Push Log).
 *  - Pematuhan (compliance) is what TikTok said on the last push: accepted → compliant; rejected for the video
 *    itself (size, ratio, resolution, duration, format) → non-compliant with TikTok's reason; never pushed → unknown.
 */

export const VIDEO_BUCKET = "ad-videos";
/** Our limits per brand (AdRate Free is 100 MB / 50 videos). The Storage project caps one file at 50 MB. */
export const VIDEO_LIMITS = { bytes: 1024 * 1024 * 1024, count: 100, file: 50 * 1024 * 1024 } as const;
/** Push limits per click: one video to up to 10 accounts, or up to 10 videos to one account (10 TikTok calls). */
export const PUSH_MAX_PAIRS = 10;
const MIME_EXT: Record<string, string> = {
  "video/mp4": "mp4", "video/quicktime": "mov", "video/mpeg": "mpeg", "video/x-msvideo": "avi", "video/avi": "avi", "video/msvideo": "avi",
};
const EXT_MIME: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", mpeg: "video/mpeg", mpg: "video/mpeg", avi: "video/x-msvideo" };
const PATH_RX = /^\d+\/[0-9a-f-]{36}\.(mp4|mov|mpeg|avi)$/;
const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
/** TikTok error text that is about the file itself (so the video, not the account, is the problem). */
const VIDEO_FLAW_RX = /resolution|ratio|aspect|duration|too (?:short|long)|size|format|codec|bitrate|frame|flaw|corrupt|unsupported|cannot be (?:parsed|decoded)|video (?:is )?invalid/i;

export type VideoRow = {
  id: number; name: string; size_bytes: number; mime: string; width: number | null; height: number | null; duration_s: number | null;
  status: "ready" | "archived"; compliance: "unknown" | "compliant" | "non_compliant"; compliance_note: string | null;
  labels: string[]; created_by_name: string | null; created_at: string;
  url: string | null; pushed: { advertiser_id: string; advertiser_name: string | null; at: string }[];
};
export type PushRow = {
  id: number; video_id: number | null; video_name: string; advertiser_id: string; advertiser_name: string | null;
  mode: "dry_run" | "live"; status: "success" | "failed" | "dry_run" | "blocked"; tiktok_video_id: string | null;
  error: string | null; created_by_name: string | null; at: string;
};

const cleanName = (s: unknown) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
const cleanLabels = (v: unknown): string[] =>
  [...new Set((Array.isArray(v) ? v : []).map((x) => cleanName(x).slice(0, 30)).filter(Boolean))].slice(0, 10);

async function isDemo(bid: number): Promise<boolean> {
  return !!(await getConn(bid))?.demo;
}

export async function videoUsage(bid: number): Promise<{ bytes: number; count: number }> {
  const r = await db
    .prepare("SELECT COALESCE(SUM(size_bytes), 0)::bigint AS bytes, COUNT(*)::int AS count FROM ads_videos WHERE brand_user_id = ?")
    .get<{ bytes: string | number; count: number }>(bid);
  return { bytes: Number(r?.bytes ?? 0), count: r?.count ?? 0 };
}

/** The library page: every video (filters run in the browser — at most 100 rows), usage, accounts, write gate. */
export async function listVideos(bid: number): Promise<{
  videos: VideoRow[]; usage: { bytes: number; count: number }; limits: typeof VIDEO_LIMITS; push_max: number;
  accounts: { advertiser_id: string; advertiser_name: string }[]; gate: Gate; demo: boolean;
}> {
  const demo = await isDemo(bid);
  const rows = await db
    .prepare(
      `SELECT v.id::int AS id, v.name, v.path, v.size_bytes::bigint AS size_bytes, v.mime, v.width, v.height, v.duration_s::float AS duration_s,
              v.status, v.compliance, v.compliance_note, v.labels, v.created_by_name,
              to_char(v.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS created_at,
              COALESCE((SELECT json_agg(json_build_object('advertiser_id', p.advertiser_id, 'advertiser_name', p.advertiser_name,
                         'at', to_char(p.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI')) ORDER BY p.created_at DESC)
                          FROM (SELECT DISTINCT ON (advertiser_id) advertiser_id, advertiser_name, created_at FROM ads_video_pushes
                                 WHERE video_id = v.id AND status IN ('success', 'dry_run') ORDER BY advertiser_id, created_at DESC) p), '[]'::json) AS pushed
         FROM ads_videos v WHERE v.brand_user_id = ? ORDER BY v.created_at DESC LIMIT 200`
    )
    .all<Omit<VideoRow, "url"> & { path: string; size_bytes: string | number }>(bid);
  // One signed read URL per video (1 h) for the in-page player; Storage signs them in one request.
  const urls = new Map<string, string>();
  if (rows.length) {
    const { data } = await storageAdmin().storage.from(VIDEO_BUCKET).createSignedUrls(rows.map((r) => r.path), 3600);
    for (const d of data ?? []) if (d.path && d.signedUrl) urls.set(d.path, d.signedUrl);
  }
  const videos: VideoRow[] = rows.map(({ path, ...r }) => ({ ...r, size_bytes: Number(r.size_bytes), url: urls.get(path) ?? null }));
  const accounts = (await smartAccounts(bid, demo)).map((a) => ({ advertiser_id: a.advertiser_id, advertiser_name: a.advertiser_name }));
  return { videos, usage: await videoUsage(bid), limits: VIDEO_LIMITS, push_max: PUSH_MAX_PAIRS, accounts, gate: await writeGate(bid, "smart_plus"), demo };
}

export async function pushLog(bid: number): Promise<PushRow[]> {
  return db
    .prepare(
      `SELECT id::int AS id, video_id::int AS video_id, video_name, advertiser_id, advertiser_name, mode, status, tiktok_video_id, error, created_by_name,
              to_char(created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at
         FROM ads_video_pushes WHERE brand_user_id = ? ORDER BY created_at DESC LIMIT 300`
    )
    .all<PushRow>(bid);
}

/** Step 1 of an upload: check the limits, then a one-time signed upload URL for a new path under this brand. */
export async function signUpload(bid: number, f: { name: unknown; size: unknown; mime: unknown }) {
  const name = cleanName(f.name);
  const size = Number(f.size);
  const ext = String(f.name ?? "").toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] ?? "";
  const mime = MIME_EXT[String(f.mime ?? "")] ? String(f.mime) : EXT_MIME[ext] ?? "";
  if (!name) throw new Error("Nama fail diperlukan.");
  if (!mime) throw new Error("Format tidak disokong — guna MP4, MOV, MPEG atau AVI.");
  if (!Number.isFinite(size) || size <= 0) throw new Error("Fail kosong.");
  if (size > VIDEO_LIMITS.file) throw new Error("Fail melebihi 50 MB.");
  const use = await videoUsage(bid);
  if (use.count >= VIDEO_LIMITS.count) throw new Error("Had 100 video dicapai — padam video lama dahulu.");
  if (use.bytes + size > VIDEO_LIMITS.bytes) throw new Error("Storan 1 GB penuh — padam video lama dahulu.");
  const path = `${bid}/${randomUUID()}.${MIME_EXT[mime]}`;
  const { data, error } = await storageAdmin().storage.from(VIDEO_BUCKET).createSignedUploadUrl(path);
  if (error || !data?.signedUrl) throw new Error("Storan tidak dapat menyediakan muat naik — cuba lagi.");
  return { path, upload_url: data.signedUrl, mime };
}

/** Step 2: the file is in Storage — read its real size from Storage (not the browser) and write the row. */
export async function finishUpload(bid: number, actor: Actor, f: {
  path: unknown; name: unknown; mime: unknown; width?: unknown; height?: unknown; duration?: unknown;
}): Promise<number> {
  const path = String(f.path ?? "");
  if (!PATH_RX.test(path) || !path.startsWith(`${bid}/`)) throw new Error("Permintaan tidak sah.");
  const name = cleanName(f.name);
  if (!name) throw new Error("Nama fail diperlukan.");
  const [dir, file] = path.split("/");
  const { data } = await storageAdmin().storage.from(VIDEO_BUCKET).list(dir, { search: file, limit: 1 });
  const obj = data?.find((o) => o.name === file);
  const size = Number((obj?.metadata as any)?.size ?? 0);
  if (!obj || !(size > 0)) throw new Error("Fail tidak dijumpai dalam storan — muat naik semula.");
  const use = await videoUsage(bid);
  if (use.count >= VIDEO_LIMITS.count || use.bytes + size > VIDEO_LIMITS.bytes || size > VIDEO_LIMITS.file) {
    await storageAdmin().storage.from(VIDEO_BUCKET).remove([path]).catch(() => null);
    throw new Error("Had storan dicapai — fail ini tidak disimpan.");
  }
  const mime = String((obj.metadata as any)?.mimetype || f.mime || "video/mp4").slice(0, 60);
  const num = (v: unknown, max: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= max ? n : null; };
  const row = await db
    .prepare(
      `INSERT INTO ads_videos (brand_user_id, name, path, size_bytes, mime, width, height, duration_s, demo, created_by, created_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (path) DO NOTHING RETURNING id`
    )
    .get<{ id: number }>(bid, name, path, size, mime, num(f.width, 10000) && Math.round(Number(f.width)), num(f.height, 10000) && Math.round(Number(f.height)),
      num(f.duration, 36000), await isDemo(bid), actor.id, actor.name);
  if (!row) throw new Error("Video ini sudah disimpan.");
  return Number(row.id);
}

/** Rename / labels / archive. */
export async function updateVideo(bid: number, id: number, p: { name?: unknown; labels?: unknown; status?: unknown }) {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (p.name !== undefined) {
    const n = cleanName(p.name);
    if (!n) throw new Error("Nama tidak boleh kosong.");
    sets.push("name = ?"); args.push(n);
  }
  if (p.labels !== undefined) { sets.push("labels = ?::text[]"); args.push(cleanLabels(p.labels)); }
  if (p.status !== undefined) {
    if (p.status !== "ready" && p.status !== "archived") throw new Error("Permintaan tidak sah.");
    sets.push("status = ?"); args.push(p.status);
  }
  if (!sets.length) return;
  const r = await db.prepare(`UPDATE ads_videos SET ${sets.join(", ")} WHERE id = ? AND brand_user_id = ? RETURNING id`).get(...args, id, bid);
  if (!r) throw new Error("Video tidak dijumpai.");
}

/** Delete our copy (Storage + row). Copies already pushed to TikTok stay in the ad accounts' libraries. */
export async function deleteVideo(bid: number, id: number) {
  const r = await db.prepare("DELETE FROM ads_videos WHERE id = ? AND brand_user_id = ? RETURNING path").get<{ path: string }>(id, bid);
  if (!r) throw new Error("Video tidak dijumpai.");
  await storageAdmin().storage.from(VIDEO_BUCKET).remove([r.path]).catch(() => null);
}

export type PushResult = { video_id: number; video_name: string; advertiser_id: string; status: PushRow["status"]; tiktok_video_id: string | null; error: string | null };

/** Push videos to ad accounts (each pair = one TikTok upload, one audit row, one Push Log row). */
export async function pushVideos(bid: number, actor: Actor, videoIds: unknown, advIds: unknown): Promise<{ results: PushResult[]; gate: Gate }> {
  const vids = [...new Set((Array.isArray(videoIds) ? videoIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const advs = [...new Set((Array.isArray(advIds) ? advIds : []).map(String).filter((a) => ADV_RX.test(a)))];
  if (!vids.length) throw new Error("Pilih sekurang-kurangnya satu video.");
  if (!advs.length) throw new Error("Pilih sekurang-kurangnya satu akaun iklan.");
  if (vids.length * advs.length > PUSH_MAX_PAIRS) throw new Error(`Maksimum ${PUSH_MAX_PAIRS} tolakan sekali gus (video × akaun iklan).`);
  const demo = await isDemo(bid);
  const accounts = new Map((await smartAccounts(bid, demo)).map((a) => [a.advertiser_id, a.advertiser_name]));
  if (advs.some((a) => !accounts.has(a))) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const videos = await db
    .prepare(`SELECT id::int AS id, name, path, size_bytes::bigint AS size_bytes, status FROM ads_videos WHERE brand_user_id = ? AND id = ANY(?::bigint[])`)
    .all<{ id: number; name: string; path: string; size_bytes: string; status: string }>(bid, vids);
  if (videos.length !== vids.length) throw new Error("Video tidak dijumpai.");
  if (videos.some((v) => v.status === "archived")) throw new Error("Video yang diarkib tidak boleh ditolak — pulihkan dahulu.");
  const gate = await writeGate(bid, "smart_plus");
  if (!gate.allowed) throw new Error(gate.reason ?? "Dikunci");

  const results: PushResult[] = [];
  for (const v of videos) {
    // A fresh read URL per video: TikTok fetches it right away; 15 minutes covers its retries.
    const { data: signed } = await storageAdmin().storage.from(VIDEO_BUCKET).createSignedUrl(v.path, 900);
    const ext = v.path.split(".").pop();
    for (const adv of advs) {
      if (!signed?.signedUrl) {
        results.push({ video_id: v.id, video_name: v.name, advertiser_id: adv, status: "failed", tiktok_video_id: null, error: "Storan tidak dapat menyediakan pautan video." });
        continue;
      }
      // File names are unique per ad account in TikTok: our name + a short stamp, as AdRate does on a clash.
      const stamp = Date.now().toString(36).slice(-6);
      const fileName = `${v.name.replace(/\.[a-z0-9]{2,5}$/i, "").slice(0, 90)}_${stamp}.${ext}`;
      const w = await runWrite({
        bid, actor, platform: "smart_plus", advertiserId: adv, objectType: "asset", objectId: null, objectName: v.name,
        action: "upload", before: null, after: { video: v.name, size_bytes: Number(v.size_bytes), file_name: fileName },
        path: "/file/video/ad/upload/",
        body: { advertiser_id: adv, upload_type: "UPLOAD_BY_URL", video_url: signed.signedUrl, file_name: fileName },
        verify: async (_token, data) => {
          const d = Array.isArray(data) ? data[0] : Array.isArray(data?.list) ? data.list[0] : data;
          return { video_id: d?.video_id != null ? String(d.video_id) : null };
        },
      });
      const liveId = w.status === "ok" ? ((w.verified as any)?.video_id ?? null) : null;
      // Demo brands get a demo ID so the Create Ad picker can be tried end to end (never a real TikTok ID).
      const tiktokId = liveId ?? (w.status === "dry_run" && demo ? `DEMO-LIB-${v.id}` : null);
      const status: PushRow["status"] = w.status === "ok" ? "success" : w.status === "dry_run" ? "dry_run" : w.status === "blocked" ? "blocked" : "failed";
      const error = status === "failed" || status === "blocked" ? (w.message ?? "Gagal") : null;
      await db
        .prepare(
          `INSERT INTO ads_video_pushes (brand_user_id, video_id, video_name, advertiser_id, advertiser_name, mode, status, tiktok_video_id, error, audit_id, created_by, created_by_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(bid, v.id, v.name, adv, accounts.get(adv) ?? null, w.mode === "live" ? "live" : "dry_run", status, tiktokId, error?.slice(0, 500) ?? null, w.auditId || null, actor.id, actor.name);
      if (status === "success")
        await db.prepare("UPDATE ads_videos SET compliance = 'compliant', compliance_note = NULL WHERE id = ?").run(v.id);
      else if (status === "failed" && error && VIDEO_FLAW_RX.test(error))
        await db.prepare("UPDATE ads_videos SET compliance = 'non_compliant', compliance_note = ? WHERE id = ?").run(error.slice(0, 300), v.id);
      results.push({ video_id: v.id, video_name: v.name, advertiser_id: adv, status, tiktok_video_id: tiktokId, error });
    }
  }
  return { results, gate };
}

/** Create Ad → video picker → "Pustaka Video": library videos already in this ad account (pushed with a TikTok ID). */
export async function libraryForAdvertiser(bid: number, adv: string): Promise<{ video_id: string; name: string; at: string }[]> {
  return db
    .prepare(
      `SELECT DISTINCT ON (p.video_id) p.tiktok_video_id AS video_id, COALESCE(v.name, p.video_name) AS name,
              to_char(p.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at
         FROM ads_video_pushes p JOIN ads_videos v ON v.id = p.video_id
        WHERE p.brand_user_id = ? AND p.advertiser_id = ? AND p.tiktok_video_id IS NOT NULL AND v.status = 'ready'
        ORDER BY p.video_id, p.created_at DESC`
    )
    .all<{ video_id: string; name: string; at: string }>(bid, adv);
}
