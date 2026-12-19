"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, Megaphone } from "lucide-react";
import { useT, useText } from "@/lib/lang";
import { BillingLinks } from "./billingLinks";
import { confirmDialog, toast } from "@/lib/swal";

/**
 * Sambungan → "Akaun iklan tanpa kedai (TTAM sahaja)": ad accounts in this TikTok login that match
 * no TikTok Shop (TTAM ads need no shop). The brand ticks which to use; they feed the TTAM tabs
 * (TTAM report, Kempen TTAM) and never the GMV Max pages. Hidden when there are none.
 */
type Acc = {
  advertiser_id: string; advertiser_name: string | null; currency: string | null; timezone: string | null;
  linked: boolean; history_done: boolean;
};

export function TtamLinksBlock({ onChanged }: { onChanged?: () => void }) {
  const t = useT();
  const tx = useText();
  const [accs, setAccs] = useState<Acc[] | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setErr("");
    try {
      const r = await fetch("/api/tiktok-ads/ttam-links", { cache: "no-store" });
      if (r.status === 403) { setAccs([]); return; }
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || "");
      setAccs(j.accounts ?? []);
      setPick(new Set((j.accounts ?? []).filter((a: Acc) => a.linked).map((a: Acc) => a.advertiser_id)));
    } catch (e: any) {
      setErr(e?.message || t("Tidak dapat memuatkan akaun iklan tanpa kedai."));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  if (!accs && !err) return null;
  if (accs && !accs.length) return null;

  const was = new Set((accs ?? []).filter((a) => a.linked).map((a) => a.advertiser_id));
  const dirty = (accs ?? []).some((a) => pick.has(a.advertiser_id) !== was.has(a.advertiser_id));
  const adds = [...pick].filter((id) => !was.has(id)).length;
  const drops = [...was].filter((id) => !pick.has(id)).length;

  async function save() {
    const lines: string[] = [];
    if (adds) lines.push(t("{n} akaun akan disambung untuk TTAM. Laporan TTAM 90 hari ditarik sekarang (baca sahaja).", { n: adds }));
    if (drops) lines.push(t("{n} akaun akan diputuskan. Data TTAM akaun itu dipadam dari dashboard (tiada perubahan di TikTok).", { n: drops }));
    const ok = await confirmDialog({ title: t("Simpan akaun TTAM?"), text: lines.join(" "), confirmText: t("Simpan"), cancelText: t("Batal") });
    if (!ok) return;
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/tiktok-ads/ttam-links", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ advertiser_ids: [...pick] }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || t("Gagal menyimpan. Cuba lagi."));
      setAccs(j.accounts ?? []);
      setPick(new Set((j.accounts ?? []).filter((a: Acc) => a.linked).map((a: Acc) => a.advertiser_id)));
      if (j.sync && !j.sync.ok) toast(`${t("Disimpan, tetapi kemas kini pertama gagal:")} ${tx(j.sync.note) ?? ""}`, "error");
      else toast(j.sync?.note ? tx(j.sync.note) ?? t("Disimpan") : t("Disimpan"), "success");
      onChanged?.();
    } catch (e: any) {
      setErr(e?.message || t("Gagal menyimpan. Cuba lagi."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="border-t border-line px-4 py-4" aria-label={t("Akaun iklan tanpa kedai (TTAM sahaja)")}>
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <Megaphone className="h-4 w-4 text-primary" aria-hidden="true" />{t("Akaun iklan tanpa kedai (TTAM sahaja)")}
      </p>
      <p className="mt-0.5 text-xs text-muted-fg">
        {t("Akaun iklan ini tidak dipadankan dengan mana-mana kedai TikTok Shop. Iklan TTAM tidak perlukan kedai — tandakan akaun yang mahu digunakan untuk tab TTAM (laporan TTAM & Kempen TTAM). Akaun ini tidak dikira dalam halaman GMV Max.")}
      </p>
      {err && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-danger">
          <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />{err}
          {!accs && <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={load}>{t("Cuba lagi")}</button>}
        </p>
      )}
      {accs && (
        <>
          <ul className="mt-3 divide-y divide-line/60 rounded-xl border border-line bg-white/60">
            {accs.map((a) => {
              const on = pick.has(a.advertiser_id);
              const id = `ttam-${a.advertiser_id}`;
              return (
                <li key={a.advertiser_id} className="flex items-start gap-3 px-3 py-2.5">
                  <input id={id} type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={on} disabled={busy}
                    onChange={(e) => setPick((s) => { const n = new Set(s); if (e.target.checked) n.add(a.advertiser_id); else n.delete(a.advertiser_id); return n; })} />
                  <div className="min-w-0 flex-1">
                    <label htmlFor={id} className="block cursor-pointer">
                      <span className="pv block truncate text-sm font-semibold text-ink">{a.advertiser_name || a.advertiser_id}</span>
                      <span className="block font-mono text-xs text-muted-fg">{a.advertiser_id}</span>
                      <span className="block text-xs text-muted-fg">{[a.timezone, a.currency].filter(Boolean).join(" · ") || "—"}</span>
                    </label>
                    <BillingLinks adv={a.advertiser_id} className="mt-1" />
                  </div>
                  <span className="shrink-0 text-xs">
                    {a.linked ? (
                      <span className="chip bg-emerald-100 text-emerald-800">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />{a.history_done ? t("Disambung (TTAM)") : t("Disambung · menarik sejarah")}
                      </span>
                    ) : <span className="chip bg-slate-100 text-slate-700">{t("Tidak disambung")}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="btn !py-2" disabled={!dirty || busy} onClick={() => void save()}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{t("Simpan pilihan TTAM")}
            </button>
            {dirty && !busy && (
              <button type="button" className="btn-ghost !py-2" onClick={() => setPick(new Set(was))}>{t("Batal")}</button>
            )}
            {busy && <span className="text-xs text-muted-fg">{t("Menyimpan & menarik laporan TTAM…")}</span>}
          </div>
        </>
      )}
    </section>
  );
}
