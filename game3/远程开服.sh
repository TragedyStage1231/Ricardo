#!/usr/bin/env bash
# 远程开服.sh — 一条命令把 game4 联机服务开到公网
#
#   ./远程开服.sh              # 默认 8080
#   PORT=9000 ./远程开服.sh     # 换端口
#
# 做的事：确认/启动 server.js → 起 cloudflared 隧道 → 打印公网地址 → 隧道断了自动重连。

set -uo pipefail

PORT="${PORT:-8081}"
PROTO="${PROTO:-http2}"          # 这个网络下 QUIC 常被墙，用 http2 更稳
DIR="$(cd "$(dirname "$0")" && pwd)"
CF="${CLOUDFLARED:-$HOME/.local/bin/cloudflared}"
CFLOG="/tmp/ricardo-tunnel.log"
REPO="$(cd "$DIR/.." && pwd)"
PERMANENT="https://tragedystage1231.github.io/Ricardo/game3/game3.html"
SRVLOG="/tmp/ricardo-server.log"
STARTED_SERVER=0
CFPID=""

probe() {
  node -e "fetch('http://127.0.0.1:$PORT/health',{signal:AbortSignal.timeout(1500)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null
}

cleanup() {
  echo ""
  echo "正在关闭…"
  [ -n "$CFPID" ] && kill "$CFPID" 2>/dev/null
  if [ "$STARTED_SERVER" = "1" ]; then
    pkill -f "server.js $PORT" 2>/dev/null
    echo "服务端已停止。"
  fi
  exit 0
}
trap cleanup INT TERM

echo ""
echo "  Cards · 远程联机"
echo "  ─────────────────────────────────"

# 1) 服务端
if probe; then
  echo "  服务端已在 127.0.0.1:$PORT 运行，直接复用"
else
  echo "  启动服务端（端口 $PORT）…"
  ( cd "$DIR" && nohup node server.js "$PORT" > "$SRVLOG" 2>&1 & )
  for _ in $(seq 1 40); do probe && break; sleep 0.5; done
  if ! probe; then
    echo "  ✘ 服务端没起来，日志：$SRVLOG"
    tail -5 "$SRVLOG" 2>/dev/null
    exit 1
  fi
  STARTED_SERVER=1
  echo "  ✔ 服务端就绪"
fi

# 2) 隧道工具
if [ ! -x "$CF" ]; then
  CF="$(command -v cloudflared || true)"
fi
if [ -z "$CF" ] || [ ! -x "$CF" ]; then
  echo "  没找到 cloudflared，正在下载到 $HOME/.local/bin/（约 37MB）…"
  mkdir -p "$HOME/.local/bin"
  CF="$HOME/.local/bin/cloudflared"
  if ! node -e "
    const fs=require('fs');
    fetch('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64',{redirect:'follow'})
      .then(r=>{ if(!r.ok) throw new Error('HTTP '+r.status); return r.arrayBuffer(); })
      .then(b=>{ fs.writeFileSync(process.argv[1], Buffer.from(b)); })
      .catch(e=>{ console.error(e.message); process.exit(1); });
  " "$CF"; then
    echo "  ✘ 下载失败，可以手动装：https://github.com/cloudflare/cloudflared/releases"
    exit 1
  fi
  chmod +x "$CF"
  echo "  ✔ 已下载 cloudflared"
fi

# 把当前公网地址写进仓库的 relay.json，页面会自动读它 → 分享出去的链接永远不变
publish_relay() {
  local base="$1"
  local ws="${base/https:/wss:}/ws"
  local f="$REPO/relay.json"
  printf '{"ws":"%s","http":"%s/game3.html","updated":"%s"}\n' "$ws" "$base" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$f"
  if [ ! -f "$HOME/.ricardo-token" ] || [ ! -d "$REPO/.git" ]; then
    echo "  （没有 token 或 git 仓库，跳过地址同步）"
    return 0
  fi
  local tok auth
  tok="$(cat "$HOME/.ricardo-token")"
  auth="$(python3 -c "import base64,sys;print(base64.b64encode(('x-access-token:'+sys.argv[1]).encode()).decode())" "$tok")" || return 1
  if ( cd "$REPO" \
        && git -c user.name=TragedyStage1231 -c user.email=TragedyStage1231@users.noreply.github.com add relay.json \
        && git -c user.name=TragedyStage1231 -c user.email=TragedyStage1231@users.noreply.github.com commit -qm "relay: 更新联机地址 $(date -u +%H:%MZ)" \
        && git -c http.extraheader="Authorization: Basic $auth" push -q origin main ); then
    echo "  ✔ 新地址已同步到仓库（固定链接不用改）"
  else
    echo "  ✘ 同步失败，对方可能还连着旧地址"
  fi
}

# 3) 隧道 + 自动重连
while true; do
  : > "$CFLOG"
  "$CF" tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate --protocol "$PROTO" > "$CFLOG" 2>&1 &
  CFPID=$!

  URL=""
  for _ in $(seq 1 60); do
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$CFLOG" | head -1)"
    [ -n "$URL" ] && break
    kill -0 "$CFPID" 2>/dev/null || break
    sleep 1
  done

  if [ -z "$URL" ]; then
    echo "  ✘ 隧道没起来，3 秒后重试（日志：$CFLOG）"
    kill "$CFPID" 2>/dev/null
    sleep 3
    continue
  fi

  echo ""
  echo "  ✔ 公网地址（两人都开这个）"
  echo ""
  echo "      $URL/game3.html"
  echo ""
  echo "  固定链接（推荐发给对方，页面会自动找服务器）："
  echo ""
  echo "      $PERMANENT"
  echo ""
  publish_relay "$URL"
  echo ""
  echo "  玩法：一人「创建房间」拿 4 位房号，另一人填房号「加入」，房主点「开始对战」。"
  echo "  页面会自动连 wss://…/ws，不用手填服务器地址。"
  echo "  手机当服务端时请插电、别让系统清后台。Ctrl+C 结束。"
  echo ""

  wait "$CFPID"
  CFPID=""
  echo "  隧道断开，3 秒后重连（新地址会变，需要重新发给对方）…"
  sleep 3
done
