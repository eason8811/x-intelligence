import {
  createDatabase,
  deleteCollectionScheduleForUser,
  listCollectionSchedulesForUser,
  saveCollectionScheduleForUser,
} from "@x-intelligence/db";
import { hasValidCollectorInternalToken } from "@/src/remote-browser/internal-auth";
import {
  getNextCollectionScheduleAt,
  getUpcomingCollectionScheduleAt,
} from "@/src/scheduling/cron";
import {
  getCollectionScheduleQuota,
  validateCollectionScheduleQuota,
} from "@/src/scheduling/quota";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface ScheduleRequest {
  userId: string;
  accountId: string;
  scheduleId?: string;
  enabled: boolean;
  cronExpression: string;
  timeZone: string;
  targetCount: number;
  classificationTargetCount: number;
}

function isScheduleId(value: unknown): value is string {
  return typeof value === "string" && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
}

function parseRequest(value: unknown, requireScheduleId: boolean): ScheduleRequest | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const scheduleId = record.scheduleId;
  const hasScheduleId = isScheduleId(scheduleId);
  if (
    typeof record.userId !== "string" || record.userId.length < 1 || record.userId.length > 128 ||
    typeof record.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(record.accountId) ||
    (requireScheduleId && !hasScheduleId) ||
    (record.scheduleId !== undefined && !hasScheduleId) ||
    typeof record.enabled !== "boolean" ||
    typeof record.cronExpression !== "string" || record.cronExpression.length > 128 ||
    typeof record.timeZone !== "string" || record.timeZone.length > 64 ||
    !Number.isInteger(record.targetCount) || Number(record.targetCount) < 1 || Number(record.targetCount) > 60 ||
    !Number.isInteger(record.classificationTargetCount) || Number(record.classificationTargetCount) < 0 || Number(record.classificationTargetCount) > 25
  ) return undefined;
  return {
    userId: record.userId,
    accountId: record.accountId,
    ...(hasScheduleId ? { scheduleId } : {}),
    enabled: record.enabled,
    cronExpression: record.cronExpression.trim().replace(/\s+/g, " "),
    timeZone: record.timeZone,
    targetCount: Number(record.targetCount),
    classificationTargetCount: Number(record.classificationTargetCount),
  };
}

function databaseConnection() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) return null;
  return createDatabase(databaseUrl);
}

function invalidScheduleError(error: unknown): Response {
  const code = error instanceof Error ? error.message : "INVALID_CRON_EXPRESSION";
  return Response.json({
    code: ["SCHEDULE_INTERVAL_TOO_SHORT", "INVALID_TIME_ZONE"].includes(code)
      ? code
      : "INVALID_CRON_EXPRESSION",
  }, { status: 400 });
}

export async function GET(request: Request): Promise<Response> {
  if (!hasValidCollectorInternalToken(request)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
  }
  const url = new URL(request.url);
  const userId = url.searchParams.get("userId") ?? "";
  const accountId = url.searchParams.get("accountId") ?? "";
  if (userId.length < 1 || userId.length > 128 || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }

  if (url.searchParams.get("preview") === "1") {
    const cronExpression = url.searchParams.get("cronExpression") ?? "";
    const timeZone = url.searchParams.get("timeZone") ?? "";
    try {
      const upcomingRuns = getUpcomingCollectionScheduleAt(cronExpression, timeZone)
        .map((date) => date.toISOString());
      return Response.json({ upcomingRuns }, {
        headers: { "cache-control": "no-store" },
      });
    } catch (error) {
      return invalidScheduleError(error);
    }
  }

  const connection = databaseConnection();
  if (!connection) return Response.json({ code: "DATABASE_CONFIG_MISSING" }, { status: 503 });
  try {
    const schedules = await listCollectionSchedulesForUser(connection.db, userId, accountId);
    if (!schedules) return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
    return Response.json({
      schedules,
      quota: getCollectionScheduleQuota(schedules),
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ code: "COLLECTION_SCHEDULE_READ_FAILED" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}

async function saveSchedule(request: Request, requireScheduleId: boolean): Promise<Response> {
  if (!hasValidCollectorInternalToken(request)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
  }
  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  const input = parseRequest(value, requireScheduleId);
  if (!input) return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });

  let nextRunAt: Date;
  try {
    nextRunAt = getNextCollectionScheduleAt(input.cronExpression, input.timeZone);
  } catch (error) {
    return invalidScheduleError(error);
  }

  const connection = databaseConnection();
  if (!connection) return Response.json({ code: "DATABASE_CONFIG_MISSING" }, { status: 503 });
  try {
    const schedule = await saveCollectionScheduleForUser(connection.db, {
      scheduleId: input.scheduleId,
      userId: input.userId,
      xAccountId: input.accountId,
      enabled: input.enabled,
      cronExpression: input.cronExpression,
      timeZone: input.timeZone,
      targetCount: input.targetCount,
      classificationTargetCount: input.classificationTargetCount,
      nextRunAt,
    }, validateCollectionScheduleQuota);
    if (!schedule) return Response.json({ code: "ACCOUNT_OR_SCHEDULE_NOT_FOUND" }, { status: 404 });

    const schedules = await listCollectionSchedulesForUser(connection.db, input.userId, input.accountId);
    if (!schedules) return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
    return Response.json({
      schedule,
      schedules,
      quota: getCollectionScheduleQuota(schedules),
    }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && [
      "SCHEDULE_SHARED_COLLECTION_LIMIT_EXCEEDED",
      "SCHEDULE_SHARED_CLASSIFICATION_LIMIT_EXCEEDED",
    ].includes(error.message)) {
      return Response.json({ code: error.message }, { status: 409 });
    }
    return Response.json({ code: "COLLECTION_SCHEDULE_SAVE_FAILED" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}

export function POST(request: Request): Promise<Response> {
  return saveSchedule(request, false);
}

export function PUT(request: Request): Promise<Response> {
  return saveSchedule(request, true);
}

export async function DELETE(request: Request): Promise<Response> {
  if (!hasValidCollectorInternalToken(request)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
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
  if (
    typeof record.userId !== "string" || record.userId.length < 1 || record.userId.length > 128 ||
    typeof record.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(record.accountId) ||
    !isScheduleId(record.scheduleId)
  ) return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });

  const connection = databaseConnection();
  if (!connection) return Response.json({ code: "DATABASE_CONFIG_MISSING" }, { status: 503 });
  try {
    const deleted = await deleteCollectionScheduleForUser(connection.db, {
      userId: record.userId,
      xAccountId: record.accountId,
      scheduleId: record.scheduleId,
    });
    if (!deleted) return Response.json({ code: "ACCOUNT_OR_SCHEDULE_NOT_FOUND" }, { status: 404 });
    const schedules = await listCollectionSchedulesForUser(connection.db, record.userId, record.accountId);
    if (!schedules) return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
    return Response.json({
      deleted: true,
      schedules,
      quota: getCollectionScheduleQuota(schedules),
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ code: "COLLECTION_SCHEDULE_DELETE_FAILED" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}
