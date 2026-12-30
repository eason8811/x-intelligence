"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";

type JobStatus = "idle" | "starting" | "RUNNING" | "SUCCESS" | "PARTIAL" | "FAILED";
type JobPhase = "COLLECTING" | "CLASSIFYING" | "COMPLETED";
type WorkflowMode = "collect" | "collect-and-classify";

interface CollectionJobResponse {
  jobId?: string;
  status?: "IDLE" | "RUNNING" | "SUCCESS" | "PARTIAL" | "FAILED";
  phase?: JobPhase;
  classifyAfterCollection?: boolean;
  collectedCount?: number;
  classificationClaimed?: number;
  classificationProcessed?: number;
  classificationSucceeded?: number;
  classificationFailed?: number;
  classificationFailureReasons?: Array<{ code: string; count: number }>;
  classificationErrorCode?: string;
  errorCode?: string;
  code?: string;
}

const collectionErrorMessages: Record<string, string> = {
  COLLECTION_ALREADY_RUNNING: "该账号已有采集或分类任务正在运行。",
  CLASSIFICATION_ALREADY_RUNNING: "该账号已有采集或分类任务正在运行，请完成后再启动组合操作。",
  COLLECTION_FAILED: "采集失败。请查看采集记录中的安全错误码。",
  ACCOUNT_NOT_FOUND: "找不到这个已连接账号。",
  ACCOUNT_SESSION_INVALID: "账号会话无效，请重新绑定 X 账号。",
  ACCOUNT_IDENTITY_MISMATCH: "会话对应的 X 账号已变化，请重新绑定。",
  X_VIEWER_UNAVAILABLE: "X 暂时无法确认账号状态，请稍后重试。",
  X_VIEWER_IDENTITY_MISSING: "X 未返回可验证的账号信息，请重新绑定。",
  COLLECTION_SERVICE_UNAVAILABLE: "采集服务暂时不可用，请稍后重试。",
  SERVER_CONFIGURATION_MISSING: "Collector 缺少数据库或会话加密配置。",
  DATABASE_CONFIG_MISSING: "Collector 尚未配置数据库连接。",
  JEV_API_KEY_MISSING: "Collector 尚未配置 Jev API Key，本次未启动采集。",
  MONTHLY_CLASSIFICATION_LIMIT_REACHED: "本月分类请求额度已用完；帖子已采集并保留待分类，下个 UTC 月份可继续分类。",
  CLASSIFIER_CONFIGURATION_INVALID: "Jev 模型配置无效，请检查 Collector 配置。",
  CLASSIFICATION_JOB_FAILED: "采集已完成，但分类任务未能完成。可使用下方分类操作继续处理。",
  COLLECTOR_WORKFLOW_UNSUPPORTED: "Collector 尚未确认组合采集分类流程。请重启 Collector 服务；本次可能只完成了采集。",
};

