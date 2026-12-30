#!/usr/bin/env bash
# 启动入口：以插件方式加载 deepseek-speedup，并默认使用 low 推理强度（--effort low）。
# 用法：
#   scripts/launch.sh [claude 参数...]
#   scripts/launch.sh --no-mcp            # 额外剥离所有 MCP 工具，只保留内置工具
#   scripts/launch.sh --effort high ...   # 显式覆盖推理强度
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EFFORT="low"
NO_MCP=0
ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --effort)
      EFFORT="${2:-low}"
      shift 2
      ;;
    --effort=*)
      EFFORT="${1#*=}"
      shift
      ;;
    --no-mcp)
      NO_MCP=1
      shift
      ;;
    *)
      ARGS+=("$1")
      shift
      ;;
  esac
done

CMD=(claude --plugin-dir "$PLUGIN_DIR/plugin" --effort "$EFFORT")
if [[ "$NO_MCP" == "1" ]]; then
  CMD+=(--strict-mcp-config --mcp-config '{"mcpServers":{}}')
fi

exec "${CMD[@]}" ${ARGS[@]+"${ARGS[@]}"}
