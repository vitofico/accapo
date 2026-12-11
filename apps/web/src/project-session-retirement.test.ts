import { expect, it, vi } from "vitest";
import {
  registerProjectRetirement,
  retireProjectSessions,
} from "./project-session-retirement.js";
it("closes every cached handle only for the deleted project and is idempotent", async () => {
  const session = vi.fn();
  const blobs = vi.fn(async () => {});
  const other = vi.fn();
  registerProjectRetirement("deleted", session);
  registerProjectRetirement("deleted", blobs);
  registerProjectRetirement("kept", other);
  await retireProjectSessions("deleted");
  await retireProjectSessions("deleted");
  expect(session).toHaveBeenCalledOnce();
  expect(blobs).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  await retireProjectSessions("kept");
});
