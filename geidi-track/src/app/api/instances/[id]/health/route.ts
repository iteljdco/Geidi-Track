// C:\itel\geidi-track\src\app\api\instances\[id]\health\route.ts
import { NextResponse } from "next/server";
import { checkInstanceHealth } from "@/lib/health";

// Health is live state — never serve a cached response.
export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const outcome = await checkInstanceHealth(params.id);

  if (outcome.kind === "not_found") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (outcome.kind === "config_error") {
    // Could not resolve the instance config (e.g. tokenRef env var unset).
    return NextResponse.json({ error: outcome.error }, { status: 500 });
  }

  const { result } = outcome;
  // 200 only when reachable AND authenticated; otherwise 502 (upstream not healthy).
  const status = result.reachable && result.authOk ? 200 : 502;
  return NextResponse.json(result, { status });
}
