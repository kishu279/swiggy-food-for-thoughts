import {
  FEEDBACK_TAGS,
  METRIC_TYPES,
  type FeedbackDto,
  type FeedbackTag,
  type MetricsSummary,
} from "@campus-drop/shared";
import QRCode from "qrcode";
import { type FormEvent, useEffect, useState } from "react";
import {
  BrowserRouter,
  Link,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router";
import {
  ApiClientError,
  type DemoRole,
  type GroupDto,
  type HubDto,
  type OrderDto,
  type PickupQrDto,
  type RiderGroupSummaryDto,
  type SlotDto,
  advanceDemoClock,
  arriveRiderGroup,
  createOrder,
  demoLogin,
  fetchGroup,
  fetchHealth,
  fetchHubOrders,
  fetchHubs,
  fetchMetricsSummary,
  fetchOrder,
  fetchOrderQr,
  fetchOrders,
  fetchRiderGroups,
  fetchSlots,
  joinGroupTracking,
  markHubOrderReady,
  scanHubToken,
  submitOrderFeedback,
  triggerDemoRiskTick,
} from "./lib/api.js";
import {
  createCampusSocket,
  joinRoom,
  subscribeGroupUpdated,
  subscribeOrderStatus,
  subscribeRiskRedirect,
} from "./lib/socket.js";

function LoginPage() {
  const navigate = useNavigate();
  const [role, setRole] = useState<DemoRole>("student");
  const [studentId, setStudentId] = useState("stu-1");
  const [riderId, setRiderId] = useState("rider-1");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await demoLogin(
        role,
        role === "student"
          ? { studentId: studentId.trim() }
          : role === "rider"
            ? { riderId: riderId.trim() }
            : undefined,
      );
      if (role === "rider") {
        void navigate("/rider");
      } else if (role === "hub") {
        void navigate("/hub");
      } else {
        void navigate("/orders");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card">
      <h1>Demo Login</h1>
      <p className="muted">
        Sign in with a demo role to place orders, update rider arrivals, or
        verify hub pickups.
      </p>
      {error ? <div className="error">{error}</div> : null}
      <form className="stack" onSubmit={(e) => void handleSubmit(e)}>
        <div className="field">
          <label htmlFor="role">Role</label>
          <select
            id="role"
            value={role}
            onChange={(e) => setRole(e.target.value as DemoRole)}
          >
            <option value="student">Student</option>
            <option value="rider">Rider</option>
            <option value="hub">Hub Staff</option>
          </select>
        </div>

        {role === "student" ? (
          <div className="field">
            <label htmlFor="studentId">Student ID</label>
            <input
              id="studentId"
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              placeholder="stu-1"
              required
            />
          </div>
        ) : null}

        {role === "rider" ? (
          <div className="field">
            <label htmlFor="riderId">Rider ID</label>
            <input
              id="riderId"
              value={riderId}
              onChange={(e) => setRiderId(e.target.value)}
              placeholder="rider-1"
              required
            />
          </div>
        ) : null}

        <div className="row">
          <button type="submit" disabled={submitting}>
            {submitting ? "Signing in..." : "Sign in"}
          </button>
        </div>
      </form>
    </section>
  );
}

function OrdersPage() {
  const navigate = useNavigate();
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [hubs, setHubs] = useState<HubDto[]>([]);
  const [slots, setSlots] = useState<SlotDto[]>([]);
  const [hubId, setHubId] = useState("");
  const [slotId, setSlotId] = useState("");
  const [swiggyOrderRef, setSwiggyOrderRef] = useState("SWG-DEMO-101");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [loadedHubs, loadedOrders] = await Promise.all([
          fetchHubs(),
          fetchOrders(),
        ]);
        if (!active) {
          return;
        }
        setHubs(loadedHubs);
        setOrders(loadedOrders);
        if (loadedHubs[0]) {
          setHubId(loadedHubs[0].id);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hubId) {
      return;
    }
    let active = true;
    void fetchSlots(hubId)
      .then((loadedSlots) => {
        if (!active) {
          return;
        }
        setSlots(loadedSlots);
        setSlotId(loadedSlots[0]?.id ?? "");
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load slots");
        }
      });
    return () => {
      active = false;
    };
  }, [hubId]);

  async function handleCreateOrder(event: FormEvent) {
    event.preventDefault();
    if (!hubId || !slotId) {
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const created = await createOrder({
        hubId,
        slotId,
        swiggyOrderRef: swiggyOrderRef.trim(),
      });
      void navigate(`/orders/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Order failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="stack">
      <section className="card">
        <h2>Place Campus Drop Order</h2>
        {error ? <div className="error">{error}</div> : null}
        <form className="stack" onSubmit={(e) => void handleCreateOrder(e)}>
          <div className="field">
            <label htmlFor="hubId">Campus Hub</label>
            <select
              id="hubId"
              value={hubId}
              onChange={(e) => setHubId(e.target.value)}
            >
              {hubs.map((hub) => (
                <option key={hub.id} value={hub.id}>
                  {hub.name} ({hub.id})
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="slotId">Delivery Window</label>
            <select
              id="slotId"
              value={slotId}
              onChange={(e) => setSlotId(e.target.value)}
            >
              {slots.map((slot) => (
                <option key={slot.id} value={slot.id}>
                  {new Date(slot.startsAt).toLocaleTimeString()} -{" "}
                  {new Date(slot.endsAt).toLocaleTimeString()} ({slot.remaining}{" "}
                  left)
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="swiggyRef">Swiggy Order Reference</label>
            <input
              id="swiggyRef"
              value={swiggyOrderRef}
              onChange={(e) => setSwiggyOrderRef(e.target.value)}
              required
            />
          </div>

          <div className="row">
            <button type="submit" disabled={submitting || !slotId}>
              {submitting ? "Placing..." : "Place Order"}
            </button>
          </div>
        </form>
      </section>

      <section className="card">
        <h2>Your Orders</h2>
        {loading ? (
          <p className="muted">Loading orders...</p>
        ) : orders.length === 0 ? (
          <p className="muted">No orders yet. Place one above.</p>
        ) : (
          <ul className="list">
            {orders.map((order) => (
              <li key={order.id} className="list-item">
                <div>
                  <strong>{order.id}</strong>{" "}
                  <span className="badge">{order.status}</span>
                  <div className="muted">
                    Hub {order.hubId} • Slot {order.slotId}
                  </div>
                </div>
                <Link to={`/orders/${order.id}`}>Track live</Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function formatCountdown(expiresAtIso: string, nowMs: number): string {
  const diffSec = Math.max(
    0,
    Math.floor((new Date(expiresAtIso).getTime() - nowMs) / 1000),
  );
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

function OrderTrackingPage() {
  const { id } = useParams<{ id: string }>();
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [group, setGroup] = useState<GroupDto | null>(null);
  const [qr, setQr] = useState<PickupQrDto | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [connected, setConnected] = useState(false);
  const [optedIn, setOptedIn] = useState(false);
  const [lastRedirect, setLastRedirect] = useState<string | null>(null);
  const [rating, setRating] = useState<number>(5);
  const [tag, setTag] = useState<FeedbackTag | "">("");
  const [note, setNote] = useState("");
  const [feedbackSubmitted, setFeedbackSubmitted] =
    useState<FeedbackDto | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) {
      return;
    }
    let active = true;
    async function load() {
      try {
        const loadedOrder = await fetchOrder(id!);
        if (!active) {
          return;
        }
        setOrder(loadedOrder);
        if (loadedOrder.groupId) {
          const loadedGroup = await fetchGroup(loadedOrder.groupId);
          if (active) {
            setGroup(loadedGroup);
          }
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load order");
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [id]);

  const groupId = order?.groupId ?? null;
  const orderStatus = order?.status ?? null;

  useEffect(() => {
    if (!id || orderStatus !== "READY") {
      setQr(null);
      setQrDataUrl(null);
      return;
    }
    let active = true;
    void fetchOrderQr(id)
      .then(async (loadedQr) => {
        if (!active) {
          return;
        }
        setQr(loadedQr);
        const dataUrl = await QRCode.toDataURL(loadedQr.token, { width: 220 });
        if (active) {
          setQrDataUrl(dataUrl);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load QR");
        }
      });
    return () => {
      active = false;
    };
  }, [id, orderStatus]);

  useEffect(() => {
    if (!qr) {
      return;
    }
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [qr]);

  useEffect(() => {
    if (!id) {
      return;
    }
    const socket = createCampusSocket();

    socket.on("connect", () => {
      setConnected(true);
      void joinRoom(socket, `order:${id}`);
      if (groupId) {
        void joinRoom(socket, `group:${groupId}`);
      }
    });

    socket.on("disconnect", () => {
      setConnected(false);
    });

    const unsubOrder = subscribeOrderStatus(socket, (payload) => {
      if (payload.orderId === id) {
        if (payload.status === "REDIRECTED") {
          void fetchOrder(id)
            .then(async (freshOrder) => {
              setOrder(freshOrder);
              if (freshOrder.groupId) {
                const freshGroup = await fetchGroup(freshOrder.groupId);
                setGroup(freshGroup);
              }
            })
            .catch(() => undefined);
        } else {
          setOrder((prev) =>
            prev ? { ...prev, status: payload.status } : prev,
          );
        }
      }
    });

    const unsubGroup = subscribeGroupUpdated(socket, (payload) => {
      if (groupId && payload.groupId === groupId) {
        setGroup((prev) =>
          prev
            ? {
                ...prev,
                status: payload.status,
                memberCount: payload.memberCount,
              }
            : prev,
        );
      }
    });

    const unsubRedirect = subscribeRiskRedirect(socket, (payload) => {
      if (payload.orderId === id) {
        setLastRedirect(`${payload.action}: ${payload.message}`);
      }
    });

    return () => {
      unsubOrder();
      unsubGroup();
      unsubRedirect();
      socket.disconnect();
    };
  }, [id, groupId]);

  async function handleOptIn() {
    if (!order || !group) {
      return;
    }
    try {
      const updated = await joinGroupTracking(group.id, order.id);
      setGroup(updated);
      setOptedIn(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to join group");
    }
  }

  async function handleSubmitFeedback(e: FormEvent) {
    e.preventDefault();
    if (!order) {
      return;
    }
    setFeedbackError(null);
    setSubmittingFeedback(true);
    try {
      const saved = await submitOrderFeedback({
        orderId: order.id,
        rating,
        ...(tag !== "" ? { tag } : {}),
        ...(note.length > 0 ? { note } : {}),
      });
      setFeedbackSubmitted(saved);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedbackError(`${err.code}: ${err.message}`);
      } else {
        setFeedbackError(
          err instanceof Error ? err.message : "Failed to submit feedback",
        );
      }
    } finally {
      setSubmittingFeedback(false);
    }
  }

  if (error) {
    return (
      <section className="card">
        <div className="error">{error}</div>
        <p>
          <Link to="/orders">Back to orders</Link>
        </p>
      </section>
    );
  }

  if (!order) {
    return (
      <section className="card">
        <p className="muted">Loading tracking details...</p>
      </section>
    );
  }

  return (
    <div className="stack">
      <section className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h1>Order {order.id}</h1>
          <span className="badge">
            {connected ? "Live connected" : "Connecting..."}
          </span>
        </div>
        <p>
          Status: <span className="badge">{order.status}</span>
        </p>
        <p className="muted">
          Hub: {order.hubId} • Slot: {order.slotId} • Swiggy:{" "}
          {order.swiggyOrderRef}
        </p>
        {order.status === "PICKED_UP" ? (
          <div className="success">Picked up</div>
        ) : null}
        {lastRedirect ? <div className="notice">{lastRedirect}</div> : null}
      </section>

      {order.status === "PICKED_UP" ? (
        <section className="card stack">
          <h2>Rate Pickup Experience</h2>
          {feedbackError ? <div className="error">{feedbackError}</div> : null}
          {feedbackSubmitted ? (
            <div className="stack">
              <div className="success">
                Thank you for your feedback! Rating: {feedbackSubmitted.rating}
                /5
                {feedbackSubmitted.tag ? ` • ${feedbackSubmitted.tag}` : ""}
              </div>
              {feedbackSubmitted.note ? (
                <p className="muted">Note: {feedbackSubmitted.note}</p>
              ) : null}
            </div>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => void handleSubmitFeedback(e)}
            >
              <div className="field">
                <label>Rating (1–5)</label>
                <div className="row">
                  {[1, 2, 3, 4, 5].map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={`rating-btn${rating === value ? " selected" : ""}`}
                      onClick={() => setRating(value)}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label htmlFor="feedbackTag">Tag (optional)</label>
                <select
                  id="feedbackTag"
                  value={tag}
                  onChange={(e) => setTag(e.target.value as FeedbackTag | "")}
                >
                  <option value="">None</option>
                  {FEEDBACK_TAGS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="feedbackNote">
                  Note (optional, {note.length}/280)
                </label>
                <textarea
                  id="feedbackNote"
                  rows={3}
                  maxLength={280}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Share quick feedback on handoff or timing..."
                />
              </div>
              <div className="row">
                <button type="submit" disabled={submittingFeedback}>
                  {submittingFeedback ? "Submitting..." : "Submit feedback"}
                </button>
              </div>
            </form>
          )}
        </section>
      ) : null}

      {order.status === "READY" && qr ? (
        <section className="card stack">
          <h2>Pickup QR Code</h2>
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`Pickup QR for order ${order.id}`}
              width={220}
              height={220}
            />
          ) : null}
          <p>
            Expires in: <strong>{formatCountdown(qr.expiresAt, nowMs)}</strong>
          </p>
          <div className="field">
            <label htmlFor="pickupToken">Signed Pickup Token</label>
            <input id="pickupToken" value={qr.token} readOnly />
          </div>
        </section>
      ) : null}

      {group ? (
        <section className="card">
          <h2>Group {group.id}</h2>
          <p>
            Group Status: <span className="badge">{group.status}</span> •
            Members: <strong>{group.memberCount}</strong> • Shared tracking
            opted-in: <strong>{group.optedInCount ?? 0}</strong>
          </p>
          <div className="row">
            <button
              type="button"
              className="secondary"
              disabled={optedIn}
              onClick={() => void handleOptIn()}
            >
              {optedIn
                ? "Opted in to shared tracking"
                : "Opt in to shared tracking"}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function RiderPage() {
  const [groups, setGroups] = useState<RiderGroupSummaryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const loaded = await fetchRiderGroups();
    setGroups(loaded);
  }

  useEffect(() => {
    let active = true;
    void fetchRiderGroups()
      .then((loaded) => {
        if (active) {
          setGroups(loaded);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleArrive(groupId: string) {
    setError(null);
    setMessage(null);
    try {
      const res = await arriveRiderGroup(groupId);
      setMessage(
        `Marked ${res.transitioned} order(s) AT_HUB for group ${groupId}.`,
      );
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Arrival update failed");
    }
  }

  return (
    <section className="card stack">
      <h1>Rider Groups</h1>
      {message ? <div className="success">{message}</div> : null}
      {error ? <div className="error">{error}</div> : null}
      {loading ? (
        <p className="muted">Loading assigned groups...</p>
      ) : groups.length === 0 ? (
        <p className="muted">No groups assigned to this rider yet.</p>
      ) : (
        <ul className="list">
          {groups.map((group) => (
            <li key={group.id} className="list-item">
              <div>
                <strong>{group.id}</strong>{" "}
                <span className="badge">{group.status}</span>
                <div className="muted">
                  Hub {group.hubId} • Slot {group.slotId} • Your orders:{" "}
                  {group.riderOrderCount} (pending arrival:{" "}
                  {group.pendingArrivalCount})
                </div>
              </div>
              <button
                type="button"
                disabled={group.pendingArrivalCount === 0}
                onClick={() => void handleArrive(group.id)}
              >
                Arrived at hub
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function HubPage() {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [tokenInput, setTokenInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [demoControls, setDemoControls] = useState(false);
  const [demoStatus, setDemoStatus] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const loaded = await fetchHubOrders();
    setOrders(loaded);
  }

  useEffect(() => {
    let active = true;
    void Promise.all([fetchHubOrders(), fetchHealth()])
      .then(([loaded, health]) => {
        if (active) {
          setOrders(loaded);
          setDemoControls(health.demoControls);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleAdvanceClock() {
    setError(null);
    setDemoStatus(null);
    try {
      const res = await advanceDemoClock(10);
      setDemoStatus(`Clock advanced to ${res.now}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to advance clock");
    }
  }

  async function handleRunRiskTick() {
    setError(null);
    setDemoStatus(null);
    try {
      const res = await triggerDemoRiskTick();
      setDemoStatus(
        `Risk tick: redirected=${res.redirectedCount}, warned=${res.warnedCount}, failed=${res.failedCount}`,
      );
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run risk tick");
    }
  }

  async function handleMarkReady(orderId: string) {
    setError(null);
    setScanResult(null);
    try {
      await markHubOrderReady(orderId);
      setScanResult(`Order ${orderId} marked READY.`);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to mark ready");
    }
  }

  async function handleScan(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setScanResult(null);
    try {
      const pickedUp = await scanHubToken(tokenInput.trim());
      setScanResult(`Picked up: ${pickedUp.id}`);
      setTokenInput("");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed");
    }
  }

  const secureContextOk =
    typeof window !== "undefined" &&
    (window.isSecureContext ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1");

  return (
    <div className="stack">
      <section className="card stack">
        <h1>Hub Pickup Scan</h1>
        <p className="muted">
          Paste a student&apos;s signed pickup token below.
          {secureContextOk
            ? " Camera scanning is not enabled in this build (paste-token mode)."
            : " Camera scanning requires localhost or HTTPS."}
        </p>
        {scanResult ? <div className="success">{scanResult}</div> : null}
        {error ? <div className="error">{error}</div> : null}
        <form className="stack" onSubmit={(e) => void handleScan(e)}>
          <div className="field">
            <label htmlFor="scanToken">Pickup Token</label>
            <input
              id="scanToken"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Paste signed token..."
            />
          </div>
          <div className="row">
            <button type="submit">Verify &amp; Pick Up</button>
          </div>
        </form>
      </section>

      <section className="card stack">
        <h2>Hub Orders (REDIRECTED / AT_HUB / READY)</h2>
        {loading ? (
          <p className="muted">Loading hub orders...</p>
        ) : orders.length === 0 ? (
          <p className="muted">No REDIRECTED, AT_HUB, or READY orders.</p>
        ) : (
          <ul className="list">
            {orders.map((order) => (
              <li key={order.id} className="list-item">
                <div>
                  <strong>{order.id}</strong>{" "}
                  <span className="badge">{order.status}</span>
                  <div className="muted">
                    Student {order.studentId} • Hub {order.hubId} • Slot{" "}
                    {order.slotId}
                  </div>
                </div>
                {order.status === "AT_HUB" ? (
                  <button
                    type="button"
                    onClick={() => void handleMarkReady(order.id)}
                  >
                    Mark ready
                  </button>
                ) : order.status === "REDIRECTED" ? (
                  <span className="badge">Awaiting rider arrival</span>
                ) : (
                  <span className="badge">Awaiting pickup</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {demoControls ? (
        <section className="card stack">
          <h2>Demo Controls</h2>
          {demoStatus ? <div className="notice">{demoStatus}</div> : null}
          <div className="row">
            <button
              type="button"
              className="secondary"
              onClick={() => void handleAdvanceClock()}
            >
              Advance 10 min
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => void handleRunRiskTick()}
            >
              Run risk tick
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function MetricsPage() {
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [summary, setSummary] = useState<MetricsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadSummary(fromVal: string, toVal: string) {
    setLoading(true);
    setError(null);
    try {
      const query: { from?: string; to?: string } = {};
      if (fromVal.trim()) {
        query.from = new Date(fromVal.trim()).toISOString();
      }
      if (toVal.trim()) {
        query.to = new Date(toVal.trim()).toISOString();
      }
      const data = await fetchMetricsSummary(query);
      setSummary(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(`${err.code}: ${err.message}`);
      } else {
        setError(err instanceof Error ? err.message : "Failed to load metrics");
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSummary("", "");
  }, []);

  function handleFilterSubmit(e: FormEvent) {
    e.preventDefault();
    void loadSummary(fromInput, toInput);
  }

  return (
    <div className="stack">
      <section className="card stack">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h1>Metrics Summary</h1>
          <button
            type="button"
            className="secondary"
            onClick={() => void loadSummary(fromInput, toInput)}
          >
            Refresh
          </button>
        </div>
        <form className="row" onSubmit={handleFilterSubmit}>
          <div className="field">
            <label htmlFor="metricsFrom">From (ISO or YYYY-MM-DDTHH:MM)</label>
            <input
              id="metricsFrom"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
              placeholder="2026-12-06T00:00:00.000Z"
            />
          </div>
          <div className="field">
            <label htmlFor="metricsTo">To (ISO or YYYY-MM-DDTHH:MM)</label>
            <input
              id="metricsTo"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              placeholder="2026-12-07T23:59:59.000Z"
            />
          </div>
          <button type="submit">Apply filter</button>
        </form>
        {error ? <div className="error">{error}</div> : null}
      </section>

      {loading ? (
        <section className="card">
          <p className="muted">Loading metrics summary...</p>
        </section>
      ) : summary ? (
        <>
          <section className="card stack">
            <h2>Core Aggregates</h2>
            <table className="table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Pickup Success Rate</td>
                  <td>
                    {summary.pickupSuccessRate === null
                      ? "N/A"
                      : `${(summary.pickupSuccessRate * 100).toFixed(1)}%`}
                  </td>
                </tr>
                <tr>
                  <td>Redirects Saved</td>
                  <td>{summary.redirectSaved}</td>
                </tr>
                <tr>
                  <td>Average Rider Wait (s)</td>
                  <td>
                    {summary.avgRiderWaitSeconds === null
                      ? "N/A"
                      : summary.avgRiderWaitSeconds.toFixed(2)}
                  </td>
                </tr>
                <tr>
                  <td>Door Equivalent Stops</td>
                  <td>{summary.doorEquivalentStops}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="card stack">
            <h2>Event Counts</h2>
            <table className="table">
              <thead>
                <tr>
                  <th>Event Type</th>
                  <th>Count</th>
                </tr>
              </thead>
              <tbody>
                {METRIC_TYPES.map((metricType) => (
                  <tr key={metricType}>
                    <td>{metricType}</td>
                    <td>{summary.counts[metricType]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card stack">
            <h2>Feedback Summary</h2>
            <p className="muted">
              Count: <strong>{summary.feedback.count}</strong> • Average:{" "}
              <strong>
                {summary.feedback.average === null
                  ? "N/A"
                  : summary.feedback.average.toFixed(2)}
              </strong>
            </p>
            <table className="table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Count</th>
                </tr>
              </thead>
              <tbody>
                {(["1", "2", "3", "4", "5"] as const).map((star) => (
                  <tr key={star}>
                    <td>Rating {star}</td>
                    <td>{summary.feedback.byRating[star]}</td>
                  </tr>
                ))}
                {FEEDBACK_TAGS.map((feedbackTag) => (
                  <tr key={feedbackTag}>
                    <td>Tag: {feedbackTag}</td>
                    <td>{summary.feedback.byTag[feedbackTag]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <div className="shell">
        <header className="topbar">
          <Link to="/" className="brand">
            Campus Drop
          </Link>
          <nav className="nav">
            <Link to="/">Login</Link>
            <Link to="/orders">Orders</Link>
            <Link to="/rider">Rider</Link>
            <Link to="/hub">Hub</Link>
            <Link to="/metrics">Metrics</Link>
          </nav>
        </header>
        <Routes>
          <Route path="/" element={<LoginPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderTrackingPage />} />
          <Route path="/rider" element={<RiderPage />} />
          <Route path="/hub" element={<HubPage />} />
          <Route path="/metrics" element={<MetricsPage />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
