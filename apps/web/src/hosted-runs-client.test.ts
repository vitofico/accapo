import { describe, expect, it, vi } from "vitest";
import {
  createHostedRunsClient,
  hostedPrompt,
  hostedSelectionSnapshot,
  hostedRunsConfig,
  parseHostedStatus,
} from "./hosted-runs-client.js";

describe("optional hosted execution client", () => {
  it("is absent by default and refuses external, protocol-relative and encoded paths", () => {
    expect(hostedRunsConfig({})).toBeNull();
    for (const apiPath of [
      "https://elsewhere/api/agent-runs",
      "//elsewhere/api/agent-runs",
      "/cloud/%2f/api/agent-runs",
      "/cloud/../api/agent-runs",
      "/cloud/api/agent-runs?next=x",
      "/cloud\\api/agent-runs",
    ]) {
      expect(hostedRunsConfig({ hostedRuns: { apiPath } })).toBeNull();
    }
    expect(
      hostedRunsConfig({
        hostedRuns: {
          apiPath: "/cloud/api/agent-runs",
          accountPath: "/cloud/dashboard",
        },
      }),
    ).toEqual({
      apiPath: "/cloud/api/agent-runs",
      accountPath: "/cloud/dashboard",
    });
  });
  it("captures exact source without truncation and rejects oversized UTF-8 snapshots", () => {
    const file = { path: "/main.typ", text: '= Original\n"quoted" 🌱' };
    const prompt = hostedPrompt("  Revise it  ", file);
    file.text = "later typing";
    expect(JSON.parse(prompt)).toEqual({
      request: "Revise it",
      files: [{ path: "/main.typ", text: '= Original\n"quoted" 🌱' }],
    });
    expect(() =>
      hostedPrompt("x", { path: "/main.typ", text: "🌱".repeat(4000) }),
    ).toThrow(/12 KiB/);
    expect(() => hostedPrompt(" ", file)).toThrow(/request/);
  });
  it("never automatically repeats a failed create and never surfaces raw provider error text", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ error: "unknown", reason: "sk-SECRET" }),
          { status: 500 },
        ),
    );
    const client = createHostedRunsClient(
      { apiPath: "/cloud/api/agent-runs" },
      fetcher,
    );
    await expect(
      client.create({
        prompt: "p",
        keyName: "default",
        clientRef: "project",
        draftTarget: { syncUrl: "wss://relay", room: "CAP" },
      }),
    ).rejects.toThrow(/Refresh status/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      method: "POST",
    });
  });
  it("validates status and uses write-only key endpoints without persisting secrets", async () => {
    const status = {
      runs: [],
      access: "enabled",
      keyConfigured: true,
      documentRuns: true,
    };
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(status)),
    );
    const client = createHostedRunsClient(
      { apiPath: "/cloud/api/agent-runs" },
      fetcher,
    );
    expect(await client.status("default")).toEqual(status);
    await client.saveKey("default", "test-only");
    await client.removeKey("default");
    expect(fetcher.mock.calls.map((call) => call[0])).toEqual([
      "/cloud/api/agent-runs?keyName=default",
      "/cloud/api/model-keys/default",
      "/cloud/api/model-keys/default",
    ]);
    expect(fetcher.mock.calls[2]?.[1]).toMatchObject({ method: "DELETE" });
    expect(() =>
      parseHostedStatus({
        ...status,
        runs: [{ id: "<bad>", state: "running" }],
      }),
    ).toThrow(/invalid run/);
  });
});


describe("hosted selection snapshots for long chapters", () => {
  it("captures a bounded exact excerpt with immutable original offsets, without truncating the selection", () => {
    const chapter = "a".repeat(25_000) + "Revise this passage." + "z".repeat(25_000);
    const snapshot = hostedSelectionSnapshot("/chapter.typ", chapter, 25_000, 25_020)!;
    const payload = JSON.parse(hostedPrompt("Improve this passage", snapshot));
    expect(payload.files[0].text).toBe(chapter.slice(24_488, 25_532));
    expect(payload.scope).toMatchObject({ kind: "selection", from: 25_000, to: 25_020, totalChars: chapter.length });
    expect(payload.files[0].text).toContain("Revise this passage.");
    expect(new TextEncoder().encode(JSON.stringify(payload)).length).toBeLessThan(12 * 1024);
    expect(hostedSelectionSnapshot("/chapter.typ", chapter, 4, 4)).toBeNull();
  });
  it("refuses an oversized selected passage and never splits a surrogate pair", () => {
    expect(hostedSelectionSnapshot("/chapter.typ", "a🌱b", 2, 3)).toBeNull();
    const selection = hostedSelectionSnapshot("/chapter.typ", "x".repeat(50_000), 0, 20_000)!;
    expect(() => hostedPrompt("Revise", selection)).toThrow(/nothing was sent/);
    expect(selection.text.length).toBe(20_512);
  });
});
