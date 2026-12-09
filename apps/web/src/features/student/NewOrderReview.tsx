import type { HubDto, Restaurant, SlotDto } from "@campus-drop/shared";
import { Button } from "../../components/Button.js";
import { Card } from "../../components/Card.js";
import { formatMoney, formatPickupWindow } from "../../lib/format.js";

export interface SelectedMenuEntry {
  item: Restaurant["items"][number];
  qty: number;
}

export function ReviewSection({
  selectedHub,
  selectedSlot,
  activeRestaurant,
  selectedItems,
  totalMinor,
  totalQty,
  submitting,
  canConfirm,
  onConfirm,
}: {
  selectedHub: HubDto | null;
  selectedSlot: SlotDto | null;
  activeRestaurant: Restaurant | null;
  selectedItems: readonly SelectedMenuEntry[];
  totalMinor: number;
  totalQty: number;
  submitting: boolean;
  canConfirm: boolean;
  onConfirm: () => void;
}) {
  return (
    <>
      <Card className="cd-stack">
        <h2>4. Review</h2>
        <div className="cd-stack-sm" style={{ gap: "4px" }}>
          <div>
            <strong>Hub:</strong> {selectedHub?.name ?? "Choose a hub"}
          </div>
          <div>
            <strong>Window:</strong>{" "}
            {selectedSlot
              ? formatPickupWindow(selectedSlot.startsAt, selectedSlot.endsAt)
              : "Choose a time window"}
          </div>
          <div>
            <strong>Restaurant:</strong>{" "}
            {activeRestaurant?.name ?? "Choose a restaurant"}
          </div>
        </div>

        {selectedItems.length === 0 ? (
          <p className="cd-muted">Add at least one item from the menu above.</p>
        ) : (
          <div className="cd-stack-sm">
            {selectedItems.map(({ item, qty }) => (
              <div key={item.id} className="cd-row-between">
                <span>
                  {qty}x {item.name}
                </span>
                <span>{formatMoney(item.priceMinor * qty)}</span>
              </div>
            ))}
            <div
              className="cd-row-between"
              style={{
                paddingTop: "8px",
                borderTop: "1px solid var(--cd-border-subtle)",
                fontWeight: 700,
              }}
            >
              <span>Total · Pay at pickup (demo)</span>
              <span>{formatMoney(totalMinor)}</span>
            </div>
          </div>
        )}
      </Card>

      <div className="cd-sticky-bar">
        <div className="cd-row-between">
          <div>
            <div style={{ fontWeight: 700 }}>
              {selectedItems.length > 0
                ? `${totalQty} item${totalQty === 1 ? "" : "s"} · ${formatMoney(totalMinor)}`
                : "No items selected"}
            </div>
            <div className="cd-muted">Pay at pickup (demo)</div>
          </div>
          <Button
            loading={submitting}
            disabled={!canConfirm}
            onClick={onConfirm}
          >
            {submitting ? "Placing order…" : "Confirm order"}
          </Button>
        </div>
      </div>
    </>
  );
}
