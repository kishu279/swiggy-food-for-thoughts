import type { OrderStatus } from "@campus-drop/shared";
import { ORDER_STATUS_META, type StatusTone } from "../design/status.js";
import { Icon, type IconName } from "./Icon.js";

export function Chip({
  tone = "neutral",
  icon,
  children,
}: {
  tone?: StatusTone | undefined;
  icon?: IconName | undefined;
  children: string;
}) {
  return (
    <span className={`cd-chip cd-chip-${tone}`}>
      {icon ? <Icon name={icon} size={14} /> : null}
      <span>{children}</span>
    </span>
  );
}

export function StatusChip({ status }: { status: OrderStatus }) {
  const meta = ORDER_STATUS_META[status];
  return (
    <Chip tone={meta.tone} icon={meta.icon}>
      {meta.label}
    </Chip>
  );
}
