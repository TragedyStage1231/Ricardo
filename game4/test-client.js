/*
 * test-client.js — 客户端无头自测
 * 用一个最小 DOM/Canvas 桩把 game4.html 里的真实脚本跑起来，连真服务端打一局，
 * 检查：脚本无异常、能建房、能收到状态、能上行输入、能渲染、单机模式能操作。
 * 用法：node test-client.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const PORT = 8099;
const WSS = `ws://127.0.0.1:${PORT}/ws`;
const DIR = __dirname;

let failed = 0;
function ok(name, cond, extra) {
  console.log(`  ${cond ? '✔' : '✘'} ${name}${extra !== undefined ? '  ' + extra : ''}`);
  if (!cond) failed++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- DOM 桩 ---------- */
function makeClassList() {
  const set = new Set();
  return {
    _set: set,
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => {
      const on = force === undefined ? !set.has(c) : !!force;
      if (on) set.add(c); else set.delete(c);
      return on;
    },
    contains: (c) => set.has(c),
    toString: () => [...set].join(' '),
  };
}

function makeEl(id, drawLog) {
  const handlers = {};
  const el = {
    id,
    classList: makeClassList(),
    style: { setProperty() {}, removeProperty() {} },
    textContent: '',
    innerHTML: '',
    value: '',
    hidden: false,
    width: 0,
    height: 0,
    handlers,
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    removeEventListener() {},
    querySelector() { return makeEl(id + ':child', drawLog); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200 }; },
    setPointerCapture() {},
    releasePointerCapture() {},
    appendChild() {},
    click() { (handlers.click || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} })); },
    fire(type, ev) { (handlers[type] || []).forEach((fn) => fn(ev)); },
  };
  el.getContext = () => makeCtx(drawLog);
  return el;
}

function makeCtx(log) {
  const state = {};
  const target = {
    canvas: null,
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 10 }),
    setLineDash() {},
    setTransform() {},
    save() { log.calls.save++; },
    restore() { log.calls.restore++; },
    beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    fill() { log.calls.fill++; },
    stroke() { log.calls.stroke++; },
    fillRect() { log.calls.fillRect++; },
    fillText(t) { log.texts.push(String(t)); },
    arc(x, y, r) { log.arcs.push([x, y, r]); },
    translate() {}, scale() {}, rotate() {},
    clearRect() {},
  };
  return new Proxy(target, {
    get(t, p) {
      if (p in t) return t[p];
      if (p in state) return state[p];
      return () => {};
    },
    set(t, p, v) { state[p] = v; return true; },
  });
}

/* ---------- 记录的 WebSocket ---------- */
let spyAll = [];
function spyWSClass() {
  spyAll = [];
  return class SpyWS extends WebSocket {
    constructor(url) { super(url); this.sent = []; spyAll.push(this); }
    send(d) { try { this.sent.push(JSON.parse(d)); } catch (_) {} super.send(d); }
  };
}

