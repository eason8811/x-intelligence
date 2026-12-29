import { getCollectionScheduleForUser } from "@x-intelligence/db";
import { getCurrentSession } from "@/lib/auth-session";
import { getWebDatabase } from "@/lib/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ accountId: string }>;
}

function validAccountId(value: string): boolean {
  return value.length > 0 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

async function collectorSaveRequest(body: unknown): Promise<Response> {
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
    const upstream = await fetch(internalUrl, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${internalToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const payload: unknown = await upstream.json();
    const status = upstream.status === 400 || upstream.status === 404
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

export async function GET(_request: Request, context: RouteContext): Promise<Response> {
  const session = await getCurrentSession();
  if (!session) return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  const { accountId } = await context.params;
  if (!validAccountId(accountId)) {
    return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
  }
  const database = getWebDatabase();
  if (!database) return Response.json({ code: "DATABASE_CONFIG_MISSING" }, { status: 503 });
  try {
    const schedule = await getCollectionScheduleForUser(
      database.db,
      session.user.id,
      accountId,
    );
    return Response.json({ schedule }, {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ code: "COLLECTION_SCHEDULE_READ_FAILED" }, { status: 503 });
  }
}

export async function PUT(request: Request, context: RouteContext): Promise<Response> {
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
  return collectorSaveRequest({
    userId: session.user.id,
    accountId,
    enabled: record.enabled,
    cronExpression: record.cronExpression,
    timeZone: record.timeZone,
    targetCount: record.targetCount,
    classificationTargetCount: record.classificationTargetCount,
  });
}
