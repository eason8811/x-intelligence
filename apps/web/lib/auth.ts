import "server-only";
import { createHmac } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import { claimAuthEmailOtpCooldown } from "@x-intelligence/db";
import * as schema from "@x-intelligence/db";
import { getWebDatabase } from "@/lib/database";
import { EMAIL_OTP_COOLDOWN_SECONDS } from "@/lib/email-otp-policy";

type AuthInstance = ReturnType<typeof betterAuth>;

const globalForAuth = globalThis as typeof globalThis & {
  xIntelligenceAuth?: AuthInstance;
};

export function getAuth(): AuthInstance {
  if (globalForAuth.xIntelligenceAuth) return globalForAuth.xIntelligenceAuth;

  const database = getWebDatabase();
  if (!database) throw new Error("DATABASE_URL is required for authentication");

  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
  }

  const configuredBaseURL = process.env.BETTER_AUTH_URL?.trim();
  if (process.env.NODE_ENV === "production" && !configuredBaseURL) {
    throw new Error("BETTER_AUTH_URL is required in production");
  }
  const baseURL = configuredBaseURL || "http://localhost:3000";
  const trustedOrigins = new Set([baseURL]);
  if (process.env.NODE_ENV !== "production") {
    trustedOrigins.add("http://localhost:3000");
    trustedOrigins.add("http://127.0.0.1:3000");
  }
  const options: BetterAuthOptions = {
    appName: "X Intelligence",
    baseURL,
    secret,
    trustedOrigins: [...trustedOrigins],
    database: drizzleAdapter(database.db, {
      provider: "pg",
      schema: {
        user: schema.authUser,
        session: schema.authSession,
        account: schema.authAccount,
        verification: schema.authVerification,
        rateLimit: schema.authRateLimit,
      },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    emailVerification: {
      sendOnSignUp: false,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
    },
    rateLimit: { storage: "database" },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const isEmailOtpRequest = ctx.path === "/email-otp/send-verification-otp";
        const isDefaultVerificationEmailRequest = ctx.path === "/send-verification-email";
        if (!isEmailOtpRequest && !isDefaultVerificationEmailRequest) return;
        const body = ctx.body;
        if (!body || typeof body !== "object") return;
        const requestBody = body as { email?: unknown; type?: unknown };
        if (
          (isEmailOtpRequest && requestBody.type !== "email-verification") ||
          typeof requestBody.email !== "string"
        ) return;

        const normalizedEmail = requestBody.email.trim().toLowerCase();
        if (!normalizedEmail) return;
        const emailHash = createHmac("sha256", secret).update(normalizedEmail).digest("hex");
        const cooldown = await claimAuthEmailOtpCooldown(
          database.db,
          emailHash,
          EMAIL_OTP_COOLDOWN_SECONDS,
        );
        if (!cooldown.allowed) {
          throw new APIError(
            "TOO_MANY_REQUESTS",
            {
              code: "EMAIL_OTP_COOLDOWN_ACTIVE",
              message: "验证码发送过于频繁，请稍后重试。",
              retryAfterSeconds: cooldown.retryAfterSeconds,
            },
            { "Retry-After": String(cooldown.retryAfterSeconds) },
          );
        }
      }),
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    telemetry: { enabled: false },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 5 * 60,
        allowedAttempts: 5,
        rateLimit: { window: 60, max: 3 },
        storeOTP: "hashed",
        overrideDefaultEmailVerification: true,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "email-verification") {
            throw new Error("EMAIL_DELIVERY_TYPE_UNSUPPORTED");
          }

          const apiKey = process.env.RESEND_API_KEY?.trim();
          const sender = process.env.AUTH_EMAIL_FROM?.trim();
          if (!apiKey || !sender) throw new Error("EMAIL_DELIVERY_CONFIG_MISSING");

          const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              authorization: `Bearer ${apiKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              from: sender,
              to: [email],
              subject: "X Intelligence 邮箱验证码",
              text: `你的 X Intelligence 邮箱验证码是 ${otp}，5 分钟内有效。若你没有注册，请忽略这封邮件。`,
            }),
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) throw new Error("EMAIL_DELIVERY_FAILED");
        },
      }),
    ],
  };
  const auth = betterAuth(options);
  globalForAuth.xIntelligenceAuth = auth;
  return auth;
}
