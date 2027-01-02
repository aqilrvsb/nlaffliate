/**
 * What the AI Chat presents: slides or a document made of fixed block types. The AI sends data only; the page draws it
 * (app/brand/aiDeck.tsx), so nothing it writes is ever run as HTML. Every number shown is checked against the numbers the
 * tools returned: `strayNumbers` lists the ones with no source. Pure code, shared by server, page and tests.
 */
export type Unit = "rm" | "num" | "pct" | "x" | "text";
export type Cell = string | number | null;
export type Fact = { label: string; value: Cell; unit: Unit };
/** A fall is good news only for these; the AI's own flag alone once painted falling LIVE hours green. */
const LOWER_IS_BETTER = /kos|cost|cpa|cpo|cpc|cpm|spend|belanja|perbelanjaan|modal|caj|yuran|fee|komisen|commission|refund|pulang|batal|cancel|violation|pelanggaran|lewat|late|aduan|complaint|rugi|loss|take rate|masa balas|response time|kedudukan|rank/i;

export type Kpi = Fact & { delta: number | null; delta_note: string; good: "up" | "down"; note: string };
export type ChartKind = "line" | "column" | "bar" | "share";
export type Block =
  | { type: "kpis"; items: Kpi[] }
  | { type: "chart"; kind: ChartKind; title: string; unit: Unit; x: string[]; series: { name: string; data: (number | null)[] }[]; note: string }
  | { type: "table"; title: string; columns: { label: string; unit: Unit }[]; rows: Cell[][] }
  | { type: "products"; title: string; items: { product_id: string; name: string; image: string | null; facts: Fact[]; note: string }[] }
  | { type: "text"; title: string; text: string }
  | { type: "callout"; tone: "good" | "warn" | "bad" | "info"; title: string; text: string }
  | { type: "steps"; title: string; items: { do: string; why: string }[] }
  | { type: "image"; image_id: string; alt: string; caption: string };
export type Slide = { headline: string; sub: string; blocks: Block[] };
export type Deck = { format: "slides" | "document"; title: string; subtitle: string; slides: Slide[]; stray: string[] };

