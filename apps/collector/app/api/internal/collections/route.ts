import { start } from "workflow/api";
import {
  beginDurableCollectionRun,
  createDatabase,
  finishDurableCollectionRun,
  getConnectedXAccountSessionForUser,
} from "@x-intelligence/db";
import { validateAccountSessionEncryptionKey } from "@/src/auth/account-session";
import { hasValidCollectorInternalToken } from "@/src/remote-browser/internal-auth";
import {
  runCollectionWorkflow,
} from "@/src/jobs/collection-workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const collectionLeaseMs = 15 * 60 * 1000;

interface StartCollectionRequest {
  userId: string;
  accountId: string;
  targetCount: number;
  classifyAfterCollection: boolean;
  classificationTargetCount: number | null;
}

function parseStartRequest(value: unknown): StartCollectionRequest | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.userId !== "string" || record.userId.length < 1 || record.userId.length > 128 ||
    typeof record.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(record.accountId) ||
    (record.targetCount !== undefined && (!Number.isInteger(record.targetCount) || Number(record.targetCount) < 1 || Number(record.targetCount) > 60)) ||
    (record.classifyAfterCollection !== undefined && typeof record.classifyAfterCollection !== "boolean") ||
    (record.classificationTargetCount !== undefined && (!Number.isInteger(record.classificationTargetCount) || Number(record.classificationTargetCount) < 0 || Number(record.classificationTargetCount) > 25))
  ) return undefined;
  const classificationTargetCount = typeof record.classificationTargetCount === "number"
    ? record.classificationTargetCount
    : null;
  return {
    userId: record.userId,
    accountId: record.accountId,
    targetCount: typeof record.targetCount === "number" ? record.targetCount : 20,
    classifyAfterCollection: classificationTargetCount === null
      ? record.classifyAfterCollection === true
      : classificationTargetCount > 0,
    classificationTargetCount,
  };
}

export async function POST(request: Request): Promise<Response> {
  if (!hasValidCollectorInternalToken(request)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  const encryptionKey = process.env.X_AUTH_ENCRYPTION_KEY?.trim();
  if (!databaseUrl || !encryptionKey) {
    return Response.json({ code: "SERVER_CONFIGURATION_MISSING" }, { status: 503 });
  }
  try {
    validateAccountSessionEncryptionKey(encryptionKey);
  } catch {
    return Response.json({ code: "AUTH_ENCRYPTION_KEY_INVALID" }, { status: 503 });
  }

  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  const input = parseStartRequest(value);
  if (!input) return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  if (input.classifyAfterCollection && !process.env.JEV_API_KEY?.trim()) {
    return Response.json({ code: "JEV_API_KEY_MISSING" }, { status: 503 });
  }

  const connection = createDatabase(databaseUrl);
  try {
    const account = await getConnectedXAccountSessionForUser(
      connection.db,
      input.userId,
      input.accountId,
    );
    if (!account) return Response.json({ code: "ACCOUNT_NOT_FOUND" }, { status: 404 });
    if (
      !account.xUserId || account.encryptionVersion === null ||
      !account.nonce || !account.ciphertext || !account.authTag
    ) return Response.json({ code: "ACCOUNT_SESSION_INVALID" }, { status: 409 });

    const runId = await beginDurableCollectionRun(connection.db, {
      xAccountId: input.accountId,
      targetCount: input.targetCount,
      classifyAfterCollection: input.classifyAfterCollection,
      classificationTargetCount: input.classificationTargetCount,
      leaseDurationMs: collectionLeaseMs,
    });
    if (!runId) {
      return Response.json({ code: "COLLECTION_ALREADY_RUNNING" }, { status: 409 });
    }

    try {
      await start(runCollectionWorkflow, [{ ...input, runId }]);
    } catch {
      await finishDurableCollectionRun(connection.db, {
        runId,
        status: "FAILED",
        errorCode: "COLLECTION_WORKFLOW_START_FAILED",
      });
      return Response.json({ code: "COLLECTION_SERVICE_UNAVAILABLE" }, { status: 503 });
    }

    return Response.json({
      jobId: runId,
      status: "RUNNING",
      phase: "COLLECTING",
      classifyAfterCollection: input.classifyAfterCollection,
      targetCount: input.targetCount,
      classificationTargetCount: input.classificationTargetCount,
    }, { status: 202, headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ code: "COLLECTION_SERVICE_UNAVAILABLE" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}
