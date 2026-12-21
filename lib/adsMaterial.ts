import { writeError } from "@/lib/ttErrors";
import db from "@/lib/db";
import { runWrite, writeGate, type Actor, type Gate } from "@/lib/adsWrite";
import { NO_SCOPE, getConn, smartAccounts, str } from "@/lib/adsSmart";
import { httpsOrNull } from "@/lib/adsSmartCreative";
import { decryptToken, ttFetch } from "@/lib/tiktokAds";
import { withTtContext } from "@/lib/ttLimit";
import { assetNewId, assetStepRequest, knownCopies, recordAssetCopy, type BatchAsset } from "@/lib/adsBatchCreate";
import { shareVideoById } from "@/lib/adsVideos";

/**
 * Aset → Salin Bahan (key asset-copy), AdRate "Material Copy": copy a source ad account's custom identities
 * (with avatar) and/or ALL its videos into up to 50 target ad accounts. No per-video choice (as in AdRate).
 * Runs as one batch task (ads_batch_jobs kind "copy", config.material_copy) with one item per asset × target;
 * each item fails alone and can be retried:
 *   vcopy:<video_id>   re-upload by URL into the target (/file/video/ad/upload/ UPLOAD_BY_URL from the source's
 *                      preview URL, read when the item runs); a copy an earlier task made (ads_asset_copies) is reused
 *   idcopy:<identity>  /identity/get/ on the target first (same display name already there = reused), then the avatar
 *                      (/file/image/ad/upload/ UPLOAD_BY_URL) and /identity/create/
 * Every write goes through lib/adsWrite.ts (gate, dry run, audit, per-account lock). Images are not copied.
 */

/** items = copies per task (a bigger copy is split into several queued tasks); total = copies per Salin Bahan. */
export const MATERIAL_LIMITS = { targets: 50, items: 400, total: 4000, videoPages: 10 } as const;
export type MatContent = { identity: boolean; video: boolean };
export type MatVideo = { video_id: string; name: string; duration: number | null };
export type MatIdentity = { identity_id: string; name: string; avatar: string | null };
export type MatSource = { videos: MatVideo[]; identities: MatIdentity[]; more: boolean };
export type MaterialConfig = {
  material_copy: true; live: boolean; content: MatContent;
  source: { advertiser_id: string; name: string };
  targets: { advertiser_id: string; name: string }[];
  /** Video copies (vcopy items point here by index). */
  assets: BatchAsset[];
  /** Source identities (idcopy items point here by index). */
  identities: MatIdentity[];
};
export type MaterialPayload = { kind: "asset_copy"; step: string; asset?: number; identity?: number };
export type MatTargetPlan = { advertiser_id: string; name: string; videos: number; reused: number; identities: number };
export type MaterialPlan = { source: { advertiser_id: string; name: string }; content: MatContent; src: MatSource; targets: MatTargetPlan[]; items: number; config: MaterialConfig };

async function conn(bid: number): Promise<{ demo: boolean; tok: string }> {
  const c = await getConn(bid);
  if (c?.demo) return { demo: true, tok: "" };
  if (!c?.access_token_enc) throw new Error(NO_SCOPE);
  return { demo: false, tok: decryptToken(c.access_token_enc) };
}
const read = (bid: number, tok: string, path: string, query: Record<string, unknown>) =>
  withTtContext(bid, "ui", 25_000, () => ttFetch(path, { token: tok, bigIntSafe: true, query }));

export async function materialMeta(bid: number): Promise<{ demo: boolean; gate: Gate; accounts: { advertiser_id: string; advertiser_name: string }[]; limits: typeof MATERIAL_LIMITS }> {
  const { demo } = await conn(bid);
  const gate = await writeGate(bid, "smart_plus", "aset:material");
  const accounts = (await smartAccounts(bid, demo)).map((a) => ({ advertiser_id: a.advertiser_id, advertiser_name: a.advertiser_name }));
  return { demo, gate, accounts, limits: MATERIAL_LIMITS };
}

/* ── Source account ─────────────────────────────────────────────── */

