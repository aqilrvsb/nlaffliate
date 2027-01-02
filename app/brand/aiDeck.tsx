"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, Package, X, XCircle } from "lucide-react";
import { type Block, type Deck, showValue, type Slide } from "@/lib/aiDeck";
import { useT } from "@/lib/lang";
import { ChartBlock, ValueTable } from "./aiCharts";

/** Draws what the AI presents (lib/aiDeck.ts): in the panel, full screen one slide at a time, and on paper (Simpan PDF). */
const bold = (s: string): ReactNode[] => s.split(/\*\*(.+?)\*\*/g).map((x, i) => (i % 2 ? <b key={i} className="font-bold text-slate-900">{x}</b> : x));
/** Paragraphs and "- " lists; everything else is plain text. */
export function Rich({ text, className = "" }: { text: string; className?: string }) {
  const groups: { list: boolean; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^#+\s*/, "");
    if (!line) continue;
    const list = /^[-•*]\s+/.test(line), last = groups.at(-1), s = line.replace(/^[-•*]\s+/, "").replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, "$1$2"); // *single* stars are not used for bold here
    if (list && last?.list) last.lines.push(s); else groups.push({ list, lines: [s] });
  }
  return (
    <div className={`space-y-2 break-words ${className}`}>
      {groups.map((g, i) => (g.list ? <ul key={i} className="list-disc space-y-1 pl-5">{g.lines.map((x, j) => <li key={j}>{bold(x)}</li>)}</ul> : <p key={i}>{bold(g.lines[0])}</p>))}
    </div>
  );
}

