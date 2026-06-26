import { NextResponse } from "next/server";
import { getInstanceByClientRef } from "@/lib/registry";

export async function GET(req: Request): Promise<Response> {
  const clientRef = new URL(req.url).searchParams.get("clientRef");
  if (!clientRef) return NextResponse.json({ error: "clientRef required" }, { status: 400 });

  const inst = await getInstanceByClientRef(clientRef);
  // 404 on unknown OR disabled — never a default fallback.
  if (!inst || !inst.enabled) {
    return NextResponse.json({ error: "unknown or disabled clientRef" }, { status: 404 });
  }
  // tokenRef only — the token is never returned.
  return NextResponse.json({
    apiBaseUrl: inst.apiBaseUrl,
    projectId: inst.projectId,
    projectSlug: inst.projectSlug,
    webBaseUrl: inst.webBaseUrl,
    tokenRef: inst.tokenRef,
  });
}
