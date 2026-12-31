import { randomUUID } from "node:crypto";
import {
  and,
  arrayContains,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  isNotNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import type {
  ClassificationStatus,
  ClassificationTag,
  FeedObservation,
  PostClassification,
  Topic,
  XPost,
} from "@x-intelligence/shared";
import { TOPICS } from "@x-intelligence/shared";
import * as schema from "./schema";
export * from "./schema";
export { and, eq, gt, inArray, lt } from "drizzle-orm";
// Lazy connection: builds do not require credentials. Caller owns pool cleanup.
export function createDatabase(connectionString: string) {
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString });
  return { db: drizzle(pool, { schema }), pool };
}

type Database = ReturnType<typeof createDatabase>["db"];
export type DatabaseClient = Database;
type DatabaseInsertClient = Pick<Database, "insert">;

export async function claimAuthEmailOtpCooldown(
  db: DatabaseClient,
  emailHash: string,
  cooldownSeconds: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  if (!/^[a-f0-9]{64}$/.test(emailHash)) {
    throw new TypeError("emailHash must be a SHA-256 hex digest");
  }
  if (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 1 || cooldownSeconds > 3600) {
    throw new RangeError("cooldownSeconds must be an integer from 1 to 3600");
  }

  const cooldownDeadline = sql`now() + (${cooldownSeconds} * interval '1 second')`;
  const [claimed] = await db
    .insert(schema.authEmailOtpCooldown)
    .values({
      emailHash,
      nextAllowedAt: cooldownDeadline,
      updatedAt: sql`now()`,
    })
    .onConflictDoUpdate({
      target: schema.authEmailOtpCooldown.emailHash,
      set: {
        nextAllowedAt: cooldownDeadline,
        updatedAt: sql`now()`,
      },
      where: sql`${schema.authEmailOtpCooldown.nextAllowedAt} <= now()`,
    })
    .returning({ emailHash: schema.authEmailOtpCooldown.emailHash });

  if (claimed) return { allowed: true, retryAfterSeconds: 0 };

  const [activeCooldown] = await db
    .select({
      retryAfterSeconds: sql<number>`ceil(extract(epoch from ${schema.authEmailOtpCooldown.nextAllowedAt} - now()))`.mapWith(Number),
    })
    .from(schema.authEmailOtpCooldown)
    .where(eq(schema.authEmailOtpCooldown.emailHash, emailHash))
    .limit(1);

  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, activeCooldown?.retryAfterSeconds ?? cooldownSeconds),
  };
}

export class CollectionAlreadyRunningError extends Error {
  constructor() {
    super("COLLECTION_ALREADY_RUNNING");
    this.name = "CollectionAlreadyRunningError";
  }
}

export interface ClaimedClassification {
  post: XPost;
  attemptNumber: number;
}

export interface FeedQueryOptions {
  topic?: Topic;
  tag?: ClassificationTag;
  search?: string;
  period?: "day" | "week" | "month";
  limit?: number;
}

export async function listXAccountsForUser(
  db: DatabaseClient,
  userId: string,
) {
  return db
    .select({
      id: schema.xAccount.id,
      xUserId: schema.xAccount.xUserId,
      username: schema.xAccount.username,
      status: schema.xAccount.status,
      createdAt: schema.xAccount.createdAt,
      updatedAt: schema.xAccount.updatedAt,
    })
    .from(schema.xAccount)
    .where(eq(schema.xAccount.userId, userId))
    .orderBy(asc(schema.xAccount.createdAt));
}

export async function listXAccountIdsForUser(
  db: DatabaseClient,
  userId: string,
): Promise<string[]> {
  const accounts = await db
    .select({ id: schema.xAccount.id })
    .from(schema.xAccount)
    .where(eq(schema.xAccount.userId, userId));
  return accounts.map(({ id }) => id);
}

export async function getCollectionScheduleForUser(
  db: DatabaseClient,
  userId: string,
  xAccountId: string,
) {
  const schedules = await listCollectionSchedulesForUser(db, userId, xAccountId);
  return schedules?.[0] ?? null;
}

export async function listCollectionSchedulesForUser(
  db: DatabaseClient,
  userId: string,
  xAccountId: string,
) {
  const [account] = await db
    .select({ id: schema.xAccount.id })
    .from(schema.xAccount)
    .where(and(
      eq(schema.xAccount.id, xAccountId),
      eq(schema.xAccount.userId, userId),
      eq(schema.xAccount.status, "CONNECTED"),
    ))
    .limit(1);
  if (!account) return null;

  return db
    .select({
      id: schema.collectionSchedule.id,
      xAccountId: schema.collectionSchedule.xAccountId,
      enabled: schema.collectionSchedule.enabled,
      cronExpression: schema.collectionSchedule.cronExpression,
      timeZone: schema.collectionSchedule.timeZone,
      targetCount: schema.collectionSchedule.targetCount,
      classificationTargetCount: schema.collectionSchedule.classificationTargetCount,
      nextRunAt: schema.collectionSchedule.nextRunAt,
      lastRunAt: schema.collectionSchedule.lastRunAt,
    })
    .from(schema.collectionSchedule)
    .where(and(
      eq(schema.collectionSchedule.userId, userId),
      eq(schema.collectionSchedule.xAccountId, xAccountId),
    ))
    .orderBy(asc(schema.collectionSchedule.updatedAt), asc(schema.collectionSchedule.id));
}

export interface CollectionScheduleQuotaPlan {
  enabled: boolean;
  cronExpression: string;
  timeZone: string;
  targetCount: number;
  classificationTargetCount: number;
}

export type CollectionScheduleQuotaValidator = (
  plans: readonly CollectionScheduleQuotaPlan[],
) => void;

export async function saveCollectionScheduleForUser(
  db: DatabaseClient,
  input: {
    scheduleId?: string;
    userId: string;
    xAccountId: string;
    enabled: boolean;
    cronExpression: string;
    timeZone: string;
    targetCount: number;
    classificationTargetCount: number;
    nextRunAt: Date | null;
  },
  validateQuota?: CollectionScheduleQuotaValidator,
) {
  return db.transaction(async (tx) => {
    const [account] = await tx
      .select({ id: schema.xAccount.id })
      .from(schema.xAccount)
      .where(and(
        eq(schema.xAccount.id, input.xAccountId),
        eq(schema.xAccount.userId, input.userId),
        eq(schema.xAccount.status, "CONNECTED"),
      ))
      .for("update")
      .limit(1);
    if (!account) return null;

    const existingSchedules = await tx
      .select({
        id: schema.collectionSchedule.id,
        enabled: schema.collectionSchedule.enabled,
        cronExpression: schema.collectionSchedule.cronExpression,
        timeZone: schema.collectionSchedule.timeZone,
        targetCount: schema.collectionSchedule.targetCount,
        classificationTargetCount: schema.collectionSchedule.classificationTargetCount,
      })
      .from(schema.collectionSchedule)
      .where(and(
        eq(schema.collectionSchedule.userId, input.userId),
        eq(schema.collectionSchedule.xAccountId, input.xAccountId),
      ));
    const existing = input.scheduleId
      ? existingSchedules.find((schedule) => schedule.id === input.scheduleId)
      : undefined;
    if (input.scheduleId && !existing) return null;

    const candidate = {
      enabled: input.enabled,
      cronExpression: input.cronExpression,
      timeZone: input.timeZone,
      targetCount: input.targetCount,
      classificationTargetCount: input.classificationTargetCount,
    };
    const proposedSchedules = existing
      ? existingSchedules.map((schedule) => schedule.id === existing.id ? candidate : schedule)
      : [...existingSchedules, candidate];
    validateQuota?.(proposedSchedules);

    const now = new Date();
    const values = {
      xAccountId: input.xAccountId,
      userId: input.userId,
      enabled: input.enabled,
      cronExpression: input.cronExpression,
      timeZone: input.timeZone,
      targetCount: input.targetCount,
      classificationTargetCount: input.classificationTargetCount,
      nextRunAt: input.enabled ? input.nextRunAt : null,
      lastEvaluatedAt: null,
      updatedAt: now,
    };
    const returning = {
      id: schema.collectionSchedule.id,
      xAccountId: schema.collectionSchedule.xAccountId,
      enabled: schema.collectionSchedule.enabled,
      cronExpression: schema.collectionSchedule.cronExpression,
      timeZone: schema.collectionSchedule.timeZone,
      targetCount: schema.collectionSchedule.targetCount,
      classificationTargetCount: schema.collectionSchedule.classificationTargetCount,
      nextRunAt: schema.collectionSchedule.nextRunAt,
      lastRunAt: schema.collectionSchedule.lastRunAt,
    };
    const [schedule] = existing
      ? await tx
        .update(schema.collectionSchedule)
        .set(values)
        .where(and(
          eq(schema.collectionSchedule.id, existing.id),
          eq(schema.collectionSchedule.xAccountId, input.xAccountId),
          eq(schema.collectionSchedule.userId, input.userId),
        ))
        .returning(returning)
      : await tx
        .insert(schema.collectionSchedule)
        .values(values)
        .returning(returning);
    return schedule ?? null;
  });
}

