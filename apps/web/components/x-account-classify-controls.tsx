"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { XAccountClassificationCounts } from "@x-intelligence/db";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

type Mode = "pending" | "failed";
type JobStatus = "idle" | "starting" | "RUNNING" | "SUCCESS" | "PARTIAL" | "FAILED";

interface ClassificationJobResponse {
  jobId?: string;
  status?: "RUNNING" | "SUCCESS" | "PARTIAL" | "FAILED" | "IDLE";
  mode?: Mode;
  claimed?: number;
  processed?: number;
  classified?: number;
  failed?: number;
  failureReasons?: Array<{ code: string; count: number }>;
  remainingCounts?: XAccountClassificationCounts;
  errorCode?: string;
  code?: string;
}

const errorMessages: Record<string, string> = {
  ACCOUNT_NOT_FOUND: "找不到这个已连接账号。",
  CLASSIFICATION_ALREADY_RUNNING: "该账号已有采集或分类任务正在运行。",
  CLASSIFICATION_JOB_FAILED: "分类任务未能完成，请稍后重试。",
  MONTHLY_CLASSIFICATION_LIMIT_REACHED: "本月分类请求额度已用完；待处理帖子会保留，下个 UTC 月份可继续分类。",
  CLASSIFICATION_JOB_NOT_FOUND: "找不到分类任务，请刷新页面查看最新状态。",
  CLASSIFICATION_SERVICE_UNAVAILABLE: "分类服务暂时不可用，请稍后重试。",
  CLASSIFIER_CONFIGURATION_INVALID: "Jev 模型配置无效，请检查 Collector 配置。",
  DATABASE_CONFIG_MISSING: "Collector 未配置数据库连接。",
  JEV_API_KEY_MISSING: "Collector 尚未配置 Jev API Key。",
};

export function XAccountClassifyControls({
  accountId,
  counts,
}: {
  accountId: string;
  counts: XAccountClassificationCounts;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<JobStatus>("idle");
  const [mode, setMode] = useState<Mode | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ClassificationJobResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/classifications`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) return;
      const result = await response.json() as ClassificationJobResponse;
      if (result.status === "RUNNING" && result.jobId && !controller.signal.aborted) {
        setMode(result.mode ?? "pending");
        setProgress(result);
        setJobId(result.jobId);
        setStatus("RUNNING");
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [accountId]);

  const poll = useCallback(async (id: string, signal: AbortSignal) => {
    try {
      const response = await fetch(
        `/api/x-accounts/${encodeURIComponent(accountId)}/classifications?jobId=${encodeURIComponent(id)}`,
        { cache: "no-store", signal },
      );
      const result = await response.json() as ClassificationJobResponse;
      if (!response.ok || !result.status) {
        setError(errorMessages[result.code ?? ""] ?? "无法读取分类进度，请刷新页面查看当前状态。");
        setStatus("FAILED");
        setJobId(null);
        return false;
      }
      setProgress(result);
      if (result.status === "IDLE") {
        setStatus("idle");
        setJobId(null);
        return false;
      }
      setStatus(result.status);
      if (result.status === "SUCCESS" || result.status === "PARTIAL") {
        setError(result.errorCode ? errorMessages[result.errorCode] ?? null : null);
        setJobId(null);
        router.refresh();
        return false;
      }
      if (result.status === "FAILED") {
        setError(errorMessages[result.errorCode ?? ""] ?? "分类任务未能完成，请稍后重试。");
        setJobId(null);
        router.refresh();
        return false;
      }
      return true;
    } catch {
      if (!signal.aborted) {
        setError("暂时无法读取分类进度，请稍后刷新页面。任务仍可能在 Collector 中继续运行。");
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
    const schedule = async () => {
      const keepPolling = await poll(jobId, controller.signal);
      if (keepPolling && !controller.signal.aborted) {
        timer = setTimeout(() => void schedule(), 1_500);
      }
    };
    timer = setTimeout(() => void schedule(), 700);
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [jobId, poll, status]);

  const start = async (nextMode: Mode) => {
    setMode(nextMode);
    setStatus("starting");
    setError(null);
    setProgress(null);
    try {
      const response = await fetch(
        `/api/x-accounts/${encodeURIComponent(accountId)}/classifications`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: nextMode }),
          cache: "no-store",
        },
      );
      const result = await response.json() as ClassificationJobResponse;
      if (!response.ok || !result.jobId) {
        setError(errorMessages[result.code ?? ""] ?? "无法启动分类任务，请稍后重试。");
        setStatus("FAILED");
        return;
      }
      setJobId(result.jobId);
      setStatus("RUNNING");
    } catch {
      setError(errorMessages.CLASSIFICATION_SERVICE_UNAVAILABLE);
      setStatus("FAILED");
    }
  };

  const busy = status === "starting" || status === "RUNNING";
  const buttonLabel = status === "starting"
    ? "正在启动…"
    : status === "RUNNING"
      ? "分类中…"
      : undefined;
  const activeCount = mode === "failed" ? counts.FAILED : counts.PENDING;

  return (
    <div className="flex flex-col items-start gap-3">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => void start("pending")}
          disabled={busy || counts.PENDING === 0}
        >
          {busy && mode === "pending" ? buttonLabel : `分类待处理 ${counts.PENDING}`}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void start("failed")}
          disabled={busy || counts.FAILED === 0}
        >
          {busy && mode === "failed" ? buttonLabel : `重试失败 ${counts.FAILED}`}
        </Button>
      </div>

      {busy ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          已处理 {progress?.processed ?? 0} / {progress?.claimed ?? "…"} 条，成功 {progress?.classified ?? 0}，失败 {progress?.failed ?? 0}。
          {progress?.claimed === 0 ? ` 当前账号还有 ${activeCount} 条符合条件。` : ""}
        </p>
      ) : null}

      {(status === "SUCCESS" || status === "PARTIAL") && progress ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          本批处理 {progress.claimed ?? 0} 条，成功 {progress.classified ?? 0}，失败 {progress.failed ?? 0}。
          {progress.remainingCounts
            ? ` 剩余待分类 ${progress.remainingCounts.PENDING} 条、失败 ${progress.remainingCounts.FAILED} 条。`
            : ""}
          {progress.failureReasons?.length
            ? ` 失败原因：${progress.failureReasons.map(({ code, count: total }) => `${code} × ${total}`).join("，")}`
            : ""}
        </p>
      ) : null}

      {error ? (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
