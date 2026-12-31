import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Sandbox, APIError } from "@vercel/sandbox";
import {
  and,
  createDatabase,
  eq,
  gt,
  inArray,
  lt,
  upsertConnectedXAccount,
  xAccountBindingSession,
  type DatabaseClient,
} from "@x-intelligence/db";
import {
  identifyXViewer,
  XViewerIdentityError,
} from "@x-intelligence/x";
import {
  credentialsFromAccountState,
  encryptAccountState,
  validateAccountSessionEncryptionKey,
} from "../auth/account-session";
import { hasXAuthCookies, isXHome, type AuthState } from "../auth/state";

const desktopPort = 8080;
const bridgePort = 38_417;
const sessionLifetimeMs = 15 * 60 * 1000;
const bootstrapTimeoutMs = 10 * 60 * 1000;
const browserPath = "/vercel/.cache/ms-playwright";
const appPath = "/vercel/x-intelligence-binding";
const relaySessionPath = "/vercel/.local/state/screen-relay/default/session.json";
const viewerGrantPath = `${appPath}/viewer-grant.json`;
const viewerGrantScriptPath = `${appPath}/viewer-grant.cjs`;
const activeStatuses = [
  "STARTING",
  "READY",
  "CHECKING",
  "CHECKED",
  "CONFIRMING",
] as const;
const cancellableStatuses = ["STARTING", "READY", "CHECKED"] as const;

type BindingStatus = typeof xAccountBindingSession.$inferSelect.status;
type BindingRecord = typeof xAccountBindingSession.$inferSelect;
type Db = DatabaseClient;

export class VercelBindingError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    public readonly details?: Readonly<Record<string, string>>,
  ) {
    super(code);
    this.name = "VercelBindingError";
  }
}

function databaseUrl(): string {
  const value = process.env.DATABASE_URL?.trim();
  if (!value) throw new VercelBindingError("SERVER_CONFIGURATION_MISSING", 503);
  return value;
}

function encryptionKey(): string {
  const value = process.env.X_AUTH_ENCRYPTION_KEY?.trim();
  if (!value) throw new VercelBindingError("SERVER_CONFIGURATION_MISSING", 503);
  try {
    validateAccountSessionEncryptionKey(value);
  } catch {
    throw new VercelBindingError("SERVER_CONFIGURATION_MISSING", 503);
  }
  return value;
}

function bridgeToken(bindingId: string): string {
  const secret = process.env.COLLECTOR_INTERNAL_TOKEN?.trim();
  if (!secret || secret.length < 32) {
    throw new VercelBindingError("SERVER_CONFIGURATION_MISSING", 503);
  }
  return createHmac("sha256", secret)
    .update(`x-account-binding:${bindingId}`, "utf8")
    .digest("base64url");
}

function timingSafeTokenMatches(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes);
}

function bindingSandboxName(bindingId: string): string {
  return `xi-bind-${bindingId.replaceAll("-", "")}`;
}

function statePath(bindingId: string): string {
  return `/tmp/xi-binding-state-${bindingId}.json`;
}

function statusPath(bindingId: string): string {
  return `/tmp/xi-binding-status-${bindingId}`;
}

function browserAgentSource(): string {
  return String.raw`const fs = require("node:fs/promises");
const http = require("node:http");
const { chromium } = require("patchright");

const bindingId = process.env.BINDING_ID;
const bridgeToken = process.env.BINDING_BRIDGE_TOKEN;
const stateFile = process.env.BINDING_STATE_FILE;
const statusFile = process.env.BINDING_STATUS_FILE;
const port = Number(process.env.BINDING_BRIDGE_PORT);

function writeStatus(value) {
  return fs.writeFile(statusFile, value, { mode: 0o600 });
}

async function main() {
  if (!bindingId || !bridgeToken || !stateFile || !statusFile || !Number.isInteger(port)) {
    await writeStatus("failed");
    process.exitCode = 1;
    return;
  }

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const server = http.createServer(async (request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    if (!timingSafeTokenMatches(request.headers.authorization, bridgeToken)) {
      response.writeHead(401).end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/state") {
      response.writeHead(404).end();
      return;
    }
    try {
      const envelope = { url: page.url(), state: await context.storageState() };
      await fs.rm(stateFile, { force: true });
      await fs.writeFile(stateFile, JSON.stringify(envelope), { mode: 0o600, flag: "wx" });
      response.writeHead(204).end();
    } catch {
      response.writeHead(500).end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  await page.goto("https://x.com/i/flow/login", {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  await writeStatus("ready");
  await new Promise(() => {});
}

function timingSafeTokenMatches(actual, expected) {
  if (typeof actual !== "string" || !actual.startsWith("Bearer ")) return false;
  const left = Buffer.from(actual.slice(7));
  const right = Buffer.from(expected);
  return left.length === right.length && require("node:crypto").timingSafeEqual(left, right);
}

main().catch(async () => {
  if (statusFile) await writeStatus("failed").catch(() => undefined);
  process.exitCode = 1;
});
`;
}

