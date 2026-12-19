/**
 * Label Iklan TTAM (AdRate A8 "Labels"): named groups of the brand's TTAM ad accounts.
 * Peraturan Auto can target accounts directly or through labels; a label's accounts are read at run time,
 * so binding a new account to a label adds it to every rule that targets the label.
 */
import db from "@/lib/db";
import { MAX_TT_ACCOUNTS } from "@/lib/ttRules";

export type AdsLabel = { id: number; name: string; created_name: string | null; created_at: string; advertiser_ids: string[]; rules: number };

export const LABEL_NAME_MAX = 60;
export const LABELS_MAX = 100;

const arr = (v: unknown): string[] => {
  const x = typeof v === "string" ? JSON.parse(v) : v;
  return Array.isArray(x) ? x.map(String) : [];
};

/** Every label of a brand, with its bound accounts and how many TTAM rules target it. */
export async function listLabels(bid: number): Promise<AdsLabel[]> {
  const rows = await db
    .prepare(
      `SELECT l.id, l.name, l.created_name, l.created_at::text AS created_at,
              (SELECT COALESCE(json_agg(a.advertiser_id ORDER BY a.advertiser_id), '[]'::json)
                 FROM ads_label_accounts a WHERE a.label_id = l.id) AS advertiser_ids,
              (SELECT COUNT(*)::int FROM ads_rules r
                WHERE r.brand_user_id = l.brand_user_id AND r.engine = 'ads' AND r.targets -> 'label_ids' @> to_jsonb(l.id)) AS rules
         FROM ads_labels l WHERE l.brand_user_id = ? ORDER BY lower(l.name)`
    )
    .all<any>(bid);
  return rows.map((r) => ({
    id: Number(r.id), name: String(r.name), created_name: r.created_name ?? null, created_at: String(r.created_at),
    advertiser_ids: arr(r.advertiser_ids), rules: Number(r.rules),
  }));
}

/** The brand's own label ids among `ids` (anything else is dropped). */
export async function ownLabelIds(bid: number, ids: number[]): Promise<number[]> {
  const clean = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (!clean.length) return [];
  const rows = await db
    .prepare("SELECT id FROM ads_labels WHERE brand_user_id = ? AND id = ANY(?::bigint[])")
    .all<{ id: number }>(bid, clean);
  return rows.map((r) => Number(r.id));
}

/**
 * A rule's accounts: the ones picked directly, then every account bound to its labels (unique, in that order).
 * `ids` is capped at MAX_TT_ACCOUNTS; `total` is the uncapped count so the caller can say some were left out.
 */
export async function resolveTtTargets(bid: number, t: { advertiser_ids: string[]; label_ids?: number[] }): Promise<{ ids: string[]; total: number }> {
  const out = [...t.advertiser_ids];
  const labels = (t.label_ids ?? []).filter((n) => Number.isInteger(n) && n > 0);
  if (labels.length) {
    const rows = await db
      .prepare(
        `SELECT a.advertiser_id FROM ads_label_accounts a JOIN ads_labels l ON l.id = a.label_id
          WHERE l.brand_user_id = ? AND a.brand_user_id = ? AND a.label_id = ANY(?::bigint[])
          ORDER BY a.label_id, a.advertiser_id`
      )
      .all<{ advertiser_id: string }>(bid, bid, labels);
    for (const r of rows) out.push(String(r.advertiser_id));
  }
  const all = [...new Set(out)];
  return { ids: all.slice(0, MAX_TT_ACCOUNTS), total: all.length };
}

/** Deleting a label: drop it from every TTAM rule that targets it; a rule left with no target is switched off. */
export async function detachLabelFromRules(bid: number, labelId: number): Promise<number> {
  const rows = await db
    .prepare(
      `UPDATE ads_rules r
          SET targets = jsonb_set(r.targets, '{label_ids}',
                COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(r.targets -> 'label_ids') x WHERE x <> to_jsonb(?::bigint)), '[]'::jsonb)),
              enabled = r.enabled AND (
                jsonb_array_length(COALESCE(r.targets -> 'advertiser_ids', '[]'::jsonb)) > 0
                OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.targets -> 'label_ids') x WHERE x <> to_jsonb(?::bigint))),
              updated_at = now()
        WHERE r.brand_user_id = ? AND r.engine = 'ads' AND r.targets -> 'label_ids' @> to_jsonb(?::bigint)
        RETURNING r.id`
    )
    .all<{ id: number }>(labelId, labelId, bid, labelId);
  return rows.length;
}
