# Self-host Accapo with Svincolo

Svincolo is an optional internal service. The default Accapo deployment still
works without it. Only the web server needs a caller token. Signed-in users can
choose managed models without entering their own keys. See [providers](providers.md)
for data handling and [model choices](managed-model-choices.md) for the UI.

## Before you start

- Register an OIDC client with the callback `https://docs.example.org/auth/callback`.
  Replace the example origin throughout. Serve Accapo over HTTPS and forward
  WebSocket upgrades as described in [self-hosting](self-host.md).
- Provide Ollama with `qwen3:8b` and `nomic-embed-text` installed. The shared
  [router config](../deploy/k8s/components/svincolo/svincolo.toml) exposes
  `writer` for chat and `search` for local embeddings. Edit the upstream URL and
  model names there to suit your installation. Keep the upstream private.
  Router health and model discovery do not test inference.
- Generate a unique token outside the checkout. Compose bind-mounts the file
  for two different container users. Keep its parent directory private even
  though both users must be able to read the file.

```sh
install -d -m 700 "$HOME/.config/accapo"
export ACCAPO_CALLER_FILE="$HOME/.config/accapo/svincolo.key"
(umask 077; set -C; openssl rand -hex 32 > "$ACCAPO_CALLER_FILE") && chmod 0444 "$ACCAPO_CALLER_FILE"
```

Reuse the existing file on subsequent starts. Keep credentials out of build
contexts, Git, ConfigMaps and public URLs.

## Docker Compose

The router reaches Ollama at the Docker host gateway on port 11434. A listener
bound only to host loopback may be unreachable. Alternatively use a private
network service and remove the `ollama` host mapping from the override.

```sh
export GALLEY_PUBLIC_BASE_URL=https://docs.example.org
export GALLEY_OIDC_ISSUER=https://id.example.org/realms/docs
export GALLEY_OIDC_CLIENT_ID=accapo
# Supply GALLEY_OIDC_CLIENT_SECRET from your environment for a confidential client.
docker compose -f docker-compose.yml -f docker-compose.svincolo.yml up -d --build
```

Use both files for subsequent Compose commands. Reverse proxy web on
127.0.0.1:8080 and sync on 127.0.0.1:1234. Leave Svincolo unpublished.
Web and sync share persistent project and session volumes. Back these up
before upgrades. To test a locally built runtime image in an isolated project,
run `scripts/check-svincolo IMAGE`. It uses disposable credentials and no model calls.

## Kubernetes

Follow the [deployment guide](../deploy/k8s/README.md) for TLS, ingress,
RWX storage and a verified Accapo image digest. Set the ingress hostname in
`deploy/k8s/base/20-web.yaml` and both origins in
`deploy/k8s/components/auth/kustomization.yaml`. The overlay expects an
`ollama` Service in namespace `galley` with pods labelled
`app.kubernetes.io/name=ollama`. Allow those pods to receive TCP 11434 from
Svincolo if ingress is restricted. Adjust network policies with any route changes.

Create the namespace if needed. Set OIDC_ENV_FILE to a private env file with
GALLEY_OIDC_ISSUER, GALLEY_OIDC_CLIENT_ID and GALLEY_OIDC_CLIENT_SECRET.
The overlay omits the example OIDC Secret. For a fresh install:

```sh
kubectl -n galley create secret generic galley-oidc --from-env-file="$OIDC_ENV_FILE"
kubectl -n galley create secret generic svincolo-caller --from-file=token="$ACCAPO_CALLER_FILE"
scripts/render-deployment deploy/k8s/overlays/auth-svincolo "${ACCAPO_IMAGE:?Set the digest-pinned Accapo image}" > rendered.yaml
kubectl apply -f rendered.yaml
```

Sign in and check the managed model picker. Test chat and semantic search on
non-sensitive sample text. Image generation needs a separate image-capable
upstream and route with `surfaces = { images = "raw" }` granted to the caller.
The sample is local-only. Review data handling, upstream credentials, locality
and egress before enabling remote routes. Restart the router and web together
after rotating the shared token.

## Existing router

Use an OIDC-enabled Accapo deployment and skip the bundled router. Configure
web with `GALLEY_SVINCOLO_URL` (the internal router origin without /v1) and
either `GALLEY_SVINCOLO_TOKEN_FILE` or `GALLEY_SVINCOLO_TOKEN`. Allow web to
reach the router and grant the caller only the routes you want to share.
For a second login origin, set `GALLEY_ALTERNATE_PUBLIC_BASE_URL` to that exact
HTTPS origin, register its /auth/callback and update allowed sync origins.