const UNITS = ["rm", "num", "pct", "x", "text"];
/** A label can arrive with a piece of the next JSON field stuck to it (`Tarikh", "unit": "text`): that piece is cut off. */
const str = (v: unknown, max: number) => (v == null ? "" : String(v)).replace(/\\n/g, "\n").replace(/\r/g, "").replace(/["”]\s*,\s*"\w+"\s*:[\s\S]*$/, "").trim().slice(0, max);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const unit = (v: unknown, def: Unit = "num"): Unit => (UNITS.includes(String(v)) ? (v as Unit) : def);
const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : /^-?[\d,]+(\.\d+)?$/.test(String(v).trim()) ? Number(String(v).replace(/,/g, "")) : NaN;
  return Number.isFinite(n) ? n : null;
};
const cell = (v: unknown, u: Unit): Cell => (v == null || v === "" ? null : u === "text" ? str(v, 200) : num(v) ?? str(v, 200));
const fact = (f: any): Fact => { const u = unit(f?.unit); return { label: str(f?.label, 80), value: cell(f?.value, u), unit: u }; };

/** The AI's `present` arguments → a safe deck, with what was wrong (sent back to it to fix). */
export function readDeck(a: any): { deck: Deck | null; problems: string[] } {
  const problems: string[] = [];
  const slides: Slide[] = arr(a?.slides).slice(0, 14).map((s: any, i: number) => {
    const at = `slide ${i + 1}`;
    const blocks = arr(s?.blocks).slice(0, 8).flatMap((b: any): Block[] => {
      const title = str(b?.title, 140);
      switch (b?.type) {
        case "kpis": {
          const items = arr(b.items).slice(0, 6).map((k: any): Kpi => ({ ...fact(k), delta: num(k?.delta), delta_note: str(k?.delta_note, 60), good: k?.lower_is_better === true && LOWER_IS_BETTER.test(str(k?.label, 80)) ? "down" : "up", note: str(k?.note, 120) })).filter((k) => k.label && k.value != null);
          if (!items.length) { problems.push(`${at}: kpis needs items with label and value`); return []; }
          return [{ type: "kpis", items }];
        }
        case "chart": {
          const kind: ChartKind = ["line", "column", "bar", "share"].includes(b.kind) ? b.kind : "column", x = arr(b.x).map((v) => str(v, 60));
          const series = arr(b.series).slice(0, 6).map((r: any, n: number) => ({ name: str(r?.name, 60) || `#${n + 1}`, data: arr(r?.data).map(num) }));
          const max = kind === "line" ? 92 : kind === "column" ? 62 : kind === "bar" ? 20 : 8;
          if (x.length < 2 || !series.length) problems.push(`${at}: chart "${title}" needs at least 2 x labels and 1 series; for one number use kpis`);
          else if (series.some((r) => r.data.length !== x.length)) problems.push(`${at}: chart "${title}" has ${x.length} x labels but series lengths ${series.map((r) => r.data.length).join(", ")}; they must match`);
          else if (x.length > max) problems.push(`${at}: a ${kind} chart takes at most ${max} points, got ${x.length}`);
          else if (series.every((r) => r.data.every((v) => v == null))) problems.push(`${at}: chart "${title}" has no numbers`);
          else if ((kind === "share" || kind === "bar") && series.length > 1) problems.push(`${at}: a ${kind} chart takes one series`);
          else if (kind === "share" && series[0].data.some((v) => (v ?? 0) < 0)) problems.push(`${at}: a share chart cannot have negative parts`);
          else return [{ type: "chart", kind, title, unit: unit(b.unit), x, series, note: str(b.note, 400) }];
          return [];
        }
        case "table": {
          const columns = arr(b.columns).slice(0, 8).map((c: any) => (typeof c === "string" ? { label: str(c, 60), unit: "text" as Unit } : { label: str(c?.label, 60), unit: unit(c?.unit, "text") }));
          const rows = arr(b.rows).slice(0, 40).map((r) => columns.map((c, n) => cell(arr(r)[n], c.unit)));
          if (!columns.length || !rows.length) { problems.push(`${at}: table "${title}" needs columns and rows`); return []; }
          return [{ type: "table", title, columns, rows }];
        }
        case "products": {
          const items = arr(b.items).slice(0, 8).map((p: any) => ({ product_id: str(p?.product_id, 40), name: "", image: null, facts: arr(p?.facts).slice(0, 4).map(fact).filter((f) => f.label && f.value != null), note: str(p?.note, 200) })).filter((p) => /^\d{6,30}$/.test(p.product_id));
          if (!items.length) { problems.push(`${at}: products needs items with a product_id from a tool`); return []; }
          return [{ type: "products", title, items }];
        }
        case "text": return str(b.text, 1) ? [{ type: "text", title, text: str(b.text, 4000) }] : [];
        case "callout": return str(b.text, 1) ? [{ type: "callout", tone: ["good", "warn", "bad", "info"].includes(b.tone) ? b.tone : "info", title, text: str(b.text, 800) }] : [];
        case "steps": {
          const items = arr(b.items).slice(0, 8).map((x: any) => (typeof x === "string" ? { do: str(x, 400), why: "" } : { do: str(x?.do, 400), why: str(x?.why, 400) })).filter((x) => x.do);
          return items.length ? [{ type: "steps", title, items }] : [];
        }
        case "image": {
          const id = str(b.image_id, 40);
          if (!/^[0-9a-f-]{36}$/.test(id)) { problems.push(`${at}: image needs an image_id returned by make_image`); return []; }
          return [{ type: "image", image_id: id, alt: str(b.alt ?? b.caption, 200), caption: str(b.caption, 200) }];
        }
        default: problems.push(`${at}: unknown block type "${str(b?.type, 30)}"`); return [];
      }
    });
    if (!str(s?.headline, 1)) problems.push(`${at}: headline is missing`);
    return { headline: str(s?.headline, 180), sub: str(s?.sub, 300), blocks };
  }).filter((s: Slide) => s.headline || s.blocks.length);
  const title = str(a?.title, 140) || slides[0]?.headline || "";
  if (!slides.some((s) => s.blocks.length)) { problems.push("no slide has any content"); return { deck: null, problems }; }
  return { deck: { format: a?.format === "document" ? "document" : "slides", title, subtitle: str(a?.subtitle, 200), slides, stray: [] }, problems };
}

/* ── Numbers: every one shown must come from the data ─────────────── */

/** All numbers in tool answers / earlier messages, sorted, sign dropped. */
export class Known {
  private list: number[] = [];
  private sorted = true;
  add(text: string) {
    for (const m of text.match(/\d[\d,]*(?:\.\d+)?(?:e[+-]?\d+)?/gi) ?? []) {
      // "1,234" is one number in prose but "[1,234]" is two in JSON: keep both readings.
      const whole = Number(m.replace(/,/g, ""));
      if (whole < 1e13) this.list.push(whole);
      if (m.includes(",")) for (const p of m.split(",")) if (p && Number(p) < 1e13) this.list.push(Number(p));
    }
    this.sorted = false;
  }
  addNumber(n: number) { if (Number.isFinite(n)) { this.list.push(Math.abs(n)); this.sorted = false; } }
  private between(lo: number, hi: number) {
    if (!this.sorted) { this.list.sort((a, b) => a - b); this.sorted = true; }
    let a = 0, b = this.list.length;
    while (a < b) { const m = (a + b) >> 1; if (this.list[m] < lo) a = m + 1; else b = m; }
    return a < this.list.length && this.list[a] <= hi;
  }
  /** Is there a source number that rounds to x at `dec` decimals (of `scale`)? `pct`: a source ratio 0.29 may be shown as 29. */
  has(x: number, dec: number, scale = 1, pct = false) {
    const v = Math.abs(x) * scale, tol = 0.5 * Math.pow(10, -dec) * scale * (1 + 1e-9) + 1e-9;
    return this.between(v - tol, v + tol) || (pct && this.between((v - tol) / 100, (v + tol) / 100));
  }
}
const decimals = (n: number) => { const s = String(n); return s.includes("e") ? 6 : s.split(".")[1]?.length ?? 0; };
const MONTH = "(?:jan|feb|mac|mar|apr|mei|may|jun|jul|ogo|aug|sep|okt|oct|nov|dis|dec)[a-z]*";
const DATES = new RegExp([
  "\\d{4}-\\d{2}-\\d{2}", "\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}", "\\b\\d{1,2}/\\d{1,2}\\b", "\\d{1,2}[:.]\\d{2}\\s*(?:am|pm|pagi|petang|malam)", "\\d{1,2}:\\d{2}",
  `\\d{1,2}(?:\\s*(?:-|–|hingga|to|dan|and)\\s*\\d{1,2})?\\s+${MONTH}(?:\\s+\\d{4})?`, `${MONTH}\\s+\\d{1,4}(?:,?\\s+\\d{4})?`, "\\b20[2-3]\\d\\b", "\\bP\\d{1,2}\\b",
].join("|"), "gi");

function textStray(s: string, known: Known, out: Set<string>) {
  for (const m of s.replace(DATES, " ").matchAll(/(\d[\d,]*(?:\.\d+)?)(\s*%|\s?(?:k|K|M)\b|\s+(?:ribu|juta)\b)?/g)) {
    const raw = m[1].replace(/,+$/, ""), x = Number(raw.replace(/,/g, "")), suf = (m[2] ?? "").trim();
    if (!Number.isFinite(x) || (Number.isInteger(x) && x < 10 && !suf)) continue; // "3 langkah"
    const scale = /^k$|ribu/i.test(suf) ? 1e3 : suf === "M" || suf === "juta" ? 1e6 : 1;
    if (!known.has(x, raw.split(".")[1]?.length ?? 0, scale, suf === "%")) out.add(raw + (suf ? (suf === "%" ? "%" : ` ${suf}`) : ""));
  }
}
function valueStray(v: Cell, u: Unit, known: Known, out: Set<string>) {
  if (v == null) return;
  if (typeof v === "string") return textStray(v, known, out);
  if (!known.has(v, decimals(v), 1, u === "pct") && !(Number.isInteger(v) && Math.abs(v) < 10 && u === "num")) out.add(String(v));
}
/** Numbers in the deck and the chat reply that no tool answer, earlier message or calculation gave. */
export function strayNumbers(d: Deck | null, reply: string, known: Known): string[] {
  const out = new Set<string>(), T = (...s: string[]) => s.forEach((x) => textStray(x, known, out)), V = (v: Cell, u: Unit) => valueStray(v, u, known, out);
  T(reply);
  if (d) {
    T(d.title, d.subtitle);
    for (const s of d.slides) {
      T(s.headline, s.sub);
      for (const b of s.blocks) {
        if ("title" in b) T(b.title);
        if (b.type === "kpis") b.items.forEach((k) => { V(k.value, k.unit); V(k.delta, "pct"); T(k.note, k.delta_note); });
        else if (b.type === "chart") { T(b.note); b.series.forEach((r) => r.data.forEach((v) => V(v, b.unit))); }
        else if (b.type === "table") b.rows.forEach((r) => r.forEach((v, i) => V(v, b.columns[i].unit)));
        else if (b.type === "products") b.items.forEach((p) => { T(p.note); p.facts.forEach((f) => V(f.value, f.unit)); });
        else if (b.type === "text" || b.type === "callout") T(b.text);
        else if (b.type === "steps") b.items.forEach((x) => T(x.do, x.why));
        else T(b.caption);
      }
    }
  }
  return [...out].slice(0, 40);
}

/** Plain arithmetic for the `calculate` tool: + - * / ( ), numbers only. Throws on anything else. */
export function calc(expr: string): { value: number; operands: number[] } {
  const src = expr.replace(/(\d),(?=\d{3}\b)/g, "$1").replace(/\s+/g, "");
  if (!src || src.length > 2000 || !/^[\d.+\-*/()]+$/.test(src)) throw new Error("only numbers and + - * / ( )");
  let i = 0; const operands: number[] = [];
  const atom = (): number => {
    if (src[i] === "-") { i++; return -atom(); }
    if (src[i] === "+") { i++; return atom(); }
    if (src[i] === "(") { i++; const v = sum(); if (src[i++] !== ")") throw new Error("missing )"); return v; }
    const m = /^\d+(?:\.\d+)?|^\.\d+/.exec(src.slice(i));
    if (!m) throw new Error("number expected");
    i += m[0].length; operands.push(Number(m[0])); return Number(m[0]);
  };
  const product = (): number => { let v = atom(); while (src[i] === "*" || src[i] === "/") { const op = src[i++], r = atom(); if (op === "/" && r === 0) throw new Error("division by zero"); v = op === "*" ? v * r : v / r; } return v; };
  const sum = (): number => { let v = product(); while (src[i] === "+" || src[i] === "-") { const op = src[i++], r = product(); v = op === "+" ? v + r : v - r; } return v; };
  const value = sum();
  if (i < src.length || !Number.isFinite(value)) throw new Error("cannot read this");
  return { value, operands };
}

/** One value as shown on a slide, in a table or in the Word file. */
export function showValue(v: Cell, u: Unit): string {
  if (v == null) return "—";
  if (typeof v === "string") return v;
  const n = (min: number, max: number) => Math.abs(v).toLocaleString("en-MY", { minimumFractionDigits: min, maximumFractionDigits: max }), s = v < 0 ? "-" : "";
  return u === "rm" ? `${s}RM${Number.isInteger(v) ? n(0, 0) : n(2, 2)}` : u === "pct" ? `${s}${n(0, 2)}%` : u === "x" ? `${s}${n(2, 2)}` : `${s}${n(0, 2)}`;
}
/** Axis ticks: 0 / 5,000, then 10K / 1.2M on an axis that reaches 10,000. */
export function showTick(v: number, top: number, u: Unit): string {
  const a = Math.abs(v), d = (x: number) => x.toLocaleString("en-MY", { maximumFractionDigits: 2 });
  const body = top >= 1e6 ? `${d(a / 1e6)}M` : top >= 1e4 ? `${d(a / 1e3)}K` : d(a);
  return `${v < 0 ? "-" : ""}${v === 0 ? "0" : body}${u === "pct" ? "%" : ""}`;
}