function bootstrapSource(): string {
  return `#!/bin/sh
set -eu
app_dir='${appPath}'
browser_path='${browserPath}'
status_file="$BINDING_STATUS_FILE"
patchright="$app_dir/node_modules/.bin/patchright"
fail() {
  printf 'failed' > "$status_file"
  exit 1
}
npm install --prefix "$app_dir" --no-audit --no-fund --no-save patchright@1.64.3 || fail
sudo "$patchright" install-deps chromium || fail
PLAYWRIGHT_BROWSERS_PATH="$browser_path" "$patchright" install chromium || fail
export PLAYWRIGHT_BROWSERS_PATH="$browser_path"
exec screen-relay run -- node "$app_dir/browser-agent.cjs"
`;
}

function isViewerOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.origin !== value || url.pathname !== "/" || url.search || url.hash) return false;
    return url.protocol === "https:" ||
      url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  } catch {
    return false;
  }
}

function viewerGrantScriptSource(): string {
  return String.raw`const fs = require("node:fs");

async function main() {
  try {
    const session = JSON.parse(fs.readFileSync("${relaySessionPath}", "utf8"));
    if (typeof session.tokenFile !== "string") throw new Error();
    const hostToken = fs.readFileSync(session.tokenFile, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(hostToken)) throw new Error();
    const response = await fetch("http://127.0.0.1:${desktopPort}/grants/control?ttl=900", {
      method: "POST",
      headers: { authorization: "Bearer " + hostToken },
    });
    if (!response.ok) throw new Error();
    const grant = await response.json();
    if (grant.scope !== "control" || !/^[0-9a-f]{64}$/.test(grant.token) || grant.expires_in !== 900) throw new Error();
    fs.writeFileSync("${viewerGrantPath}", JSON.stringify({ token: grant.token, expiresIn: grant.expires_in }), { mode: 0o600, flag: "wx" });
    process.stdout.write("VIEWER_GRANT_READY\n");
  } catch {
    process.stderr.write("VIEWER_GRANT_FAILED\n");
    process.exitCode = 1;
  }
}

void main();
`;
}

async function createViewerGrant(sandbox: Sandbox): Promise<{ token: string; expiresAt: string }> {
  const result = await sandbox.runCommand({
    cmd: "node",
    args: [viewerGrantScriptPath],
    timeoutMs: 10_000,
  });
  if (result.exitCode !== 0) throw new VercelBindingError("VIEWER_START_FAILED", 502);

  try {
    const buffer = await sandbox.readFileToBuffer({ path: viewerGrantPath });
    if (!buffer) throw new Error();
    const parsed: unknown = JSON.parse(buffer.toString("utf8"));
    if (
      parsed === null || typeof parsed !== "object" || Array.isArray(parsed) ||
      typeof (parsed as Record<string, unknown>).token !== "string" ||
      !/^[0-9a-f]{64}$/.test((parsed as Record<string, string>).token) ||
      (parsed as Record<string, unknown>).expiresIn !== 900
    ) throw new Error();
    return {
      token: (parsed as Record<string, string>).token,
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    };
  } catch {
    throw new VercelBindingError("VIEWER_START_FAILED", 502);
  } finally {
    await sandbox.runCommand({
      cmd: "rm",
      args: ["-f", viewerGrantPath, viewerGrantScriptPath],
      timeoutMs: 5_000,
    }).catch(() => undefined);
  }
}

