import type { XCredentials } from "./types";
import { getViewer } from "./vendor/upstream/libs/core/Core.fetch.mjs";

export interface XViewerIdentity {
  xUserId: string;
  username: string;
}

export interface XViewerFailureDetails {
  upstreamStatus?: number;
  upstreamCode?: string;
  transportCode?: string;
}

export interface XViewerResponseShape {
  httpStatus?: number;
  responseBodyFieldNames: string[];
  graphqlDataFieldNames: string[];
  presentNodes: string[];
  presentIdFields: string[];
  presentUsernameFields: string[];
  graphqlErrorCount: number;
}

export class XViewerIdentityError extends Error {
  constructor(
    public readonly code: "X_VIEWER_UNAVAILABLE" | "X_VIEWER_IDENTITY_MISSING",
    public readonly failureDetails?: XViewerFailureDetails,
    public readonly responseShape?: XViewerResponseShape,
  ) {
    super(code);
    this.name = "XViewerIdentityError";
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringValue(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0);
}

function safeFieldNames(value: Record<string, unknown> | undefined): string[] {
  return value
    ? Object.keys(value)
        .filter((field) => /^[A-Za-z_][A-Za-z0-9_]{0,47}$/.test(field))
        .sort()
        .slice(0, 24)
    : [];
}

function safeFailureDetails(error: unknown): XViewerFailureDetails {
  const outer = object(error);
  const nested = object(outer?.e);
  const response = object(nested?.response) ?? object(outer?.response);
  const status = response?.status;
  const rawCode = outer?.code;
  const upstreamCode = typeof rawCode === "number" && Number.isInteger(rawCode)
    ? String(rawCode)
    : typeof rawCode === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(rawCode)
      ? rawCode
      : undefined;
  const rawTransportCode = nested?.code ?? outer?.code;
  const allowedTransportCodes = new Set([
    "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "ENOTFOUND",
    "ERR_CANCELED", "ERR_NETWORK",
  ]);

  return {
    ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
      ? { upstreamStatus: status }
      : {}),
    ...(upstreamCode ? { upstreamCode } : {}),
    ...(typeof rawTransportCode === "string" && allowedTransportCodes.has(rawTransportCode)
      ? { transportCode: rawTransportCode }
      : {}),
  };
}

function responseShape(response: unknown): XViewerResponseShape {
  const responseObject = object(response);
  const responseBody = object(responseObject?.data);
  const graphqlData = object(responseBody?.data);
  const payload = graphqlData ?? responseBody;
  const status = responseObject?.status;
  const viewer = object(payload?.viewer);
  const userResults = object(viewer?.user_results);
  const nestedResult = object(userResults?.result);
  const directUser = object(viewer?.user);
  const result = nestedResult ?? directUser;
  const legacy = object(result?.legacy);
  const core = object(result?.core);
  const hasStringField = (value: Record<string, unknown> | undefined, field: string) =>
    typeof value?.[field] === "string" && value[field].length > 0;
  const presentNodes: string[] = [];
  if (responseBody) presentNodes.push("response_body");
  if (graphqlData) presentNodes.push("graphql_data");
  if (viewer) presentNodes.push("viewer");
  if (userResults) presentNodes.push("user_results");
  if (nestedResult) presentNodes.push("user_results.result");
  if (directUser) presentNodes.push("user");
  if (legacy) presentNodes.push("legacy");
  if (core) presentNodes.push("core");
  const usernameCandidates: Array<[
    string,
    Record<string, unknown> | undefined,
    string,
  ]> = [
    ["legacy.screen_name", legacy, "screen_name"],
    ["screen_name", result, "screen_name"],
    ["username", result, "username"],
    ["core.screen_name", core, "screen_name"],
  ];

  return {
    ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
      ? { httpStatus: status }
      : {}),
    responseBodyFieldNames: safeFieldNames(responseBody),
    graphqlDataFieldNames: safeFieldNames(graphqlData),
    presentNodes,
    presentIdFields: ["rest_id", "id_str", "id"]
      .filter((field) => hasStringField(result, field)),
    presentUsernameFields: usernameCandidates
      .filter((entry) => hasStringField(entry[1], entry[2]))
      .map((entry) => entry[0]),
    graphqlErrorCount: Array.isArray(responseBody?.errors)
      ? responseBody.errors.length
      : Array.isArray(payload?.errors)
        ? payload.errors.length
        : 0,
  };
}

export async function identifyXViewer(
  credentials: XCredentials,
): Promise<XViewerIdentity> {
  let response: unknown;
  try {
    response = await getViewer({
      cookie: {
        auth_token: credentials.authToken,
        ct0: credentials.csrfToken,
      },
      guest_token: {},
    });
  } catch (error) {
    throw new XViewerIdentityError("X_VIEWER_UNAVAILABLE", safeFailureDetails(error));
  }

  const responseObject = object(response);
  const responseBody = object(responseObject?.data);
  const payload = object(responseBody?.data) ?? responseBody;
  const viewer = object(payload?.viewer);
  const userResults = object(viewer?.user_results);
  const result = object(userResults?.result) ?? object(viewer?.user);
  const legacy = object(result?.legacy);
  const core = object(result?.core);
  const xUserId = stringValue(result?.rest_id, result?.id_str, result?.id);
  const username = stringValue(
    legacy?.screen_name,
    result?.screen_name,
    result?.username,
    core?.screen_name,
  );

  if (!xUserId || !/^\d{1,30}$/.test(xUserId) || !username || !/^[A-Za-z0-9_]{1,15}$/.test(username)) {
    throw new XViewerIdentityError(
      "X_VIEWER_IDENTITY_MISSING",
      undefined,
      responseShape(response),
    );
  }
  return { xUserId, username };
}
