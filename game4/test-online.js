/*
 * test-online.js — 联机自测（无浏览器）
 * 起一个临时服务端，用两个真实 WebSocket 客户端打完整一局，检查同步/计分/重开/掉线。
 * 用法：node test-online.js
 */
'use strict';

const { spawn } = require('child_process');
const path = require('path');

const PORT = 8099;
const URL = `ws://127.0.0.1:${PORT}/ws`;

let failed = 0;
function ok(name, cond, extra) {
  console.log(`  ${cond ? '✔' : '✘'} ${name}${extra !== undefined ? '  ' + extra : ''}`);
  if (!cond) failed++;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHttp(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch (_) {}
    await sleep(100);
  }
  throw new Error('服务端没有起来');
}

function client(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const c = {
      name, ws, msgs: [], states: [], last: {}, waiters: [], cursor: 0,
      send(o) {
        // 每次发送后只关心「之后」到达的消息，避免匹配到历史同类型消息
        c.cursor = c.msgs.length;
        ws.send(JSON.stringify(o));
      },
      waitFor(type, timeout = 8000) {
        for (let i = c.cursor; i < c.msgs.length; i++) {
          if (c.msgs[i].t === type) return Promise.resolve(c.msgs[i]);
        }
        const from = c.cursor;
        return new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error(name + ' 等待 ' + type + ' 超时')), timeout);
          c.waiters.push({ type, res, t, from });
        });
      },
      close() { try { ws.close(); } catch (_) {} }
    };
    ws.addEventListener('open', () => { c.send({ t: 'hello', name }); resolve(c); });
    ws.addEventListener('error', (e) => reject(e));
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (_) { return; }
      const idx = c.msgs.push(m) - 1;
      if (m.t === 'state') {
        c.states.push(m);
        c.last = m;
        if (c.states.length > 600) c.states.shift();
      }
      for (let i = c.waiters.length - 1; i >= 0; i--) {
        const w = c.waiters[i];
        if (w.type === m.t && idx >= w.from) {
          clearTimeout(w.t); w.res(m); c.waiters.splice(i, 1);
        }
      }
    });
  });
}

// 持续发送输入（每拍根据最新状态算方向），直到 shouldStop() 为真或超时
async function pump(c, inputFn, shouldStop, timeoutMs) {
  const t0 = Date.now();
  const send = () => c.send(Object.assign({ t: 'in' }, inputFn()));
  const timer = setInterval(send, 33);
  send();
  try {
    while (Date.now() - t0 < timeoutMs) {
      if (shouldStop()) return true;
      await sleep(50);
    }
    return false;
  } finally {
    clearInterval(timer);
  }
}

// 蓝方策略：一路把球往右顶，用「斥」推着走，自己贴着球的水平线
function attacker(c) {
  const s = c.last;
  if (!s || !s.pl) return { x: 1, y: 0, p: -1, d: 0 };
  const me = s.pl[0], b = s.b;
  const dy = b[1] - me[1];
  return { x: 1, y: dy > 6 ? 1 : (dy < -6 ? -1 : 0), p: -1, d: 0 };
}
// 橙方策略：往上躲开球门口，别挡路（模拟“站着不动但让路”）
function dodger(c) {
  const s = c.last;
  const y = s && s.pl ? s.pl[1][1] : 310;
  return { x: 0, y: y > 70 ? -1 : 0, p: 1, d: 0 };
}