const DEMO_SOURCE = (adv: string): MatSource => ({
  videos: Array.from({ length: 6 }, (_, i) => ({ video_id: `DEMO-VID-${i + 1}`, name: `video_demo_${i + 1}.mp4`, duration: 12 + i * 5 })),
  identities: [
    { identity_id: `DEMO-CID-${adv.slice(-1)}1`, name: "Kedai Demo Rasmi", avatar: null },
    { identity_id: `DEMO-CID-${adv.slice(-1)}2`, name: "Promo Demo", avatar: null },
  ],
  more: false,
});

/** Custom identities (CUSTOMIZED_USER) of one account. */
async function customIdentities(bid: number, tok: string, adv: string): Promise<MatIdentity[]> {
  const d = await read(bid, tok, "/identity/get/", { advertiser_id: adv, identity_type: "CUSTOMIZED_USER", page: 1, page_size: 100 });
  return (Array.isArray(d?.identity_list) ? d.identity_list : Array.isArray(d?.list) ? d.list : [])
    .map((x: any) => ({ identity_id: str(x?.identity_id), name: str(x?.display_name) || str(x?.identity_id), avatar: httpsOrNull(x?.profile_image) }))
    .filter((x: MatIdentity) => x.identity_id);
}

export async function materialSource(bid: number, adv: string, content: MatContent = { identity: true, video: true }): Promise<MatSource> {
  const { demo, tok } = await conn(bid);
  if (!(await smartAccounts(bid, demo)).some((a) => a.advertiser_id === adv)) throw new Error("Akaun iklan ini bukan milik brand ini.");
  if (demo) {
    // Same content filter as live: an unticked kind is neither shown nor copied.
    const d = DEMO_SOURCE(adv);
    return { videos: content.video ? d.videos : [], identities: content.identity ? d.identities : [], more: content.video ? d.more : false };
  }
  const out: MatSource = { videos: [], identities: [], more: false };
  if (content.video) {
    for (let page = 1; page <= MATERIAL_LIMITS.videoPages; page++) {
      const d = await read(bid, tok, "/file/video/ad/search/", { advertiser_id: adv, page, page_size: 100, sort_field: "CREATE_TIME" });
      const list = Array.isArray(d?.list) ? d.list : [];
      for (const v of list) {
        const id = str(v?.video_id);
        if (id) out.videos.push({ video_id: id, name: str(v?.file_name) || id, duration: Number(v?.duration) ? Math.round(Number(v.duration)) : null });
      }
      const total = Number(d?.page_info?.total_page ?? 1);
      if (!list.length || page >= total) break;
      if (page === MATERIAL_LIMITS.videoPages) out.more = true;
    }
  }
  if (content.identity) out.identities = await customIdentities(bid, tok, adv);
  return out;
}

/* ── Plan (preview and start use the same) ──────────────────────── */

