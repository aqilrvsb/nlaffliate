-- 22 Dec 2026: LIVE Sekarang's own pulls (app/api/brand/live-refresh) are logged in brand_sync_runs as
-- source 'live_view', apart from the dispatcher's 'live' runs. Apply BEFORE the code deploy (the insert
-- is best-effort, so the old constraint would only drop those rows, never fail the page).
BEGIN;
ALTER TABLE brand_sync_runs DROP CONSTRAINT brand_sync_runs_source_check;
ALTER TABLE brand_sync_runs ADD CONSTRAINT brand_sync_runs_source_check
  CHECK (source = ANY (ARRAY['ads'::text, 'shop'::text, 'live'::text, 'history'::text, 'live_view'::text]));
COMMIT;
