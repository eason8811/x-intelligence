import {
  createDatabase,
  saveCollectionScheduleForUser,
} from "@x-intelligence/db";
import { hasValidCollectorInternalToken } from "@/src/remote-browser/internal-auth";
import { getNextCollectionScheduleAt } from "@/src/scheduling/cron";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface ScheduleRequest {
  userId: string;
  accountId: string;
  enabled: boolean;
  cronExpression: string;
  timeZone: string;
  targetCount: number;
  classificationTargetCount: number;
}

function parseRequest(value: unknown): ScheduleRequest | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.userId !== "string" || record.userId.length < 1 || record.userId.length > 128 ||
    typeof record.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(record.accountId) ||
    typeof record.enabled !== "boolean" ||
    typeof record.cronExpression !== "string" || record.cronExpression.length > 128 ||
    typeof record.timeZone !== "string" || record.timeZone.length > 64 ||
    !Number.isInteger(record.targetCount) || Number(record.targetCount) < 1 || Number(record.targetCount) > 60 ||
    !Number.isInteger(record.classificationTargetCount) || Number(record.classificationTargetCount) < 0 || Number(record.classificationTargetCount) > 25
  ) return undefined;
  return {
    userId: record.userId,
    accountId: record.accountId,
    enabled: record.enabled,
    cronExpression: record.cronExpression,
    timeZone: record.timeZone,
    targetCount: Number(record.targetCount),
    classificationTargetCount: Number(record.classificationTargetCount),
  };
}

export async function PUT(request: Request): Promise<Response> {
  if (!hasValidCollectorInternalToken(request)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
  }

  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  const input = parseRequest(value);
  if (!input) return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });

  let nextRunAt: Date | null = null;
  if (input.enabled) {
    try {
      nextRunAt = getNextCollectionScheduleAt(
        input.cronExpression,
        input.timeZone,
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : "INVALID_CRON_EXPRESSION";
      return Response.json({
        code: ["SCHEDULE_INTERVAL_TOO_SHORT", "INVALID_TIME_ZONE"].includes(code)
          ? code
          : "INVALID_CRON_EXPRESSION",
      }, { status: 400 });
    }
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return Response.json({ code: "DATABASE_CONFIG_MISSING" }, { status: 503 });
  }
  const connection = createDatabase(databaseUrl);
  try {
    const schedule = await saveCollectionScheduleForUser(connection.db, {
      userId: input.userId,
      xAccountId: input.accountId,
      enabled: input.enabled,
      cronExpression: input.cronExpression.trim().replace(/\s+/g, " "),
      timeZone: input.timeZone,
      targetCount: input.targetCount,
      classificationTargetCount: input.classificationTargetCount,
      nextRunAt,
    });
    if (!schedule) return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
    return Response.json({ schedule }, {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ code: "COLLECTION_SCHEDULE_SAVE_FAILED" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}
