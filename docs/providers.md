# Providers (Bring-Your-Own-Model)

> Supported provider types, the capability model, the security/privacy posture of
> client-side keys, and CORS caveats.

## Goal

Run the agent against **any** suitable model endpoint — cloud or local — with
model choice as **config, not code**. Adding a provider should mean filling in a
`ProviderConfig`, not editing the loop.

## The abstraction

```
@galley/agent
  └─ LanguageModelClient          ◄─ the only model interface the loop knows
        └─ (default impl) wraps the Vercel AI SDK
              └─ openai-compatible | anthropic | ollama transports
```

- The **Vercel AI SDK** is the default engine (streaming + tool-calling across
  providers behind one API). It lives **behind** `LanguageModelClient` so the
  loop never imports `ai` directly — providers stay swappable and the loop stays
  testable with a fake client. (ADR:
  [`decisions/ADR-0002-ai-sdk-adapter.md`](decisions/ADR-0002-ai-sdk-adapter.md).)
- **Instantiate providers explicitly** (OpenAI-compatible / Anthropic / Ollama
  with an explicit `baseUrl`). Do **not** route a bare model string through a
  hosted gateway — that would contradict the BYO / local-first positioning.

## Provider kinds

| `kind`              | Transport                   | Notes                                                                                |
| ------------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| `openai-compatible` | OpenAI Chat Completions API | Covers OpenAI itself and the many compatible servers; `baseUrl` is user-set.         |
| `anthropic`         | Anthropic Messages API      | Native tool-calling + streaming.                                                     |
| `ollama`            | OpenAI-compatible transport | May be device-local, LAN, remote, or proxied; the endpoint determines the first hop. |

`ProviderConfig` (`@galley/shared/provider.ts`): `{ kind, label, baseUrl, model,
isLocal, transport }`. The API key is not top-level — it lives in the `direct`
branch of `transport` (see the transports section below). `isLocal` is a legacy
hint, not evidence of locality. The settings form derives it from a direct
loopback endpoint; privacy disclosures independently classify the actual URL.

## Settings defaults and model selection

In **Set up a custom provider**, pick a provider and enter its base URL and API
key when required. **Connect and load models** asks the configured endpoint
for its catalog. Once connected, choose a **Text model** for the document agent.
**Test text model** checks whether the selected model accepts the agent's
tool-enabled request. **Enter text model ID manually** also works for servers
with an incomplete catalog or a known model ID.

An OpenAI-compatible connection uses the API advertised for the text model when
the catalog specifies one. OpenAI's own GPT-6 models use the Responses API
automatically. For a server or proxy that requires Responses and provides no
capability metadata, select **Use the Responses API** under **Advanced
connection settings**.

While the form is open, each provider remembers its own custom URL, models,
upstream ID, label and direct API key. Switching providers preserves the chosen
transport and shared proxy URL, but never copies a key to a different provider.
Only **Use this provider** persists the selected configuration; other drafts
are discarded when the form closes. Existing saved configurations are loaded
unchanged. Proxy URLs are deployment-specific and must be entered once; the
app does not guess private cluster routes.

The editor’s Model indicator and settings summary display the actual selected
model rather than the provider label; standard Claude IDs have readable names
(for example, `claude-haiku-5-5` → “Claude Haiku 5.5”). Session model changes also
update the indicator.

Direct discovery sends only a catalog request, with a ten-second timeout. The
proxy uses a manually entered text model ID because it has no catalog endpoint.
Changing connection settings clears old discovery and test results. Discovery
and model tests from previous settings cannot overwrite the current results.

## Managed models on a signed-in deployment

In **Settings → AI provider**, Accapo connects to the configured model service
and loads the caller's live catalog. Choose a **Text model** and click
**Use this text model**. Accapo checks that the text model accepts a tool-enabled
request before saving it. Choose a **Default image model** separately for
**Insert → Generate image**. Settings shows only text and image generation routes.
**Refresh models** checks the live catalog again, and the agent's model menu
lists text models for session changes.
For a custom connection, use **Set up a custom provider**. Enter a proxy URL
under **Advanced connection settings** if an administrator supplied one.

Configure the existing Svincolo service on the OIDC-enabled Accapo web server.
Use its base URL and provide the caller token through the deployment's secret
store. Set `GALLEY_SVINCOLO_URL` to an HTTP(S) origin without a path and
`GALLEY_SVINCOLO_TOKEN` to an application token restricted to the intended routes.
See [self-hosted AI](svincolo.md) for Compose and Kubernetes examples.
Allow traffic from the Accapo web pods to the Svincolo service on its HTTP port.

