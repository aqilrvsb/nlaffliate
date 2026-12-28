/**
 * "Guna device default" for the brand's Report LIVE WhatsApp (Profile card, lib/liveWaReport.ts).
 *
 * A brand either keeps its own PeningBot instance (wa_live_reports.device_enc) or ticks
 * default_device: it then sends from the instance of DEFAULT_DEVICE_BRAND (QASTCADE, whose instance
 * is the admin PeningBot device). It is read at send time, never copied: when QASTCADE updates its
 * instance, every default brand follows on its next report. The default instance id never leaves the
 * server, and the card never names the brand it comes from (it shows only "Device default PeningBot",
 * its WhatsApp name / number and connection). It is the instance of that brand's FIRST report
 * (seq 1): another report of it never changes the default.
 */
export const DEFAULT_DEVICE_BRAND = 112;

/** The instance a report row sends from (encrypted), as SQL on the row alias `r`: its own, or the default. */
export const DEVICE_SQL = (r: string) =>
  `(CASE WHEN ${r}.default_device
         THEN (SELECT d.device_enc FROM wa_live_reports d
                WHERE d.brand_user_id = ${DEFAULT_DEVICE_BRAND} AND d.seq = 1 AND NOT d.default_device)
         ELSE ${r}.device_enc END)`;
