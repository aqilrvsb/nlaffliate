import { randomUUID } from "node:crypto";
import db from "@/lib/db";
import { storageAdmin } from "@/lib/storage";
import { runWrite, writeGate, type Actor, type Gate } from "@/lib/adsWrite";
import { getConn, smartAccounts } from "@/lib/adsSmart";
import type { BatchAsset } from "@/lib/adsBatchCreate";

/**
 * Aset → Pustaka Video (key asset-videos): the brand's own video assets (AdRate "Video Library").
 *  - Files live in the PRIVATE Storage bucket `ad-videos` at `<brand>/<uuid>.<ext>`; the browser uploads straight to
 *    Storage with a one-time signed upload URL (Vercel never carries the bytes), then the row is written here.
 *  - "Tolak" (Push) = POST /file/video/ad/upload/ UPLOAD_BY_URL to one or more of the brand's ad accounts, through
 *    lib/adsWrite.ts (gate, dry-run, audit). TikTok downloads the file from a 15-minute signed read URL; the audit
 *    row keeps the URL with its token masked. Every push is a row in ads_video_pushes (the Push Log).
 *  - Pematuhan (compliance): checked on upload against TikTok's In-Feed spec (specCheck: ratio, minimum resolution,
 *    duration) from the width / height / duration the browser read. A push TikTok rejects for the video itself
 *    (size, ratio, resolution, duration, format) → non-compliant with TikTok's reason; an accepted push → compliant
 *    unless our spec check already failed it. Not enough metadata and never pushed → unknown.
 *  - Create Ad can use a library video not yet in the ad account: the picker gives it the placeholder VCOPY_LIB<id>
 *    and the task uploads it first (an asset step, as Batch Cipta does), then the ad uses the new TikTok video ID.
 */

export const VIDEO_BUCKET = "ad-videos";
/** Our limits per brand (AdRate Free is 100 MB / 50 videos). The Storage project caps one file at 50 MB. */
export const VIDEO_LIMITS = { bytes: 1024 * 1024 * 1024, count: 100, file: 50 * 1024 * 1024 } as const;
/** Push limits per click: one video to up to 10 accounts, or up to 10 videos to one account (10 TikTok calls). */
export const PUSH_MAX_PAIRS = 10;
/** Create Ad picker: a library video not yet in the ad account (the task uploads it first — asset step vcopy:LIB<id>). */
export const LIB_PH = "VCOPY_LIB";

/** TikTok In-Feed video spec (Ads Manager): ratio 9:16 / 1:1 / 16:9, a minimum size per ratio, 5 s – 10 min. */
export const VIDEO_SPEC = {
  ratios: [
    { label: "9:16", r: 9 / 16, minW: 540, minH: 960 },
    { label: "1:1", r: 1, minW: 640, minH: 640 },
    { label: "16:9", r: 16 / 9, minW: 960, minH: 540 },
  ],
  tolerance: 0.02, minSec: 5, maxSec: 600,
} as const;

