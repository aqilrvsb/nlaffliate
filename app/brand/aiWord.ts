import { type Block, type Deck, showValue } from "@/lib/aiDeck";
import { SERIES } from "./aiCharts";

/** "Simpan Word": the presentation on screen as a real .docx (headings, editable text and tables, charts and photos as pictures). */
const W = 9638; // text width on A4 with 2 cm margins, in twentieths of a point
const esc = (s: unknown) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const run = (s: string, o: { b?: boolean; color?: string; size?: number } = {}) =>
  `<w:r><w:rPr>${o.b ? "<w:b/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.size ? `<w:sz w:val="${o.size}"/>` : ""}</w:rPr><w:t xml:space="preserve">${esc(s)}</w:t></w:r>`;
const bold = (s: string, o: { color?: string; size?: number } = {}) => s.split(/\*\*(.+?)\*\*/g).map((x, i) => (x ? run(x, { ...o, b: i % 2 === 1 }) : "")).join("");
const para = (inner: string, o: { style?: string; align?: string; indent?: number; after?: number; keep?: boolean } = {}) =>
  `<w:p><w:pPr>${o.style ? `<w:pStyle w:val="${o.style}"/>` : ""}${o.keep ? "<w:keepNext/>" : ""}<w:spacing w:after="${o.after ?? 120}"/>${o.indent ? `<w:ind w:left="${o.indent}" w:hanging="${Math.min(360, o.indent)}"/>` : ""}${o.align ? `<w:jc w:val="${o.align}"/>` : ""}</w:pPr>${inner}</w:p>`;
