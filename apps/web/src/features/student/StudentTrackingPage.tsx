import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import type { FeedbackDto, GroupDto, OrderDto } from "@campus-drop/shared";
import { useSession } from "../../app/session.js";
import { Banner } from "../../components/Banner.js";
import { Button } from "../../components/Button.js";
import { Card } from "../../components/Card.js";
import { QrCard } from "../../components/QrCard.js";
import { CardSkeleton } from "../../components/Skeleton.js";
import { StatusChip } from "../../components/StatusChip.js";
import { Stepper } from "../../components/Stepper.js";
import { ORDER_STATUS_META } from "../../design/status.js";
import {
  cancelOrder,
  fetchGroup,
  fetchOrder,
  fetchOrderQr,
  joinGroupTracking,
  type PickupQrDto,
} from "../../lib/api.js";
import { toFriendlyError } from "../../lib/errors.js";
import { useCampusSocket } from "../../lib/hooks.js";
import { FeedbackSection } from "./FeedbackSheet.js";
import {
  AnonymousGroupCard,
  CancelConfirmSheet,
  PickupDetailsCard,
  RedirectDetailsCard,
} from "./TrackingCards.js";

export function StudentTrackingPage() {
  const { id } = useParams();
  const { session } = useSession();
  const navigate = useNavigate();
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [group, setGroup] = useState<GroupDto | null>(null);
  const [qr, setQr] = useState<PickupQrDto | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [optedIn, setOptedIn] = useState(false);
  const [joining, setJoining] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [redirectToast, setRedirectToast] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackDto | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const loadOrderData = useCallback(async () => {
    if (!id) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setError(null);
    try {
      const nextOrder = await fetchOrder(id, controller.signal);
      if (controller.signal.aborted) return;
      setOrder(nextOrder);
      if (nextOrder.groupId) {
        const nextGroup = await fetchGroup(
          nextOrder.groupId,
          controller.signal,
        );
        if (!controller.signal.aborted) setGroup(nextGroup);
      } else {
        setGroup(null);
      }
      if (nextOrder.status === "READY") {
        try {
          const nextQr = await fetchOrderQr(nextOrder.id, controller.signal);
          if (!controller.signal.aborted) {
            setQr(nextQr);
            setQrError(null);
          }
        } catch (err) {
          if (!controller.signal.aborted) {
            setQr(null);
            setQrError(toFriendlyError(err));
          }
        }
      } else {
        setQr(null);
        setQrError(null);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(toFriendlyError(err));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    void loadOrderData();
    return () => {
      controllerRef.current?.abort();
    };
  }, [loadOrderData]);

  const rooms = [
    id ? `order:${id}` : "",
    order?.groupId ? `group:${order.groupId}` : "",
  ].filter(Boolean);

  useCampusSocket(
    rooms,
    {
      onOrderStatus: (payload) => {
        if (payload.orderId !== id) return;
        setOrder((prev) => (prev ? { ...prev, status: payload.status } : prev));
        setAnnouncement(
          `Order status updated to ${ORDER_STATUS_META[payload.status].label}`,
        );
        void loadOrderData();
      },
      onGroupUpdated: (payload) => {
        if (payload.groupId !== order?.groupId) return;
        setGroup((prev) =>
          prev
            ? {
                ...prev,
                status: payload.status,
                memberCount: payload.memberCount,
              }
            : prev,
        );
      },
      onRiskRedirect: (payload) => {
        setRedirectToast(payload.message);
        void loadOrderData();
      },
      onReconnect: () => {
        void loadOrderData();
      },
    },
    Boolean(session && id),
  );

  async function handleOptIn() {
    if (!order || !group || optedIn || joining) return;
    setJoining(true);
    setActionError(null);
    try {
      const updated = await joinGroupTracking(group.id, order.id);
      setGroup(updated);
      setOptedIn(true);
    } catch (err) {
      setActionError(toFriendlyError(err));
    } finally {
      setJoining(false);
    }
  }

  async function handleConfirmCancel() {
    if (!order || cancelling) return;
    setCancelling(true);
    setActionError(null);
    try {
      const updated = await cancelOrder(order.id);
      setOrder(updated);
      setCancelOpen(false);
    } catch (err) {
      setActionError(toFriendlyError(err));
      setCancelOpen(false);
    } finally {
      setCancelling(false);
    }
  }

  if (loading && !order) {
    return (
      <div className="cd-stack">
        <h1 className="cd-sr-only">Order status</h1>
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="cd-stack">
        <h1>Order details</h1>
        <Banner tone="danger" title="Could not load order">
          {error || "This order is unavailable."}
        </Banner>
        <div>
          <Button
            variant="secondary"
            onClick={() => navigate("/student/orders")}
          >
            Back to my orders
          </Button>
        </div>
      </div>
    );
  }

  const canCancel =
    order.status === "CREATED" ||
    order.status === "CONFIRMED" ||
    order.status === "ASSIGNED";

  return (
    <div className="cd-stack">
      <div className="cd-sr-only" aria-live="polite">
        {announcement}
      </div>

      {redirectToast ? (
        <div className="cd-toast-region">
          <Banner
            tone="warning"
            title="Pickup update"
            onDismiss={() => setRedirectToast(null)}
          >
            {redirectToast}
          </Banner>
        </div>
      ) : null}

      <Card className="cd-stack">
        <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
          <div className="cd-stack-sm" style={{ gap: "4px" }}>
            <h1>{order.restaurantName ?? "Campus hub order"}</h1>
            <span className="cd-muted">Hub pickup tracking</span>
          </div>
          <StatusChip status={order.status} />
        </div>
        <Stepper status={order.status} />
      </Card>

      {actionError ? <Banner tone="danger">{actionError}</Banner> : null}

      <RedirectDetailsCard order={order} />

      {order.status === "FAILED_PICKUP" ? (
        <Banner tone="danger" title="Pickup window missed">
          Your order was not collected before the hold window ended. Visit{" "}
          {order.hubName} hub staff for assistance with next steps.
        </Banner>
      ) : null}

      {order.status === "READY" && qr ? (
        <QrCard token={qr.token} expiresAt={qr.expiresAt} />
      ) : order.status === "READY" && qrError ? (
        <Banner tone="warning" title="Pickup pass unavailable">
          {qrError}
        </Banner>
      ) : null}

      {order.status === "PICKED_UP" ? (
        <FeedbackSection
          orderId={order.id}
          submitted={feedback}
          onSubmitted={setFeedback}
        />
      ) : null}

      <PickupDetailsCard order={order} />

      {group ? (
        <AnonymousGroupCard
          group={group}
          optedIn={optedIn}
          joining={joining}
          onToggleOptIn={() => void handleOptIn()}
        />
      ) : null}

      {canCancel ? (
        <div>
          <Button variant="ghost" onClick={() => setCancelOpen(true)}>
            Cancel order
          </Button>
        </div>
      ) : null}

      <CancelConfirmSheet
        open={cancelOpen}
        cancelling={cancelling}
        onClose={() => setCancelOpen(false)}
        onConfirm={() => void handleConfirmCancel()}
      />
    </div>
  );
}
