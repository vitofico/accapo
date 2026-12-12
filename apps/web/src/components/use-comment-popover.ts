import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clampMenuPosition } from "./file-tree-menu.js";
import { useDismissable, type DismissReason } from "./use-dismissable.js";

export function useCommentPopover(anchor: DOMRect, onClose: () => void) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const opener = useRef(
    typeof document === "undefined" ? null : document.activeElement,
  );
  const desired = useMemo(
    () => ({ x: anchor.left, y: anchor.bottom + 6 }),
    [anchor.left, anchor.bottom],
  );
  const [position, setPosition] = useState(desired);
  const close = useCallback(
    (reason: DismissReason | "action") => {
      const restore = opener.current;
      if (
        reason !== "outside" &&
        restore instanceof HTMLElement &&
        restore.isConnected
      )
        restore.focus();
      onClose();
    },
    [onClose],
  );
  useDismissable(true, rootRef, close);
  useLayoutEffect(() => {
    const card = rootRef.current;
    if (!card) return;
    const place = () =>
      setPosition(
        clampMenuPosition(desired, card.getBoundingClientRect(), {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    place();
    window.addEventListener("resize", place);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(card);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [desired]);
  return { rootRef, close, position };
}
