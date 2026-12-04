#!/usr/bin/env bash
set -euo pipefail

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${1:-${HOME}/.gemini/config/plugins/deepseek-harness}"

echo "Installing DeepSeek Harness plugin for Antigravity..."
echo "  Source: ${SOURCE_DIR}"
echo "  Target: ${TARGET_DIR}"

mkdir -p "${TARGET_DIR}"

for item in plugin.json README.md README.en.md LICENSE mcp_config.json assets scripts skills agents rules; do
  if [[ -e "${SOURCE_DIR}/${item}" ]]; then
    rm -rf "${TARGET_DIR}/${item}"
    cp -R "${SOURCE_DIR}/${item}" "${TARGET_DIR}/${item}"
  fi
done

rm -f "${TARGET_DIR}/README.zh-CN.md"

chmod +x "${TARGET_DIR}/scripts/dsh-bridge.sh" \
         "${TARGET_DIR}/scripts/dsh-bridge.mjs" \
         "${TARGET_DIR}/scripts/dsh-job-worker.mjs" \
         "${TARGET_DIR}/scripts/mcp-server.mjs" || true

if ! command -v node >/dev/null 2>&1 && command -v agy-node >/dev/null 2>&1; then
  sed -i.bak 's/"command": "node"/"command": "agy-node"/' "${TARGET_DIR}/mcp_config.json"
  rm -f "${TARGET_DIR}/mcp_config.json.bak"
  echo "  Configured MCP server runtime -> agy-node"
fi

echo ""
echo "Done! Open Customizations -> Installed in Antigravity or invoke /deepseek-harness in chat."
