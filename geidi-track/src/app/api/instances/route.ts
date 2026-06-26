// C:\itel\geidi-track\src\app\api\instances\route.ts
import { NextResponse } from "next/server";
import { createInstance, listInstances } from "@/lib/registry";

const REQUIRED = ["clientRef", "name", "apiBaseUrl", "projectId", "projectSlug", "webBaseUrl", "tokenRef"] as const;

export async function GET(): Promise<Response> {
  return NextResponse.json(await listInstances());
}

export async function POST(req: Request): Promise<Response> {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "invalid json" }, { status: 400 });
  // Reject any attempt to store a raw token — only tokenRef is allowed.
  if ("token" in body || "appToken" in body) {
    return NextResponse.json({ error: "store tokenRef, not a token" }, { status: 400 });
  }
  for (const k of REQUIRED) if (body[k] === undefined) {
    return NextResponse.json({ error: `missing ${k}` }, { status: 400 });
  }
  if (typeof body.tokenRef !== "string" || !body.tokenRef.startsWith("env:")) {
    return NextResponse.json({ error: "tokenRef must be 'env:<NAME>'" }, { status: 400 });
  }
  const created = await createInstance({
    clientRef: String(body.clientRef), name: String(body.name),
    apiBaseUrl: String(body.apiBaseUrl), projectId: Number(body.projectId),
    projectSlug: String(body.projectSlug), webBaseUrl: String(body.webBaseUrl),
    tokenRef: String(body.tokenRef), enabled: body.enabled === undefined ? true : Boolean(body.enabled),
  });
  return NextResponse.json(created, { status: 201 });
}
