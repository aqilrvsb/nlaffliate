import { randomUUID } from "node:crypto";
import db from "@/lib/db";
import { storageAdmin } from "@/lib/storage";
import { runWrite, writeGate, type Actor, type Gate, type WriteResult } from "@/lib/adsWrite";
import { getConn, smartAccounts } from "@/lib/adsSmart";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import type { BatchAsset } from "@/lib/adsBatchCreate";

/**
 * Aset → Pustaka Video (key asset-videos): the brand's own video assets (AdRate "Video Library").
 *  - Files live in the PRIVATE Storage bucket `ad-videos` at `<brand>/<uuid>.<ext>`; the browser uploads straight to
 *    Storage with a one-time signed upload URL (Vercel never carries the bytes), then the row is written here.
 *  - "Tolak" (Push) = a background task (ads_batch_jobs, WP-20): one item per video × ad account, each a row in
 *    ads_video_pushes (the Push Log: pending → uploading → [fixing →] success / failed). Per video the first account
 *    gets POST /file/video/ad/upload/ UPLOAD_BY_URL (TikTok downloads a 15-minute signed read URL; the audit masks
 *    the token); later accounts get UPLOAD_BY_VIDEO_ID of a copy already made — the same video, nothing uploaded
 *    twice — kept only if /file/video/ad/info/ lists it as usable, else uploaded by URL after all.
 *  - Smart Fix (on by default): flaw_detect + auto_fix_enabled + auto_bind_enabled on the URL upload. A video TikTok
 *    is fixing comes back with fix_task_id → "fixing", polled (/video/fix/task/get/) when the library is opened.
 *  - Pematuhan (compliance): checked on upload against TikTok's In-Feed spec (specCheck: ratio, minimum resolution,
 *    duration) from the width / height / duration the browser read. A push TikTok rejects for the video itself
 *    (size, ratio, resolution, duration, format) → non-compliant with TikTok's reason; an accepted push → compliant
 *    unless our spec check already failed it. Not enough metadata and never pushed → unknown.
 *  - Create Ad can use a library video not yet in the ad account: the picker gives it the placeholder VCOPY_LIB<id>
 *    and the task uploads it first (an asset step, as Batch Cipta does), then the ad uses the new TikTok video ID.
 */

export const VIDEO_BUCKET = "ad-videos";
/**
 * One file's limit in MB. The Storage project caps a file at 50 MB today; once the owner raises that (Supabase
 * Storage settings + the `ad-videos` bucket limit), set env AD_VIDEO_MAX_MB (50–500) and the page follows.
 */
