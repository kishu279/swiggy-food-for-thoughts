import { Icon } from "./Icon.js";

export function QtyStepper({
  itemName,
  qty,
  min = 0,
  max = 10,
  disabled = false,
  onChange,
}: {
  itemName: string;
  qty: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  onChange: (nextQty: number) => void;
}) {
  return (
    <div className="cd-qty">
      <button
        type="button"
        className="cd-qty-btn"
        disabled={disabled || qty <= min}
        aria-label={`Decrease quantity of ${itemName}`}
        onClick={() => onChange(Math.max(min, qty - 1))}
      >
        <Icon name="minus" size={16} />
      </button>
      <span
        aria-live="polite"
        style={{ minWidth: "24px", textAlign: "center", fontWeight: 700 }}
      >
        {qty}
      </span>
      <button
        type="button"
        className="cd-qty-btn"
        disabled={disabled || qty >= max}
        aria-label={`Increase quantity of ${itemName}`}
        onClick={() => onChange(Math.min(max, qty + 1))}
      >
        <Icon name="plus" size={16} />
      </button>
    </div>
  );
}
