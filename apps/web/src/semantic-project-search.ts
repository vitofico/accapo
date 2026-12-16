import { chunkDocument, cosineSimilarity } from "@galley/agent";
import type { Project, VersionedFile } from "@galley/shared";
import { isSearchDeviceOnly } from "./server-copy.js";

const PREFERENCE_PREFIX = "galley.semanticSearch.v1.";
const EMBEDDINGS_URL = "/auth/managed-models/embeddings";
export const MAX_SEMANTIC_QUERY_CHARS = 4_000;
const BATCH_SIZE = 16;
const PASSAGE_CHARS = 1_200;
const MAX_CACHED_PASSAGES = 256;
const MAX_MATCHES = 8;

export function semanticSearchEnabled(
  userId: string,
  fallback = false,
): boolean {
  try {
    return localStorage.getItem(PREFERENCE_PREFIX + userId) === "on";
  } catch {
    return fallback;
  }
}

export function saveSemanticSearchPreference(
  userId: string,
  enabled: boolean,
): void {
  try {
    if (enabled) localStorage.setItem(PREFERENCE_PREFIX + userId, "on");
    else localStorage.removeItem(PREFERENCE_PREFIX + userId);
  } catch {
    // The preference still applies for the life of this panel.
  }
}

export interface SemanticPassage {
  projectId: string;
  projectName: string;
  path: string;
  offset: number;
  text: string;
}

export interface SemanticSearchResult {
  passages: SemanticPassage[];
  searchedProjects: number;
  incomplete: boolean;
}

interface EmbeddingBatch {
  model: string;
  revision: string | null;
  embeddings: number[][];
}

type ReadFiles = (
  projectId: string,
) => Promise<readonly VersionedFile[] | null>;

async function readFiles(projectId: string): Promise<VersionedFile[] | null> {
  const { readSavedProjectText } = await import("./saved-project-text.js");
  return readSavedProjectText(projectId);
}

function isDocument(path: string): boolean {
  return (
    !path.split("/").some((part) => part.startsWith(".")) &&
    /\.(?:typ|md|txt)$/i.test(path)
  );
}

function* documentPassages(
  project: Project,
  file: VersionedFile,
): Generator<SemanticPassage> {
  const chunks = chunkDocument(file.text, { maxChars: PASSAGE_CHARS });
  for (const chunk of chunks) {
    // The chunker can keep a long paragraph intact. Bound the text sent.
    for (let from = 0; from < chunk.text.length; from += PASSAGE_CHARS) {
      const slice = chunk.text.slice(from, from + PASSAGE_CHARS);
      const text = slice.trim();
      if (!text) continue;
      yield {
        projectId: project.id,
        projectName: project.name,
        path: file.path,
        offset: chunk.start + from + (slice.length - slice.trimStart().length),
        text,
      };
    }
  }
}

export interface SemanticSearchProgress {
  checkedProjects: number;
  totalProjects: number;
  searchedPassages: number;
}

/** Scope can only narrow a fresh ownership and server-preference check. */
export function selectedProjects(
  eligible: readonly Project[],
  selection: ReadonlySet<string>,
): Project[] {
  return eligible.filter(({ id }) => selection.has(id) && !isSearchDeviceOnly(id));
}

/** Estimate from local files only. A later account check may exclude more. */
export async function estimatePassages(
  projects: readonly Project[],
  signal: AbortSignal,
  read: ReadFiles = readFiles,
) {
  let count = 0;
  let incomplete = false;
  for (const project of projects) {
    signal.throwIfAborted();
    if (isSearchDeviceOnly(project.id)) continue;
    const files = await read(project.id);
    signal.throwIfAborted();
    if (!files) incomplete = true;
    for (const file of files ?? []) {
      if (!isDocument(file.path)) continue;
      for (const _passage of documentPassages(project, file)) count++;
    }
  }
  return { count, incomplete };
}

async function embed(
  accountId: string,
  input: string[],
  purpose: "query" | "document",
  signal: AbortSignal,
  request: typeof fetch,
): Promise<EmbeddingBatch> {
  const response = await request(EMBEDDINGS_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-galley-expected-account": accountId,
    },
    body: JSON.stringify({ input, purpose }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
  }).catch((error: unknown) => {
    signal.throwIfAborted();
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("Svincolo took too long to respond. Try again.");
    }
    throw new Error("Could not reach Svincolo’s embedding model. Try again.");
  });
  if (response.status === 401)
    throw new Error("Sign in again to search by meaning.");
  if (response.status === 404 || response.status === 503) {
    throw new Error(
      "Svincolo’s embedding model is unavailable. Try again later.",
    );
  }
  if (response.status === 409) {
    const error = (await response.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    if (error?.code === "account_changed") {
      throw new Error(
        "Your signed-in account changed. Reload Projects and try again.",
      );
    }
    throw new Error(
      "The embedding model changed during the search. Try again.",
    );
  }
  if (!response.ok)
    throw new Error("Could not reach the embedding model. Try again.");
  const data = (await response
    .json()
    .catch(() => null)) as Partial<EmbeddingBatch> | null;
  const vectors = data?.embeddings;
  const dimensions = vectors?.[0]?.length ?? 0;
  if (
    !data ||
    typeof data.model !== "string" ||
    !data.model ||
    (data.revision !== null && typeof data.revision !== "string") ||
    !Array.isArray(vectors) ||
    vectors.length !== input.length ||
    dimensions === 0 ||
    dimensions > 4096 ||
    vectors.some(
      (vector) =>
        !Array.isArray(vector) ||
        vector.length !== dimensions ||
        vector.some(
          (value) => typeof value !== "number" || !Number.isFinite(value),
        ),
    )
  )
    throw new Error("Svincolo returned unusable embeddings. Try again.");
  return { model: data.model, revision: data.revision, embeddings: vectors };
}

