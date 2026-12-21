import { afterEach, describe, expect, it, vi } from "vitest";
import type { LanguageModelClient } from "@galley/agent";
import {
  assistantContext,
  assertAssistantProfile,
  AssistantError,
  MAX_ASSISTANT_TEXT,
  outlineSeed,
  projectExcerpt,
  suggest,
} from "./library-assistant.js";
import { IdbProjectStore } from "./idb-project-store.js";
import * as activity from "./library-activity.js";
import * as profile from "./local-profile.js";
import * as saved from "./saved-project-text.js";
import * as copies from "./server-copy.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Projects assistant", () => {
  function fake(content: unknown) {
    const step = vi
      .fn()
      .mockResolvedValue({ text: JSON.stringify(content), toolCalls: [] });
    return { client: { step } as unknown as LanguageModelClient, step };
  }
  it("only sends the reviewed text without tools", async () => {
    const { client, step } = fake({
      summary: " New project ",
      tags: ["Light", "Light", " Motion "],
      collection: " Science ",
    });
    const { signal } = new AbortController();
    expect(await suggest(client, "organization", "Abstract", signal)).toEqual({
      kind: "organization",
      summary: "New project",
      tags: ["Light", "Motion"],
      collection: "Science",
    });
    expect(step).toHaveBeenCalledOnce();
    expect(step.mock.calls[0]![0]).toMatchObject({
      signal,
      messages: [{ role: "user", content: "Abstract" }],
      tools: [],
    });
  });
  it("uses only inert text in a new project, even for model-generated markup", async () => {
    const { client } = fake({
      title: "Light",
      sections: [{ heading: "What is light?", text: '")\n#panic("oops") \\' }],
    });
    const preview = await suggest(
      client,
      "outline",
      "Lesson",
      new AbortController().signal,
    );
    if (preview.kind !== "outline") throw new Error("Expected an outline");
    expect(outlineSeed(preview)).toMatchObject({
      name: "Light",
      mainPath: "/main.typ",
      files: [
        {
          path: "/main.typ",
          text: '= Light\n\n== What is light?\n\n#text("\\") #panic(\\"oops\\") \\\\")\n',
        },
      ],
    });
  });
  it("ignores late replies and cancels before any model request", async () => {
    const { client, step } = fake({
      title: "Light",
      sections: [{ heading: "Color", text: "A prism." }],
    });
    const request = new AbortController();
    const late = suggest(client, "outline", "Topic", request.signal);
    request.abort();
    await expect(late).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      suggest(client, "outline", "Topic", request.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(step).toHaveBeenCalledOnce();
  });
  it("rejects malformed or oversized suggestions", async () => {
    for (const invalid of [
      { title: "empty", sections: [] },
      { title: "test", sections: [null] },
      { summary: "Science", tags: [" "], collection: "Physics" },
      { summary: "Text", tags: ["A"], collection: "x".repeat(61) },
    ]) {
      await expect(
        suggest(
          fake(invalid).client,
          "title" in invalid ? "outline" : "organization",
          "Test",
          new AbortController().signal,
        ),
      ).rejects.toThrow(AssistantError);
    }
  });
  const file = (path: string, text: string, deleted = false) => ({
    fileId: path,
    path,
    text,
    deleted,
  });
  const snapshot = (
    files: ReturnType<typeof file>[],
    mainFileId = "/main.typ",
  ) => ({ files, mainFileId, duplicatePaths: [] });
  it("puts the actual main document first and separates eligible sources without sending file names", () => {
    const files = [
      file("/config.toml", "hidden"),
      file("/.galley/notes.md", "hidden"),
      file("/drafts/.private.txt", "hidden"),
      file("/main.typ", "other"),
      file("/removed.typ", "removed", true),
      file("/notes.md", "notes"),
      file("/course/lesson.typ", "primary"),
    ];
    expect(projectExcerpt(snapshot(files, "/course/lesson.typ"))).toBe(
      "primary\n\n---\n\nother\n\n---\n\nnotes",
    );
    expect(
      projectExcerpt(
        snapshot([...files, file("/long.typ", "a".repeat(9000))], "/long.typ"),
      ),
    ).toBe("a".repeat(MAX_ASSISTANT_TEXT));
    expect(
      projectExcerpt(
        snapshot([
          file("/main.typ", "a".repeat(MAX_ASSISTANT_TEXT - 1) + "🌿"),
        ]),
      ),
    ).toBe("a".repeat(MAX_ASSISTANT_TEXT - 1));
  });
  it("refuses a change of profile during outline persistence", () => {
    vi.spyOn(profile, "loadLocalProfile").mockReturnValue({
      userId: "local-1",
    });
    vi.spyOn(activity, "libraryOwnerScope").mockReturnValue("account:alice");
    expect(() =>
      assertAssistantProfile("local-1", "account:alice"),
    ).not.toThrow();
    expect(() => assertAssistantProfile("local-1", "account:bob")).toThrow(
      AssistantError,
    );
    expect(() => assertAssistantProfile("local-2", "account:alice")).toThrow(
      AssistantError,
    );
  });
  it("refuses other owners and device-only projects before reading saved text", async () => {
    const project = { id: "p", name: "Sample", ownerId: "local-1" };
    const read = vi
      .spyOn(saved, "readSavedProjectSnapshot")
      .mockResolvedValue({
        ok: true,
        snapshot: snapshot([file("/main.typ", "Body")]),
      });
    vi.spyOn(profile, "loadLocalProfile").mockReturnValue({
      userId: "local-1",
    });
    vi.spyOn(activity, "libraryOwnerScope").mockReturnValue("local:local-1");
    vi.spyOn(IdbProjectStore.prototype, "getMembership").mockResolvedValue(
      "owner",
    );
    vi.spyOn(IdbProjectStore.prototype, "getProject")
      .mockResolvedValueOnce({ ...project, ownerId: "other" })
      .mockResolvedValue(project);
    vi.spyOn(copies, "isSearchDeviceOnly")
      .mockReturnValueOnce(true)
      .mockReturnValue(false);
    const check = () => assistantContext(project, "local-1", "local:local-1");
    await expect(check()).rejects.toThrow(AssistantError);
    await expect(check()).rejects.toThrow(AssistantError);
    expect(read).not.toHaveBeenCalled();
    await expect(check()).resolves.toBe("Body");
  });
  it("verifies the live signed-in account and authoritative device preferences", async () => {
    const project = { id: "p", name: "Sample", ownerId: "local-1" };
    vi.spyOn(profile, "loadLocalProfile").mockReturnValue({
      userId: "local-1",
    });
    vi.spyOn(activity, "libraryOwnerScope").mockReturnValue("account:alice");
    vi.spyOn(copies, "serverCopyEnabled").mockReturnValue(true);
    const preferences = vi
      .spyOn(copies, "listAccountLocalOnlyForSearch")
      .mockResolvedValue(new Set(["p"]));
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ authenticated: true, userId: "bob" }),
        )
        .mockResolvedValue(
          Response.json({ authenticated: true, userId: "alice" }),
        ),
    );
    const { signal } = new AbortController();
    const check = () =>
      assistantContext(project, "local-1", "account:alice", signal);
    await expect(check()).rejects.toThrow(AssistantError);
    expect(preferences).not.toHaveBeenCalled();
    await expect(check()).rejects.toThrow("Device-only");
    expect(preferences).toHaveBeenCalledWith("alice", signal);
  });
});