export async function deleteCollectionScheduleForUser(
  db: DatabaseClient,
  input: { userId: string; xAccountId: string; scheduleId: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [account] = await tx
      .select({ id: schema.xAccount.id })
      .from(schema.xAccount)
      .where(and(
        eq(schema.xAccount.id, input.xAccountId),
        eq(schema.xAccount.userId, input.userId),
        eq(schema.xAccount.status, "CONNECTED"),
      ))
      .for("update")
      .limit(1);
    if (!account) return false;

    const [deleted] = await tx
      .delete(schema.collectionSchedule)
      .where(and(
        eq(schema.collectionSchedule.id, input.scheduleId),
        eq(schema.collectionSchedule.xAccountId, input.xAccountId),
        eq(schema.collectionSchedule.userId, input.userId),
      ))
      .returning({ id: schema.collectionSchedule.id });
    return Boolean(deleted);
  });
}

export async function listDueCollectionSchedules(
  db: DatabaseClient,
  limit = 50,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new RangeError("schedule limit must be an integer from 1 to 200");
  }
  return db
    .select({
      userId: schema.collectionSchedule.userId,
      scheduleId: schema.collectionSchedule.id,
      xAccountId: schema.collectionSchedule.xAccountId,
      cronExpression: schema.collectionSchedule.cronExpression,
      timeZone: schema.collectionSchedule.timeZone,
      targetCount: schema.collectionSchedule.targetCount,
      classificationTargetCount: schema.collectionSchedule.classificationTargetCount,
      nextRunAt: schema.collectionSchedule.nextRunAt,
      lastEvaluatedAt: schema.collectionSchedule.lastEvaluatedAt,
    })
    .from(schema.collectionSchedule)
    .innerJoin(
      schema.xAccount,
      and(
        eq(schema.xAccount.id, schema.collectionSchedule.xAccountId),
        eq(schema.xAccount.userId, schema.collectionSchedule.userId),
        eq(schema.xAccount.status, "CONNECTED"),
      ),
    )
    .where(and(
      eq(schema.collectionSchedule.enabled, true),
      sql`${schema.collectionSchedule.nextRunAt} <= now()`,
    ))
    .orderBy(
      sql`${schema.collectionSchedule.lastEvaluatedAt} ASC NULLS FIRST`,
      asc(schema.collectionSchedule.nextRunAt),
    )
    .limit(limit);
}

export async function deferDueCollectionSchedule(
  db: DatabaseClient,
  input: {
    userId: string;
    scheduleId: string;
    xAccountId: string;
    expectedNextRunAt: Date;
    cronExpression: string;
    timeZone: string;
    targetCount: number;
    classificationTargetCount: number;
    nextRunAt: Date;
  },
): Promise<boolean> {
  if (input.nextRunAt.getTime() <= Date.now()) {
    throw new RangeError("nextRunAt must be in the future");
  }
  const [schedule] = await db
    .update(schema.collectionSchedule)
    .set({
      nextRunAt: input.nextRunAt,
      lastEvaluatedAt: sql`now()`,
      updatedAt: sql`now()`,
    })
    .where(and(
      eq(schema.collectionSchedule.id, input.scheduleId),
      eq(schema.collectionSchedule.xAccountId, input.xAccountId),
      eq(schema.collectionSchedule.userId, input.userId),
      eq(schema.collectionSchedule.enabled, true),
      eq(schema.collectionSchedule.nextRunAt, input.expectedNextRunAt),
      eq(schema.collectionSchedule.cronExpression, input.cronExpression),
      eq(schema.collectionSchedule.timeZone, input.timeZone),
      eq(schema.collectionSchedule.targetCount, input.targetCount),
      eq(schema.collectionSchedule.classificationTargetCount, input.classificationTargetCount),
      sql`${schema.collectionSchedule.nextRunAt} <= now()`,
    ))
    .returning({ id: schema.collectionSchedule.id });
  return Boolean(schedule);
}

