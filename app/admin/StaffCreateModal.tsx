"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, AlertCircle, Check } from "lucide-react";
import Modal from "@/components/Modal";
import { alertDialog } from "@/lib/swal";

/**
 * Admin provisions a marketer or a leader marketer.
 *
 * No email, no chosen password — the Staff ID (MNL-### / LMNL-###) and its
 * matching first password are generated server-side and shown on screen. No
 * WhatsApp carries login details (owner decision 22 Dec 2026): the admin hands
 * them over in person.
 *
 * Leaders aren't self-service, so they go through an admin-only endpoint;
 * marketers reuse the public register route.
 */
export default function StaffCreateModal({
  open, onClose, role = "marketer",
}: {
  open: boolean; onClose: () => void; role?: "marketer" | "leader";
}) {
  const router = useRouter();
  const isLeader = role === "leader";
  const label = isLeader ? "Leader Marketer" : "Marketer";
  const idHint = isLeader ? "LMNL-###" : "MNL-###";

  const [f, setF] = useState({ name: "", phone: "", address: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setF({ name: "", phone: "", address: "" });
    setError("");
  }, [open]);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError("");
    const res = await fetch(isLeader ? "/api/admin/create-leader" : "/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(isLeader ? f : { ...f, role: "marketer" }),
    });
    const data = await res.json();
    setSaving(false);
    if (!res.ok) return setError(data.error || "Gagal.");

    // Login details never go by WhatsApp. A leader gets no WhatsApp at all; a marketer made through
    // the register route gets only its sign-up confirmation (no password), reported honestly.
    const signup = isLeader
      ? ""
      : `WhatsApp pendaftaran: ${data.notified ? "dihantar ke WhatsApp" : data.notify_note || (data.wa_status === "queued" ? "dalam giliran" : "tidak dihantar")}.\n`;
    await alertDialog({
      title: `${label} dibuka`,
      text: `ID Staff: ${data.staff_id}\nPassword pertama: sama dengan ID Staff\n\n${signup}Tiada WhatsApp butiran log masuk dihantar — sila berikan butiran log masuk kepada mereka sendiri.`,
      variant: "success",
    });
    onClose();
    router.refresh();
  }

  return (
    <Modal open={open} onClose={onClose} title={`Add ${label}`}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <label className="label" htmlFor="mk-name">Full name</label>
          <input id="mk-name" className="input" value={f.name} onChange={set("name")}
            required autoFocus placeholder="e.g. Ahmad Faiz" />
        </div>
        <div>
          <label className="label" htmlFor="mk-phone">No WhatsApp</label>
          <input id="mk-phone" className="input" value={f.phone} onChange={set("phone")}
            required placeholder="0123456789" />
        </div>
        <div>
          <label className="label" htmlFor="mk-addr">
            Alamat <span className="font-normal text-muted-fg">(optional)</span>
          </label>
          <input id="mk-addr" className="input" value={f.address} onChange={set("address")}
            placeholder="Alamat" />
        </div>

        <p className="rounded-xl bg-primary/5 px-3 py-2 text-xs text-muted-fg">
          ID Staff ({idHint}) dijana automatik; password pertama sama dengan ID Staff.
          Tiada WhatsApp dihantar — berikan butiran log masuk kepada mereka sendiri.
          {label} boleh login serta-merta dan tukar password kemudian.
        </p>

        {error && (
          <p className="flex items-center gap-1.5 text-sm text-danger">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />{error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={saving}>
            {saving
              ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Saving…</>
              : <><Check className="h-4 w-4" aria-hidden="true" />Save</>}
          </button>
        </div>
      </form>
    </Modal>
  );
}
