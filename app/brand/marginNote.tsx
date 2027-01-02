"use client";

import { useEffect, useState } from "react";
import { Percent, X } from "lucide-react";
import { useT } from "@/lib/lang";
import { MY_FEES, commissionFor, type Margin } from "@/lib/margin";
import { Note } from "./kit";
import { useBrandMargin } from "./breakEven";

/** Under a campaign table: which margin and fees "pulang modal" and "untung anggaran" were worked out from. */
export function MarginNote({ margin: m }: { margin: Margin }) {
  const t = useT();
  const c = commissionFor(m);
  const extra = [
    m.bxp ? t("BXP {v}%", { v: MY_FEES.bxp_pct }) : "",
    m.affiliate_pct > 0 ? t("affiliate {v}%", { v: m.affiliate_pct }) : "",
    m.coupon_pct ? t("diskaun/kupon {v}%", { v: m.coupon_pct }) : "",
  ].filter(Boolean).map((x) => `, ${x}`).join("");
  return (
    <Note>
      {m.actual_pct != null ? t("Pulang modal & untung = anggaran: margin kasar {m}%, semua caj TikTok, komisen affiliate dan pos {f}% daripada penyata bayaran 90 hari{e}.", { m: m.margin_pct, f: m.actual_pct, e: m.coupon_pct ? `, ${t("diskaun/kupon {v}%", { v: m.coupon_pct })}` : "" })
        : t("Pulang modal & untung = anggaran: margin kasar {m}%, komisen TikTok Shop {c}% ({k}), transaksi {x}%{e}, RM{p} + SST setiap pesanan. Yuran disemak {d}.", {
        m: m.margin_pct, c: c.pct, k: c.picked ? String(m.fee_category).split("/")[1] : t("kategori belum dipilih"),
        x: MY_FEES.transaction_pct, e: extra, p: MY_FEES.platform_fee_base_rm.toFixed(2), d: MY_FEES.reviewed.split("-").reverse().join("/"),
      })}{" "}
      {!m.coupon_pct && <>{t("GMV Max ikut harga sebelum diskaun: isi diskaun/kupon supaya untung lebih tepat.")}{" "}</>}
      <a href="/profile#margin" className="underline">{t("Ubah di Profil")}</a>
    </Note>
  );
}

const SNOOZE = "nl.margin.snooze";
const SNOOZE_DAYS = 7;

/** Dashboard reminder while the margin or its fee category is missing. Closing it hides it for 7 days on this browser. */
export function MarginReminder() {
  const t = useT();
  const m = useBrandMargin();
  const [off, setOff] = useState(true);
  useEffect(() => {
    let at = 0;
    try { at = Number(localStorage.getItem(SNOOZE)) || 0; } catch { /* private mode */ }
    setOff(Date.now() - at < SNOOZE_DAYS * 86_400_000);
  }, []);
  const none = m.state === "none";
  if (off || !(none || (m.state === "set" && m.margin && m.margin.actual_pct == null && !commissionFor(m.margin).picked))) return null;
  const close = () => {
    setOff(true);
    try { localStorage.setItem(SNOOZE, String(Date.now())); } catch { /* private mode */ }
  };
  return (
    <div className="mb-3 flex items-center gap-3 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950" data-qa="margin-reminder">
      <Percent className="h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1">
        {none
          ? t("Isi margin produk sekali sahaja untuk nampak ROI pulang modal dan untung setiap kempen.")
          : t("Pilih kategori produk supaya komisen TikTok Shop dikira dengan kadar yang betul.")}{" "}
        <a href="/profile#margin" className="font-semibold underline">{none ? t("Isi margin") : t("Pilih kategori")}</a>
      </p>
      <button type="button" className="rounded-lg p-1.5 hover:bg-sky-100" onClick={close} aria-label={t("Tutup peringatan")}><X className="h-4 w-4" aria-hidden="true" /></button>
    </div>
  );
}