export async function planMaterial(bid: number, raw: any): Promise<MaterialPlan> {
  const content: MatContent = { identity: raw?.content?.identity === true, video: raw?.content?.video === true };
  if (!content.identity && !content.video) throw new Error("Pilih sekurang-kurangnya satu kandungan untuk disalin.");
  const { demo } = await conn(bid);
  const accounts = new Map((await smartAccounts(bid, demo)).map((a) => [a.advertiser_id, a.advertiser_name]));
  const srcAdv = str(raw?.source).trim();
  if (!accounts.has(srcAdv)) throw new Error("Pilih akaun iklan sumber.");
  const targetIds: string[] = [...new Set<string>((Array.isArray(raw?.targets) ? raw.targets : []).map((x: unknown) => str(x).trim()))].filter((x) => x && x !== srcAdv);
  if (!targetIds.length) throw new Error("Pilih sekurang-kurangnya satu akaun iklan sasaran.");
  if (targetIds.length > MATERIAL_LIMITS.targets) throw new Error(`Maksimum ${MATERIAL_LIMITS.targets} akaun iklan sasaran.`);
  if (targetIds.some((a) => !accounts.has(a))) throw new Error("Akaun iklan ini bukan milik brand ini.");
  const src = await materialSource(bid, srcAdv, content);
  if (src.more) throw new Error(`Akaun sumber ada lebih daripada ${MATERIAL_LIMITS.videoPages * 100} video — Salin Bahan menyalin semua video; ini melebihi had satu tugasan.`);
  if (!src.videos.length && !src.identities.length)
    throw new Error(content.video && content.identity ? "Akaun sumber tiada video atau identiti tersuai untuk disalin."
      : content.video ? "Akaun sumber tiada video untuk disalin." : "Akaun sumber tiada identiti tersuai untuk disalin.");
  const srcName = accounts.get(srcAdv) ?? srcAdv;
  const assets: BatchAsset[] = [];
  const targets: MatTargetPlan[] = [];
  let items = 0;
  for (const adv of targetIds) {
    const name = accounts.get(adv) ?? adv;
    // A video an earlier task already copied into this account is reused, not uploaded again.
    const known = content.video ? await knownCopies(bid, "video", srcAdv, src.videos.map((v) => v.video_id), adv) : new Map<string, string>();
    let videos = 0;
    for (const v of src.videos) {
      if (known.has(v.video_id)) continue;
      assets.push({ adv, adv_name: name, kind: "video", src: v.video_id, src_adv: srcAdv, lib: null, name: v.name });
      videos++;
    }
    targets.push({ advertiser_id: adv, name, videos, reused: known.size, identities: src.identities.length });
    items += videos + src.identities.length;
  }
  if (!items) throw new Error("Semua video sudah disalin ke akaun sasaran ini sebelum ini — tiada apa untuk disalin.");
  if (items > MATERIAL_LIMITS.total) throw new Error(`Terlalu banyak salinan (${items}) — maksimum ${MATERIAL_LIMITS.total} sekali gus. Kurangkan akaun sasaran.`);
  const live = (await writeGate(bid, "smart_plus", "aset:material")).mode === "live" && !demo;
  return {
    source: { advertiser_id: srcAdv, name: srcName }, content, src, targets, items,
    config: {
      material_copy: true, live, content, source: { advertiser_id: srcAdv, name: srcName },
      targets: targets.map((x) => ({ advertiser_id: x.advertiser_id, name: x.name })), assets, identities: src.identities,
    },
  };
}

/* ── One item (called from lib/adsBatch.ts runItem) ─────────────── */

type ItemOut = { ok: boolean; result: unknown; error: string | null; auditId: number | null; action?: string; before?: unknown; after?: unknown; warnings?: string[] };
const NO_ID = "TikTok menerima permintaan tetapi tidak memulangkan ID — klik Cuba semula untuk menyemak semula.";

