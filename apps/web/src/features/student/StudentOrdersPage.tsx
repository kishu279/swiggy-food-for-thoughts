import { useState } from "react";
import { useNavigate } from "react-router";
import type { OrderDto } from "@campus-drop/shared";
import { useSession } from "../../app/session.js";
import { Banner } from "../../components/Banner.js";
import { Button } from "../../components/Button.js";
import { Card } from "../../components/Card.js";
import { EmptyState } from "../../components/EmptyState.js";
import { Icon } from "../../components/Icon.js";
import { CardSkeleton } from "../../components/Skeleton.js";
import { StatusChip } from "../../components/StatusChip.js";
import { fetchOrders } from "../../lib/api.js";
import { formatMoney, formatPickupWindow } from "../../lib/format.js";
import {
  useAsyncResource,
  usePollingRefetch,
  useRealtimeConnectionState,
} from "../../lib/hooks.js";

function isPastOrder(order: OrderDto): boolean {
  return (
    order.status === "PICKED_UP" ||
    order.status === "FAILED_PICKUP" ||
    order.status === "CANCELLED"
  );
}

function summarizeItems(order: OrderDto): string {
  if (order.items.length === 0) {
    return "Standard campus hub delivery";
  }
  return order.items.map((item) => `${item.qty}x ${item.name}`).join(", ");
}

export function StudentOrdersPage() {
  const { session } = useSession();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"active" | "past">("active");

  const {
    data: orders,
    loading,
    error,
    reload,
  } = useAsyncResource(
    (signal) => fetchOrders(signal),
    session?.actorId ?? "",
    Boolean(session),
  );

  const connectionState = useRealtimeConnectionState();
  usePollingRefetch(Boolean(session && connectionState === "polling"), reload);

  const filtered = (orders ?? []).filter((order) =>
    tab === "past" ? isPastOrder(order) : !isPastOrder(order),
  );

  return (
    <div className="cd-stack">
      <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
        <h1>My orders</h1>
        <Button onClick={() => navigate("/student/new")}>
          <Icon name="plus" size={18} />
          <span>Order for pickup</span>
        </Button>
      </div>

      <div className="cd-tabs" role="tablist" aria-label="Order filter">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "active"}
          className="cd-tab"
          onClick={() => setTab("active")}
        >
          Active
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "past"}
          className="cd-tab"
          onClick={() => setTab("past")}
        >
          Past
        </button>
      </div>

      {error ? (
        <Banner tone="danger" title="Could not load your orders">
          <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
            <span>{error}</span>
            <Button variant="secondary" onClick={() => void reload()}>
              Try again
            </Button>
          </div>
        </Banner>
      ) : null}

      {loading && !orders ? (
        <div className="cd-stack">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="orders"
          title={tab === "active" ? "No active orders" : "No past orders yet"}
          description={
            tab === "active"
              ? "When you place an order for campus pickup, live tracking appears here."
              : "Completed and cancelled pickups will be listed here."
          }
          action={
            tab === "active" ? (
              <Button onClick={() => navigate("/student/new")}>
                Order for pickup
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="cd-stack">
          {filtered.map((order) => (
            <Card key={order.id} className="cd-stack-sm">
              <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
                <h2>{order.restaurantName ?? "Campus hub order"}</h2>
                <StatusChip status={order.status} />
              </div>

              <p className="cd-muted">{summarizeItems(order)}</p>

              <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
                <div className="cd-muted">
                  {order.hubName} ·{" "}
                  {formatPickupWindow(order.slotStartsAt, order.slotEndsAt)}
                  {order.totalMinor !== null
                    ? ` · ${formatMoney(order.totalMinor)}`
                    : ""}
                </div>
                <Button
                  variant="secondary"
                  onClick={() => navigate(`/student/orders/${order.id}`)}
                >
                  <span>View details</span>
                  <Icon name="chevronRight" size={16} />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