Accapo's web server reads both the OpenAI and Anthropic catalogs directly from
Svincolo. Both discovery and inference require an Accapo session. Inference also
requires the same origin and a matching model and API from discovery. Svincolo
can reject a stale route revision before model invocation. The Svincolo URL and
caller token stay server-side. Document context travels through Svincolo when
the user runs the agent.

## Generate an image

In a project, open **Insert → Generate image**, describe the image, and click
**Generate image**. On a managed Svincolo connection with multiple image
models, the panel starts with your default and lets you switch for the current
project session. When one model is available, the panel shows its name. A
custom direct connection uses the image model saved in AI provider settings.

Review the preview and enter alt text for readers who cannot see the image.
Add a caption if you want text displayed with the figure. **Insert image**
adds the image to the project's Files and places it in the document.

Image generation is available through managed Svincolo and through a custom
direct OpenAI-compatible connection that lists image generation models and
returns embedded PNG, JPEG, or WebP data. The custom provider settings show the
only available image model or let you choose one when there are several. The
image panel shows where the prompt will be sent. Image generation uses its own
model, separate from the document agent’s text model.

## Search project text by meaning

On the **Projects** page, choose **Passages** beside **Search projects**.
In **Search by meaning**, select **Enable passage search** the first time.
Describe the passage and use **Choose projects** to review the scope before
selecting **Search**. Accapo starts with this feature off. Enabling it alone sends
no project text. An explicit search sends the query and eligible locally saved
text to the server running Svincolo's local embedding model, then ranks passages
in the browser. Results open the matching project and file.

Search covers saved Typst, Markdown, and plain text in projects you created or
edited on this browser under the current account. It respects the Projects
page's tag and archive filters. Device-only projects stay private, and projects
without a browser copy are skipped. Title and tag search remains available.
The opt-in is remembered for your account in this browser. Accapo keeps the
query, passages, and vectors in memory and clears the search cache when you
turn the feature off.

## Destination disclosure

Settings and the in-browser agent’s Send area show the configured transport’s
first destination, using only its host and port. URL credentials, paths, query
strings, fragments, provider labels and keys never appear in that disclosure.
`direct` uses `baseUrl`; `proxy` uses `proxyUrl`, regardless of provider kind or
`isLocal`. Switching the session model keeps that transport destination.

Exact `localhost`, IPv4 loopback and IPv6 loopback are labeled device-local
endpoints. Private IPv4, link-local IPv4, and unique/link-local IPv6 addresses
are labeled LAN endpoints. Other hosts are described as remote endpoints;
there is no DNS lookup or inference that a hostname is on this device.
Malformed or unsupported URLs show an unidentified-destination warning.
Even a loopback endpoint may forward context to another service, so the UI
never promises that a local-looking model keeps all data on the device.

A proxy’s upstream URL is controlled by the proxy. The browser does not know
its final destination or operator and makes no ownership or cloud-exclusion
claim. Hosted runs use a separate same-origin execution service, disclosed
next to their start action and confirmation; browser provider settings do not
identify that service’s model upstream.

## Capability gating (don't assume — probe)

BYO-model is **capability-gated, not just config-gated.** Endpoints differ in:

- streaming support,
- tool-calling support (and dialect),
- auth scheme / required headers,
- strict-JSON / schema behavior,
- CORS policy from a browser.

So before first use, **probe** the endpoint and surface the result via a **"Test
connection" button** (load-bearing for trust and debuggability):

```
probe() → ProviderCapabilities {
  reachable, supportsStreaming, supportsToolCalls, supportsImageInput, error?
}
```

The honest promise is _"any configured endpoint that supports the required
capabilities (streaming + tool calls)."_ If an endpoint lacks tool-calling, the
agent loop can't run against it — say so clearly rather than failing cryptically
mid-run.

## Two transports: `direct` and `proxy`

`ProviderConfig.transport` is a discriminated union (`@galley/shared/provider.ts`):

| Mode     | Path                                 | Key location                 | Use for                                                                                                       |
| -------- | ------------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `direct` | browser → provider                   | client-side (`localStorage`) | local models (Ollama), and cloud endpoints that allow browser origins and where the user accepts key exposure |
| `proxy`  | browser → `@galley/proxy` → provider | **server-side** (proxy env)  | cloud keys you don't want in the browser, and CORS-blocked endpoints                                          |

