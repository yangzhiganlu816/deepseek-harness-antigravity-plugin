#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BRIDGE_JS="${SCRIPT_DIR}/dsh-bridge.mjs"

resolve_node() {
  if [[ -n "${DSH_NODE_BIN:-}" && -x "${DSH_NODE_BIN}" ]]; then
    echo "${DSH_NODE_BIN}"
    return 0
  fi
  for candidate in node agy-node; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      command -v "${candidate}"
      return 0
    fi
  done
  for path_candidate in \
    "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/dependencies/node/bin/node" \
    "${HOME}/Applications/DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/dependencies/node/bin/node" \
    "/opt/DeepSeek Harness/resources/runtime/primary-runtime/dependencies/node/bin/node"; do
    if [[ -x "${path_candidate}" ]]; then
      echo "${path_candidate}"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(resolve_node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo '{"ok":false,"error":"Could not locate node, agy-node, or DeepSeek Harness bundled node binary."}' >&2
  exit 1
fi

exec "${NODE_BIN}" "${BRIDGE_JS}" "$@"
