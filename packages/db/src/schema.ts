import { sql } from "drizzle-orm";
import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  integer,
  bigint,
  boolean,
  jsonb,
  uuid,
  primaryKey,
  index,
  uniqueIndex,
  doublePrecision,
  check,
} from "drizzle-orm/pg-core";
import { TOPICS, type XPost } from "@x-intelligence/shared";
export const topicEnum = pgEnum("topic", TOPICS);
export const runStatusEnum = pgEnum("feed_run_status", [
  "RUNNING",
  "SUCCESS",
  "PARTIAL",
  "FAILED",
]);
export const collectionPhaseEnum = pgEnum("collection_phase", [
  "COLLECTING",
  "CLASSIFYING",
  "COMPLETED",
]);
export const feedRunKindEnum = pgEnum("feed_run_kind", [
  "COLLECTION",
  "CLASSIFICATION",
]);
export const accountClassificationModeEnum = pgEnum("account_classification_mode", [
  "PENDING",
  "FAILED",
]);
export const classificationStatusEnum = pgEnum("classification_status", [
  "PENDING",
  "PROCESSING",
  "CLASSIFIED",
  "FAILED",
]);
export const classificationAttemptStatusEnum = pgEnum(
  "classification_attempt_status",
  ["PROCESSING", "SUCCEEDED", "FAILED"],
);
export const xAccountStatusEnum = pgEnum("x_account_status", [
  "LEGACY_UNCLAIMED",
  "CONNECTED",
  "REAUTH_REQUIRED",
]);
export const xAccountBindingStatusEnum = pgEnum("x_account_binding_status", [
  "STARTING",
  "READY",
  "CHECKING",
  "CHECKED",
  "CONFIRMING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "CLEANUP_FAILED",
]);
const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" });
export const xPost = pgTable("x_post", {
  id: text("id").primaryKey(),
  authorId: text("author_id"),
  username: text("username"),
  authorName: text("author_name"),
  text: text("text").notNull(),
  lang: text("lang"),
  publishedAt: time("published_at"),
  url: text("url").notNull(),
  quotedPostId: text("quoted_post_id"),
  quotedText: text("quoted_text"),
  mediaJson: jsonb("media_json").$type<XPost["images"]>().notNull().default([]),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});
