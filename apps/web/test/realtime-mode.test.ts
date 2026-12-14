import { describe, expect, it } from "vitest";
import {
  computePollIntervalMs,
  computeReconnectBackoffMs,
  createInitialRealtimeState,
  parseRealtimeMode,
  reduceRealtimeState,
  shouldOpenSocket,
  WS_FALLBACK_MAX_FAILURES,
  WS_FALLBACK_TIMEOUT_MS,
  WS_RECONNECT_BASE_MS,
  WS_RECONNECT_MAX_MS,
} from "../src/lib/realtime-mode.js";

describe("T-DP-10 web realtime mode & fallback state machine", () => {
  it("parses valid realtime env modes and defaults unknown values to auto", () => {
    expect(parseRealtimeMode("auto")).toBe("auto");
    expect(parseRealtimeMode("ws")).toBe("ws");
    expect(parseRealtimeMode("poll")).toBe("poll");
    expect(parseRealtimeMode("  POLL ")).toBe("poll");
    expect(parseRealtimeMode(undefined)).toBe("auto");
    expect(parseRealtimeMode("invalid")).toBe("auto");
  });

  it("downgrades auto mode on 5s timeout or 3 consecutive failures and restores on WS_CONNECTED", () => {
    const start = createInitialRealtimeState("auto");
    expect(start.connectionState).toBe("reconnecting");
    expect(start.activeTransport).toBe("ws");
    expect(shouldOpenSocket("auto")).toBe(true);
    expect(WS_FALLBACK_TIMEOUT_MS).toBe(5000);
    expect(computePollIntervalMs(0)).toBe(4500);
    expect(computePollIntervalMs(0.5)).toBe(5000);
    expect(computePollIntervalMs(1)).toBe(5500);

    // 5s initial handshake timeout downgrades auto to polling
    const timedOut = reduceRealtimeState(start, { type: "WS_TIMEOUT_5S" });
    expect(timedOut.activeTransport).toBe("poll");
    expect(timedOut.connectionState).toBe("polling");

    // Or 3 consecutive connect errors downgrade auto to polling with capped exponential backoff
    let state = createInitialRealtimeState("auto");
    for (let i = 1; i < WS_FALLBACK_MAX_FAILURES; i += 1) {
      state = reduceRealtimeState(state, { type: "WS_CONNECT_ERROR" });
      expect(state.activeTransport).toBe("ws");
      expect(state.connectionState).toBe("reconnecting");
      expect(state.failedAttempts).toBe(i);
    }
    state = reduceRealtimeState(state, { type: "WS_CONNECT_ERROR" });
    expect(state.activeTransport).toBe("poll");
    expect(state.connectionState).toBe("polling");
    expect(state.failedAttempts).toBe(WS_FALLBACK_MAX_FAILURES);

    // Reconnecting successfully restores connected state and resets counter
    const recovered = reduceRealtimeState(state, { type: "WS_CONNECTED" });
    expect(recovered.activeTransport).toBe("ws");
    expect(recovered.connectionState).toBe("connected");
    expect(recovered.failedAttempts).toBe(0);
    expect(recovered.backoffMs).toBe(WS_RECONNECT_BASE_MS);
  });

  it("keeps ws mode out of polling and keeps poll mode socket-free across offline/online", () => {
    let wsState = createInitialRealtimeState("ws");
    expect(shouldOpenSocket("ws")).toBe(true);
    for (let i = 0; i < 6; i += 1) {
      wsState = reduceRealtimeState(wsState, { type: "WS_CONNECT_ERROR" });
    }
    wsState = reduceRealtimeState(wsState, { type: "WS_TIMEOUT_5S" });
    expect(wsState.activeTransport).toBe("ws");
    expect(wsState.connectionState).toBe("reconnecting");

    let pollState = createInitialRealtimeState("poll");
    expect(shouldOpenSocket("poll")).toBe(false);
    expect(pollState.activeTransport).toBe("poll");
    expect(pollState.connectionState).toBe("polling");

    pollState = reduceRealtimeState(pollState, { type: "WS_CONNECTED" });
    expect(pollState.activeTransport).toBe("poll");
    expect(pollState.connectionState).toBe("polling");

    pollState = reduceRealtimeState(pollState, { type: "BROWSER_OFFLINE" });
    expect(pollState.connectionState).toBe("offline");
    pollState = reduceRealtimeState(pollState, { type: "BROWSER_ONLINE" });
    expect(pollState.connectionState).toBe("polling");
  });

  it("caps reconnect backoff at 30 seconds", () => {
    expect(computeReconnectBackoffMs(0)).toBe(WS_RECONNECT_BASE_MS);
    expect(computeReconnectBackoffMs(1)).toBe(2000);
    expect(computeReconnectBackoffMs(2)).toBe(4000);
    expect(computeReconnectBackoffMs(4)).toBe(16000);
    expect(computeReconnectBackoffMs(5)).toBe(WS_RECONNECT_MAX_MS);
    expect(computeReconnectBackoffMs(20)).toBe(WS_RECONNECT_MAX_MS);
  });
});
