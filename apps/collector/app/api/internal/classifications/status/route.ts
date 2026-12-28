import {
  createDatabase,
  expireCollectionRunIfLeaseElapsed,
  getActiveClassificationRunForUser,
  getClassificationRunForUser,
  getXAccountClassificationCounts,
} from "@x-intelligence/db";
import { hasValidCollectorInternalToken } from "@/src/remote-browser/internal-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ClassificationStatusRequest {
  userId: string;
  accountId: string;
  jobId?: string;
}

function parseStatusRequest(value: unknown): ClassificationStatusRequest | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.userId !== "string" || record.userId.length < 1 || record.userId.length > 128 ||
    typeof record.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(record.accountId) ||
    (record.jobId !== undefined &&
      (typeof record.jobId !== "string" || !/^[0-9a-f-]{36}$/i.test(record.jobId)))
  ) return undefined;
  return {
    userId: record.userId,
    accountId: record.accountId,
    ...(typeof record.jobId === "string" ? { jobId: record.jobId } : {}),
  };
}

export async function POST(request: Request): Promise<Response> {
  if (!hasValidCollectorInternalToken(request)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return Response.json({ code: "SERVER_CONFIGURATION_MISSING" }, { status: 503 });
  }

  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  const input = parseStatusRequest(value);
  if (!input) return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });

  const connection = createDatabase(databaseUrl);
  try {
    let runId = input.jobId;
    if (!runId) {
      const activeRun = await getActiveClassificationRunForUser(
        connection.db,
        input.userId,
        input.accountId,
      );
      if (!activeRun) {
        return Response.json({ status: "IDLE" }, { headers: { "cache-control": "no-store" } });
      }
      runId = activeRun.id;
    }

    let run = await getClassificationRunForUser(
      connection.db,
      input.userId,
      input.accountId,
      runId,
    );
    if (!run) return Response.json({ code: "CLASSIFICATION_JOB_NOT_FOUND" }, { status: 404 });

    await expireCollectionRunIfLeaseElapsed(connection.db, runId);
    run = await getClassificationRunForUser(
      connection.db,
      input.userId,
      input.accountId,
      runId,
    );
    if (!run) return Response.json({ code: "CLASSIFICATION_JOB_NOT_FOUND" }, { status: 404 });

    const remainingCounts = await getXAccountClassificationCounts(connection.db, input.accountId);
    return Response.json({
      jobId: run.id,
      status: run.status,
      mode: run.mode === "FAILED" ? "failed" : "pending",
      claimed: run.claimed,
      processed: run.processed,
      classified: run.classified,
      failed: run.failed,
      failureReasons: run.failureReasons,
      remainingCounts,
      errorCode: run.errorMessage ?? run.errorCode,
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ code: "CLASSIFICATION_SERVICE_UNAVAILABLE" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}
