import { useCallback, useEffect, useRef, useState } from "react";
import type {
  GroupUpdatedPayload,
  OrderStatusPayload,
  RiskRedirectPayload,
} from "@campus-drop/shared";
import type { SocketConnectionState } from "../components/ConnectionDot.js";
import { toFriendlyError } from "./errors.js";
import {
  createCampusSocket,
  joinRoom,
  subscribeGroupUpdated,
  subscribeOrderStatus,
  subscribeRiskRedirect,
} from "./socket.js";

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
  const [state, setState] = useState<SocketConnectionState>("offline");
  const hasConnectedOnceRef = useRef(false);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const roomsKey = rooms.filter(Boolean).join(",");

  useEffect(() => {
    if (!enabled) {
      setState("offline");
      return;
    }

    const socket = createCampusSocket();
    const roomList = roomsKey ? roomsKey.split(",") : [];

    const joinAll = () => {
      for (const room of roomList) {
        void joinRoom(socket, room);
      }
    };

    socket.on("connect", () => {
      setState("connected");
      joinAll();
      if (hasConnectedOnceRef.current) {
        handlersRef.current.onReconnect?.();
      }
      hasConnectedOnceRef.current = true;
    });

    socket.io.on("reconnect_attempt", () => {
      setState("reconnecting");
    });

    socket.on("disconnect", () => {
      setState("offline");
    });

    socket.on("connect_error", () => {
      setState("offline");
    });

    const handleOffline = () => setState("offline");
    const handleOnline = () => {
      if (!socket.connected) setState("reconnecting");
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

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
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      unsubOrder();
      unsubGroup();
      unsubRisk();
      socket.disconnect();
    };
  }, [enabled, roomsKey]);

  return state;
}
