import { describe, it, expect } from "vitest";
import { readCollabConfig } from "./collab-session.js";

describe("readCollabConfig", () => {
  it("is off by default and parses the flag + sync params", () => {
    // `readCollabConfig` reads an UNTRUSTED join URL, so an absent `?role=` fails
    // closed to `viewer` (SEC). The local-owner editor default is sourced
    // elsewhere (ProjectApp's `sessionRole`), never from this URL parse.
    expect(readCollabConfig("")).toEqual({
      enabled: false,
      project: false,
      syncUrl: undefined,
      room: undefined,
      role: "viewer",
    });
    expect(readCollabConfig("?collab=1")).toEqual({
      enabled: true,
      project: false,
      syncUrl: undefined,
      room: undefined,
      role: "viewer",
    });
    expect(readCollabConfig("?collab=1&sync=ws://h:1/&room=doc7")).toEqual({
      enabled: true,
      project: false,
      syncUrl: "ws://h:1/",
      room: "doc7",
      role: "viewer",
    });
  });

  it("parses the ?project=1 multi-file flag", () => {
    expect(readCollabConfig("?project=1").project).toBe(true);
    expect(readCollabConfig("?collab=1").project).toBe(false);
  });

  it("decodes the B19 share role from ?role=, FAILING CLOSED to viewer (SEC)", () => {
    // A read-only join link.
    expect(readCollabConfig("?project=1&collab=1&room=r&role=viewer").role).toBe("viewer");
    // An EXPLICIT editor link is the only way a join URL grants edit.
    expect(readCollabConfig("?project=1&collab=1&room=r&role=editor").role).toBe("editor");
    // Absent / empty / forged → fail closed to the least-privilege viewer. A
    // pre-role link, or a link with `?role=owner`, can NEVER boot as an editor.
    expect(readCollabConfig("?project=1&collab=1&room=r").role).toBe("viewer");
    expect(readCollabConfig("").role).toBe("viewer");
    expect(readCollabConfig("?role=").role).toBe("viewer");
    expect(readCollabConfig("?role=owner").role).toBe("viewer");
  });
});
