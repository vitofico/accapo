import { afterEach, describe, expect, it, vi } from "vitest";
import * as device from "./account-device-data.js";
import * as downloads from "./download.js";
import * as profile from "./local-profile.js";
import * as activity from "./library-activity.js";
import { projectProfileGuard } from "./import-create.js";
import { CollabProject, sha256Hex } from "@galley/collab";
import {
  IdbProjectStore,
  InMemoryKeyValueBackend,
} from "./idb-project-store.js";
import {
  assertLibraryOwner,
  duplicateName,
  exportLibraryProjects,
  libraryProjectSource,
} from "./library-project-action.js";
import { buildRecoveryBackup } from "./project-backup.js";
import { MAX_PROJECT_NAME_LENGTH } from "./create-library-project.js";

describe("library project actions", () => {
  it("checks current personal ownership and membership even after opening the menu", async () => {
    const store = new IdbProjectStore({
      backend: new InMemoryKeyValueBackend(),
    });
    const p = await store.createProject({
      name: "Project",
      id: "original",
      ownerId: "owner",
    });
    await expect(
      assertLibraryOwner(p, "owner", store),
    ).resolves.toBeUndefined();
    await store.addMember(p.id, "collaborator", "editor");
    await expect(assertLibraryOwner(p, "collaborator", store)).rejects.toThrow(
      "personal project",
    );
    await expect(
      assertLibraryOwner(p, "owner", {
        getProject: async () => ({ ...p, ownerGroupId: "team" }),
        getMembership: async () => "owner",
      }),
    ).rejects.toThrow("personal project");
    await expect(
      assertLibraryOwner(p, "owner", {
        getProject: async () => p,
        getMembership: async () => "viewer",
      }),
    ).rejects.toThrow("personal project");
    await store.deleteProject(p.id);
    await expect(assertLibraryOwner(p, "owner", store)).rejects.toThrow(
      "personal project",
    );
  });

  it("copies native text and binary bytes without carrying agent instructions or backup metadata", async () => {
    const author = { kind: "human", userId: "test" } as const;
    const project = new CollabProject();
    const main = project.create("/notes.typ", "A = B", author);
    project.setMain(main, author);
    project.create("/data/table.csv", "A,B", author);
    project.create("/.galley/instructions", "Do not transfer", author);
    const bytes = new Uint8Array([0, 31, 255]);
    project.createBinary(
      "/images/example.png",
      {
        type: "binary",
        hash: await sha256Hex(bytes),
        mime: "image/png",
        size: bytes.length,
      },
      author,
    );
    const output = await buildRecoveryBackup(
      project.snapshot(),
      async () => bytes,
    );
    expect(libraryProjectSource(output.bytes)).toEqual({
      kind: "project",
      main: "/notes.typ",
      files: [
        { path: "/data/table.csv", text: "A,B" },
        { path: "/notes.typ", text: "A = B" },
      ],
      binaryFiles: [{ path: "/images/example.png", bytes }],
    });
    project.doc.destroy();
  });

  it("keeps the copy suffix within the project name limit", () => {
    expect(duplicateName("Lecture")).toBe("Lecture (copy)");
    const long = duplicateName("a".repeat(90));
    expect(long).toHaveLength(MAX_PROJECT_NAME_LENGTH);
    expect(long).toMatch(/ \(copy\)$/);
  });
});

describe("project action handoff", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("binds a copy or template to both the local profile and signed-in account", () => {
    const local = vi
      .spyOn(profile, "loadLocalProfile")
      .mockReturnValue({ userId: "local-1" });
    const account = vi
      .spyOn(activity, "libraryOwnerScope")
      .mockReturnValue("account:alice");
    const guard = projectProfileGuard();
    expect(guard).not.toThrow();
    account.mockReturnValueOnce("account:bob");
    expect(guard).toThrow("profile changed");
    local.mockReturnValue({ userId: "local-2" });
    expect(guard).toThrow("profile changed");
  });

  it.each([false, true])(
    "rechecks live drafts after final bulk membership reads (changed=%s)",
    async (changed) => {
      vi.spyOn(profile, "loadLocalProfile").mockReturnValue({
        userId: "owner",
      });
      vi.spyOn(activity, "libraryOwnerScope").mockReturnValue("account:alice");
      const projects = ["a", "b"].map((id) => ({
        id,
        name: "Project " + id,
        ownerId: "owner",
      }));
      vi.spyOn(IdbProjectStore.prototype, "getProject").mockImplementation(
        async (id) => projects.find((p) => p.id === id)!,
      );
      let version = 0;
      let prepared = 0;
      vi.spyOn(IdbProjectStore.prototype, "getMembership").mockImplementation(
        async () => {
          if (changed && prepared === projects.length) version++;
          return "owner";
        },
      );
      vi.spyOn(device, "prepareDeviceProjectExport").mockImplementation(
        async (project) => {
          const current = version;
          prepared++;
          return {
            bytes: new Uint8Array([1]),
            liveRevisions: [String(version)],
            assertCurrent() {
              if (project.id === "a" && version !== current)
                throw Error("changed draft");
            },
          };
        },
      );
      const download = vi
        .spyOn(downloads, "downloadBytes")
        .mockImplementation(() => {});
      if (changed) {
        await expect(exportLibraryProjects(projects)).rejects.toThrow(
          "changed draft",
        );
        expect(download).not.toHaveBeenCalled();
      } else {
        await exportLibraryProjects(projects);
        expect(download).toHaveBeenCalledWith(
          expect.any(Uint8Array),
          "accapo-projects.tar",
        );
      }
    },
  );
});
