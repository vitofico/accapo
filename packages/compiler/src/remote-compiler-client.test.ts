/**
 * Roadmap #3 slice 2: the remote compiler seam. Offline — a fake `fetch` stands
 * in for `apps/compile`, so the request shape, PDF base64 decode, error mapping,
 * cancellation, and timeout are all unit-tested with no real server.
 */
import { describe, it, expect, vi } from "vitest";
import type {
  CheckResult,
  CompileServiceRequest,
  ExportResultWire,
} from "@galley/shared";
import { RemoteCompilerClient } from "./remote-compiler-client.js";
import {
  CompileCancelledError,
  CompileTimeoutError,
} from "./compiler-client.js";
import { bytesToBase64, base64ToBytes } from "./base64.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const URL = "http://compile.test/compile";

describe("base64 helpers", () => {
  it("round-trips arbitrary bytes, including a chunk boundary", () => {
    for (const len of [0, 1, 2, 3, 255, 0x8000, 0x8001, 0x8000 * 2 + 5]) {
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = (i * 31 + 7) & 0xff;
      expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
    }
  });
});

describe("RemoteCompilerClient", () => {
  it("POSTs {op,input} as JSON and returns the parsed check result", async () => {
    const want: CheckResult = {
      ok: true,
      diagnostics: [],
      pageCount: 2,
      durationMs: 5,
    };
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      jsonResponse(want),
    );
    const client = new RemoteCompilerClient({
      url: URL,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const got = await client.check("= Hi");
    expect(got).toEqual(want);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe(URL);
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string) as CompileServiceRequest;
    expect(body).toEqual({ op: "check", input: "= Hi" });
  });

  it("sends a ProjectInput unchanged through the wire", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      jsonResponse({ ok: true, diagnostics: [], pageCount: 1, durationMs: 1 }),
    );
    const client = new RemoteCompilerClient({
      url: URL,
      fetch: fetchMock as unknown as typeof fetch,
    });
    const input = {
      kind: "project" as const,
      main: "/main.typ",
      files: [{ path: "/main.typ", text: "x" }],
    };
    await client.check(input);
    const body = JSON.parse(
      fetchMock.mock.calls[0]![1].body as string,
    ) as CompileServiceRequest;
    expect(body).toEqual({ op: "check", input });
  });

  it("decodes the base64 PDF from an export result", async () => {
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]); // "%PDF-" + bytes
    const wire: ExportResultWire = {
      ok: true,
      diagnostics: [],
      pdfBase64: bytesToBase64(pdfBytes),
    };
    const client = new RemoteCompilerClient({
      url: URL,
      fetch: (async () => jsonResponse(wire)) as unknown as typeof fetch,
    });
    const res = await client.export("doc");
    expect(res.ok).toBe(true);
    expect(res.pdf).toEqual(pdfBytes);
  });

  it("returns a null pdf when export failed", async () => {
    const wire: ExportResultWire = {
      ok: false,
      diagnostics: [],
      pdfBase64: null,
    };
    const client = new RemoteCompilerClient({
      url: URL,
      fetch: (async () => jsonResponse(wire)) as unknown as typeof fetch,
    });
    const res = await client.export("bad");
    expect(res.ok).toBe(false);
    expect(res.pdf).toBeNull();
  });

  it("explains each kind of failure in its own words", async () => {
    const answers: [() => Promise<Response>, RegExp][] = [
      [async () => jsonResponse({ error: "request too large" }, 413), /too large/],
      [
        async () =>
          new Response("{}", { status: 503, headers: { "Retry-After": "1" } }),
        /is busy/,
      ],
      [
        async () =>
          jsonResponse({ error: "compile unavailable", code: "timeout" }, 503),
        /took too long/,
      ],
      [
        async () =>
          jsonResponse({ error: "compile unavailable", code: "fault" }, 503),
        /had a fault/,
      ],
      // An older server, or a gateway in front of it, sends no code.
      [async () => new Response("<html>", { status: 503 }), /had a fault/],
      [async () => jsonResponse({ error: "boom" }, 500), /could not process/],
      [() => Promise.reject(new TypeError("Failed to fetch")), /could not be reached/],
    ];
    for (const [answer, expected] of answers) {
      const client = new RemoteCompilerClient({
        url: URL,
        fetch: answer as unknown as typeof fetch,
        maxBusyRetries: 0,
      });
      const error = await client.check("x").catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(expected);
      expect((error as Error).message).not.toMatch(/\d{3}|fetch/);
    }
  });

  it("cancel() aborts the in-flight request with CompileCancelledError", async () => {
    // A fetch that only settles when its abort signal fires.
    const abortableFetch = (
      _url: string,
      init?: RequestInit,
    ): Promise<Response> =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal) {
          signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }
      });
    const client = new RemoteCompilerClient({
      url: URL,
      fetch: abortableFetch as unknown as typeof fetch,
      timeoutMs: 0,
    });
    const pending = client.check("x");
    client.cancel();
    await expect(pending).rejects.toBeInstanceOf(CompileCancelledError);
  });

  it("rejects with CompileTimeoutError when the request exceeds the timeout", async () => {
    const neverFetch = (_url: string, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    const client = new RemoteCompilerClient({
      url: URL,
      fetch: neverFetch as unknown as typeof fetch,
      timeoutMs: 10,
    });
    await expect(client.check("x")).rejects.toBeInstanceOf(CompileTimeoutError);
  });
});

describe("capacity backoff", () => {
  it("retries explicit capacity responses without requiring a new edit", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const client = new RemoteCompilerClient({
        url: URL,
        fetch: (async () =>
          ++calls === 1
            ? new Response('{"error":"server busy"}', {
                status: 503,
                headers: { "Retry-After": "1" },
              })
            : jsonResponse({
                ok: true,
                diagnostics: [],
                pages: [],
                durationMs: 0,
              })) as typeof fetch,
      });
      const pending = client.render("latest");
      await vi.advanceTimersByTimeAsync(1201);
      await expect(pending).resolves.toMatchObject({ ok: true });
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("cancels the backoff and never sends an obsolete retry", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const client = new RemoteCompilerClient({
        url: URL,
        fetch: (async () => {
          calls++;
          return new Response(null, {
            status: 503,
            headers: { "Retry-After": "1" },
          });
        }) as typeof fetch,
      });
      const pending = client.render("obsolete").catch((e) => e);
      await vi.advanceTimersByTimeAsync(1);
      client.cancel();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toBeInstanceOf(CompileCancelledError);
      expect(calls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("reports capacity waiting state until the retried operation settles", async () => {
  vi.useFakeTimers();
  try {
    let calls = 0;
    const states: Array<{ attempt: number; delayMs: number } | null> = [];
    const client = new RemoteCompilerClient({
      url: URL,
      fetch: (async () =>
        ++calls === 1
          ? new Response(null, { status: 503, headers: { "Retry-After": "1" } })
          : jsonResponse({
              ok: true,
              pages: [],
              diagnostics: [],
              durationMs: 0,
            })) as typeof fetch,
    });
    const result = client.render("current", {
      onBusyChange: (state) => states.push(state),
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(states[0]).toMatchObject({ attempt: 1 });
    expect(states[0]!.delayMs).toBeGreaterThanOrEqual(1000);
    await vi.advanceTimersByTimeAsync(1200);
    await result;
    expect(states.at(-1)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
