// Run from the repository root with pnpm -C apps/mcp exec tsx scripts/benchmark.mjs.
// Uses a real disposable relay and Typst. The SDK transport is in memory.
// Browser consent and hosted grants are fixtures. No production service is used.
import { startSyncServer } from "../../sync/src/sync-server.ts";
import { createNodeEngine } from "../../compile/src/engine.ts";
import { createProjectRunner } from "../src/hosted/room.ts";
import { registerHostedTools } from "../src/hosted/tools.ts";
import { createLocalServer } from "../src/local-server.ts";
import { joinRoom } from "../src/session.ts";
import {
  CollabProject,
  CollabConnection,
  WebSocketTransport,
  getPendingProposals,
} from "@galley/collab";
import { WebSocket } from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
const relay = await startSyncServer(0),
  syncUrl = "ws://127.0.0.1:" + relay.port;
const compiler = await createNodeEngine();
const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
const quantile = (arr, q) =>
  +arr
    .slice()
    .sort((a, b) => a - b)
    [Math.ceil(arr.length * q) - 1].toFixed(2);
const stats = (a) => [quantile(a, 0.5), quantile(a, 0.95)];
try {
  for (const mode of ["room", "paired", "hosted"]) {
    const room = "share-" + crypto.randomUUID().replaceAll("-", "");
    const project = "current",
      mainFile = "/main.typ",
      source = "= Draft\nStorage batteries deliver energy.\n";
    const author = { kind: "human", userId: "fixture" },
      p = new CollabProject();
    p.create(mainFile, source, author);
    for (let i = 1; i < 100; i++)
      p.create(
        "/note" + i + ".typ",
        ("Example research for chapter " + i + " ").repeat(32),
        author,
      );
    const peer = new CollabConnection(
      p,
      new WebSocketTransport(() => new WebSocket(syncUrl + "/" + room)),
      { author },
    );
    let rx = 0,
      tx = 0,
      joins = 0,
      session,
      grant = true;
    const socketFactory = (url) => {
      joins++;
      const ws = new WebSocket(url);
      ws.on("error", () => {});
      ws.on("message", (m) => {
        rx += m.byteLength;
      });
      const send = ws.send.bind(ws);
      ws.send = (data, ...args) => {
        tx += data.byteLength ?? Buffer.byteLength(data);
        return send(data, ...args);
      };
      return ws;
    };
    const client = new Client({ name: "benchmark", version: "2" });
    let server;
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Fixture sync timed out")),
          10000,
        );
        peer.onSynced(() => {
          clearTimeout(timer);
          resolve();
        });
        peer.connect();
      });
      const start = performance.now();
      if (mode === "room") {
        session = joinRoom(
          { syncUrl, room, filePath: mainFile },
          { socketFactory },
        );
        server = createLocalServer({
          mode,
          surface: session.surface,
          compileService: compiler,
          liveness: () => session.liveness(),
          whenReady: () => session.whenFileReady(),
        });
      } else if (mode === "paired") {
        server = createLocalServer({
          mode,
          configuredSyncUrl: syncUrl,
          controlRoom: "control",
          responseKey: new Uint8Array(32),
          compileService: compiler,
          rpc: async (op) =>
            op === "list_projects"
              ? {
                  ok: true,
                  result: { items: [{ projectId: project, name: "Fixture" }] },
                }
              : op === "open_project"
                ? {
                    ok: true,
                    result: {
                      syncUrl,
                      room,
                      projectId: project,
                      mainFile,
                      grantId: "g0aBcDeF1234_-ZyXwVu",
                    },
                  }
                : { ok: false, error: "consent-required" },
          joinProject: (config) =>
            (session = joinRoom(config, { socketFactory })),
        });
      } else {
        server = new McpServer({ name: "hosted", version: "2" });
        registerHostedTools(server, {
          listProjects: async () =>
            grant
              ? [{ projectId: project, roomId: room, reviewMode: "ask" }]
              : [],
          withProject: createProjectRunner(syncUrl, { socketFactory }),
          compileService: compiler,
        });
      }
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(a), server.connect(b)]);
      const { tools } = await client.listTools(),
        names = new Set(tools.map((t) => t.name));
      let lastDuration = 0,
        calls = 0,
        totalBytes = 0;
      async function call(name, args = {}, expectedError) {
        assert(names.has(name), name);
        const started = performance.now();
        const result = await client.callTool({ name, arguments: args });
        lastDuration = performance.now() - started;
        const payload = JSON.parse(result.content[0].text);
        assert.equal(
          payload.ok,
          !expectedError,
          name + " " + JSON.stringify(payload.error),
        );
        assert.equal(payload.error?.code, expectedError);
        calls++;
        totalBytes += bytes(result.content);
        return payload.data;
      }
      assert.equal((await call("get_capabilities")).mode, mode);
      assert.equal(
        (await call("list_projects")).projects[0].projectId,
        project,
      );
      if (mode === "paired") {
        await call(
          "read_file",
          { project, path: mainFile },
          "consent_required",
        );
        await call("open_project", { project });
      }
      await session?.whenFileReady();
      const ops = [
        {
          kind: "edit",
          path: mainFile,
          edits: [{ search: "Draft", replace: "Report" }],
        },
      ];
      console.log(
        mode,
        "setup_ms",
        Math.round(performance.now() - start),
        "tools",
        tools.length,
        "schema_bytes",
        bytes(tools),
        "setup_rx_tx",
        rx,
        tx,
      );
      const cases = [
        ["list_files", {}, (d) => d.files.length === 100],
        [
          "search_project",
          { query: "batteries" },
          (d) => d.files[0]?.path === mainFile,
        ],
        ["read_file", { path: mainFile }, (d) => d.text === source],
        [
          "get_context",
          { query: "batteries" },
          (d) => d.excerpts.some((e) => e.path === mainFile),
        ],
        [
          "check_document",
          { goals: { minWords: 1 } },
          (d) =>
            d.mainFile === mainFile &&
            d.mainWords > 0 &&
            d.violations?.length === 0,
        ],
        ["preview_changes", { ops }, (d) => d.ok && d.previewId],
        ["compile", {}, (d) => d.ok && d.pageCount === 1],
      ];
      let previewId;
      const measure = async (workflow, steps) => {
        const samples = Object.fromEntries(steps.map(([name]) => [name, []]));
        const times = [],
          traffic = [],
          sizes = [];
        let initialJoins = joins;
        for (let run = 0; run <= 20; run++) {
          if (run === 1) initialJoins = joins; // Exclude the warm-up.
          let duration = 0;
          const initial = rx + tx,
            initialSize = totalBytes;
          for (const [name, args, check] of steps) {
            const data = await call(name, { project, ...args });
            duration += lastDuration;
            if (run) samples[name].push(lastDuration);
            if (!check(data))
              assert.fail(name + " " + JSON.stringify(data).slice(0, 200));
            if (name === "preview_changes") previewId = data.previewId;
          }
          if (run) {
            times.push(duration);
            traffic.push(rx + tx - initial);
            sizes.push(totalBytes - initialSize);
          }
        }
        console.log(
          JSON.stringify({
            mode,
            workflow,
            runs: times.length,
            joins: joins - initialJoins,
            workflow_ms: stats(times),
            relay_bytes: stats(traffic),
            content_bytes: stats(sizes),
            per_call_ms: Object.fromEntries(
              Object.entries(samples).map(([k, a]) => [k, stats(a)]),
            ),
          }),
        );
      };
      await measure("full", cases);
      await measure(
        "targeted",
        cases.filter(([name]) =>
          ["search_project", "read_file", "preview_changes"].includes(name),
        ),
      );
      const proposal = await call("propose_changes", {
        project,
        ops,
        request: "Revise title",
        previewId,
      });
      assert.match(proposal.status, /pending_review/);
      assert.equal(
        (
          await call("get_proposal", {
            project,
            proposalId: proposal.proposalId,
          })
        ).status,
        "pending",
      );
      for (let i = 0; i < 50 && !getPendingProposals(p).length; i++)
        await wait(20);
      assert.equal(getPendingProposals(p).length, 1);
      assert.equal(
        (await call("read_file", { project, path: mainFile })).text,
        source,
      );
      grant = false;
      await call(
        "read_file",
        { project: mode === "hosted" ? project : "unknown", path: mainFile },
        mode === "paired" ? "consent_required" : "project_unavailable",
      );
      console.log(
        JSON.stringify({
          mode,
          calls,
          joins,
          review: proposal.status,
          denialChecked: true,
        }),
      );
    } finally {
      await client.close();
      session?.destroy();
      peer.destroy();
      p.destroy();
    }
  }
} finally {
  await relay.close();
}
