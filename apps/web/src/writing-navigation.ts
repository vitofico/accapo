import type * as Y from "yjs";

export interface WritingLocation {
  fileId: string;
  position: Y.RelativePosition;
}

/** Small, session-only navigation stacks. Deleted/invalid destinations are skipped. */
export class WritingNavigation {
  private backward: WritingLocation[] = [];
  private forward: WritingLocation[] = [];
  get canBack() {
    return this.backward.length > 0;
  }
  get canForward() {
    return this.forward.length > 0;
  }
  record(current: WritingLocation | null) {
    if (current) this.backward = [...this.backward, current].slice(-100);
    this.forward = [];
  }
  move(
    direction: "back" | "forward",
    current: WritingLocation | null,
    valid: (location: WritingLocation) => boolean,
  ): WritingLocation | null {
    const from = direction === "back" ? this.backward : this.forward;
    const to = direction === "back" ? this.forward : this.backward;
    while (from.length) {
      const location = from.pop()!;
      if (!valid(location)) continue;
      if (current) {
        to.push(current);
        if (to.length > 100) to.shift();
      }
      return location;
    }
    return null;
  }
}
