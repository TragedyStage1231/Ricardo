/*
 * server.js — 磁力推球 · 极性对决 联机服务端
 * 零依赖：静态托管 + 手写 WebSocket + 房间匹配 + 权威物理模拟
 *
 * 启动：node server.js [端口]        （默认 8080，也可用环境变量 PORT）
 * 然后手机/电脑浏览器打开 http://<本机IP>:8080/game4.html
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const MP = require('./physics.js');

const PORT = parseInt(process.env.PORT || process.argv[2] || '8080', 10);
const ROOT = __dirname;
const TICK_HZ = 60;
const SNAP_HZ = 30;
const MAX_MSG = 8 * 1024;
const MAX_NAME = 12;
const ROOM_IDLE_MS = 30 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav'
};

/* ------------------------------------------------------------------ *
 * 静态文件
 * ------------------------------------------------------------------ */
function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('405 Method Not Allowed');
    return;
  }
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (_) {
    res.writeHead(400); res.end('bad url'); return;
  }
  if (urlPath === '/') urlPath = '/game4.html';

  // 只允许访问本目录下的文件，挡住 ../ 穿越
  const rel = urlPath.replace(/^\/+/, '');
  const abs = path.resolve(ROOT, rel);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found: ' + rel);
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const head = {
      'Content-Type': type,
      'Cache-Control': ext === '.mp3' || ext === '.png' ? 'public, max-age=86400' : 'no-cache',
      'Access-Control-Allow-Origin': '*'
    };
    if (req.method === 'HEAD') { res.writeHead(200, head); res.end(); return; }
    res.writeHead(200, Object.assign({ 'Content-Length': st.size }, head));
    fs.createReadStream(abs).pipe(res);
  });
}

/* ------------------------------------------------------------------ *
 * 极简 WebSocket（RFC 6455）服务端
 * ------------------------------------------------------------------ */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function wsAccept(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

class WsConn {
  constructor(sock) {
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.open = true;
    this.onmessage = null;
    this.onclose = null;
    this.fragOp = 0;
    this.frags = [];
    this.msgCount = 0;
    this.msgWindow = Date.now();
    this.data = {}; // 业务侧挂载点
    sock.setNoDelay(true);
    sock.on('data', (chunk) => this._feed(chunk));
    sock.on('close', () => this._closed());
    sock.on('error', () => this._closed());
    sock.on('timeout', () => this.close(1001, 'timeout'));
  }

  _closed() {
    if (!this.open) return;
    this.open = false;
    if (this.onclose) this.onclose();
  }

  send(obj) {
    if (!this.open || !this.sock.writable) return;
    let payload;
    try { payload = Buffer.from(JSON.stringify(obj), 'utf8'); } catch (_) { return; }
    try { this.sock.write(frame(0x1, payload)); } catch (_) { this.close(); }
  }

  ping() {
    if (this.open && this.sock.writable) {
      try { this.sock.write(frame(0x9, Buffer.alloc(0))); } catch (_) {}
    }
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    this.open = false;
    try {
      const body = Buffer.alloc(2 + Buffer.byteLength(reason));
      body.writeUInt16BE(code, 0);
      body.write(reason, 2);
      this.sock.write(frame(0x8, body));
    } catch (_) {}
    try { this.sock.end(); } catch (_) {}
    setTimeout(() => { try { this.sock.destroy(); } catch (_) {} }, 200);
    if (this.onclose) this.onclose();
  }

  _feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MSG)) { this.close(1009, 'too big'); return; }
        len = Number(big);
        off = 10;
      }
      if (len > MAX_MSG) { this.close(1009, 'too big'); return; }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < off + maskLen + len) return;

      const maskKey = masked ? this.buf.slice(off, off + 4) : null;
      off += maskLen;
      let payload = this.buf.slice(off, off + len);
      if (masked) {
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ maskKey[i & 3];
        payload = out;
      } else {
        payload = Buffer.from(payload);
      }
      this.buf = this.buf.slice(off + len);

      if (opcode === 0x8) { this.close(1000, 'bye'); return; }
      if (opcode === 0x9) {
        if (this.open && this.sock.writable) {
          try { this.sock.write(frame(0xA, payload)); } catch (_) {}
        }
        continue;
      }
      if (opcode === 0xA) continue;

      if (opcode === 0x1 || opcode === 0x2) {
        this.fragOp = opcode;
        this.frags = [payload];
        if (fin) this._deliver();
      } else if (opcode === 0x0) {
        if (!this.fragOp) continue;
        this.frags.push(payload);
        if (fin) this._deliver();
      }
    }
  }

  _deliver() {
    const total = this.frags.reduce((n, b) => n + b.length, 0);
    const buf = total ? Buffer.concat(this.frags, total) : Buffer.alloc(0);
    const isText = this.fragOp === 0x1;
    this.fragOp = 0;
    this.frags = [];
    if (!isText || !buf.length) return;

    // 简单限流：每秒最多 150 条
    const now = Date.now();
    if (now - this.msgWindow > 1000) { this.msgWindow = now; this.msgCount = 0; }
    this.msgCount++;
    if (this.msgCount > 150) return;

    let msg;
    try { msg = JSON.parse(buf.toString('utf8')); } catch (_) { return; }
    if (!msg || typeof msg !== 'object') return;
    if (this.onmessage) {
      try { this.onmessage(msg); } catch (e) { console.error('handler error:', e && e.message); }
    }
  }
}

