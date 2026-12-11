export function completionKey(
  key: string,
  count: number,
  active: number,
  composing = false,
  shift = false,
): { action: "move" | "choose" | "dismiss"; index: number } | null {
  if (composing || !count || shift) return null;
  if (key === "Escape") return { action: "dismiss", index: active };
  if (key === "Enter" || key === "Tab")
    return { action: "choose", index: Math.min(active, count - 1) };
  if (key === "ArrowDown" || key === "ArrowUp")
    return {
      action: "move",
      index: (active + (key === "ArrowDown" ? 1 : -1) + count) % count,
    };
  return null;
}
