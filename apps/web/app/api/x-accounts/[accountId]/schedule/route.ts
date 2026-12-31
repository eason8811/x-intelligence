import { getCurrentSession } from "@/lib/auth-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ accountId: string }>;
}

function validAccountId(value: string): boolean {
  return value.length > 0 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

async function collectorScheduleRequest(
  method: string,
  body?: unknown,
  query?: URLSearchParams,
): Promise<Response> {
  const serviceUrl = process.env.COLLECTOR_BROWSER_INTERNAL_URL?.trim();
  const internalToken = process.env.COLLECTOR_INTERNAL_TOKEN?.trim();
  if (!serviceUrl || !internalToken) {
    return Response.json({ code: "COLLECTION_SCHEDULE_SERVICE_UNAVAILABLE" }, { status: 503 });
  }
  try {
    const internalUrl = new URL("/api/internal/collection-schedules", serviceUrl);
    if (!["http:", "https:"].includes(internalUrl.protocol)) {
      return Response.json({ code: "COLLECTION_SCHEDULE_SERVICE_UNAVAILABLE" }, { status: 503 });
    }
    query?.forEach((value, key) => internalUrl.searchParams.set(key, value));
    const upstream = await fetch(internalUrl, {
      method,
      headers: {
        authorization: `Bearer ${internalToken}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const payload: unknown = await upstream.json();
    const status = [400, 404, 409].includes(upstream.status)
      ? upstream.status
      : upstream.ok
        ? upstream.status
        : upstream.status === 503
          ? 503
          : 502;
    return Response.json(payload, {
      status,
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ code: "COLLECTION_SCHEDULE_SERVICE_UNAVAILABLE" }, { status: 503 });
  }
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const session = await getCurrentSession();
  if (!session) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  const { accountId } = await context.params;
  if (!validAccountId(accountId)) {
    return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
  }
  const url = new URL(request.url);
  const query = new URLSearchParams({
    userId: session.user.id,
    accountId,
  });
  if (url.searchParams.get("preview") === "1") {
    const cronExpression = url.searchParams.get("cronExpression") ?? "";
    const timeZone = url.searchParams.get("timeZone") ?? "";
    query.set("preview", "1");
    query.set("cronExpression", cronExpression);
    query.set("timeZone", timeZone);
  }
  return collectorScheduleRequest("GET", undefined, query);
}

async function writeSchedule(
  request: Request,
  context: RouteContext,
  method: "POST" | "PUT" | "DELETE",
): Promise<Response> {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({ code: "INVALID_ORIGIN" }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  const { accountId } = await context.params;
  if (!validAccountId(accountId)) {
    return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
  }

  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  const record = value as Record<string, unknown>;
  return collectorScheduleRequest(method, {
    userId: session.user.id,
    accountId,
    ...(typeof record.scheduleId === "string" ? { scheduleId: record.scheduleId } : {}),
    ...(method === "DELETE" ? {} : {
      enabled: record.enabled,
      cronExpression: record.cronExpression,
      timeZone: record.timeZone,
      targetCount: record.targetCount,
      classificationTargetCount: record.classificationTargetCount,
    }),
  });
}

export function POST(request: Request, context: RouteContext): Promise<Response> {
  return writeSchedule(request, context, "POST");
}

export function PUT(request: Request, context: RouteContext): Promise<Response> {
  return writeSchedule(request, context, "PUT");
}

export function DELETE(request: Request, context: RouteContext): Promise<Response> {
  return writeSchedule(request, context, "DELETE");
}
