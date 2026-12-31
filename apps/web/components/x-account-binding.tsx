"use client";

import { Maximize2, Minimize2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
  viewerOrigin: string;
  viewerGrantToken: string;
  viewerGrantExpiresAt: string;
}

interface RemoteViewerGrant {
  origin: string;
  token: string;
  expiresAt: number;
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
  VIEWER_FULLSCREEN_UNAVAILABLE: "当前浏览器不支持全屏显示。",
  CANCELLED: "已取消绑定。",
};

const viewerVisiblePhases: readonly BindingPhase[] = [
  "STARTING", "READY", "CHECKING", "CHECKED", "CONFIRMING", "CANCELLING",
];

function viewerStatusLabel(status: string): string {
  if (status.startsWith("Live")) return "远程画面已连接，可以操作登录浏览器。";
  if (status.startsWith("Connecting")) return "正在连接远程桌面…";
  if (status.startsWith("Waiting for frame")) return "连接已建立，正在等待画面数据…";
  if (status.startsWith("Paused while hidden")) return "远程画面已暂停，返回页面后会继续连接。";
  if (status.startsWith("Viewer link expired")) return "远程画面授权已过期，请重新启动绑定。";
  if (status.startsWith("Access token")) return "远程画面授权无效，请重新启动绑定。";
  if (status.startsWith("First frame timed out")) return "尚未收到远程画面，正在重试连接。";
  if (status.startsWith("Connection error")) return "远程画面连接中断，正在重试。";
  if (status.startsWith("WebCodecs unavailable")) return "当前浏览器不支持远程视频解码，请使用 Chrome、Edge 或 Safari。";
  if (status.includes("retrying in")) return "远程画面连接失败，正在重试。";
  return `远程画面状态：${status}`;
}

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
  const [viewerGrant, setViewerGrant] = useState<RemoteViewerGrant | null>(null);
  const [isViewerFullscreen, setIsViewerFullscreen] = useState(false);
  const [username, setUsername] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [accountConnected, setAccountConnected] = useState(false);
  const [viewerStatus, setViewerStatus] = useState<string | null>(null);
  const viewerContainerRef = useRef<HTMLDivElement>(null);
  const viewerFrameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const syncFullscreen = () => {
      setIsViewerFullscreen(document.fullscreenElement === viewerContainerRef.current);
    };
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  const pollStartingBinding = useCallback(async (id: string) => {
    try {
      const result = await bindingAction(id, "status");
      if (result.status === "READY") {
        setCode(null);
        setPhase("READY");
      } else if (result.status === "FAILED" || result.status === "CANCELLED") {
        setCode(result.code ?? (result.status === "FAILED" ? "BROWSER_UNAVAILABLE" : "CANCELLED"));
        setPhase(result.status);
        setViewerGrant(null);
      } else if (result.status === "CLEANUP_FAILED") {
        setCode(result.code ?? "BINDING_CLEANUP_FAILED");
        setPhase("CLEANUP_FAILED");
        setViewerGrant(null);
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
    setViewerGrant(null);
    setViewerStatus(null);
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
        typeof payload.bindingId !== "string" ||
        typeof payload.viewerOrigin !== "string" ||
        typeof payload.viewerGrantToken !== "string" ||
        typeof payload.viewerGrantExpiresAt !== "string") {
        throw new Error(responseCode(payload));
      }
      const result = payload as unknown as BindingStartResponse;
      const expiresAt = Date.parse(result.viewerGrantExpiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        throw new Error("BINDING_EXPIRED");
      }
      setBindingId(result.bindingId);
      setViewerGrant({
        origin: result.viewerOrigin,
        token: result.viewerGrantToken,
        expiresAt,
      });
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
      setViewerGrant(null);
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
      setViewerGrant(null);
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
  const canShowViewer = Boolean(viewerGrant && viewerVisiblePhases.includes(phase));
  const viewerHref = viewerGrant
    ? `/api/x-accounts/bindings/viewer?origin=${encodeURIComponent(viewerGrant.origin)}#${new URLSearchParams({
      token: viewerGrant.token,
      scope: "control",
    }).toString()}`
    : null;
  const message = code ? (errorMessages[code] ?? "绑定过程未完成，请检查远程浏览器状态后重试。") : null;

  useEffect(() => {
    if (!viewerGrant) return;
    const timeout = window.setTimeout(() => {
      setViewerGrant(null);
      setViewerStatus(null);
      setCode("BINDING_EXPIRED");
      setPhase("error");
    }, Math.max(0, viewerGrant.expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [viewerGrant]);

  useEffect(() => {
    if (!canShowViewer) return;
    const readStatus = () => {
      try {
        const frameDocument = viewerFrameRef.current?.contentDocument;
        const status = frameDocument?.querySelector("#status")?.textContent?.trim();
        if (status) {
          const label = viewerStatusLabel(status);
          setViewerStatus((current) => current === label ? current : label);
        } else if (frameDocument?.readyState === "complete" && frameDocument.body?.childElementCount) {
          setViewerStatus((current) => current === "远程 Viewer 页面加载失败，请重新启动绑定。"
            ? current
            : "远程 Viewer 页面加载失败，请重新启动绑定。");
        }
      } catch {
        setViewerStatus((current) => current === "无法读取远程画面状态，请重新启动绑定。"
          ? current
          : "无法读取远程画面状态，请重新启动绑定。");
      }
    };
    readStatus();
    const interval = window.setInterval(readStatus, 750);
    return () => window.clearInterval(interval);
  }, [canShowViewer]);

  const toggleViewerFullscreen = useCallback(async () => {
    const container = viewerContainerRef.current;
    if (!container) return;
    try {
      if (document.fullscreenElement === container) await document.exitFullscreen();
      else await container.requestFullscreen();
    } catch {
      setCode("VIEWER_FULLSCREEN_UNAVAILABLE");
    }
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        {!["STARTING", "READY", "CHECKING", "CHECKED", "CONFIRMING", "CANCELLING"].includes(phase) ? (
          <Button type="button" onClick={() => void start()}>
            {phase === "COMPLETED" ? "再次绑定 X 账号" : "启动远程浏览器"}
          </Button>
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
              {phase === "STARTING" ? "远程浏览器正在准备，画面会直接显示在这里。" :
                phase === "READY" ? "在下方远程浏览器中完成 X 登录并进入首页，然后点击“检查登录”。登录密码和验证码由你直接输入到 X 页面，不会发送给应用。" :
                  phase === "CHECKED" ? "确认后，服务端会复核当前账号，将会话以 AES-GCM 加密后写入数据库，并销毁临时 Sandbox。" :
                    phase === "COMPLETED" ? "账号会话已加密保存。首次采集请使用账号页中的采集操作。" :
                      phase === "CLEANUP_FAILED" ? "绑定信息已保存。你可以重试清理，或开始新绑定时由服务端再次清理。" :
                        "此绑定使用独立临时 Sandbox；关闭此页面不会自动结束会话，会话最多保留 15 分钟。"}
            </CardDescription>
          </CardHeader>
          {canShowViewer && viewerHref ? (
            <CardContent>
              <div
                ref={viewerContainerRef}
                className={isViewerFullscreen
                  ? "fixed inset-0 z-[100] overflow-hidden rounded-none border-0 bg-black"
                  : "relative aspect-video w-full overflow-hidden rounded-lg border bg-black"}
              >
                <iframe
                  ref={viewerFrameRef}
                  title="远程 X 登录浏览器"
                  src={viewerHref}
                  className="absolute inset-0 h-full w-full border-0"
                  referrerPolicy="no-referrer"
                  allow="autoplay"
                />
                <div
                  role="status"
                  aria-live="polite"
                  className="pointer-events-none absolute bottom-3 left-3 z-10 max-w-[32rem] rounded-md bg-black/75 px-3 py-2 text-xs text-white"
                >
                  {viewerStatus ?? "正在加载远程画面…"}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  className="absolute right-3 top-3 z-10"
                  aria-label={isViewerFullscreen ? "退出全屏" : "全屏显示登录画面"}
                  title={isViewerFullscreen ? "退出全屏" : "全屏显示登录画面"}
                  onClick={() => void toggleViewerFullscreen()}
                >
                  {isViewerFullscreen ? <Minimize2 /> : <Maximize2 />}
                </Button>
              </div>
            </CardContent>
          ) : null}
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
