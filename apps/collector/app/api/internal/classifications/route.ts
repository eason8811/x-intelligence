import { start } from "workflow/api";
import {
  beginDurableClassificationRun,
  createDatabase,
  finishDurableCollectionRun,
  getUserClassificationUsage,
  listXAccountsForUser,
} from "@x-intelligence/db";
import { hasValidCollectorInternalToken } from "@/src/remote-browser/internal-auth";
import { runClassificationWorkflow } from "@/src/jobs/classification-workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const classificationLeaseMs = 15 * 60 * 1000;

interface StartClassificationRequest {
  userId: string;
  accountId: string;
  mode: "pending" | "failed";
}

function parseStartRequest(value: unknown): StartClassificationRequest | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.userId !== "string" || record.userId.length < 1 || record.userId.length > 128 ||
    typeof record.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(record.accountId) ||
    (record.mode !== "pending" && record.mode !== "failed")
  ) return undefined;
  return { userId: record.userId, accountId: record.accountId, mode: record.mode };
}

export async function POST(request: Request): Promise<Response> {
  if (!hasValidCollectorInternalToken(request)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return Response.json({ code: "SERVER_CONFIGURATION_MISSING" }, { status: 503 });
  }
  if (!process.env.JEV_API_KEY?.trim()) {
    return Response.json({ code: "JEV_API_KEY_MISSING" }, { status: 503 });
  }

  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  const input = parseStartRequest(value);
  if (!input) return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });

  const connection = createDatabase(databaseUrl);
  try {
    const account = (await listXAccountsForUser(connection.db, input.userId))
      .find((candidate) => candidate.id === input.accountId && candidate.status === "CONNECTED");
    if (!account) return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });

    const usage = await getUserClassificationUsage(connection.db, input.userId);
    if (
      usage.monthlyClassificationAttemptLimit !== null &&
      usage.monthClassificationRequestCount >= usage.monthlyClassificationAttemptLimit
    ) {
      return Response.json({ code: "MONTHLY_CLASSIFICATION_LIMIT_REACHED" }, { status: 429 });
    }

    const runId = await beginDurableClassificationRun(connection.db, {
      xAccountId: input.accountId,
      mode: input.mode,
      leaseDurationMs: classificationLeaseMs,
    });
    if (!runId) {
      return Response.json({ code: "CLASSIFICATION_ALREADY_RUNNING" }, { status: 409 });
    }

    try {
      await start(runClassificationWorkflow, [{ ...input, runId }]);
    } catch {
      await finishDurableCollectionRun(connection.db, {
        runId,
        status: "FAILED",
        errorCode: "CLASSIFICATION_WORKFLOW_START_FAILED",
      });
      return Response.json({ code: "CLASSIFICATION_SERVICE_UNAVAILABLE" }, { status: 503 });
    }

    return Response.json({
      jobId: runId,
      status: "RUNNING",
      mode: input.mode,
    }, { status: 202, headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ code: "CLASSIFICATION_SERVICE_UNAVAILABLE" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}
