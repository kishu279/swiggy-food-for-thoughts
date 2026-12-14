import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  GroupUpdatedPayload,
  OrderStatusPayload,
  RiskRedirectPayload,
} from "@campus-drop/shared";
import { REALTIME_MODE } from "./api.js";
import { toFriendlyError } from "./errors.js";
import {
  WS_FALLBACK_TIMEOUT_MS,
  computePollIntervalMs,
  createInitialRealtimeState,
  reduceRealtimeState,
  shouldOpenSocket,
  type SocketConnectionState,
} from "./realtime-mode.js";
import {
  createCampusSocket,
  joinRoom,
  subscribeGroupUpdated,
  subscribeOrderStatus,
  subscribeRiskRedirect,
} from "./socket.js";

export const RealtimeStatusContext =
  createContext<SocketConnectionState>("offline");

export function useRealtimeConnectionState(): SocketConnectionState {
  return useContext(RealtimeStatusContext);
}

export function usePollingRefetch(
  active: boolean,
  onPoll: () => void | Promise<void>,
): void {
  const pollRef = useRef(onPoll);
  pollRef.current = onPoll;

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timerId: number | undefined;

    const scheduleNext = () => {
      if (cancelled) return;
      const delayMs = computePollIntervalMs(Math.random());
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        void Promise.resolve(pollRef.current()).finally(() => {
          scheduleNext();
        });
      }, delayMs);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, [active]);
}

export function useAsyncResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  key: string,
  enabled = true,
) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const runLoad = useCallback(async () => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const next = await loaderRef.current(controller.signal);
      if (!controller.signal.aborted) {
        setData(next);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = toFriendlyError(err);
        if (message) {
          setError(message);
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [enabled, key]);

  useEffect(() => {
    void runLoad();
    return () => {
      controllerRef.current?.abort();
    };
  }, [runLoad]);

  return { data, setData, loading, error, reload: runLoad };
}

export function useCampusSocket(
  rooms: readonly string[],
  handlers: {
    onOrderStatus?: (payload: OrderStatusPayload) => void;
    onGroupUpdated?: (payload: GroupUpdatedPayload) => void;
    onRiskRedirect?: (payload: RiskRedirectPayload) => void;
    onReconnect?: () => void;
  },
  enabled = true,
): SocketConnectionState {
  const [modeState, setModeState] = useState(() =>
    createInitialRealtimeState(REALTIME_MODE),
  );
  const hasConnectedOnceRef = useRef(false);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const roomsKey = rooms.filter(Boolean).join(",");

  useEffect(() => {
    if (!enabled) {
      setModeState(createInitialRealtimeState(REALTIME_MODE));
      return;
    }

    setModeState(createInitialRealtimeState(REALTIME_MODE));

    const handleOffline = () =>
      setModeState((prev) =>
        reduceRealtimeState(prev, { type: "BROWSER_OFFLINE" }),
      );
    const handleOnline = () =>
      setModeState((prev) =>
        reduceRealtimeState(prev, { type: "BROWSER_ONLINE" }),
      );
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    if (!shouldOpenSocket(REALTIME_MODE)) {
      return () => {
        window.removeEventListener("offline", handleOffline);
        window.removeEventListener("online", handleOnline);
      };
    }

    const socket = createCampusSocket();
    const roomList = roomsKey ? roomsKey.split(",") : [];

    const joinAll = () => {
      for (const room of roomList) {
        void joinRoom(socket, room);
      }
    };

    const fallbackTimer =
      REALTIME_MODE === "auto"
        ? window.setTimeout(() => {
            setModeState((prev) =>
              reduceRealtimeState(prev, { type: "WS_TIMEOUT_5S" }),
            );
          }, WS_FALLBACK_TIMEOUT_MS)
        : undefined;

    socket.on("connect", () => {
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
      }
      setModeState((prev) =>
        reduceRealtimeState(prev, { type: "WS_CONNECTED" }),
      );
      joinAll();
      if (hasConnectedOnceRef.current) {
        handlersRef.current.onReconnect?.();
      }
      hasConnectedOnceRef.current = true;
    });

    socket.io.on("reconnect_attempt", () => {
      setModeState((prev) =>
        reduceRealtimeState(prev, { type: "WS_RECONNECT_ATTEMPT" }),
      );
    });

    socket.on("disconnect", () => {
      setModeState((prev) =>
        reduceRealtimeState(prev, { type: "WS_DISCONNECTED" }),
      );
    });

    socket.on("connect_error", () => {
      setModeState((prev) =>
        reduceRealtimeState(prev, { type: "WS_CONNECT_ERROR" }),
      );
    });

    const unsubOrder = subscribeOrderStatus(socket, (payload) => {
      handlersRef.current.onOrderStatus?.(payload);
    });
    const unsubGroup = subscribeGroupUpdated(socket, (payload) => {
      handlersRef.current.onGroupUpdated?.(payload);
    });
    const unsubRisk = subscribeRiskRedirect(socket, (payload) => {
      handlersRef.current.onRiskRedirect?.(payload);
    });

    return () => {
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
      }
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      unsubOrder();
      unsubGroup();
      unsubRisk();
      socket.disconnect();
    };
  }, [enabled, roomsKey]);

  if (!enabled) {
    return "offline";
  }
  return modeState.connectionState;
}

export function useTrackingRealtime(
  rooms: readonly string[],
  handlers: {
    onOrderStatus?: (payload: OrderStatusPayload) => void;
    onGroupUpdated?: (payload: GroupUpdatedPayload) => void;
    onRiskRedirect?: (payload: RiskRedirectPayload) => void;
  },
  reload: () => void | Promise<void>,
  enabled: boolean,
): void {
  const shellState = useRealtimeConnectionState();
  const trackState = useCampusSocket(
    rooms,
    { ...handlers, onReconnect: () => void reload() },
    enabled,
  );
  usePollingRefetch(
    enabled && (shellState === "polling" || trackState === "polling"),
    reload,
  );
}
