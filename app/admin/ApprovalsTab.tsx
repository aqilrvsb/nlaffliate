"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, Check, Loader2, MessageCircle, Phone, RefreshCw, UserCheck, UserX, Clock } from "lucide-react";
import Modal from "@/components/Modal";
import { alertDialog, toast } from "@/lib/swal";

type Row = {
  id: number;
  role: string;
  name: string;
  staff_id: string | null;
  phone: string | null;
  created_at: string;
  signup_source: string | null;
  approval_status: "pending" | "approved" | "rejected";
  approval_at: string | null;
  approval_reason: string | null;
  approved_by_name: string | null;
  approved_by_staff: string | null;
  /** The registrant's latest WhatsApp notice (lib/waOutbox): 'signup' or 'approved', in plain words. */
  wa_kind: string | null;
  wa_label: string | null;
  wa_tone: "ok" | "wait" | "bad" | null;
};
type Queue = {
  pending: Row[]; pending_total: number; recent: Row[];
  brands_active: number; tested_capacity: number;
  /** Latest account-message WhatsApp outcome (lib/waAccount), null before the first send. */
  wa: { ok: boolean; at: string; reason: string | null } | null;
};

const REASON_MIN = 3;
const REASON_MAX = 300;

const ROLE: Record<string, { label: string; cls: string }> = {
  affiliate: { label: "Affiliate", cls: "bg-primary/10 text-primary" },
  marketer: { label: "Marketer", cls: "bg-violet-100 text-violet-800" },
  brand: { label: "Brand", cls: "bg-sky-100 text-sky-800" },
};
const roleOf = (r: string) => ROLE[r] ?? { label: r, cls: "bg-muted text-ink" };

const BM_MONTHS = ["Jan", "Feb", "Mac", "Apr", "Mei", "Jun", "Jul", "Ogo", "Sep", "Okt", "Nov", "Dis"];
const MYT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "numeric", day: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const mytParts = (d: Date) => Object.fromEntries(MYT.formatToParts(d).map((p) => [p.type, p.value]));

/** Malaysia time, e.g. "22 Dis 20:15" (the year only when it is not this year). */
function fmtMyt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = mytParts(d);
  const year = p.year !== mytParts(new Date()).year ? ` ${p.year}` : "";
  return `${Number(p.day)} ${BM_MONTHS[Number(p.month) - 1]}${year} ${p.hour}:${p.minute}`;
}

const SELF_BADGE = "chip bg-muted text-ink";

const WA_TONE: Record<string, string> = {
  ok: "text-emerald-700",
  wait: "text-amber-800",
  bad: "text-danger",
};

/** "WhatsApp pendaftaran: dihantar ke WhatsApp" — the registrant's notice, from the outbox. */
function WaNotice({ row }: { row: Row }) {
  if (!row.wa_label) return null;
  const which = row.wa_kind === "approved" ? "WhatsApp kelulusan" : "WhatsApp pendaftaran";
  return (
    <p className={`flex items-start gap-1 text-xs ${WA_TONE[row.wa_tone ?? ""] ?? "text-muted-fg"}`}>
      <MessageCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="break-words">{which}: {row.wa_label}</span>
    </p>
  );
}
const DANGER_OUTLINE =
  "inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-danger/40 bg-white px-4 py-2.5 text-sm font-semibold text-danger transition-all duration-200 hover:bg-danger/5 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50";
const DANGER_SOLID =
  "inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-danger px-4 py-2.5 text-sm font-semibold text-white shadow-lift transition-all duration-200 hover:opacity-90 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50";

/**
 * Admin → Menunggu kelulusan. Every self-registration (affiliate, marketer, brand) waits here
 * until an admin presses Lulus or Tolak (lib/approvalQueue.ts). `onCount` keeps the sidebar
 * badge in step after every load and decision.
 */
