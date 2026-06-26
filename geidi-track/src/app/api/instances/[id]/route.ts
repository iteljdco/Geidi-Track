// C:\itel\geidi-track\src\app\api\instances\[id]\route.ts
import { NextResponse } from "next/server";
import { getInstance, updateInstance } from "@/lib/registry";

type Ctx = { params: { id: string } };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const inst = await getInstance(params.id);
  return inst ? NextResponse.json(inst) : NextResponse.json({ error: "not found" }, { status: 404 });
}

export async function PATCH(req: Request, { params }: Ctx): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if ("token" in body || "appToken" in body) {
    return NextResponse.json({ error: "store tokenRef, not a token" }, { status: 400 });
  }
  if (body.tokenRef !== undefined && (typeof body.tokenRef !== "string" || !body.tokenRef.startsWith("env:"))) {
    return NextResponse.json({ error: "tokenRef must be 'env:<NAME>'" }, { status: 400 });
  }
  const inst = await getInstance(params.id);
  if (!inst) return NextResponse.json({ error: "not found" }, { status: 404 });
  const allowed = ["name", "apiBaseUrl", "projectId", "projectSlug", "webBaseUrl", "tokenRef", "enabled"];
  const data: Record<string, unknown> = {};
  for (const k of allowed) if (k in body) data[k] = k === "projectId" ? Number(body[k]) : body[k];
  const updated = await updateInstance(params.id, data);
  return NextResponse.json(updated);
}
