import { expect, it } from "vitest";
import { applyLibraryBulkAction, readLibraryViews } from "./library-bulk.js";
import {
  IdbProjectStore,
  InMemoryKeyValueBackend,
} from "./idb-project-store.js";
it("applies bulk and single tag operations to the latest shared record", async () => {
  const backend = new InMemoryKeyValueBackend();
  const first = new IdbProjectStore({backend});
  const second = new IdbProjectStore({backend});
  await first.createProject({id:"p",name:"Draft",ownerId:"u"});
  await first.updateProject("p",{tags:["old"]});
  const stale = await second.getProject("p");
  await first.updateProject("p",{tagAction:{kind:"add",tag:"ready"}});
  await applyLibraryBulkAction(second,[stale!.id],{kind:"tag",tag:"translated"});
  await second.updateProject("p",{tagAction:{kind:"remove",tag:"old"}});
  expect(await first.getProject("p")).toMatchObject({name:"Draft", tags:["ready","translated"]});
});

it("tags and archives only the explicit selection among 200 projects and reports partial failures", async () => {
  const backend = new InMemoryKeyValueBackend();
  const store = new IdbProjectStore({ backend });
  for (let i = 0; i < 200; i++)
    await store.createProject({
      id: `p${i}`,
      name: `Project ${i}`,
      ownerId: "u",
    });
  await backend.put("projects", "future", {
    id: "future",
    name: "Future",
    ownerId: "u",
    schemaVersion: 99,
  });
  const progress: number[] = [];
  const result = await applyLibraryBulkAction(
    store,
    ["p1", "p3", "future"],
    { kind: "tag", tag: "review" },
    (p) => progress.push(p.completed),
  );
  expect(result.failures.map((f) => f.id)).toEqual(["future"]);
  expect(progress).toEqual([1, 2, 3]);
  await applyLibraryBulkAction(store, ["p1", "p3"], {
    kind: "archive",
    archived: true,
  });
  expect(await store.getProject("p1")).toMatchObject({
    tags: ["review"],
    archived: true,
  });
  expect(await store.getProject("p2")).not.toHaveProperty("tags");
  expect(await store.getProject("p2")).not.toHaveProperty("archived");
  await applyLibraryBulkAction(store, ["p1"], {
    kind: "archive",
    archived: false,
  });
  expect(await store.getProject("p1")).toMatchObject({
    archived: false,
    tags: ["review"],
  });
});
it("loads only valid saved views and tolerates corrupt settings", () => {
  expect(readLibraryViews("broken")).toEqual([]);
  expect(
    readLibraryViews(
      JSON.stringify([
        {
          name: "Drafts",
          query: "draft",
          tag: "work",
          showArchived: false,
          order: "name",
        },
        { name: "invalid" },
      ]),
    ),
  ).toHaveLength(1);
});