export async function runMaterialItem(
  bid: number, job: { id: number; config: unknown }, it: { advertiser_id: string }, actor: Actor, p: MaterialPayload,
): Promise<ItemOut> {
  const cfg = job.config as MaterialConfig | null;
  if (!cfg?.material_copy) throw new Error("Tugasan ini bukan Salin Bahan.");
  const g = await writeGate(bid, "smart_plus", "aset:material");
  const live = g.mode === "live" && !g.demo;
  // The whole task runs in one mode: a rehearsal never half-turns into live writes.
  if (live !== !!cfg.live) throw new Error("Mod kawalan iklan berubah semasa tugasan ini — mulakan semula dari Salin Bahan.");
  const srcName = cfg.source?.name ?? "";

  if (p.step.startsWith("vcopy:")) {
    const a = (cfg.assets ?? [])[p.asset ?? -1];
    if (!a || a.adv !== it.advertiser_id) throw new Error("Video ini tiada lagi dalam tugasan — mulakan semula dari Salin Bahan.");
    const after = { asset: a.name, kind: "video", from_advertiser: srcName || a.src_adv };
    const known = (await knownCopies(bid, "video", a.src_adv, [a.src], a.adv)).get(a.src);
    if (known) return { ok: true, result: { status: "exists", step: p.step, id: known }, error: null, auditId: null, action: "upload", before: {}, after };
    // WP-20: share the same video by ID first (lossless, nothing re-downloaded); by URL only if that isn't usable.
    const sh = await shareVideoById({ bid, actor, jobId: job.id, adv: a.adv, srcVideoId: a.src, name: a.name, after });
    const shAfter = { ...after, method: "UPLOAD_BY_VIDEO_ID" };
    if (sh.w.status === "blocked") return { ok: false, result: { status: "blocked", step: p.step }, error: writeError(sh.w), auditId: sh.w.auditId, action: "upload", before: {}, after: shAfter };
    if (sh.usable) {
      if (sh.w.status === "ok" && sh.id) await recordAssetCopy(bid, actor, job.id, a, sh.id, sh.w.auditId || null);
      return { ok: true, result: { status: sh.w.status, step: p.step, id: sh.id, method: "video_id" }, error: null, auditId: sh.w.auditId, action: "upload", before: {}, after: shAfter };
    }
    const fallback = sh.w.status === "ok"
      ? "Salinan yang dikongsi melalui ID tidak boleh digunakan untuk iklan — video dimuat naik semula melalui pautan."
      : "Kongsi melalui ID tidak berjaya — video dimuat naik melalui pautan.";
    const s = await assetStepRequest(bid, a, live);
    const urlAfter = { ...after, method: "UPLOAD_BY_URL" };
    const r = await runWrite({
      bid, platform: "smart_plus", actor, advertiserId: a.adv, objectType: "asset", objectId: "new", objectName: s.name,
      action: "upload", before: {}, after: urlAfter, warnings: [fallback], path: s.path, body: s.body,
      verify: async (_t, data) => ({ id: assetNewId("video", data) }), batchId: job.id,
    });
    const id = ((r.verified ?? {}) as { id?: string | null }).id ?? null;
    if (r.status === "ok" && id) await recordAssetCopy(bid, actor, job.id, a, id, r.auditId || null);
    const noId = r.status === "ok" && !id;
    const ok = (r.status === "ok" && !noId) || r.status === "dry_run";
    return { ok, result: { status: r.status, step: p.step, id, method: "url" }, error: ok ? null : noId ? NO_ID : writeError(r), auditId: r.auditId, action: "upload", before: {}, after: urlAfter, warnings: [fallback] };
  }

  if (p.step.startsWith("idcopy:")) {
    const src = (cfg.identities ?? [])[p.identity ?? -1];
    if (!src) throw new Error("Identiti ini tiada lagi dalam tugasan — mulakan semula dari Salin Bahan.");
    return copyIdentity(bid, actor, job.id, it.advertiser_id, src, cfg.source.advertiser_id, srcName, live, p.step);
  }
  throw new Error("Langkah tidak dikenali.");
}

/**
 * Recreate a custom identity (display name + avatar) in `adv`: Salin Bahan, and Batch Create when an account lacks the
 * main account's custom identity (WP-07). Same display name already there = reused; the avatar is read fresh when live.
 */