/* ---------- 起沙箱 ---------- */
function buildSandbox(htmlIds, log) {
  const els = new Map();
  const queried = [];
  const rafQueue = [];
  const winHandlers = {};

  const elFor = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id, log));
    return els.get(id);
  };
  htmlIds.forEach((id) => elFor(id));

  const sandbox = {
    console,
    Math, JSON, Date, Number, String, Array, Object, Boolean, Error, Promise,
    isFinite, isNaN, parseInt, parseFloat,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame(cb) { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame() {},
    performance: { now: () => Date.now() },
    addEventListener(type, fn) { (winHandlers[type] = winHandlers[type] || []).push(fn); },
    removeEventListener() {},
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2,
    location: { protocol: 'http:', host: `127.0.0.1:${PORT}`, href: `http://127.0.0.1:${PORT}/game4.html` },
    navigator: { maxTouchPoints: 0, clipboard: { writeText: async () => {} } },
    localStorage: {
      _v: {},
      getItem(k) { return this._v[k] === undefined ? null : this._v[k]; },
      setItem(k, v) { this._v[k] = String(v); },
      removeItem(k) { delete this._v[k]; },
    },
    WebSocket: spyWSClass(),
    document: {
      body: makeEl('body', log),
      getElementById(id) {
        queried.push(id);
        if (!htmlIds.has(id)) return null;   // 与浏览器一致：不存在的 id 返回 null
        return elFor(id);
      },
      querySelector(sel) { return elFor(sel); },
      createElement(tag) { return makeEl(tag, log); },
      addEventListener() {},
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  return {
    sandbox, els, elFor, queried, rafQueue, winHandlers,
    frame(ts) {
      const q = rafQueue.splice(0, rafQueue.length);
      q.forEach((cb) => cb(ts));
      return q.length;
    },
    fireWin(type, ev) { (winHandlers[type] || []).forEach((fn) => fn(ev)); },
  };
}

function extractInlineScript(html) {
  const m = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
  if (!m.length) throw new Error('没有找到内联脚本');
  return m[m.length - 1][1];
}

async function main() {
  const srv = spawn(process.execPath, [path.join(DIR, 'server.js'), String(PORT)], { stdio: 'ignore' });
  const errors = [];
  let ctxBundle;

  try {
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch (_) {}
      await sleep(100);
    }

    const html = fs.readFileSync(path.join(DIR, 'game4.html'), 'utf8');
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    console.log(`\n[0] 页面里有 ${htmlIds.size} 个带 id 的元素`);

    const log = { calls: { save: 0, restore: 0, fill: 0, stroke: 0, fillRect: 0 }, arcs: [], texts: [] };
    ctxBundle = buildSandbox(htmlIds, log);
    const { sandbox, elFor, frame, fireWin } = ctxBundle;
    vm.createContext(sandbox);

    // 先加载 physics.js（和浏览器一样放在前面）
    vm.runInContext(fs.readFileSync(path.join(DIR, 'physics.js'), 'utf8'), sandbox, { filename: 'physics.js' });
    ok('physics.js 在页面里可用', typeof sandbox.MagnetPhysics === 'object' && !!sandbox.MagnetPhysics.createMatch);

    const inline = extractInlineScript(html);
    let pageError = null;
    try {
      vm.runInContext(inline, sandbox, { filename: 'game4-inline.js' });
    } catch (e) {
      pageError = e;
    }
    ok('内联脚本执行无异常', !pageError, pageError && pageError.message);

    const missing = [...new Set(ctxBundle.queried)].filter((id) => id !== 'game' && !htmlIds.has(id !== undefined && /^[a-z-]+$/.test(id) ? id : id));
    // 脚本查过但 HTML 里没有的 id（说明代码写错了 id）
    const missing2 = [...new Set(ctxBundle.queried)].filter((id) => !htmlIds.has(id));
    ok('脚本用到的 id 都存在于页面', missing2.length === 0, missing2.join(',') || '无缺失');
    void missing;

    // 跑几帧，确认主循环活着
    for (let i = 0, ts = 0; i < 5; i++, ts += 16) { frame(ts); await sleep(4); }
    ok('主循环在跑（有绘制调用）', log.calls.fill > 0 || log.calls.stroke > 0, `fill=${log.calls.fill}`);

    console.log('\n[1] 单机同屏');
    elFor('name').value = '测试员';
    const beforeLocal = log.arcs.length;
    elFor('btn-local').click();
    for (let i = 0, ts = 1000; i < 20; i++, ts += 16) { frame(ts); await sleep(4); }
    fireWin('keydown', { code: 'KeyD', repeat: false, preventDefault() {} });
    const arcsBeforeMove = log.arcs.length;
    for (let i = 0, ts = 2000; i < 40; i++, ts += 16) { frame(ts); await sleep(4); }
    fireWin('keyup', { code: 'KeyD' });
    const playerArcs = log.arcs.slice(arcsBeforeMove).filter((a) => Math.abs(a[2] - 19) < 0.01);
    const xs = playerArcs.map((a) => a[0]);
    const movedRight = xs.length > 10 && xs[xs.length - 1] > xs[0] + 5;
    ok('按 D 蓝方往右移动', movedRight, xs.length ? `x ${xs[0].toFixed(0)}→${xs[xs.length - 1].toFixed(0)}` : '没有采样到');
    ok('单机模式渲染正常', log.arcs.length > beforeLocal);

    console.log('\n[2] 联机：建房 + 对话状态');
    elFor('btn-create').click();
    let created = false;
    for (let i = 0, ts = 5000; i < 120; i++, ts += 16) {
      frame(ts);
      await sleep(8);
      if (/^\d{4,5}$/.test(String(elFor('wait-code').textContent).trim()) && !elFor('lobby').hidden) { created = true; break; }
      if (i === 100) break;
    }
    ok('点「创建房间」后进入等待界面并显示房号', created, 'wait-code=' + elFor('wait-code').textContent);

    const guest = await new Promise((resolve, reject) => {
      const ws = new WebSocket(WSS);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ t: 'hello', name: '访客' }));
        ws.send(JSON.stringify({ t: 'join', code: String(elFor('wait-code').textContent).trim() }));
        resolve(ws);
      });
      ws.addEventListener('error', reject);
    });

    let started = false;
    for (let i = 0, ts = 8000; i < 150; i++, ts += 16) {
      frame(ts);
      await sleep(8);
      if (sandbox.document.body.classList.contains('online')) { started = true; break; }
    }
    ok('对手加入后进入对局（body 带 online 类）', started,
      'class=' + sandbox.document.body.classList.toString());
    ok('自己是蓝方，只显示左侧操作区', sandbox.document.body.classList.contains('side0'));
    ok('HUD 显示了房号', /房号\s*\d{4,5}/.test(elFor('hud-room').textContent), elFor('hud-room').textContent);

    console.log('\n[3] 联机：上行输入 + 渲染');
    const arcsBeforeOnline = log.arcs.length;
    for (let i = 0, ts = 12000; i < 200; i++, ts += 16) { frame(ts); await sleep(8); }
    ok('联机时持续渲染', log.arcs.length > arcsBeforeOnline + 20,
      `arc+${log.arcs.length - arcsBeforeOnline}`);

    const ws = spyAll[0];
    const sentInputs = ws ? ws.sent.filter((m) => m.t === 'in') : [];
    const sentPings = ws ? ws.sent.filter((m) => m.t === 'ping') : [];
    ok('客户端在持续上行输入', sentInputs.length > 20, sentInputs.length + ' 条');
    ok('输入里带方向/极性/冲刺序号',
      sentInputs.length > 0 && typeof sentInputs[0].x === 'number' &&
      (sentInputs[0].p === 1 || sentInputs[0].p === -1) && typeof sentInputs[0].d === 'number',
      JSON.stringify(sentInputs[0] || null));
    ok('会发心跳测延迟', sentPings.length >= 1, sentPings.length + ' 次');

    // 等一次 pong 回来
    for (let i = 0, ts = 16000; i < 40; i++, ts += 16) {
      if (/^\d+ ms$/.test(elFor('hud-ping').textContent)) break;
      frame(ts); await sleep(10);
    }
    ok('HUD 显示真实延迟', /^\d+ ms$/.test(elFor('hud-ping').textContent), elFor('hud-ping').textContent || '(空)');

    console.log('\n[4] 退出房间');
    elFor('hud-leave').click();
    await sleep(300);
    for (let i = 0, ts = 15000; i < 30; i++, ts += 16) { frame(ts); await sleep(4); }
    ok('退出后回到大厅', !elFor('lobby').hidden);
    ok('退出后不再是 online 态', !sandbox.document.body.classList.contains('online'));
    guest.close();

    console.log('\n' + (failed ? `有 ${failed} 项失败` : '全部通过'));
  } catch (e) {
    failed++;
    errors.push(e);
    console.error('\n测试异常：', e && e.stack || e);
  } finally {
    srv.kill('SIGKILL');
    if (errors.length) process.exit(1);
    process.exit(failed ? 1 : 0);
  }
}

main();