const rich = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => (/^[-•*]\s+/.test(l) ? para(run("•  ") + bold(l.replace(/^[-•*]\s+/, "")), { indent: 360, after: 60 }) : para(bold(l.replace(/^#+\s*/, ""))))).join("");

function table(head: { label: string; right: boolean }[] | null, rows: string[][], rights: boolean[], widths?: number[]) {
  const n = rights.length, w = widths ?? rights.map(() => Math.floor(W / n));
  const cell = (inner: string, i: number, fill?: string) => `<w:tc><w:tcPr><w:tcW w:w="${w[i]}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ""}</w:tcPr>${inner}</w:tc>`;
  const line = (e: string) => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="${w.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(line).join("")}</w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${w.map((x) => `<w:gridCol w:w="${x}"/>`).join("")}</w:tblGrid>`
    + (head ? `<w:tr><w:trPr><w:tblHeader/></w:trPr>${head.map((h, i) => cell(para(run(h.label, { b: true, color: "475569", size: 18 }), { align: h.right ? "right" : undefined, after: 0 }), i, "F8FAFC")).join("")}</w:tr>` : "")
    + rows.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r.map((c, i) => cell(c, i)).join("")}</w:tr>`).join("") + `</w:tbl>${para("", { after: 60 })}`;
}
const text = (s: string, right: boolean, o = {}) => para(run(s, { size: 19, ...o }), { align: right ? "right" : undefined, after: 0 });

type Pic = { bytes: Uint8Array; ext: "png" | "jpeg"; w: number; h: number };
async function toPng(draw: (c: CanvasRenderingContext2D) => void, w: number, h: number): Promise<Pic> {
  const c = document.createElement("canvas"); c.width = w * 2; c.height = h * 2;
  const g = c.getContext("2d")!; g.scale(2, 2); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); draw(g);
  const b = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
  if (!b) throw new Error("canvas");
  return { bytes: new Uint8Array(await b.arrayBuffer()), ext: "png", w, h };
}
const load = (src: string) => new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error("image")); i.src = src; });
/** Any picture of ours as PNG (webp is not readable in older Word). */
export async function photo(url: string, max: number): Promise<Pic | null> {
  try {
    const r = await fetch(url); if (!r.ok) return null;
    const u = URL.createObjectURL(await r.blob());
    try { const i = await load(u), k = Math.min(1, max / Math.max(i.naturalWidth, i.naturalHeight)), w = Math.round(i.naturalWidth * k), h = Math.round(i.naturalHeight * k); return await toPng((g) => g.drawImage(i, 0, 0, w, h), w, h); } finally { URL.revokeObjectURL(u); }
  } catch { return null; }
}
type Chart = Extract<Block, { type: "chart" }>;
async function chartPic(c: Chart, fig: Element | undefined): Promise<Pic | null> {
  try {
    const data = c.series[0].data.map((v) => v ?? 0), font = (b = false) => `${b ? "bold " : ""}13px Arial, sans-serif`;
    if (c.kind === "bar") {
      const max = Math.max(...data.map(Math.abs)) || 1;
      return await toPng((g) => data.forEach((v, i) => {
        const y = i * 30 + 6, w = (Math.abs(v) / max) * 290;
        g.font = font(); g.fillStyle = "#334155"; g.textAlign = "right"; let s = c.x[i]; while (g.measureText(s).width > 205 && s.length > 4) s = `${s.slice(0, -2)}…`; g.fillText(s, 212, y + 14);
        g.fillStyle = v < 0 ? SERIES[7] : SERIES[0]; g.fillRect(222, y, Math.max(1, w), 18);
        g.font = font(true); g.fillStyle = "#0f172a"; g.textAlign = "left"; g.fillText(showValue(c.series[0].data[i], c.unit), 228 + w, y + 14);
      }), 640, data.length * 30 + 8);
    }
    if (c.kind === "share") {
      const all = data.reduce((a, v) => a + v, 0) || 1;
      return await toPng((g) => { let x = 0; data.forEach((v, i) => {
        const w = (v / all) * 640; g.fillStyle = SERIES[i]; g.fillRect(x, 0, Math.max(0, w - 2), 28); x += w;
        g.fillRect(0, 44 + i * 22, 11, 11); g.fillStyle = "#334155"; g.font = font(); g.fillText(`${c.x[i]}  ${((v / all) * 100).toFixed(1)}%  ${showValue(v, c.unit)}`, 20, 54 + i * 22);
      }); }, 640, 48 + data.length * 22);
    }
    const svg = fig?.querySelector("svg");
    if (!svg) return null;
    const box = svg.viewBox.baseVal, copy = svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg"); copy.setAttribute("width", String(box.width)); copy.setAttribute("height", String(box.height)); copy.setAttribute("font-family", "Arial, sans-serif");
    const img = await load(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`);
    return await toPng((g) => g.drawImage(img, 0, 0, box.width, box.height), box.width, box.height);
  } catch { return null; }
}

export async function buildWord(d: Deck, aiLabel: string): Promise<Uint8Array> {
  const pics: Pic[] = [], figs = [...document.querySelectorAll("[data-deck] figure[data-chart]")];
  const picture = (p: Pic, px: number) => {
    const k = Math.min(1, px / p.w), cx = Math.round(p.w * k * 9525), cy = Math.round(p.h * k * 9525), id = pics.push(p);
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Gambar ${id}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="Gambar ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rPic${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  };
  let fig = 0;
  const block = async (b: Block): Promise<string> => {
    const title = "title" in b && b.title ? para(run(b.title, { b: true }), { keep: true, after: 80 }) : "";
    switch (b.type) {
      case "kpis": return table(null, [b.items.map((k) => para(run(k.label, { color: "64748B", size: 18 }), { after: 20 }) + para(run(showValue(k.value, k.unit), { b: true, size: b.items.length > 4 ? 24 : 32 }), { after: 20 })
        + (k.delta != null ? para(run(`${k.delta > 0 ? "▲" : k.delta < 0 ? "▼" : "="} ${showValue(Math.abs(k.delta), "pct")} `, { b: true, size: 18, color: k.delta === 0 ? "64748B" : (k.delta > 0) === (k.good === "up") ? "047857" : "B91C1C" }) + run(k.delta_note, { size: 18, color: "64748B" }), { after: 20 }) : "") + (k.note ? para(run(k.note, { size: 17, color: "64748B" }), { after: 0 }) : ""))], b.items.map(() => false));
      case "chart": {
        const p = await chartPic(b, figs[fig++]), long = b.x.length > 16;
        const key = b.series.length > 1 ? para(b.series.map((s, i) => run("■ ", { color: SERIES[i].slice(1) }) + run(`${s.name}   `, { size: 18 })).join(""), { after: 40, keep: true }) : "";
        const rows = b.x.map((x, i) => [text(x, false), ...b.series.map((s) => text(showValue(s.data[i], b.unit), true))]);
        return title + (p ? key + para(picture(p, 640), { after: 80 }) : "") + (!p || (b.kind !== "bar" && b.kind !== "share" && !long) ? table([{ label: "", right: false }, ...b.series.map((s) => ({ label: s.name, right: true }))], rows, [false, ...b.series.map(() => true)]) : "") + (b.note ? para(run(b.note, { size: 18, color: "64748B" })) : "");
      }
      case "table": return title + table(b.columns.map((c) => ({ label: c.label, right: c.unit !== "text" })), b.rows.map((r) => r.map((v, i) => text(showValue(v, b.columns[i].unit), b.columns[i].unit !== "text"))), b.columns.map((c) => c.unit !== "text"));
      case "products": {
        const rows: string[][] = [];
        for (const p of b.items) {
          const img = await photo(`/api/brand/ai-chat/image?product=${p.product_id}`, 300);
          rows.push([para(img ? picture(img, 110) : "", { after: 0 }), para(run(p.name, { b: true }), { after: 40 }) + p.facts.map((f) => para(run(`${f.label}: `, { color: "64748B", size: 19 }) + run(showValue(f.value, f.unit), { b: true, size: 19 }), { after: 20 })).join("") + (p.note ? para(run(p.note, { size: 19 }), { after: 0 }) : "")]);
        }
        return title + table(null, rows, [false, false], [1900, W - 1900]);
      }
      case "text": return title + rich(b.text);
      case "callout": return table(null, [[(b.title ? para(run(b.title, { b: true }), { after: 40 }) : "") + rich(b.text)]], [false]);
      case "steps": return title + b.items.map((s, i) => para(run(`${i + 1}.  `, { b: true, color: "E11D48" }) + bold(s.do) + (s.why ? run(`  ${s.why.replace(/\*\*/g, "")}`, { color: "64748B", size: 19 }) : ""), { indent: 360 })).join("");
      case "image": {
        const p = await photo(`/api/brand/ai-chat/image?id=${b.image_id}`, 1200);
        return p ? para(picture(p, Math.min(460, (600 * p.w) / p.h)), { align: "center", after: 60 }) + para(run([aiLabel, b.caption].filter(Boolean).join(": "), { size: 18, color: "64748B" }), { align: "center" }) : "";
      }
    }
  };
  let body = para(run(d.title), { style: "Title", after: 60 }) + (d.subtitle ? para(run(d.subtitle, { color: "64748B" }), { after: 240 }) : "");
  for (const s of d.slides) {
    if (s.headline) body += para(run(s.headline), { style: "Heading1", after: 80 });
    if (s.sub) body += para(run(s.sub, { color: "64748B" }));
    for (const b of s.blocks) body += await block(b);
  }
  const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", P = "http://schemas.openxmlformats.org/package/2006";
  const style = (id: string, name: string, size: number, color: string, level: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${level ? 320 : 0}" w:after="80"/>${level}</w:pPr><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const files: [string, string | Uint8Array][] = [
    ["[Content_Types].xml", `${H}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`],
    ["_rels/.rels", `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", `${H}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ["word/styles.xml", `${H}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style("Title", "Title", 44, "881337", "")}${style("Heading1", "heading 1", 28, "0F172A", '<w:outlineLvl w:val="0"/>')}</w:styles>`],
    ["word/_rels/document.xml.rels", `${H}<Relationships xmlns="${P}/relationships"><Relationship Id="rStyles" Type="${R}/styles" Target="styles.xml"/>${pics.map((p, i) => `<Relationship Id="rPic${i + 1}" Type="${R}/image" Target="media/${i + 1}.${p.ext}"/>`).join("")}</Relationships>`],
    ...pics.map((p, i): [string, Uint8Array] => [`word/media/${i + 1}.${p.ext}`, p.bytes]),
  ];
  // The spreadsheet library already in the app carries a zip writer.
  const { CFB } = await import("xlsx"), zip = CFB.utils.cfb_new({ fileType: "zip" }), enc = new TextEncoder();
  for (const [name, data] of files) CFB.utils.cfb_add(zip, `/${name}`, typeof data === "string" ? enc.encode(data) : data);
  for (let i = zip.FullPaths.length - 1; i >= 0; i--) if (/Sh33tJ5/.test(zip.FullPaths[i])) { zip.FullPaths.splice(i, 1); zip.FileIndex.splice(i, 1); }
  return new Uint8Array(CFB.write(zip, { type: "array", fileType: "zip", compression: true }));
}

export async function saveWord(d: Deck, aiLabel: string) {
  saveBytes(await buildWord(d, aiLabel), `${fileName(d)}.docx`, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

export const fileName = (d: Deck) => d.title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "laporan";
export function saveBytes(bytes: Uint8Array, name: string, type: string) {
  const u = URL.createObjectURL(new Blob([bytes as BlobPart], { type })), a = document.createElement("a");
  a.href = u; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 10_000);
}