The proxy is **thin, stateless, optional, and self-hostable** (ADR-0004). See
[`@galley/proxy`](../apps/proxy) and
[`architecture.md`](architecture.md#model-transport-direct-vs-proxy).

## CORS (the browser caveat)

Direct browser calls are **endpoint-dependent**: the majors mostly allow them
(often behind an explicit opt-in), but many OpenAI-compatible/self-hosted
endpoints do not.

- **Local endpoints (Ollama)** are the smoothest `direct` path and align with
  local-first; Ollama can be configured to allow the origin.
- **CORS-blocked cloud endpoints** → use `proxy` mode. The proxy sets a CORS
  allowlist (`ALLOWED_ORIGINS`) for the app origin, so the browser call succeeds.
- `probe()` must return a **clear CORS-specific error** in `direct` mode so the UI
  can suggest switching that provider to `proxy` mode.

## Local testing with Ollama (dev workflow)

When developing or exercising anything on the agent/model path, the smoothest
test target is **Ollama running locally on the dev machine** — no cloud key, no
proxy, and it doubles as the canonical `isLocal` / `direct` path. Pick any
pulled model that supports tool calls.

```bash
# Start the server (skip if already running); pull the chosen model once.
ollama serve &
ollama pull gpt-oss:120b-cloud
```

Configure a `direct` Ollama provider in the app:

| Field     | Value                                                               |
| --------- | ------------------------------------------------------------------- |
| `kind`    | `ollama`                                                            |
| `baseUrl` | `http://localhost:11434/v1` (OpenAI-compatible endpoint)            |
| `model`   | `gpt-oss:120b-cloud` (or any pulled model that supports tool calls) |
| `isLocal` | `true`                                                              |

Two caveats that bite in the browser:

- **CORS.** A `direct` call from the web origin needs Ollama to allow it — start
  it with `OLLAMA_ORIGINS=http://localhost:5173` (or `*` for throwaway local
  testing). `probe()` returns a CORS-specific error if this is missing.
- **Tool calls.** The agent loop requires tool-calling — pick a model that
  supports it, or `probe()`'s `supportsToolCalls` will come back false and the
  loop can't run.

> **Ollama transport: `direct` for a local machine, `proxy` for a server/cluster.**
> Pick the transport that matches where Ollama runs:
>
> - **`direct` (default, local-first).** Ollama on the **same machine** as the
>   browser: point at `http://localhost:11434/v1` and set `OLLAMA_ORIGINS` on the
>   Ollama server for CORS. The first hop is device-local; Ollama may still
>   forward to a remote model, depending on its configuration. This is the
>   zero-config path and stays the default when you select `ollama`.
> - **`proxy` (self-hosted / in-cluster).** Ollama on a **server or cluster**,
>   reached by a **deployed** (HTTPS) Galley. A direct browser call would fail on
>   CORS + mixed-content, so route through `@galley/proxy`: add a keyless
>   `UPSTREAM_OLLAMA_URL` upstream (e.g. the cluster-internal
>   `http://ollama.<ns>.svc.cluster.local:11434/v1`) and select it by id. The
>   proxy hop is server-to-server, so there is no CORS/mixed-content problem and
>   the cluster endpoint never needs public exposure.
>
> The settings UI offers both for `ollama` (it is **not** pinned to `direct`).
> The privacy copy identifies the configured first hop. A proxy may send the
> context elsewhere; verify its operator and upstream configuration.

## Security & privacy of keys

### `direct` mode — client-side key

The key is entered by the user and stored **client-side only** (`localStorage`).
Acceptable **only if handled honestly**:

- **Never logged.** Redact the key in every log line, telemetry event, and error
  report. The `AgentEvent` stream must never carry it.
- **Never committed.** `.gitignore` covers `.env*`; keys live in browser storage.
- **Exposed by definition.** A key in the browser is visible to anyone with
  access to that browser/profile. State this in the UI where the key is entered.
- **Scope advice.** Encourage a scoped/limited key.

### `proxy` mode — server-side key

The key lives **only** in the proxy's environment and **never reaches the
browser**. Proxy-side rules (ADR-0004, [`@galley/proxy`](../apps/proxy)):

- **Named upstreams only.** Forward to env-configured upstreams selected by id
  (`x-galley-upstream` header), never a client-supplied URL → no SSRF/open-relay.
- **Never log bodies or keys.** Request/response bodies carry document context;
  the auth header carries the key. Neither is logged or echoed back.
- **Cross-origin Responses requests.** The proxy allows the SDK's
  `Authorization` header for configured origins. It removes the incoming
  header before inserting the server-side provider credential.
- **Stateless.** No DB, no disk, no sessions.
- **Stream through unbuffered**, so the agent loop's streaming is preserved.

Each upstream is a URL, the header that carries the key, and the key itself. The
header defaults to `Authorization`, so an OpenAI-compatible upstream sets the
full `Bearer` value as its key. Anthropic's native Messages API authenticates
with `x-api-key` instead, so a provider of kind `anthropic` in `proxy` mode
needs an upstream like this (the client still sends `anthropic-version`, which
the proxy forwards):

```bash
UPSTREAM_OPENAI_URL=https://api.openai.com/v1
UPSTREAM_OPENAI_KEY=Bearer sk-...

UPSTREAM_ANTHROPIC_URL=https://api.anthropic.com/v1
UPSTREAM_ANTHROPIC_AUTH_HEADER=x-api-key
UPSTREAM_ANTHROPIC_KEY=sk-ant-...
```

## Privacy: local vs remote (tie back to local-first)

The app must reflect, in the UI, where document context goes when the agent runs:

- **Local model** (`isLocal: true`, `direct`) → "Your document stays on your
  machine."
- **Cloud model, `direct`** → "Your document context is sent to `<baseUrl>`."
- **Cloud model, `proxy`** → "Your document context goes to your proxy
  (`<proxyUrl>`), then to the provider." Run the proxy locally/self-hosted to keep
  the first hop yours; the provider still sees the context (inherent to any cloud
  model).

See [`vision.md#what-local-first-means-and-doesnt`](vision.md#what-local-first-means-and-doesnt).
Local-first is fully true only when the model is also local; the UI must not
imply otherwise. The proxy keeps the **key** off the browser — it does not make a
cloud model private.

## Adding a provider later

Because the loop only knows `LanguageModelClient`, a new provider is: a new
transport behind the adapter + an entry in the `ProviderKind` union + UI for its
config fields. No changes to the agent loop. That's the test of whether this
abstraction is doing its job.

## Measured capabilities and model deadlines

Connectivity is separate from demonstrated streaming, tools and vision. Test
connection sends a tiny text request and leaves those capabilities unknown.
Explicit streaming/tool/vision tests send sample requests (and may cost tokens),
report `verified`, `unsupported` or `unknown`, and cache the result in memory by
complete provider configuration. Tool testing requires an actual matching tool
invocation; accepting a tools field is insufficient. Vision is enabled only
after its explicit sample-image test succeeds. No project content enters probes.

Model calls have configurable total and post-token idle deadlines (defaults:
300 seconds total and 60 seconds idle). Connection tests cap total time at 30
seconds. User Stop composes with both. The idle clock starts with the first piece
of output, and every later part of the stream resets it, tool arguments included.
Deadline errors identify total versus idle timeout. The adapter disables SDK retries so potentially billed generation is
never repeated invisibly. A timed-out draft may be reviewed or a new request
started explicitly.

An error inside a stream ends the turn with the provider's message and HTTP
status. A reply that stops at the output limit is marked `truncated` in
`ModelStep`: the loop refuses its last tool call and asks for a smaller one, or
ends the answer with a note. Anthropic models get a limit of 32,000 output tokens,
except Claude 3, which keeps the SDK default.

Provider-reported input/output/total usage is retained in `ModelStep` and emitted
as `usage` events. The UI labels reported accounting separately from text-based
estimates. An optional hard next-turn cap stops before another request after the
usage cap is reached; an already-running request can exceed it. This is a token
budget, not an exact currency invoice.

A turn with tools sent to a provider of kind `anthropic` marks two points for
[prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching):
the end of the rules (which covers the tool list before them) and the end of the last
message. The next turn of the run then reads all of that at about a tenth of the
input price. New text costs a quarter more to keep, for five minutes, so a run that
ends after one turn costs a little more and one with several turns costs less.
Prompts below the model's minimum length are not cached. Requests without tools and
requests to other providers carry no marks. Usage and the cap count cached tokens
like any other.

## Temporary connections

Turn off **Remember on this device** to use an AI provider, GitHub or a Git
remote only in the current tab until reload. A temporary selection shadows
any previous saved value. Reloading restores that earlier selection.
Settings offers a separate action to forget the provider, GitHub connection
and all saved Git remotes. Other open tabs must be reloaded. Project data,
versions, sign-in and collaboration access are separate. A failed storage
write or removal leaves persistence unconfirmed.

Passage search reads the saved CRDT through a read-only document-text projection.
An image, font or PDF pointer does not exclude its manuscript from search. Binary
pointers/bytes, tombstoned text, hidden/internal files and synthesized Git metadata
are never sent as passages. Git push retains its independent text-only restriction
and still refuses projects with live binary assets; search does not relax export
or fetch asset bytes. Missing or corrupt local saved data is reported as an
incomplete search, without creating an empty draft database.