async function main() {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js'), String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvOut = '';
  srv.stdout.on('data', (d) => { srvOut += d.toString(); });
  srv.stderr.on('data', (d) => { srvOut += d.toString(); });

  try {
    await waitHttp(`http://127.0.0.1:${PORT}/health`);

    console.log('\n[1] 静态托管 / 安全');
    const html = await fetch(`http://127.0.0.1:${PORT}/game4.html`);
    ok('game4.html 200', html.status === 200);
    ok('physics.js 200', (await fetch(`http://127.0.0.1:${PORT}/physics.js`)).status === 200);
    ok('health ok', (await (await fetch(`http://127.0.0.1:${PORT}/health`)).json()).ok === true);
    const trav = await fetch(`http://127.0.0.1:${PORT}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`);
    ok('挡住编码的 ../ 穿越', trav.status === 403 || trav.status === 404, 'status=' + trav.status);
    const root = await fetch(`http://127.0.0.1:${PORT}/`);
    ok('/ 自动给 game4.html', root.status === 200);

    console.log('\n[2] 建房 / 加入 / 开局');
    const a = await client('阿蓝');
    const b = await client('小橙');
    a.send({ t: 'create' });
    const room = await a.waitFor('room');
    ok('房主拿到房号', /^\d{4,5}$/.test(room.code), room.code);
    ok('房主在蓝方', room.side === 0);
    b.send({ t: 'join', code: room.code });
    const jr = await b.waitFor('room');
    ok('加入方在橙方', jr.side === 1);
    await a.waitFor('start');
    await b.waitFor('start');
    ok('双方都收到开局', true);

    console.log('\n[3] 输入 → 权威模拟 → 状态同步');
    // 蓝方把球推向右侧球门，橙方往上让开
    const dodge = setInterval(() => b.send(Object.assign({ t: 'in' }, dodger(b))), 33);
    b.send(Object.assign({ t: 'in' }, dodger(b)));
    const scored1 = await pump(a, () => attacker(a),
      () => a.last.sc && a.last.sc[0] >= 1, 20000);
    await sleep(250);
    ok('把球推进右侧球门，蓝方得分', scored1, JSON.stringify(a.last.sc));
    ok('两边比分一致', JSON.stringify(a.last.sc) === JSON.stringify(b.last.sc),
      JSON.stringify(a.last.sc) + ' / ' + JSON.stringify(b.last.sc));
    ok('状态流持续到达', a.states.length > 20, a.states.length + ' 帧');
    ok('坐标是有限数', a.last.pl.every((p) => p.every(Number.isFinite)) && a.last.b.every(Number.isFinite),
      JSON.stringify(a.last.b));
    ok('球确实在动', Math.hypot(a.last.b[0] - 470, a.last.b[1] - 310) > 5,
      'ball=' + a.last.b.map((v) => v.toFixed(1)).join(','));

    console.log('\n[4] 打到 3 分 / 重开');
    const over = await pump(a, () => attacker(a), () => a.last.ov === 1, 45000);
    clearInterval(dodge);
    await sleep(300);
    ok('先到 3 分结束对局', over && a.last.ov === 1, 'scores=' + JSON.stringify(a.last.sc) + ' winner=' + a.last.wn);
    ok('胜者是蓝方', a.last.wn === 0);

    a.send({ t: 'rematch' });
    await a.waitFor('start');
    await b.waitFor('start');
    await sleep(400);
    ok('重开后比分归零', JSON.stringify(a.last.sc) === '[0,0]', JSON.stringify(a.last.sc));
    ok('重开后不是结束态', a.last.ov === 0);

    console.log('\n[5] 房号校验');
    const c = await client('路人');
    c.send({ t: 'join', code: '0000' });
    ok('错误房号有提示', /不存在/.test((await c.waitFor('error')).msg));
    c.send({ t: 'join', code: room.code });
    ok('满房有提示', /满/.test((await c.waitFor('error')).msg));

    console.log('\n[6] 掉线 / 房间回收');
    b.close();
    const left = await a.waitFor('peer-left', 4000);
    ok('对手掉线会通知', /小橙/.test(left.name || ''), left.name);
    a.close();
    c.close();
    await sleep(500);
    const h2 = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
    ok('空房被回收', h2.rooms === 0, 'rooms=' + h2.rooms);

    console.log('\n' + (failed ? `有 ${failed} 项失败` : '全部通过'));
  } catch (e) {
    failed++;
    console.error('\n测试异常：', e.message);
  } finally {
    if (failed && srvOut.trim()) console.error('\n服务端输出：\n' + srvOut.trim());
    srv.kill('SIGKILL');
    process.exit(failed ? 1 : 0);
  }
}

main();
