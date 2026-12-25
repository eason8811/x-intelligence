"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type BindingPhase =
  | "idle"
  | "STARTING"
  | "READY"
  | "CHECKING"
  | "CHECKED"
  | "CONFIRMING"
  | "CANCELLING"
  | "COMPLETED"
  | "CANCELLED"
  | "FAILED"
  | "CLEANUP_FAILED"
  | "error";

interface BindingStartResponse {
  bindingId: string;
  viewerUrl: string;
}

interface BindingActionResponse {
  status?: string;
  username?: string;
  code?: string;
}

const errorMessages: Record<string, string> = {
  INVALID_ORIGIN: "请求来源校验失败，请刷新页面后重试。",
  UNAUTHENTICATED: "登录状态已过期，请重新登录。",
  BINDING_SERVICE_UNAVAILABLE: "远程浏览器服务暂时不可用，请稍后重试。",
  BINDING_ALREADY_ACTIVE: "已有一个绑定会话正在运行，请先完成或取消它。",
  BROWSER_UNAVAILABLE: "远程浏览器无法启动，请稍后重试。",
  VIEWER_START_FAILED: "远程浏览器 Viewer 未能启动，请稍后重试。",
  BINDING_NOT_READY: "远程浏览器还在启动，请稍后再试。",
  BINDING_NOT_CHECKED: "请先检查 X 登录状态。",
  BINDING_BUSY: "绑定操作正在处理中，请稍后重试。",
  BINDING_BROWSER_UNAVAILABLE: "无法读取远程浏览器状态，请重新启动绑定。",
  BINDING_CLEANUP_FAILED: "临时 Sandbox 清理尚未完成；系统会在后续操作时重试。",
  OPEN_X_HOME: "请在远程浏览器完成登录并进入 X 首页，再点击检查登录。",
  LOGIN_INCOMPLETE: "X 登录尚未完成，或会话 Cookie 尚未就绪。",
  X_VIEWER_UNAVAILABLE: "X 暂时无法确认当前登录账号，请稍后重试。",
  X_VIEWER_IDENTITY_MISSING: "无法从 X 响应中识别当前账号，请重新登录后重试。",
  X_ACCOUNT_CHECK_FAILED: "X 账号校验失败，请确认已登录并进入首页。",
  ACCOUNT_CHANGED: "确认期间检测到账号发生变化，请重新检查登录。",
  X_ACCOUNT_ALREADY_BOUND: "这个 X 账号已绑定到另一个工具账号。",
  SERVER_CONFIGURATION_MISSING: "服务端绑定配置不完整，请联系管理员。",
  X_ACCOUNT_SAVE_FAILED: "账号会话未能安全保存，请重试。",
  BINDING_EXPIRED: "绑定会话已超时，请重新启动。",
  CANCELLED: "已取消绑定。",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function responseCode(payload: unknown): string {
  return isObject(payload) && typeof payload.code === "string"
    ? payload.code
    : "BINDING_SERVICE_UNAVAILABLE";
}

async function bindingAction(bindingId: string, action: string): Promise<BindingActionResponse> {
  const response = await fetch(`/api/x-accounts/bindings/${bindingId}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
    cache: "no-store",
  });
  const payload = await readPayload(response);
  if (!response.ok || !isObject(payload)) throw new Error(responseCode(payload));
  return payload as BindingActionResponse;
}

export function XAccountBinding() {
  const router = useRouter();
  const [phase, setPhase] = useState<BindingPhase>("idle");
  const [bindingId, setBindingId] = useState<string | null>(null);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [username, setUsername] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [accountConnected, setAccountConnected] = useState(false);

  const pollStartingBinding = useCallback(async (id: string) => {
    try {
      const result = await bindingAction(id, "status");
      if (result.status === "READY") {
        setCode(null);
        setPhase("READY");
      } else if (result.status === "FAILED" || result.status === "CANCELLED") {
        setCode(result.code ?? (result.status === "FAILED" ? "BROWSER_UNAVAILABLE" : "CANCELLED"));
        setPhase(result.status);
        setViewerUrl(null);
      } else if (result.status === "CLEANUP_FAILED") {
        setCode(result.code ?? "BINDING_CLEANUP_FAILED");
        setPhase("CLEANUP_FAILED");
        setViewerUrl(null);
      }
    } catch (error) {
      setCode(error instanceof Error ? error.message : "BINDING_SERVICE_UNAVAILABLE");
    }
  }, []);

  useEffect(() => {
    if (!bindingId || phase !== "STARTING") return;
    let stopped = false;
    const poll = () => {
      if (!stopped) void pollStartingBinding(bindingId);
    };
    poll();
    const timer = window.setInterval(poll, 2_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [bindingId, phase, pollStartingBinding]);

  const start = useCallback(async () => {
    setPhase("STARTING");
    setBindingId(null);
    setViewerUrl(null);
    setUsername(null);
    setCode(null);
    setAccountConnected(false);
    try {
      const response = await fetch("/api/x-accounts/bindings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        cache: "no-store",
      });
      const payload = await readPayload(response);
      if (!response.ok) {
        if (isObject(payload) && payload.code === "BINDING_ALREADY_ACTIVE" &&
          typeof payload.bindingId === "string" && /^[0-9a-f-]{36}$/i.test(payload.bindingId)) {
          setBindingId(payload.bindingId);
          setCode("BINDING_ALREADY_ACTIVE");
          setPhase("error");
          return;
        }
        throw new Error(responseCode(payload));
      }
      if (!isObject(payload) ||
        typeof payload.bindingId !== "string" || typeof payload.viewerUrl !== "string") {
        throw new Error(responseCode(payload));
      }
      const result = payload as unknown as BindingStartResponse;
      setBindingId(result.bindingId);
      setViewerUrl(result.viewerUrl);
    } catch (error) {
      setCode(error instanceof Error ? error.message : "BINDING_SERVICE_UNAVAILABLE");
      setPhase("error");
    }
  }, []);

  const check = useCallback(async () => {
    if (!bindingId) return;
    setPhase("CHECKING");
    setCode(null);
    try {
      const result = await bindingAction(bindingId, "check");
      if (!result.username) throw new Error("X_ACCOUNT_CHECK_FAILED");
      setUsername(result.username);
      setPhase("CHECKED");
    } catch (error) {
      setCode(error instanceof Error ? error.message : "BINDING_SERVICE_UNAVAILABLE");
      setPhase("READY");
    }
  }, [bindingId]);

  const confirm = useCallback(async () => {
    if (!bindingId) return;
    setPhase("CONFIRMING");
    setCode(null);
    try {
      const result = await bindingAction(bindingId, "confirm");
      setUsername(result.username ?? username);
      setAccountConnected(true);
      setViewerUrl(null);
      setPhase(result.status === "CLEANUP_FAILED" ? "CLEANUP_FAILED" : "COMPLETED");
      if (result.status === "CLEANUP_FAILED") setCode("BINDING_CLEANUP_FAILED");
      router.refresh();
    } catch (error) {
      setCode(error instanceof Error ? error.message : "BINDING_SERVICE_UNAVAILABLE");
      setPhase("CHECKED");
    }
  }, [bindingId, router, username]);

  const cancel = useCallback(async () => {
    if (!bindingId) return;
    setPhase("CANCELLING");
    setCode(null);
    try {
      const result = await bindingAction(bindingId, "cancel");
      setViewerUrl(null);
      if (result.status === "COMPLETED") {
        setAccountConnected(true);
        setPhase("COMPLETED");
        router.refresh();
      } else if (result.status === "FAILED") {
        setPhase("FAILED");
        setCode("BROWSER_UNAVAILABLE");
      } else {
        setPhase("CANCELLED");
        setCode("CANCELLED");
      }
    } catch (error) {
      setCode(error instanceof Error ? error.message : "BINDING_SERVICE_UNAVAILABLE");
      setPhase("error");
    }
  }, [bindingId, router]);

  const busy = ["STARTING", "CHECKING", "CONFIRMING", "CANCELLING"].includes(phase);
  const canOpenViewer = viewerUrl && ["STARTING", "READY", "CHECKED"].includes(phase);
  const message = code ? (errorMessages[code] ?? "绑定过程未完成，请检查远程浏览器状态后重试。") : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        {!["STARTING", "READY", "CHECKING", "CHECKED", "CONFIRMING", "CANCELLING"].includes(phase) ? (
          <Button type="button" onClick={() => void start()}>
            {phase === "COMPLETED" ? "再次绑定 X 账号" : "启动远程浏览器"}
          </Button>
        ) : null}
        {canOpenViewer ? (
          <a
            className={buttonVariants({ variant: "outline" })}
            href={viewerUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            在新标签页打开远程 X
          </a>
        ) : null}
        {phase === "READY" || phase === "CHECKED" ? (
          <Button type="button" variant="secondary" onClick={() => void check()} disabled={busy}>
            检查登录
          </Button>
        ) : null}
        {phase === "CHECKED" ? (
          <Button type="button" onClick={() => void confirm()} disabled={busy}>
            确认绑定 @{username}
          </Button>
        ) : null}
        {bindingId && ["STARTING", "READY", "CHECKED", "error", "CLEANUP_FAILED"].includes(phase) ? (
          <Button type="button" variant="outline" onClick={() => void cancel()} disabled={busy}>
            {phase === "CLEANUP_FAILED" ? "重试清理 Sandbox" : "取消绑定"}
          </Button>
        ) : null}
      </div>

      {phase !== "idle" ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {phase === "STARTING" ? "正在启动远程浏览器" :
                phase === "READY" ? "请在远程浏览器中登录 X" :
                  phase === "CHECKING" ? "正在核对 X 账号" :
                    phase === "CHECKED" ? `确认绑定 @${username}` :
                      phase === "CONFIRMING" ? "正在保存绑定并清理 Sandbox" :
                        phase === "CANCELLING" ? "正在取消并清理 Sandbox" :
                          phase === "COMPLETED" ? `已绑定 @${username}` :
                            phase === "CANCELLED" ? "绑定已取消" :
                              phase === "CLEANUP_FAILED" ? "账号绑定已保存，Sandbox 清理待完成" :
                                "绑定状态"}
            </CardTitle>
            <CardDescription>
              {phase === "STARTING" ? "远程浏览器准备好后，点击“在新标签页打开远程 X”。" :
                phase === "READY" ? "在新标签页中完成 X 登录并进入首页，然后返回此页点击“检查登录”。登录密码和验证码由你直接输入到 X 页面，不会发送给应用。" :
                  phase === "CHECKED" ? "确认后，服务端会复核当前账号，将会话以 AES-GCM 加密后写入数据库，并销毁临时 Sandbox。" :
                    phase === "COMPLETED" ? "账号会话已加密保存。首次采集请使用账号页中的采集操作。" :
                      phase === "CLEANUP_FAILED" ? "绑定信息已保存。你可以重试清理，或开始新绑定时由服务端再次清理。" :
                        "此绑定使用独立临时 Sandbox；关闭此页面不会自动结束会话，会话最多保留 15 分钟。"}
            </CardDescription>
          </CardHeader>
          {message ? (
            <CardContent>
              <Alert variant={accountConnected ? "default" : "destructive"}>
                <AlertTitle>{accountConnected ? "账号已绑定" : phase === "CANCELLED" ? "已取消" : "绑定提示"}</AlertTitle>
                <AlertDescription>{message}</AlertDescription>
              </Alert>
            </CardContent>
          ) : null}
          {phase === "COMPLETED" ? (
            <CardContent>
              <Alert>
                <AlertTitle>绑定成功</AlertTitle>
                <AlertDescription>@{username} 已连接，可以返回账号页查看状态。</AlertDescription>
              </Alert>
            </CardContent>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
