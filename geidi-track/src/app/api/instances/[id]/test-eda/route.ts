// C:\itel\geidi-track\src\app\api\instances\[id]\test-eda\route.ts
import { NextResponse } from "next/server";
import { runTestEdaTicket } from "@/lib/test-eda";

// Files a real Taiga ticket — never serve a cached response.
export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export async function POST(_req: Request, { params }: Ctx): Promise<Response> {
  const outcome = await runTestEdaTicket(params.id);

  if (outcome.kind === "not_found") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (outcome.kind === "error") {
    // Resolve/config/Taiga failure. `message` mirrors `error` so the UI, which
    // reads message/status/result, surfaces the real reason.
    return NextResponse.json({ error: outcome.error, message: outcome.error }, { status: 502 });
  }

  // { ref, externalId, deepLink, status, message } — no token (design.md §8).
  return NextResponse.json(outcome.result, { status: 200 });
}