export async function getUserClassificationUsage(
  db: DatabaseClient,
  userId: string,
) {
  const utcMonthStart = sql`(date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
  const [[usage], [user]] = await Promise.all([
    db
    .select({
      classifiedPostCount: sql<number>`count(distinct ${schema.postClassificationAttempt.postId}) filter (where ${schema.postClassificationAttempt.status} = 'SUCCEEDED')`.mapWith(Number),
      classificationRequestCount: sql<number>`count(*)`.mapWith(Number),
      monthClassifiedPostCount: sql<number>`count(distinct ${schema.postClassificationAttempt.postId}) filter (where ${schema.postClassificationAttempt.status} = 'SUCCEEDED' and ${schema.postClassificationAttempt.completedAt} >= ${utcMonthStart})`.mapWith(Number),
      monthClassificationRequestCount: sql<number>`count(*) filter (where ${schema.postClassificationAttempt.startedAt} >= ${utcMonthStart})`.mapWith(Number),
    })
    .from(schema.postClassificationAttempt)
    .where(eq(schema.postClassificationAttempt.userId, userId)),
    db
      .select({
        monthlyClassificationAttemptLimit: schema.authUser.monthlyClassificationAttemptLimit,
      })
      .from(schema.authUser)
      .where(eq(schema.authUser.id, userId))
      .limit(1),
  ]);
  const monthlyClassificationAttemptLimit = user?.monthlyClassificationAttemptLimit ?? null;
  return {
    classifiedPostCount: usage?.classifiedPostCount ?? 0,
    classificationRequestCount: usage?.classificationRequestCount ?? 0,
    monthClassifiedPostCount: usage?.monthClassifiedPostCount ?? 0,
    monthClassificationRequestCount: usage?.monthClassificationRequestCount ?? 0,
    monthlyClassificationAttemptLimit,
    remainingMonthlyClassificationAttempts: monthlyClassificationAttemptLimit === null
      ? null
      : Math.max(0, monthlyClassificationAttemptLimit - (usage?.monthClassificationRequestCount ?? 0)),
  };
}

export interface ConnectedXAccountSession {
  id: string;
  userId: string;
  xUserId: string;
  username: string;
  status: "CONNECTED";
  encryptionVersion: number;
  nonce: string;
  ciphertext: string;
  authTag: string;
}

export async function upsertConnectedXAccount(
  db: DatabaseInsertClient,
  account: ConnectedXAccountSession,
): Promise<{ id: string } | undefined> {
  const [connected] = await db
    .insert(schema.xAccount)
    .values(account)
    .onConflictDoUpdate({
      target: schema.xAccount.xUserId,
      targetWhere: isNotNull(schema.xAccount.xUserId),
      setWhere: eq(schema.xAccount.userId, account.userId),
      set: {
        username: account.username,
        status: "CONNECTED",
        encryptionVersion: account.encryptionVersion,
        nonce: account.nonce,
        ciphertext: account.ciphertext,
        authTag: account.authTag,
        updatedAt: new Date(),
      },
    })
    .returning({ id: schema.xAccount.id });
  return connected;
}

export async function getConnectedXAccountSessionForUser(
  db: DatabaseClient,
  userId: string,
  accountId: string,
) {
  const [account] = await db
    .select({
      id: schema.xAccount.id,
      xUserId: schema.xAccount.xUserId,
      username: schema.xAccount.username,
      encryptionVersion: schema.xAccount.encryptionVersion,
      nonce: schema.xAccount.nonce,
      ciphertext: schema.xAccount.ciphertext,
      authTag: schema.xAccount.authTag,
    })
    .from(schema.xAccount)
    .where(
      and(
        eq(schema.xAccount.id, accountId),
        eq(schema.xAccount.userId, userId),
        eq(schema.xAccount.status, "CONNECTED"),
      ),
    )
    .limit(1);
  return account;
}

export async function listFeedRuns(
  db: DatabaseClient,
  xAccountIds: string[],
  limit = 50,
  includeClassificationRuns = false,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("limit must be an integer from 1 to 100");
  }
  if (xAccountIds.length === 0) return [];

  return db
    .select({
      id: schema.feedRun.id,
      startedAt: schema.feedRun.startedAt,
      finishedAt: schema.feedRun.finishedAt,
      status: schema.feedRun.status,
      kind: schema.feedRun.kind,
      classificationMode: schema.feedRun.classificationMode,
      targetCount: schema.feedRun.targetCount,
      collectedCount: schema.feedRun.collectedCount,
      scrollCount: schema.feedRun.scrollCount,
      classificationClaimed: schema.feedRun.classificationClaimed,
      classificationProcessed: schema.feedRun.classificationProcessed,
      classificationSucceeded: schema.feedRun.classificationSucceeded,
      classificationFailed: schema.feedRun.classificationFailed,
      classificationFailureReasons: schema.feedRun.classificationFailureReasons,
      classificationErrorCode: schema.feedRun.classificationErrorCode,
      errorMessage: schema.feedRun.errorMessage,
    })
    .from(schema.feedRun)
    .where(and(
      inArray(schema.feedRun.xAccountId, xAccountIds),
      includeClassificationRuns ? undefined : eq(schema.feedRun.kind, "COLLECTION"),
    ))
    .orderBy(desc(schema.feedRun.startedAt))
    .limit(limit);
}

export async function getDashboardStats(
  db: DatabaseClient,
  xAccountIds: string[],
) {
  if (xAccountIds.length === 0) {
    return {
      todayPostCount: 0,
      totalPostCount: 0,
      totalRunCount: 0,
      todayTopicDistribution: [],
      todayClassificationCounts: {
        PENDING: 0,
        PROCESSING: 0,
        CLASSIFIED: 0,
        FAILED: 0,
      },
      recentRuns: [],
    };
  }

  // Dashboard's daily figures use UTC boundaries, matching the database time policy.
  const utcDayStart = sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
  const utcDayEnd = sql`${utcDayStart} + interval '1 day'`;
  const todayObservedPosts = db
    .selectDistinct({ postId: schema.feedObservation.postId })
    .from(schema.feedObservation)
    .innerJoin(
      schema.feedRun,
      eq(schema.feedRun.id, schema.feedObservation.runId),
    )
    .where(
      and(
        inArray(schema.feedRun.xAccountId, xAccountIds),
        gte(schema.feedObservation.observedAt, utcDayStart),
        lt(schema.feedObservation.observedAt, utcDayEnd),
      ),
    )
    .as("today_observed_posts");
  const accountObservedPosts = db
    .selectDistinct({ postId: schema.feedObservation.postId })
    .from(schema.feedObservation)
    .innerJoin(
      schema.feedRun,
      eq(schema.feedRun.id, schema.feedObservation.runId),
    )
    .where(inArray(schema.feedRun.xAccountId, xAccountIds))
    .as("account_observed_posts");

  const [todayCountRows, topicRows, statusRows, totalPostRows, totalRunRows, recentRuns] =
    await Promise.all([
      db
        .select({ count: sql<number>`count(*)`.mapWith(Number) })
        .from(todayObservedPosts),
      db
        .select({
          topic: schema.postClassification.topic,
          count: sql<number>`count(*)`.mapWith(Number),
        })
        .from(todayObservedPosts)
        .innerJoin(
          schema.postClassification,
          eq(schema.postClassification.postId, todayObservedPosts.postId),
        )
        .where(isNotNull(schema.postClassification.topic))
        .groupBy(schema.postClassification.topic),
      db
        .select({
          status: schema.postClassification.status,
          count: sql<number>`count(*)`.mapWith(Number),
        })
        .from(todayObservedPosts)
        .leftJoin(
          schema.postClassification,
          eq(schema.postClassification.postId, todayObservedPosts.postId),
        )
        .groupBy(schema.postClassification.status),
      db
        .select({ count: sql<number>`count(*)`.mapWith(Number) })
        .from(accountObservedPosts),
      db
        .select({ count: sql<number>`count(*)`.mapWith(Number) })
        .from(schema.feedRun)
        .where(and(
          inArray(schema.feedRun.xAccountId, xAccountIds),
          eq(schema.feedRun.kind, "COLLECTION"),
        )),
      listFeedRuns(db, xAccountIds, 5),
    ]);

  const topicCounts = new Map(
    topicRows.flatMap((row) =>
      row.topic ? [[row.topic, row.count] as const] : [],
    ),
  );
  const classificationCounts: Record<ClassificationStatus, number> = {
    PENDING: 0,
    PROCESSING: 0,
    CLASSIFIED: 0,
    FAILED: 0,
  };
  for (const row of statusRows) {
    classificationCounts[row.status ?? "PENDING"] += row.count;
  }

  return {
    todayPostCount: todayCountRows[0]?.count ?? 0,
    totalPostCount: totalPostRows[0]?.count ?? 0,
    totalRunCount: totalRunRows[0]?.count ?? 0,
    todayTopicDistribution: TOPICS.map((topic) => ({
      topic,
      count: topicCounts.get(topic) ?? 0,
    }))
      .filter(({ count }) => count > 0)
      .sort((left, right) => right.count - left.count),
    todayClassificationCounts: classificationCounts,
    recentRuns,
  };
}

export async function listFeedPosts(
  db: DatabaseClient,
  xAccountIds: string[],
  options: FeedQueryOptions = {},
) {
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError("limit must be an integer from 1 to 100");
  }
  if (xAccountIds.length === 0) return [];

  const filters: SQL[] = [];
  if (options.topic) {
    filters.push(eq(schema.postClassification.topic, options.topic));
  }
  if (options.tag) {
    filters.push(
      arrayContains(schema.postClassification.tags, [options.tag]),
    );
  }
  if (options.period === "day") {
    filters.push(
      sql`${schema.xPost.publishedAt} >= now() - interval '1 day'`,
    );
  } else if (options.period === "week") {
    filters.push(
      sql`${schema.xPost.publishedAt} >= now() - interval '7 days'`,
    );
  } else if (options.period === "month") {
    filters.push(
      sql`${schema.xPost.publishedAt} >= now() - interval '30 days'`,
    );
  }
  const search = options.search?.trim().slice(0, 120);
  if (search) {
    const pattern = `%${search}%`;
    const searchFilter = or(
      ilike(schema.xPost.text, pattern),
      ilike(schema.xPost.authorName, pattern),
      ilike(schema.xPost.username, pattern),
    );
    if (searchFilter) filters.push(searchFilter);
  }

  const latestObservation = db
    .select({
      postId: schema.feedObservation.postId,
      observedAt: sql<Date>`max(${schema.feedObservation.observedAt})`.as(
        "observed_at",
      ),
    })
    .from(schema.feedObservation)
    .innerJoin(
      schema.feedRun,
      eq(schema.feedRun.id, schema.feedObservation.runId),
    )
    .where(inArray(schema.feedRun.xAccountId, xAccountIds))
    .groupBy(schema.feedObservation.postId)
    .as("latest_observation");

  return db
    .select({
      id: schema.xPost.id,
      url: schema.xPost.url,
      text: schema.xPost.text,
      lang: schema.xPost.lang,
      username: schema.xPost.username,
      authorName: schema.xPost.authorName,
      publishedAt: schema.xPost.publishedAt,
      images: schema.xPost.mediaJson,
      quotedText: schema.xPost.quotedText,
      topic: schema.postClassification.topic,
      tags: schema.postClassification.tags,
      relevanceScore: schema.postClassification.relevanceScore,
      classificationStatus: schema.postClassification.status,
      latestObservedAt: latestObservation.observedAt,
    })
    .from(schema.xPost)
    .leftJoin(
      schema.postClassification,
      eq(schema.postClassification.postId, schema.xPost.id),
    )
    .innerJoin(
      latestObservation,
      eq(latestObservation.postId, schema.xPost.id),
    )
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(
      sql`${latestObservation.observedAt} DESC NULLS LAST`,
      sql`${schema.xPost.publishedAt} DESC NULLS LAST`,
      desc(schema.xPost.createdAt),
    )
    .limit(limit);
}

export async function beginFeedRun(
  db: DatabaseClient,
  targetCount: number,
  xAccountId = "x-primary",
): Promise<string> {
  if (!Number.isInteger(targetCount) || targetCount < 1) {
    throw new RangeError("targetCount must be a positive integer");
  }
  const [run] = await db
    .insert(schema.feedRun)
    .values({ targetCount, xAccountId })
    .returning({ id: schema.feedRun.id });
  if (!run) throw new Error("FEED_RUN_CREATE_FAILED");
  return run.id;
}

export async function beginDurableCollectionRun(
  db: DatabaseClient,
  input: {
    xAccountId: string;
    targetCount: number;
    classifyAfterCollection: boolean;
    classificationTargetCount?: number | null;
    leaseDurationMs: number;
    scheduled?: {
      userId: string;
      scheduleId: string;
      expectedNextRunAt: Date;
      cronExpression: string;
      timeZone: string;
      targetCount: number;
      classificationTargetCount: number;
      nextRunAt: Date;
    };
  },
): Promise<string | null> {
  if (!Number.isInteger(input.targetCount) || input.targetCount < 1 || input.targetCount > 60) {
    throw new RangeError("targetCount must be an integer from 1 to 60");
  }
  if (
    input.classificationTargetCount !== undefined &&
    input.classificationTargetCount !== null &&
    (!Number.isInteger(input.classificationTargetCount) ||
      input.classificationTargetCount < 0 ||
      input.classificationTargetCount > 25)
  ) {
    throw new RangeError("classificationTargetCount must be an integer from 0 to 25");
  }
  return beginDurableAccountRun(db, {
    xAccountId: input.xAccountId,
    targetCount: input.targetCount,
    leaseDurationMs: input.leaseDurationMs,
    kind: "COLLECTION",
    classifyAfterCollection: input.classifyAfterCollection,
    classificationTargetCount: input.classificationTargetCount,
    scheduled: input.scheduled,
  });
}

export async function beginDurableClassificationRun(
  db: DatabaseClient,
  input: {
    xAccountId: string;
    mode: AccountClassificationMode;
    leaseDurationMs: number;
  },
): Promise<string | null> {
  return beginDurableAccountRun(db, {
    xAccountId: input.xAccountId,
    targetCount: 20,
    leaseDurationMs: input.leaseDurationMs,
    kind: "CLASSIFICATION",
    classificationMode: input.mode === "pending" ? "PENDING" : "FAILED",
    phase: "CLASSIFYING",
  });
}

async function beginDurableAccountRun(
  db: DatabaseClient,
  input: {
    xAccountId: string;
    targetCount: number;
    leaseDurationMs: number;
    kind: "COLLECTION" | "CLASSIFICATION";
    classifyAfterCollection?: boolean;
    classificationTargetCount?: number | null;
    classificationMode?: "PENDING" | "FAILED";
    phase?: "COLLECTING" | "CLASSIFYING";
    scheduled?: {
      userId: string;
      scheduleId: string;
      expectedNextRunAt: Date;
      cronExpression: string;
      timeZone: string;
      targetCount: number;
      classificationTargetCount: number;
      nextRunAt: Date;
    };
  },
): Promise<string | null> {
  if (!Number.isInteger(input.targetCount) || input.targetCount < 1) {
    throw new RangeError("targetCount must be a positive integer");
  }
  if (!Number.isInteger(input.leaseDurationMs) || input.leaseDurationMs < 1) {
    throw new RangeError("leaseDurationMs must be a positive integer");
  }

  const runId = randomUUID();
  const now = new Date();
  try {
    await db.transaction(async (tx) => {
      if (input.scheduled) {
        const [claimedSchedule] = await tx
          .update(schema.collectionSchedule)
          .set({
            nextRunAt: input.scheduled.nextRunAt,
            lastRunAt: sql`now()`,
            lastEvaluatedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(and(
            eq(schema.collectionSchedule.id, input.scheduled.scheduleId),
            eq(schema.collectionSchedule.xAccountId, input.xAccountId),
            eq(schema.collectionSchedule.userId, input.scheduled.userId),
            eq(schema.collectionSchedule.enabled, true),
            eq(schema.collectionSchedule.nextRunAt, input.scheduled.expectedNextRunAt),
            eq(schema.collectionSchedule.cronExpression, input.scheduled.cronExpression),
            eq(schema.collectionSchedule.timeZone, input.scheduled.timeZone),
            eq(schema.collectionSchedule.targetCount, input.scheduled.targetCount),
            eq(schema.collectionSchedule.classificationTargetCount, input.scheduled.classificationTargetCount),
            sql`${schema.collectionSchedule.nextRunAt} <= ${now}`,
          ))
          .returning({ id: schema.collectionSchedule.id });
        if (!claimedSchedule) throw new ScheduledCollectionSkippedError();

        const [rateGate] = await tx
          .update(schema.authUser)
          .set({ lastScheduledCollectionStartedAt: sql`now()` })
          .where(and(
            eq(schema.authUser.id, input.scheduled.userId),
            or(
              isNull(schema.authUser.lastScheduledCollectionStartedAt),
              sql`${schema.authUser.lastScheduledCollectionStartedAt} <= now() - interval '15 minutes'`,
            ),
          ))
          .returning({ id: schema.authUser.id });
        if (!rateGate) throw new ScheduledCollectionSkippedError();
      }

      const expiredLocks = await tx
        .delete(schema.collectionAccountLock)
        .where(and(
          eq(schema.collectionAccountLock.xAccountId, input.xAccountId),
          sql`${schema.collectionAccountLock.leaseExpiresAt} <= ${now}`,
        ))
        .returning({ feedRunId: schema.collectionAccountLock.feedRunId });

      for (const expiredLock of expiredLocks) {
        await tx
          .update(schema.feedRun)
          .set({
            status: "FAILED",
            phase: "COMPLETED",
            finishedAt: now,
            errorMessage: sql`CASE
              WHEN ${schema.feedRun.kind} = 'CLASSIFICATION'
                THEN 'CLASSIFICATION_JOB_LEASE_EXPIRED'
              ELSE 'COLLECTION_JOB_LEASE_EXPIRED'
            END`,
          })
          .where(and(
            eq(schema.feedRun.id, expiredLock.feedRunId),
            eq(schema.feedRun.status, "RUNNING"),
          ));
      }

      await tx.insert(schema.feedRun).values({
        id: runId,
        xAccountId: input.xAccountId,
        targetCount: input.targetCount,
        kind: input.kind,
        phase: input.phase ?? "COLLECTING",
        classifyAfterCollection: input.classifyAfterCollection ?? false,
        classificationTargetCount: input.classificationTargetCount ?? null,
        classificationMode: input.classificationMode ?? null,
      });

      const [lock] = await tx
        .insert(schema.collectionAccountLock)
        .values({
          xAccountId: input.xAccountId,
          feedRunId: runId,
          leaseExpiresAt: new Date(now.getTime() + input.leaseDurationMs),
          updatedAt: now,
        })
        .onConflictDoNothing({ target: schema.collectionAccountLock.xAccountId })
        .returning({ feedRunId: schema.collectionAccountLock.feedRunId });

      if (!lock) throw new CollectionAlreadyRunningError();
    });
    return runId;
  } catch (error) {
    if (
      error instanceof CollectionAlreadyRunningError ||
      error instanceof ScheduledCollectionSkippedError
    ) return null;
    throw error;
  }
}

class ScheduledCollectionSkippedError extends Error {
  constructor() {
    super("SCHEDULED_COLLECTION_SKIPPED");
    this.name = "ScheduledCollectionSkippedError";
  }
}

export async function renewCollectionRunLease(
  db: DatabaseClient,
  xAccountId: string,
  runId: string,
  leaseDurationMs: number,
): Promise<boolean> {
  if (!Number.isInteger(leaseDurationMs) || leaseDurationMs < 1) {
    throw new RangeError("leaseDurationMs must be a positive integer");
  }
  const now = new Date();
  const [lock] = await db
    .update(schema.collectionAccountLock)
    .set({
      leaseExpiresAt: new Date(now.getTime() + leaseDurationMs),
      updatedAt: now,
    })
    .where(and(
      eq(schema.collectionAccountLock.xAccountId, xAccountId),
      eq(schema.collectionAccountLock.feedRunId, runId),
      sql`${schema.collectionAccountLock.leaseExpiresAt} > ${now}`,
    ))
    .returning({ feedRunId: schema.collectionAccountLock.feedRunId });
  return Boolean(lock);
}

export async function updateCollectionRunPhase(
  db: DatabaseClient,
  runId: string,
  phase: "COLLECTING" | "CLASSIFYING",
): Promise<void> {
  await db
    .update(schema.feedRun)
    .set({ phase })
    .where(and(
      eq(schema.feedRun.id, runId),
      eq(schema.feedRun.status, "RUNNING"),
    ));
}

export async function updateCollectionClassificationProgress(
  db: DatabaseClient,
  input: {
    runId: string;
    claimed: number;
    processed: number;
    succeeded: number;
    failed: number;
    failureReasons: Array<{ code: string; count: number }>;
  },
): Promise<void> {
  await db
    .update(schema.feedRun)
    .set({
      classificationClaimed: input.claimed,
      classificationProcessed: input.processed,
      classificationSucceeded: input.succeeded,
      classificationFailed: input.failed,
      classificationFailureReasons: input.failureReasons,
    })
    .where(and(
      eq(schema.feedRun.id, input.runId),
      eq(schema.feedRun.status, "RUNNING"),
    ));
}

export async function finishDurableCollectionRun(
  db: DatabaseClient,
  input: {
    runId: string;
    status: "SUCCESS" | "PARTIAL" | "FAILED";
    errorCode?: string | null;
    classificationErrorCode?: string | null;
  },
): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    const [lock] = await tx
      .delete(schema.collectionAccountLock)
      .where(eq(schema.collectionAccountLock.feedRunId, input.runId))
      .returning({ feedRunId: schema.collectionAccountLock.feedRunId });
    if (!lock) return;
    await tx
      .update(schema.feedRun)
      .set({
        status: input.status,
        phase: "COMPLETED",
        finishedAt: now,
        errorMessage: input.errorCode ?? null,
        classificationErrorCode: input.classificationErrorCode ?? null,
      })
      .where(eq(schema.feedRun.id, input.runId));
  });
}

export async function getCollectionRunForUser(
  db: DatabaseClient,
  userId: string,
  xAccountId: string,
  runId: string,
) {
  const [run] = await db
    .select({
      id: schema.feedRun.id,
      status: schema.feedRun.status,
      phase: schema.feedRun.phase,
      classifyAfterCollection: schema.feedRun.classifyAfterCollection,
      collectedCount: schema.feedRun.collectedCount,
      classificationClaimed: schema.feedRun.classificationClaimed,
      classificationProcessed: schema.feedRun.classificationProcessed,
      classificationSucceeded: schema.feedRun.classificationSucceeded,
      classificationFailed: schema.feedRun.classificationFailed,
      classificationFailureReasons: schema.feedRun.classificationFailureReasons,
      classificationErrorCode: schema.feedRun.classificationErrorCode,
      errorMessage: schema.feedRun.errorMessage,
    })
    .from(schema.feedRun)
    .innerJoin(schema.xAccount, eq(schema.xAccount.id, schema.feedRun.xAccountId))
    .where(and(
      eq(schema.feedRun.id, runId),
      eq(schema.feedRun.kind, "COLLECTION"),
      eq(schema.feedRun.xAccountId, xAccountId),
      eq(schema.xAccount.userId, userId),
    ))
    .limit(1);
  return run;
}

export async function getActiveCollectionRunForUser(
  db: DatabaseClient,
  userId: string,
  xAccountId: string,
) {
  const [run] = await db
    .select({ id: schema.feedRun.id })
    .from(schema.feedRun)
    .innerJoin(schema.xAccount, eq(schema.xAccount.id, schema.feedRun.xAccountId))
    .innerJoin(
      schema.collectionAccountLock,
      eq(schema.collectionAccountLock.feedRunId, schema.feedRun.id),
    )
    .where(and(
      eq(schema.feedRun.xAccountId, xAccountId),
      eq(schema.feedRun.kind, "COLLECTION"),
      eq(schema.feedRun.status, "RUNNING"),
      eq(schema.xAccount.userId, userId),
    ))
    .limit(1);
  return run;
}

export async function getClassificationRunForUser(
  db: DatabaseClient,
  userId: string,
  xAccountId: string,
  runId: string,
) {
  const [run] = await db
    .select({
      id: schema.feedRun.id,
      status: schema.feedRun.status,
      mode: schema.feedRun.classificationMode,
      claimed: schema.feedRun.classificationClaimed,
      processed: schema.feedRun.classificationProcessed,
      classified: schema.feedRun.classificationSucceeded,
      failed: schema.feedRun.classificationFailed,
      failureReasons: schema.feedRun.classificationFailureReasons,
      errorCode: schema.feedRun.classificationErrorCode,
      errorMessage: schema.feedRun.errorMessage,
    })
    .from(schema.feedRun)
    .innerJoin(schema.xAccount, eq(schema.xAccount.id, schema.feedRun.xAccountId))
    .where(and(
      eq(schema.feedRun.id, runId),
      eq(schema.feedRun.kind, "CLASSIFICATION"),
      eq(schema.feedRun.xAccountId, xAccountId),
      eq(schema.xAccount.userId, userId),
    ))
    .limit(1);
  return run;
}

export async function getActiveClassificationRunForUser(
  db: DatabaseClient,
  userId: string,
  xAccountId: string,
) {
  const [run] = await db
    .select({ id: schema.feedRun.id })
    .from(schema.feedRun)
    .innerJoin(schema.xAccount, eq(schema.xAccount.id, schema.feedRun.xAccountId))
    .innerJoin(
      schema.collectionAccountLock,
      eq(schema.collectionAccountLock.feedRunId, schema.feedRun.id),
    )
    .where(and(
      eq(schema.feedRun.xAccountId, xAccountId),
      eq(schema.feedRun.kind, "CLASSIFICATION"),
      eq(schema.feedRun.status, "RUNNING"),
      eq(schema.xAccount.userId, userId),
    ))
    .limit(1);
  return run;
}

export async function completeFeedRun(
  db: DatabaseClient,
  input: {
    runId: string;
    observations: FeedObservation[];
    pagesFetched: number;
    continueForClassification?: boolean;
  },
): Promise<void> {
  if (!Number.isInteger(input.pagesFetched) || input.pagesFetched < 0) {
    throw new RangeError("pagesFetched must be a non-negative integer");
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    if (input.observations.length > 0) {
      const posts = input.observations.map(({ post }) => ({
        id: post.id,
        authorId: post.authorId ?? null,
        username: post.username,
        authorName: post.authorName,
        text: post.text,
        lang: post.lang,
        publishedAt: parsePostDate(post.publishedAt),
        url: post.url,
        quotedPostId: post.quotedPostId ?? null,
        quotedText: post.quotedText,
        mediaJson: post.images,
      }));

      await tx
        .insert(schema.xPost)
        .values(posts)
        .onConflictDoUpdate({
          target: schema.xPost.id,
          set: {
            authorId: sql`excluded.author_id`,
            username: sql`excluded.username`,
            authorName: sql`excluded.author_name`,
            text: sql`excluded.text`,
            lang: sql`excluded.lang`,
            publishedAt: sql`excluded.published_at`,
            url: sql`excluded.url`,
            quotedPostId: sql`excluded.quoted_post_id`,
            quotedText: sql`excluded.quoted_text`,
            mediaJson: sql`excluded.media_json`,
            updatedAt: now,
          },
        });

      await tx
        .insert(schema.postClassification)
        .values(input.observations.map(({ post }) => ({ postId: post.id })))
        .onConflictDoNothing({ target: schema.postClassification.postId });

      await tx.insert(schema.feedObservation).values(
        input.observations.map((observation) => ({
          runId: input.runId,
          postId: observation.post.id,
          position: observation.position,
          observedAt: observation.observedAt,
        })),
      );
    }

    await tx
      .update(schema.feedRun)
      .set({
        status: input.continueForClassification ? "RUNNING" : "SUCCESS",
        phase: input.continueForClassification ? "CLASSIFYING" : "COMPLETED",
        finishedAt: input.continueForClassification ? null : now,
        collectedCount: input.observations.length,
        scrollCount: Math.max(input.pagesFetched - 1, 0),
        errorMessage: null,
      })
      .where(eq(schema.feedRun.id, input.runId));
  });
}

export async function expireCollectionRunIfLeaseElapsed(
  db: DatabaseClient,
  runId: string,
): Promise<boolean> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [expiredLock] = await tx
      .delete(schema.collectionAccountLock)
      .where(and(
        eq(schema.collectionAccountLock.feedRunId, runId),
        sql`${schema.collectionAccountLock.leaseExpiresAt} <= ${now}`,
      ))
      .returning({ feedRunId: schema.collectionAccountLock.feedRunId });
    if (!expiredLock) return false;
    await tx
      .update(schema.feedRun)
      .set({
        status: "FAILED",
        phase: "COMPLETED",
        finishedAt: now,
        errorMessage: sql`CASE
          WHEN ${schema.feedRun.kind} = 'CLASSIFICATION'
            THEN 'CLASSIFICATION_JOB_LEASE_EXPIRED'
          ELSE 'COLLECTION_JOB_LEASE_EXPIRED'
        END`,
      })
      .where(and(
        eq(schema.feedRun.id, runId),
        eq(schema.feedRun.status, "RUNNING"),
      ));
    return true;
  });
}

export async function failFeedRun(
  db: DatabaseClient,
  runId: string,
  errorCode: string,
): Promise<void> {
  await db
    .update(schema.feedRun)
    .set({
      status: "FAILED",
      phase: "COMPLETED",
      finishedAt: new Date(),
      errorMessage: errorCode.slice(0, 120),
    })
    .where(eq(schema.feedRun.id, runId));
}

export type AccountClassificationMode = "pending" | "failed";

export interface XAccountClassificationCounts {
  PENDING: number;
  PROCESSING: number;
  CLASSIFIED: number;
  FAILED: number;
}

export async function getXAccountClassificationCounts(
  db: DatabaseClient,
  xAccountId: string,
): Promise<XAccountClassificationCounts> {
  const rows = await db
    .select({
      status: schema.postClassification.status,
      count: sql<number>`count(distinct ${schema.postClassification.postId})`.mapWith(Number),
    })
    .from(schema.postClassification)
    .innerJoin(
      schema.feedObservation,
      eq(schema.feedObservation.postId, schema.postClassification.postId),
    )
    .innerJoin(
      schema.feedRun,
      eq(schema.feedRun.id, schema.feedObservation.runId),
    )
    .where(eq(schema.feedRun.xAccountId, xAccountId))
    .groupBy(schema.postClassification.status);

  const counts: XAccountClassificationCounts = {
    PENDING: 0,
    PROCESSING: 0,
    CLASSIFIED: 0,
    FAILED: 0,
  };
  for (const row of rows) counts[row.status] = row.count;
  return counts;
}

export async function claimAccountClassifications(
  db: DatabaseClient,
  xAccountId: string,
  limit: number,
  mode: AccountClassificationMode,
  feedRunId?: string,
): Promise<ClaimedClassification[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new RangeError("classification limit must be 1..20");
  }
  if (!xAccountId.trim()) throw new RangeError("xAccountId is required");
  if (feedRunId !== undefined && !feedRunId.trim()) {
    throw new RangeError("feedRunId must not be empty");
  }

  const eligibleStatus = mode === "failed" ? "FAILED" : "PENDING";
  return db.transaction(async (tx) => {
    const accountObservation = sql`EXISTS (
      SELECT 1
      FROM ${schema.feedObservation}
      INNER JOIN ${schema.feedRun}
        ON ${schema.feedRun.id} = ${schema.feedObservation.runId}
      WHERE ${schema.feedObservation.postId} = ${schema.postClassification.postId}
        AND ${schema.feedRun.xAccountId} = ${xAccountId}
    )`;
    const runObservation = feedRunId === undefined
      ? undefined
      : sql`EXISTS (
        SELECT 1
        FROM ${schema.feedObservation}
        INNER JOIN ${schema.feedRun}
          ON ${schema.feedRun.id} = ${schema.feedObservation.runId}
        WHERE ${schema.feedObservation.postId} = ${schema.postClassification.postId}
          AND ${schema.feedObservation.runId} = ${feedRunId}
          AND ${schema.feedRun.xAccountId} = ${xAccountId}
      )`;
    const candidates = await tx
      .select({ postId: schema.postClassification.postId })
      .from(schema.postClassification)
      .where(and(
        eq(schema.postClassification.status, eligibleStatus),
        accountObservation,
        runObservation,
      ))
      .orderBy(
        sql`(
          SELECT MAX(${schema.feedObservation.observedAt})
          FROM ${schema.feedObservation}
          INNER JOIN ${schema.feedRun}
            ON ${schema.feedRun.id} = ${schema.feedObservation.runId}
          WHERE ${schema.feedObservation.postId} = ${schema.postClassification.postId}
            AND ${schema.feedRun.xAccountId} = ${xAccountId}
        ) DESC`,
        desc(schema.postClassification.createdAt),
        asc(schema.postClassification.postId),
      )
      .limit(limit);
    const candidateIds = candidates.map(({ postId }) => postId);
    if (candidateIds.length === 0) return [];

    const claimed = await tx
      .update(schema.postClassification)
      .set({
        status: "PROCESSING",
        retryCount: sql`${schema.postClassification.retryCount} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(schema.postClassification.postId, candidateIds),
          eq(schema.postClassification.status, eligibleStatus),
        ),
      )
      .returning({
        postId: schema.postClassification.postId,
        attemptNumber: schema.postClassification.retryCount,
      });
    const claimedIds = claimed.map(({ postId }) => postId);
    if (claimedIds.length === 0) return [];

    const attemptNumbers = new Map(
      claimed.map(({ postId, attemptNumber }) => [postId, attemptNumber]),
    );
    const rows = await tx
      .select()
      .from(schema.xPost)
      .where(inArray(schema.xPost.id, claimedIds));
    const positions = new Map(
      candidateIds.map((postId, index) => [postId, index]),
    );
    return rows
      .sort(
        (left, right) =>
          (positions.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
          (positions.get(right.id) ?? Number.MAX_SAFE_INTEGER),
      )
      .map((row) => {
        const attemptNumber = attemptNumbers.get(row.id);
        if (attemptNumber === undefined) {
          throw new Error("CLASSIFICATION_ATTEMPT_NUMBER_MISSING");
        }
        return { post: toXPost(row), attemptNumber };
      });
  });
}

