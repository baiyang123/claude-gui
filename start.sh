#!/usr/bin/env bash
# claude-gui 启动脚本（Linux / macOS）
#
#   ./start.sh                默认 7788 端口
#   PORT=8899 ./start.sh      换端口
#   OPEN=1 ./start.sh         起来后顺手用浏览器打开
#   CLAUDE_BIN=/path/claude ./start.sh
#
# 常驻可以用 install-service.sh 装成 systemd 用户服务。
set -euo pipefail

# 解析脚本真实位置（允许软链到 /usr/local/bin）
SRC="${BASH_SOURCE[0]}"
while [ -L "$SRC" ]; do SRC="$(readlink "$SRC")"; done
cd "$(cd "$(dirname "$SRC")" && pwd)"

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [ -z "$NODE_BIN" ]; then
  cat >&2 <<'EOF'
没找到 node。先装 Node.js 18+：
  sudo dnf module install nodejs:20/common -y     # Rocky / RHEL 9
  # 或 NodeSource:
  # curl -fsSL https://rpm.nodesource.com/setup_20.x | sudo bash - && sudo dnf install -y nodejs
EOF
  exit 1
fi

NODE_VER="$("$NODE_BIN" -p 'process.versions.node')"
NODE_MAJOR="${NODE_VER%%.*}"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "需要 Node.js 18+，当前是 $NODE_VER" >&2
  exit 1
fi

export PORT="${PORT:-7788}"

if [ -z "${CLAUDE_BIN:-}" ] && ! command -v claude >/dev/null 2>&1; then
  echo "提醒：PATH 里没有 claude，页面里发消息会失败。" >&2
  echo "  装法：npm i -g @anthropic-ai/claude-code   （或用官方安装脚本，装完确认 which claude）" >&2
fi

echo "claude-gui 启动中 …  http://127.0.0.1:${PORT}"
echo "日志直接输出到当前终端，Ctrl+C 停止。"

if [ "${OPEN:-0}" = "1" ]; then
  ( sleep 1.5
    URL="http://127.0.0.1:${PORT}"
    if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 || true
    elif command -v open >/dev/null 2>&1; then open "$URL" >/dev/null 2>&1 || true
    fi ) &
fi

exec "$NODE_BIN" server.mjs
