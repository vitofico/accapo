import type {
  ManagedModel,
  ManagedModelCatalog,
  ProviderConfig,
} from "@galley/shared";
import { modelDisplayName } from "./model-display-name.js";

const CATALOG_PATH = "/auth/managed-models";

function catalogUrl(): string {
  return `${window.location.origin}${CATALOG_PATH}`;
}

export function isManagedProvider(config: ProviderConfig | null): boolean {
  return (
    config?.transport.mode === "proxy" &&
    config.transport.proxyUrl === catalogUrl()
  );
}

export function managedModelLabel(model: ManagedModel): string {
  const upstream = modelDisplayName(model.upstreamModel).replace(
    /^gpt-([\d.]+)-([a-z]+)$/,
    (_id, version: string, family: string) =>
      `GPT-${version} ${family[0]!.toUpperCase()}${family.slice(1)}`,
  );
  if (model.upstreamModel === model.id) return upstream;
  const alias = /^(low|medium|high)$/.test(model.id)
    ? `${model.id[0]!.toUpperCase()}${model.id.slice(1)}`
    : model.id;
  return `${alias} · ${upstream}`;
}

export async function loadManagedCatalog(
  signal?: AbortSignal,
): Promise<ManagedModelCatalog> {
  const deadline = AbortSignal.timeout(10_000);
  const response = await fetch(CATALOG_PATH, {
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (response.status === 401) throw new Error("Sign in again to load models.");
  if (!response.ok) throw new Error("Model catalog unavailable");
  const catalog: ManagedModelCatalog = await response.json();
  if (!Array.isArray(catalog?.models)) throw new Error("Invalid model catalog");
  return catalog;
}

export function managedProviderConfig(
  model: ManagedModel,
): ProviderConfig | null {
  if (!model.api) return null;
  const proxyUrl = catalogUrl();
  return {
    kind: model.api === "messages" ? "anthropic" : "openai-compatible",
    label: managedModelLabel(model),
    baseUrl: proxyUrl,
    model: model.id,
    isLocal: false,
    transport: { mode: "proxy", proxyUrl, upstreamId: "managed-model" },
    ...(model.api === "responses" ? { responsesApi: true } : {}),
  };
}

export async function generateManagedImage(
  model: string,
  prompt: string,
  signal: AbortSignal,
): Promise<File> {
  const response = await fetch(`${CATALOG_PATH}/images`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, prompt }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(315_000)]),
  });
  if (response.status === 401)
    throw new Error("Sign in again to generate an image.");
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(
      typeof result?.error === "string"
        ? result.error
        : "Could not generate an image. Try again.",
    );
  }
  const image = await response.blob();
  const extension = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
  }[image.type];
  if (!extension || image.size === 0)
    throw new Error("Svincolo did not return a usable image.");
  return new File([image], `generated-image.${extension}`, {
    type: image.type,
  });
}