export async function releaseUnstartedClassificationClaims(
  db: DatabaseClient,
  input: {
    claims: Array<{ postId: string; attemptNumber: number }>;
    mode: AccountClassificationMode;
  },
): Promise<void> {
  if (input.claims.length === 0) return;
  const eligibleStatus = input.mode === "failed" ? "FAILED" : "PENDING";
  await db.transaction(async (tx) => {
    for (const claim of input.claims) {
      await tx
        .update(schema.postClassification)
        .set({
          status: eligibleStatus,
          retryCount: sql`${schema.postClassification.retryCount} - 1`,
          updatedAt: new Date(),
        })
        .where(and(
          eq(schema.postClassification.postId, claim.postId),
          eq(schema.postClassification.status, "PROCESSING"),
          eq(schema.postClassification.retryCount, claim.attemptNumber),
          sql`NOT EXISTS (
            SELECT 1
            FROM ${schema.postClassificationAttempt}
            WHERE ${schema.postClassificationAttempt.postId} = ${schema.postClassification.postId}
              AND ${schema.postClassificationAttempt.attemptNumber} = ${claim.attemptNumber}
          )`,
        ));
    }
  });
}

export type PostClassificationAttemptStartResult =
  | { kind: "STARTED"; attemptId: string }
  | { kind: "MONTHLY_LIMIT_REACHED"; limit: number; used: number };