function getInternalToken(request: Request): boolean {
  const expected = process.env.COLLECTOR_INTERNAL_TOKEN?.trim();
  const authorization = request.headers.get("authorization");
  if (!expected || expected.length < 32 || !authorization?.startsWith("Bearer ")) return false;
  return timingSafeTokenMatches(authorization.slice(7), expected);
}

function createConnection() {
  return createDatabase(databaseUrl());
}

async function getBinding(db: Db, userId: string, bindingId: string): Promise<BindingRecord> {
  const [binding] = await db
    .select()
    .from(xAccountBindingSession)
    .where(and(
      eq(xAccountBindingSession.id, bindingId),
      eq(xAccountBindingSession.userId, userId),
    ))
    .limit(1);
  if (!binding) throw new VercelBindingError("BINDING_NOT_FOUND", 404);
  return binding;
}

async function updateBinding(
  db: Db,
  binding: BindingRecord,
  expected: readonly BindingStatus[],
  status: BindingStatus,
  fields: Partial<Pick<BindingRecord, "candidateXUserId" | "candidateUsername">> = {},
): Promise<boolean> {
  const [updated] = await db
    .update(xAccountBindingSession)
    .set({ status, updatedAt: new Date(), ...fields })
    .where(and(
      eq(xAccountBindingSession.id, binding.id),
      eq(xAccountBindingSession.userId, binding.userId),
      inArray(xAccountBindingSession.status, [...expected]),
    ))
    .returning({ id: xAccountBindingSession.id });
  return Boolean(updated);
}

async function getSandbox(name: string): Promise<Sandbox> {
  try {
    return await Sandbox.get({ name, resume: false });
  } catch (error) {
    if (error instanceof APIError && error.response.status === 404) {
      throw new VercelBindingError("SANDBOX_NOT_FOUND", 410);
    }
    throw error;
  }
}

async function deleteSandbox(name: string): Promise<void> {
  try {
    const sandbox = await getSandbox(name);
    await sandbox.delete({ deleteOrphanSnapshots: true });
  } catch (error) {
    if (error instanceof VercelBindingError && error.code === "SANDBOX_NOT_FOUND") return;
    throw error;
  }
}

async function terminalize(
  db: Db,
  binding: BindingRecord,
  terminalStatus: Extract<BindingStatus, "COMPLETED" | "FAILED" | "CANCELLED">,
): Promise<boolean> {
  try {
    await deleteSandbox(binding.sandboxName);
  } catch {
    await db.update(xAccountBindingSession)
      .set({
        status: "CLEANUP_FAILED",
        cleanupTarget: terminalStatus,
        updatedAt: new Date(),
      })
      .where(and(
        eq(xAccountBindingSession.id, binding.id),
        inArray(xAccountBindingSession.status, [...activeStatuses, "CLEANUP_FAILED"]),
      ));
    return false;
  }
  await db.update(xAccountBindingSession)
    .set({ status: terminalStatus, cleanupTarget: null, updatedAt: new Date() })
    .where(and(
      eq(xAccountBindingSession.id, binding.id),
      inArray(xAccountBindingSession.status, [...activeStatuses, "CLEANUP_FAILED"]),
    ));
  return true;
}

async function expireUserBindings(db: Db, userId: string): Promise<void> {
  const now = new Date();
  const expired = await db
    .select()
    .from(xAccountBindingSession)
    .where(and(
      eq(xAccountBindingSession.userId, userId),
      inArray(xAccountBindingSession.status, [...activeStatuses]),
      lt(xAccountBindingSession.expiresAt, now),
    ));
  for (const binding of expired) {
    await terminalize(db, binding, "FAILED");
  }
  const cleanupFailed = await db
    .select()
    .from(xAccountBindingSession)
    .where(and(
      eq(xAccountBindingSession.userId, userId),
      eq(xAccountBindingSession.status, "CLEANUP_FAILED"),
    ));
  for (const binding of cleanupFailed) {
    const target = binding.cleanupTarget;
    if (target === "COMPLETED" || target === "FAILED" || target === "CANCELLED") {
      await terminalize(db, binding, target);
    }
  }
}

