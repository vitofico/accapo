#!/usr/bin/env bash
# Offline validation of the Kubernetes deployment set (roadmap #5 slice 6).
#
# Renders the kustomize base + EVERY overlay and schema-validates the output
# WITHOUT a cluster, so the manifests can't silently rot as features grow.
#
#   ./scripts/validate-k8s.sh
#
# Tooling (no API server contact):
#   - Renderer:  `kustomize` if present, else `kubectl kustomize`.
#   - Validator: `kubeconform` (schema-aware). `kubectl apply --dry-run=client` is
#                no substitute: it downloads its schema from the current context.
# Without a renderer the script SKIPS and exits 0. Without kubeconform it still
# renders every target and checks the image pins, and reports the schema check as
# skipped. Any check that runs and fails exits NON-ZERO.
set -euo pipefail

cd "$(dirname "$0")/.."

K8S_DIR="deploy/k8s"

# Every applyable kustomization target (base + overlays). The bare $K8S_DIR is
# the default convenience wrapper; the rest are opt-in overlays.
TARGETS=(
  "$K8S_DIR"
  "$K8S_DIR/base"
  "$K8S_DIR/overlays/compile"
  "$K8S_DIR/overlays/compile-registry"
  "$K8S_DIR/overlays/auth"
  "$K8S_DIR/overlays/auth-svincolo"
  "$K8S_DIR/overlays/auth-compile"
  "$K8S_DIR/overlays/auth-compile-registry"
  "$K8S_DIR/overlays/auth-compile-connector"
)

# --- pick a renderer ---------------------------------------------------------
RENDER=()
if command -v kustomize >/dev/null 2>&1; then
  RENDER=(kustomize build)
elif command -v kubectl >/dev/null 2>&1; then
  RENDER=(kubectl kustomize)
else
  echo "SKIP: neither 'kustomize' nor 'kubectl' is installed; cannot render manifests." >&2
  echo "      Install one to validate (e.g. https://kubectl.docs.kubernetes.io/installation/kustomize/)." >&2
  exit 0
fi

# --- pick a validator --------------------------------------------------------
SCHEMAS=1
if ! command -v kubeconform >/dev/null 2>&1; then
  SCHEMAS=0
  echo "SKIP: 'kubeconform' is not installed; manifest schemas are not checked." >&2
  echo "      Install it (a single static binary): https://github.com/yannh/kubeconform" >&2
fi

echo "==> renderer:  ${RENDER[*]}"
if [[ "$SCHEMAS" == 1 ]]; then echo "==> validator: kubeconform"; fi
echo

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fail=0
declare -a RESULTS=()
for t in "${TARGETS[@]}"; do
  if [[ ! -f "$t/kustomization.yaml" ]]; then
    RESULTS+=("FAIL  $t  (no kustomization.yaml)")
    fail=1
    continue
  fi

  # Render first; a render error is itself a failure.
  if ! rendered="$("${RENDER[@]}" "$t" 2>"$work/render.err")"; then
    RESULTS+=("FAIL  $t  (render error)")
    sed 's/^/        /' "$work/render.err" >&2
    fail=1
    continue
  fi

  pin="registry.example.org/accapo@sha256:$(printf '%064d' 42)"
  router=""
  if [[ "$t" == */auth-svincolo ]]; then
    router=$(awk '$1=="image:" && $2 ~ /^ghcr.io\/vitofico\/svincolo:/ {print $2}' docker-compose.svincolo.yml)
    if [[ ! "$router" =~ @sha256:[a-f0-9]{64}$ ]] || grep -q '^kind: Secret$' <<< "$rendered"; then
      RESULTS+=("FAIL  $t  (expected pinned router and external Secrets)")
      fail=1
      continue
    fi
  fi
  if ! pinned=$(scripts/render-deployment "$t" "$pin") ||
    ! awk -v expected="$pin" -v router="$router" '
      $1=="image:" && router!="" && $2==router {routers++; next}
      $1=="image:" {n++; if($2!=expected) bad=1}
      END{exit(n<3 || bad || routers+0 != (router!="" ? 1 : 0))}' <<< "$pinned"; then
    RESULTS+=("FAIL  $t  (inconsistent image pin)")
    fail=1
    continue
  fi
  if [[ "$t" == */auth-compile-connector ]] &&
    ! awk '/^---/{connector=0} /^  name: galley-connector$/{connector=1} connector && /type: Recreate/{ok=1} END{exit !ok}' <<< "$pinned"; then
    RESULTS+=("FAIL  $t  (connector must use Recreate)")
    fail=1
    continue
  fi
  if [[ "$SCHEMAS" == 0 ]]; then
    RESULTS+=("PASS  $t  (schema check skipped)")
  # -strict: reject unknown fields; -summary keeps output terse. Skip the
  # CRD-less custom kinds we don't ship (none today, but future-proof).
  elif printf '%s\n' "$rendered" | kubeconform -strict -summary -ignore-missing-schemas 2>"$work/val.err"; then
    RESULTS+=("PASS  $t")
  else
    RESULTS+=("FAIL  $t  (validation error)")
    sed 's/^/        /' "$work/val.err" >&2
    fail=1
  fi
done

echo "==> k8s manifest validation summary"
for r in "${RESULTS[@]}"; do
  echo "  $r"
done
echo

if [[ "$fail" -ne 0 ]]; then
  echo "K8S VALIDATION FAILED" >&2
  exit 1
fi
echo "K8S VALIDATION PASSED (${#TARGETS[@]} targets)"
