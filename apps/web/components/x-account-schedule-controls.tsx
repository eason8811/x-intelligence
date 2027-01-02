"use client";

import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { CalendarClock, Pencil, Plus, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { HydrationSafeEffect } from "@/components/hydration-safe-effect";

interface ScheduleValue {
  id: string;
  enabled: boolean;
  cronExpression: string;
  timeZone: string;
  targetCount: number;
  classificationTargetCount: number;
  nextRunAt: Date | string | null;
  lastRunAt: Date | string | null;
}

interface ScheduleQuota {
  enabledPlanCount: number;
  collectionUsedPer15Minutes: string;
  classificationUsedPer15Minutes: string;
  collectionRemainingPer15Minutes: number;
  classificationRemainingPer15Minutes: number;
  collectionLimitPer15Minutes: number;
  classificationLimitPer15Minutes: number;
}

interface PlanDraft {
  scheduleId?: string;
  enabled: boolean;
  cronExpression: string;
  timeZone: string;
  targetCount: number;
  classificationTargetCount: number;
  advanced: boolean;
}

const schedulePresets = [
  { value: "*/15 * * * *", label: "每 15 分钟" },
  { value: "*/30 * * * *", label: "每 30 分钟" },
  { value: "0 * * * *", label: "每小时" },
  { value: "0 */6 * * *", label: "每 6 小时" },
  { value: "0 8 * * *", label: "每天 08:00" },
  { value: "0 8 * * 1-5", label: "工作日 08:00" },
];

const targetChoices = [5, 10, 20, 35, 50, 60];
const classificationChoices = [0, 5, 10, 15, 20, 25];
const cronPartLabels = ["分", "时", "日", "月", "周"];
const cronPartDescriptions = ["分钟", "小时", "日", "月份", "星期"];
const cronPartMasks = ["*/15", "*", "*", "*", "*"];

function cronMaskSuffix(value: string, mask: string): string {
  if (!value) return mask;
  const token = "(?:\\*|\\d+(?:-\\d+)?)(?:/\\d+)?";
  if (new RegExp(`^(?:${token})(?:,(?:${token}))*$`).test(value)) return "";
  if (mask.startsWith(value)) return mask.slice(value.length);
  if (value.endsWith("/") || value.endsWith("-")) return "n";
  if (value.endsWith(",")) return "*";
  return "";
}

const errorMessages: Record<string, string> = {
  ACCOUNT_NOT_FOUND: "找不到这个已连接账号。",
  ACCOUNT_OR_SCHEDULE_NOT_FOUND: "计划不存在或已被删除，请刷新后重试。",
  COLLECTION_SCHEDULE_DELETE_FAILED: "删除计划失败，请稍后重试。",
  COLLECTION_SCHEDULE_SAVE_FAILED: "保存计划失败，请稍后重试。",
  COLLECTION_SCHEDULE_SERVICE_UNAVAILABLE: "调度服务暂时不可用，请稍后重试。",
  COLLECTION_SCHEDULE_READ_FAILED: "读取计划失败，请稍后重试。",
  DATABASE_CONFIG_MISSING: "服务端数据库未配置。",
  INVALID_CRON_EXPRESSION: "请输入有效的五字段 CRON 表达式。",
  INVALID_TIME_ZONE: "时区无效，请使用 IANA 时区名称。",
  SCHEDULE_INTERVAL_TOO_SHORT: "该计划包含短于 15 分钟的触发间隔。",
  SCHEDULE_SHARED_COLLECTION_LIMIT_EXCEEDED: "所有已启用计划合计超过每 15 分钟 60 条的采集额度。",
  SCHEDULE_SHARED_CLASSIFICATION_LIMIT_EXCEEDED: "所有已启用计划合计超过每 15 分钟 25 条的分类额度。",
};

function emptyDraft(): PlanDraft {
  return {
    enabled: false,
    cronExpression: schedulePresets[0]?.value ?? "*/15 * * * *",
    timeZone: "UTC",
    targetCount: 20,
    classificationTargetCount: 0,
    advanced: false,
  };
}

function formatScheduledDate(value: Date | string | null, timeZone: string): string {
  if (!value) return "未安排";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function scheduleLabel(expression: string): string {
  return schedulePresets.find((preset) => preset.value === expression)?.label ?? "自定义 CRON";
}

function previewErrorMessage(code: string | undefined): string {
  return errorMessages[code ?? ""] ?? "无法计算计划时间，请检查表达式和时区。";
}

function CronExpressionMask({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const parts = value.trim().split(/\s+/).slice(0, 5);
  while (parts.length < 5) parts.push("");

  function updatePart(index: number, nextValue: string) {
    if (!/^[\d*/,-]*$/.test(nextValue) || nextValue.length > 20) return;
    const nextParts = [...parts];
    nextParts[index] = nextValue;
    onChange(nextParts.join(" "));
  }

  function pasteExpression(event: ClipboardEvent<HTMLInputElement>) {
    const pastedParts = event.clipboardData.getData("text").trim().split(/\s+/);
    if (pastedParts.length !== 5 || pastedParts.some((part) => !/^[\d*/,-]{1,20}$/.test(part))) return;
    event.preventDefault();
    onChange(pastedParts.join(" "));
    inputRefs.current[4]?.focus();
  }

  return (
    <div
      role="group"
      aria-label="CRON 表达式"
      className="grid h-11 grid-cols-5 overflow-hidden rounded-md border border-input bg-background shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
    >
      {parts.map((part, index) => (
        <label
          key={cronPartLabels[index]}
          className={`relative flex min-w-0 items-center justify-center ${index < parts.length - 1 ? "border-r border-input" : ""}`}
        >
          <span className="pointer-events-none absolute top-0.5 text-[9px] font-medium leading-none text-muted-foreground/75">
            {cronPartLabels[index]}
          </span>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 pt-2 text-center font-mono text-sm leading-none whitespace-pre"
          >
            {part ? <span>{part}</span> : null}
            <span className="text-muted-foreground/45">{cronMaskSuffix(part, cronPartMasks[index] ?? "*")}</span>
          </span>
          <Input
            ref={(element) => { inputRefs.current[index] = element; }}
            aria-label={cronPartDescriptions[index]}
            value={part}
            onChange={(event) => updatePart(index, event.target.value)}
            onPaste={pasteExpression}
            onKeyDown={(event) => {
              if (event.key === " " || event.key === "ArrowRight" && event.currentTarget.selectionStart === event.currentTarget.value.length) {
                event.preventDefault();
                inputRefs.current[Math.min(index + 1, parts.length - 1)]?.focus();
              }
              if (event.key === "ArrowLeft" && event.currentTarget.selectionStart === 0) {
                event.preventDefault();
                inputRefs.current[Math.max(index - 1, 0)]?.focus();
              }
            }}
            spellCheck={false}
            autoComplete="off"
            className="h-full min-w-0 rounded-none border-0 bg-transparent px-0.5 pt-3 text-center font-mono text-sm text-transparent caret-foreground selection:bg-transparent shadow-none outline-none focus-visible:border-transparent focus-visible:ring-0"
          />
        </label>
      ))}
    </div>
  );
}

export function XAccountScheduleControls({
  accountId,
  initialSchedules,
}: {
  accountId: string;
  initialSchedules: ScheduleValue[];
}) {
  const [schedules, setSchedules] = useState(initialSchedules);
  const [quota, setQuota] = useState<ScheduleQuota | null>(null);
  const [quotaLoadError, setQuotaLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<PlanDraft>(emptyDraft);
  const [editorOpen, setEditorOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ScheduleValue | null>(null);
  const [previewRuns, setPreviewRuns] = useState<string[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/schedule`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json() as { schedules?: ScheduleValue[]; quota?: ScheduleQuota };
      if (response.ok && result.schedules && result.quota) {
        setSchedules(result.schedules);
        setQuota(result.quota);
        setQuotaLoadError(null);
      } else if (!controller.signal.aborted) {
        setQuotaLoadError(errorMessages[(result as { code?: string }).code ?? ""] ?? "共享额度暂时无法读取。");
      }
    }).catch(() => {
      if (!controller.signal.aborted) setQuotaLoadError("共享额度暂时无法读取。");
    });
    return () => controller.abort();
  }, [accountId]);

  useEffect(() => {
    if (!editorOpen) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setPreviewLoading(true);
      setPreviewError(null);
      const query = new URLSearchParams({
        preview: "1",
        cronExpression: draft.cronExpression,
        timeZone: draft.timeZone,
      });
      void fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/schedule?${query}`, {
        cache: "no-store",
        signal: controller.signal,
      }).then(async (response) => {
        const result = await response.json() as { code?: string; upcomingRuns?: string[] };
        if (!response.ok || !result.upcomingRuns) {
          setPreviewRuns([]);
          setPreviewError(previewErrorMessage(result.code));
          return;
        }
        setPreviewRuns(result.upcomingRuns);
      }).catch(() => {
        if (!controller.signal.aborted) {
          setPreviewRuns([]);
          setPreviewError("无法连接调度服务，稍后会自动重试。");
        }
      }).finally(() => {
        if (!controller.signal.aborted) setPreviewLoading(false);
      });
    }, 300);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [accountId, draft.cronExpression, draft.timeZone, editorOpen]);

  function refreshFromResponse(result: {
    schedules?: ScheduleValue[];
    quota?: ScheduleQuota;
  }) {
    if (result.schedules) setSchedules(result.schedules);
    if (result.quota) {
      setQuota(result.quota);
      setQuotaLoadError(null);
    }
  }

  function createPlan() {
    setDraft(emptyDraft());
    setError(null);
    setNotice(null);
    setEditorOpen(true);
  }

  function editPlan(schedule: ScheduleValue) {
    setDraft({
      scheduleId: schedule.id,
      enabled: schedule.enabled,
      cronExpression: schedule.cronExpression.trim().replace(/\s+/g, " "),
      timeZone: schedule.timeZone,
      targetCount: schedule.targetCount,
      classificationTargetCount: schedule.classificationTargetCount,
      advanced: schedule.timeZone !== "UTC" || !schedulePresets.some((preset) => preset.value === schedule.cronExpression),
    });
    setError(null);
    setNotice(null);
    setEditorOpen(true);
  }

  function updateDraft(update: Partial<PlanDraft>) {
    setDraft((current) => ({ ...current, ...update }));
  }

  function setAdvanced(advanced: boolean) {
    setDraft((current) => {
      const knownPreset = schedulePresets.some((preset) => preset.value === current.cronExpression);
      return {
        ...current,
        advanced,
        cronExpression: !advanced && !knownPreset
          ? schedulePresets[0]?.value ?? "*/15 * * * *"
          : current.cronExpression,
      };
    });
  }

  async function savePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (
      !Number.isInteger(draft.targetCount) || draft.targetCount < 1 || draft.targetCount > 60 ||
      !Number.isInteger(draft.classificationTargetCount) || draft.classificationTargetCount < 0 || draft.classificationTargetCount > 25
    ) {
      setError("采集数量需为 1–60，分类数量需为 0–25 的整数。");
      return;
    }
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/schedule`, {
        method: draft.scheduleId ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(draft.scheduleId ? { scheduleId: draft.scheduleId } : {}),
          enabled: draft.enabled,
          cronExpression: draft.cronExpression,
          timeZone: draft.timeZone,
          targetCount: draft.targetCount,
          classificationTargetCount: draft.classificationTargetCount,
        }),
        cache: "no-store",
      });
      const result = await response.json() as {
        code?: string;
        schedule?: ScheduleValue;
        schedules?: ScheduleValue[];
        quota?: ScheduleQuota;
      };
      if (!response.ok || !result.schedule) {
        setError(errorMessages[result.code ?? ""] ?? "保存计划失败，请稍后重试。");
        return;
      }
      refreshFromResponse(result);
      setEditorOpen(false);
      setNotice(draft.scheduleId ? "计划已更新。" : "计划已创建。");
    } catch {
      setError("保存计划失败，请检查网络后重试。");
    } finally {
      setPending(false);
    }
  }

  async function deletePlan() {
    if (!deleteTarget || pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/schedule`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scheduleId: deleteTarget.id }),
        cache: "no-store",
      });
      const result = await response.json() as {
        code?: string;
        deleted?: boolean;
        schedules?: ScheduleValue[];
        quota?: ScheduleQuota;
      };
      if (!response.ok || !result.deleted) {
        setError(errorMessages[result.code ?? ""] ?? "删除计划失败，请稍后重试。");
        return;
      }
      refreshFromResponse(result);
      setDeleteTarget(null);
      setNotice("计划已删除。");
    } catch {
      setError("删除计划失败，请检查网络后重试。");
    } finally {
      setPending(false);
    }
  }

  const frequency = schedulePresets.find((preset) => preset.value === draft.cronExpression)?.value ?? schedulePresets[0]?.value ?? "*/15 * * * *";

  return (
    <HydrationSafeEffect
      asChild
      inView
      fade
      slide={{ direction: "up", offset: 8 }}
      blur={{ initialBlur: 1 }}
    >
      <Card className="w-full bg-muted/20">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <CardTitle className="text-base">自动采集计划</CardTitle>
            <CardDescription>
              可为此账号建立多个计划；同一工具用户的自动启动间隔仍至少为 15 分钟。
            </CardDescription>
          </div>
          <Button type="button" size="sm" onClick={createPlan}>
            <Plus data-icon="inline-start" />
            创建计划
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-3 rounded-lg border bg-background/70 p-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">采集额度 · 每 15 分钟平均</span>
              <span className="font-medium tabular-nums">
                {quota ? `${quota.collectionUsedPer15Minutes} / ${quota.collectionLimitPer15Minutes} 条` : quotaLoadError ? "暂不可用" : "正在计算…"}
                {quota ? <span className="ml-2 text-xs text-muted-foreground">剩余整数额度 {quota.collectionRemainingPer15Minutes} 条</span> : null}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">分类额度 · 每 15 分钟平均</span>
              <span className="font-medium tabular-nums">
                {quota ? `${quota.classificationUsedPer15Minutes} / ${quota.classificationLimitPer15Minutes} 条` : quotaLoadError ? "暂不可用" : "正在计算…"}
                {quota ? <span className="ml-2 text-xs text-muted-foreground">剩余整数额度 {quota.classificationRemainingPer15Minutes} 条</span> : null}
              </span>
            </div>
          </div>

          <div className="rounded-lg border bg-background">
            {schedules.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>计划</TableHead>
                    <TableHead>每次采集</TableHead>
                    <TableHead>每次分类</TableHead>
                    <TableHead>下次运行</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {schedules.map((schedule, index) => (
                    <TableRow key={schedule.id}>
                      <TableCell className="min-w-44">
                        <div className="flex flex-col items-start gap-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium">计划 {index + 1}</span>
                            <Badge variant={schedule.enabled ? "secondary" : "outline"}>
                              {schedule.enabled ? "运行中" : "已暂停"}
                            </Badge>
                          </div>
                          <span className="text-xs text-muted-foreground">{scheduleLabel(schedule.cronExpression)}</span>
                          {!schedulePresets.some((preset) => preset.value === schedule.cronExpression) ? (
                            <code className="text-xs text-muted-foreground">{schedule.cronExpression}</code>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="tabular-nums">{schedule.targetCount} 条</TableCell>
                      <TableCell className="tabular-nums">
                        {schedule.classificationTargetCount === 0 ? "关闭" : `${schedule.classificationTargetCount} 条`}
                      </TableCell>
                      <TableCell className="min-w-48">
                        <div className="flex flex-col gap-1">
                          <span>{schedule.enabled ? formatScheduledDate(schedule.nextRunAt, schedule.timeZone) : "已暂停"}</span>
                          <span className="text-xs text-muted-foreground">
                            {schedule.timeZone} · 上次运行 {formatScheduledDate(schedule.lastRunAt, schedule.timeZone)}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          <Button type="button" variant="outline" size="sm" onClick={() => editPlan(schedule)}>
                            <Pencil data-icon="inline-start" />
                            编辑
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`删除计划 ${index + 1}`}
                            onClick={() => setDeleteTarget(schedule)}
                          >
                            <Trash2 />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <div className="flex flex-col items-center gap-3 px-5 py-8 text-center">
                <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <CalendarClock className="size-5" />
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-medium">还没有自动采集计划</p>
                  <p className="text-sm text-muted-foreground">创建计划后，可在同一张表中管理启用状态和每次处理数量。</p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={createPlan}>
                  <Plus data-icon="inline-start" />
                  创建第一个计划
                </Button>
              </div>
            )}
          </div>

          <p className="text-xs leading-5 text-muted-foreground">
            共享额度按已启用计划的“每次数量 × 15 ÷ CRON 平均间隔分钟数”精确累计；可新增整数额度向下取整。每个计划最多采集 60 条、分类 25 条，CRON 任意连续触发间隔不得短于 15 分钟。实际启动可能晚于计划时间，系统会合并错过的触发。
          </p>

          {quotaLoadError ? (
            <Alert variant="destructive" role="alert">
              <AlertTitle>共享额度暂不可用</AlertTitle>
              <AlertDescription>{quotaLoadError}</AlertDescription>
            </Alert>
          ) : null}

          {error && !editorOpen && !deleteTarget ? (
            <Alert variant="destructive" role="alert">
              <AlertTitle>计划操作失败</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {notice ? (
            <Alert role="status">
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>

        <AlertDialog open={editorOpen} onOpenChange={(open) => { if (!pending) setEditorOpen(open); }}>
          <AlertDialogContent size="default" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
            <AlertDialogHeader>
              <AlertDialogTitle>{draft.scheduleId ? "编辑自动采集计划" : "创建自动采集计划"}</AlertDialogTitle>
              <AlertDialogDescription>
                为此 X 账号设置运行频率和每次处理数量；共享额度只统计已启用的计划。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <form className="flex flex-col gap-5" onSubmit={(event) => void savePlan(event)}>
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor={`schedule-frequency-${accountId}`}>运行频率</FieldLabel>
                  {draft.advanced ? (
                    <CronExpressionMask
                      value={draft.cronExpression}
                      onChange={(cronExpression) => updateDraft({ cronExpression })}
                    />
                  ) : (
                    <Select
                      value={frequency}
                      onValueChange={(value) => {
                        if (typeof value === "string") updateDraft({ cronExpression: value });
                      }}
                    >
                      <SelectTrigger id={`schedule-frequency-${accountId}`} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {schedulePresets.map((preset) => (
                          <SelectItem key={preset.value} value={preset.value}>{preset.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </Field>

                <Field>
                  <FieldLabel htmlFor={`schedule-target-${accountId}`}>每次采集帖子数</FieldLabel>
                  {draft.advanced ? (
                    <Input
                      id={`schedule-target-${accountId}`}
                      type="number"
                      min={1}
                      max={60}
                      step={1}
                      value={draft.targetCount}
                      onChange={(event) => updateDraft({ targetCount: Number(event.target.value) })}
                    />
                  ) : (
                    <Select
                      value={String(draft.targetCount)}
                      onValueChange={(value) => { if (typeof value === "string") updateDraft({ targetCount: Number(value) }); }}
                    >
                      <SelectTrigger id={`schedule-target-${accountId}`} className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {targetChoices.map((count) => <SelectItem key={count} value={String(count)}>{count} 条</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                </Field>

                <Field>
                  <FieldLabel htmlFor={`schedule-classify-${accountId}`}>每次自动分类新帖子</FieldLabel>
                  {draft.advanced ? (
                    <Input
                      id={`schedule-classify-${accountId}`}
                      type="number"
                      min={0}
                      max={25}
                      step={1}
                      value={draft.classificationTargetCount}
                      onChange={(event) => updateDraft({ classificationTargetCount: Number(event.target.value) })}
                    />
                  ) : (
                    <Select
                      value={String(draft.classificationTargetCount)}
                      onValueChange={(value) => { if (typeof value === "string") updateDraft({ classificationTargetCount: Number(value) }); }}
                    >
                      <SelectTrigger id={`schedule-classify-${accountId}`} className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {classificationChoices.map((count) => (
                          <SelectItem key={count} value={String(count)}>{count === 0 ? "关闭自动分类" : `${count} 条`}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </Field>

                {draft.advanced ? (
                  <Field>
                    <FieldLabel htmlFor={`schedule-timezone-${accountId}`}>时区（IANA）</FieldLabel>
                    <Input
                      id={`schedule-timezone-${accountId}`}
                      value={draft.timeZone}
                      onChange={(event) => updateDraft({ timeZone: event.target.value })}
                      maxLength={64}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="例如 Europe/Berlin"
                    />
                  </Field>
                ) : null}
              </FieldGroup>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border bg-muted/20 p-3">
                <label htmlFor={`schedule-advanced-${accountId}`} className="flex cursor-pointer select-none flex-col gap-1">
                  <span className="text-sm font-medium">高级设置</span>
                  <p className="text-xs text-muted-foreground">编辑 CRON 五字段、时区和精确数量</p>
                </label>
                <Switch
                  id={`schedule-advanced-${accountId}`}
                  checked={draft.advanced}
                  onCheckedChange={setAdvanced}
                  aria-label="高级设置"
                  className="cursor-pointer select-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border p-3 select-none">
                <label htmlFor={`schedule-enabled-${accountId}`} className="flex cursor-pointer flex-col gap-1">
                  <span className="text-sm font-medium">启用此计划</span>
                  <p className="text-xs text-muted-foreground">暂停的计划不占用共享运行额度</p>
                </label>
                <Switch
                  id={`schedule-enabled-${accountId}`}
                  checked={draft.enabled}
                  onCheckedChange={(enabled) => updateDraft({ enabled })}
                  aria-label="启用自动采集计划"
                  className="cursor-pointer select-none"
                />
              </div>

              <section aria-live="polite" className="rounded-lg border bg-muted/20 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">预计运行时间</h3>
                  <span className="text-xs text-muted-foreground">时区：{draft.timeZone || "待填写"}</span>
                </div>
                {previewLoading ? (
                  <div role="status" aria-label="正在计算预计运行时间" className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                    {Array.from({ length: 5 }, (_, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <Skeleton className="h-4 w-4 motion-reduce:animate-none" />
                        <Skeleton className={`h-4 max-w-full ${index % 2 === 0 ? "w-36" : "w-28"} motion-reduce:animate-none`} />
                      </div>
                    ))}
                  </div>
                ) : previewError ? (
                  <p className="text-sm text-destructive">{previewError}</p>
                ) : (
                  <ol className="grid gap-1 text-sm tabular-nums sm:grid-cols-2">
                    {previewRuns.map((run, index) => (
                      <li key={run} className="flex gap-2">
                        <span className="w-4 text-muted-foreground">{index + 1}.</span>
                        <span>{formatScheduledDate(run, draft.timeZone)}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {error ? (
                <Alert variant="destructive" role="alert">
                  <AlertTitle>无法保存计划</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
              <AlertDialogFooter>
                <AlertDialogCancel type="button" disabled={pending}>取消</AlertDialogCancel>
                <Button type="submit" disabled={pending}>
                  {pending ? "正在保存…" : draft.scheduleId ? "保存更改" : "创建计划"}
                </Button>
              </AlertDialogFooter>
            </form>
          </AlertDialogContent>
        </AlertDialog>

        <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!pending && !open) setDeleteTarget(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>删除自动采集计划</DialogTitle>
              <DialogDescription>
                删除后该计划不会再触发采集，已完成的采集记录不会受影响。
              </DialogDescription>
            </DialogHeader>
            {deleteTarget ? (
              <div className="rounded-md border bg-muted/20 px-3 py-2 text-sm">
                {scheduleLabel(deleteTarget.cronExpression)} · 采集 {deleteTarget.targetCount} 条 · 分类 {deleteTarget.classificationTargetCount} 条
              </div>
            ) : null}
            {error ? (
              <Alert variant="destructive" role="alert">
                <AlertTitle>无法删除计划</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)} disabled={pending}>取消</Button>
              <Button type="button" variant="destructive" onClick={() => void deletePlan()} disabled={pending}>
                {pending ? "正在删除…" : "删除计划"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </Card>
    </HydrationSafeEffect>
  );
}
