import { useEffect, useRef, useState } from "react";
import type { SaveState } from "./use-save-state.js";
import { ui } from "./ui-locale.js";

/** A state must hold this long before it is spoken, so a half-typed expression is not. */
const SETTLE_MS = 1000;

/**
 * The workspace's one spoken status: compiling starts to fail or recovers, and
 * saving recovers. Routine saves and compiles stay silent, because this text is
 * read over the writer's own typing. Unsaved work is spoken by its error banner.
 *
 * `compileFails` is null while the result for the current text is unknown.
 */
export function useStatusAnnouncement(
  compileFails: boolean | null,
  saveState: SaveState,
): string {
  const [message, setMessage] = useState("");
  const spokenFailure = useRef(false);
  const wasAtRisk = useRef(false);

  useEffect(() => {
    if (compileFails === null || compileFails === spokenFailure.current) return;
    const timer = setTimeout(() => {
      spokenFailure.current = compileFails;
      setMessage(
        ui(
          compileFails
            ? "The document has compile errors."
            : "The document compiles again.",
        ),
      );
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [compileFails]);

  useEffect(() => {
    if (saveState === "at-risk") wasAtRisk.current = true;
    else if (wasAtRisk.current && saveState !== "saving") {
      wasAtRisk.current = false;
      setMessage(ui("Your work is being saved again."));
    }
  }, [saveState]);

  return message;
}