async function startBinding(
  userId: string,
  viewerOrigin: string,
): Promise<{ bindingId: string; viewerOrigin: string; viewerGrantToken: string; viewerGrantExpiresAt: string }> {
  const connection = createConnection();
  const bindingId = randomUUID();
  const name = bindingSandboxName(bindingId);
  const expiresAt = new Date(Date.now() + sessionLifetimeMs);
  let sandbox: Sandbox | undefined;
  let recordCreated = false;
  try {
    encryptionKey();
    await expireUserBindings(connection.db, userId);
    try {
      await connection.db.insert(xAccountBindingSession).values({
        id: bindingId,
        userId,
        sandboxName: name,
        status: "STARTING",
        expiresAt,
      });
      recordCreated = true;
    } catch (error) {
      if (isUniqueConflict(error)) {
        const [active] = await connection.db
          .select({ id: xAccountBindingSession.id })
          .from(xAccountBindingSession)
          .where(and(
            eq(xAccountBindingSession.userId, userId),
            inArray(xAccountBindingSession.status, [...activeStatuses]),
          ))
          .limit(1);
        throw new VercelBindingError(
          "BINDING_ALREADY_ACTIVE",
          409,
          active ? { bindingId: active.id } : undefined,
        );
      }
      throw error;
    }

    const image = process.env.X_BINDING_SANDBOX_IMAGE?.trim() ||
      "vercel-labs/screen-relay/sandbox-desktop:0.1.3";
    sandbox = await Sandbox.create({
      name,
      image,
      ports: [desktopPort],
      timeout: sessionLifetimeMs,
      persistent: false,
      tags: { app: "x-intelligence", purpose: "x-account-binding" },
    });
    await sandbox.mkDir(appPath);
    await sandbox.writeFiles([
      { path: `${appPath}/browser-agent.cjs`, content: browserAgentSource(), mode: 0o600 },
      { path: `${appPath}/bootstrap.sh`, content: bootstrapSource(), mode: 0o700 },
      { path: viewerGrantScriptPath, content: viewerGrantScriptSource(), mode: 0o600 },
    ]);

    const domain = sandbox.domain(desktopPort);
    const relayOrigin = new URL(domain).origin;
    const relay = await sandbox.runCommand({
      cmd: "sh",
      args: [
        "-c",
        "screen-relay up -d --public \"$1\" --allow-origin \"$2\" >/dev/null 2>&1",
        "screen-relay-up",
        domain,
        viewerOrigin,
      ],
      timeoutMs: 45_000,
    });
    if (relay.exitCode !== 0) throw new VercelBindingError("VIEWER_START_FAILED", 502);
    const viewerGrant = await createViewerGrant(sandbox);

    const token = bridgeToken(bindingId);
    const bootstrap = await sandbox.runCommand({
      cmd: "sh",
      args: [`${appPath}/bootstrap.sh`],
      cwd: appPath,
      env: {
        BINDING_ID: bindingId,
        BINDING_BRIDGE_TOKEN: token,
        BINDING_BRIDGE_PORT: String(bridgePort),
        BINDING_STATE_FILE: statePath(bindingId),
        BINDING_STATUS_FILE: statusPath(bindingId),
      },
      detached: true,
      timeoutMs: bootstrapTimeoutMs,
    });
    void bootstrap;
    return {
      bindingId,
      viewerOrigin: relayOrigin,
      viewerGrantToken: viewerGrant.token,
      viewerGrantExpiresAt: viewerGrant.expiresAt,
    };
  } catch (error) {
    if (recordCreated) {
      let cleanupComplete = false;
      try {
        if (sandbox) await sandbox.delete({ deleteOrphanSnapshots: true });
        else await deleteSandbox(name);
        cleanupComplete = true;
      } catch {
        cleanupComplete = false;
      }
      await connection.db.update(xAccountBindingSession)
        .set({
          status: cleanupComplete ? "FAILED" : "CLEANUP_FAILED",
          cleanupTarget: cleanupComplete ? null : "FAILED",
          updatedAt: new Date(),
        })
        .where(eq(xAccountBindingSession.id, bindingId));
    }
    if (error instanceof VercelBindingError) throw error;
    throw new VercelBindingError("BINDING_SERVICE_UNAVAILABLE", 503);
  } finally {
    await connection.pool.end().catch(() => undefined);
  }
}

