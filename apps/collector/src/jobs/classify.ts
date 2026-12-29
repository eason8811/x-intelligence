import {
  beginPostClassificationAttempt,
  claimAccountClassifications,
  completePostClassificationAttempt,
  failPostClassificationAttempt,
  type DatabaseClient,
} from "@x-intelligence/db";
import {
  ClassifierError,
  type PostClassifier,
} from "@x-intelligence/classifier";
import { TOPICS, type PostClassification } from "@x-intelligence/shared";

export interface ClassificationBatchResult {
  claimed: number;
  processed: number;
  classified: number;
  failed: number;
  failureReasons: Array<{ code: string; count: number }>;
}

export async function classifyAccountBatch(
  db: DatabaseClient,
  classifier: PostClassifier,
  xAccountId: string,
  limit: number,
  mode: "pending" | "failed",
  onProgress?: (progress: ClassificationBatchResult) => void,
  feedRunId?: string,
  userId?: string,
): Promise<ClassificationBatchResult> {
  const posts = await claimAccountClassifications(db, xAccountId, limit, mode, feedRunId);
  let processed = 0;
  let classified = 0;
  let failed = 0;
  const failureCounts = new Map<string, number>();
  const progress = (): ClassificationBatchResult => ({
    claimed: posts.length,
    processed,
    classified,
    failed,
    failureReasons: [...failureCounts.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((left, right) => left.code.localeCompare(right.code)),
  });

  onProgress?.(progress());

  for (const { post, attemptNumber } of posts) {
    const request = classifier.prepareRequest(post);
    const attemptId = await beginPostClassificationAttempt(db, {
      postId: post.id,
      xAccountId,
      userId,
      attemptNumber,
      provider: request.provider,
      classifier: request.classifier,
      modelRequested: request.model,
      requestSnapshot: {
        endpoint: request.endpoint,
        method: request.method,
        timeoutMs: request.timeoutMs,
        headers: request.headers,
        body: request.body,
      },
    });

    let responseSnapshot: unknown | null = null;
    let result: PostClassification;
    try {
      responseSnapshot = await classifier.sendRequest(request);
      result = classifier.parseResponse(responseSnapshot);
      validateClassification(result);
    } catch (error) {
      const errorCode = getSafeFailureCode(error);
      await failPostClassificationAttempt(db, {
        attemptId,
        postId: post.id,
        errorCode,
        modelReturned: getResponseModel(responseSnapshot),
        responseSnapshot,
      });
      failureCounts.set(errorCode, (failureCounts.get(errorCode) ?? 0) + 1);
      failed++;
      processed++;
      onProgress?.(progress());
      continue;
    }

    await completePostClassificationAttempt(db, {
      attemptId,
      postId: post.id,
      modelReturned: result.classifierVersion,
      responseSnapshot,
      classification: result,
    });
    classified++;
    processed++;
    onProgress?.(progress());
  }

  return progress();
}

function getSafeFailureCode(error: unknown): string {
  if (!(error instanceof ClassifierError)) return "CLASSIFIER_FAILED";
  const diagnostics = error.diagnostics;
  if (
    typeof diagnostics?.httpStatus === "number" &&
    Number.isInteger(diagnostics.httpStatus) &&
    diagnostics.httpStatus >= 100 &&
    diagnostics.httpStatus <= 599
  ) {
    return `${error.code}_HTTP_${diagnostics.httpStatus}`;
  }
  if (
    typeof diagnostics?.transportCode === "string" &&
    /^[A-Z0-9_]{1,48}$/.test(diagnostics.transportCode)
  ) {
    return `${error.code}_TRANSPORT_${diagnostics.transportCode}`;
  }
  return error.code;
}

function getResponseModel(response: unknown): string | null {
  if (
    typeof response === "object" &&
    response !== null &&
    !Array.isArray(response) &&
    "model" in response &&
    typeof response.model === "string"
  ) {
    return response.model;
  }
  return null;
}

function validateClassification(value: PostClassification): void {
  if (!TOPICS.includes(value.topic)) {
    throw new ClassifierError("INVALID_RESPONSE");
  }
  if (
    !Array.isArray(value.tags) ||
    value.tags.length > 20 ||
    value.tags.some((tag) => typeof tag !== "string" || tag.trim().length === 0)
  ) {
    throw new ClassifierError("INVALID_RESPONSE");
  }
  if (
    !Number.isFinite(value.relevanceScore) ||
    value.relevanceScore < 0 ||
    value.relevanceScore > 1 ||
    typeof value.classifier !== "string" ||
    value.classifier.trim().length === 0 ||
    typeof value.classifierVersion !== "string" ||
    value.classifierVersion.trim().length === 0
  ) {
    throw new ClassifierError("INVALID_RESPONSE");
  }
}
