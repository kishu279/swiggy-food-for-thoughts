import type { OrderStatus } from "@campus-drop/shared";
import { ORDER_STATUS_META, TRACKING_STEPS } from "../design/status.js";
import { Icon } from "./Icon.js";

export function Stepper({ status }: { status: OrderStatus }) {
  const currentStep = ORDER_STATUS_META[status].step;

  return (
    <ol className="cd-stepper" aria-label="Order progress">
      {TRACKING_STEPS.map((step, index) => {
        const stepNumber = index + 1;
        const isDone =
          currentStep !== null &&
          (currentStep > stepNumber || status === "PICKED_UP");
        const isCurrent = currentStep === stepNumber && status !== "PICKED_UP";

        return (
          <li
            key={step.key}
            className={[
              "cd-stepper-item",
              isDone ? "is-done" : "",
              isCurrent ? "is-current" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-current={isCurrent ? "step" : undefined}
          >
            <span className="cd-stepper-dot" aria-hidden="true">
              {isDone ? (
                <Icon name="check" size={14} />
              ) : (
                <span>{stepNumber}</span>
              )}
            </span>
            <span>{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}
