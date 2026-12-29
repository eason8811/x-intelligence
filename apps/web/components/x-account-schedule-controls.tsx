"use client";

import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface ScheduleValue {
  enabled: boolean;
  cronExpression: string;
  timeZone: string;
  targetCount: number;
  classificationTargetCount: number;
  nextRunAt: Date | string | null;
  lastRunAt: Date | string | null;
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

function presetValue(expression: string): string {
  return schedulePresets.some((preset) => preset.value === expression)
    ? expression
    : "custom";
}

function formatScheduledDate(value: Date | string | null, timeZone: string): string {
  if (!value) return "未启用";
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

const errorMessages: Record<string, string> = {
  ACCOUNT_NOT_FOUND: "找不到这个已连接账号。",
  COLLECTION_SCHEDULE_SAVE_FAILED: "保存计划失败，请稍后重试。",
  COLLECTION_SCHEDULE_SERVICE_UNAVAILABLE: "调度服务暂时不可用，请稍后重试。",
  DATABASE_CONFIG_MISSING: "服务端数据库未配置。",
  INVALID_CRON_EXPRESSION: "请输入有效的五字段 CRON 表达式。",
  INVALID_TIME_ZONE: "时区无效，请使用 IANA 时区名称。",
  SCHEDULE_INTERVAL_TOO_SHORT: "该计划包含短于 15 分钟的触发间隔。",
};

export function XAccountScheduleControls({
  accountId,
  initialSchedule,
}: {
  accountId: string;
  initialSchedule: ScheduleValue | null;
}) {
  const [enabled, setEnabled] = useState(initialSchedule?.enabled ?? false);
  const [cronExpression, setCronExpression] = useState(
    initialSchedule?.cronExpression ?? "*/30 * * * *",
  );
  const [timeZone, setTimeZone] = useState(initialSchedule?.timeZone ?? "UTC");
  const [targetCount, setTargetCount] = useState(initialSchedule?.targetCount ?? 20);
  const [classificationTargetCount, setClassificationTargetCount] = useState(
    initialSchedule?.classificationTargetCount ?? 0,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [nextRunAt, setNextRunAt] = useState(initialSchedule?.nextRunAt ?? null);

  async function save() {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/x-accounts/${encodeURIComponent(accountId)}/schedule`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enabled,
          cronExpression,
          timeZone,
          targetCount,
          classificationTargetCount,
        }),
        cache: "no-store",
      });
      const result = await response.json() as {
        code?: string;
        schedule?: ScheduleValue;
      };
      if (!response.ok || !result.schedule) {
        setError(errorMessages[result.code ?? ""] ?? "保存计划失败，请稍后重试。");
        return;
      }
      setNextRunAt(result.schedule.nextRunAt);
      setNotice(enabled ? "自动采集计划已保存。" : "自动采集计划已暂停。");
    } catch {
      setError("保存计划失败，请检查网络后重试。");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="w-full bg-muted/20">
      <CardHeader>
        <CardTitle className="text-base">自动采集计划</CardTitle>
        <CardDescription>
          按此 X 账号保存计划；同一工具用户的自动启动间隔至少为 15 分钟。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <FieldGroup className="grid gap-4 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`schedule-preset-${accountId}`}>运行频率</FieldLabel>
            <Select
              value={presetValue(cronExpression)}
              onValueChange={(value) => {
                if (typeof value === "string" && value !== "custom") {
                  setCronExpression(value);
                }
              }}
            >
              <SelectTrigger id={`schedule-preset-${accountId}`} className="w-full">
                <SelectValue placeholder="选择运行频率" />
              </SelectTrigger>
              <SelectContent>
                {schedulePresets.map((preset) => (
                  <SelectItem key={preset.value} value={preset.value}>
                    {preset.label}
                  </SelectItem>
                ))}
                <SelectItem value="custom">自定义 CRON</SelectItem>
              </SelectContent>
            </Select>
          </Field>

          <Field>
            <FieldLabel htmlFor={`schedule-cron-${accountId}`}>CRON 表达式（分 时 日 月 周）</FieldLabel>
            <Input
              id={`schedule-cron-${accountId}`}
              value={cronExpression}
              onChange={(event) => setCronExpression(event.target.value)}
              maxLength={128}
              spellCheck={false}
              className="font-mono"
            />
          </Field>

          <Field>
            <FieldLabel htmlFor={`schedule-target-${accountId}`}>每次采集帖子数</FieldLabel>
            <Select
              value={String(targetCount)}
              onValueChange={(value) => {
                if (typeof value === "string") setTargetCount(Number(value));
              }}
            >
              <SelectTrigger id={`schedule-target-${accountId}`} className="w-full">
                <SelectValue placeholder="选择帖子数" />
              </SelectTrigger>
              <SelectContent>
                {targetChoices.map((count) => (
                  <SelectItem key={count} value={String(count)}>{count} 条</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field>
            <FieldLabel htmlFor={`schedule-classify-${accountId}`}>每次自动分类新帖子</FieldLabel>
            <Select
              value={String(classificationTargetCount)}
              onValueChange={(value) => {
                if (typeof value === "string") setClassificationTargetCount(Number(value));
              }}
            >
              <SelectTrigger id={`schedule-classify-${accountId}`} className="w-full">
                <SelectValue placeholder="选择分类数量" />
              </SelectTrigger>
              <SelectContent>
                {classificationChoices.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {count === 0 ? "关闭自动分类" : `${count} 条`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field>
          <FieldLabel htmlFor={`schedule-timezone-${accountId}`}>时区（默认 UTC）</FieldLabel>
            <Input
              id={`schedule-timezone-${accountId}`}
              value={timeZone}
              onChange={(event) => setTimeZone(event.target.value)}
              maxLength={64}
              spellCheck={false}
              placeholder="例如 Europe/Berlin"
            />
          </Field>
        </FieldGroup>

        <p className="text-xs leading-5 text-muted-foreground">
          单次采集最多 60 条；自动分类最多 25 条。实际启动可能晚于计划时间，系统会合并错过的触发，不补发积压任务。CRON 的日和周字段不能同时指定具体值。
        </p>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {enabled ? `下次计划时间：${formatScheduledDate(nextRunAt, timeZone)}（${timeZone}）` : "自动采集当前已暂停。"}
        </p>

        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>无法保存计划</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {notice ? (
          <Alert role="status">
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="size-4 accent-primary"
            />
            启用自动采集
          </label>
          <Button type="button" onClick={() => void save()} disabled={pending}>
            {pending ? "正在保存…" : "保存计划"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
