import { useEffect, useState, useSyncExternalStore } from "react";
import { FileTreeController } from "./file-tree-controller.js";
export function useFileTreeController(writable: () => boolean) {
  const [controller] = useState(() => new FileTreeController(writable));
  controller.writable = writable;
  const edit = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot,
  );
  useEffect(() => {
    if (!writable()) controller.cancel();
  });
  return { controller, edit };
}