/* ------------------------------------------------------------------ *
 * 房间与对局
 * ------------------------------------------------------------------ */
const rooms = new Map();

function cleanName(v) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  return s.slice(0, MAX_NAME) || '玩家';
}

function makeCode() {
  for (let i = 0; i < 200; i++) {
    const c = String(1000 + crypto.randomInt(0, 9000));
    if (!rooms.has(c)) return c;
  }
  return String(Date.now()).slice(-5);
}

function makeRoom() {
  const code = makeCode();
  const room = {
    code,
    match: MP.createMatch(),
    seats: [null, null],          // 0 = 蓝方 / 房主，1 = 橙方
    inputs: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    polarIntent: [1, 1],
    dashSeq: [0, 0],
    dashApplied: [0, 0],
    started: false,
    lastActive: Date.now(),
    createdAt: Date.now()
  };
  rooms.set(code, room);
  return room;
}

function namesOf(room) {
  return room.seats.map((c) => (c ? c.data.name : null));
}

function roomInfo(room, side) {
  return {
    t: 'room',
    code: room.code,
    side,
    names: namesOf(room),
    full: !!(room.seats[0] && room.seats[1])
  };
}

function broadcast(room, obj) {
  room.seats.forEach((c) => { if (c) c.send(obj); });
}

function startMatch(room) {
  room.match = MP.createMatch();
  room.inputs = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
  room.polarIntent = [1, 1];
  room.dashSeq = [0, 0];
  room.dashApplied = [0, 0];
  room.started = true;
  room.lastActive = Date.now();
  broadcast(room, {
    t: 'start',
    names: namesOf(room),
    scoreToWin: MP.CFG.scoreToWin
  });
}

function destroyRoom(room, reason) {
  if (!rooms.has(room.code)) return;
  rooms.delete(room.code);
  room.started = false;
  room.seats.forEach((c) => {
    if (c) {
      c.send({ t: 'left', reason: reason || 'room-closed' });
      c.data.room = null;
      c.data.side = -1;
    }
  });
  room.seats = [null, null];
}

function leaveRoom(conn, reason) {
  const room = conn.data.room;
  if (!room) return;
  const side = conn.data.side;
  conn.data.room = null;
  conn.data.side = -1;
  if (!rooms.has(room.code)) return;
  if (room.seats[side] === conn) room.seats[side] = null;

  const other = room.seats[1 - side];
  if (other) {
    other.send({ t: 'peer-left', name: conn.data.name });
    // 对手离开：对局作废，房间回收
    destroyRoom(room, 'peer-left');
  } else {
    destroyRoom(room, reason || 'closed');
  }
}

function snapshot(room) {
  const m = room.match;
  return {
    t: 'state',
    tm: Math.round(m.time * 1000) / 1000,
    sc: m.scores,
    fz: Math.round(m.freeze * 1000) / 1000,
    ms: m.message,
    mc: m.messageColor,
    ov: m.gameOver ? 1 : 0,
    wn: m.winner,
    b: [r2(m.ball.x), r2(m.ball.y)],
    pl: m.players.map((p) => [r2(p.x), r2(p.y), r2(p.vx), r2(p.vy), p.polar, r2(Math.max(0, p.dashCd))])
  };
}

function r2(v) { return Math.round(v * 100) / 100; }

/* ------------------------------------------------------------------ *
 * 消息处理
 * ------------------------------------------------------------------ */
function onMessage(conn) {
  return (msg) => {
    const type = msg.t;
    if (type === 'ping') { conn.send({ t: 'pong', ts: msg.ts }); return; }

    if (type === 'hello') {
      conn.data.name = cleanName(msg.name);
      conn.send({ t: 'welcome', name: conn.data.name, scoreToWin: MP.CFG.scoreToWin });
      return;
    }

    if (!conn.data.name) conn.data.name = '玩家';

    if (type === 'create') {
      leaveRoom(conn, 'recreate');
      const room = makeRoom();
      room.seats[0] = conn;
      conn.data.room = room;
      conn.data.side = 0;
      conn.send(roomInfo(room, 0));
      return;
    }

    if (type === 'join') {
      const code = String(msg.code || '').replace(/\D/g, '').slice(0, 6);
      const room = rooms.get(code);
      if (!room) { conn.send({ t: 'error', msg: '房间不存在，检查房号' }); return; }
      if (room.seats[1]) { conn.send({ t: 'error', msg: '这个房间已经满了' }); return; }
      if (room.seats[0] === conn) { conn.send({ t: 'error', msg: '不能加入自己创建的房间' }); return; }
      leaveRoom(conn, 'rejoin');
      room.seats[1] = conn;
      conn.data.room = room;
      conn.data.side = 1;
      conn.send(roomInfo(room, 1));
      room.seats[0] && room.seats[0].send({ t: 'peer-join', name: conn.data.name });
      startMatch(room);
      return;
    }

    const room = conn.data.room;
    if (!room) return;
    const side = conn.data.side;
    room.lastActive = Date.now();

    if (type === 'in') {
      if (!room.started || side < 0) return;
      let x = Number(msg.x), y = Number(msg.y);
      if (!isFinite(x)) x = 0;
      if (!isFinite(y)) y = 0;
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      room.inputs[side] = { x, y };
      if (msg.p === 1 || msg.p === -1) room.polarIntent[side] = msg.p;
      if (typeof msg.d === 'number' && isFinite(msg.d)) {
        room.dashSeq[side] = Math.max(room.dashSeq[side], msg.d | 0);
      }
      return;
    }

    if (type === 'rematch') {
      if (room.started && room.match.gameOver) {
        startMatch(room);
      }
      return;
    }

    if (type === 'leave') { leaveRoom(conn, 'self'); return; }
    if (type === 'bye') { leaveRoom(conn, 'self'); conn.close(1000, 'bye'); return; }
  };
}

