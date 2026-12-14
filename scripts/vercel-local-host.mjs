import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

function isApiPath(urlPath = "/") {
  const pathOnly = urlPath.split("?")[0] ?? "/";
  return pathOnly === "/api" || pathOnly.startsWith("/api/");
}

function applyForwardedHeaders(req, hostHeader) {
  if (!req.headers["x-forwarded-proto"]) {
    req.headers["x-forwarded-proto"] = "http";
  }
  if (!req.headers["x-forwarded-host"] && hostHeader) {
    req.headers["x-forwarded-host"] = hostHeader;
  }
  if (!req.headers["x-forwarded-for"]) {
    req.headers["x-forwarded-for"] = req.socket.remoteAddress ?? "127.0.0.1";
  }
}

function resolveStaticFile(distDir, rawPath) {
  const cleanPath = decodeURIComponent(rawPath.split("?")[0] ?? "/").replace(
    /^\/+/,
    "",
  );
  const candidate = resolve(distDir, cleanPath || "index.html");
  if (candidate !== distDir && !candidate.startsWith(`${distDir}${sep}`)) {
    return null;
  }
  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate;
  }
  return resolve(distDir, "index.html");
}

async function main() {
  const port = Number(process.env.PORT || "3080");
  const host = process.env.HOST || "127.0.0.1";
  const distDir = resolve(
    process.cwd(),
    process.env.WEB_DIST_DIR || "apps/web/dist",
  );
  const apiEntryPath = resolve(process.cwd(), "api/index.mjs");

  if (!existsSync(apiEntryPath)) {
    throw new Error(
      `Missing ${apiEntryPath}; run "pnpm build:api" before starting vercel-local-host.`,
    );
  }
  if (!existsSync(resolve(distDir, "index.html"))) {
    throw new Error(
      `Missing ${resolve(distDir, "index.html")}; build @campus-drop/web first.`,
    );
  }

  const mod = await import(pathToFileURL(apiEntryPath).href);
  const apiServer = mod.default;
  if (!apiServer || typeof apiServer.emit !== "function") {
    throw new Error("api/index.mjs default export must be a Node http.Server");
  }
  if (apiServer.listening) {
    throw new Error("api/index.mjs must not call listen() in serverless mode");
  }

  const hostServer = createServer((req, res) => {
    const url = req.url ?? "/";
    if (isApiPath(url)) {
      applyForwardedHeaders(req, req.headers.host);
      apiServer.emit("request", req, res);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Not Found");
      return;
    }

    const filePath = resolveStaticFile(distDir, url);
    if (!filePath || !existsSync(filePath)) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Not Found");
      return;
    }

    const ext = extname(filePath);
    res.statusCode = 200;
    res.setHeader(
      "Content-Type",
      MIME_TYPES[ext] ?? "application/octet-stream",
    );
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    res.end(readFileSync(filePath));
  });

  hostServer.on("upgrade", (req, socket, head) => {
    if (isApiPath(req.url ?? "/")) {
      applyForwardedHeaders(req, req.headers.host);
      apiServer.emit("upgrade", req, socket, head);
      return;
    }
    socket.destroy();
  });

  const shutdown = () => {
    hostServer.close(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  hostServer.listen(port, host, () => {
    console.log(`VERCEL_LOCAL_LISTENING http://${host}:${port}`);
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