/** Spec check from the stored width / height / duration. null = not enough to judge (TikTok decides on push). */
export function specCheck(w: number | null | undefined, h: number | null | undefined, dur: number | null | undefined): { ok: boolean; note: string | null } | null {
  if (!w || !h) return null;
  const r = w / h;
  const fit = VIDEO_SPEC.ratios.find((x) => Math.abs(r - x.r) / x.r <= VIDEO_SPEC.tolerance);
  const bad: string[] = [];
  if (!fit) bad.push(`Nisbah ${w}×${h} tidak disokong — TikTok terima 9:16, 1:1 atau 16:9`);
  else if (w < fit.minW || h < fit.minH) bad.push(`Resolusi ${w}×${h} terlalu rendah — minimum ${fit.minW}×${fit.minH} untuk ${fit.label}`);
  if (dur != null && dur < VIDEO_SPEC.minSec) bad.push(`Durasi ${Math.round(dur * 10) / 10} saat terlalu pendek — minimum 5 saat`);
  if (dur != null && dur > VIDEO_SPEC.maxSec) bad.push("Durasi melebihi 10 minit — maksimum TikTok 10 minit");
  if (bad.length) return { ok: false, note: bad.join(" · ") };
  return dur == null ? null : { ok: true, note: null };
}
const specState = (s: ReturnType<typeof specCheck>): VideoRow["compliance"] => (!s ? "unknown" : s.ok ? "compliant" : "non_compliant");
const MIME_EXT: Record<string, string> = {
  "video/mp4": "mp4", "video/quicktime": "mov", "video/mpeg": "mpeg", "video/x-msvideo": "avi", "video/avi": "avi", "video/msvideo": "avi",
};
const EXT_MIME: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", mpeg: "video/mpeg", mpg: "video/mpeg", avi: "video/x-msvideo" };
const PATH_RX = /^\d+\/[0-9a-f-]{36}\.(mp4|mov|mpeg|avi)$/;
/** Poster frame the browser grabbed at upload (JPEG, next to the video). */
const POSTER_RX = /^\d+\/[0-9a-f-]{36}\.jpg$/;
const ADV_RX = /^(\d{5,25}|DEMO-\d+)$/;
/** TikTok error text that is about the file itself (so the video, not the account, is the problem). */
const VIDEO_FLAW_RX = /resolution|ratio|aspect|duration|too (?:short|long)|size|format|codec|bitrate|frame|flaw|corrupt|unsupported|cannot be (?:parsed|decoded)|video (?:is )?invalid/i;

export type VideoRow = {
  id: number; name: string; size_bytes: number; mime: string; width: number | null; height: number | null; duration_s: number | null;
  status: "ready" | "archived"; compliance: "unknown" | "compliant" | "non_compliant"; compliance_note: string | null;
  labels: string[]; created_by_name: string | null; created_at: string;
  url: string | null; poster: string | null; pushed: { advertiser_id: string; advertiser_name: string | null; at: string }[];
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
      `SELECT v.id::int AS id, v.name, v.path, v.poster_path, v.size_bytes::bigint AS size_bytes, v.mime, v.width, v.height, v.duration_s::float AS duration_s,
              v.status, v.compliance, v.compliance_note, v.labels, v.created_by_name,
              to_char(v.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS created_at,
              COALESCE((SELECT json_agg(json_build_object('advertiser_id', p.advertiser_id, 'advertiser_name', p.advertiser_name,
                         'at', to_char(p.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI')) ORDER BY p.created_at DESC)
                          FROM (SELECT DISTINCT ON (advertiser_id) advertiser_id, advertiser_name, created_at FROM ads_video_pushes
                                 WHERE video_id = v.id AND status IN ('success', 'dry_run') ORDER BY advertiser_id, created_at DESC) p), '[]'::json) AS pushed
         FROM ads_videos v WHERE v.brand_user_id = ? ORDER BY v.created_at DESC LIMIT 200`
    )
    .all<Omit<VideoRow, "url" | "poster"> & { path: string; poster_path: string | null; size_bytes: string | number }>(bid);
  for (const r of rows) {
    if (r.compliance !== "unknown") continue;
    const sc = specCheck(r.width, r.height, r.duration_s);
    if (!sc) continue;
    r.compliance = specState(sc);
    r.compliance_note = sc.note;
    await db.prepare("UPDATE ads_videos SET compliance = ?, compliance_note = ? WHERE id = ? AND compliance = 'unknown'").run(r.compliance, sc.note, r.id);
  }
  // One signed read URL per video and poster (1 h) for the in-page player; Storage signs them in one request.
  const urls = await signMany(rows.flatMap((r) => [r.path, r.poster_path]));
  const videos: VideoRow[] = rows.map(({ path, poster_path, ...r }) => ({
    ...r, size_bytes: Number(r.size_bytes), url: urls.get(path) ?? null, poster: poster_path ? urls.get(poster_path) ?? null : null,
  }));
  const accounts = (await smartAccounts(bid, demo)).map((a) => ({ advertiser_id: a.advertiser_id, advertiser_name: a.advertiser_name }));
  return { videos, usage: await videoUsage(bid), limits: VIDEO_LIMITS, push_max: PUSH_MAX_PAIRS, accounts, gate: await writeGate(bid, "smart_plus"), demo };
}

