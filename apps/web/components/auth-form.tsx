"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { EMAIL_OTP_COOLDOWN_SECONDS } from "@/lib/email-otp-policy";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

function getCooldownSeconds(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  const nestedData = record.data;
  const candidates = [
    record,
    nestedData && typeof nestedData === "object"
      ? nestedData as Record<string, unknown>
      : null,
  ].filter((candidate): candidate is Record<string, unknown> => candidate !== null);

  for (const candidate of candidates) {
    const retryAfterSeconds = candidate.retryAfterSeconds;
    if (typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds)) {
      return Math.max(1, Math.ceil(retryAfterSeconds));
    }
    if (
      candidate.code === "EMAIL_OTP_COOLDOWN_ACTIVE" ||
      candidate.code === "TOO_MANY_REQUESTS" ||
      candidate.status === 429
    ) {
      return EMAIL_OTP_COOLDOWN_SECONDS;
    }
  }

  return null;
}

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const isRegister = mode === "register";

  useEffect(() => {
    if (cooldownUntil === null) return;

    const updateRemaining = () => {
      const remaining = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setCooldownRemaining(remaining);
      if (remaining === 0) setCooldownUntil(null);
    };

    const timer = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  function startCooldown(seconds: number) {
    const duration = Math.max(1, Math.ceil(seconds));
    setCooldownUntil(Date.now() + duration * 1000);
    setCooldownRemaining(duration);
  }

  function finishSignIn() {
    router.replace("/dashboard");
    router.refresh();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
    setSendFailed(false);
    setNotice(null);
    const form = new FormData(event.currentTarget);

    try {
      if (verificationEmail) {
        const result = await authClient.emailOtp.verifyEmail({
          email: verificationEmail,
          otp: String(form.get("otp") ?? "").trim(),
        });
        if (result.error) {
          setFailed(true);
          return;
        }
        finishSignIn();
        return;
      }

      const email = String(form.get("email") ?? "").trim();
      const password = String(form.get("password") ?? "");
      if (isRegister) {
        const result = await authClient.signUp.email({
          name: String(form.get("name") ?? "").trim(),
          email,
          password,
          callbackURL: "/dashboard",
        });
        if (result.error) {
          setFailed(true);
          return;
        }
        setVerificationEmail(email);
        await requestVerificationCode(email, "验证码已发送。请在 5 分钟内输入邮件中的 6 位数字。");
        return;
      }

      const result = await authClient.signIn.email({
        email,
        password,
        callbackURL: "/dashboard",
      });
      if (result.error) {
        if (result.error.code === "EMAIL_NOT_VERIFIED") {
          setVerificationEmail(email);
          await requestVerificationCode(email, "这个邮箱尚未验证，请查看新验证码邮件。");
        } else {
          setFailed(true);
        }
        return;
      }
      finishSignIn();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  async function requestVerificationCode(email: string, sentNotice: string) {
    setFailed(false);
    setSendFailed(false);
    setNotice(null);
    try {
      const result = await authClient.emailOtp.sendVerificationOtp({
        email,
        type: "email-verification",
      });
      if (result.error) {
        const retryAfterSeconds = getCooldownSeconds(result.error);
        startCooldown(retryAfterSeconds ?? EMAIL_OTP_COOLDOWN_SECONDS);
        if (retryAfterSeconds !== null) {
          setNotice(`验证码发送过于频繁，请等待 ${retryAfterSeconds} 秒后重试。`);
        } else {
          setSendFailed(true);
        }
        return;
      }
      startCooldown(EMAIL_OTP_COOLDOWN_SECONDS);
      setNotice(sentNotice);
    } catch {
      startCooldown(EMAIL_OTP_COOLDOWN_SECONDS);
      setSendFailed(true);
    }
  }

  async function resendCode() {
    if (!verificationEmail || cooldownRemaining > 0) return;
    setPending(true);
    try {
      await requestVerificationCode(verificationEmail, "新验证码已发送，请在 5 分钟内使用。");
    } finally {
      setPending(false);
    }
  }

  if (verificationEmail) {
    return (
      <div className="flex flex-col gap-5">
        {failed ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>验证码未能验证</AlertTitle>
            <AlertDescription>
              请检查验证码是否正确或已过期；连续输错后需要重新发送。
            </AlertDescription>
          </Alert>
        ) : null}
        {sendFailed ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>验证码发送失败</AlertTitle>
            <AlertDescription>
              请稍后再试。为了保护邮箱，重新发送按钮会在冷却结束后恢复。
            </AlertDescription>
          </Alert>
        ) : null}
        {notice ? (
          <Alert role="status">
            <AlertTitle>验证邮箱</AlertTitle>
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        ) : null}

        <p className="text-sm text-muted-foreground">
          邮箱：<span className="font-medium text-foreground">{verificationEmail}</span>
        </p>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <Field>
            <FieldLabel htmlFor="auth-otp">邮箱验证码</FieldLabel>
            <Input
              id="auth-otp"
              name="otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              minLength={6}
              maxLength={6}
              required
            />
          </Field>
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? "正在验证…" : "验证邮箱并继续"}
          </Button>
        </form>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => void resendCode()}
            disabled={pending || cooldownRemaining > 0}
          >
            {cooldownRemaining > 0 ? `重新发送验证码（${cooldownRemaining} 秒）` : "重新发送验证码"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setVerificationEmail(null);
              setNotice(null);
              setFailed(false);
              setSendFailed(false);
              setCooldownUntil(null);
              setCooldownRemaining(0);
            }}
            disabled={pending}
          >
            返回
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      {failed ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>{isRegister ? "暂时无法创建账号" : "登录失败"}</AlertTitle>
          <AlertDescription>
            请检查邮箱和密码，或稍后重试。如果注册邮件未收到，请稍后重试。
          </AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup className="gap-4">
        {isRegister ? (
          <Field>
            <FieldLabel htmlFor="auth-name">显示名称</FieldLabel>
            <Input
              id="auth-name"
              name="name"
              autoComplete="name"
              maxLength={80}
              required
            />
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="auth-email">邮箱</FieldLabel>
          <Input
            id="auth-email"
            name="email"
            type="email"
            autoComplete="email"
            maxLength={254}
            required
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="auth-password">密码</FieldLabel>
          <Input
            id="auth-password"
            name="password"
            type="password"
            autoComplete={isRegister ? "new-password" : "current-password"}
            minLength={12}
            maxLength={128}
            required
          />
        </Field>
      </FieldGroup>

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "请稍候…" : isRegister ? "创建账号并发送验证码" : "登录"}
      </Button>
    </form>
  );
}
