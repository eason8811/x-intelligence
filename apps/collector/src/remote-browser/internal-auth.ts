import { timingSafeEqual } from "node:crypto";

export function hasValidCollectorInternalToken(request: Request): boolean {
  const expected = process.env.COLLECTOR_INTERNAL_TOKEN?.trim();
  const authorization = request.headers.get("authorization");
  if (!expected || expected.length < 32 || !authorization?.startsWith("Bearer ")) {
    return false;
  }
  const suppliedBytes = Buffer.from(authorization.slice(7), "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return suppliedBytes.length === expectedBytes.length &&
    timingSafeEqual(suppliedBytes, expectedBytes);
}
