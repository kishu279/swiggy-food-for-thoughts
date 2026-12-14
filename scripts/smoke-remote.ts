import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface SmokeSocket {
  once(event: string, fn: (...args: unknown[]) => void): void;
  on(
    event: string,
    fn: (payload: { orderId?: string; status?: string }) => void,
  ): void;
  off(
    event: string,
    fn: (payload: { orderId?: string; status?: string }) => void,
  ): void;
  emit(event: string, payload: unknown, ack?: () => void): void;
  disconnect(): void;
}

const requireFromApi = createRequire(
  resolve(process.cwd(), "apps/api/package.json"),
);
const { io: socketIoClient } = requireFromApi("socket.io-client") as {
  io: (url: string, opts: Record<string, unknown>) => SmokeSocket;
};

export interface SmokeStepResult {
  step: string;
  status: number | string;
  ms: number;
  detail: string;
}

export interface SmokeOptions {
  baseUrl: string;
  staffCode: string;
  confirm: string | undefined;
  silent?: boolean;
}

export interface SmokeReport {
  baseUrl: string;
  steps: SmokeStepResult[];
  websocketOk: boolean;
  pollingFallbackWarned: boolean;
}

export function validateSmokeOptions(opts: SmokeOptions): URL {
  if (opts.confirm !== "yes") {
    throw new Error(
      "Refusing smoke run: set SMOKE_CONFIRM=yes explicitly to target a deployment.",
    );
  }
  if (!opts.baseUrl.trim()) {
    throw new Error("SMOKE_BASE_URL is required.");
  }

  let parsed: URL;
  try {
    parsed = new URL(opts.baseUrl.trim());
  } catch {
    throw new Error("SMOKE_BASE_URL must be a valid URL.");
  }

  const isLocal =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && isLocal)
  ) {
    throw new Error(
      `Refusing non-HTTPS SMOKE_BASE_URL (${parsed.origin}); http is allowed only for localhost/127.0.0.1.`,
    );
  }

  if (!opts.staffCode.trim()) {
    throw new Error("SMOKE_STAFF_CODE is required for rider and hub login.");
  }

  return parsed;
}

function extractSessionCookie(
  setCookies: string[],
  requireSecure: boolean,
): string {
  const match = setCookies.find((c) => c.startsWith("cd_session="));
  if (!match) {
    throw new Error("Login response did not set cd_session cookie");
  }
  const lower = match.toLowerCase();
  if (!lower.includes("httponly")) {
    throw new Error("Session cookie missing HttpOnly flag");
  }
  if (!lower.includes("samesite=lax")) {
    throw new Error("Session cookie missing SameSite=Lax flag");
  }
  if (requireSecure && !lower.includes("secure")) {
    throw new Error("Session cookie missing Secure flag over HTTPS");
  }
  const semi = match.indexOf(";");
  return semi >= 0 ? match.slice(0, semi) : match;
}

async function timedJson<T>(
  url: string,
  init: RequestInit,
  expectedStatus: number,
): Promise<{ data: T; status: number; ms: number; res: Response }> {
  const started = performance.now();
  const res = await fetch(url, init);
  const ms = Math.round(performance.now() - started);
  if (res.status !== expectedStatus) {
    let errCode = "";
    try {
      const parsed = (await res.json()) as { code?: unknown };
      if (typeof parsed.code === "string") errCode = ` code=${parsed.code}`;
    } catch {
      // ignore body parse failure
    }
    throw new Error(
      `Request ${init.method ?? "GET"} ${new URL(url).pathname} returned HTTP ${res.status}${errCode} (expected ${expectedStatus})`,
    );
  }
  const data = (await res.json()) as T;
  return { data, status: res.status, ms, res };
}