/** A bounded in-memory cache per mounted search panel. Never persist vector or text data. */
export function createSemanticProjectSearch(
  accountId: string,
  read: ReadFiles = readFiles,
  request: typeof fetch = (...args) => fetch(...args),
) {
  const cache = new Map<string, number[]>();
  let cacheKey: string | null = null;

  function clear(): void {
    cacheKey = null;
    cache.clear();
  }

  async function search(
    query: string,
    projects: readonly Project[],
    signal: AbortSignal,
    onProgress?: (progress: SemanticSearchProgress) => void,
  ): Promise<SemanticSearchResult> {
    const text = query.trim();
    if (!text || text.length > MAX_SEMANTIC_QUERY_CHARS) {
      throw new Error("Enter a search of up to 4,000 characters.");
    }

    const top: Array<{ passage: SemanticPassage; score: number }> = [];
    const batch: SemanticPassage[] = [];
    let queryBatch: EmbeddingBatch | null = null;
    let uncheckedCache: Set<string> | undefined;
    let searchedProjects = 0;
    let checkedProjects = 0;
    let searchedPassages = 0;
    let incomplete = false;
    const publish = () =>
      onProgress?.({
        checkedProjects,
        totalProjects: projects.length,
        searchedPassages,
      });

    function checkDevicePrivacy() {
      if (batch.some(({ projectId }) => isSearchDeviceOnly(projectId))) {
        clear();
        throw new Error(
          "A project’s device-only setting changed. Try searching again.",
        );
      }
    }

    async function scoreBatch() {
      signal.throwIfAborted();
      checkDevicePrivacy();
      if (!queryBatch) {
        queryBatch = await embed(accountId, [text], "query", signal, request);
        signal.throwIfAborted();
        const key = JSON.stringify([
          queryBatch.model,
          queryBatch.revision,
          queryBatch.embeddings[0]!.length,
        ]);
        if (key !== cacheKey) {
          clear();
          cacheKey = key;
        }
        uncheckedCache = new Set(cache.keys());
      }
      const queryVector = queryBatch.embeddings[0]!;
      const vectors = new Map<string, number[]>();
      const missing = new Set<string>();
      for (const { text: passageText } of batch) {
        const cached = cache.get(passageText);
        if (cached) vectors.set(passageText, cached);
        else missing.add(passageText);
        uncheckedCache?.delete(passageText);
      }
      if (missing.size) {
        const input = [...missing];
        checkDevicePrivacy();
        const embedded = await embed(
          accountId,
          input,
          "document",
          signal,
          request,
        );
        signal.throwIfAborted();
        if (
          embedded.model !== queryBatch.model ||
          embedded.revision !== queryBatch.revision ||
          embedded.embeddings[0]!.length !== queryVector.length
        ) {
          clear();
          throw new Error(
            "The embedding model changed during the search. Try again.",
          );
        }
        for (const [index, passageText] of input.entries()) {
          vectors.set(passageText, embedded.embeddings[index]!);
        }
      }
      for (const passage of batch) {
        const vector = vectors.get(passage.text)!;
        if (queryBatch.revision !== null) {
          cache.delete(passage.text);
          cache.set(passage.text, vector);
          if (cache.size > MAX_CACHED_PASSAGES)
            cache.delete(cache.keys().next().value!);
        }
        const score = cosineSimilarity(queryVector, vector);
        if (top.length < MAX_MATCHES || score > top[top.length - 1]!.score) {
          top.push({ passage, score });
          top.sort((a, b) => b.score - a.score);
          if (top.length > MAX_MATCHES) top.pop();
        }
      }
      searchedPassages += batch.length;
      batch.length = 0;
      publish();
    }

    publish();
    for (const project of projects) {
      signal.throwIfAborted();
      const files = await read(project.id);
      signal.throwIfAborted();
      if (!files) incomplete = true;
      let hasPassages = false;
      for (const file of files ?? []) {
        if (!isDocument(file.path)) continue;
        for (const passage of documentPassages(project, file)) {
          hasPassages = true;
          batch.push(passage);
          if (batch.length === BATCH_SIZE) await scoreBatch();
        }
      }
      if (hasPassages) searchedProjects++;
      checkedProjects++;
      publish();
    }
    if (batch.length) await scoreBatch();
    if (!queryBatch) clear();
    for (const stale of uncheckedCache ?? []) cache.delete(stale);
    return {
      passages: top.map(({ passage }) => passage),
      searchedProjects,
      incomplete,
    };
  }

  return { search, clear };
}
