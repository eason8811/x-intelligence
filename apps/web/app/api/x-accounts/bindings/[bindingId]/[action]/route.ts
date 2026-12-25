import { getCurrentSession } from "@/lib/auth-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const actions = new Set(["status", "check", "confirm", "cancel"]);

interface RouteContext {
  params: Promise<{ bindingId: string; action: string }>;
}

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({ code: "INVALID_ORIGIN" }, { status: 403, headers });
  }
  const session = await getCurrentSession();
  if (!session) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401, headers });

  const { bindingId, action } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(bindingId)) {
    return Response.json({ code: "BINDING_NOT_FOUND" }, { status: 404, headers });
  }
  if (!actions.has(action)) {
    return Response.json({ code: "BINDING_NOT_FOUND" }, { status: 404, headers });
  }

  const serviceUrl = process.env.COLLECTOR_BROWSER_INTERNAL_URL?.trim();
  const internalToken = process.env.COLLECTOR_INTERNAL_TOKEN?.trim();
  if (!serviceUrl || !internalToken) {
    return Response.json({ code: "BINDING_SERVICE_UNAVAILABLE" }, { status: 503, headers });
  }
  try {
    const internalUrl = new URL(`/api/internal/x-account-bindings/${action}`, serviceUrl);
    if (internalUrl.protocol !== "http:" && internalUrl.protocol !== "https:") {
      return Response.json({ code: "BINDING_SERVICE_UNAVAILABLE" }, { status: 503, headers });
    }
    const upstream = await fetch(internalUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${internalToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ userId: session.user.id, bindingId }),
      cache: "no-store",
      signal: AbortSignal.timeout(55_000),
    });
    const payload: unknown = await upstream.json();
    const status = [400, 401, 404, 409, 410, 502, 503].includes(upstream.status)
      ? upstream.status
      : upstream.ok ? upstream.status : 502;
    return Response.json(payload, { status, headers });
  } catch {
    return Response.json({ code: "BINDING_SERVICE_UNAVAILABLE" }, { status: 503, headers });
  }
}
