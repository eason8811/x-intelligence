import { config } from "dotenv";
import { createDatabase, failStaleClassifications } from "@x-intelligence/db";
import { ClassifierError } from "@x-intelligence/classifier";
import {
  DEFAULT_JEV_MODEL,
  JevPostClassifier,
} from "@x-intelligence/classifier/jev-classifier";
import { fileURLToPath } from "node:url";
import { classifyAccountBatch } from "./classify";

const envPath = fileURLToPath(new URL("../../../../.env", import.meta.url));

class ClassificationCliError extends Error {
  constructor(
    public readonly code:
      | "INVALID_ARGUMENT"
      | "ACCOUNT_ID_REQUIRED"
      | "DATABASE_CONFIG_MISSING"
      | "JEV_API_KEY_MISSING",
  ) {
    super(code);
  }
}

function parseArguments(args: string[]): {
  accountId: string;
  count: number;
  retryFailed: boolean;
} {
  let count = 5;
  let retryFailed = false;
  let accountId: string | undefined;
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (option === "--retry-failed") {
      if (seen.has(option)) throw new ClassificationCliError("INVALID_ARGUMENT");
      seen.add(option);
      retryFailed = true;
      continue;
    }
    const value = args[index + 1];
    if (!value || seen.has(option)) {
      throw new ClassificationCliError("INVALID_ARGUMENT");
    }
    seen.add(option);
    if (option === "--count" && /^\d+$/.test(value)) {
      count = Number(value);
    } else if (
      option === "--account-id" &&
      value.length <= 128 &&
      /^[A-Za-z0-9_-]+$/.test(value)
    ) {
      accountId = value;
    } else {
      throw new ClassificationCliError("INVALID_ARGUMENT");
    }
    index++;
  }
  if (!accountId) throw new ClassificationCliError("ACCOUNT_ID_REQUIRED");
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new ClassificationCliError("INVALID_ARGUMENT");
  }
  return { accountId, count, retryFailed };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(
      "pnpm x:classify --account-id <connected-x-account-id> [--count 5] [--retry-failed]\n仅处理该账号观察到的帖子，通过 TypeSafe Jev 分类并写回；默认处理 PENDING，--retry-failed 仅处理 FAILED。默认最多 5 条，单次最多 20 条。",
    );
    return;
  }

  const { accountId, count, retryFailed } = parseArguments(args);
  config({ path: envPath, quiet: true });
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new ClassificationCliError("DATABASE_CONFIG_MISSING");
  }
  const apiKey = process.env.JEV_API_KEY;
  if (!apiKey) throw new ClassificationCliError("JEV_API_KEY_MISSING");
  const classifier = new JevPostClassifier(
    apiKey,
    process.env.JEV_MODEL ?? DEFAULT_JEV_MODEL,
  );

  const { db, pool } = createDatabase(connectionString);
  try {
    const staleFailed = await failStaleClassifications(
      db,
      60 * 60 * 1000,
      accountId,
    );
    const result = await classifyAccountBatch(
      db,
      classifier,
      accountId,
      count,
      retryFailed ? "failed" : "pending",
    );
    const failureSummary = result.failureReasons.length
      ? `；失败原因：${result.failureReasons
          .map(({ code, count: failureCount }) => `${code} × ${failureCount}`)
          .join("，")}`
      : "";
    console.log(
      `分类批次完成：认领 ${result.claimed} 条，处理 ${result.processed} 条，成功 ${result.classified} 条，失败 ${result.failed} 条；该账号超时遗留记录转为 FAILED：${staleFailed} 条${failureSummary}。`,
    );
    if (result.failed > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof ClassificationCliError) {
    console.error(error.code);
  } else if (error instanceof ClassifierError) {
    console.error(`JEV_CLASSIFICATION_FAILED:${error.code}`);
  } else {
    console.error(
      "JEV_CLASSIFICATION_FAILED:CLASSIFICATION_JOB_FAILED；未输出原始异常或帖子内容。",
    );
  }
  process.exitCode = 1;
});
