import { Link, useNavigate } from "react-router";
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

function isActiveOrder(order: OrderDto): boolean {
  return (
    order.status !== "PICKED_UP" &&
    order.status !== "CANCELLED" &&
    order.status !== "FAILED_PICKUP"
  );
}

export function StudentHomePage() {
  const { session } = useSession();
  const navigate = useNavigate();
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

  const activeOrder = (orders ?? []).find(isActiveOrder) ?? null;

  return (
    <div className="cd-stack">
      <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
        <div className="cd-stack-sm">
          <h1>Welcome back, {session?.actorId ?? "student"}</h1>
          <p className="cd-muted">
            Pick up meals at a campus hub without waiting outside hostel gates.
          </p>
        </div>
        <Button onClick={() => navigate("/student/new")}>
          <Icon name="plus" size={18} />
          <span>Order for pickup</span>
        </Button>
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
        <CardSkeleton />
      ) : activeOrder ? (
        <Card className="cd-stack">
          <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
            <div className="cd-stack-sm" style={{ gap: "4px" }}>
              <span className="cd-muted">Current active pickup</span>
              <h2>{activeOrder.restaurantName ?? "Campus hub order"}</h2>
            </div>
            <StatusChip status={activeOrder.status} />
          </div>

          <div className="cd-stack-sm" style={{ gap: "4px" }}>
            <div>
              <strong>{activeOrder.hubName}</strong>
            </div>
            <div className="cd-muted">
              Pickup window:{" "}
              {formatPickupWindow(
                activeOrder.slotStartsAt,
                activeOrder.slotEndsAt,
              )}
            </div>
            {activeOrder.totalMinor !== null ? (
              <div className="cd-muted">
                Total: {formatMoney(activeOrder.totalMinor)} · Pay at pickup
                (demo)
              </div>
            ) : null}
          </div>

          <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
            <Button
              onClick={() => navigate(`/student/orders/${activeOrder.id}`)}
            >
              <span>Track live status</span>
              <Icon name="chevronRight" size={16} />
            </Button>
            <Link to="/student/orders" className="cd-muted">
              See all orders
            </Link>
          </div>
        </Card>
      ) : !error ? (
        <EmptyState
          icon="mapPin"
          title="No active pickup right now"
          description="Pick a campus hub, choose a delivery window, and collect your order with a quick QR scan."
          action={
            <Button onClick={() => navigate("/student/new")}>
              <Icon name="plus" size={18} />
              <span>Order for pickup</span>
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
