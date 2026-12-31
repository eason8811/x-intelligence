import type { CollectionScheduleQuotaPlan } from "@x-intelligence/db";
import { getCollectionScheduleRate } from "./cron";

const collectionLimitPer15Minutes = 60n;
const classificationLimitPer15Minutes = 25n;

interface Fraction {
  numerator: bigint;
  denominator: bigint;
}

export interface CollectionScheduleQuota {
  enabledPlanCount: number;
  collectionUsedPer15Minutes: string;
  classificationUsedPer15Minutes: string;
  collectionRemainingPer15Minutes: number;
  classificationRemainingPer15Minutes: number;
  collectionLimitPer15Minutes: number;
  classificationLimitPer15Minutes: number;
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) [a, b] = [b, a % b];
  return a || 1n;
}

function addFractions(left: Fraction, right: Fraction): Fraction {
  const commonDivisor = greatestCommonDivisor(left.denominator, right.denominator);
  const leftMultiplier = right.denominator / commonDivisor;
  const rightMultiplier = left.denominator / commonDivisor;
  const numerator = left.numerator * leftMultiplier + right.numerator * rightMultiplier;
  const denominator = left.denominator * leftMultiplier;
  const divisor = greatestCommonDivisor(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

function formatFraction(value: Fraction): string {
  const scale = 100n;
  const rounded = (value.numerator * scale * 2n + value.denominator) / (2n * value.denominator);
  const whole = rounded / scale;
  const cents = String(rounded % scale).padStart(2, "0");
  return `${whole}.${cents}`;
}

function remainingInteger(limit: bigint, used: Fraction): number {
  const remaining = limit * used.denominator - used.numerator;
  if (remaining <= 0n) return 0;
  return Number(remaining / used.denominator);
}

function sumRate(plans: readonly CollectionScheduleQuotaPlan[], key: "targetCount" | "classificationTargetCount", at: Date): Fraction {
  return plans.reduce<Fraction>((total, plan) => {
    if (!plan.enabled || plan[key] === 0) return total;
    const rate = getCollectionScheduleRate(
      plan.cronExpression,
      plan.timeZone,
      plan[key],
      at,
    );
    return addFractions(total, rate);
  }, { numerator: 0n, denominator: 1n });
}

export function getCollectionScheduleQuota(
  plans: readonly CollectionScheduleQuotaPlan[],
  at = new Date(),
): CollectionScheduleQuota {
  const enabledPlans = plans.filter((plan) => plan.enabled);
  const collection = sumRate(enabledPlans, "targetCount", at);
  const classification = sumRate(enabledPlans, "classificationTargetCount", at);
  return {
    enabledPlanCount: enabledPlans.length,
    collectionUsedPer15Minutes: formatFraction(collection),
    classificationUsedPer15Minutes: formatFraction(classification),
    collectionRemainingPer15Minutes: remainingInteger(collectionLimitPer15Minutes, collection),
    classificationRemainingPer15Minutes: remainingInteger(classificationLimitPer15Minutes, classification),
    collectionLimitPer15Minutes: Number(collectionLimitPer15Minutes),
    classificationLimitPer15Minutes: Number(classificationLimitPer15Minutes),
  };
}

export function validateCollectionScheduleQuota(
  plans: readonly CollectionScheduleQuotaPlan[],
): void {
  const at = new Date();
  const collection = sumRate(plans, "targetCount", at);
  if (collection.numerator > collectionLimitPer15Minutes * collection.denominator) {
    throw new Error("SCHEDULE_SHARED_COLLECTION_LIMIT_EXCEEDED");
  }
  const classification = sumRate(plans, "classificationTargetCount", at);
  if (classification.numerator > classificationLimitPer15Minutes * classification.denominator) {
    throw new Error("SCHEDULE_SHARED_CLASSIFICATION_LIMIT_EXCEEDED");
  }
}
