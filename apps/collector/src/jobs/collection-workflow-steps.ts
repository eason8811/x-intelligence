import {
  completeFeedRun,
  createDatabase,
  finishDurableCollectionRun,
  getConnectedXAccountSessionForUser,
  renewCollectionRunLease,
  updateCollectionClassificationProgress,
  updateCollectionRunPhase,
  type DatabaseClient,
} from "@x-intelligence/db";
import {
  DEFAULT_JEV_MODEL,
  JevPostClassifier,
} from "@x-intelligence/classifier/jev-classifier";
import {
  AccountSessionError,
  credentialsFromAccountState,
  decryptAccountState,
} from "../auth/account-session";
import { classifyAccountBatch } from "./classify";
import { probeForYou } from "./probe";
import {
  identifyXViewer,
  TwitterMonitorForYouSource,
  XSourceError,
  XViewerIdentityError,
} from "@x-intelligence/x";

const collectionLeaseMs = 15 * 60 * 1000;

export interface DurableCollectionInput {
  runId: string;
  userId: string;
  accountId: string;
  classifyAfterCollection: boolean;
  targetCount?: number;
  classificationTargetCount?: number | null;
}

export interface CollectionStepResult {
  ok: boolean;
  collectedCount: number;
  errorCode?: string;
}

export interface DurableClassificationProgress {
  claimed: number;
  processed: number;
  succeeded: number;
  failed: number;
  failureReasons: Array<{ code: string; count: number }>;
  monthlyLimitReached: { limit: number; used: number } | null;
}

async function withDatabase<T>(work: (db: DatabaseClient) => Promise<T>): Promise<T> {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new Error("DATABASE_CONFIG_MISSING");
  const connection = createDatabase(connectionString);
  try {
    return await work(connection.db);
  } finally {
    await connection.pool.end();
  }
}

export async function collectAccountStep(
  input: DurableCollectionInput,
): Promise<CollectionStepResult> {
  "use step";

  try {
    const encryptionKey = process.env.X_AUTH_ENCRYPTION_KEY?.trim();
    if (!encryptionKey) return { ok: false, collectedCount: 0, errorCode: "SERVER_CONFIGURATION_MISSING" };
    const result = await withDatabase(async (db) => {
      const account = await getConnectedXAccountSessionForUser(
        db,
        input.userId,
        input.accountId,
      );
      if (!account) throw new Error("ACCOUNT_NOT_FOUND");
      if (
        !account.xUserId || account.encryptionVersion === null ||
        !account.nonce || !account.ciphertext || !account.authTag
      ) throw new Error("ACCOUNT_SESSION_INVALID");

      const state = decryptAccountState({
        encryptionVersion: account.encryptionVersion,
        nonce: account.nonce,
        ciphertext: account.ciphertext,
        authTag: account.authTag,
      }, encryptionKey, input.userId, account.xUserId);
      const credentials = credentialsFromAccountState(state);
      const identity = await identifyXViewer(credentials);
      if (identity.xUserId !== account.xUserId) throw new Error("ACCOUNT_IDENTITY_MISMATCH");

      const leaseRenewed = await renewCollectionRunLease(
        db,
        input.accountId,
        input.runId,
        collectionLeaseMs,
      );
      if (!leaseRenewed) throw new Error("COLLECTION_JOB_LEASE_LOST");

      const targetCount = input.targetCount ?? 20;
      const result = await probeForYou(
        new TwitterMonitorForYouSource(credentials),
        Math.min(targetCount, 20),
        Math.ceil(targetCount / 20),
        AbortSignal.timeout(120_000),
      );
      const observations = result.observations.slice(0, targetCount);
      const leaseStillOwned = await renewCollectionRunLease(
        db,
        input.accountId,
        input.runId,
        collectionLeaseMs,
      );
      if (!leaseStillOwned) throw new Error("COLLECTION_JOB_LEASE_LOST");
      await completeFeedRun(db, {
        runId: input.runId,
        observations,
        pagesFetched: result.pagesFetched,
        continueForClassification: input.classifyAfterCollection,
      });
      return { collectedCount: observations.length };
    });
    return { ok: true, collectedCount: result.collectedCount };
  } catch (error) {
    return {
      ok: false,
      collectedCount: 0,
      errorCode: collectionErrorCode(error),
    };
  }
}
collectAccountStep.maxRetries = 0;

export async function markCollectionClassifyingStep(
  input: DurableCollectionInput,
): Promise<void> {
  "use step";
  await withDatabase(async (db) => {
    const leaseRenewed = await renewCollectionRunLease(
      db,
      input.accountId,
      input.runId,
      collectionLeaseMs,
    );
    if (!leaseRenewed) throw new Error("COLLECTION_JOB_LEASE_LOST");
    await updateCollectionRunPhase(db, input.runId, "CLASSIFYING");
  });
}

export async function classifyAccountBatchStep(
  input: DurableCollectionInput,
  limit = 1,
): Promise<DurableClassificationProgress> {
  "use step";
  const apiKey = process.env.JEV_API_KEY?.trim();
  if (!apiKey) throw new Error("JEV_API_KEY_MISSING");
  const classifier = new JevPostClassifier(
    apiKey,
    process.env.JEV_MODEL?.trim() || DEFAULT_JEV_MODEL,
  );
  return withDatabase(async (db) => {
    const leaseRenewed = await renewCollectionRunLease(
      db,
      input.accountId,
      input.runId,
      collectionLeaseMs,
    );
    if (!leaseRenewed) throw new Error("COLLECTION_JOB_LEASE_LOST");
    const result = await classifyAccountBatch(
      db,
      classifier,
      input.accountId,
      limit,
      "pending",
      undefined,
      input.runId,
      input.userId,
    );
    return {
      claimed: result.claimed,
      processed: result.processed,
      succeeded: result.classified,
      failed: result.failed,
      failureReasons: result.failureReasons,
      monthlyLimitReached: result.monthlyLimitReached,
    };
  });
}
classifyAccountBatchStep.maxRetries = 0;

export async function saveClassificationProgressStep(
  input: DurableCollectionInput,
  progress: DurableClassificationProgress,
): Promise<void> {
  "use step";
  await withDatabase((db) => updateCollectionClassificationProgress(db, {
    runId: input.runId,
    claimed: progress.claimed,
    processed: progress.processed,
    succeeded: progress.succeeded,
    failed: progress.failed,
    failureReasons: progress.failureReasons,
  }));
}

export async function finishCollectionStep(
  input: DurableCollectionInput,
  result: {
    status: "SUCCESS" | "PARTIAL" | "FAILED";
    errorCode?: string | null;
    classificationErrorCode?: string | null;
  },
): Promise<void> {
  "use step";
  await withDatabase((db) => finishDurableCollectionRun(db, {
    runId: input.runId,
    status: result.status,
    errorCode: result.errorCode,
    classificationErrorCode: result.classificationErrorCode,
  }));
}

function collectionErrorCode(error: unknown): string {
  if (error instanceof AccountSessionError) return error.code;
  if (error instanceof XViewerIdentityError) return error.code;
  if (error instanceof XSourceError) return error.code;
  if (
    error instanceof Error &&
    [
      "ACCOUNT_NOT_FOUND",
      "ACCOUNT_SESSION_INVALID",
      "ACCOUNT_IDENTITY_MISMATCH",
      "COLLECTION_JOB_LEASE_LOST",
      "DATABASE_CONFIG_MISSING",
    ].includes(error.message)
  ) return error.message;
  return "COLLECTION_FAILED";
}
