import {
  classifyOnePostStep,
  finishClassificationRunStep,
  prepareClassificationRunStep,
  saveClassificationProgressStep,
  type DurableClassificationInput,
  type DurableClassificationProgress,
} from "./classification-workflow-steps";

const classificationBatchLimit = 20;

export async function runClassificationWorkflow(
  input: DurableClassificationInput,
): Promise<void> {
  "use workflow";

  let progress: DurableClassificationProgress = {
    claimed: 0,
    processed: 0,
    succeeded: 0,
    failed: 0,
    failureReasons: [],
    monthlyLimitReached: null,
  };

  try {
    await prepareClassificationRunStep(input);

    while (progress.claimed < classificationBatchLimit) {
      const next = await classifyOnePostStep(input);
      progress = mergeProgress(progress, next);
      await saveClassificationProgressStep(input, progress);
      if (next.monthlyLimitReached || next.claimed === 0) break;
    }

    await finishClassificationRunStep(input, {
      status: progress.failed > 0 || progress.monthlyLimitReached ? "PARTIAL" : "SUCCESS",
      classificationErrorCode: progress.monthlyLimitReached
        ? "MONTHLY_CLASSIFICATION_LIMIT_REACHED"
        : undefined,
    });
  } catch (error) {
    await finishClassificationRunStep(input, {
      status: "FAILED",
      errorCode: safeClassificationErrorCode(error),
    });
  }
}

function mergeProgress(
  previous: DurableClassificationProgress,
  next: DurableClassificationProgress,
): DurableClassificationProgress {
  const failureCounts = new Map<string, number>();
  for (const reason of [...previous.failureReasons, ...next.failureReasons]) {
    failureCounts.set(reason.code, (failureCounts.get(reason.code) ?? 0) + reason.count);
  }
  return {
    claimed: previous.claimed + next.claimed,
    processed: previous.processed + next.processed,
    succeeded: previous.succeeded + next.succeeded,
    failed: previous.failed + next.failed,
    monthlyLimitReached: next.monthlyLimitReached ?? previous.monthlyLimitReached,
    failureReasons: [...failureCounts.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((left, right) => left.code.localeCompare(right.code)),
  };
}

function safeClassificationErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return "CLASSIFICATION_JOB_FAILED";
  if (error.message === "CONFIG_MISSING") return "CLASSIFIER_CONFIGURATION_INVALID";
  if ([
    "ACCOUNT_NOT_FOUND",
    "DATABASE_CONFIG_MISSING",
    "JEV_API_KEY_MISSING",
    "CLASSIFIER_CONFIGURATION_INVALID",
  ]
    .includes(error.message)) return error.message;
  if (error.message === "CLASSIFICATION_JOB_LEASE_LOST") return error.message;
  return "CLASSIFICATION_JOB_FAILED";
}
