import { NextResponse } from "next/server";
import { destroySession } from "@/lib/session";

// lib/db can retry a stalled query (2 × 18 s): keep the route budget above that.
export const maxDuration = 60;

export async function POST() {
  destroySession();
  return NextResponse.json({ ok: true });
}
