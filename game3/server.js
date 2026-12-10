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


const PORT = parseInt(process.env.PORT || process.argv[2] || '8081', 10);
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
 * 房间：2 人，服务端只做转发（对局逻辑在房主的浏览器里）
 * ------------------------------------------------------------------ */
const rooms = new Map();

function cleanName(v) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  return s.slice(0, 12) || '玩家';
}

function makeCode() {
  for (let i = 0; i < 200; i++) {
    const c = String(1000 + crypto.randomInt(0, 9000));
    if (!rooms.has(c)) return c;
  }
  return String(Date.now()).slice(-4);
}

function peek(room, except) {
  return room.seats.find((c) => c && c !== except) || null;
}

function broadcastPeer(room, conn, obj) {
  const peer = peek(room, conn);
  if (peer) peer.send(obj);
}

function destroyRoom(room, reason) {
  if (!rooms.has(room.code)) return;
  rooms.delete(room.code);
  room.seats.forEach((c) => {
    if (!c) return;
    c.send({ t: 'left', reason: reason || 'room-closed' });
    c.data.room = null;
    c.data.side = -1;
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
  const peer = peek(room, conn);
  if (peer) {
    peer.send({ t: 'peer-left', name: conn.data.name });
    destroyRoom(room, 'peer-left');
  } else {
    destroyRoom(room, reason || 'closed');
  }
}

const RELAY_TYPES = new Set(['start', 'state', 'counterAsk', 'counterUse', 'counterSkip', 'rematch', 'chat']);

function onMessage(conn) {
  return (msg) => {
    const type = msg.t;

    if (type === 'ping') { conn.send({ t: 'pong', ts: msg.ts }); return; }

    if (type === 'hello') {
      conn.data.name = cleanName(msg.name);
      conn.send({ t: 'welcome', name: conn.data.name });
      return;
    }
    if (!conn.data.name) conn.data.name = '玩家';

    if (type === 'create') {
      leaveRoom(conn, 'recreate');
      const room = { code: makeCode(), seats: [conn, null], createdAt: Date.now(), lastActive: Date.now() };
      rooms.set(room.code, room);
      conn.data.room = room;
      conn.data.side = 0;
      conn.send({ t: 'room', code: room.code, side: 0, names: [conn.data.name, null] });
      return;
    }

    if (type === 'join') {
      const code = String(msg.code || '').replace(/\D/g, '').slice(0, 6);
      const room = rooms.get(code);
      if (!room) { conn.send({ t: 'error', msg: '房间不存在，检查房号' }); return; }
      if (room.seats[1] && room.seats[1] !== conn) { conn.send({ t: 'error', msg: '这个房间已经满了' }); return; }
      if (room.seats[0] === conn) { conn.send({ t: 'error', msg: '不能加入自己创建的房间' }); return; }
      leaveRoom(conn, 'rejoin');
      room.seats[1] = conn;
      conn.data.room = room;
      conn.data.side = 1;
      room.lastActive = Date.now();
      conn.send({ t: 'room', code: room.code, side: 1, names: [room.seats[0] && room.seats[0].data.name, conn.data.name] });
      broadcastPeer(room, conn, { t: 'peer-join', name: conn.data.name });
      return;
    }

    const room = conn.data.room;
    if (!room) return;
    room.lastActive = Date.now();

    if (type === 'leave') { leaveRoom(conn, 'self'); return; }

    if (RELAY_TYPES.has(type)) {
      // 只做转发：房主与客机之间的对局消息
      broadcastPeer(room, conn, msg);
      return;
    }
  };
}

/* ------------------------------------------------------------------ *
 * 空闲房间回收
 * ------------------------------------------------------------------ */
setInterval(() => {
  const now = Date.now();
  for (const room of Array.from(rooms.values())) {
    const empty = !room.seats[0] && !room.seats[1];
    if (empty || now - room.lastActive > 30 * 60 * 1000) {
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
  conn.onclose = () => leaveRoom(conn, 'disconnect');
  conn.send({ t: 'hello-server', ver: 1 });
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`端口 ${PORT} 已被占用，换一个：node server.js 8082`);
  else console.error('服务端错误：', e.message);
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
  console.log('  Cards · 远程联机服务已启动');
  console.log('  ─────────────────────────────');
  console.log('  本机打开：http://127.0.0.1:' + PORT + '/game3.html');
  ips.forEach((ip) => console.log('  同一 WiFi：http://' + ip + ':' + PORT + '/game3.html'));
  console.log('');
  console.log('  一人「创建房间」拿房号，另一人「加入房间」填房号');
  console.log('  按 Ctrl+C 停止');
  console.log('');
});

process.on('SIGINT', () => {
  for (const room of rooms.values()) {
    room.seats.forEach((c) => c && c.send({ t: 'left', reason: 'server-stop' }));
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
});
