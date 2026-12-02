#!/usr/bin/env bash
# 把 claude-gui 装成 systemd 用户服务（开机自启、崩了自动拉起来）
#
#   ./install-service.sh            安装并启动
#   ./install-service.sh --remove   卸载
#
# 想在没登录的情况下也跑（开机就跑）：
#   sudo loginctl enable-linger "$USER"
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/claude-gui.service"

if [ "${1:-}" = "--remove" ]; then
  systemctl --user disable --now claude-gui.service 2>/dev/null || true
  rm -f "$UNIT"
  systemctl --user daemon-reload
  echo "已卸载 claude-gui 服务"
  exit 0
fi

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [ -z "$NODE_BIN" ]; then
  echo "没找到 node，先装 Node.js 18+（dnf module install nodejs:20/common）" >&2
  exit 1
fi
NODE_VER="$("$NODE_BIN" -p 'process.versions.node')"
if [ "${NODE_VER%%.*}" -lt 18 ]; then
  echo "需要 Node.js 18+，当前 $NODE_VER" >&2
  exit 1
fi

mkdir -p "$UNIT_DIR"
cat > "$UNIT" <<EOF
[Unit]
Description=claude-gui - 多引擎终端（Claude Code + Codex）
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$DIR
ExecStart=$NODE_BIN $DIR/server.mjs
Environment=PORT=${PORT:-7788}
Environment=PATH=%h/.local/bin:%h/.npm-global/bin:/usr/local/bin:/usr/bin:/bin
Restart=on-failure
RestartSec=3
# 会话文件在 ~/.claude 下，别让它被 systemd 的私有 tmp 影响
PrivateTmp=false

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now claude-gui.service
sleep 1
systemctl --user --no-pager status claude-gui.service || true
cat <<EOF

装好了：
  查看状态   systemctl --user status claude-gui
  看日志     journalctl --user -u claude-gui -f
  重启       systemctl --user restart claude-gui
  停止       systemctl --user stop claude-gui
  卸载       $DIR/install-service.sh --remove

开机就跑（不登录也行）：sudo loginctl enable-linger $USER
EOF
