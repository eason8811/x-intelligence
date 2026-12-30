import {
  createDatabase,
  failStaleClassifications,
  finishDurableCollectionRun,
  listXAccountsForUser,
  renewCollectionRunLease,
  updateCollectionClassificationProgress,
  type AccountClassificationMode,
  type DatabaseClient,
} from "@x-intelligence/db";
import {
  DEFAULT_JEV_MODEL,
  JevPostClassifier,
} from "@x-intelligence/classifier/jev-classifier";
import { classifyAccountBatch } from "./classify";

const classificationLeaseMs = 15 * 60 * 1000;

export interface DurableClassificationInput {
  runId: string;
  userId: string;
  accountId: string;
  mode: AccountClassificationMode;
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

export async function prepareClassificationRunStep(
  input: DurableClassificationInput,
): Promise<void> {
  "use step";
  await withDatabase(async (db) => {
    const account = (await listXAccountsForUser(db, input.userId))
      .find((candidate) => candidate.id === input.accountId && candidate.status === "CONNECTED");
    if (!account) throw new Error("ACCOUNT_NOT_FOUND");
    const leaseRenewed = await renewCollectionRunLease(
      db,
      input.accountId,
      input.runId,
      classificationLeaseMs,
    );
    if (!leaseRenewed) throw new Error("CLASSIFICATION_JOB_LEASE_LOST");
    await failStaleClassifications(db, 60 * 60 * 1000, input.accountId);
  });
}

export async function classifyOnePostStep(
  input: DurableClassificationInput,
): Promise<DurableClassificationProgress> {
  "use step";
  const apiKey = process.env.JEV_API_KEY?.trim();
  if (!apiKey) throw new Error("JEV_API_KEY_MISSING");
  const classifier = new JevPostClassifier(
    apiKey,
    process.env.JEV_MODEL?.trim() || DEFAULT_JEV_MODEL,
  );

  return withDatabase(async (db) => {
    const account = (await listXAccountsForUser(db, input.userId))
      .find((candidate) => candidate.id === input.accountId && candidate.status === "CONNECTED");
    if (!account) throw new Error("ACCOUNT_NOT_FOUND");
    const leaseRenewed = await renewCollectionRunLease(
      db,
      input.accountId,
      input.runId,
      classificationLeaseMs,
    );
    if (!leaseRenewed) throw new Error("CLASSIFICATION_JOB_LEASE_LOST");
    const result = await classifyAccountBatch(
      db,
      classifier,
      input.accountId,
      1,
      input.mode,
      undefined,
      undefined,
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
classifyOnePostStep.maxRetries = 0;

export async function saveClassificationProgressStep(
  input: DurableClassificationInput,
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

export async function finishClassificationRunStep(
  input: DurableClassificationInput,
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
