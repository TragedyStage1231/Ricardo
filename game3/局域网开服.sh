#!/usr/bin/env bash
# 局域网开服.sh — 同一 WiFi 下开 game3 联机，最快最稳的一条路
#
#   bash 局域网开服.sh            # 默认 8081
#   PORT=9000 bash 局域网开服.sh
#
# 做的事：启动 server.js → 找 WiFi 的局域网 IP → 打印地址 + 二维码 → 常驻
# 两个人在同一个 WiFi 下时，不需要隧道、不需要公网、地址固定。

set -uo pipefail

PORT="${PORT:-8081}"
DIR="$(cd "$(dirname "$0")" && pwd)"
SRVLOG="/tmp/ricardo-lan-server.log"
QR_PNG="/sdcard/Download/DSH-Go/联机二维码.png"

probe() {
  node -e "fetch('http://127.0.0.1:$PORT/health',{signal:AbortSignal.timeout(1500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null
}

# 找 WiFi 网卡的 IPv4（排除蜂窝 rmnet）
lan_ip() {
  node -e '
    const os = require("os");
    const all = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === "IPv4" && !a.internal) all.push({ name, ip: a.address });
      }
    }
    const wifi = all.find(x => /^(wlan|eth|en|ap)/i.test(x.name));
    const priv = all.find(x => /^192\.168\./.test(x.ip)) || all.find(x => /^10\./.test(x.ip) && !/^10\.35\./.test(x.ip));
    const pick = wifi || priv;
    process.stdout.write(pick ? pick.ip : "");
  ' 2>/dev/null
}

if probe; then
  echo "  服务端已在 127.0.0.1:$PORT 运行，直接复用"
else
  echo "  启动服务端（端口 $PORT）…"
  ( cd "$DIR" && nohup node server.js "$PORT" > "$SRVLOG" 2>&1 & )
  for _ in $(seq 1 40); do probe && break; sleep 0.5; done
  if ! probe; then
    echo "  ✘ 服务端没起来，看 $SRVLOG"
    tail -5 "$SRVLOG" 2>/dev/null
    exit 1
  fi
  echo "  ✔ 服务端就绪"
fi

IP="$(lan_ip)"
if [ -z "$IP" ]; then
  echo ""
  echo "  ✘ 没检测到 WiFi 地址 —— 请先连上 WiFi，或改用 bash 远程开服.sh"
  exit 1
fi

URL="http://$IP:$PORT/game3.html"

echo ""
echo "  ────────────────────────────────────────"
echo "   同一 WiFi 下打开："
echo ""
echo "     $URL"
echo ""
echo "  ────────────────────────────────────────"
echo ""

if command -v qrencode >/dev/null 2>&1; then
  qrencode -t ANSIUTF8 -m 1 "$URL"
  mkdir -p "$(dirname "$QR_PNG")"
  qrencode -o "$QR_PNG" -s 8 -m 2 "$URL" 2>/dev/null && echo "  二维码图片：$QR_PNG"
fi

echo ""
echo "  玩法：一人「创建房间」拿 4 位房号 → 对手填房号「加入」"
echo "        → 房主点「选角色 → 开始对战」→ 点「开 始 对 战」"
echo ""
echo "  提示："
echo "   • 手机请插电、别让系统清后台（切走 App 可能断线）"
echo "   • 连不上先确认两台设备在同一个 WiFi，且路由器没开「AP 隔离」"
echo "   • 这个地址只在家里有效；在外面玩用 bash 远程开服.sh"
echo "   • Ctrl+C 结束（会一并停止服务端）"
echo ""

trap 'echo ""; echo "  已停止。"; pkill -f "server.js $PORT" 2>/dev/null; exit 0' INT TERM
while true; do sleep 3600; done
