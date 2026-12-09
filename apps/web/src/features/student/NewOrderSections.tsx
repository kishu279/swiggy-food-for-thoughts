import type { HubDto, Restaurant, SlotDto } from "@campus-drop/shared";
import { Card } from "../../components/Card.js";
import { Meter } from "../../components/Meter.js";
import { QtyStepper } from "../../components/QtyStepper.js";
import { CardSkeleton } from "../../components/Skeleton.js";
import { Chip } from "../../components/StatusChip.js";
import { formatMoney, formatPickupWindow } from "../../lib/format.js";

export function HubSection({
  hubs,
  selectedHubId,
  onSelectHub,
}: {
  hubs: readonly HubDto[];
  selectedHubId: string;
  onSelectHub: (hubId: string) => void;
}) {
  return (
    <Card className="cd-stack">
      <h2>1. Pickup hub</h2>
      <div className="cd-choice-grid" role="group" aria-label="Pickup hub">
        {hubs.map((hub) => {
          const selected = hub.id === selectedHubId;
          return (
            <button
              key={hub.id}
              type="button"
              aria-pressed={selected}
              className={`cd-choice-card ${selected ? "is-selected" : ""}`.trim()}
              onClick={() => onSelectHub(hub.id)}
            >
              <strong>{hub.name}</strong>
              <span className="cd-muted">
                Up to {hub.capacityPerSlot} spots per window
              </span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

export function SlotSection({
  slots,
  loading,
  selectedSlotId,
  onSelectSlot,
}: {
  slots: readonly SlotDto[] | null;
  loading: boolean;
  selectedSlotId: string;
  onSelectSlot: (slotId: string) => void;
}) {
  return (
    <Card className="cd-stack">
      <div className="cd-row-between">
        <h2>2. Time window</h2>
        <span className="cd-muted">Live availability</span>
      </div>

      {loading && !slots ? (
        <CardSkeleton />
      ) : !slots || slots.length === 0 ? (
        <p className="cd-muted">No pickup windows listed for this hub.</p>
      ) : (
        <div className="cd-choice-grid" role="group" aria-label="Time window">
          {slots.map((slot) => {
            const isFull = slot.remaining === 0;
            const isLow =
              !isFull &&
              slot.capacity > 0 &&
              slot.remaining / slot.capacity <= 0.2;
            const selected = slot.id === selectedSlotId && !isFull;
            const windowLabel = formatPickupWindow(slot.startsAt, slot.endsAt);

            return (
              <button
                key={slot.id}
                type="button"
                disabled={isFull}
                aria-pressed={selected}
                className={`cd-choice-card ${selected ? "is-selected" : ""}`.trim()}
                onClick={() => onSelectSlot(slot.id)}
              >
                <div className="cd-row-between">
                  <strong>{windowLabel}</strong>
                  {isFull ? (
                    <Chip tone="danger" icon="xCircle">
                      Full
                    </Chip>
                  ) : isLow ? (
                    <Chip tone="warning" icon="alertTriangle">
                      Low
                    </Chip>
                  ) : null}
                </div>
                <Meter
                  value={slot.booked}
                  max={slot.capacity}
                  label={`${windowLabel}: ${slot.remaining} of ${slot.capacity} spots left`}
                />
                <span className="cd-muted">
                  {slot.remaining === 1
                    ? "1 spot left"
                    : `${slot.remaining} spots left`}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
}

export function RestaurantSection({
  restaurants,
  selectedRestaurantId,
  quantities,
  totalQty,
  distinctCount,
  onSelectRestaurant,
  onChangeQty,
}: {
  restaurants: readonly Restaurant[];
  selectedRestaurantId: string;
  quantities: Record<string, number>;
  totalQty: number;
  distinctCount: number;
  onSelectRestaurant: (restaurantId: string) => void;
  onChangeQty: (itemId: string, nextQty: number) => void;
}) {
  const activeRestaurant =
    restaurants.find((r) => r.id === selectedRestaurantId) ?? null;

  return (
    <Card className="cd-stack">
      <h2>3. Restaurant and items</h2>
      <div className="cd-choice-grid" role="group" aria-label="Restaurant">
        {restaurants.map((rest) => {
          const selected = rest.id === selectedRestaurantId;
          return (
            <button
              key={rest.id}
              type="button"
              aria-pressed={selected}
              className={`cd-choice-card ${selected ? "is-selected" : ""}`.trim()}
              onClick={() => onSelectRestaurant(rest.id)}
            >
              <strong>{rest.name}</strong>
              <span className="cd-muted">
                {rest.cuisine} · ~{rest.prepMinutes} min prep
              </span>
            </button>
          );
        })}
      </div>

      {activeRestaurant ? (
        <div className="cd-stack-sm" style={{ marginTop: "8px" }}>
          <div className="cd-row-between">
            <h3>{activeRestaurant.name} menu</h3>
            <span className="cd-muted">{totalQty}/20 items max</span>
          </div>
          {activeRestaurant.items.map((item) => {
            const qty = quantities[item.id] ?? 0;
            const maxAddAllowed =
              qty === 0 && distinctCount >= 8
                ? 0
                : Math.min(10, qty + Math.max(0, 20 - totalQty));
            return (
              <div
                key={item.id}
                className="cd-row-between"
                style={{
                  padding: "10px 0",
                  borderBottom: "1px solid var(--cd-border-subtle)",
                }}
              >
                <div className="cd-stack-sm" style={{ gap: "2px" }}>
                  <span className="cd-diet-tag">
                    <span aria-hidden="true">{item.veg ? "●" : "▲"}</span>
                    <span>{item.veg ? "Veg" : "Non-veg"}</span>
                  </span>
                  <strong>{item.name}</strong>
                  <span className="cd-muted">
                    {formatMoney(item.priceMinor)}
                  </span>
                </div>
                <QtyStepper
                  itemName={item.name}
                  qty={qty}
                  min={0}
                  max={maxAddAllowed}
                  onChange={(next) => onChangeQty(item.id, next)}
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </Card>
  );
}