export const authUser = pgTable("app_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  lastScheduledCollectionStartedAt: time("last_scheduled_collection_started_at"),
  monthlyClassificationAttemptLimit: integer("monthly_classification_attempt_limit"),
  image: text("image"),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
}, (t) => [
  check(
    "app_user_monthly_classification_attempt_limit_nonnegative",
    sql`${t.monthlyClassificationAttemptLimit} IS NULL OR ${t.monthlyClassificationAttemptLimit} >= 0`,
  ),
]);
export const authSession = pgTable(
  "app_session",
  {
    id: text("id").primaryKey(),
    expiresAt: time("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
  },
  (t) => [index("app_session_user_id_idx").on(t.userId)],
);
export const authAccount = pgTable(
  "app_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [index("app_account_user_id_idx").on(t.userId)],
);
export const authVerification = pgTable(
  "app_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [index("app_verification_identifier_idx").on(t.identifier)],
);
export const authEmailOtpCooldown = pgTable("app_email_otp_cooldown", {
  emailHash: text("email_hash").primaryKey(),
  nextAllowedAt: time("next_allowed_at").notNull(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});
export const authRateLimit = pgTable("app_rate_limit", {
  id: text("id").primaryKey().default(sql`gen_random_uuid()::text`),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});
export const xAccount = pgTable(
  "x_account",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => authUser.id, {
      onDelete: "cascade",
    }),
    xUserId: text("x_user_id"),
    username: text("username").notNull(),
    status: xAccountStatusEnum("status").notNull(),
    encryptionVersion: integer("encryption_version"),
    nonce: text("nonce"),
    ciphertext: text("ciphertext"),
    authTag: text("auth_tag"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("x_account_user_id_idx").on(t.userId),
    uniqueIndex("x_account_x_user_id_unique_idx")
      .on(t.xUserId)
      .where(sql`${t.xUserId} IS NOT NULL`),
    check(
      "x_account_ownership_and_session_state",
      sql`(${t.status} = 'LEGACY_UNCLAIMED' AND ${t.userId} IS NULL) OR (${t.status} = 'CONNECTED' AND ${t.userId} IS NOT NULL AND ${t.xUserId} IS NOT NULL AND ${t.encryptionVersion} IS NOT NULL AND ${t.nonce} IS NOT NULL AND ${t.ciphertext} IS NOT NULL AND ${t.authTag} IS NOT NULL) OR (${t.status} = 'REAUTH_REQUIRED' AND ${t.userId} IS NOT NULL)`,
    ),
  ],
);
export const xAccountBindingSession = pgTable(
  "x_account_binding_session",
  {
    id: uuid("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    sandboxName: text("sandbox_name").notNull().unique(),
    status: xAccountBindingStatusEnum("status").notNull().default("STARTING"),
    candidateXUserId: text("candidate_x_user_id"),
    candidateUsername: text("candidate_username"),
    cleanupTarget: text("cleanup_target").$type<"COMPLETED" | "FAILED" | "CANCELLED" | null>(),
    expiresAt: time("expires_at").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("x_account_binding_session_user_status_idx").on(t.userId, t.status),
    uniqueIndex("x_account_binding_session_active_user_unique_idx")
      .on(t.userId)
      .where(sql`${t.status} IN ('STARTING', 'READY', 'CHECKING', 'CHECKED', 'CONFIRMING')`),
    check(
      "x_account_binding_session_candidate_required",
      sql`${t.status} <> 'CHECKED' OR (${t.candidateXUserId} IS NOT NULL AND ${t.candidateUsername} IS NOT NULL)`,
    ),
    check(
      "x_account_binding_session_cleanup_target",
      sql`(${t.status} = 'CLEANUP_FAILED' AND ${t.cleanupTarget} IS NOT NULL AND ${t.cleanupTarget} IN ('COMPLETED', 'FAILED', 'CANCELLED')) OR (${t.status} <> 'CLEANUP_FAILED' AND ${t.cleanupTarget} IS NULL)`,
    ),
  ],
);
export const feedRun = pgTable(
  "feed_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    xAccountId: text("x_account_id")
      .notNull()
      .default("x-primary")
      .references(() => xAccount.id),
    startedAt: time("started_at").notNull().defaultNow(),
    finishedAt: time("finished_at"),
    status: runStatusEnum("status").notNull().default("RUNNING"),
    kind: feedRunKindEnum("kind").notNull().default("COLLECTION"),
    phase: collectionPhaseEnum("phase").notNull().default("COLLECTING"),
    classifyAfterCollection: boolean("classify_after_collection").notNull().default(false),
    classificationMode: accountClassificationModeEnum("classification_mode"),
    targetCount: integer("target_count").notNull(),
    classificationTargetCount: integer("classification_target_count"),
    collectedCount: integer("collected_count").notNull().default(0),
    scrollCount: integer("scroll_count").notNull().default(0),
    classificationClaimed: integer("classification_claimed").notNull().default(0),
    classificationProcessed: integer("classification_processed").notNull().default(0),
    classificationSucceeded: integer("classification_succeeded").notNull().default(0),
    classificationFailed: integer("classification_failed").notNull().default(0),
    classificationFailureReasons: jsonb("classification_failure_reasons")
      .$type<Array<{ code: string; count: number }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    classificationErrorCode: text("classification_error_code"),
    errorMessage: text("error_message"),
  },
  (t) => [
    index("feed_run_x_account_started_idx").on(t.xAccountId, t.startedAt),
    check(
      "feed_run_counts_nonnegative",
      sql`${t.targetCount} > 0 AND ${t.collectedCount} >= 0 AND ${t.scrollCount} >= 0 AND ${t.classificationClaimed} >= 0 AND ${t.classificationProcessed} >= 0 AND ${t.classificationSucceeded} >= 0 AND ${t.classificationFailed} >= 0`,
    ),
    check(
      "feed_run_classification_target_range",
      sql`${t.classificationTargetCount} IS NULL OR ${t.classificationTargetCount} BETWEEN 0 AND 25`,
    ),
  ],
);
export const collectionAccountLock = pgTable(
  "collection_account_lock",
  {
    xAccountId: text("x_account_id")
      .primaryKey()
      .references(() => xAccount.id, { onDelete: "cascade" }),
    feedRunId: uuid("feed_run_id")
      .notNull()
      .unique()
      .references(() => feedRun.id, { onDelete: "cascade" }),
    leaseExpiresAt: time("lease_expires_at").notNull(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
);
export const collectionSchedule = pgTable(
  "collection_schedule",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    xAccountId: text("x_account_id")
      .notNull()
      .references(() => xAccount.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    cronExpression: text("cron_expression").notNull().default("*/30 * * * *"),
    timeZone: text("time_zone").notNull().default("UTC"),
    targetCount: integer("target_count").notNull().default(20),
    classificationTargetCount: integer("classification_target_count")
      .notNull()
      .default(0),
    nextRunAt: time("next_run_at"),
    lastRunAt: time("last_run_at"),
    lastEvaluatedAt: time("last_evaluated_at"),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("collection_schedule_account_idx").on(t.xAccountId),
    index("collection_schedule_due_idx").on(t.enabled, t.nextRunAt),
    index("collection_schedule_user_idx").on(t.userId),
    check(
      "collection_schedule_target_count_range",
      sql`${t.targetCount} BETWEEN 1 AND 60`,
    ),
    check(
      "collection_schedule_classification_count_range",
      sql`${t.classificationTargetCount} BETWEEN 0 AND 25`,
    ),
    check(
      "collection_schedule_cron_timezone_nonempty",
      sql`length(trim(${t.cronExpression})) > 0 AND length(trim(${t.timeZone})) > 0`,
    ),
    check(
      "collection_schedule_next_run_state",
      sql`(${t.enabled} = false) OR ${t.nextRunAt} IS NOT NULL`,
    ),
  ],
);
export const feedObservation = pgTable(
  "feed_observation",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => feedRun.id),
    postId: text("post_id")
      .notNull()
      .references(() => xPost.id),
    position: integer("position").notNull(),
    observedAt: time("observed_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.postId] }),
    index("feed_observation_post_idx").on(t.postId),
    check("feed_observation_position_positive", sql`${t.position} > 0`),
  ],
);
export const postClassification = pgTable(
  "post_classification",
  {
    postId: text("post_id")
      .primaryKey()
      .references(() => xPost.id),
    topic: topicEnum("topic"),
    tags: text("tags").array().notNull().default([]),
    relevanceScore: doublePrecision("relevance_score"),
    classifier: text("classifier"),
    classifierVersion: text("classifier_version"),
    status: classificationStatusEnum("status").notNull().default("PENDING"),
    retryCount: integer("retry_count").notNull().default(0),
    errorMessage: text("error_message"),
    classifiedAt: time("classified_at"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("post_classification_status_idx").on(t.status),
    check(
      "classification_relevance_range",
      sql`${t.relevanceScore} >= 0 AND ${t.relevanceScore} <= 1`,
    ),
    check("classification_retry_nonnegative", sql`${t.retryCount} >= 0`),
    check(
      "classified_result_required",
      sql`${t.status} <> 'CLASSIFIED' OR (${t.topic} IS NOT NULL AND ${t.relevanceScore} IS NOT NULL AND ${t.classifier} IS NOT NULL AND ${t.classifierVersion} IS NOT NULL AND ${t.classifiedAt} IS NOT NULL)`,
    ),
  ],
);
export const postClassificationAttempt = pgTable(
  "post_classification_attempt",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: text("post_id")
      .notNull()
      .references(() => xPost.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => authUser.id, {
      onDelete: "set null",
    }),
    xAccountId: text("x_account_id").references(() => xAccount.id, {
      onDelete: "set null",
    }),
    attemptNumber: integer("attempt_number").notNull(),
    provider: text("provider").notNull(),
    classifier: text("classifier").notNull(),
    modelRequested: text("model_requested").notNull(),
    modelReturned: text("model_returned"),
    requestSnapshot: jsonb("request_snapshot")
      .$type<Record<string, unknown>>()
      .notNull(),
    responseSnapshot: jsonb("response_snapshot").$type<unknown>(),
    status: classificationAttemptStatusEnum("status")
      .notNull()
      .default("PROCESSING"),
    errorCode: text("error_code"),
    startedAt: time("started_at").notNull().defaultNow(),
    completedAt: time("completed_at"),
  },
  (t) => [
    uniqueIndex("post_classification_attempt_post_attempt_unique_idx").on(
      t.postId,
      t.attemptNumber,
    ),
    index("post_classification_attempt_status_started_idx").on(
      t.status,
      t.startedAt,
    ),
    index("post_classification_attempt_user_started_idx").on(
      t.userId,
      t.startedAt,
    ),
    check(
      "classification_attempt_number_positive",
      sql`${t.attemptNumber} > 0`,
    ),
    check(
      "classification_attempt_terminal_fields",
      sql`(${t.status} = 'PROCESSING' AND ${t.completedAt} IS NULL AND ${t.errorCode} IS NULL) OR (${t.status} = 'SUCCEEDED' AND ${t.completedAt} IS NOT NULL AND ${t.responseSnapshot} IS NOT NULL AND ${t.modelReturned} IS NOT NULL AND ${t.errorCode} IS NULL) OR (${t.status} = 'FAILED' AND ${t.completedAt} IS NOT NULL AND ${t.errorCode} IS NOT NULL)`,
    ),
  ],
);

// The browser session contains account credentials. Only AES-GCM ciphertext,
// nonce and authentication tag are stored in PostgreSQL.
export const xAuthSession = pgTable("x_auth_session", {
  accountKey: text("account_key").primaryKey(),
  username: text("username").notNull(),
  encryptionVersion: integer("encryption_version").notNull(),
  nonce: text("nonce").notNull(),
  ciphertext: text("ciphertext").notNull(),
  authTag: text("auth_tag").notNull(),
  createdAt: time("created_at").notNull().defaultNow(),
  updatedAt: time("updated_at").notNull().defaultNow(),
});