async function checkBinding(db: Db, binding: BindingRecord): Promise<{ username: string }> {
  if (binding.expiresAt.getTime() <= Date.now()) {
    await terminalize(db, binding, "FAILED");
    throw new VercelBindingError("BINDING_EXPIRED", 410);
  }
  if (!(await updateBinding(db, binding, ["READY", "CHECKED"], "CHECKING", {
    candidateXUserId: null,
    candidateUsername: null,
  }))) throw new VercelBindingError("BINDING_NOT_READY", 409);

  try {
    const { state, url } = await readStateFromSandbox(binding);
    if (!isXHome(url)) throw new VercelBindingError("OPEN_X_HOME", 400);
    if (!hasXAuthCookies(state)) throw new VercelBindingError("LOGIN_INCOMPLETE", 400);
    const identity = await identifyXViewer(credentialsFromAccountState(state));
    const claimed = await updateBinding(db, binding, ["CHECKING"], "CHECKED", {
      candidateXUserId: identity.xUserId,
      candidateUsername: identity.username,
    });
    if (!claimed) throw new VercelBindingError("BINDING_EXPIRED", 410);
    return { username: identity.username };
  } catch (error) {
    await updateBinding(db, binding, ["CHECKING"], "READY", {
      candidateXUserId: null,
      candidateUsername: null,
    });
    if (error instanceof VercelBindingError) throw error;
    if (error instanceof XViewerIdentityError) {
      throw new VercelBindingError(error.code, 502);
    }
    throw new VercelBindingError("BINDING_BROWSER_UNAVAILABLE", 503);
  }
}

async function confirmBinding(
  db: Db,
  binding: BindingRecord,
): Promise<{ accountId: string; username: string; cleanupComplete: boolean }> {
  const encodedKey = encryptionKey();
  if (binding.status === "CONFIRMING") {
    throw new VercelBindingError("BINDING_BUSY", 409);
  }
  if (binding.status !== "CHECKED" || !binding.candidateXUserId || !binding.candidateUsername) {
    throw new VercelBindingError("BINDING_NOT_CHECKED", 409);
  }
  if (binding.expiresAt.getTime() <= Date.now()) {
    await terminalize(db, binding, "FAILED");
    throw new VercelBindingError("BINDING_EXPIRED", 410);
  }
  if (!(await updateBinding(db, binding, ["CHECKED"], "CONFIRMING"))) {
    throw new VercelBindingError("BINDING_BUSY", 409);
  }

  let username = binding.candidateUsername;
  let accountId: string;
  try {
    const { state, url } = await readStateFromSandbox(binding);
    if (!isXHome(url)) throw new VercelBindingError("OPEN_X_HOME", 400);
    if (!hasXAuthCookies(state)) throw new VercelBindingError("LOGIN_INCOMPLETE", 400);
    const identity = await identifyXViewer(credentialsFromAccountState(state));
    if (identity.xUserId !== binding.candidateXUserId) {
      throw new VercelBindingError("ACCOUNT_CHANGED", 409);
    }
    username = identity.username;
    const encrypted = encryptAccountState(state, encodedKey, binding.userId, identity.xUserId);
    accountId = await db.transaction(async (transaction) => {
      const connected = await upsertConnectedXAccount(transaction, {
        id: randomUUID(),
        userId: binding.userId,
        xUserId: identity.xUserId,
        username: identity.username,
        status: "CONNECTED",
        ...encrypted,
      });
      if (!connected) throw new VercelBindingError("X_ACCOUNT_ALREADY_BOUND", 409);
      const [markedForCleanup] = await transaction
        .update(xAccountBindingSession)
        .set({
          status: "CLEANUP_FAILED",
          cleanupTarget: "COMPLETED",
          updatedAt: new Date(),
        })
        .where(and(
          eq(xAccountBindingSession.id, binding.id),
          eq(xAccountBindingSession.userId, binding.userId),
          eq(xAccountBindingSession.status, "CONFIRMING"),
          gt(xAccountBindingSession.expiresAt, new Date()),
        ))
        .returning({ id: xAccountBindingSession.id });
      if (!markedForCleanup) throw new VercelBindingError("BINDING_EXPIRED", 410);
      return connected.id;
    });
  } catch (error) {
    await updateBinding(db, binding, ["CONFIRMING"], "CHECKED");
    if (error instanceof VercelBindingError) throw error;
    if (error instanceof XViewerIdentityError) {
      throw new VercelBindingError(error.code, 502);
    }
    throw new VercelBindingError("X_ACCOUNT_SAVE_FAILED", 500);
  }
  const cleanupComplete = await terminalize(db, binding, "COMPLETED");
  return { accountId, username, cleanupComplete };
}

