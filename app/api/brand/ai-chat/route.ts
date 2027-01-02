import { NextResponse } from "next/server";
import { AiChatError, type ChatEvent, chatMessages, deleteChat, listChats, runAiChat } from "@/lib/aiChat";
import { getBrandContext } from "@/lib/brand";
import { serverT, serverText } from "@/lib/i18nServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * AI Chat tab. GET → { chats }; GET ?chat=id → { messages }; DELETE ?chat=id.
 * POST { chat?, text, files?, lang } → one JSON event per line (ChatEvent) while the AI reads, calculates and presents. The answer is
 * saved, so a page closed half way finds it on the next GET.
 */
const idOf = (v: unknown) => (/^\d{1,12}$/.test(String(v ?? "")) ? Number(v) : null);

export async function GET(req: Request) {
  const t = serverT(), ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const chat = idOf(new URL(req.url).searchParams.get("chat"));
  if (chat == null) return NextResponse.json({ chats: await listChats(ctx.brandUserId) });
  return NextResponse.json({ messages: (await chatMessages(ctx.brandUserId, chat)).map((m) => ({ ...m, error: serverText(m.error) })) });
}

export async function DELETE(req: Request) {
  const t = serverT(), ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const chat = idOf(new URL(req.url).searchParams.get("chat"));
  if (chat == null) return NextResponse.json({ error: t("Perbualan ini tidak dijumpai.") }, { status: 400 });
  await deleteChat(ctx.brandUserId, chat);
  return NextResponse.json({ ok: true });
}

export async function POST(req: Request) {
  const t = serverT(), ctx = await getBrandContext();
  if (!ctx) return NextResponse.json({ error: t("Brand sahaja.") }, { status: 403 });
  const b = await req.json().catch(() => ({})), files = Array.isArray(b?.files) ? b.files : [], text = String(b?.text ?? "").trim().slice(0, 4000) || (files.length ? t("Baca fail ini dan terangkan apa yang penting.") : "");
  if (!text) return NextResponse.json({ error: t("Tulis soalan dahulu.") }, { status: 400 });
  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(c) {
      const send = (e: ChatEvent | { t: "ping" }) => { try { c.enqueue(enc.encode(`${JSON.stringify(e)}\n`)); } catch { /* page closed: the answer is still saved */ } };
      const beat = setInterval(() => send({ t: "ping" }), 10_000);
      try {
        await runAiChat({ bid: ctx.brandUserId, brand: ctx.name, chat: idOf(b?.chat), text, files, lang: b?.lang === "en" ? "en" : "ms", send });
      } catch (e: any) {
        if (!(e instanceof AiChatError)) console.error("[ai chat route]", String(e?.message || e).slice(0, 300));
        send({ t: "error", error: t(e instanceof AiChatError ? e.message : "AI tak dapat menjawab sekarang. Cuba lagi sebentar.") });
      } finally {
        clearInterval(beat);
        try { c.close(); } catch { /* already closed */ }
      }
    },
  });
  return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
