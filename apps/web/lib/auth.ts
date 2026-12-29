import "server-only";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import * as schema from "@x-intelligence/db";
import { getWebDatabase } from "@/lib/database";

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
      },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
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
