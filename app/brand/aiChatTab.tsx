"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, Download, FileSpreadsheet, FileText, Loader2, Maximize2, MessageSquare, Paperclip, Plus, Presentation, Printer, Sparkles, Trash2, X } from "lucide-react";
import type { ChatEvent, ChatMessage } from "@/lib/aiChat";
import type { Deck } from "@/lib/aiDeck";
import { confirmDialog, toast } from "@/lib/swal";
import { useLang, useT } from "@/lib/lang";
import { type Attached, MessageFiles, useAttach } from "./aiAttach";
import { DeckView, Present, PrintDeck, Rich } from "./aiDeck";

/**
 * AI Chat (key ai-chat): half chat, half presentation. The brand asks; the AI reads the dashboard's own data and presents the
 * answer on the right as slides or a document: full screen, PowerPoint, PDF, Word or Excel. Saved per brand. On a phone the halves are two tabs.
 */
type ChatRow = { id: number; title: string; at: string };
type Step = { key: string; label: string };
const API = "/api/brand/ai-chat";

export function AiChatTab({ goTab }: { goTab: (k: string) => void }) {
  const t = useT(), lang = useLang();
  const [chats, setChats] = useState<ChatRow[]>([]), [chat, setChat] = useState<number | null>(null);
  const [msgs, setMsgs] = useState<ChatMessage[]>([]), [shown, setShown] = useState<number | null>(null);
  const [busy, setBusy] = useState(false), [steps, setSteps] = useState<Step[]>([]), [sec, setSec] = useState(0);
  const [text, setText] = useState(""), [list, setList] = useState(false), [side, setSide] = useState<"chat" | "deck">("chat");
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState(false), [print, setPrint] = useState(false), [saving, setSaving] = useState(false), [menu, setMenu] = useState(false);
  const end = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), top = useRef<HTMLDivElement>(null);
  const files = useAttach(), pick = useRef<HTMLInputElement>(null), [over, setOver] = useState(false);
  const live = useRef(0); // the conversation being answered here; a late answer for another one is not drawn over it

  const stepLabel = (e: ChatEvent): string | null => {
    if (e.t === "write") return t("Menyusun pembentangan");
    if (e.t === "read") return t("Membaca fail anda");
    if (e.t === "link") return t("Membuka link");
    if (e.t === "draw") return t("Melukis gambar");
    if (e.t !== "tool") return null;
    const n = e.name;
    if (/violation/.test(n)) return t("Membaca rekod violation");
    if (n.startsWith("propose_")) return t("Menyediakan cadangan untuk kelulusan anda");
    if (/scorecard$|^summary_details|^brand_summary/.test(n)) return t("Membaca Summary kedai");
    if (/live|hour|sheet|boost/.test(n)) return t("Membaca data LIVE");
    if (/product|profit/.test(n)) return t("Membaca data produk");
    if (/video|creative|spark|posts/.test(n)) return t("Membaca data video");
    if (/campaign|ads|ad_|gmv|rules|audience/.test(n)) return t("Membaca data iklan");
    if (/market/.test(n)) return t("Membaca data pasaran");
    return t("Membaca data kedai");
  };

  const loadChats = useCallback(async () => {
    const r = await fetch(API).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    if (r?.chats) setChats(r.chats);
    return (r?.chats ?? []) as ChatRow[];
  }, []);
  const open = useCallback(async (id: number) => {
    setLoading(true); setError(null); setList(false);
    try {
      const r = await fetch(`${API}?chat=${id}`), j = await r.json().catch(() => null);
      if (!r.ok || !j?.messages) throw new Error(j?.error || t("Gagal memuatkan perbualan."));
      const m = j.messages as ChatMessage[];
      setChat(id); setMsgs(m); setShown([...m].reverse().find((x) => x.deck)?.id ?? null); setSteps([]);
      setBusy(!!m.at(-1)?.running);
    } catch (e: any) { setError(String(e?.message ?? e)); } finally { setLoading(false); }
  }, [t]);

  useEffect(() => {
    loadChats().then((c) => (c[0] ? open(c[0].id) : setLoading(false))).catch(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [msgs, steps.length, busy]);
  useEffect(() => { top.current?.scrollTo(0, 0); }, [shown]);
  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now(), h = setInterval(() => setSec(Math.round((Date.now() - t0) / 1000)), 1000);
    setSec(0);
    return () => clearInterval(h);
  }, [busy]);
  // An answer still being made by an earlier page (refresh, other tab): look for it every 4 s.
  const waiting = !!msgs.at(-1)?.running && live.current === 0;
  useEffect(() => {
    if (!waiting || chat == null) return;
    const h = setInterval(async () => {
      const j = await fetch(`${API}?chat=${chat}`).then((x) => (x.ok ? x.json() : null)).catch(() => null), m = j?.messages as ChatMessage[] | undefined;
      if (!m || m.at(-1)?.running) return;
      setMsgs(m); setBusy(false);
      if (m.at(-1)?.deck) setShown(m.at(-1)!.id);
    }, 4000);
    return () => clearInterval(h);
  }, [waiting, chat]);

  const fresh = () => { setChat(null); setMsgs([]); setShown(null); setSteps([]); setError(null); setList(false); setBusy(false); files.clear(); live.current = 0; setSide("chat"); input.current?.focus(); };
  const remove = async (c: ChatRow) => {
    if (!(await confirmDialog({ title: t("Padam perbualan ini?"), text: c.title, confirmText: t("Padam"), danger: true }))) return;
    const r = await fetch(`${API}?chat=${c.id}`, { method: "DELETE" }).catch(() => null);
    if (!r?.ok) return toast(t("Gagal memadam."), "error");
    setChats((x) => x.filter((y) => y.id !== c.id));
    if (c.id === chat) fresh();
  };

  const send = async (q: string) => {
    const sent: Attached[] = files.list.filter((f) => f.id), question = q.trim() || (sent.length ? t("Baca fail ini dan terangkan apa yang penting.") : "");
    if (!question || busy || files.busy) return;
    const run = Date.now();
    live.current = run;
    setText(""); files.clear(); setError(null); setSteps([]); setBusy(true); setSide("chat");
    setMsgs((m) => [...m.filter((x) => !x.running), { id: -run, role: "user", text: question, deck: null, tools: [], proposals: [], error: null, running: false, at: "", files: sent.map((f) => ({ id: f.id!, name: f.name, mime: f.mime })) }]);
    let finished = false;
    const on = (e: ChatEvent) => {
      if (live.current !== run) return;
      if (e.t === "start") setChat(e.chat);
      else if (e.t === "done") {
        finished = true;
        setMsgs((m) => [...m, e.message]);
        if (e.message.deck) { setShown(e.message.id); setSide("deck"); }
      } else if (e.t === "error") { finished = true; setError(e.error); }
      else { const label = stepLabel(e); if (label) setSteps((s) => (s.at(-1)?.label === label ? s : [...s, { key: `${s.length}`, label }])); }
    };
    try {
      const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat, text: question, files: sent.map((f) => f.id), lang }) });
      if (!r.ok || !r.body) { const j = await r.json().catch(() => null); throw new Error(j?.error || t("AI tak dapat menjawab sekarang. Cuba lagi sebentar.")); }
      const reader = r.body.getReader(), dec = new TextDecoder();
      for (let buf = ""; ; ) {
        const { value, done } = await reader.read();
        buf += dec.decode(value, { stream: !done });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) if (l.trim()) { try { on(JSON.parse(l)); } catch { /* half a line from a cut connection */ } }
        if (done) break;
      }
      if (!finished) throw new Error(t("Sambungan terputus. Muat semula halaman untuk melihat jawapan."));
    } catch (e: any) {
      if (live.current === run) setError(/failed to fetch|network/i.test(String(e?.message)) ? t("Sambungan terputus. Muat semula halaman untuk melihat jawapan.") : String(e?.message ?? e));
    } finally {
      if (live.current === run) { live.current = 0; setBusy(false); setSteps([]); }
      loadChats();
    }
  };

  const deckMsg = msgs.find((m) => m.id === shown && m.deck) ?? null, deck: Deck | null = deckMsg?.deck ?? null;
  const save = async (kind: "pptx" | "pdf" | "docx" | "xlsx") => {
    setMenu(false);
    if (!deck || saving) return;
    if (kind === "pdf") { setPrint(true); return; }
    setSaving(true);
    try {
      if (kind === "docx") await (await import("./aiWord")).saveWord(deck, t("Gambar AI"));
      else if (kind === "pptx") await (await import("./aiOffice")).savePptx(deck, t("Gambar AI"), t("sambungan"));
      else await (await import("./aiOffice")).saveExcel(deck, { sheet: t("Ringkasan"), item: t("Perkara"), value: t("Nilai"), change: t("Perubahan"), note: t("Nota"), product: t("Produk"), chart: t("Graf"), table: t("Jadual") });
    } catch (e) { console.error(e); toast(t("Gagal membuat fail. Cuba lagi."), "error"); } finally { setSaving(false); }
  };
  const ideas = [
    t("Banding jam LIVE bulan ini dengan bulan lepas"), t("Buat pembentangan prestasi bulan lepas untuk mesyuarat"),
    t("Produk mana paling laris dan mana yang jatuh?"), t("Akaun LIVE mana yang patut ditambah bajet?"),
  ];
  const action = "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-slate-100 disabled:opacity-50";

  return (
    <div>
      <div className="mb-3 flex gap-1 rounded-xl bg-white/70 p-1 lg:hidden" role="tablist">
        {([["chat", t("Sembang"), MessageSquare], ["deck", t("Pembentangan"), Presentation]] as const).map(([k, label, Icon]) => (
          <button key={k} type="button" role="tab" aria-selected={side === k} onClick={() => setSide(k)} className={`flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${side === k ? "bg-primary text-white" : "text-ink"}`}><Icon className="h-4 w-4" aria-hidden="true" />{label}</button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:h-[calc(100dvh-7.5rem)] lg:min-h-[520px] lg:grid-cols-2">
        <section aria-label={t("Sembang")} className={`glass relative min-h-0 min-w-0 flex-col rounded-2xl lg:flex ${side === "chat" ? "flex h-[calc(100dvh-13rem)] min-h-[420px] lg:h-auto" : "hidden"}`}>
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <button type="button" onClick={() => setList(!list)} aria-expanded={list} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-sm font-bold text-ink hover:bg-white">
              <span className="truncate">{chats.find((c) => c.id === chat)?.title ?? t("Perbualan baru")}</span><ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>
            <button type="button" onClick={fresh} className={action}><Plus className="h-4 w-4" aria-hidden="true" />{t("Baru")}</button>
          </div>
          {list && (
            <ul className="absolute inset-x-2 top-12 z-20 max-h-80 overflow-y-auto rounded-xl border border-line bg-white p-1 shadow-glass">
              {chats.length === 0 && <li className="px-3 py-2 text-sm text-muted-fg">{t("Belum ada perbualan.")}</li>}
              {chats.map((c) => (
                <li key={c.id} className={`flex items-center rounded-lg ${c.id === chat ? "bg-canvas" : "hover:bg-slate-50"}`}>
                  <button type="button" onClick={() => { live.current = 0; setBusy(false); open(c.id); }} className="min-w-0 flex-1 px-3 py-2 text-left"><span className="block truncate text-sm text-ink">{c.title}</span><span className="text-xs text-muted-fg">{c.at}</span></button>
                  <button type="button" onClick={() => remove(c)} aria-label={t("Padam")} className="p-2 text-muted-fg hover:text-danger"><Trash2 className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          )}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
            {loading ? <p className="flex items-center gap-2 text-sm text-muted-fg"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("Memuatkan…")}</p>
              : msgs.length === 0 && !busy && (
                <div className="py-4">
                  <p className="flex items-center gap-2 text-lg font-extrabold text-ink"><Sparkles className="h-5 w-5 text-primary" aria-hidden="true" />{t("Tanya apa sahaja tentang kedai anda")}</p>
                  <p className="mt-1 text-sm text-muted-fg">{t("AI membaca data sebenar kedai, kemudian membentangkan jawapan di sebelah. Ia tidak boleh mengubah iklan tanpa kelulusan anda.")}</p>
                  <p className="mt-1 text-sm text-muted-fg">{t("Anda juga boleh beri screenshot, PDF atau link untuk dibaca.")}</p>
                  <div className="mt-4 space-y-2">{ideas.map((q) => <button key={q} type="button" onClick={() => send(q)} className="block w-full rounded-xl border border-line bg-white px-4 py-3 text-left text-sm text-ink hover:border-primary">{q}</button>)}</div>
                </div>
              )}
            {msgs.filter((m) => !m.running).map((m) => m.role === "user" ? (
              <div key={m.id} className="ml-auto flex w-fit max-w-[85%] flex-col items-end gap-2">
                <MessageFiles files={m.files} />
                <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm text-white">{m.text}</div>
              </div>
            ) : (
              <div key={m.id} className="max-w-[92%] space-y-2">
                {m.error ? <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800">{m.error}</p> : <Rich text={m.text} className="rounded-2xl rounded-bl-md bg-white px-4 py-2.5 text-sm text-slate-700 shadow-lift" />}
                {m.deck && (
                  <button type="button" onClick={() => { setShown(m.id); setSide("deck"); }} className={`flex w-full items-center gap-3 rounded-xl border bg-white px-3 py-2.5 text-left ${m.id === shown ? "border-primary" : "border-line hover:border-primary"}`}>
                    {m.deck.format === "document" ? <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" /> : <Presentation className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />}
                    <span className="min-w-0"><span className="block truncate text-sm font-bold text-ink">{m.deck.title}</span><span className="text-xs text-muted-fg">{m.deck.format === "document" ? t("Dokumen") : t("{n} slaid", { n: m.deck.slides.length })}</span></span>
                  </button>
                )}
                {m.proposals.length > 0 && <button type="button" onClick={() => goTab("run-gmv")} className="btn-ghost !py-2 text-xs">{t("Semak dan luluskan cadangan")}</button>}
              </div>
            ))}
            {busy && (
              <div className="w-fit max-w-[92%] space-y-1.5 rounded-2xl rounded-bl-md bg-white px-4 py-3 text-sm shadow-lift">
                {steps.slice(0, -1).map((s) => <p key={s.key} className="flex items-center gap-2 text-muted-fg"><Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />{s.label}</p>)}
                <p className="flex items-center gap-2 text-ink"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{steps.at(-1)?.label ?? t("AI sedang berfikir")} <span className="tabular-nums text-muted-fg">{t("{n} saat", { n: sec })}</span></p>
              </div>
            )}
            {error && <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-800" role="alert">{error}</p>}
            <div ref={end} />
          </div>
          <form className={`border-t border-line p-3 ${over ? "bg-canvas" : ""}`} onSubmit={(e) => { e.preventDefault(); send(text); }}
            onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); files.add(e.dataTransfer.files); } setOver(false); }}>
            {files.list.length > 0 && (
              <ul className="mb-2 flex flex-wrap gap-2">
                {files.list.map((f) => (
                  <li key={f.key} className="flex max-w-full items-center gap-2 rounded-lg border border-line bg-white py-1 pl-1.5 pr-1 text-xs text-ink">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {f.preview ? <img src={f.preview} alt="" className="h-9 w-9 rounded object-cover" /> : <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />}
                    <span className="max-w-[10rem] truncate">{f.name}</span>{!f.id && <Loader2 className="h-4 w-4 animate-spin" aria-label={t("Memuat naik")} />}
                    <button type="button" onClick={() => files.remove(f.key)} aria-label={t("Buang {name}", { name: f.name })} className="grid h-9 w-9 place-items-center rounded text-muted-fg hover:text-danger"><X className="h-4 w-4" /></button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-end gap-2">
            <input ref={pick} type="file" multiple accept="image/*,application/pdf" className="hidden" onChange={(e) => { if (e.target.files) files.add(e.target.files); e.target.value = ""; }} />
            <button type="button" onClick={() => pick.current?.click()} title={t("Tambah gambar atau PDF")} aria-label={t("Tambah gambar atau PDF")} className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-line bg-white text-ink hover:border-primary"><Paperclip className="h-5 w-5" /></button>
            <textarea ref={input} className="input max-h-40 min-h-[44px] resize-none" rows={Math.min(5, Math.max(1, text.split("\n").length, Math.ceil(text.length / 60)))} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)}
              onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); files.add(e.clipboardData.files); } }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text); } }}
              placeholder={deck ? t("Tanya lagi, atau minta ubah: pendekkan jadi 3 slaid") : t("Tulis soalan, tampal screenshot atau link")} aria-label={t("Tulis soalan anda")} />
            <button type="submit" disabled={busy || files.busy || (!text.trim() && !files.list.length)} className="btn !h-11 !w-11 shrink-0 !p-0" aria-label={t("Hantar")}><ArrowUp className="h-5 w-5" /></button>
            </div>
          </form>
        </section>

        <section aria-label={t("Pembentangan")} className={`glass min-h-0 min-w-0 flex-col rounded-2xl lg:flex ${side === "deck" ? "flex" : "hidden"}`}>
          {deck ? (
            <>
              <div className="flex flex-wrap items-center justify-end gap-1 border-b border-line px-3 py-2">
                <button type="button" className={action} onClick={() => setFull(true)}><Maximize2 className="h-4 w-4" aria-hidden="true" />{t("Bentang")}</button>
                <div className="relative" onKeyDown={(e) => { if (e.key === "Escape") setMenu(false); }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMenu(false); }}>
                  <button type="button" className={action} disabled={saving || print} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>{saving || print ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}{t("Muat turun")}<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /></button>
                  {menu && (
                    <div role="menu" className="absolute right-0 top-full z-20 mt-1 w-52 rounded-xl border border-line bg-white p-1 shadow-lg">
                      {([["pptx", Presentation, "PowerPoint"], ["pdf", Printer, "PDF"], ["docx", FileText, "Word"], ["xlsx", FileSpreadsheet, "Excel"]] as const).map(([k, Icon, name]) => (
                        <button key={k} type="button" role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={() => save(k)} className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold text-ink hover:bg-canvas focus-visible:bg-canvas"><Icon className="h-4 w-4 text-primary" aria-hidden="true" />{name}</button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div ref={top} className={`min-h-0 flex-1 overflow-y-auto p-4 transition-opacity ${busy ? "opacity-60" : ""}`}><DeckView key={deckMsg!.id} d={deck} /></div>
            </>
          ) : (
            <div className="grid flex-1 place-items-center p-8 text-center"><div><Presentation className="mx-auto h-10 w-10 text-secondary" aria-hidden="true" /><p className="mt-3 font-bold text-ink">{t("Pembentangan muncul di sini")}</p><p className="mx-auto mt-1 max-w-sm text-sm text-muted-fg">{t("Kad angka, graf, jadual dan gambar produk, sedia untuk dibentang atau dimuat turun sebagai PowerPoint, PDF, Word dan Excel.")}</p></div></div>
          )}
        </section>
      </div>
      {full && deck && <Present d={deck} onClose={() => setFull(false)} />}
      {print && deck && <PrintDeck d={deck} onDone={() => setPrint(false)} />}
    </div>
  );
}