const MAX_MB = (() => { const n = Number(process.env.AD_VIDEO_MAX_MB); return Number.isFinite(n) && n >= 50 && n <= 500 ? Math.floor(n) : 50; })();
/** Our limits per brand (AdRate Free is 100 MB / 50 videos). */
export const VIDEO_LIMITS = { bytes: (MAX_MB > 50 ? 5 : 1) * 1024 ** 3, count: 100, file: MAX_MB * 1024 * 1024 } as const;
/** Pairs (video × ad account) per push task — each is its own background item. */
export const PUSH_MAX_PAIRS = 500;
/** A Smart Fix still not done after this long is reported as failed (the fixed copy may still appear in TikTok). */
const FIX_GIVE_UP_MIN = 30;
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
  /** What TikTok's Smart Fix would repair (low resolution / unsupported size) — such a video is uploaded by link to every account. */
  fix_flaws: string[];
};
export type PushStatus = "pending" | "uploading" | "fixing" | "success" | "failed" | "dry_run" | "blocked";
export type PushRow = {
  id: number; video_id: number | null; video_name: string; advertiser_id: string; advertiser_name: string | null;
  mode: "dry_run" | "live"; status: PushStatus; tiktok_video_id: string | null;
  error: string | null; created_by_name: string | null; at: string;
  /** url = uploaded from our Storage; video_id = an earlier copy shared by ID (null on pushes before WP-20). */
  method: "url" | "video_id" | null; smart_fix: boolean; flaw_types: string[] | null; job_id: number | null;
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
  await pollFixing(bid, 5).catch(() => 0);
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
    fix_flaws: fixableFlaws(r.width, r.height),
  }));
  const accounts = (await smartAccounts(bid, demo)).map((a) => ({ advertiser_id: a.advertiser_id, advertiser_name: a.advertiser_name }));
  return { videos, usage: await videoUsage(bid), limits: VIDEO_LIMITS, push_max: PUSH_MAX_PAIRS, accounts, gate: await writeGate(bid, "smart_plus", "aset:videos"), demo };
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
  await pollFixing(bid, 5).catch(() => 0);
  return db
    .prepare(
      `SELECT id::int AS id, video_id::int AS video_id, video_name, advertiser_id, advertiser_name, mode, status, tiktok_video_id, error, created_by_name,
              to_char(created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS at,
              method, smart_fix, flaw_types, job_id::int AS job_id
         FROM ads_video_pushes WHERE brand_user_id = ? ORDER BY created_at DESC, id DESC LIMIT 300`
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
  if (size > VIDEO_LIMITS.file) throw new Error(`Fail melebihi ${MAX_MB} MB.`);
  const use = await videoUsage(bid);
  if (use.count >= VIDEO_LIMITS.count) throw new Error("Had 100 video dicapai — padam video lama dahulu.");
  if (use.bytes + size > VIDEO_LIMITS.bytes) throw new Error(`Storan ${VIDEO_LIMITS.bytes / 1024 ** 3} GB penuh — padam video lama dahulu.`);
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

/** Bulk: add one label to many videos (each keeps at most 10 labels; a video that already has it is unchanged). */
export async function addLabel(bid: number, ids: unknown, label: unknown): Promise<number> {
  const l = cleanName(label).slice(0, 30);
  if (!l) throw new Error("Label tidak boleh kosong.");
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
  if (!list.length) throw new Error("Pilih sekurang-kurangnya satu video.");
  const rows = await db
    .prepare(
      `UPDATE ads_videos SET labels = array_append(COALESCE(labels, ARRAY[]::text[]), ?::text)
        WHERE brand_user_id = ? AND id = ANY(?::bigint[]) AND NOT (?::text = ANY(COALESCE(labels, ARRAY[]::text[])))
          AND cardinality(COALESCE(labels, ARRAY[]::text[])) < 10 RETURNING id`
    )
    .all(l, bid, list, l);
  return rows.length;
}

/** Delete our copy (Storage + row). Copies already pushed to TikTok stay in the ad accounts' libraries. */
export async function deleteVideo(bid: number, id: number) {
  const r = await db.prepare("DELETE FROM ads_videos WHERE id = ? AND brand_user_id = ? RETURNING path, poster_path").get<{ path: string; poster_path: string | null }>(id, bid);
  if (!r) throw new Error("Video tidak dijumpai.");
  await storageAdmin().storage.from(VIDEO_BUCKET).remove([r.path, ...(r.poster_path ? [r.poster_path] : [])]).catch(() => null);
}

/* ── Push (Tolak) — a background task, WP-20 ────────────────────── */

export type PushPlan = {
  videos: { id: number; name: string }[]; accounts: { advertiser_id: string; advertiser_name: string }[]; smart_fix: boolean;
};

/** Check a push request (the task itself is made in lib/adsBatch.ts createVideoPushJob). */
export async function planPush(bid: number, videoIds: unknown, advIds: unknown, smartFix: unknown): Promise<PushPlan> {
  const vids = [...new Set((Array.isArray(videoIds) ? videoIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const advs = [...new Set((Array.isArray(advIds) ? advIds : []).map(String).filter((a) => ADV_RX.test(a)))];
  if (!vids.length) throw new Error("Pilih sekurang-kurangnya satu video.");
  if (!advs.length) throw new Error("Pilih sekurang-kurangnya satu akaun iklan.");
  if (vids.length * advs.length > PUSH_MAX_PAIRS) throw new Error(`Maksimum ${PUSH_MAX_PAIRS} tolakan setiap tugasan (video × akaun iklan).`);
  const demo = await isDemo(bid);
  const accounts = new Map((await smartAccounts(bid, demo)).map((a) => [a.advertiser_id, a.advertiser_name]));
  if (advs.some((a) => !accounts.has(a))) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const videos = await db
    .prepare("SELECT id::int AS id, name, status FROM ads_videos WHERE brand_user_id = ? AND id = ANY(?::bigint[])")
    .all<{ id: number; name: string; status: string }>(bid, vids);
  if (videos.length !== vids.length) throw new Error("Video tidak dijumpai.");
  if (videos.some((v) => v.status === "archived")) throw new Error("Video yang diarkib tidak boleh ditolak — pulihkan dahulu.");
  const gate = await writeGate(bid, "smart_plus", "aset:videos");
  if (!gate.allowed) throw new Error(gate.reason ?? "Dikunci");
  // Same order as picked: per video, the accounts in the brand's order (the first gets the upload, the rest share it).
  const order = new Map(vids.map((id, i) => [id, i]));
  return {
    videos: videos.sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((v) => ({ id: v.id, name: v.name })),
    accounts: [...accounts].filter(([id]) => advs.includes(id)).map(([advertiser_id, advertiser_name]) => ({ advertiser_id, advertiser_name })),
    smart_fix: smartFix !== false,
  };
}

/**
 * The Push Log rows of a new push task — "Menunggu" until their item runs. A pair whose item already started (the
 * background worker can pick the task up first) has its own row: it is skipped, never doubled.
 */
export async function insertPendingPushes(bid: number, actor: Actor, jobId: number, plan: PushPlan) {
  const gate = await writeGate(bid, "smart_plus", "aset:videos");
  const mode = gate.mode === "live" && !gate.demo ? "live" : "dry_run";
  for (const v of plan.videos)
    for (const a of plan.accounts)
      await db
        .prepare(
          `INSERT INTO ads_video_pushes (brand_user_id, video_id, video_name, advertiser_id, advertiser_name, mode, status, smart_fix, job_id, created_by, created_by_name)
           SELECT ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM ads_video_pushes WHERE job_id = ? AND video_id = ? AND advertiser_id = ?)`
        )
        .run(bid, v.id, v.name, a.advertiser_id, a.advertiser_name, mode, plan.smart_fix, jobId, actor.id, actor.name, jobId, v.id, a.advertiser_id);
}

/** A cancelled push task: its rows that never ran are failed with a reason (not left "Menunggu"). */
export async function cancelPendingPushes(jobId: number) {
  await db
    .prepare("UPDATE ads_video_pushes SET status = 'failed', error = 'Dibatalkan.', updated_at = now() WHERE job_id = ? AND status IN ('pending', 'uploading')")
    .run(jobId);
}

const firstOf = (data: any) => (Array.isArray(data) ? data[0] : Array.isArray(data?.list) ? data.list[0] : data);
const idOf = (v: unknown) => (v != null && String(v).trim() ? String(v).trim() : null);
const stem = (s: string) => s.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 90) || "video";
/** File names are unique per ad account in TikTok: our name + a short stamp, as AdRate does on a clash. */
const stampName = (name: string, ext: string) => `${stem(name)}_${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 4)}.${ext}`;

async function brandToken(bid: number): Promise<string | null> {
  const c = await getConn(bid);
  return !c?.demo && c?.access_token_enc ? decryptToken(c.access_token_enc) : null;
}

/** Is this video in `adv`'s library and usable in ads? (/file/video/ad/info/ leaves out videos that can't be used.) */
async function videoUsable(bid: number, token: string, adv: string, id: string): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    try {
      const d = await withTtContext(bid, "ui", 15_000, () =>
        ttFetch("/file/video/ad/info/", { token, bigIntSafe: true, query: { advertiser_id: adv, video_ids: [id] } }));
      const list = Array.isArray(d?.list) ? d.list : [];
      if (list.some((x: any) => idOf(x?.video_id) === id)) return true;
    } catch {
      return true; // Can't check now: TikTok accepted it, keep it (no second copy).
    }
    if (i === 0) await new Promise((r) => setTimeout(r, 2500));
  }
  return false;
}

/**
 * Upload once, share by ID (WP-20): bind a video TikTok already has (made through the API or Ads Manager) into `adv`
 * with UPLOAD_BY_VIDEO_ID — the same video, nothing re-downloaded or re-encoded. Live: the new ID counts only when
 * /file/video/ad/info/ lists it as usable in `adv`; otherwise the caller uploads by URL instead.
 */
export async function shareVideoById(o: {
  bid: number; actor: Actor; jobId: number; adv: string; srcVideoId: string; name: string; ext?: string; after: Record<string, unknown>;
}): Promise<{ w: WriteResult; id: string | null; usable: boolean }> {
  const fileName = stampName(o.name, o.ext || o.name.toLowerCase().match(/\.(mp4|mov|mpeg|avi)$/)?.[1] || "mp4");
  const w = await runWrite({
    bid: o.bid, actor: o.actor, platform: "smart_plus", advertiserId: o.adv, objectType: "asset", objectId: "new", objectName: o.name,
    action: "upload", before: {}, after: { ...o.after, method: "UPLOAD_BY_VIDEO_ID" }, warnings: [], batchId: o.jobId, attempt: true,
    path: "/file/video/ad/upload/",
    body: { advertiser_id: o.adv, upload_type: "UPLOAD_BY_VIDEO_ID", video_id: o.srcVideoId, file_name: fileName },
    verify: async (token, data) => {
      const id = idOf(firstOf(data)?.video_id);
      if (!id) return { video_id: null };
      return (await videoUsable(o.bid, token, o.adv, id)) ? { video_id: id } : { video_id: null, unusable_id: id };
    },
  });
  const id = w.status === "ok" ? idOf((w.verified as any)?.video_id) : null;
  return { w, id, usable: w.status === "dry_run" || !!id };
}

/** An earlier copy of this library video to share by ID: a live one in another account, or (rehearsal) this task's own. */
async function shareSource(bid: number, videoId: number, adv: string, jobId: number): Promise<string | null> {
  const r = await db
    .prepare(
      `SELECT tiktok_video_id FROM ads_video_pushes
        WHERE brand_user_id = ? AND video_id = ? AND advertiser_id <> ? AND tiktok_video_id IS NOT NULL
          AND ((mode = 'live' AND status = 'success') OR (job_id = ? AND status = 'dry_run'))
        ORDER BY (job_id = ?) DESC NULLS LAST, id DESC LIMIT 1`
    )
    .get<{ tiktok_video_id: string }>(bid, videoId, adv, jobId, jobId);
  return r?.tiktok_video_id ?? null;
}

/** Spec problems TikTok's Smart Fix can repair (it fixes only low resolution and an unsupported size/ratio). */
function fixableFlaws(w: number | null, h: number | null): string[] {
  if (!w || !h) return [];
  const r = w / h;
  const fit = VIDEO_SPEC.ratios.find((x) => Math.abs(r - x.r) / x.r <= VIDEO_SPEC.tolerance);
  return !fit ? ["ILLEGAL_VIDEO_SIZE"] : w < fit.minW || h < fit.minH ? ["LOW_RESOLUTION"] : [];
}

type ItemOut = { ok: boolean; result: unknown; error: string | null; auditId: number | null; action?: string; before?: unknown; after?: unknown; warnings?: string[] };

/** One push item (lib/adsBatch.ts runItem): share by ID when a copy exists, else upload by URL (with Smart Fix). */
export async function runPushItem(
  bid: number, job: { id: number; config: unknown }, it: { advertiser_id: string }, actor: Actor, p: { video: number },
): Promise<ItemOut> {
  const adv = it.advertiser_id;
  const smartFix = (job.config as { smart_fix?: boolean } | null)?.smart_fix === true;
  const demo = await isDemo(bid);
  const v = await db
    .prepare("SELECT id::int AS id, name, path, status, width, height, duration_s::float AS duration_s FROM ads_videos WHERE id = ? AND brand_user_id = ?")
    .get<{ id: number; name: string; path: string; status: string; width: number | null; height: number | null; duration_s: number | null }>(p.video, bid);
  let push = await db
    .prepare("SELECT id::int AS id, status, advertiser_name FROM ads_video_pushes WHERE job_id = ? AND video_id = ? AND advertiser_id = ? ORDER BY id DESC LIMIT 1")
    .get<{ id: number; status: PushStatus; advertiser_name: string | null }>(job.id, p.video, adv);
  if (!push) {
    const acc = (await smartAccounts(bid, demo)).find((a) => a.advertiser_id === adv)?.advertiser_name ?? null;
    const g = await writeGate(bid, "smart_plus", "aset:videos");
    push = await db
      .prepare(
        `INSERT INTO ads_video_pushes (brand_user_id, video_id, video_name, advertiser_id, advertiser_name, mode, status, smart_fix, job_id, created_by, created_by_name)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?) RETURNING id::int AS id, status, advertiser_name`
      )
      .get<{ id: number; status: PushStatus; advertiser_name: string | null }>(bid, p.video, v?.name ?? `#${p.video}`, adv, acc, g.mode === "live" && !g.demo ? "live" : "dry_run", smartFix, job.id, actor.id, actor.name);
  }
  const pushId = push!.id;
  const after0 = { asset: v?.name ?? `#${p.video}`, to_advertiser: push!.advertiser_name ?? adv, smart_fix: smartFix };
  // Re-run after a lost lease: this pair already went through.
  if (push!.status === "success" || push!.status === "fixing" || push!.status === "dry_run")
    return { ok: true, result: { status: push!.status, reused: true }, error: null, auditId: null, action: "upload", before: {}, after: after0 };
  const set = (f: { status: PushStatus; error?: string | null; tiktok?: string | null; method?: string | null; fix?: string | null; flaws?: string[] | null; audit?: number | null; mode?: string }) =>
    db.prepare(
      `UPDATE ads_video_pushes SET status = ?, error = ?, tiktok_video_id = ?, method = COALESCE(?, method), fix_task_id = ?, flaw_types = ?::text[],
              audit_id = COALESCE(?, audit_id), mode = COALESCE(?, mode), updated_at = now() WHERE id = ?`
    ).run(f.status, f.error?.slice(0, 500) ?? null, f.tiktok ?? null, f.method ?? null, f.fix ?? null, f.flaws ?? null, f.audit ?? null, f.mode ?? null, pushId);
  const fail = async (msg: string) => {
    await set({ status: "failed", error: msg });
    return { ok: false, result: { status: "failed" }, error: msg, auditId: null, action: "upload", before: {}, after: after0 };
  };
  if (!v) return fail("Video ini sudah dipadam dari Pustaka Video.");
  if (v.status === "archived") return fail("Video yang diarkib tidak boleh ditolak — pulihkan dahulu.");
  await set({ status: "uploading" });
  const ext = v.path.split(".").pop() || "mp4";
  const warnings: string[] = [];

  // 1) Share by ID: a copy this task (or an earlier push) already made in another account.
  let w: WriteResult | null = null;
  let method: "url" | "video_id" = "url";
  let tiktok: string | null = null;
  const src = await shareSource(bid, v.id, adv, job.id);
  if (src) {
    const s = await shareVideoById({ bid, actor, jobId: job.id, adv, srcVideoId: src, name: v.name, ext, after: after0 });
    if (s.w.status === "blocked") w = s.w;
    else if (s.usable) { w = s.w; method = "video_id"; tiktok = s.id; }
    else warnings.push(s.w.status === "ok"
      ? "Salinan yang dikongsi melalui ID tidak boleh digunakan untuk iklan — video dimuat naik semula melalui pautan."
      : "Kongsi melalui ID tidak berjaya — video dimuat naik melalui pautan.");
  }

  // 2) Upload by URL (TikTok downloads a 15-minute signed link), with Smart Fix when on.
  if (!w) {
    const { data: signed } = await storageAdmin().storage.from(VIDEO_BUCKET).createSignedUrl(v.path, 900);
    if (!signed?.signedUrl) return fail("Storan tidak dapat menyediakan pautan video.");
    w = await runWrite({
      bid, actor, platform: "smart_plus", advertiserId: adv, objectType: "asset", objectId: "new", objectName: v.name,
      action: "upload", before: {}, after: { ...after0, method: "UPLOAD_BY_URL" }, warnings, batchId: job.id,
      path: "/file/video/ad/upload/",
      body: {
        advertiser_id: adv, upload_type: "UPLOAD_BY_URL", video_url: signed.signedUrl, file_name: stampName(v.name, ext),
        ...(smartFix ? { flaw_detect: true, auto_fix_enabled: true, auto_bind_enabled: true } : {}),
      },
      verify: async (_token, data) => {
        const d = firstOf(data);
        return { video_id: idOf(d?.video_id), fix_task_id: idOf(d?.fix_task_id), flaw_types: Array.isArray(d?.flaw_types) ? d.flaw_types.map(String) : null };
      },
    });
    const ver = (w.verified ?? {}) as { video_id?: string | null; fix_task_id?: string | null; flaw_types?: string[] | null };
    tiktok = w.status === "ok" ? ver.video_id ?? null : null;
    if (w.status === "ok" && ver.fix_task_id) {
      // TikTok is fixing it: the fixed copy's ID comes from the fix task (polled when the library is opened).
      await set({ status: "fixing", method, fix: ver.fix_task_id, flaws: ver.flaw_types ?? null, audit: w.auditId || null, mode: "live" });
      return { ok: true, result: { status: "fixing", method, fix_task_id: ver.fix_task_id }, error: null, auditId: w.auditId, action: "upload", before: {}, after: { ...after0, method: "UPLOAD_BY_URL" }, warnings };
    }
    if (w.status === "dry_run" && demo && smartFix) {
      // Demo rehearsal of Smart Fix: a video our spec check flags as fixable shows "Sedang dibaiki", then done.
      const flaws = fixableFlaws(v.width, v.height);
      if (flaws.length) {
        await set({ status: "fixing", method, fix: `DEMO-FIX-${pushId}`, flaws, audit: w.auditId || null, mode: "dry_run" });
        return { ok: true, result: { status: "fixing", method, demo: true }, error: null, auditId: w.auditId, action: "upload", before: {}, after: { ...after0, method: "UPLOAD_BY_URL" }, warnings };
      }
    }
  }

  const status: PushStatus = w.status === "ok" ? (tiktok ? "success" : "failed") : w.status === "dry_run" ? "dry_run" : w.status === "blocked" ? "blocked" : "failed";
  // Demo brands get a demo ID so the Create Ad picker can be tried end to end (never a real TikTok ID).
  if (status === "dry_run" && demo) tiktok = `DEMO-LIB-${v.id}`;
  const error = status === "failed" ? (w.status === "ok" ? "TikTok menerima video tetapi tidak memulangkan ID — semak pustaka video akaun iklan." : w.message ?? "Gagal")
    : status === "blocked" ? w.message ?? "Disekat" : null;
  await set({ status, error, tiktok, method, audit: w.auditId || null, mode: w.mode === "live" ? "live" : "dry_run" });
  if (status === "success" && method === "url" && specCheck(v.width, v.height, v.duration_s)?.ok !== false)
    await db.prepare("UPDATE ads_videos SET compliance = 'compliant', compliance_note = NULL WHERE id = ?").run(v.id);
  else if (status === "failed" && error && VIDEO_FLAW_RX.test(error))
    await db.prepare("UPDATE ads_videos SET compliance = 'non_compliant', compliance_note = ? WHERE id = ?").run(error.slice(0, 300), v.id);
  const ok = status === "success" || status === "dry_run";
  return {
    ok, result: { status, method, id: tiktok }, error, auditId: w.auditId, action: "upload", before: {},
    after: { ...after0, method: method === "video_id" ? "UPLOAD_BY_VIDEO_ID" : "UPLOAD_BY_URL" }, warnings,
  };
}

/**
 * The fixed video's ID in a Smart Fix task answer. Field names aren't pinned down, so: an explicit fixed / new video ID
 * anywhere (lists included), else a video_id inside a "fixed…" / "fix…" list — never a bare video_id (that may be
 * the original, flawed video).
 */
function fixedVideoId(x: any, depth = 0): string | null {
  if (!x || typeof x !== "object" || depth > 4) return null;
  if (Array.isArray(x)) { for (const y of x) { const id = fixedVideoId(y, depth + 1); if (id) return id; } return null; }
  for (const k of ["fixed_video_id", "fix_video_id", "new_video_id", "target_video_id"]) { const id = idOf(x[k]); if (id) return id; }
  for (const k of ["fixed_videos", "fixed_video", "fix_results", "fix_result"]) {
    const y = x[k];
    if (!y || typeof y !== "object") continue;
    const id = fixedVideoId(y, depth + 1) ?? (Array.isArray(y) ? y.map((z: any) => idOf(z?.video_id)).find(Boolean) ?? null : idOf(y.video_id));
    if (id) return id;
  }
  for (const k of ["results", "result", "videos", "list", "tasks"]) {
    const id = x[k] && typeof x[k] === "object" ? fixedVideoId(x[k], depth + 1) : null;
    if (id) return id;
  }
  return null;
}

/**
 * Follow Smart Fix: pushes still "fixing" (checked at most every 15 s each). Reads only — /video/fix/task/get/.
 * SUCCESS → the fixed copy's ID; FAILED or still not done after 30 minutes → failed with the reason.
 */
export async function pollFixing(bid: number | null, limit = 5): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT id::int AS id, brand_user_id::int AS bid, video_id::int AS video_id, advertiser_id, fix_task_id,
              (created_at < now() - ?::int * interval '1 minute') AS stale
         FROM ads_video_pushes
        WHERE status = 'fixing' AND (?::bigint IS NULL OR brand_user_id = ?::bigint) AND updated_at < now() - interval '15 seconds'
        ORDER BY updated_at LIMIT ?`
    )
    .all<{ id: number; bid: number; video_id: number | null; advertiser_id: string; fix_task_id: string | null; stale: boolean }>(FIX_GIVE_UP_MIN, bid, bid, limit);
  const touch = (id: number) => db.prepare("UPDATE ads_video_pushes SET updated_at = now() WHERE id = ?").run(id);
  const finish = (id: number, status: PushStatus, tiktok: string | null, error: string | null) =>
    db.prepare("UPDATE ads_video_pushes SET status = ?, tiktok_video_id = ?, error = ?, updated_at = now() WHERE id = ? AND status = 'fixing'")
      .run(status, tiktok, error, id);
  for (const r of rows) {
    if (!r.fix_task_id) { await finish(r.id, "failed", null, "Smart Fix tidak memulangkan ID tugasan."); continue; }
    if (r.fix_task_id.startsWith("DEMO-FIX-")) { await finish(r.id, "dry_run", `DEMO-LIB-${r.video_id ?? 0}`, null); continue; }
    const token = await brandToken(r.bid).catch(() => null);
    if (!token) { if (r.stale) await finish(r.id, "failed", null, "Smart Fix tidak dapat disemak — sambungan TikTok tiada."); else await touch(r.id); continue; }
    let d: any;
    try {
      d = await withTtContext(r.bid, "ui", 15_000, () =>
        ttFetch("/video/fix/task/get/", { token, bigIntSafe: true, query: { advertiser_id: r.advertiser_id, task_id: r.fix_task_id } }));
    } catch (e: any) {
      if (r.stale) await finish(r.id, "failed", null, `Smart Fix tidak dapat disemak: ${String(e?.message || e).slice(0, 200)}`);
      else await touch(r.id);
      continue;
    }
    const x = firstOf(d) ?? {};
    const st = String(x?.status ?? x?.task_status ?? x?.fix_status ?? d?.status ?? "").toUpperCase();
    const fixed = fixedVideoId(d);
    if (st === "SUCCESS" || (fixed && st !== "FAILED" && st !== "PROCESSING")) {
      if (fixed) await finish(r.id, "success", fixed, null);
      else await finish(r.id, "failed", null, "Smart Fix selesai tetapi TikTok tidak memulangkan ID video yang dibaiki — semak pustaka video akaun iklan.");
    } else if (st === "FAILED") {
      const why = String(x?.fail_reason ?? x?.message ?? x?.reason ?? "").slice(0, 200);
      await finish(r.id, "failed", null, why ? `Smart Fix TikTok gagal membaiki video ini: ${why}` : "Smart Fix TikTok gagal membaiki video ini.");
    } else if (r.stale) {
      await finish(r.id, "failed", null, `Smart Fix tidak selesai dalam ${FIX_GIVE_UP_MIN} minit — semak pustaka video akaun iklan di TikTok.`);
    } else await touch(r.id);
  }
  return rows.length;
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
