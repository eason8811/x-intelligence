import { handleVercelBindingRequest } from "@/src/remote-browser/vercel-binding";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const actions = new Set(["start", "status", "check", "confirm", "cancel"]);

interface RouteContext {
  params: Promise<{ action: string }>;
}

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  const { action } = await context.params;
  if (!actions.has(action)) return Response.json({ code: "BINDING_NOT_FOUND" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  const value = body as Record<string, unknown>;
  if (typeof value.userId !== "string") {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  if (action === "start" && typeof value.viewerOrigin !== "string") {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  if (action !== "start" && typeof value.bindingId !== "string") {
    return Response.json({ code: "BINDING_NOT_FOUND" }, { status: 404 });
  }

  return handleVercelBindingRequest(request, action as "start" | "status" | "check" | "confirm" | "cancel", {
    userId: value.userId,
    ...(typeof value.bindingId === "string" ? { bindingId: value.bindingId } : {}),
    ...(typeof value.viewerOrigin === "string" ? { viewerOrigin: value.viewerOrigin } : {}),
  });
}
