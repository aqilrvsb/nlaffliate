import db from "@/lib/db";

/**
 * Per-brand display preferences (brand_prefs). No row = the defaults: beginner mode ON,
 * "Langkah seterusnya" checklist shown. A granted marketer sees the brand's values, never edits them.
 */
export type BrandPrefs = { beginner: boolean; checklist_hidden: boolean };
export const DEFAULT_PREFS: BrandPrefs = { beginner: true, checklist_hidden: false };

export async function getPrefs(bid: number): Promise<BrandPrefs> {
  const r = await db
    .prepare("SELECT beginner, checklist_hidden FROM brand_prefs WHERE brand_user_id = ?")
    .get<BrandPrefs>(bid);
  return r ? { beginner: !!r.beginner, checklist_hidden: !!r.checklist_hidden } : { ...DEFAULT_PREFS };
}

export async function setPrefs(bid: number, p: Partial<BrandPrefs>): Promise<BrandPrefs> {
  const cur = await getPrefs(bid);
  const next = { ...cur, ...p };
  await db
    .prepare(
      `INSERT INTO brand_prefs (brand_user_id, beginner, checklist_hidden, updated_at) VALUES (?, ?, ?, now())
       ON CONFLICT (brand_user_id) DO UPDATE SET beginner = EXCLUDED.beginner, checklist_hidden = EXCLUDED.checklist_hidden, updated_at = now()`
    )
    .run(bid, next.beginner, next.checklist_hidden);
  return next;
}