/** Signed read URLs (1 h) for many Storage paths in one request. */
async function signMany(paths: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(paths.filter((p): p is string => !!p))];
  const out = new Map<string, string>();
  if (!list.length) return out;
  const { data } = await storageAdmin().storage.from(VIDEO_BUCKET).createSignedUrls(list, 3600);
  for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
  return out;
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
  // The poster frame (JPEG the browser grabs) is optional: no URL → the video simply has no thumbnail.
  const posterPath = `${bid}/${randomUUID()}.jpg`;
  const pu = await storageAdmin().storage.from(VIDEO_BUCKET).createSignedUploadUrl(posterPath).catch(() => null);
  const posterUrl = pu && !pu.error && pu.data?.signedUrl ? pu.data.signedUrl : null;
  return { path, upload_url: data.signedUrl, mime, poster_path: posterUrl ? posterPath : null, poster_upload_url: posterUrl };
}

/** Step 2: the file is in Storage — read its real size from Storage (not the browser) and write the row. */
export async function finishUpload(bid: number, actor: Actor, f: {
  path: unknown; name: unknown; mime: unknown; width?: unknown; height?: unknown; duration?: unknown; poster_path?: unknown;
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
  // A poster frame only if it is this brand's and really in Storage.
  let posterPath: string | null = null;
  const pp = String(f.poster_path ?? "");
  if (POSTER_RX.test(pp) && pp.startsWith(`${bid}/`)) {
    const [pdir, pfile] = pp.split("/");
    const { data: pl } = await storageAdmin().storage.from(VIDEO_BUCKET).list(pdir, { search: pfile, limit: 1 });
    if (pl?.some((o) => o.name === pfile)) posterPath = pp;
  }
  const num = (v: unknown, max: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= max ? n : null; };
  const w = num(f.width, 10000) ? Math.round(Number(f.width)) : null;
  const h = num(f.height, 10000) ? Math.round(Number(f.height)) : null;
  const dur = num(f.duration, 36000);
  // Spec check right away from what the browser read (ratio, minimum size, duration) — "Patuh / Tidak patuh".
  const sc = specCheck(w, h, dur);
  const row = await db
    .prepare(
      `INSERT INTO ads_videos (brand_user_id, name, path, size_bytes, mime, width, height, duration_s, demo, created_by, created_by_name, compliance, compliance_note, poster_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (path) DO NOTHING RETURNING id`
    )
    .get<{ id: number }>(bid, name, path, size, mime, w, h, dur, await isDemo(bid), actor.id, actor.name, specState(sc), sc?.note ?? null, posterPath);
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
  const r = await db.prepare("DELETE FROM ads_videos WHERE id = ? AND brand_user_id = ? RETURNING path, poster_path").get<{ path: string; poster_path: string | null }>(id, bid);
  if (!r) throw new Error("Video tidak dijumpai.");
  await storageAdmin().storage.from(VIDEO_BUCKET).remove([r.path, ...(r.poster_path ? [r.poster_path] : [])]).catch(() => null);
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
    .prepare(
      `SELECT id::int AS id, name, path, size_bytes::bigint AS size_bytes, status, width, height, duration_s::float AS duration_s
         FROM ads_videos WHERE brand_user_id = ? AND id = ANY(?::bigint[])`
    )
    .all<{ id: number; name: string; path: string; size_bytes: string; status: string; width: number | null; height: number | null; duration_s: number | null }>(bid, vids);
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
      if (status === "success" && specCheck(v.width, v.height, v.duration_s)?.ok !== false)
        await db.prepare("UPDATE ads_videos SET compliance = 'compliant', compliance_note = NULL WHERE id = ?").run(v.id);
      else if (status === "failed" && error && VIDEO_FLAW_RX.test(error))
        await db.prepare("UPDATE ads_videos SET compliance = 'non_compliant', compliance_note = ? WHERE id = ?").run(error.slice(0, 300), v.id);
      results.push({ video_id: v.id, video_name: v.name, advertiser_id: adv, status, tiktok_video_id: tiktokId, error });
    }
  }
  return { results, gate };
}

