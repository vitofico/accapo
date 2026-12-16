import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderConfig } from "@galley/shared";
import { MAX_UPLOAD_FILE_BYTES } from "./binary-upload.js";
import { directImageProvider, generateDirectImage } from "./direct-image.js";

const config: ProviderConfig = {
  kind: "openai-compatible",
  label: "Custom",
  baseUrl: "https://provider.test/api/v1/?version=1#fragment",
  model: "text-model",
  imageModel: " image-model ",
  isLocal: false,
  responsesApi: true,
  transport: { mode: "direct", apiKey: "test-key" },
};
const provider = directImageProvider(config)!;
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

afterEach(() => vi.unstubAllGlobals());

describe("direct image generation", () => {
  it("requires a separately configured image model on an OpenAI-compatible direct connection", () => {
    expect(directImageProvider({ ...config, imageModel: " " })).toBeNull();
    expect(directImageProvider({ ...config, kind: "anthropic" })).toBeNull();
    expect(
      directImageProvider({
        ...config,
        transport: {
          mode: "proxy",
          proxyUrl: "https://proxy.test",
          upstreamId: "openai",
        },
      }),
    ).toBeNull();
    expect(provider.model).toBe("image-model");
  });

  it("sends the prompt and bearer key only to the configured endpoint and creates a raster file", async () => {
    const fetch = vi
      .fn<(url: URL, init: RequestInit) => Promise<Response>>()
      .mockResolvedValue(
        Response.json({
          data: [{ b64_json: png, url: "https://elsewhere.test/ignored" }],
        }),
      );
    vi.stubGlobal("fetch", fetch);

    const file = await generateDirectImage(
      provider,
      "One square",
      new AbortController().signal,
    );
    expect(file.name).toBe("generated-image.png");
    expect(file.type).toBe("image/png");
    expect(Buffer.from(await file.arrayBuffer()).toString("base64")).toBe(png);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url.href).toBe(
      "https://provider.test/api/v1/images/generations?version=1",
    );
    expect(init).toMatchObject({
      method: "POST",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: {
        authorization: "Bearer test-key",
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "image-model", prompt: "One square" }),
    });
  });

  it.each(["dall-e-2", "dall-e-3"])(
    "requests embedded results explicitly for %s",
    async (model) => {
      const fetch = vi
        .fn<(url: URL, init: RequestInit) => Promise<Response>>()
        .mockResolvedValue(Response.json({ data: [{ b64_json: png }] }));
      vi.stubGlobal("fetch", fetch);
      await generateDirectImage(
        { ...provider, model },
        "One square",
        new AbortController().signal,
      );
      const [, init] = fetch.mock.calls[0]!;
      expect(init.body).toBe(
        JSON.stringify({
          model,
          prompt: "One square",
          response_format: "b64_json",
        }),
      );
    },
  );

  it.each([
    { url: "https://elsewhere.test/image.png" },
    { b64_json: btoa("<svg xmlns='http://www.w3.org/2000/svg'/>") },
    { b64_json: "bad padding ===" },
  ])(
    "rejects an unsupported image response %# without further requests",
    async (image) => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ data: [image] }));
      vi.stubGlobal("fetch", fetch);
      await expect(
        generateDirectImage(
          provider,
          "One square",
          new AbortController().signal,
        ),
      ).rejects.toThrow("did not return a usable");
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("cancels the response stream when it exceeds the size limit", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_UPLOAD_FILE_BYTES * 2));
      },
      cancel,
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    await expect(
      generateDirectImage(provider, "One square", new AbortController().signal),
    ).rejects.toThrow("did not return a usable");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(["file:///tmp/api", "https://user:password@provider.test/v1"])(
    "rejects an invalid provider endpoint before requesting bytes",
    async (baseUrl) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(
        generateDirectImage(
          { ...provider, baseUrl },
          "One square",
          new AbortController().signal,
        ),
      ).rejects.toThrow("base URL");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