export async function copyIdentity(
  bid: number, actor: Actor, jobId: number, adv: string, src: MatIdentity, srcAdv: string, srcName: string, live: boolean, step: string,
): Promise<ItemOut> {
  const after = { identity: src.name, from_advertiser: srcName || srcAdv };
  let avatar = src.avatar;
  if (live) {
    const c = await getConn(bid);
    if (!c?.access_token_enc) throw new Error(NO_SCOPE);
    const tok = decryptToken(c.access_token_enc);
    // Already in the target (same display name)? Reuse it — a second identity with the same name helps no one.
    const there = (await customIdentities(bid, tok, adv)).find((x) => x.name.trim().toLowerCase() === src.name.trim().toLowerCase());
    if (there) return { ok: true, result: { status: "exists", step, id: there.identity_id }, error: null, auditId: null, action: "create", before: {}, after };
    // The avatar link TikTok gave at preview time may have expired: read the source again.
    const fresh = (await customIdentities(bid, tok, srcAdv)).find((x) => x.identity_id === src.identity_id);
    if (fresh) avatar = fresh.avatar;
  }
  let imageId: string | null = null;
  if (avatar || !live) {
    const stamp = Date.now().toString(36).slice(-6);
    const up = await runWrite({
      bid, platform: "smart_plus", actor, advertiserId: adv, objectType: "asset", objectId: "new", objectName: `${src.name} (avatar)`,
      action: "upload", before: {}, after: { asset: `${src.name} (avatar)`, kind: "image", from_advertiser: srcName || srcAdv }, warnings: [],
      path: "/file/image/ad/upload/",
      body: { advertiser_id: adv, upload_type: "UPLOAD_BY_URL", image_url: avatar ?? "<avatar identiti sumber>", file_name: `avatar_${src.name.replace(/[^\w.\- ]+/g, "_").slice(0, 60)}_${stamp}` },
      verify: async (_t, data) => ({ id: assetNewId("image", data) }), batchId: jobId,
    });
    imageId = ((up.verified ?? {}) as { id?: string | null }).id ?? null;
    if (up.status !== "ok" && up.status !== "dry_run")
      return { ok: false, result: { status: up.status, step }, error: writeError(up), auditId: up.auditId, action: "create", before: {}, after };
    if (up.status === "ok" && !imageId)
      return { ok: false, result: { status: up.status, step }, error: NO_ID, auditId: up.auditId, action: "create", before: {}, after };
  }
  const r = await runWrite({
    bid, platform: "smart_plus", actor, advertiserId: adv, objectType: "identity", objectId: "new", objectName: src.name,
    action: "identity_create", before: {}, after, warnings: [], path: "/identity/create/",
    body: { advertiser_id: adv, display_name: src.name.slice(0, 100), ...(imageId ? { image_uri: imageId } : !live ? { image_uri: "<ID avatar baharu>" } : {}) },
    verify: async (_t, data) => ({ id: data?.identity_id != null ? str(data.identity_id) : null }), batchId: jobId,
  });
  const id = ((r.verified ?? {}) as { id?: string | null }).id ?? null;
  const noId = r.status === "ok" && !id;
  const ok = (r.status === "ok" && !noId) || r.status === "dry_run";
  return { ok, result: { status: r.status, step, id }, error: ok ? null : noId ? NO_ID : writeError(r), auditId: r.auditId, action: "create", before: {}, after };
}

/** The items of a plan, in order: per target account, its identities first (small), then its videos. */
export function materialItems(plan: MaterialPlan) {
  const out: { advertiser_id: string; object_type: string; object_id: null; object_name: string; action: string; payload: MaterialPayload; before: object; after: object }[] = [];
  for (const t of plan.targets) {
    plan.config.identities.forEach((x, j) => out.push({
      advertiser_id: t.advertiser_id, object_type: "identity", object_id: null, object_name: x.name, action: "create",
      payload: { kind: "asset_copy", step: `idcopy:${x.identity_id}`, identity: j }, before: {},
      after: { identity: x.name, from_advertiser: plan.source.name },
    }));
    plan.config.assets.forEach((a, i) => {
      if (a.adv !== t.advertiser_id) return;
      out.push({
        advertiser_id: a.adv, object_type: "asset", object_id: null, object_name: a.name, action: "upload",
        payload: { kind: "asset_copy", step: `vcopy:${a.src}`, asset: i }, before: {},
        after: { asset: a.name, kind: "video", from_advertiser: plan.source.name },
      });
    });
  }
  return out;
}

/** Task History rows (newest 100). */
export async function materialJobs(bid: number) {
  return db
    .prepare(
      `SELECT id, status, mode, total, done, failed, actor_name, config->'content' AS content, config->'source' AS source,
              jsonb_array_length(COALESCE(config->'targets', '[]'::jsonb))::int AS targets,
              to_char(created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI:SS') AS created_at
         FROM ads_batch_jobs
        WHERE brand_user_id = ? AND kind = 'copy' AND config->>'material_copy' = 'true'
        ORDER BY created_at DESC LIMIT 100`
    )
    .all<Record<string, unknown>>(bid);
}
