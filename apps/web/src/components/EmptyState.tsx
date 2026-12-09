import type { ReactNode } from "react";
import { Card } from "./Card.js";
import { Icon, type IconName } from "./Icon.js";

export function EmptyState({
  icon = "orders",
  title,
  description,
  action,
}: {
  icon?: IconName;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <Card
      className="cd-stack"
      style={{
        textAlign: "center",
        justifyItems: "center",
        padding: "32px 20px",
      }}
    >
      <div
        style={{
          width: "48px",
          height: "48px",
          borderRadius: "50%",
          background: "var(--cd-surface-subtle)",
          color: "var(--cd-primary)",
          display: "grid",
          placeItems: "center",
        }}
      >
        <Icon name={icon} size={22} />
      </div>
      <div className="cd-stack-sm">
        <h2>{title}</h2>
        <p className="cd-muted">{description}</p>
      </div>
      {action}
    </Card>
  );
}
