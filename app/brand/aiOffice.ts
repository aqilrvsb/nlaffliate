import { type Block, type Cell, type Deck, type Unit, showValue } from "@/lib/aiDeck";
import { SERIES } from "./aiCharts";
import { fileName, photo, saveBytes } from "./aiWord";

/**
 * "PowerPoint" and "Excel" of the presentation on screen. PowerPoint: real text, tables and native charts (double-click a
 * chart to edit its data), made by public/vendor/pptxgen.bundle.js (PptxGenJS 4.0.1, MIT), loaded only when asked for.
 * Excel: every figure as a number with its format, one sheet per chart, table or product list.
 */
const INK = "0F172A", MUTED = "64748B", LINE = "E2E8F0", BRAND = "9F1239", ACCENT = "E11D48", GOOD = "047857", BAD = "B91C1C";
const FONT = "Calibri", X = 0.55, WIDE = 12.23, TOP = 1.75, BOTTOM = 7.0, GAP = 0.2;
const TONE = { good: ["ECFDF5", "A7F3D0"], warn: ["FFFBEB", "FCD34D"], bad: ["FEF2F2", "FECACA"], info: ["EFF6FF", "BFDBFE"] } as const;
const FORMAT: Record<Unit, string> = { rm: '"RM"#,##0.00', num: "#,##0.##", pct: '0.00"%"', x: '0.00"x"', text: "@" };

let lib: Promise<any> | null = null;
function pptxLib(): Promise<any> {
  const w = window as any;
  if (w.PptxGenJS) return Promise.resolve(w.PptxGenJS);
  lib ??= new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = "/vendor/pptxgen.bundle.js";
    s.onload = () => (w.PptxGenJS ? ok(w.PptxGenJS) : no(new Error("pptx library")));
    s.onerror = () => { lib = null; s.remove(); no(new Error("pptx library")); };
    document.head.appendChild(s);
  });
  return lib;
}