export async function runRemoteSmoke(opts: SmokeOptions): Promise<SmokeReport> {
  const parsed = validateSmokeOptions(opts);
  const origin = parsed.origin;
  const requireSecure = parsed.protocol === "https:";
  const steps: SmokeStepResult[] = [];
  const log = (msg: string) => {
    if (!opts.silent) console.log(msg);
  };

  // 1. Health check
  const health = await timedJson<{
    ok: boolean;
    deployTarget?: string;
    riskTickMode?: string;
  }>(`${origin}/api/health`, { method: "GET" }, 200);
  steps.push({
    step: "GET /api/health",
    status: health.status,
    ms: health.ms,
    detail: `deployTarget=${health.data.deployTarget ?? "?"} riskTickMode=${health.data.riskTickMode ?? "?"}`,
  });

  // 2. SPA HTML shell + static asset check
  const spaStart = performance.now();
  const spaRes = await fetch(`${origin}/`, { method: "GET" });
  const spaMs = Math.round(performance.now() - spaStart);
  if (spaRes.status !== 200) {
    throw new Error(`GET / returned HTTP ${spaRes.status}`);
  }
  const html = await spaRes.text();
  if (!html.includes('id="root"')) {
    throw new Error("GET / HTML does not contain root mount element");
  }
  steps.push({
    step: "GET /",
    status: spaRes.status,
    ms: spaMs,
    detail: `htmlBytes=${html.length}`,
  });

  const assetMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
  if (assetMatch?.[1]) {
    const assetPath = assetMatch[1];
    const assetStart = performance.now();
    const assetRes = await fetch(`${origin}${assetPath}`, { method: "GET" });
    const assetMs = Math.round(performance.now() - assetStart);
    const contentType = assetRes.headers.get("content-type") ?? "";
    if (assetRes.status !== 200 || !contentType.includes("javascript")) {
      throw new Error(
        `Asset ${assetPath} failed: status=${assetRes.status} contentType=${contentType}`,
      );
    }
    steps.push({
      step: `GET ${assetPath}`,
      status: assetRes.status,
      ms: assetMs,
      detail: contentType,
    });
  }

  // 3. Logins (student, rider, hub) without printing credentials or cookies
  const login = async (
    label: string,
    payload: Record<string, string>,
  ): Promise<string> => {
    const started = performance.now();
    const res = await fetch(`${origin}/api/auth/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const ms = Math.round(performance.now() - started);
    if (res.status !== 204) {
      throw new Error(`${label} login failed with HTTP ${res.status}`);
    }
    const cookie = extractSessionCookie(
      res.headers.getSetCookie(),
      requireSecure,
    );
    steps.push({
      step: `POST /api/auth/demo (${label})`,
      status: res.status,
      ms,
      detail: requireSecure
        ? "cookie Secure;HttpOnly;SameSite=Lax"
        : "cookie ok",
    });
    return cookie;
  };

  const studentCookie = await login("smoke-s1", {
    role: "student",
    studentId: "smoke-s1",
  });
  const riderCookie = await login("smoke-r1", {
    role: "rider",
    riderId: "smoke-r1",
    staffCode: opts.staffCode,
  });
  const hubCookie = await login("hub", {
    role: "hub",
    staffCode: opts.staffCode,
  });

  // 4. Discovery: hubs, slots, restaurants
  const hubsRes = await timedJson<Array<{ id: string; name: string }>>(
    `${origin}/api/hubs`,
    { headers: { Cookie: studentCookie } },
    200,
  );
  if (hubsRes.data.length === 0) {
    throw new Error("GET /api/hubs returned empty list");
  }
  const hub = hubsRes.data[0]!;
  steps.push({
    step: "GET /api/hubs",
    status: hubsRes.status,
    ms: hubsRes.ms,
    detail: `count=${hubsRes.data.length} selected=${hub.id}`,
  });

  const slotsRes = await timedJson<
    Array<{
      id: string;
      startsAt: string;
      endsAt: string;
      remaining: number;
    }>
  >(
    `${origin}/api/slots?hubId=${encodeURIComponent(hub.id)}`,
    { headers: { Cookie: studentCookie } },
    200,
  );
  const nowMs = Date.now();
  const openSlot =
    slotsRes.data.find(
      (s) => s.remaining > 0 && new Date(s.endsAt).getTime() > nowMs,
    ) ?? slotsRes.data.find((s) => s.remaining > 0);
  if (!openSlot) {
    throw new Error(
      `No slot with remaining capacity found for hub ${hub.id}; run /api/internal/maintenance first.`,
    );
  }
  steps.push({
    step: "GET /api/slots",
    status: slotsRes.status,
    ms: slotsRes.ms,
    detail: `slot=${openSlot.id} remaining=${openSlot.remaining}`,
  });

  const restaurantsRes = await timedJson<
    Array<{ id: string; items: Array<{ id: string }> }>
  >(`${origin}/api/restaurants`, { headers: { Cookie: studentCookie } }, 200);
  const restaurant = restaurantsRes.data[0];
  const item = restaurant?.items[0];
  if (!restaurant || !item) {
    throw new Error("GET /api/restaurants returned no restaurants/items");
  }
  steps.push({
    step: "GET /api/restaurants",
    status: restaurantsRes.status,
    ms: restaurantsRes.ms,
    detail: `count=${restaurantsRes.data.length}`,
  });

  // 5. Connect WebSocket client (optional: falls back cleanly with WARN)
  const socket = socketIoClient(origin, {
    path: "/api/socket.io",
    transports: ["websocket"],
    reconnection: false,
    timeout: 5000,
    extraHeaders: {
      Cookie: studentCookie,
    },
  });

  let websocketOk = false;
  let pollingFallbackWarned = false;
  const socketReady = new Promise<boolean>((resolveConn) => {
    const timer = setTimeout(() => resolveConn(false), 5000);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolveConn(true);
    });
    socket.once("connect_error", () => {
      clearTimeout(timer);
      resolveConn(false);
    });
  });

  try {
    // 6. Create order
    const orderRes = await timedJson<{ id: string; groupId: string }>(
      `${origin}/api/orders`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: studentCookie,
        },
        body: JSON.stringify({
          hubId: hub.id,
          slotId: openSlot.id,
          pickupMode: "HUB",
          restaurantId: restaurant.id,
          items: [{ itemId: item.id, qty: 1 }],
        }),
      },
      201,
    );
    const { id: orderId, groupId } = orderRes.data;
    steps.push({
      step: "POST /api/orders",
      status: orderRes.status,
      ms: orderRes.ms,
      detail: `orderId=${orderId} groupId=${groupId}`,
    });

    const connected = await socketReady;
    let statusEventPromise: Promise<boolean> = Promise.resolve(false);
    if (connected) {
      await new Promise<void>((resolveJoin) => {
        socket.emit("room.join", { room: `order:${orderId}` }, () =>
          resolveJoin(),
        );
        setTimeout(() => resolveJoin(), 1000);
      });
      statusEventPromise = new Promise<boolean>((resolveEv) => {
        const timer = setTimeout(() => resolveEv(false), 5000);
        const onStatus = (payload: { orderId?: string; status?: string }) => {
          if (payload.orderId === orderId && payload.status === "ASSIGNED") {
            clearTimeout(timer);
            socket.off("order.status", onStatus);
            resolveEv(true);
          }
        };
        socket.on("order.status", onStatus);
      });
    }

    // 7. Dispatch assign
    const assignRes = await timedJson<{ assignedCount: number }>(
      `${origin}/api/dispatch/slots/${encodeURIComponent(openSlot.id)}/assign`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: hubCookie,
        },
        body: JSON.stringify({ riderId: "smoke-r1" }),
      },
      200,
    );
    steps.push({
      step: "POST /api/dispatch/.../assign",
      status: assignRes.status,
      ms: assignRes.ms,
      detail: `assignedCount=${assignRes.data.assignedCount}`,
    });

    const gotWsEvent = await statusEventPromise;
    if (connected && gotWsEvent) {
      websocketOk = true;
      steps.push({
        step: "WS order.status",
        status: "OK",
        ms: 0,
        detail: "received ASSIGNED over websocket",
      });
    } else {
      pollingFallbackWarned = true;
      steps.push({
        step: "WS order.status",
        status: "WARN",
        ms: 0,
        detail: "WARN polling fallback required",
      });
    }

    // 8. Rider arrive
    const arriveRes = await timedJson<{ transitioned: number }>(
      `${origin}/api/rider/groups/${encodeURIComponent(groupId)}/arrive`,
      {
        method: "POST",
        headers: { Cookie: riderCookie },
      },
      200,
    );
    steps.push({
      step: "POST /api/rider/.../arrive",
      status: arriveRes.status,
      ms: arriveRes.ms,
      detail: `transitioned=${arriveRes.data.transitioned}`,
    });

    // 9. Hub mark ready
    const readyRes = await timedJson<{ status: string }>(
      `${origin}/api/hub/orders/${encodeURIComponent(orderId)}/ready`,
      {
        method: "POST",
        headers: { Cookie: hubCookie },
      },
      200,
    );
    steps.push({
      step: "POST /api/hub/orders/.../ready",
      status: readyRes.status,
      ms: readyRes.ms,
      detail: `status=${readyRes.data.status}`,
    });

    // 10. Student get QR (keep token in memory only; never print)
    const qrRes = await timedJson<{ token: string; expiresAt: string }>(
      `${origin}/api/orders/${encodeURIComponent(orderId)}/qr`,
      { headers: { Cookie: studentCookie } },
      200,
    );
    steps.push({
      step: "GET /api/orders/.../qr",
      status: qrRes.status,
      ms: qrRes.ms,
      detail: "token issued (redacted)",
    });

    // 11. Hub scan QR
    const scanRes = await timedJson<{ status: string }>(
      `${origin}/api/hub/scan`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: hubCookie,
        },
        body: JSON.stringify({ token: qrRes.data.token }),
      },
      200,
    );
    if (scanRes.data.status !== "PICKED_UP") {
      throw new Error(
        `Expected PICKED_UP after scan, got ${scanRes.data.status}`,
      );
    }
    steps.push({
      step: "POST /api/hub/scan",
      status: scanRes.status,
      ms: scanRes.ms,
      detail: `status=${scanRes.data.status}`,
    });

    // 12. Student feedback
    const fbRes = await timedJson<{ rating: number }>(
      `${origin}/api/feedback`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: studentCookie,
        },
        body: JSON.stringify({
          orderId,
          rating: 5,
          tag: "ON_TIME",
        }),
      },
      201,
    );
    steps.push({
      step: "POST /api/feedback",
      status: fbRes.status,
      ms: fbRes.ms,
      detail: `rating=${fbRes.data.rating}`,
    });
  } finally {
    socket.disconnect();
  }

  for (const s of steps) {
    log(
      `${s.step.padEnd(32)} | ${String(s.status).padEnd(6)} | ${String(s.ms).padStart(4)} ms | ${s.detail}`,
    );
  }
  if (pollingFallbackWarned) {
    log("WARN polling fallback required (WebSocket event not received)");
  }

  return {
    baseUrl: origin,
    steps,
    websocketOk,
    pollingFallbackWarned,
  };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runRemoteSmoke({
    baseUrl: process.env.SMOKE_BASE_URL ?? "",
    staffCode: process.env.SMOKE_STAFF_CODE ?? "",
    confirm: process.env.SMOKE_CONFIRM,
  }).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
