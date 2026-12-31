import { start } from "workflow/api";
import {
  createDatabase,
  beginDurableCollectionRun,
  deferDueCollectionSchedule,
  finishDurableCollectionRun,
  getConnectedXAccountSessionForUser,
  listDueCollectionSchedules,
} from "@x-intelligence/db";
import { validateAccountSessionEncryptionKey } from "@/src/auth/account-session";
import { runCollectionWorkflow } from "@/src/jobs/collection-workflow";
import { getNextCollectionScheduleAt } from "@/src/scheduling/cron";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const collectionLeaseMs = 15 * 60 * 1000;
const scheduleBatchLimit = 25;

export async function POST(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    return Response.json({ code: "CRON_SECRET_MISSING" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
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

  const connection = createDatabase(databaseUrl);
  let started = 0;
  let skipped = 0;
  let failed = 0;
  try {
    const dueSchedules = await listDueCollectionSchedules(
      connection.db,
      scheduleBatchLimit,
    );

    for (const schedule of dueSchedules) {
      if (!schedule.nextRunAt) {
        skipped++;
        continue;
      }
      const expectedNextRunAt = schedule.nextRunAt;

      let nextRunAt: Date;
      try {
        nextRunAt = getNextCollectionScheduleAt(
          schedule.cronExpression,
          schedule.timeZone,
        );
      } catch {
        skipped++;
        continue;
      }

      const deferSchedule = () => deferDueCollectionSchedule(connection.db, {
        userId: schedule.userId,
        scheduleId: schedule.scheduleId,
        xAccountId: schedule.xAccountId,
        expectedNextRunAt,
        cronExpression: schedule.cronExpression,
        timeZone: schedule.timeZone,
        targetCount: schedule.targetCount,
        classificationTargetCount: schedule.classificationTargetCount,
        nextRunAt,
      });

      if (schedule.classificationTargetCount > 0 && !process.env.JEV_API_KEY?.trim()) {
        await deferSchedule();
        skipped++;
        continue;
      }

      const account = await getConnectedXAccountSessionForUser(
        connection.db,
        schedule.userId,
        schedule.xAccountId,
      );
      if (
        !account || !account.xUserId || account.encryptionVersion === null ||
        !account.nonce || !account.ciphertext || !account.authTag
      ) {
        await deferSchedule();
        skipped++;
        continue;
      }

      const classifyAfterCollection = schedule.classificationTargetCount > 0;
      const runId = await beginDurableCollectionRun(connection.db, {
        xAccountId: schedule.xAccountId,
        targetCount: schedule.targetCount,
        classifyAfterCollection,
        classificationTargetCount: schedule.classificationTargetCount,
        leaseDurationMs: collectionLeaseMs,
        scheduled: {
          userId: schedule.userId,
          scheduleId: schedule.scheduleId,
          expectedNextRunAt,
          cronExpression: schedule.cronExpression,
          timeZone: schedule.timeZone,
          targetCount: schedule.targetCount,
          classificationTargetCount: schedule.classificationTargetCount,
          nextRunAt,
        },
      });
      if (!runId) {
        await deferSchedule();
        skipped++;
        continue;
      }

      try {
        await start(runCollectionWorkflow, [{
          runId,
          userId: schedule.userId,
          accountId: schedule.xAccountId,
          classifyAfterCollection,
          targetCount: schedule.targetCount,
          classificationTargetCount: schedule.classificationTargetCount,
        }]);
        started++;
      } catch {
        await finishDurableCollectionRun(connection.db, {
          runId,
          status: "FAILED",
          errorCode: "COLLECTION_WORKFLOW_START_FAILED",
        });
        failed++;
      }
    }

    return Response.json({
      scanned: dueSchedules.length,
      started,
      skipped,
      failed,
    }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ code: "COLLECTION_SCHEDULE_DISPATCH_FAILED" }, { status: 503 });
  } finally {
    await connection.pool.end();
  }
}