const plain = (s: string) => s.replace(/\*\*/g, "").replace(/^#+\s*/gm, "");
/** Lines a text takes at this size in a box this wide (inches). */
const lines = (s: string, pt: number, w: number) => plain(s).split("\n").filter((l) => l.trim()).reduce((n, l) => n + Math.max(1, Math.ceil((l.length * pt * 0.0073) / w)), 0);
const tall = (s: string, pt: number, w: number) => (s ? lines(s, pt, w) * pt * 0.0172 : 0);
/** **bold** and "- " bullets → text runs. */
function runs(text: string, o: Record<string, unknown> = {}) {
  const out: any[] = [];
  for (const raw of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const dot = /^[-•*]\s+/.test(raw), parts = raw.replace(/^[-•*]\s+/, "").replace(/^#+\s*/, "").split(/\*\*(.+?)\*\*/g).map((t, i) => ({ t, b: i % 2 === 1 })).filter((p) => p.t);
    parts.forEach((p, i) => out.push({ text: p.t, options: { ...o, bold: p.b || !!o.bold, ...(i === 0 && dot ? { bullet: { indent: 12 } } : {}), breakLine: i === parts.length - 1 } }));
  }
  return out;
}

type Box = { x: number; y: number; w: number; h: number };
const titleOf = (b: Block) => ("title" in b ? b.title : "");
const WORDS = ["text", "callout", "steps"], PICTURE = ["chart", "image"];

function need(b: Block, w: number): number {
  const head = titleOf(b) && b.type !== "callout" ? 0.34 : 0;
  switch (b.type) {
    case "kpis": { const per = perRow(b.items.length), rows = Math.ceil(b.items.length / per); return rows * 1.45 + (rows - 1) * 0.15; }
    case "chart": return head + (b.kind === "bar" ? Math.min(4.9, Math.max(1.9, 0.6 + b.x.length * 0.36)) : b.kind === "share" ? 2.7 : 3.5);
    case "table": return head + rowH(b.rows.length) * (b.rows.length + 1) + 0.05;
    case "products": return head + Math.ceil(b.items.length / 5) * 3.3;
    case "text": return head + tall(b.text, 14, w) + 0.15;
    case "callout": return tall(b.title, 14, w - 0.4) + tall(b.text, 13, w - 0.4) + 0.4;
    case "steps": return head + b.items.reduce((n, s) => n + tall(s.do, 14, w - 0.6) + tall(s.why, 12, w - 0.6) + 0.16, 0);
    case "image": return 4.9;
  }
}
const rowH = (rows: number) => (rows > 12 ? 0.29 : 0.34);
const perRow = (n: number) => (n <= 4 ? n : 3);

export async function buildPptx(d: Deck, aiLabel: string, more: string): Promise<Uint8Array> {
  const P = await pptxLib(), p = new P();
  p.layout = "LAYOUT_WIDE"; p.title = d.title; p.company = "NL Affiliate Army"; p.theme = { headFontFace: FONT, bodyFontFace: FONT };
  const shape = p.ShapeType;

  const cover = p.addSlide(); cover.background = { color: "FFF1F2" };
  cover.addShape(shape.rect, { x: 0, y: 0, w: 0.28, h: 7.5, fill: { color: ACCENT }, line: { color: ACCENT } });
  cover.addText(d.title, { x: 0.95, y: 2.1, w: 11.2, h: 1.9, fontFace: FONT, fontSize: 40, bold: true, color: BRAND, valign: "bottom", fit: "shrink" });
  if (d.subtitle) cover.addText(d.subtitle, { x: 0.95, y: 4.15, w: 11.2, h: 1.1, fontFace: FONT, fontSize: 18, color: MUTED, valign: "top", fit: "shrink" });

  const page = (headline: string, sub: string) => {
    const s = p.addSlide(); s.background = { color: "FFFFFF" };
    s.addShape(shape.rect, { x: 0, y: 0, w: 13.333, h: 0.1, fill: { color: ACCENT }, line: { color: ACCENT } });
    s.addText(headline || d.title, { x: X, y: 0.3, w: WIDE, h: 0.95, margin: 0, fontFace: FONT, fontSize: headline.length > 95 ? 22 : 26, bold: true, color: INK, valign: "middle", fit: "shrink" });
    if (sub) s.addText(sub, { x: X, y: 1.25, w: WIDE, h: 0.38, margin: 0, fontFace: FONT, fontSize: 13, color: MUTED, valign: "top", fit: "shrink" });
    s.addText(d.title, { x: X, y: 7.1, w: 9, h: 0.28, margin: 0, fontFace: FONT, fontSize: 9, color: MUTED });
    s.slideNumber = { x: 12.3, y: 7.1, w: 0.5, h: 0.28, fontFace: FONT, fontSize: 9, color: MUTED, align: "right" };
    return s;
  };

  const draw = async (s: any, b: Block, at: Box) => {
    let { x, y, w, h } = at;
    if (titleOf(b) && b.type !== "callout") { s.addText(titleOf(b), { x, y, w, h: 0.3, margin: 0, fontFace: FONT, fontSize: 13, bold: true, color: INK }); y += 0.34; h -= 0.34; }
    switch (b.type) {
      case "kpis": {
        const per = perRow(b.items.length), cw = (w - (per - 1) * 0.18) / per;
        b.items.forEach((k, i) => {
          const cx = x + (i % per) * (cw + 0.18), cy = y + Math.floor(i / per) * 1.6, v = showValue(k.value, k.unit);
          s.addShape(shape.roundRect, { x: cx, y: cy, w: cw, h: 1.45, rectRadius: 0.1, fill: { color: "F8FAFC" }, line: { color: LINE, width: 1 } });
          s.addText(k.label, { x: cx + 0.15, y: cy + 0.1, w: cw - 0.3, h: 0.28, margin: 0, fontFace: FONT, fontSize: 12, color: MUTED, fit: "shrink" });
          s.addText(v, { x: cx + 0.15, y: cy + 0.38, w: cw - 0.3, h: 0.52, margin: 0, fontFace: FONT, fontSize: v.length > 16 ? 18 : 26, bold: true, color: INK, fit: "shrink" });
          const tail = [k.delta_note, k.note].filter(Boolean).join(" · "), foot: any[] = [];
          if (k.delta != null) foot.push({ text: `${k.delta > 0 ? "▲" : k.delta < 0 ? "▼" : "="} ${showValue(Math.abs(k.delta), "pct")}  `, options: { bold: true, color: k.delta === 0 ? MUTED : (k.delta > 0) === (k.good === "up") ? GOOD : BAD } });
          if (tail) foot.push({ text: tail, options: { color: MUTED } });
          if (foot.length) s.addText(foot, { x: cx + 0.15, y: cy + 0.92, w: cw - 0.3, h: 0.45, margin: 0, fontFace: FONT, fontSize: 11, valign: "top", fit: "shrink" });
        });
        return;
      }
      case "chart": {
        const foot = b.note ? 0.3 : 0, code = b.unit === "rm" ? '"RM"#,##0' : b.unit === "pct" ? '0.0"%"' : b.unit === "x" ? '0.00"x"' : "#,##0.#";
        const axis = { catAxisLabelFontFace: FONT, valAxisLabelFontFace: FONT, catAxisLabelFontSize: 10, valAxisLabelFontSize: 10, catAxisLabelColor: MUTED, valAxisLabelColor: MUTED, valGridLine: { color: LINE, size: 0.75 }, catGridLine: { style: "none" }, valAxisLabelFormatCode: code, dataLabelFormatCode: code, dataLabelFontFace: FONT, dataLabelFontSize: 10, dataLabelColor: INK };
        const at2 = { x, y, w, h: h - foot, altText: b.title || "graf" }, several = b.series.length > 1, legend = { showLegend: several, legendPos: "t", legendFontFace: FONT, legendFontSize: 11, legendColor: MUTED };
        const data = b.series.map((q) => ({ name: q.name || b.title || " ", labels: b.x, values: q.data })), colors = SERIES.map((c) => c.slice(1)), few = b.x.length * b.series.length <= 14;
        if (b.kind === "share") s.addChart(p.ChartType.doughnut, [data[0]], { ...at2, w: Math.min(w, 6.5), chartColors: colors, holeSize: 55, showLegend: true, legendPos: "r", legendFontFace: FONT, legendFontSize: 12, legendColor: INK, showPercent: true, showValue: false, showTitle: false, dataLabelColor: "FFFFFF", dataLabelFontSize: 11, dataLabelFontBold: true, dataBorder: { pt: 1.5, color: "FFFFFF" } });
        else if (b.kind === "line") s.addChart(p.ChartType.line, data, { ...at2, ...axis, ...legend, chartColors: colors.slice(0, b.series.length), lineSize: 2.25, lineDataSymbolSize: b.x.length > 16 ? 0 : 6, lineDataSymbol: b.x.length > 16 ? "none" : "circle" });
        else s.addChart(p.ChartType.bar, data, { ...at2, ...axis, ...legend, chartColors: colors.slice(0, b.series.length), barDir: b.kind === "bar" ? "bar" : "col", barGapWidthPct: 45, showValue: few, dataLabelPosition: "outEnd", ...(b.kind === "bar" ? { catAxisOrientation: "maxMin", valAxisHidden: few } : {}) });
        if (b.note) s.addText(b.note, { x, y: y + h - 0.27, w, h: 0.27, margin: 0, fontFace: FONT, fontSize: 10, color: MUTED, fit: "shrink" });
        return;
      }
      case "table": {
        const right = b.columns.map((c) => c.unit !== "text"), len = b.columns.map((c, i) => Math.min(38, Math.max(c.label.length, 6, ...b.rows.map((r) => showValue(r[i], c.unit).length)))), sum = len.reduce((a, v) => a + v, 0);
        s.addTable([
          b.columns.map((c, i) => ({ text: c.label, options: { bold: true, color: "475569", fill: { color: "F1F5F9" }, align: right[i] ? "right" : "left" } })),
          ...b.rows.map((r) => b.columns.map((c, i) => ({ text: showValue(r[i], c.unit), options: { align: right[i] ? "right" : "left" } }))),
        ], { x, y, w, colW: len.map((v) => (v / sum) * w), rowH: rowH(b.rows.length), fontFace: FONT, fontSize: b.rows.length > 12 ? 10.5 : 11, color: INK, valign: "middle", margin: [0.03, 0.08, 0.03, 0.08], border: { type: "solid", pt: 0.5, color: LINE } });
        return;
      }
      case "products": {
        const per = Math.min(5, Math.max(3, b.items.length)), cw = (w - (per - 1) * 0.18) / per;
        const pics = await Promise.all(b.items.map((q) => photo(`/api/brand/ai-chat/image?product=${q.product_id}`, 420)));
        b.items.forEach((q, i) => {
          const cx = x + (i % per) * (cw + 0.18), cy = y + Math.floor(i / per) * 3.3, g = pics[i];
          s.addShape(shape.roundRect, { x: cx, y: cy, w: cw, h: 3.15, rectRadius: 0.08, fill: { color: "FFFFFF" }, line: { color: LINE, width: 1 } });
          if (g) { const k = Math.min((cw - 0.2) / g.w, 1.35 / g.h); s.addImage({ data: dataUrl(g.bytes), x: cx + (cw - g.w * k) / 2, y: cy + 0.1, w: g.w * k, h: g.h * k, altText: q.name }); }
          s.addText(q.name.length > 46 ? `${q.name.slice(0, 45)}…` : q.name, { x: cx + 0.1, y: cy + 1.5, w: cw - 0.2, h: 0.5, margin: 0, fontFace: FONT, fontSize: 11, bold: true, color: INK, valign: "top", fit: "shrink" });
          const facts: any[] = q.facts.flatMap((f) => [{ text: `${f.label}: `, options: { color: MUTED } }, { text: showValue(f.value, f.unit), options: { bold: true, color: INK, breakLine: true } }]);
          if (q.note) facts.push({ text: plain(q.note), options: { color: MUTED } });
          if (facts.length) s.addText(facts, { x: cx + 0.1, y: cy + 2.02, w: cw - 0.2, h: 1.08, margin: 0, fontFace: FONT, fontSize: 10.5, valign: "top", fit: "shrink" });
        });
        return;
      }
      case "text": s.addText(runs(b.text, { color: "334155" }), { x, y, w, h, margin: 0, fontFace: FONT, fontSize: 14, valign: "top", paraSpaceAfter: 5, fit: "shrink" }); return;
      case "callout": {
        const [fill, edge] = TONE[b.tone];
        s.addShape(shape.roundRect, { x, y, w, h, rectRadius: 0.08, fill: { color: fill }, line: { color: edge, width: 1 } });
        s.addText([...(b.title ? [{ text: b.title, options: { bold: true, color: INK, fontSize: 14, breakLine: true } }] : []), ...runs(b.text, { color: "334155", fontSize: 13 })], { x: x + 0.15, y: y + 0.08, w: w - 0.3, h: h - 0.16, margin: 0, fontFace: FONT, fontSize: 13, valign: "middle", fit: "shrink" });
        return;
      }
      case "steps": {
        const total = b.items.reduce((n, q) => n + tall(q.do, 14, w - 0.6) + tall(q.why, 12, w - 0.6) + 0.16, 0), k = Math.min(1, h / total);
        b.items.forEach((q, i) => {
          const sh = (tall(q.do, 14, w - 0.6) + tall(q.why, 12, w - 0.6) + 0.16) * k;
          s.addText(String(i + 1), { shape: shape.ellipse, x, y: y + 0.02, w: 0.34, h: 0.34, margin: 0, align: "center", valign: "middle", fontFace: FONT, fontSize: 12, bold: true, color: "FFFFFF", fill: { color: ACCENT } });
          s.addText([...runs(q.do, { color: INK, fontSize: 14 }), ...(q.why ? runs(q.why, { color: MUTED, fontSize: 12 }) : [])], { x: x + 0.5, y, w: w - 0.5, h: sh, margin: 0, fontFace: FONT, fontSize: 14, valign: "top", fit: "shrink" });
          y += sh;
        });
        return;
      }
      case "image": {
        const g = await photo(`/api/brand/ai-chat/image?id=${b.image_id}`, 1600);
        if (!g) return;
        const k = Math.min(w / g.w, (h - 0.35) / g.h);
        s.addImage({ data: dataUrl(g.bytes), x: x + (w - g.w * k) / 2, y, w: g.w * k, h: g.h * k, altText: b.alt || b.caption });
        s.addText([aiLabel, b.caption].filter(Boolean).join(": "), { x, y: y + h - 0.32, w, h: 0.3, margin: 0, align: "center", fontFace: FONT, fontSize: 10, color: MUTED, fit: "shrink" });
      }
    }
  };

  for (const sl of d.slides) {
    // Long tables and product lists in parts that fit a slide; a chart or picture stands beside the words that follow it.
    const parts: Block[] = sl.blocks.flatMap((b): Block[] =>
      b.type === "table" && b.rows.length > 15 ? chunk(b.rows, 15).map((rows, i) => ({ ...b, rows, title: i && b.title ? `${b.title} (${more})` : b.title }))
      : b.type === "products" && b.items.length > 5 ? chunk(b.items, 5).map((items) => ({ ...b, items })) : [b]);
    const rows: { b: Block; w: number }[][] = [];
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i], c = parts[i + 1];
      const pair = c && ((PICTURE.includes(a.type) && WORDS.includes(c.type)) || (WORDS.includes(a.type) && PICTURE.includes(c.type)));
      const side = (b: Block) => (PICTURE.includes(b.type) ? 7.6 : WIDE - 7.6 - 0.3);
      if (pair && need(WORDS.includes(a.type) ? a : c, side(WORDS.includes(a.type) ? a : c)) <= BOTTOM - TOP) { rows.push([{ b: a, w: side(a) }, { b: c, w: side(c) }]); i++; } else rows.push([{ b: a, w: WIDE }]);
    }
    let s = page(sl.headline, sl.sub), y = TOP;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], h = Math.min(BOTTOM - TOP, Math.max(...r.map((q) => need(q.b, q.w))));
      if (y > TOP && y + h > BOTTOM + 0.05) { s = page(`${sl.headline} (${more})`, sl.sub); y = TOP; }
      const last = i === rows.length - 1, room = BOTTOM - y, grow = last && r.some((q) => q.b.type === "chart" && q.b.kind !== "bar") ? Math.min(room, h + 1.3) : h;
      let x = X;
      for (const q of r) { await draw(s, q.b, { x, y, w: q.w, h: q.b.type === "callout" ? Math.min(grow, need(q.b, q.w)) : grow }); x += q.w + 0.3; }
      y += grow + GAP;
    }
  }
  return new Uint8Array(await p.write({ outputType: "arraybuffer" }));
}
const chunk = <T,>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
function dataUrl(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/png;base64,${btoa(s)}`;
}

/** Summary sheet (headlines and number cards), then one sheet per chart, table and product list. */
export async function buildExcel(d: Deck, w: { sheet: string; item: string; value: string; change: string; note: string; product: string; chart: string; table: string }): Promise<Uint8Array> {
  const XL = await import("xlsx"), book = XL.utils.book_new(), used = new Set<string>();
  type Row = { v: Cell; u?: Unit }[];
  const add = (name: string, rows: Row[]) => {
    const base = name.replace(/[\\/?*[\]:]+/g, " ").replace(/\s+/g, " ").trim().replace(/^'+|'+$/g, "").slice(0, 27) || w.table;
    let n = base; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`;
    used.add(n.toLowerCase());
    const sh: any = {}, cols = Math.max(1, ...rows.map((r) => r.length)), width = Array<number>(cols).fill(8);
    rows.forEach((r, y) => r.forEach((c, x) => {
      if (c.v == null || c.v === "") return;
      const isNum = typeof c.v === "number";
      sh[XL.utils.encode_cell({ r: y, c: x })] = isNum ? { t: "n", v: c.v, z: FORMAT[c.u ?? "num"] === "@" ? "General" : Number.isInteger(c.v) && (c.u ?? "num") === "num" ? "#,##0" : FORMAT[c.u ?? "num"] } : { t: "s", v: plain(String(c.v)) };
      if (r.length > 1) width[x] = Math.min(60, Math.max(width[x], (isNum ? showValue(c.v, c.u ?? "num") : String(c.v)).length + 2));
    }));
    sh["!ref"] = XL.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, rows.length - 1), c: cols - 1 } });
    sh["!cols"] = width.map((wch) => ({ wch }));
    XL.utils.book_append_sheet(book, sh, n);
  };
  const T = (v: Cell): { v: Cell } => ({ v });
  const sum: Row[] = [[T(d.title)], ...(d.subtitle ? [[T(d.subtitle)]] : []), [], [T(w.item), T(w.value), T(w.change), T(w.note)]];
  for (const s of d.slides) {
    if (s.headline) sum.push([T(s.headline)]);
    for (const b of s.blocks) if (b.type === "kpis") for (const k of b.items) sum.push([T(k.label), { v: k.value, u: k.unit }, { v: k.delta, u: "pct" }, T([k.delta_note, k.note].filter(Boolean).join(" · "))]);
  }
  add(w.sheet, sum);
  for (const s of d.slides) for (const b of s.blocks) {
    if (b.type === "chart") add(b.title || w.chart, [[T(""), ...b.series.map((q) => T(q.name || b.title))], ...b.x.map((x, i): Row => [T(x), ...b.series.map((q) => ({ v: q.data[i], u: b.unit }))])]);
    if (b.type === "table") add(b.title || w.table, [b.columns.map((c) => T(c.label)), ...b.rows.map((r) => r.map((v, i) => ({ v, u: b.columns[i].unit })))]);
    if (b.type === "products") {
      const cols = [...new Map(b.items.flatMap((q) => q.facts.map((f) => [f.label, f.unit] as const))).keys()];
      add(b.title || w.product, [[T("ID"), T(w.product), ...cols.map(T)], ...b.items.map((q): Row => [T(q.product_id), T(q.name), ...cols.map((c) => { const f = q.facts.find((g) => g.label === c); return { v: f?.value ?? null, u: f?.unit }; })])]);
    }
  }
  return new Uint8Array(XL.write(book, { type: "array", bookType: "xlsx", compression: true }));
}

export async function savePptx(d: Deck, aiLabel: string, more: string) {
  saveBytes(await buildPptx(d, aiLabel, more), `${fileName(d)}.pptx`, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
}
export async function saveExcel(d: Deck, w: Parameters<typeof buildExcel>[1]) {
  saveBytes(await buildExcel(d, w), `${fileName(d)}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