/* ------------------------------------------------------------------ *
 * 固定步长主循环
 * ------------------------------------------------------------------ */
const STEP = 1 / TICK_HZ;
const SNAP_EVERY = Math.max(1, Math.round(TICK_HZ / SNAP_HZ));
let tickN = 0;
let lastTick = Date.now();

function tickRooms() {
  const now = Date.now();
  let dtTotal = (now - lastTick) / 1000;
  lastTick = now;
  if (dtTotal > 0.5) dtTotal = 0.5; // 卡顿保护
  let steps = Math.min(12, Math.floor(dtTotal / STEP));
  const dt = STEP;

  for (let s = 0; s < steps; s++) {
    tickN++;
    for (const room of rooms.values()) {
      if (!room.started) continue;
      const m = room.match;
      // 极性意图 → 物理层切换（一拍最多切一次）
      for (let i = 0; i < 2; i++) {
        if (m.players[i].polar !== room.polarIntent[i] && MP.canAct(m)) {
          m.players[i].polar = room.polarIntent[i];
        }
      }
      // 冲刺请求（按序号消费，抗丢包）
      for (let i = 0; i < 2; i++) {
        if (room.dashSeq[i] > room.dashApplied[i]) {
          room.dashApplied[i] = room.dashSeq[i];
          MP.requestDash(m, i, room.inputs[i], null);
        }
      }
      MP.step(m, dt, room.inputs, null);
    }
  }

  if (tickN % SNAP_EVERY === 0) {
    for (const room of rooms.values()) {
      if (!room.started) continue;
      broadcast(room, snapshot(room));
    }
  }
}

setInterval(tickRooms, 1000 / TICK_HZ);

// 断线清理 + 空房间回收
setInterval(() => {
  const now = Date.now();
  for (const room of Array.from(rooms.values())) {
    const empty = !room.seats[0] && !room.seats[1];
    const idle = now - room.lastActive > ROOM_IDLE_MS;
    if (empty || idle) {
      if (!empty) destroyRoom(room, 'idle');
      else rooms.delete(room.code);
    }
  }
}, 60 * 1000);

/* ------------------------------------------------------------------ *
 * HTTP + upgrade
 * ------------------------------------------------------------------ */
const server = http.createServer((req, res) => {
  if ((req.url || '').startsWith('/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, uptime: process.uptime() | 0 }));
    return;
  }
  serveStatic(req, res);
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  const upg = String(req.headers.upgrade || '').toLowerCase();
  if (upg !== 'websocket' || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + wsAccept(key) + '\r\n\r\n'
  );

  const conn = new WsConn(socket);
  conn.data = { name: '', room: null, side: -1 };
  conn.onmessage = onMessage(conn);
  conn.onclose = () => { leaveRoom(conn, 'disconnect'); };
  conn.send({ t: 'hello-server', ver: 1, tick: TICK_HZ, snap: SNAP_HZ });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，换一个：node server.js 8081`);
  } else {
    console.error('服务端错误：', e.message);
  }
  process.exit(1);
});

function lanIPs() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const it of ifs[name] || []) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address);
    }
  }
  return out;
}

server.listen(PORT, '0.0.0.0', () => {
  const ips = lanIPs();
  console.log('');
  console.log('  磁力推球 · 极性对决  联机服务已启动');
  console.log('  ──────────────────────────────────');
  console.log('  本机打开：http://127.0.0.1:' + PORT + '/game4.html');
  if (ips.length) {
    ips.forEach((ip) => console.log('  同一 WiFi 下：http://' + ip + ':' + PORT + '/game4.html'));
  } else {
    console.log('  （没检测到局域网地址）');
  }
  console.log('');
  console.log('  一个房间 2 人：房主点「创建房间」拿房号，对方点「加入房间」填房号');
  console.log('  按 Ctrl+C 停止');
  console.log('');
});

process.on('SIGINT', () => {
  console.log('\n正在关闭…');
  for (const room of rooms.values()) {
    room.seats.forEach((c) => c && c.send({ t: 'left', reason: 'server-stop' }));
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
});
