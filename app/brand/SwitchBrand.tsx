"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Check, Loader2 } from "lucide-react";
import { useT } from "@/lib/lang";
import { alertDialog } from "@/lib/swal";

type B = { id: number; name: string; staff_id: string; current: boolean };

/**
 * "Tukar Brand" beside Log out: lists the brand logins in this login's group and switches to
 * one (the server re-checks the group, then reloads the dashboard as that brand). Render it
 * inside a `relative` box: the menu spans that box, opening downwards on a phone (the buttons sit at
 * the top of the drawer there) and upwards on desktop (they sit at the bottom of the sidebar).
 */
export function SwitchBrand() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<B[] | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const n = e.target as Node;
      if (!menu.current?.contains(n) && !btn.current?.contains(n)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  function toggle() {
    setOpen((o) => !o);
    if (list === null)
      fetch("/api/brand/switch", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => setList(Array.isArray(j?.brands) ? j.brands : []))
        .catch(() => setList([]));
  }

  async function go(b: B) {
    if (b.current || busy !== null) return;
    setBusy(b.id);
    try {
      const r = await fetch("/api/brand/switch", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: b.id }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) throw new Error(j?.error || t("Gagal menukar brand."));
      window.location.href = "/brand"; // fresh load: every tab, cache and filter is the new brand's
    } catch (e) {
      setBusy(null);
      alertDialog({ variant: "error", title: t("Gagal menukar brand."), text: String((e as Error)?.message || "") });
    }
  }

  return (
    <>
      <button ref={btn} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open}
        className={`btn-ghost w-full !px-2 !py-2 ${open ? "bg-primary/10" : ""}`}>
        <ArrowLeftRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="truncate">{t("Tukar Brand")}</span>
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={t("Tukar Brand")}
          className="absolute left-0 right-0 top-full z-50 mt-2 max-h-80 overflow-y-auto md:bottom-full md:top-auto md:mb-2 md:mt-0 rounded-xl border border-line bg-white p-1 shadow-lift">
          {list === null ? (
            <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-fg">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Memuatkan…")}
            </div>
          ) : list.length <= 1 ? (
            <p className="px-3 py-3 text-xs text-muted-fg">{t("Tiada brand lain untuk ditukar.")}</p>
          ) : (
            list.map((b) => (
              <button key={b.id} type="button" role="menuitem" onClick={() => go(b)}
                disabled={b.current || busy !== null} aria-current={b.current || undefined}
                className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-200 disabled:cursor-default ${
                  b.current ? "bg-primary/10" : "hover:bg-primary/10 disabled:opacity-60"}`}>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary to-secondary text-xs font-bold text-white">
                  {b.name.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="pv block truncate text-sm font-semibold text-ink">{b.name}</span>
                  <span className="pv block truncate font-mono text-xs text-muted-fg">{b.staff_id}</span>
                </span>
                {busy === b.id ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
                  : b.current ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> : null}
              </button>
            ))
          )}
        </div>
      )}
    </>
  );
}
