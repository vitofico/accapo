import { useState } from "react";

/**
 * A number input that can be emptied and retyped. A number inside the limits
 * applies while typing. Leaving the field or pressing Enter brings any other
 * number to the nearest limit and puts the last number back in an empty field.
 */
export function NumberField({
  label,
  min,
  max = Infinity,
  value,
  onChange,
}: {
  label: string;
  min: number;
  max?: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const settle = () => {
    if (typed) onChange(Math.min(max, Math.max(min, Number(typed))));
    setTyped(null);
  };
  return (
    <input
      aria-label={label}
      type="number"
      min={min}
      max={Number.isFinite(max) ? max : undefined}
      value={typed ?? value}
      onChange={(event) => {
        const text = event.target.value;
        setTyped(text);
        if (text && Number(text) >= min && Number(text) <= max)
          onChange(Number(text));
      }}
      onBlur={settle}
      onKeyDown={(event) => {
        if (event.key === "Enter") settle();
      }}
    />
  );
}
