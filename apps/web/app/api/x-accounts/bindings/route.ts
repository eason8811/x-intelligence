import { getCurrentSession } from "@/lib/auth-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface BindingStartResponse {
  bindingId: string;
  viewerOrigin: string;
  viewerGrantToken: string;
  viewerGrantExpiresAt: string;
}

function isBindingStartResponse(value: unknown): value is BindingStartResponse {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const response = value as Record<string, unknown>;
  if (typeof response.bindingId !== "string" || !/^[0-9a-f-]{36}$/i.test(response.bindingId)) return false;
  if (typeof response.viewerOrigin !== "string" ||
      typeof response.viewerGrantToken !== "string" ||
      typeof response.viewerGrantExpiresAt !== "string") return false;
  try {
    const url = new URL(response.viewerOrigin);
    const expiresAt = Date.parse(response.viewerGrantExpiresAt);
    return url.protocol === "https:" && /^sb-[a-z0-9-]+\.vercel\.run$/i.test(url.hostname) &&
      url.origin === response.viewerOrigin && url.pathname === "/" && !url.search && !url.hash &&
      /^[0-9a-f]{64}$/.test(response.viewerGrantToken) &&
      Number.isFinite(expiresAt) && expiresAt > Date.now() && expiresAt <= Date.now() + 960_000;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({ code: "INVALID_ORIGIN" }, { status: 403, headers });
  }
  const session = await getCurrentSession();
  if (!session) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401, headers });

  const serviceUrl = process.env.COLLECTOR_BROWSER_INTERNAL_URL?.trim();
  const internalToken = process.env.COLLECTOR_INTERNAL_TOKEN?.trim();
  if (!serviceUrl || !internalToken) {
    return Response.json({ code: "BINDING_SERVICE_UNAVAILABLE" }, { status: 503, headers });
  }

  try {
    const internalUrl = new URL("/api/internal/x-account-bindings/start", serviceUrl);
    if (internalUrl.protocol !== "http:" && internalUrl.protocol !== "https:") {
      return Response.json({ code: "BINDING_SERVICE_UNAVAILABLE" }, { status: 503, headers });
    }
    const upstream = await fetch(internalUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${internalToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ userId: session.user.id, viewerOrigin: new URL(request.url).origin }),
      cache: "no-store",
      signal: AbortSignal.timeout(55_000),
    });
    const payload: unknown = await upstream.json();
    if (!upstream.ok) {
      const code = payload !== null && typeof payload === "object" &&
        typeof (payload as Record<string, unknown>).code === "string"
        ? (payload as Record<string, string>).code
        : "BINDING_SERVICE_UNAVAILABLE";
      const status = [400, 401, 409, 503].includes(upstream.status) ? upstream.status : 502;
      const bindingId = payload !== null && typeof payload === "object" &&
        typeof (payload as Record<string, unknown>).bindingId === "string" &&
        /^[0-9a-f-]{36}$/i.test((payload as Record<string, string>).bindingId)
        ? (payload as Record<string, string>).bindingId
        : undefined;
      return Response.json({ code, ...(bindingId ? { bindingId } : {}) }, { status, headers });
    }
    if (!isBindingStartResponse(payload)) {
      return Response.json({ code: "BINDING_SERVICE_UNAVAILABLE" }, { status: 502, headers });
    }
    return Response.json(payload, { status: 201, headers });
  } catch {
    return Response.json({ code: "BINDING_SERVICE_UNAVAILABLE" }, { status: 503, headers });
  }
}