export function XAccountCollectButton({ accountId }: { accountId: string }) {
  const router = useRouter();
  const [status, setStatus] = useState<JobStatus>("idle");
  const [phase, setPhase] = useState<JobPhase>("COLLECTING");
  const [workflowMode, setWorkflowMode] = useState<WorkflowMode>("collect");
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<CollectionJobResponse | null>(null);
  const [completion, setCompletion] = useState<CollectionJobResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/collections`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) return;
      const result = await response.json() as CollectionJobResponse;
      if (controller.signal.aborted || !result.status || result.status === "IDLE") return;
      if (result.status === "RUNNING" && !result.jobId) return;

      const restoredMode: WorkflowMode = result.classifyAfterCollection
        ? "collect-and-classify"
        : "collect";
      setWorkflowMode(restoredMode);
      setProgress(result);
      setPhase(result.phase ?? "COLLECTING");
      setStatus(result.status);

      if (result.status === "RUNNING" && result.jobId) {
        setJobId(result.jobId);
        return;
      }

      setCompletion(result);
      setPhase("COMPLETED");
      if (result.status === "FAILED") {
        setError(collectionErrorMessages[result.errorCode || ""] || "任务失败。请查看采集记录中的安全错误码。");
      }
      router.refresh();
    }).catch(() => undefined);
    return () => controller.abort();
  }, [accountId, router]);

  const poll = useCallback(async (
    id: string,
    signal: AbortSignal,
    expectsClassification: boolean,
  ) => {
    try {
      const response = await fetch(
        `/api/x-accounts/${encodeURIComponent(accountId)}/collections?jobId=${encodeURIComponent(id)}`,
        { cache: "no-store", signal },
      );
      const result = await response.json() as CollectionJobResponse;
      if (!response.ok || !result.status) {
        setError(collectionErrorMessages[result.code || ""] || "无法读取任务状态，请刷新后查看采集记录。");
        setStatus("FAILED");
        setPhase("COMPLETED");
        setJobId(null);
        router.refresh();
        return false;
      }

      if (result.status === "IDLE") {
        setStatus("idle");
        setJobId(null);
        return false;
      }

      setProgress(result);
      setPhase(result.phase ?? "COLLECTING");
      if (expectsClassification && result.classifyAfterCollection !== true) {
        setError(collectionErrorMessages.COLLECTOR_WORKFLOW_UNSUPPORTED);
        if (result.status === "RUNNING") {
          setStatus("RUNNING");
          return true;
        }
        setStatus(result.status === "SUCCESS" ? "PARTIAL" : result.status);
        setCompletion(result);
        setPhase("COMPLETED");
        setJobId(null);
        router.refresh();
        return false;
      }
      setStatus(result.status);
      if (result.status === "SUCCESS" || result.status === "PARTIAL") {
        setCompletion(result);
        setPhase("COMPLETED");
        setError(null);
        setJobId(null);
        router.refresh();
        return false;
      }
      if (result.status === "FAILED") {
        setError(collectionErrorMessages[result.errorCode || ""] || "任务失败。请查看采集记录中的安全错误码。");
        setPhase("COMPLETED");
        setCompletion(result);
        setJobId(null);
        router.refresh();
        return false;
      }
      return true;
    } catch {
      if (!signal.aborted) {
        setError("暂时无法读取任务状态。任务仍可能在 Collector 中继续运行，请刷新页面查看数据库记录。");
        setStatus("FAILED");
        setJobId(null);
      }
      return false;
    }
  }, [accountId, router]);

  useEffect(() => {
    if (!jobId || status !== "RUNNING") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expectsClassification = workflowMode === "collect-and-classify";
    const schedule = async () => {
      const keepPolling = await poll(jobId, controller.signal, expectsClassification);
      if (keepPolling && !controller.signal.aborted) {
        timer = setTimeout(() => void schedule(), 1_500);
      }
    };
    timer = setTimeout(() => void schedule(), 1_000);
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [jobId, poll, status, workflowMode]);

  const startCollection = async (classifyAfterCollection: boolean) => {
    const nextMode: WorkflowMode = classifyAfterCollection ? "collect-and-classify" : "collect";
    setWorkflowMode(nextMode);
    setStatus("starting");
    setPhase("COLLECTING");
    setError(null);
    setProgress(null);
    setCompletion(null);
    try {
      const response = await fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/collections`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ classifyAfterCollection }),
        cache: "no-store",
      });
      const result = await response.json() as CollectionJobResponse;
      if (!response.ok || !result.jobId) {
        setError(collectionErrorMessages[result.code || ""] || "无法启动任务，请稍后重试。");
        setStatus("FAILED");
        setPhase("COMPLETED");
        return;
      }
      setJobId(result.jobId);
      setStatus("RUNNING");
      setPhase(result.phase ?? "COLLECTING");
      if (classifyAfterCollection && result.classifyAfterCollection !== true) {
        setError(collectionErrorMessages.COLLECTOR_WORKFLOW_UNSUPPORTED);
      }
    } catch {
      setError(collectionErrorMessages.COLLECTION_SERVICE_UNAVAILABLE);
      setStatus("FAILED");
      setPhase("COMPLETED");
    }
  };

  const busy = status === "starting" || status === "RUNNING";
  const classificationClaimed = progress?.classificationClaimed ?? 0;
  const classificationProcessed = progress?.classificationProcessed ?? 0;
  const currentAction = workflowMode === "collect-and-classify";

  return (
    <div className="flex flex-col items-start gap-3">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => void startCollection(false)}
          disabled={busy}
        >
          {busy && !currentAction
            ? status === "starting" ? "正在启动…" : "正在采集…"
            : "采集 For You"}
        </Button>
        <Button
          type="button"
          onClick={() => void startCollection(true)}
          disabled={busy}
        >
          {busy && currentAction
            ? status === "starting"
              ? "正在启动…"
              : phase === "CLASSIFYING" ? "正在分类…" : "正在采集…"
            : "采集并分类"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        “采集并分类”会调用 Jev 并产生 API 用量；失败记录不会自动重试。
      </p>

      {busy ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {phase === "CLASSIFYING"
            ? classificationClaimed === 0
              ? `已采集 ${progress?.collectedCount ?? 0} 条，正在查找本次运行中待分类的帖子…`
              : `已采集 ${progress?.collectedCount ?? 0} 条；本次分类已处理 ${classificationProcessed} / ${classificationClaimed} 条，成功 ${progress?.classificationSucceeded ?? 0}，失败 ${progress?.classificationFailed ?? 0}。`
            : "正在采集 For You 信息流…"}
        </p>
      ) : null}

      {completion ? (
        <div className="space-y-1 text-sm text-muted-foreground" aria-live="polite">
          <p>最近一次运行采集到 {completion.collectedCount ?? 0} 条帖子。</p>
          {workflowMode === "collect-and-classify" ? (
            <p>
              本次运行分类：成功 {completion.classificationSucceeded ?? 0} 条，
              失败 {completion.classificationFailed ?? 0} 条。
              {completion.classifyAfterCollection === true && (completion.classificationClaimed ?? 0) === 0
                ? " 没有可领取的待分类帖子。"
                : ""}
            </p>
          ) : null}
          {completion.classificationFailureReasons?.length ? (
            <p>
              分类失败原因：{completion.classificationFailureReasons
                .map(({ code, count }) => `${code} × ${count}`)
                .join("，")}
            </p>
          ) : null}
          {completion.classificationErrorCode ? (
            <p>{collectionErrorMessages[completion.classificationErrorCode] || "分类任务未能完成。"}</p>
          ) : null}
          {status === "PARTIAL" ? (
            <p>帖子已完成采集；可使用账号卡片中的“分类待处理”或“重试失败”继续处理。</p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <Alert variant="destructive" className="max-w-xl">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