export default function ApprovalsTab({ onCount }: { onCount?: (n: number) => void }) {
  const [data, setData] = useState<Queue | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [decide, setDecide] = useState<{ row: Row; action: "approve" | "reject" } | null>(null);

  const load = useCallback(async () => {
    setError("");
    setRefreshing(true);
    try {
      const res = await fetch("/api/admin/approvals", { cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Gagal memuatkan senarai kelulusan.");
      setData(d as Queue);
      onCount?.(Number(d.pending_total ?? d.pending?.length) || 0);
    } catch (e: any) {
      setError(e?.message || "Gagal memuatkan senarai kelulusan.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onCount]);
  // Load when the tab opens, then every minute while it is open (and at once when the admin
  // returns to the browser tab), so a new sign-up shows up without reloading the page.
  useEffect(() => {
    load();
    const id = setInterval(() => { if (document.visibilityState === "visible") load(); }, 60_000);
    const onShow = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onShow); };
  }, [load]);

  const pending = data?.pending ?? [];
  const recent = data?.recent ?? [];
  const total = data?.pending_total ?? pending.length;

  return (
    <section className="space-y-8">
      <div>
        <div className="mb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="section-title">Menunggu kelulusan{total > 0 ? ` (${total})` : ""}</h2>
            <button type="button" className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => load()} disabled={refreshing}>
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />Muat semula
            </button>
          </div>
          <p className="text-sm text-muted-fg">
            Pendaftaran sendiri (affiliate, marketer, brand) perlu diluluskan admin sebelum akaun boleh digunakan.
          </p>
          {data && (
            <p className="mt-1 text-xs text-muted-fg">
              Brand aktif sekarang: <span className="font-semibold text-ink">{data.brands_active}</span> / {data.tested_capacity} (kapasiti diuji)
            </p>
          )}
          {data?.wa && !data.wa.ok && (
            <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Notifikasi WhatsApp tidak berfungsi — semak Menunggu kelulusan secara berkala.
                {data.wa.reason ? <span className="block text-xs">Sebab: {data.wa.reason}.</span> : null}
              </span>
            </p>
          )}
        </div>

        {error && (
          <p className="mb-3 flex items-center gap-1.5 text-sm text-danger">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />{error}
          </p>
        )}

        {loading ? (
          <div className="card text-center text-sm text-muted-fg">
            <Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden="true" />Loading…
          </div>
        ) : pending.length === 0 ? (
          <div className="card text-center text-sm text-muted-fg">Tiada pendaftaran menunggu kelulusan.</div>
        ) : (
          <ul className="space-y-2">
            {pending.map((r) => {
              const role = roleOf(r.role);
              return (
                <li key={r.id} className="card flex flex-col gap-3 !p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`chip ${role.cls}`}>{role.label}</span>
                      {r.signup_source === "self" && <span className={SELF_BADGE}>Daftar sendiri</span>}
                    </div>
                    <p className="break-words font-semibold text-ink">{r.name}</p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-fg">
                      <span className="break-all font-mono text-ink/80">{r.staff_id ?? "—"}</span>
                      {r.phone && (
                        <span className="inline-flex items-center gap-1 break-all">
                          <Phone className="h-3 w-3 shrink-0" aria-hidden="true" />{r.phone}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1" title="Masa daftar (waktu Malaysia)">
                        <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />{fmtMyt(r.created_at)}
                      </span>
                    </div>
                    <WaNotice row={r} />
                  </div>
                  <div className="grid shrink-0 grid-cols-2 gap-2 sm:flex">
                    <button type="button" className="btn" onClick={() => setDecide({ row: r, action: "approve" })}>
                      <UserCheck className="h-4 w-4" aria-hidden="true" />Lulus
                    </button>
                    <button type="button" className={DANGER_OUTLINE} onClick={() => setDecide({ row: r, action: "reject" })}>
                      <UserX className="h-4 w-4" aria-hidden="true" />Tolak
                    </button>
                  </div>
                </li>
              );
            })}
            {total > pending.length && (
              <li className="text-center text-xs text-muted-fg">
                Menunjukkan {pending.length} yang terawal daripada {total}. Putuskan yang ini dahulu.
              </li>
            )}
          </ul>
        )}
      </div>

      <div>
        <h3 className="section-title mb-3">Keputusan terkini</h3>
        {!loading && recent.length === 0 ? (
          <div className="card text-center text-sm text-muted-fg">Belum ada keputusan.</div>
        ) : recent.length > 0 && (
          <ul className="glass divide-y divide-line/60 overflow-hidden rounded-2xl">
            {recent.map((r) => {
              const role = roleOf(r.role);
              const ok = r.approval_status === "approved";
              const by = r.approved_by_staff || r.approved_by_name || "admin";
              return (
                <li key={r.id} className="space-y-1 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`chip ${role.cls}`}>{role.label}</span>
                    {r.signup_source === "self" && <span className={SELF_BADGE}>Daftar sendiri</span>}
                    <span className={`chip ${ok ? "bg-emerald-100 text-emerald-800" : "bg-danger/10 text-danger"}`}>
                      {ok ? "Diluluskan" : "Ditolak"}
                    </span>
                  </div>
                  <p className="break-words text-sm">
                    <span className="font-semibold text-ink">{r.name}</span>
                    {r.staff_id && <span className="ml-2 break-all font-mono text-xs text-muted-fg">{r.staff_id}</span>}
                  </p>
                  <p className="break-words text-xs text-muted-fg">
                    {ok
                      ? `Diluluskan oleh ${by} · ${fmtMyt(r.approval_at)}`
                      : `Ditolak oleh ${by} · ${fmtMyt(r.approval_at)} · ${r.approval_reason ?? ""}`}
                  </p>
                  <WaNotice row={r} />
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <DecisionModal
        target={decide}
        brandsActive={data?.brands_active ?? 0}
        capacity={data?.tested_capacity ?? 30}
        onClose={() => setDecide(null)}
        onDone={() => { setDecide(null); load(); }}
      />
    </section>
  );
}

function DecisionModal({ target, brandsActive, capacity, onClose, onDone }: {
  target: { row: Row; action: "approve" | "reject" } | null;
  brandsActive: number; capacity: number;
  onClose: () => void; onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (target) { setReason(""); setError(""); setSaving(false); } }, [target]);

  const row = target?.row;
  const approve = target?.action === "approve";
  const role = row ? roleOf(row.role) : null;
  const trimmed = reason.trim().length;
  const reasonOk = trimmed >= REASON_MIN && trimmed <= REASON_MAX;

  async function submit() {
    if (!row || !target) return;
    if (!approve && !reasonOk) {
      setError(`Sebab penolakan diperlukan (${REASON_MIN}–${REASON_MAX} aksara).`);
      return;
    }
    setSaving(true); setError("");
    try {
      const res = await fetch(`/api/admin/approvals/${row.id}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(approve ? { action: "approve" } : { action: "reject", reason: reason.trim() }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 409 || res.status === 404) {
        // Someone else got there first (or the account is gone): show it and refresh the list.
        onDone();
        await alertDialog({ title: "Tidak berjaya", text: d.error || "Sudah diputuskan oleh admin lain.", variant: "warning" });
        return;
      }
      if (!res.ok) { setError(d.error || "Ralat."); return; }
      onDone();
      // The approval WhatsApp is queued in the outbox (sent 08:00–22:00 MYT), so say exactly that:
      // queued / sent / not sent (why) — never "received".
      if (!approve) {
        toast("Pendaftaran ditolak");
      } else if (d.wa_status === "queued") {
        await alertDialog({
          title: "Pendaftaran diluluskan",
          text: `WhatsApp kelulusan ${d.notify_note || "dalam giliran"}. Status terkini dipaparkan dalam Keputusan terkini.`,
          variant: "success",
        });
      } else if (d.notified === false) {
        await alertDialog({
          title: "Diluluskan — WhatsApp tidak dihantar",
          text: `Diluluskan — WhatsApp tidak dihantar (${d.notify_note || "gagal dihantar"}). Maklumkan pendaftar secara manual.`,
          variant: "warning",
        });
      } else {
        toast(d.notified ? "Pendaftaran diluluskan · WhatsApp kelulusan dihantar ke WhatsApp" : "Pendaftaran diluluskan");
      }
    } catch {
      setError("Ralat rangkaian. Cuba lagi.");
    } finally {
      setSaving(false);
    }
  }

  const over = row?.role === "brand" && brandsActive + 1 > capacity;

  return (
    <Modal open={!!target} onClose={onClose}
      title={approve ? "Luluskan pendaftaran?" : "Tolak pendaftaran?"}
      subtitle={row ? `${row.name} · ${row.staff_id ?? ""}` : ""}>
      {row && role && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`chip ${role.cls}`}>{role.label}</span>
            {row.signup_source === "self" && <span className={SELF_BADGE}>Daftar sendiri</span>}
            <span className="text-xs text-muted-fg">Daftar {fmtMyt(row.created_at)}</span>
          </div>

          {approve ? (
            <div className="space-y-2 text-sm">
              {row.role === "brand" && (
                <div className="rounded-xl bg-primary/5 px-3 py-2">
                  <p className="text-ink">Brand aktif sekarang: <span className="font-bold">{brandsActive}</span></p>
                  {over && (
                    <p className="mt-1 flex items-start gap-1.5 font-semibold text-amber-800">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      Melebihi kapasiti yang telah diuji ({capacity} brand).
                    </p>
                  )}
                </div>
              )}
              {row.role === "affiliate" ? (
                <p className="text-muted-fg">Selepas lulus, affiliate masih perlu diaktifkan oleh marketer.</p>
              ) : (
                <p className="text-muted-fg">Akaun akan diaktifkan dan boleh log masuk serta-merta.</p>
              )}
              <p className="text-xs text-muted-fg">
                {row.phone ? `WhatsApp kelulusan akan dihantar ke ${row.phone} (antara 08:00–22:00).` : "Tiada nombor telefon — WhatsApp kelulusan tidak dapat dihantar."}
              </p>
            </div>
          ) : (
            <div>
              <label className="label" htmlFor="rej-reason">Sebab penolakan</label>
              <textarea id="rej-reason" className="input resize-y" rows={3} maxLength={REASON_MAX}
                value={reason} onChange={(e) => setReason(e.target.value)} autoFocus
                placeholder="Contoh: Maklumat tidak lengkap / bukan ahli pasukan." />
              <p className={`mt-1 text-right text-xs ${trimmed > 0 && !reasonOk ? "text-danger" : "text-muted-fg"}`}>
                {trimmed}/{REASON_MAX} (min {REASON_MIN})
              </p>
              <p className="text-xs text-muted-fg">Akaun kekal tidak aktif. Tiada WhatsApp dihantar.</p>
            </div>
          )}

          {error && (
            <p className="flex items-center gap-1.5 text-sm text-danger">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />{error}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2 pt-1 sm:flex sm:justify-end">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>Batal</button>
            {approve ? (
              <button type="button" className="btn" onClick={submit} disabled={saving}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}Lulus
              </button>
            ) : (
              <button type="button" className={DANGER_SOLID} onClick={submit} disabled={saving || !reasonOk}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <UserX className="h-4 w-4" aria-hidden="true" />}Tolak
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