export type LibPick = {
  id: number; name: string; at: string; tiktok_id: string | null; width: number | null; height: number | null; duration_s: number | null;
  compliance: VideoRow["compliance"]; compliance_note: string | null; poster_url: string | null;
};

/** Create Ad → video picker → "Pustaka Video": every ready library video, with its TikTok ID in this ad account if pushed. */
export async function libraryForPicker(bid: number, adv: string): Promise<LibPick[]> {
  const rows = await db
    .prepare(
      `SELECT v.id::int AS id, v.name, v.width, v.height, v.duration_s::float AS duration_s, v.compliance, v.compliance_note, v.poster_path,
              to_char(v.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at,
              (SELECT p.tiktok_video_id FROM ads_video_pushes p
                WHERE p.brand_user_id = v.brand_user_id AND p.video_id = v.id AND p.advertiser_id = ? AND p.tiktok_video_id IS NOT NULL
                ORDER BY p.id DESC LIMIT 1) AS tiktok_id
         FROM ads_videos v WHERE v.brand_user_id = ? AND v.status = 'ready' ORDER BY v.created_at DESC LIMIT 200`
    )
    .all<Omit<LibPick, "poster_url"> & { poster_path: string | null }>(adv, bid);
  const urls = await signMany(rows.map((r) => r.poster_path));
  return rows.map(({ poster_path, ...r }) => ({ ...r, poster_url: poster_path ? urls.get(poster_path) ?? null : null }));
}

/**
 * Create Ad (preview / commit): library videos picked as VCOPY_LIB<id>. One pushed to the account meanwhile uses its
 * TikTok ID; the rest become upload steps (BatchAsset, lib = the row) that run before the campaign. Deleted / archived → error.
 */
export async function resolveLibraryPicks(bid: number, raw: any): Promise<{ value: any; assets: BatchAsset[]; flagged: { name: string; note: string }[] }> {
  const vids: any[] = Array.isArray(raw?.creative?.videos) ? raw.creative.videos : [];
  const libId = (x: any) => {
    const s = String(x?.video_id ?? "");
    const n = s.startsWith(LIB_PH) ? Number(s.slice(LIB_PH.length)) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const ids = [...new Set(vids.map(libId).filter((n): n is number => n != null))];
  if (!ids.length) return { value: raw, assets: [], flagged: [] };
  const adv = String(raw?.advertiser_id ?? "");
  if (!ADV_RX.test(adv)) throw new Error("Permintaan tidak sah.");
  const rows = await db
    .prepare(
      `SELECT v.id::int AS id, v.name, v.status, v.compliance, v.compliance_note,
              (SELECT p.tiktok_video_id FROM ads_video_pushes p
                WHERE p.brand_user_id = v.brand_user_id AND p.video_id = v.id AND p.advertiser_id = ? AND p.tiktok_video_id IS NOT NULL
                ORDER BY p.id DESC LIMIT 1) AS tiktok_id
         FROM ads_videos v WHERE v.brand_user_id = ? AND v.id = ANY(?::bigint[])`
    )
    .all<{ id: number; name: string; status: string; compliance: string; compliance_note: string | null; tiktok_id: string | null }>(adv, bid, ids);
  const by = new Map(rows.map((r) => [r.id, r]));
  if (ids.some((id) => by.get(id)?.status !== "ready")) throw new Error("Video Pustaka Video yang dipilih sudah dipadam atau diarkib — pilih semula.");
  const demo = await isDemo(bid);
  const accName = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv)?.advertiser_name ?? adv;
  const assets: BatchAsset[] = [];
  const videos = vids.map((x) => {
    const id = libId(x);
    if (id == null) return x;
    const r = by.get(id)!;
    if (r.tiktok_id) return { ...x, video_id: r.tiktok_id };
    if (!assets.some((a) => a.lib === id)) assets.push({ adv, adv_name: accName, kind: "video", src: `LIB${id}`, src_adv: adv, lib: id, name: r.name });
    return x;
  });
  const flagged = rows.filter((r) => r.compliance === "non_compliant").map((r) => ({ name: r.name, note: r.compliance_note ?? "" }));
  return { value: { ...raw, creative: { ...raw.creative, videos } }, assets, flagged };
}
