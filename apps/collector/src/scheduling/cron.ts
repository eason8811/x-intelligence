import { CronExpressionParser } from "cron-parser";

const minimumScheduleIntervalMs = 15 * 60 * 1000;

export function getNextCollectionScheduleAt(
  expression: string,
  timeZone: string,
  after = new Date(),
): Date {
  const normalizedExpression = expression.trim().replace(/\s+/g, " ");
  const fields = normalizedExpression.split(" ");
  if (
    normalizedExpression.length > 128 ||
    fields.length !== 5 ||
    (fields[2] !== "*" && fields[4] !== "*")
  ) {
    throw new Error("INVALID_CRON_EXPRESSION");
  }
  if (!timeZone || timeZone.length > 64) throw new Error("INVALID_TIME_ZONE");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(after);
  } catch {
    throw new Error("INVALID_TIME_ZONE");
  }

  try {
    const interval = CronExpressionParser.parse(normalizedExpression, {
      currentDate: after,
      tz: timeZone,
    });
    const futureRuns = interval.take(8).map((date) => date.toDate());
    const nextRunAt = futureRuns[0];
    if (!nextRunAt || nextRunAt.getTime() <= after.getTime()) {
      throw new Error("INVALID_CRON_EXPRESSION");
    }
    for (let index = 1; index < futureRuns.length; index++) {
      const previous = futureRuns[index - 1];
      const next = futureRuns[index];
      if (!previous || !next || next.getTime() - previous.getTime() < minimumScheduleIntervalMs) {
        throw new Error("SCHEDULE_INTERVAL_TOO_SHORT");
      }
    }
    return nextRunAt;
  } catch (error) {
    if (error instanceof Error && error.message === "SCHEDULE_INTERVAL_TOO_SHORT") {
      throw error;
    }
    throw new Error("INVALID_CRON_EXPRESSION");
  }
}
