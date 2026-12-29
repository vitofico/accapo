import { describe, it, expect, beforeAll, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { TypstEngine } from "./typst-engine.js";
import { handleCompile } from "./worker-protocol.js";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol.js";
import {
  CompileCancelledError,
  CompileTimeoutError,
  CompilerClient,
} from "./compiler-client.js";
import type { WorkerTransport } from "./compiler-client.js";

const require = createRequire(import.meta.url);
function wasmFor(pkg: string, file: string): Uint8Array {
  return new Uint8Array(
    readFileSync(join(dirname(require.resolve(pkg)), file)),
  );
}

let engine: TypstEngine;
beforeAll(async () => {
  engine = await TypstEngine.create({
    compilerModule: wasmFor(
      "@myriaddreamin/typst-ts-web-compiler",
      "typst_ts_web_compiler_bg.wasm",
    ),
    rendererModule: wasmFor(
      "@myriaddreamin/typst-ts-renderer",
      "typst_ts_renderer_bg.wasm",
    ),
  });
}, 60_000);

/**
 * A simulated worker: routes compile requests to the real engine via the
 * dispatcher and delivers responses. `manual` mode defers delivery so we can
 * test cancellation of in-flight jobs.
 */
function makeTransport(manual = false) {
  let handler: ((m: WorkerResponse) => void) | null = null;
  const queue: WorkerResponse[] = [];
  const transport: WorkerTransport = {
    post(msg: WorkerRequest) {
      if (msg.type === "cancel" || msg.type === "init" || msg.type === "navigate") return;
      void handleCompile(engine, msg).then((res) => {
        if (manual) queue.push(res);
        else handler?.(res);
      });
    },
    onMessage(cb) {
      handler = cb;
    },
    terminate() {},
  };
  return {
    transport,
    flush: () => queue.splice(0).forEach((m) => handler?.(m)),
  };
}

describe("CompilerClient round-trip (real engine via simulated worker)", () => {
  it("checks a good document", async () => {
    const client = new CompilerClient(makeTransport().transport);
    const res = await client.check("= Hi\nbody");
    expect(res.ok).toBe(true);
    expect(res.pageCount).toBeGreaterThanOrEqual(1);
  });

  it("renders an SVG and exports a PDF through the protocol", async () => {
    const client = new CompilerClient(makeTransport().transport);
    const render = await client.render("= Hi");
    expect(render.pages[0]!.svg).toContain("<svg");
    const exported = await client.export("= Hi");
    expect(new TextDecoder().decode(exported.pdf!.slice(0, 5))).toBe("%PDF-");
  });

  it("checks a multi-file ProjectInput through the protocol (virtual #import resolves)", async () => {
    const client = new CompilerClient(makeTransport().transport);
    const res = await client.check({
      kind: "project",
      main: "/main.typ",
      files: [
        { path: "/main.typ", text: '#import "/lib.typ": x\n#x' },
        { path: "/lib.typ", text: "#let x = [ok]" },
      ],
    });
    expect(res.ok).toBe(true);
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(
      0,
    );
  });

  it("surfaces diagnostics for a broken document", async () => {
    const client = new CompilerClient(makeTransport().transport);
    const res = await client.check("#let x =");
    expect(res.ok).toBe(false);
    expect(res.diagnostics.some((d) => d.severity === "error")).toBe(true);
  });

  it("rejects in-flight jobs on cancel and ignores their late results", async () => {
    const { transport, flush } = makeTransport(true);
    const client = new CompilerClient(transport);
    const pending = client.check("= Hi");
    client.cancel(); // reject before the deferred result is delivered
    await expect(pending).rejects.toBeInstanceOf(CompileCancelledError);
    // The late result now arrives; it must be ignored (no unhandled rejection).
    flush();
    await new Promise((r) => setTimeout(r, 0));
  });

  it("rejects a job that never responds with CompileTimeoutError", async () => {
    const { transport, flush } = makeTransport(true); // deferred; never flushed
    const client = new CompilerClient(transport, { timeoutMs: 30 });
    await expect(client.check("= Hi")).rejects.toBeInstanceOf(
      CompileTimeoutError,
    );
    // A late result after the timeout is ignored (no unhandled rejection).
    flush();
    await new Promise((r) => setTimeout(r, 0));
  });
});

/**
 * A scripted transport whose lifecycle is observable. Compiles never resolve on
 * their own (so the client's timeout always fires); `terminate()` is recorded.
 * A `createTransport` factory hands out a fresh one each call, letting us prove
 * the client terminates a wedged worker and respawns a clean one.
 */
function makeRespawnFactory() {
  const transports: Array<{
    terminated: boolean;
    posts: WorkerRequest[];
    deliver: (m: WorkerResponse) => void;
  }> = [];
  const createTransport = (): WorkerTransport => {
    let handler: ((m: WorkerResponse) => void) | null = null;
    const rec = {
      terminated: false,
      posts: [] as WorkerRequest[],
      deliver: (m: WorkerResponse) => handler?.(m),
    };
    transports.push(rec);
    return {
      post(msg) {
        rec.posts.push(msg);
      },
      onMessage(cb) {
        handler = cb;
      },
      terminate() {
        rec.terminated = true;
      },
    };
  };
  return { createTransport, transports };
}

describe("CompilerClient worker respawn on timeout (worker-factory seam)", () => {
  it("terminates the wedged worker and respawns a fresh one on timeout", async () => {
    const { createTransport, transports } = makeRespawnFactory();
    const client = new CompilerClient(createTransport(), {
      timeoutMs: 20,
      createTransport,
    });
    expect(transports).toHaveLength(1);

    await expect(client.check("= Hi")).rejects.toBeInstanceOf(
      CompileTimeoutError,
    );

    // The stuck worker was terminated and a fresh one spun up.
    expect(transports[0]!.terminated).toBe(true);
    expect(transports).toHaveLength(2);
    expect(transports[1]!.terminated).toBe(false);
  });

  it("runs a subsequent compile on the fresh worker after a timeout", async () => {
    const { createTransport, transports } = makeRespawnFactory();
    const client = new CompilerClient(createTransport(), {
      timeoutMs: 20,
      createTransport,
    });

    await expect(client.check("= Hi")).rejects.toBeInstanceOf(
      CompileTimeoutError,
    );
    expect(transports).toHaveLength(2);

    // The next compile is posted to the fresh transport (index 1), not the dead one.
    const next = client.check("= Again");
    const fresh = transports[1]!;
    const posted = fresh.posts.find((p) => p.type === "check");
    expect(posted).toBeDefined();
    fresh.deliver({
      type: "check_result",
      jobId: (posted as { jobId: number }).jobId,
      result: { ok: true, diagnostics: [], pageCount: 1, durationMs: 0 },
    });
    const res = await next;
    expect(res.ok).toBe(true);
    // The dead worker received nothing after termination.
    expect(
      transports[0]!.posts.some(
        (p) => p.type === "check" && p.input === "= Again",
      ),
    ).toBe(false);
  });

  it("replaces a restarted worker that could not load its files", async () => {
    const { createTransport, transports } = makeRespawnFactory();
    const client = new CompilerClient(createTransport(), {
      timeoutMs: 20,
      createTransport,
    });
    await expect(client.render("= Slow")).rejects.toBeInstanceOf(
      CompileTimeoutError,
    );

    const failed = client.render("= Offline");
    const queued = client.render("= Newest");
    transports[1]!.deliver({ type: "init_error", message: "Failed to fetch" });
    await expect(failed).rejects.toThrow("Check your connection");
    expect(transports[1]!.terminated).toBe(true);

    // The newest edit was still waiting: it runs on a third worker. A late
    // message from the second one must not end it.
    transports[1]!.deliver({ type: "init_error", message: "late" });
    const posted = transports[2]!.posts.find((p) => p.type === "render");
    expect(posted).toMatchObject({ input: "= Newest" });
    transports[2]!.deliver({
      type: "render_result",
      jobId: (posted as { jobId: number }).jobId,
      result: { ok: true, diagnostics: [], pages: [], durationMs: 0 },
    });
    expect((await queued).ok).toBe(true);
    expect(transports).toHaveLength(3);
  });

  it("respawns the worker when an in-flight job is abandoned via cancel", async () => {
    const { createTransport, transports } = makeRespawnFactory();
    const client = new CompilerClient(createTransport(), {
      timeoutMs: 0,
      createTransport,
      respawnOnCancel: true,
    });

    const pending = client.check("= Hi"); // never resolves
    client.cancel();
    await expect(pending).rejects.toBeInstanceOf(CompileCancelledError);

    expect(transports[0]!.terminated).toBe(true);
    expect(transports).toHaveLength(2);
  });

  it("does not respawn on a clean (non-timeout, non-cancel) compile", async () => {
    const { transport, flush } = makeTransport(); // real engine, auto-delivers
    let factoryCalls = 0;
    const client = new CompilerClient(transport, {
      createTransport: () => {
        factoryCalls++;
        return transport;
      },
    });
    const res = await client.check("= Hi");
    expect(res.ok).toBe(true);
    // No timeout, no cancel → the worker is never torn down or respawned.
    expect(factoryCalls).toBe(0);
  });

  it("a stale sibling timer cannot terminate the freshly respawned worker", async () => {
    // Regression: with two concurrent jobs on worker A, job1's timeout terminates
    // A and respawns B. job2 must be drained (rejected, timer cleared) by that
    // teardown so its later-firing timer can NEVER terminate B and kill a job3
    // that is now running on B.
    vi.useFakeTimers();
    try {
      const { createTransport, transports } = makeRespawnFactory();
      const client = new CompilerClient(createTransport(), {
        timeoutMs: 20,
        createTransport,
      });

      // Capture outcomes eagerly so neither promise can become an unhandled
      // rejection when its timer fires synchronously under fake timers.
      const job1 = client.check("= One").then(
        () => "resolved",
        (e: unknown) =>
          e instanceof CompileTimeoutError ? "timeout" : `other:${String(e)}`,
      );
      // Stagger job2 so its timer (t≈25) fires strictly AFTER job1's (t=20).
      await vi.advanceTimersByTimeAsync(5);
      const job2 = client.check("= Two").then(
        () => "resolved",
        (e: unknown) =>
          e instanceof CompileCancelledError
            ? "cancelled"
            : `other:${String(e)}`,
      );

      // Fire job1's timer (t=20): terminate A, respawn B, drain job2.
      await vi.advanceTimersByTimeAsync(15);
      expect(await job1).toBe("timeout");
      expect(await job2).toBe("cancelled"); // drained by the teardown, not left pending
      expect(transports).toHaveLength(2);
      expect(transports[0]!.terminated).toBe(true); // worker A
      expect(transports[1]!.terminated).toBe(false); // fresh worker B

      // A third job now runs on the fresh worker B and completes promptly (so its
      // own timer is cleared and only job2's stale timer remains a concern).
      const job3 = client.check("= Three");
      const fresh = transports[1]!;
      const posted = fresh.posts.find(
        (p) => p.type === "check" && p.input === "= Three",
      );
      expect(posted).toBeDefined();
      fresh.deliver({
        type: "check_result",
        jobId: (posted as { jobId: number }).jobId,
        result: { ok: true, diagnostics: [], pageCount: 1, durationMs: 0 },
      });
      await expect(job3).resolves.toMatchObject({ ok: true });

      // Advance well past job2's original deadline (t≈25): its timer was cleared
      // on drain, so it must NOT fire — the fresh worker B is never terminated and
      // no spurious respawn occurs. (job3 already settled, so no live timers left.)
      await vi.advanceTimersByTimeAsync(50);
      expect(transports[1]!.terminated).toBe(false);
      expect(transports).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("latest render scheduling and immutable assets", () => {
  it("starts only the active and newest of 30 renders and retains a cancelled job watchdog", async () => {
    const { createTransport, transports } = makeRespawnFactory();
    const client = new CompilerClient(createTransport(), {
      createTransport,
      timeoutMs: 1000,
    });
    const outcomes: Promise<unknown>[] = [
      client.render("active").catch((e) => e),
    ];
    client.cancel();
    for (let i = 0; i < 30; i++)
      outcomes.push(client.render(`revision ${i}`).catch((e) => e));
    expect(
      transports[0]!.posts.filter((p) => p.type === "render"),
    ).toHaveLength(1);
    const first = transports[0]!.posts[0] as { jobId: number };
    transports[0]!.deliver({
      type: "render_result",
      jobId: first.jobId,
      result: { ok: true, pages: [], diagnostics: [], durationMs: 0 },
    });
    const renders = transports[0]!.posts.filter((p) => p.type === "render");
    expect(renders).toHaveLength(2);
    expect(renders[1]!.input).toBe("revision 29");
    transports[0]!.deliver({
      type: "render_result",
      jobId: renders[1]!.jobId,
      result: { ok: true, pages: [], diagnostics: [], durationMs: 0 },
    });
    await Promise.all(outcomes);
    client.dispose();
  });
  it("keeps proof visible before delayed metadata, dropping superseded metadata", async () => {
    const { createTransport, transports } = makeRespawnFactory();
    const client = new CompilerClient(createTransport(), { timeoutMs: 1000 });
    const maps: unknown[] = [];
    const proof = client.render("first", {
      sourceMap: true,
      onSourceMap: (map) => maps.push(map),
    });
    const request = transports[0]!.posts[0] as { jobId: number };
    transports[0]!.deliver({
      type: "render_result",
      jobId: request.jobId,
      sourceMapPending: true,
      result: { ok: true, diagnostics: [], pages: [], durationMs: 0 },
    });
    await expect(proof).resolves.toMatchObject({ ok: true });
    client.cancel();
    const next = client.render("second");
    expect(
      transports[0]!.posts.filter((p) => p.type === "render"),
    ).toHaveLength(1);
    transports[0]!.deliver({
      type: "source_map_result",
      jobId: request.jobId,
      sourceMap: { entries: [], pages: [] },
    });
    expect(maps).toEqual([]);
    const last = transports[0]!.posts.filter((p) => p.type === "render")[1]!;
    transports[0]!.deliver({
      type: "render_result",
      jobId: last.jobId,
      result: { ok: true, diagnostics: [], pages: [], durationMs: 0 },
    });
    await next;
    client.dispose();
  });
  it("registers 20 MiB once across 100 edits and again after worker restart", async () => {
    const { createTransport, transports } = makeRespawnFactory();
    const client = new CompilerClient(createTransport(), {
      createTransport,
      timeoutMs: 1000,
      cacheBinaryAssets: true,
    });
    const bytes = new Uint8Array(20 * 1024 * 1024);
    for (let i = 0; i < 100; i++) {
      const p = client.render({
        kind: "project",
        main: "/main.typ",
        files: [{ path: "/main.typ", text: String(i) }],
        binaryFiles: [{ path: "/image.png", bytes }],
      });
      const msg = transports[0]!.posts
        .filter((m) => m.type === "render")
        .at(-1)!;
      transports[0]!.deliver({
        type: "render_result",
        jobId: msg.jobId,
        result: { ok: true, pages: [], diagnostics: [], durationMs: 0 },
      });
      await p;
    }
    const sentBytes = transports[0]!.posts.reduce(
      (n, m) =>
        n +
        ("newAssets" in m
          ? (m.newAssets ?? []).reduce((a, b) => a + b.bytes.byteLength, 0)
          : 0),
      0,
    );
    expect(sentBytes).toBe(bytes.byteLength);
    expect(bytes.byteLength).toBe(20 * 1024 * 1024); // UI ownership is never transferred/detached
    vi.useFakeTimers();
    try {
      const hung = client.render("hang").catch((error) => error);
      await vi.advanceTimersByTimeAsync(1001);
      expect(await hung).toBeInstanceOf(CompileTimeoutError);
      const fresh = client.render({
        kind: "project",
        main: "/main.typ",
        files: [{ path: "/main.typ", text: "fresh" }],
        binaryFiles: [{ path: "/image.png", bytes }],
      });
      const message = transports[1]!.posts.filter(
        (m) => m.type === "render",
      )[0]!;
      expect(message.newAssets?.[0]?.bytes).toBe(bytes);
      transports[1]!.deliver({
        type: "render_result",
        jobId: message.jobId,
        result: { ok: true, pages: [], diagnostics: [], durationMs: 0 },
      });
      await fresh;
    } finally {
      vi.useRealTimers();
      client.dispose();
    }
  });
});

it("reuses a stable subset over 64 MiB with aliases, replacement and reordering", async () => {
  const {createTransport,transports} = makeRespawnFactory();
  const client = new CompilerClient(createTransport(), {cacheBinaryAssets:true});
  const payload = () => new Uint8Array(24*1024*1024);
  const a=payload(), b=payload(), c=payload();
  async function send(arrays:Uint8Array[]) {
    const promise = client.render({kind:"project",main:"/a.typ",files:[{path:"/a.typ",text:"A"}],binaryFiles:arrays.map((bytes,i)=>({path:"/"+i,bytes}))});
    const msg=transports[0]!.posts.filter(m=>m.type==="render").at(-1)!;
    transports[0]!.deliver({type:"render_result",jobId:msg.jobId,result:{ok:true,pages:[],diagnostics:[],durationMs:0}});
    await promise;
    return msg;
  }
  expect((await send([a,b,c,c])).newAssets).toHaveLength(3);
  const reordered=await send([c,b,a,c]);
  expect(reordered.newAssets).toHaveLength(1);
  expect(reordered.newAssets?.[0]?.bytes).toBe(c);
  expect(reordered.assetRefs?.[0]?.id).toBe(reordered.assetRefs?.[3]?.id);
  expect((await send([b,c])).releaseAssets).toHaveLength(1);
  expect((await send([c,b])).newAssets).toHaveLength(0);
  client.dispose();
});

it("requests navigation only for a settled proof", async () => {
  vi.useFakeTimers();
  const {createTransport,transports}=makeRespawnFactory();
  const client=new CompilerClient(createTransport());
  const transport=transports[0]!;
  try {
    for(const jobId of [1,2]){
      const proof=client.render("text"+jobId,{sourceMap:true,onSourceMap:()=>{}});
      transport.deliver({type:"render_result",jobId,sourceMapPending:true,result:{ok:true,pages:[],durationMs:0,diagnostics:[]}});
      await proof;
      if(jobId===1) client.cancel();
      await vi.advanceTimersByTimeAsync(50);
      expect(transport.posts).toContainEqual({type:jobId===1?"cancel":"navigate",jobId});
      transport.deliver({type:"source_map_result",jobId,sourceMap:null});
    }
    expect(transport.posts.filter(m=>m.type==="navigate")).toHaveLength(1);
  } finally { client.dispose();vi.useRealTimers(); }
});
