"use client";

import { useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import type { AiFile } from "@/lib/aiFiles";
import { toast } from "@/lib/swal";
import { useT } from "@/lib/lang";

/** Screenshots and PDFs for AI Chat: picked, dropped or pasted, uploaded at once, sent with the next question. */
export type Attached = { key: string; id: string | null; name: string; mime: string; preview: string | null };
const MAX = 5, API = "/api/brand/ai-chat/file", LONG = 2400;

/** A phone photo is many MB; the AI reads it as well at this size. Small pictures are sent untouched. */
async function shrink(f: File): Promise<Blob> {
  const bmp = await createImageBitmap(f), k = Math.min(1, LONG / Math.max(bmp.width, bmp.height));
  if (k === 1 && f.size < 2_000_000 && /^image\/(jpeg|png|webp)$/.test(f.type)) { bmp.close(); return f; }
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("canvas"))), "image/jpeg", 0.9));
}

export function useAttach() {
  const t = useT(), [list, setList] = useState<Attached[]>([]), now = useRef<Attached[]>([]);
  const set = (fn: (l: Attached[]) => Attached[]) => { now.current = fn(now.current); setList(now.current); };
  useEffect(() => () => now.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []);
  const remove = (key: string) => set((l) => l.filter((f) => { if (f.key === key && f.preview) URL.revokeObjectURL(f.preview); return f.key !== key; }));

  const one = async (f: File) => {
    const pdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name), key = crypto.randomUUID();
    if (!pdf && !f.type.startsWith("image/")) return toast(t("Hanya gambar (JPG, PNG, WEBP) dan PDF boleh dimuat naik."), "error");
    set((l) => [...l, { key, id: null, name: f.name, mime: pdf ? "application/pdf" : "image/jpeg", preview: null }]);
    try {
      const body = pdf ? f : await shrink(f).catch(() => { throw new Error(t("Gambar ini tak dapat dibuka. Simpan sebagai JPG atau PNG, kemudian cuba lagi.")); });
      const mime = pdf ? "application/pdf" : body.type;
      if (!pdf) set((l) => l.map((x) => (x.key === key ? { ...x, mime, preview: URL.createObjectURL(body) } : x)));
      const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: f.name, mime, size: body.size }) }), j = await r.json().catch(() => null);
      if (!r.ok || !j?.upload_url) throw new Error(j?.error || t("Gagal memuat naik fail. Cuba lagi."));
      const up = await fetch(j.upload_url, { method: "PUT", headers: { "Content-Type": mime }, body }).catch(() => null);
      if (!up?.ok) throw new Error(t("Gagal memuat naik fail. Cuba lagi."));
      set((l) => l.map((x) => (x.key === key ? { ...x, id: j.id } : x)));
    } catch (e: any) { remove(key); toast(String(e?.message ?? e), "error"); }
  };
  const add = (files: FileList) => {
    const all = [...files], room = MAX - now.current.length;
    if (all.length > room) toast(t("Paling banyak {n} fail setiap soalan.", { n: MAX }), "error");
    all.slice(0, Math.max(0, room)).forEach(one);
  };
  const clear = () => set((l) => { l.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)); return []; });
  return { list, add, remove, clear, busy: list.some((f) => !f.id) };
}

/** The files of a sent question, above its text. */
export function MessageFiles({ files }: { files: AiFile[] }) {
  if (!files?.length) return null;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {files.map((f) => (
        <a key={f.id} href={`${API}?id=${f.id}`} target="_blank" rel="noreferrer" title={f.name} className="overflow-hidden rounded-xl border border-line bg-white hover:border-primary">
          {f.mime === "application/pdf" ? <span className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-ink"><FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" /><span className="max-w-[12rem] truncate">{f.name}</span></span>
            /* eslint-disable-next-line @next/next/no-img-element */
            : <img src={`${API}?id=${f.id}`} alt={f.name} className="max-h-48 max-w-full object-contain" />}
        </a>
      ))}
    </div>
  );
}
