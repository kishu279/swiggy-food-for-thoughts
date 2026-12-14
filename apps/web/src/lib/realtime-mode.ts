export type RealtimeEnvMode = "auto" | "ws" | "poll";

export type SocketConnectionState =
  "connected" | "reconnecting" | "polling" | "offline";

export interface RealtimeModeState {
  mode: RealtimeEnvMode;
  activeTransport: "ws" | "poll";
  connectionState: SocketConnectionState;
  failedAttempts: number;
  backoffMs: number;
}

export type RealtimeModeEvent =
  | { type: "WS_CONNECTED" }
  | { type: "WS_CONNECT_ERROR" }
  | { type: "WS_RECONNECT_ATTEMPT" }
  | { type: "WS_TIMEOUT_5S" }
  | { type: "WS_DISCONNECTED" }
  | { type: "BROWSER_OFFLINE" }
  | { type: "BROWSER_ONLINE" };

export const WS_FALLBACK_TIMEOUT_MS = 5000;
export const WS_FALLBACK_MAX_FAILURES = 3;
export const WS_RECONNECT_BASE_MS = 1000;
export const WS_RECONNECT_MAX_MS = 30_000;
export const POLL_BASE_MS = 5000;
export const POLL_JITTER_MS = 1000;

export function parseRealtimeMode(raw?: string): RealtimeEnvMode {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "ws") return "ws";
  if (normalized === "poll") return "poll";
  return "auto";
}

export function computeReconnectBackoffMs(attempt: number): number {
  const clampedAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(
    WS_RECONNECT_BASE_MS * 2 ** clampedAttempt,
    WS_RECONNECT_MAX_MS,
  );
}

export function computePollIntervalMs(randomFraction = 0.5): number {
  const clamped = Math.max(0, Math.min(1, randomFraction));
  return Math.round(
    POLL_BASE_MS - POLL_JITTER_MS / 2 + clamped * POLL_JITTER_MS,
  );
}

export function shouldOpenSocket(mode: RealtimeEnvMode): boolean {
  return mode !== "poll";
}

export function createInitialRealtimeState(
  mode: RealtimeEnvMode,
): RealtimeModeState {
  if (mode === "poll") {
    return {
      mode,
      activeTransport: "poll",
      connectionState: "polling",
      failedAttempts: 0,
      backoffMs: WS_RECONNECT_BASE_MS,
    };
  }
  return {
    mode,
    activeTransport: "ws",
    connectionState: "reconnecting",
    failedAttempts: 0,
    backoffMs: WS_RECONNECT_BASE_MS,
  };
}

export function reduceRealtimeState(
  state: RealtimeModeState,
  event: RealtimeModeEvent,
): RealtimeModeState {
  if (state.mode === "poll") {
    if (event.type === "BROWSER_OFFLINE") {
      return { ...state, connectionState: "offline" };
    }
    if (event.type === "BROWSER_ONLINE") {
      return { ...state, connectionState: "polling" };
    }
    return state;
  }

  switch (event.type) {
    case "WS_CONNECTED":
      return {
        ...state,
        activeTransport: "ws",
        connectionState: "connected",
        failedAttempts: 0,
        backoffMs: WS_RECONNECT_BASE_MS,
      };
    case "WS_CONNECT_ERROR":
    case "WS_RECONNECT_ATTEMPT": {
      const nextFailures = state.failedAttempts + 1;
      const nextBackoff = computeReconnectBackoffMs(nextFailures - 1);
      if (state.mode === "auto" && nextFailures >= WS_FALLBACK_MAX_FAILURES) {
        return {
          ...state,
          activeTransport: "poll",
          connectionState: "polling",
          failedAttempts: nextFailures,
          backoffMs: nextBackoff,
        };
      }
      return {
        ...state,
        activeTransport: "ws",
        connectionState: "reconnecting",
        failedAttempts: nextFailures,
        backoffMs: nextBackoff,
      };
    }
    case "WS_TIMEOUT_5S":
      if (state.mode === "auto" && state.connectionState !== "connected") {
        return {
          ...state,
          activeTransport: "poll",
          connectionState: "polling",
        };
      }
      return state;
    case "WS_DISCONNECTED":
      if (state.activeTransport === "poll") {
        return state;
      }
      return {
        ...state,
        connectionState: "reconnecting",
      };
    case "BROWSER_OFFLINE":
      return {
        ...state,
        connectionState: "offline",
      };
    case "BROWSER_ONLINE":
      if (state.activeTransport === "poll") {
        return {
          ...state,
          connectionState: "polling",
        };
      }
      return {
        ...state,
        connectionState:
          state.connectionState === "connected" ? "connected" : "reconnecting",
      };
  }
}
