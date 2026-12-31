import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getCurrentSession } from "@/lib/auth-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getRelayOrigin(value: string | null): URL | null {
  if (!value) return null;
  try {
    const origin = new URL(value);
    if (
      origin.protocol !== "https:" ||
      !/^sb-[a-z0-9-]+\.vercel\.run$/i.test(origin.hostname) ||
      origin.origin !== value ||
      origin.pathname !== "/" || origin.search || origin.hash
    ) return null;
    return origin;
  } catch {
    return null;
  }
}

export async function GET(request: Request): Promise<Response> {
  const session = await getCurrentSession();
  if (!session) {
    return Response.json({ code: "UNAUTHENTICATED" }, {
      status: 401,
      headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  }

  const relayOrigin = getRelayOrigin(new URL(request.url).searchParams.get("origin"));
  if (!relayOrigin) {
    return Response.json({ code: "INVALID_VIEWER_ORIGIN" }, {
      status: 400,
      headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  }

  try {
    const templatePath = resolve(process.cwd(), "src/remote-browser/viewer-template.html");
    const template = await readFile(templatePath, "utf8");
    const appOrigin = new URL(request.url).origin;
    const html = template
      .replace(
        '<link rel="icon" href="data:,">',
        `<base href="${relayOrigin.origin}/">\n<link rel="icon" href="data:,">`,
      )
      .replace(
        '<script src="viewer.js"></script>',
        `<script src="${appOrigin}/remote-browser/viewer.js"></script>`,
      );
    const headers = new Headers({
      "cache-control": "no-store, max-age=0",
      "content-security-policy": [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src blob:",
        "worker-src blob:",
        `connect-src ${relayOrigin.origin} wss://${relayOrigin.host}`,
        `base-uri ${relayOrigin.origin}`,
        "frame-ancestors 'self'",
        "form-action 'none'",
        "object-src 'none'",
      ].join("; "),
      "content-type": "text/html; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    return new Response(html, { headers });
  } catch {
    return Response.json({ code: "VIEWER_UNAVAILABLE" }, {
      status: 503,
      headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  }
}