async function cancelBinding(
  db: Db,
  binding: BindingRecord,
): Promise<Extract<BindingStatus, "COMPLETED" | "FAILED" | "CANCELLED">> {
  if (binding.status === "CLEANUP_FAILED") {
    const target = binding.cleanupTarget;
    if (target !== "COMPLETED" && target !== "FAILED" && target !== "CANCELLED") {
      throw new VercelBindingError("BINDING_CLEANUP_FAILED", 502);
    }
    if (!(await terminalize(db, binding, target))) {
      throw new VercelBindingError("BINDING_CLEANUP_FAILED", 502);
    }
    return target;
  }
  if (!(await updateBinding(db, binding, cancellableStatuses, "CANCELLED"))) {
    if (
      binding.status === "CANCELLED" ||
      binding.status === "COMPLETED" ||
      binding.status === "FAILED"
    ) return binding.status;
    throw new VercelBindingError("BINDING_BUSY", 409);
  }
  try {
    await deleteSandbox(binding.sandboxName);
  } catch {
    await db.update(xAccountBindingSession)
      .set({ status: "CLEANUP_FAILED", cleanupTarget: "CANCELLED", updatedAt: new Date() })
      .where(eq(xAccountBindingSession.id, binding.id));
    throw new VercelBindingError("BINDING_CLEANUP_FAILED", 502);
  }
  return "CANCELLED";
}

async function readBindingStatus(
  db: Db,
  binding: BindingRecord,
): Promise<{ status: BindingStatus; code?: string }> {
  if (binding.status === "CLEANUP_FAILED") {
    const target = binding.cleanupTarget;
    if (target === "COMPLETED" || target === "FAILED" || target === "CANCELLED") {
      const cleanupComplete = await terminalize(db, binding, target);
      return cleanupComplete
        ? { status: target }
        : { status: "CLEANUP_FAILED", code: "BINDING_CLEANUP_FAILED" };
    }
  }
  if (binding.status === "STARTING") {
    if (binding.expiresAt.getTime() <= Date.now()) {
      const cleanupComplete = await terminalize(db, binding, "FAILED");
      return { status: cleanupComplete ? "FAILED" : "CLEANUP_FAILED", code: "BINDING_EXPIRED" };
    }
    try {
      const sandbox = await getSandbox(binding.sandboxName);
      const marker = await sandbox.readFileToBuffer({ path: statusPath(binding.id) });
      const markerValue = marker?.toString("utf8");
      if (markerValue === "ready") {
        await updateBinding(db, binding, ["STARTING"], "READY");
        return { status: "READY" };
      }
      if (markerValue === "failed") {
        const cleanupComplete = await terminalize(db, binding, "FAILED");
        return {
          status: cleanupComplete ? "FAILED" : "CLEANUP_FAILED",
          code: cleanupComplete ? "BROWSER_UNAVAILABLE" : "BINDING_CLEANUP_FAILED",
        };
      }
    } catch (error) {
      if (error instanceof VercelBindingError && error.code === "SANDBOX_NOT_FOUND") {
        await updateBinding(db, binding, ["STARTING"], "FAILED");
        return { status: "FAILED", code: "BROWSER_UNAVAILABLE" };
      }
      throw error;
    }
  }
  return { status: binding.status };
}

