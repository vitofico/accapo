import { afterEach, describe, it, expect, vi } from "vitest";
import { downloadBytes, fileStem, toPlainArrayBuffer } from "./download.js";

describe("toPlainArrayBuffer", () => {
  it("copies the bytes into a fresh plain ArrayBuffer", () => {
    const src = new Uint8Array([1, 2, 3, 250]);
    const buf = toPlainArrayBuffer(src);
    expect(buf).toBeInstanceOf(ArrayBuffer);
    expect(buf.byteLength).toBe(4);
    expect([...new Uint8Array(buf)]).toEqual([1, 2, 3, 250]);
  });

  it("is a COPY — mutating the source afterwards does not change the buffer", () => {
    const src = new Uint8Array([9, 9]);
    const buf = toPlainArrayBuffer(src);
    src[0] = 0;
    expect([...new Uint8Array(buf)]).toEqual([9, 9]);
  });

  it("respects a subarray's offset/length view", () => {
    const backing = new Uint8Array([1, 2, 3, 4, 5]);
    const view = backing.subarray(1, 4);
    expect([...new Uint8Array(toPlainArrayBuffer(view))]).toEqual([2, 3, 4]);
  });
});

describe("fileStem", () => {
  it.each([
    ["Thesis: draft", "Thesis-draft"],
    ["Città/È №2", "Città-È-2"],
    ["../..", "document"],
    ["???", "document"],
    [undefined, "document"],
  ])("%s → %s", (name, stem) => {
    expect(fileStem(name)).toBe(stem);
  });
});

describe("downloadBytes", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps the link alive while the browser saves a large file", () => {
    vi.useFakeTimers();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:large");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const link = { click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link, body: { appendChild() {} } });
    downloadBytes(new Uint8Array(1), "backup.tar");
    expect(link.click).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(30_000);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:large");
  });
});