export async function beginPostClassificationAttempt(
  db: DatabaseClient,
  input: {
    postId: string;
    xAccountId: string;
    userId?: string;
    attemptNumber: number;
    eligibleStatus: AccountClassificationMode;
    provider: string;
    classifier: string;
    modelRequested: string;
    requestSnapshot: Record<string, unknown>;
  },
): Promise<PostClassificationAttemptStartResult> {
  return db.transaction(async (tx) => {
    let monthlyLimit: number | null = null;
    if (input.userId) {
      const [user] = await tx
        .select({
          monthlyClassificationAttemptLimit: schema.authUser.monthlyClassificationAttemptLimit,
        })
        .from(schema.authUser)
        .where(eq(schema.authUser.id, input.userId))
        .for("update");
      if (!user) throw new Error("CLASSIFICATION_USER_NOT_FOUND");
      monthlyLimit = user.monthlyClassificationAttemptLimit;
    }

    const [classification] = await tx
      .select({
        status: schema.postClassification.status,
        retryCount: schema.postClassification.retryCount,
      })
      .from(schema.postClassification)
      .where(eq(schema.postClassification.postId, input.postId))
      .for("update");
    if (
      classification?.status !== "PROCESSING" ||
      classification.retryCount !== input.attemptNumber
    ) {
      throw new Error("CLASSIFICATION_STATE_CONFLICT");
    }

    if (input.userId && monthlyLimit !== null) {
      const utcMonthStart = sql`(date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
      const [usage] = await tx
        .select({
          used: sql<number>`count(*)`.mapWith(Number),
        })
        .from(schema.postClassificationAttempt)
        .where(sql`${schema.postClassificationAttempt.userId} = ${input.userId}
          AND ${schema.postClassificationAttempt.startedAt} >= ${utcMonthStart}`);
      const used = usage?.used ?? 0;
      if (used >= monthlyLimit) {
        const [released] = await tx
          .update(schema.postClassification)
          .set({
            status: input.eligibleStatus === "failed" ? "FAILED" : "PENDING",
            retryCount: sql`${schema.postClassification.retryCount} - 1`,
            updatedAt: new Date(),
          })
          .where(and(
            eq(schema.postClassification.postId, input.postId),
            eq(schema.postClassification.status, "PROCESSING"),
            eq(schema.postClassification.retryCount, input.attemptNumber),
          ))
          .returning({ postId: schema.postClassification.postId });
        if (!released) throw new Error("CLASSIFICATION_STATE_CONFLICT");
        return { kind: "MONTHLY_LIMIT_REACHED", limit: monthlyLimit, used };
      }
    }

    const [attempt] = await tx
      .insert(schema.postClassificationAttempt)
      .values({
        postId: input.postId,
        xAccountId: input.xAccountId,
        userId: input.userId ?? null,
        attemptNumber: input.attemptNumber,
        provider: input.provider,
        classifier: input.classifier,
        modelRequested: input.modelRequested,
        requestSnapshot: input.requestSnapshot,
      })
      .returning({ id: schema.postClassificationAttempt.id });
    if (!attempt) throw new Error("CLASSIFICATION_ATTEMPT_CREATE_FAILED");
    const [updated] = await tx
      .update(schema.postClassification)
      .set({
        topic: null,
        tags: [],
        relevanceScore: null,
        classifier: null,
        classifierVersion: null,
        errorMessage: null,
        classifiedAt: null,
        updatedAt: new Date(),
      })
      .where(and(
        eq(schema.postClassification.postId, input.postId),
        eq(schema.postClassification.status, "PROCESSING"),
        eq(schema.postClassification.retryCount, input.attemptNumber),
      ))
      .returning({ postId: schema.postClassification.postId });
    if (!updated) throw new Error("CLASSIFICATION_STATE_CONFLICT");
    return { kind: "STARTED", attemptId: attempt.id };
  });
}

export async function completePostClassificationAttempt(
  db: DatabaseClient,
  input: {
    attemptId: string;
    postId: string;
    modelReturned: string;
    responseSnapshot: unknown;
    classification: PostClassification;
  },
): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    const [attempt] = await tx
      .update(schema.postClassificationAttempt)
      .set({
        modelReturned: input.modelReturned,
        responseSnapshot: input.responseSnapshot,
        status: "SUCCEEDED",
        errorCode: null,
        completedAt: now,
      })
      .where(
        and(
          eq(schema.postClassificationAttempt.id, input.attemptId),
          eq(schema.postClassificationAttempt.postId, input.postId),
          eq(schema.postClassificationAttempt.status, "PROCESSING"),
        ),
      )
      .returning({ id: schema.postClassificationAttempt.id });
    if (!attempt) throw new Error("CLASSIFICATION_ATTEMPT_STATE_CONFLICT");

    const [updated] = await tx
      .update(schema.postClassification)
      .set({
        topic: input.classification.topic,
        tags: input.classification.tags,
        relevanceScore: input.classification.relevanceScore,
        classifier: input.classification.classifier,
        classifierVersion: input.classification.classifierVersion,
        status: "CLASSIFIED",
        errorMessage: null,
        classifiedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.postClassification.postId, input.postId),
          eq(schema.postClassification.status, "PROCESSING"),
        ),
      )
      .returning({ postId: schema.postClassification.postId });
    if (!updated) throw new Error("CLASSIFICATION_STATE_CONFLICT");
  });
}

export async function failPostClassificationAttempt(
  db: DatabaseClient,
  input: {
    attemptId: string;
    postId: string;
    errorCode: string;
    modelReturned: string | null;
    responseSnapshot: unknown | null;
  },
): Promise<void> {
  const now = new Date();
  const errorCode = input.errorCode.slice(0, 120);
  await db.transaction(async (tx) => {
    const [attempt] = await tx
      .update(schema.postClassificationAttempt)
      .set({
        modelReturned: input.modelReturned,
        responseSnapshot: input.responseSnapshot,
        status: "FAILED",
        errorCode,
        completedAt: now,
      })
      .where(
        and(
          eq(schema.postClassificationAttempt.id, input.attemptId),
          eq(schema.postClassificationAttempt.postId, input.postId),
          eq(schema.postClassificationAttempt.status, "PROCESSING"),
        ),
      )
      .returning({ id: schema.postClassificationAttempt.id });
    if (!attempt) throw new Error("CLASSIFICATION_ATTEMPT_STATE_CONFLICT");

    const [updated] = await tx
      .update(schema.postClassification)
      .set({
        status: "FAILED",
        errorMessage: errorCode,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.postClassification.postId, input.postId),
          eq(schema.postClassification.status, "PROCESSING"),
        ),
      )
      .returning({ postId: schema.postClassification.postId });
    if (!updated) throw new Error("CLASSIFICATION_STATE_CONFLICT");
  });
}

export async function failStaleClassifications(
  db: DatabaseClient,
  staleAfterMs = 60 * 60 * 1000,
  xAccountId?: string,
): Promise<number> {
  if (!Number.isInteger(staleAfterMs) || staleAfterMs < 1) {
    throw new RangeError("staleAfterMs must be a positive integer");
  }
  const cutoff = new Date(Date.now() - staleAfterMs);
  const now = new Date();
  return db.transaction(async (tx) => {
    const staleAttemptFilters: SQL[] = [
      eq(schema.postClassificationAttempt.status, "PROCESSING"),
      lt(schema.postClassificationAttempt.startedAt, cutoff),
    ];
    if (xAccountId) {
      staleAttemptFilters.push(sql`EXISTS (
        SELECT 1
        FROM ${schema.postClassification}
        INNER JOIN ${schema.feedObservation}
          ON ${schema.feedObservation.postId} = ${schema.postClassification.postId}
        INNER JOIN ${schema.feedRun}
          ON ${schema.feedRun.id} = ${schema.feedObservation.runId}
        WHERE ${schema.postClassification.postId} = ${schema.postClassificationAttempt.postId}
          AND ${schema.feedRun.xAccountId} = ${xAccountId}
      )`);
    }
    await tx
      .update(schema.postClassificationAttempt)
      .set({
        status: "FAILED",
        errorCode: "PROCESSING_STALE",
        completedAt: now,
      })
      .where(and(...staleAttemptFilters));

    const staleClassificationFilters: SQL[] = [
      eq(schema.postClassification.status, "PROCESSING"),
      lt(schema.postClassification.updatedAt, cutoff),
    ];
    if (xAccountId) {
      staleClassificationFilters.push(sql`EXISTS (
        SELECT 1
        FROM ${schema.feedObservation}
        INNER JOIN ${schema.feedRun}
          ON ${schema.feedRun.id} = ${schema.feedObservation.runId}
        WHERE ${schema.feedObservation.postId} = ${schema.postClassification.postId}
          AND ${schema.feedRun.xAccountId} = ${xAccountId}
      )`);
    }
    const updated = await tx
      .update(schema.postClassification)
      .set({
        status: "FAILED",
        errorMessage: "PROCESSING_STALE",
        updatedAt: now,
      })
      .where(and(...staleClassificationFilters))
      .returning({ postId: schema.postClassification.postId });
    return updated.length;
  });
}

function toXPost(post: typeof schema.xPost.$inferSelect): XPost {
  return {
    id: post.id,
    url: post.url,
    text: post.text,
    lang: post.lang,
    authorId: post.authorId,
    username: post.username,
    authorName: post.authorName,
    publishedAt: post.publishedAt?.toISOString() ?? null,
    images: post.mediaJson,
    quotedPostId: post.quotedPostId,
    quotedText: post.quotedText,
  };
}

function parsePostDate(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export type EncryptedXAuthSession = Pick<
  typeof schema.xAuthSession.$inferInsert,
  "accountKey" | "username" | "encryptionVersion" | "nonce" | "ciphertext" | "authTag"
>;

export async function getXAuthSession(db: Database, accountKey: string) {
  const [row] = await db
    .select()
    .from(schema.xAuthSession)
    .where(eq(schema.xAuthSession.accountKey, accountKey))
    .limit(1);
  return row;
}

export async function upsertXAuthSession(
  db: Database,
  session: EncryptedXAuthSession,
): Promise<void> {
  await db
    .insert(schema.xAuthSession)
    .values(session)
    .onConflictDoUpdate({
      target: schema.xAuthSession.accountKey,
      set: {
        username: session.username,
        encryptionVersion: session.encryptionVersion,
        nonce: session.nonce,
        ciphertext: session.ciphertext,
        authTag: session.authTag,
        updatedAt: new Date(),
      },
    });
}