async function readStateFromSandbox(binding: BindingRecord): Promise<{ state: AuthState; url: string }> {
  if (binding.expiresAt.getTime() <= Date.now()) {
    throw new VercelBindingError("BINDING_EXPIRED", 410);
  }
  const sandbox = await getSandbox(binding.sandboxName);
  const remoteStatePath = statePath(binding.id);
  const result = await sandbox.runCommand({
    cmd: "node",
    args: ["-e", `fetch("http://127.0.0.1:${bridgePort}/state", { method: "POST", headers: { authorization: "Bearer " + process.env.BINDING_BRIDGE_TOKEN } }).then((response) => { if (!response.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; })`],
    env: { BINDING_BRIDGE_TOKEN: bridgeToken(binding.id) },
    timeoutMs: 15_000,
  });
  if (result.exitCode !== 0) throw new VercelBindingError("BINDING_BROWSER_UNAVAILABLE", 503);

  let raw: Buffer | null = null;
  try {
    raw = await sandbox.readFileToBuffer({ path: remoteStatePath });
    if (!raw || raw.byteLength > 8 * 1024 * 1024 + 1024) {
      throw new VercelBindingError("AUTH_STATE_INVALID", 400);
    }
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new VercelBindingError("AUTH_STATE_INVALID", 400);
    }
    const envelope = parsed as Record<string, unknown>;
    if (typeof envelope.url !== "string" || !hasXAuthCookies(envelope.state)) {
      throw new VercelBindingError("AUTH_STATE_INVALID", 400);
    }
    return {
      url: envelope.url,
      state: envelope.state,
    };
  } finally {
    raw?.fill(0);
    await sandbox.runCommand({
      cmd: "rm",
      args: ["-f", remoteStatePath],
      timeoutMs: 5_000,
    }).catch(() => undefined);
  }
}

function isUniqueConflict(error: unknown): boolean {
  return error !== null && typeof error === "object" &&
    "code" in error && (error as { code?: unknown }).code === "23505";
}

export async function handleVercelBindingRequest(
  request: Request,
  action: "start" | "status" | "check" | "confirm" | "cancel",
  input: { userId: string; bindingId?: string; viewerOrigin?: string },
): Promise<Response> {
  if (!getInternalToken(request)) {
    return Response.json({ code: "UNAUTHENTICATED" }, { status: 401 });
  }
  if (!input.userId || input.userId.length > 128) {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }

  const headers = {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  };
  if (action === "start") {
    if (!input.viewerOrigin || !isViewerOrigin(input.viewerOrigin)) {
      return Response.json({ code: "INVALID_REQUEST" }, { status: 400, headers });
    }
    try {
      const result = await startBinding(input.userId, input.viewerOrigin);
      return Response.json(result, { status: 201, headers });
    } catch (error) {
      const bindingError = error instanceof VercelBindingError
        ? error
        : new VercelBindingError("BINDING_SERVICE_UNAVAILABLE", 503);
      return Response.json({ code: bindingError.code, ...bindingError.details }, {
        status: bindingError.status,
        headers,
      });
    }
  }

  if (!input.bindingId || !/^[0-9a-f-]{36}$/i.test(input.bindingId)) {
    return Response.json({ code: "BINDING_NOT_FOUND" }, { status: 404, headers });
  }
  let connection: ReturnType<typeof createDatabase> | undefined;
  try {
    connection = createConnection();
    const binding = await getBinding(connection.db, input.userId, input.bindingId);
    if (action === "status") {
      const status = await readBindingStatus(connection.db, binding);
      return Response.json(status, { headers });
    }
    if (action === "check") {
      const result = await checkBinding(connection.db, binding);
      return Response.json({ status: "CHECKED", ...result }, { headers });
    }
    if (action === "confirm") {
      const result = await confirmBinding(connection.db, binding);
      const code = result.cleanupComplete ? undefined : "BINDING_CLEANUP_FAILED";
      return Response.json({ status: result.cleanupComplete ? "COMPLETED" : "CLEANUP_FAILED", ...result, code }, {
        headers,
        status: result.cleanupComplete ? 200 : 202,
      });
    }
    const status = await cancelBinding(connection.db, binding);
    return Response.json({ status }, { headers });
  } catch (error) {
    const bindingError = error instanceof VercelBindingError
      ? error
      : new VercelBindingError("BINDING_SERVICE_UNAVAILABLE", 503);
    return Response.json({ code: bindingError.code }, {
      status: bindingError.status,
      headers,
    });
  } finally {
    await connection?.pool.end().catch(() => undefined);
  }
}
