"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const isRegister = mode === "register";

  function finishSignIn() {
    router.replace("/dashboard");
    router.refresh();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFailed(false);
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
        setNotice("验证码已发送。请在 5 分钟内输入邮件中的 6 位数字。");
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
          setNotice("这个邮箱尚未验证。我们已发送新的验证码。");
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

  async function resendCode() {
    if (!verificationEmail) return;
    setPending(true);
    setFailed(false);
    setNotice(null);
    try {
      const result = await authClient.emailOtp.sendVerificationOtp({
        email: verificationEmail,
        type: "email-verification",
      });
      if (result.error) {
        setFailed(true);
        return;
      }
      setNotice("新验证码已发送，请在 5 分钟内使用。");
    } catch {
      setFailed(true);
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
        {notice ? (
          <Alert role="status">
            <AlertTitle>验证邮箱</AlertTitle>
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        ) : null}

        <p className="text-sm text-muted-foreground">
          验证码已发送到 <span className="font-medium text-foreground">{verificationEmail}</span>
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
          <Button type="button" variant="outline" onClick={() => void resendCode()} disabled={pending}>
            重新发送验证码
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setVerificationEmail(null);
              setNotice(null);
              setFailed(false);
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
