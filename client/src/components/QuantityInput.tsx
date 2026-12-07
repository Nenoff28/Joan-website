import { useEffect, useState } from "react";
import { MAX_ITEM_QUANTITY } from "@shared/cart";

/** Type-in quantity field: commits valid numbers (1..MAX) as you type, restores the last valid value on blur. */
export function QuantityInput({ value, onChange, label }: { value: number; onChange: (quantity: number) => void; label: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <input type="text" inputMode="numeric" pattern="[0-9]*" className="quantity-input" value={text} aria-label={label} onFocus={(e) => e.currentTarget.select()}
    onChange={(e) => {
      const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
      setText(digits);
      const n = Math.min(Number(digits), MAX_ITEM_QUANTITY);
      if (n >= 1) onChange(n);
    }}
    onBlur={() => setText(String(value))} />;
}
