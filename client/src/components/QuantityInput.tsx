import { useEffect, useState } from "react";
import { parseQuantityInput } from "@shared/cart";

/** Type-in quantity field: commits valid numbers (1..MAX) as you type, restores the last valid value on blur. */
export function QuantityInput({ value, onChange, label }: { value: number; onChange: (quantity: number) => void; label: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <input type="text" inputMode="numeric" pattern="[0-9]*" className="quantity-input" value={text} aria-label={label} onFocus={(e) => e.currentTarget.select()}
    onChange={(e) => {
      const parsed = parseQuantityInput(e.target.value);
      setText(parsed.text);
      if (parsed.quantity !== null) onChange(parsed.quantity);
    }}
    onBlur={() => setText(String(value))} />;
}
