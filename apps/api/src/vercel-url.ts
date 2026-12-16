import type { IncomingMessage, Server as HttpServer } from "node:http";

function singleHeader(val: string | string[] | undefined): string | undefined {
  if (Array.isArray(val)) return val[0];
  return val;
}

/**
 * Restores the original `/api/...` route path when Vercel rewrites `/api/(.*)`
 * to `/api/index.mjs?__path=$1` (or provides an original URL header), before
 * Socket.IO and Express inspect `req.url`.
 */
export function normalizeVercelRequestUrl(
  req: Pick<IncomingMessage, "url" | "headers">,
  apiBasePath: string,
): void {
  const rawUrl = req.url ?? "/";
  const parsed = new URL(rawUrl, "http://localhost");
  const prefix = apiBasePath ? apiBasePath.replace(/\/+$/, "") : "";

  if (parsed.searchParams.has("__path")) {
    const sub = (parsed.searchParams.get("__path") ?? "").replace(/^\/+/, "");
    parsed.searchParams.delete("__path");
    const qs = parsed.searchParams.toString();
    const pathname = sub ? `${prefix}/${sub}` : prefix || "/";
    req.url = qs ? `${pathname}?${qs}` : pathname;
    return;
  }

  if (
    parsed.pathname === "/api/index.mjs" ||
    parsed.pathname === "/api/index"
  ) {
    const fallbackRaw =
      singleHeader(req.headers["x-vercel-original-url"]) ??
      singleHeader(req.headers["x-forwarded-uri"]) ??
      singleHeader(req.headers["x-matched-path"]);
    if (fallbackRaw && fallbackRaw.startsWith("/")) {
      const fb = new URL(fallbackRaw, "http://localhost");
      if (fb.pathname !== "/api/index.mjs" && fb.pathname !== "/api/index") {
        const sub = fb.pathname.replace(/^\/api\/?/, "").replace(/^\/+/, "");
        const merged = new URLSearchParams(fb.search);
        for (const [k, v] of parsed.searchParams.entries()) {
          if (!merged.has(k)) merged.append(k, v);
        }
        const qs = merged.toString();
        const pathname = sub ? `${prefix}/${sub}` : prefix || "/";
        req.url = qs ? `${pathname}?${qs}` : pathname;
      }
    }
  }
}

export function attachVercelUrlRewriter(
  httpServer: HttpServer,
  apiBasePath: string,
): void {
  httpServer.prependListener("request", (req) => {
    normalizeVercelRequestUrl(req, apiBasePath);
  });
  httpServer.prependListener("upgrade", (req) => {
    normalizeVercelRequestUrl(req, apiBasePath);
  });
}
