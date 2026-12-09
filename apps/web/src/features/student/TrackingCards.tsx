import type { GroupDto, OrderDto } from "@campus-drop/shared";
import { Banner } from "../../components/Banner.js";
import { Button } from "../../components/Button.js";
import { Card } from "../../components/Card.js";
import { Icon } from "../../components/Icon.js";
import { Sheet } from "../../components/Sheet.js";
import { Chip } from "../../components/StatusChip.js";
import {
  formatMoney,
  formatPickupWindow,
  formatTime,
} from "../../lib/format.js";

export function PickupDetailsCard({ order }: { order: OrderDto }) {
  return (
    <Card className="cd-stack">
      <h2>Pickup details</h2>
      <div className="cd-stack-sm" style={{ gap: "4px" }}>
        <div>
          <strong>Hub:</strong> {order.hubName}
        </div>
        <div>
          <strong>Window:</strong>{" "}
          {formatPickupWindow(order.slotStartsAt, order.slotEndsAt)}
        </div>
      </div>

      {order.items.length > 0 ? (
        <div className="cd-stack-sm">
          {order.items.map((item) => (
            <div key={item.itemId} className="cd-row-between">
              <span>
                {item.qty}x {item.name}
              </span>
              <span>{formatMoney(item.priceMinor * item.qty)}</span>
            </div>
          ))}
          {order.totalMinor !== null ? (
            <div
              className="cd-row-between"
              style={{
                paddingTop: "8px",
                borderTop: "1px solid var(--cd-border-subtle)",
                fontWeight: 700,
              }}
            >
              <span>Total · Pay at pickup (demo)</span>
              <span>{formatMoney(order.totalMinor)}</span>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="cd-muted">Standard hub pickup · Pay at pickup (demo)</p>
      )}
    </Card>
  );
}

export function RedirectDetailsCard({ order }: { order: OrderDto }) {
  if (!order.redirect && order.status !== "REDIRECTED") {
    return null;
  }
  const redirect = order.redirect;
  const text = redirect
    ? `Moved from ${redirect.fromHubName} (${formatTime(redirect.fromSlotStartsAt)}) to ${redirect.toHubName} (${formatTime(redirect.toSlotStartsAt)})`
    : `Moved to ${order.hubName} (${formatTime(order.slotStartsAt)})`;

  return (
    <Banner tone="warning" title="Pickup hub updated">
      {text}
    </Banner>
  );
}

export function AnonymousGroupCard({
  group,
  optedIn,
  joining,
  onToggleOptIn,
}: {
  group: GroupDto;
  optedIn: boolean;
  joining: boolean;
  onToggleOptIn: () => void;
}) {
  return (
    <Card className="cd-stack">
      <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
        <h2>Group pickup</h2>
        <Chip tone="info" icon="user">
          {`${group.memberCount} student${group.memberCount === 1 ? "" : "s"}`}
        </Chip>
      </div>
      <p>
        {group.memberCount}{" "}
        {group.memberCount === 1 ? "student is" : "students are"} collecting at
        this hub in this window.
      </p>
      <p className="cd-muted">
        Group reminders: allow a friendly nudge if someone in your group is
        running late. No names or details are shared.
      </p>
      <div>
        <Button
          variant={optedIn ? "secondary" : "ghost"}
          disabled={optedIn}
          loading={joining}
          onClick={onToggleOptIn}
        >
          <Icon name={optedIn ? "checkCircle" : "check"} size={16} />
          <span>
            {optedIn ? "Group reminders enabled" : "Enable group reminders"}
          </span>
        </Button>
      </div>
    </Card>
  );
}

export function CancelConfirmSheet({
  open,
  cancelling,
  onClose,
  onConfirm,
}: {
  open: boolean;
  cancelling: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Sheet open={open} title="Cancel this pickup?" onClose={onClose}>
      <p className="cd-muted">
        Your reserved spot in this hub window will be released immediately.
      </p>
      <div className="cd-row-between">
        <Button variant="ghost" onClick={onClose} disabled={cancelling}>
          Keep order
        </Button>
        <Button variant="danger" loading={cancelling} onClick={onConfirm}>
          {cancelling ? "Cancelling…" : "Confirm cancel"}
        </Button>
      </div>
    </Sheet>
  );
}
