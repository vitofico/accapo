/** Who an Escape is for, shared by the panels that close on it. */

type EscapeEvent = Pick<
  KeyboardEvent,
  "key" | "defaultPrevented" | "isComposing"
>;

/** An Escape that no inner control has used, not even to cancel composed text. */
export function isFreeEscape(event: EscapeEvent): boolean {
  return (
    event.key === "Escape" && !event.defaultPrevented && !event.isComposing
  );
}

/** Fields, choice lists and menus use Escape themselves. */
export function usesEscape(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.matches("input, textarea, select") ||
      target.isContentEditable ||
      target.closest('[role="menu"]') !== null)
  );
}

/**
 * A dialog lies over the docks, so the Escape is its own. One that this Escape
 * has just closed is out of the document, but the target still belongs to it.
 */
export function dialogUsesEscape(target: EventTarget | null): boolean {
  return (
    (target instanceof HTMLElement &&
      target.closest('[aria-modal="true"], dialog') !== null) ||
    document.querySelector('[aria-modal="true"], dialog:modal') !== null
  );
}
