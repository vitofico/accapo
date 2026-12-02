import { afterEach, expect, it } from "vitest";
import { setActiveAuthUser } from "./auth-gate.js";
import {
  libraryCacheKey,
  libraryOwnerScope,
  libraryProjectPrefix,
} from "./library-activity.js";

afterEach(() => setActiveAuthUser(null));

it("isolates previews and edit history by verified account and project", () => {
  const auth = { auth: true };
  expect(libraryOwnerScope(auth)).toBeNull();
  setActiveAuthUser({ userId: "account/a", display: "A" });
  const first = libraryOwnerScope(auth)!;
  setActiveAuthUser({ userId: "account/b", display: "A" });
  const second = libraryOwnerScope(auth)!;
  const local = libraryOwnerScope({ auth: false })!;
  expect(new Set([first, second, local]).size).toBe(3);
  const a = libraryCacheKey("p/a", first);
  const b = libraryCacheKey("p/a", second);
  expect(a).not.toBe(b);
  expect(
    [a, b].every((key) => key.startsWith(libraryProjectPrefix("p/a"))),
  ).toBe(true);
  expect(a.startsWith(libraryProjectPrefix("p"))).toBe(false);
});
