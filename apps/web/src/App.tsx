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
  type DemoRole,
  type GroupDto,
  type HubDto,
  type OrderDto,
  type SlotDto,
  createOrder,
  demoLogin,
  fetchGroup,
  fetchHubs,
  fetchOrder,
  fetchOrders,
  fetchSlots,
  setGroupOptIn,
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
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await demoLogin(role, role === "student" ? studentId.trim() : undefined);
      void navigate("/orders");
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
        Sign in with a demo role to place orders and watch live group tracking.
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

function OrderTrackingPage() {
  const { id } = useParams<{ id: string }>();
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [group, setGroup] = useState<GroupDto | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastRedirect, setLastRedirect] = useState<string | null>(null);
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
        setOrder((prev) => (prev ? { ...prev, status: payload.status } : prev));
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

  async function handleOptInToggle() {
    if (!order || !group) {
      return;
    }
    const me = group.orders.find((item) => item.id === order.id);
    const nextOptIn = !(me?.optedIn ?? false);
    try {
      const updated = await setGroupOptIn(group.id, order.id, nextOptIn);
      setGroup(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update opt-in");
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

  const currentMember = group?.orders.find((item) => item.id === order.id);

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
        {lastRedirect ? <div className="error">{lastRedirect}</div> : null}
      </section>

      {group ? (
        <section className="card">
          <h2>Group {group.id}</h2>
          <p>
            Group Status: <span className="badge">{group.status}</span> •
            Members: <strong>{group.memberCount}</strong> • Shared tracking
            opted-in: <strong>{group.optedInCount}</strong>
          </p>
          <div className="row">
            <button
              type="button"
              className="secondary"
              onClick={() => void handleOptInToggle()}
            >
              {currentMember?.optedIn
                ? "Leave shared tracking"
                : "Opt in to shared tracking"}
            </button>
          </div>
        </section>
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
          </nav>
        </header>
        <Routes>
          <Route path="/" element={<LoginPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:id" element={<OrderTrackingPage />} />
        </Routes>
      </div>
    </BrowserRouter>
  );
}
