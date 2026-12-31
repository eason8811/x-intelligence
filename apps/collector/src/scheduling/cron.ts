import { CronExpressionParser } from "cron-parser";

const minimumScheduleIntervalMs = 15 * 60 * 1000;
const quotaSampleCount = 40;

function normalizeScheduleExpression(expression: string): string {
  const normalizedExpression = expression.trim().replace(/\s+/g, " ");
  const fields = normalizedExpression.split(" ");
  if (
    normalizedExpression.length > 128 ||
    fields.length !== 5 ||
    (fields[2] !== "*" && fields[4] !== "*")
  ) {
    throw new Error("INVALID_CRON_EXPRESSION");
  }
  return normalizedExpression;
}

function validateTimeZone(timeZone: string, at: Date): void {
  if (!timeZone || timeZone.length > 64) throw new Error("INVALID_TIME_ZONE");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(at);
  } catch {
    throw new Error("INVALID_TIME_ZONE");
  }
}

export function getCollectionScheduleOccurrences(
  expression: string,
  timeZone: string,
  after = new Date(),
  count = quotaSampleCount,
): Date[] {
  const normalizedExpression = normalizeScheduleExpression(expression);
  validateTimeZone(timeZone, after);

  try {
    const interval = CronExpressionParser.parse(normalizedExpression, {
      currentDate: after,
      tz: timeZone,
    });
    const occurrences = interval.take(count).map((date) => date.toDate());
    if (occurrences.length !== count || !occurrences[0] || occurrences[0].getTime() <= after.getTime()) {
      throw new Error("INVALID_CRON_EXPRESSION");
    }
    for (let index = 1; index < occurrences.length; index++) {
      const previous = occurrences[index - 1];
      const next = occurrences[index];
      if (!previous || !next || next.getTime() <= previous.getTime()) {
        throw new Error("INVALID_CRON_EXPRESSION");
      }
    }
    return occurrences;
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_CRON_EXPRESSION") throw error;
    throw new Error("INVALID_CRON_EXPRESSION");
  }
}

export function validateCollectionScheduleInterval(occurrences: readonly Date[]): void {
  for (let index = 1; index < occurrences.length; index++) {
    const previous = occurrences[index - 1];
    const next = occurrences[index];
    if (!previous || !next || next.getTime() - previous.getTime() < minimumScheduleIntervalMs) {
      throw new Error("SCHEDULE_INTERVAL_TOO_SHORT");
    }
  }
}

export function getNextCollectionScheduleAt(
  expression: string,
  timeZone: string,
  after = new Date(),
): Date {
  const occurrences = getCollectionScheduleOccurrences(expression, timeZone, after);
  validateCollectionScheduleInterval(occurrences);
  const nextRunAt = occurrences[0];
  if (!nextRunAt) throw new Error("INVALID_CRON_EXPRESSION");
  return nextRunAt;
}

export function getUpcomingCollectionScheduleAt(
  expression: string,
  timeZone: string,
  after = new Date(),
  count = 5,
): Date[] {
  const occurrences = getCollectionScheduleOccurrences(expression, timeZone, after, Math.max(count, quotaSampleCount));
  validateCollectionScheduleInterval(occurrences);
  return occurrences.slice(0, count);
}

export function getCollectionScheduleRate(
  expression: string,
  timeZone: string,
  perRunCount: number,
  after = new Date(),
): { numerator: bigint; denominator: bigint } {
  const occurrences = getCollectionScheduleOccurrences(expression, timeZone, after);
  const first = occurrences[0];
  const last = occurrences.at(-1);
  if (!first || !last) throw new Error("INVALID_CRON_EXPRESSION");

  const intervalCount = BigInt(occurrences.length - 1);
  const elapsedMs = BigInt(last.getTime() - first.getTime());
  const numerator = BigInt(perRunCount) * BigInt(minimumScheduleIntervalMs) * intervalCount;
  const divisor = greatestCommonDivisor(numerator, elapsedMs);
  return { numerator: numerator / divisor, denominator: elapsedMs / divisor };
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) [a, b] = [b, a % b];
  return a || 1n;
}
