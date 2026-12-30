import {
  classifyAccountBatchStep,
  collectAccountStep,
  finishCollectionStep,
  markCollectionClassifyingStep,
  saveClassificationProgressStep,
  type DurableClassificationProgress,
  type DurableCollectionInput,
} from "./collection-workflow-steps";

export async function runCollectionWorkflow(
  input: DurableCollectionInput,
): Promise<void> {
  "use workflow";

  let classifying = false;
  try {
    const collection = await collectAccountStep(input);
    if (!collection.ok) {
      await finishCollectionStep(input, {
        status: "FAILED",
        errorCode: collection.errorCode ?? "COLLECTION_FAILED",
      });
      return;
    }

    if (!input.classifyAfterCollection) {
      await finishCollectionStep(input, { status: "SUCCESS" });
      return;
    }

    classifying = true;
    await markCollectionClassifyingStep(input);
    let progress: DurableClassificationProgress = {
      claimed: 0,
      processed: 0,
      succeeded: 0,
      failed: 0,
      failureReasons: [],
      monthlyLimitReached: null,
    };
    const classificationTargetCount = input.classificationTargetCount ?? null;

    while (
      classificationTargetCount === null ||
      progress.claimed < classificationTargetCount
    ) {
      const remaining = classificationTargetCount === null
        ? 1
        : classificationTargetCount - progress.claimed;
      const batch = await classifyAccountBatchStep(input, Math.min(1, remaining));
      progress = mergeProgress(progress, batch);
      await saveClassificationProgressStep(input, progress);
      if (batch.monthlyLimitReached || batch.claimed === 0) break;
    }

    await finishCollectionStep(input, {
      status: progress.failed > 0 || progress.monthlyLimitReached ? "PARTIAL" : "SUCCESS",
      classificationErrorCode: progress.monthlyLimitReached
        ? "MONTHLY_CLASSIFICATION_LIMIT_REACHED"
        : undefined,
    });
  } catch (error) {
    await finishCollectionStep(input, classifying
      ? {
          status: "PARTIAL",
          classificationErrorCode: safeClassificationErrorCode(error),
        }
      : {
          status: "FAILED",
          errorCode: "COLLECTION_FAILED",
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
  if (["JEV_API_KEY_MISSING", "CLASSIFIER_CONFIGURATION_INVALID"].includes(error.message)) {
    return error.message;
  }
  return "CLASSIFICATION_JOB_FAILED";
}
