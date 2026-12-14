import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { SlotDto } from "@campus-drop/shared";
import { useSession } from "../../app/session.js";
import { Banner } from "../../components/Banner.js";
import { Button } from "../../components/Button.js";
import { EmptyState } from "../../components/EmptyState.js";
import { CardSkeleton } from "../../components/Skeleton.js";
import {
  ApiClientError,
  createOrder,
  fetchHubs,
  fetchRestaurants,
  fetchSlots,
} from "../../lib/api.js";
import { friendlyMessage, toFriendlyError } from "../../lib/errors.js";
import {
  useAsyncResource,
  useRealtimeConnectionState,
} from "../../lib/hooks.js";
import { ReviewSection } from "./NewOrderReview.js";
import {
  HubSection,
  RestaurantSection,
  SlotSection,
} from "./NewOrderSections.js";

export function NewOrderPage() {
  const { session } = useSession();
  const navigate = useNavigate();
  const [selectedHubId, setSelectedHubId] = useState("");
  const [selectedSlotId, setSelectedSlotId] = useState("");
  const [selectedRestaurantId, setSelectedRestaurantId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [slots, setSlots] = useState<SlotDto[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [slotFullWarning, setSlotFullWarning] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const slotAbortRef = useRef<AbortController | null>(null);

  const {
    data: baseData,
    loading: baseLoading,
    error: baseError,
    reload: reloadBase,
  } = useAsyncResource(
    async (signal) => {
      const [hubs, restaurants] = await Promise.all([
        fetchHubs(signal),
        fetchRestaurants(signal),
      ]);
      return { hubs, restaurants };
    },
    session?.actorId ?? "",
    Boolean(session),
  );

  useEffect(() => {
    if (!baseData) return;
    if (!selectedHubId && baseData.hubs[0]) {
      setSelectedHubId(baseData.hubs[0].id);
    }
    if (!selectedRestaurantId && baseData.restaurants[0]) {
      setSelectedRestaurantId(baseData.restaurants[0].id);
    }
  }, [baseData, selectedHubId, selectedRestaurantId]);

  const loadSlots = useCallback(async (hubId: string, showSpinner = false) => {
    if (!hubId) return;
    slotAbortRef.current?.abort();
    const controller = new AbortController();
    slotAbortRef.current = controller;
    if (showSpinner) setSlotsLoading(true);
    try {
      const next = await fetchSlots(hubId, controller.signal);
      if (!controller.signal.aborted) {
        setSlots(next);
        setSelectedSlotId((prev) => {
          const stillAvailable = next.find(
            (s) => s.id === prev && s.remaining > 0,
          );
          if (stillAvailable) return prev;
          return next.find((s) => s.remaining > 0)?.id ?? "";
        });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = toFriendlyError(err);
        if (message) setSubmitError(message);
      }
    } finally {
      if (!controller.signal.aborted && showSpinner) {
        setSlotsLoading(false);
      }
    }
  }, []);

  const isPolling = useRealtimeConnectionState() === "polling";
  useEffect(() => {
    if (!selectedHubId) return;
    void loadSlots(selectedHubId, true);
    const intervalId = window.setInterval(
      () => void loadSlots(selectedHubId, false),
      isPolling ? 5_000 : 10_000,
    );
    const onFocus = () => void loadSlots(selectedHubId, false);
    window.addEventListener("focus", onFocus);
    return () => {
      slotAbortRef.current?.abort();
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
    };
  }, [selectedHubId, loadSlots, isPolling]);

  const activeRestaurant = useMemo(
    () =>
      baseData?.restaurants.find((r) => r.id === selectedRestaurantId) ?? null,
    [baseData, selectedRestaurantId],
  );

  const selectedItems = useMemo(() => {
    if (!activeRestaurant) return [];
    return activeRestaurant.items
      .map((item) => ({ item, qty: quantities[item.id] ?? 0 }))
      .filter((entry) => entry.qty > 0);
  }, [activeRestaurant, quantities]);

  const totalQty = selectedItems.reduce((sum, entry) => sum + entry.qty, 0);
  const totalMinor = selectedItems.reduce(
    (sum, entry) => sum + entry.item.priceMinor * entry.qty,
    0,
  );

  const selectedHub =
    baseData?.hubs.find((h) => h.id === selectedHubId) ?? null;
  const selectedSlot = slots?.find((s) => s.id === selectedSlotId) ?? null;

  function handleSelectRestaurant(restaurantId: string) {
    if (restaurantId === selectedRestaurantId) return;
    setSelectedRestaurantId(restaurantId);
    setQuantities({});
  }

  function handleChangeQty(itemId: string, nextQty: number) {
    setQuantities((prev) => {
      if (nextQty <= 0) {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      }
      return { ...prev, [itemId]: nextQty };
    });
  }

  async function handleConfirm() {
    if (
      submitting ||
      !selectedHub ||
      !selectedSlot ||
      !activeRestaurant ||
      selectedItems.length === 0
    ) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    setSlotFullWarning(null);
    try {
      const order = await createOrder({
        hubId: selectedHub.id,
        slotId: selectedSlot.id,
        pickupMode: "HUB",
        restaurantId: activeRestaurant.id,
        items: selectedItems.map((entry) => ({
          itemId: entry.item.id,
          qty: entry.qty,
        })),
      });
      navigate(`/student/orders/${order.id}`);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "SLOT_FULL") {
        setSlotFullWarning(friendlyMessage("SLOT_FULL"));
        setSelectedSlotId("");
        await loadSlots(selectedHub.id, false);
      } else {
        setSubmitError(toFriendlyError(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (baseLoading && !baseData) {
    return (
      <div className="cd-stack">
        <h1>Order for pickup</h1>
        <CardSkeleton />
      </div>
    );
  }

  if (baseError) {
    return (
      <div className="cd-stack">
        <h1>Order for pickup</h1>
        <Banner tone="danger" title="Could not load pickup options">
          <div className="cd-row-between">
            <span>{baseError}</span>
            <Button variant="secondary" onClick={() => void reloadBase()}>
              Try again
            </Button>
          </div>
        </Banner>
      </div>
    );
  }

  if (
    !baseData ||
    baseData.hubs.length === 0 ||
    baseData.restaurants.length === 0
  ) {
    return (
      <div className="cd-stack">
        <h1>Order for pickup</h1>
        <EmptyState
          icon="mapPin"
          title="No pickup options available"
          description="Check back shortly when campus hubs and restaurants open."
        />
      </div>
    );
  }
  const canConfirm =
    !submitting &&
    Boolean(selectedHub) &&
    Boolean(selectedSlot && selectedSlot.remaining > 0) &&
    Boolean(activeRestaurant) &&
    selectedItems.length > 0;
  return (
    <div className="cd-stack">
      <div className="cd-stack-sm">
        <h1>Order for pickup</h1>
        <p className="cd-muted">
          Pick your campus hub, collection window, and food items.
        </p>
      </div>
      {slotFullWarning ? (
        <Banner tone="warning" title="Pickup window full">
          {slotFullWarning}
        </Banner>
      ) : null}
      {submitError ? (
        <Banner tone="danger" title="Could not place order">
          {submitError}
        </Banner>
      ) : null}
      <HubSection
        hubs={baseData.hubs}
        selectedHubId={selectedHubId}
        onSelectHub={(hubId) => {
          setSelectedHubId(hubId);
          setSelectedSlotId("");
          setSlotFullWarning(null);
        }}
      />
      <SlotSection
        slots={slots}
        loading={slotsLoading}
        selectedSlotId={selectedSlotId}
        onSelectSlot={(slotId) => {
          setSelectedSlotId(slotId);
          setSlotFullWarning(null);
        }}
      />
      <RestaurantSection
        restaurants={baseData.restaurants}
        selectedRestaurantId={selectedRestaurantId}
        quantities={quantities}
        totalQty={totalQty}
        distinctCount={selectedItems.length}
        onSelectRestaurant={handleSelectRestaurant}
        onChangeQty={handleChangeQty}
      />

      <ReviewSection
        selectedHub={selectedHub}
        selectedSlot={selectedSlot}
        activeRestaurant={activeRestaurant}
        selectedItems={selectedItems}
        totalMinor={totalMinor}
        totalQty={totalQty}
        submitting={submitting}
        canConfirm={canConfirm}
        onConfirm={() => void handleConfirm()}
      />
    </div>
  );
}