const TONES = {
  good: { box: "border-emerald-200 bg-emerald-50", icon: <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" /> },
  warn: { box: "border-amber-300 bg-amber-50", icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" /> },
  bad: { box: "border-red-200 bg-red-50", icon: <XCircle className="h-5 w-5 shrink-0 text-red-700" aria-hidden="true" /> },
  info: { box: "border-slate-200 bg-slate-50", icon: <Info className="h-5 w-5 shrink-0 text-slate-600" aria-hidden="true" /> },
} as const;

function Photo({ src, alt, className }: { src: string | null; alt: string; className: string }) {
  const [bad, setBad] = useState(false);
  return src && !bad ? <img src={src} alt={alt} referrerPolicy="no-referrer" onError={() => setBad(true)} className={`${className} bg-slate-100 object-cover`} /> : <span className={`${className} grid place-items-center bg-slate-100 text-slate-400`}><Package className="h-8 w-8" aria-hidden="true" /></span>;
}

function BlockView({ b, big }: { b: Block; big: boolean }) {
  const t = useT(), body = big ? "text-lg leading-relaxed" : "text-sm leading-relaxed";
  const title = "title" in b && b.title ? <p className={`mb-2 font-bold text-slate-900 ${big ? "text-lg" : "text-sm"}`}>{b.title}</p> : null;
  switch (b.type) {
    case "kpis":
      return (
        <div className={`grid gap-3 ${b.items.length === 1 ? "" : b.items.length === 2 || b.items.length === 4 ? "grid-cols-2" : "grid-cols-2 xl:grid-cols-3"}`}>
          {b.items.map((k, i) => {
            const flat = k.delta == null || Math.abs(k.delta) < 0.05, up = (k.delta ?? 0) > 0, ok = up === (k.good === "up");
            return (
              <div key={i} className={`min-w-0 break-inside-avoid rounded-2xl border border-slate-200 bg-white ${big ? "p-4 sm:p-6" : "p-3 sm:p-4"}`}>
                <p className={`text-slate-500 ${big ? "text-base" : "text-xs"}`}>{k.label}</p>
                <p className={`mt-1 break-words font-extrabold text-slate-900 ${b.items.length === 1 ? "text-3xl sm:text-4xl" : `${showValue(k.value, k.unit).length > 8 ? "text-base" : "text-xl"} ${big ? "sm:text-4xl" : showValue(k.value, k.unit).length > 8 && ![2, 4].includes(b.items.length) ? "sm:text-2xl xl:text-base 2xl:text-xl" : "sm:text-2xl"}`}`}>{showValue(k.value, k.unit)}</p>
                {k.delta != null && <p className={`mt-1 font-bold tabular-nums ${big ? "text-base" : "text-xs"} ${flat ? "text-slate-500" : ok ? "text-emerald-700" : "text-red-700"}`}>{flat ? "=" : up ? "▲" : "▼"} {showValue(Math.abs(k.delta), "pct")} <span className="font-normal text-slate-500">{k.delta_note}</span></p>}
                {k.note && <p className={`mt-1 text-slate-500 ${big ? "text-sm" : "text-xs"}`}>{k.note}</p>}
              </div>
            );
          })}
        </div>
      );
    case "chart": return <ChartBlock c={b} big={big} />;
    case "table": return <div>{title}<ValueTable columns={b.columns} rows={b.rows} big={big} /></div>;
    case "products":
      return (
        <div>{title}
          <ul className={`grid gap-3 ${b.items.length === 1 ? "" : big ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-2 xl:grid-cols-3"}`}>
            {b.items.map((p, i) => (
              <li key={p.product_id + i} className="min-w-0 break-inside-avoid overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <Photo src={p.image} alt={p.name} className={b.items.length === 1 ? "h-64 w-full !object-contain" : "aspect-square w-full"} />
                <div className="space-y-1 p-3">
                  <p className={`line-clamp-2 font-bold leading-snug text-slate-900 ${big ? "text-base" : "text-xs"}`}>{b.items.length > 1 ? `${i + 1}. ` : ""}{p.name}</p>
                  {p.facts.map((f, j) => <p key={j} className={`flex flex-wrap justify-between gap-x-2 ${big ? "text-base" : "text-xs"}`}><span className="text-slate-500">{f.label}</span><b className="tabular-nums text-slate-900">{showValue(f.value, f.unit)}</b></p>)}
                  {p.note && <p className={`text-slate-500 ${big ? "text-sm" : "text-xs"}`}>{p.note}</p>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      );
    case "text": return <div>{title}<Rich text={b.text} className={`${body} text-slate-700`} /></div>;
    case "callout":
      return <div className={`flex break-inside-avoid gap-3 rounded-2xl border p-4 ${TONES[b.tone].box}`}>{TONES[b.tone].icon}<div className="min-w-0">{b.title && <p className={`font-bold text-slate-900 ${big ? "text-lg" : "text-sm"}`}>{b.title}</p>}<Rich text={b.text} className={`${body} text-slate-700`} /></div></div>;
    case "steps":
      return (
        <div>{title}
          <ol className="space-y-2">
            {b.items.map((s, i) => (
              <li key={i} className="flex break-inside-avoid gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                <span className={`grid shrink-0 place-items-center rounded-full bg-primary font-bold text-white ${big ? "h-9 w-9 text-lg" : "h-6 w-6 text-xs"}`} style={{ printColorAdjust: "exact" }}>{i + 1}</span>
                <div className="min-w-0"><p className={`font-semibold text-slate-900 ${body}`}>{bold(s.do)}</p>{s.why && <p className={`text-slate-500 ${big ? "text-base" : "text-xs"}`}>{bold(s.why)}</p>}</div>
              </li>
            ))}
          </ol>
        </div>
      );
    case "image":
      return (
        <figure className="break-inside-avoid">
          <img src={`/api/brand/ai-chat/image?id=${b.image_id}`} alt={b.alt} className={`mx-auto w-auto max-w-full rounded-2xl ${big ? "max-h-[65vh]" : "max-h-[520px]"}`} />
          <figcaption className="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-500"><span className="chip bg-slate-100 text-slate-700">{t("Gambar AI")}</span>{b.caption}
            <a href={`/api/brand/ai-chat/image?id=${b.image_id}`} download={`gambar-ai-${b.image_id.slice(0, 8)}`} className="font-semibold text-accent hover:underline print:hidden">{t("Muat turun gambar")}</a></figcaption>
        </figure>
      );
  }
}

const Cover = ({ d, big }: { d: Deck; big?: boolean }) => (
  <header className={big ? "mb-6" : "mb-4"}>
    <h2 className={`font-extrabold leading-tight text-ink ${big ? "text-4xl" : "text-2xl"}`}>{d.title}</h2>
    {d.subtitle && <p className={`mt-1 text-slate-500 ${big ? "text-lg" : "text-sm"}`}>{d.subtitle}</p>}
  </header>
);
const SlideBody = ({ s, big = false }: { s: Slide; big?: boolean }) => (
  <>
    <h3 className={`font-extrabold leading-snug text-slate-900 ${big ? "text-3xl" : "text-lg"}`}>{s.headline}</h3>
    {s.sub && <p className={`mt-1 text-slate-500 ${big ? "text-lg" : "text-sm"}`}>{s.sub}</p>}
    <div className={big ? "mt-6 space-y-6" : "mt-4 space-y-4"}>{s.blocks.map((b, i) => <BlockView key={i} b={b} big={big} />)}</div>
  </>
);
function Stray({ d }: { d: Deck }) {
  const t = useT();
  return d.stray.length ? <p className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">{t("Semak dahulu: angka ini tidak dijumpai dalam data sistem: {n}", { n: d.stray.join(", ") })}</p> : null;
}

export function DeckView({ d }: { d: Deck }) {
  return (
    <article data-deck>
      <Cover d={d} />
      {d.format === "document"
        ? <div className="space-y-8 rounded-2xl bg-white p-5 sm:p-8">{d.slides.map((s, i) => <section key={i}><SlideBody s={s} /></section>)}</div>
        : <div className="space-y-4">{d.slides.map((s, i) => <section key={i} className="rounded-2xl bg-white/80 p-4 shadow-lift sm:p-5"><p className="mb-1 text-xs font-bold tabular-nums text-slate-400">{i + 1} / {d.slides.length}</p><SlideBody s={s} /></section>)}</div>}
      <Stray d={d} />
    </article>
  );
}

/** Full screen: one slide at a time; arrow keys, space, swipe, Esc. */
export function Present({ d, onClose }: { d: Deck; onClose: () => void }) {
  const t = useT(), [i, setI] = useState(0), box = useRef<HTMLDivElement>(null), x0 = useRef<number | null>(null), n = d.slides.length;
  const go = (to: number) => { setI(Math.min(n - 1, Math.max(0, to))); box.current?.querySelector("[data-scroll]")?.scrollTo(0, 0); };
  useEffect(() => {
    const el = box.current, over = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    el?.focus();
    el?.requestFullscreen?.().catch(() => null);
    const left = () => { if (!document.fullscreenElement) onClose(); };
    document.addEventListener("fullscreenchange", left);
    return () => { document.body.style.overflow = over; document.removeEventListener("fullscreenchange", left); if (document.fullscreenElement) document.exitFullscreen().catch(() => null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") return onClose();
    const step = ["ArrowRight", "PageDown"].includes(e.key) || (e.key === " " && !(e.target instanceof HTMLButtonElement)) ? 1 : ["ArrowLeft", "PageUp"].includes(e.key) ? -1 : 0;
    if (step) { e.preventDefault(); go(i + step); }
  };
  return createPortal(
    <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={d.title} onKeyDown={key} className="fixed inset-0 z-[100] flex flex-col bg-canvas outline-none print:hidden"
      onTouchStart={(e) => { x0.current = e.touches[0].clientX; }} onTouchEnd={(e) => { const dx = e.changedTouches[0].clientX - (x0.current ?? 0); if (Math.abs(dx) > 80) go(i + (dx < 0 ? 1 : -1)); }}>
      <div data-scroll className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto flex min-h-full max-w-6xl flex-col justify-center px-5 py-8 md:px-12">{i === 0 && <Cover d={d} big />}<SlideBody key={i} s={d.slides[i]} big /><Stray d={d} /></div></div>
      <div className="flex items-center justify-between gap-3 border-t border-line bg-white px-4 py-2 text-sm text-slate-600">
        <span className="min-w-0 truncate">{d.title}</span>
        <span className="flex shrink-0 items-center gap-1">
          <button type="button" className="rounded-lg p-2 hover:bg-slate-100 disabled:opacity-30" disabled={i === 0} onClick={() => go(i - 1)} aria-label={t("Slaid sebelum")}><ChevronLeft className="h-5 w-5" /></button>
          <b className="tabular-nums">{i + 1} / {n}</b>
          <button type="button" className="rounded-lg p-2 hover:bg-slate-100 disabled:opacity-30" disabled={i === n - 1} onClick={() => go(i + 1)} aria-label={t("Slaid seterusnya")}><ChevronRight className="h-5 w-5" /></button>
          <button type="button" className="rounded-lg p-2 hover:bg-slate-100" onClick={onClose} aria-label={t("Tutup")}><X className="h-5 w-5" /></button>
        </span>
      </div>
    </div>, document.body);
}

/** The paper version, only in the page while printing: slides one per landscape page, a document flowing on A4. */
export function PrintDeck({ d, onDone }: { d: Deck; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const title = document.title;
    document.title = d.title;
    let off = false;
    const done = () => { if (!off) { off = true; document.title = title; onDone(); } };
    window.addEventListener("afterprint", done);
    (async () => {
      const imgs = [...(box.current?.querySelectorAll("img") ?? [])];
      await Promise.race([Promise.all(imgs.map((i) => (i.complete ? null : new Promise((ok) => { i.onload = i.onerror = ok; })))), new Promise((ok) => setTimeout(ok, 8_000))]);
      await new Promise((ok) => setTimeout(ok, 300)); // charts measure their width first
      if (!off) window.print();
    })();
    return () => { off = true; document.title = title; window.removeEventListener("afterprint", done); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const doc = d.format === "document";
  return createPortal(
    <div ref={box} className="ai-print">
      <style>{`.ai-print{position:fixed;left:-10000px;top:0;width:${doc ? 720 : 1040}px;background:#fff}
@media print{@page{size:A4 ${doc ? "portrait" : "landscape"};margin:12mm}html,body{background:#fff!important}body>*:not(.ai-print){display:none!important}.ai-print{position:static;width:auto}.ai-print *{print-color-adjust:exact;-webkit-print-color-adjust:exact}.ai-page{break-after:page}.ai-page:last-child{break-after:auto}.ai-print figure,.ai-print tr{break-inside:avoid}.ai-print h3{break-after:avoid}}`}</style>
      <Cover d={d} />
      {d.slides.map((s, i) => <section key={i} className={doc ? "mb-8" : "ai-page"}><SlideBody s={s} /></section>)}
      <Stray d={d} />
    </div>, document.body);
}
