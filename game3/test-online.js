/*
 * test-online.js — game3 联机自测（无头，无浏览器）
 * 用最小 DOM 桩把 game3.html 的真实脚本跑进两个沙箱，连真实中继服务端对打：
 * 建房 → 加入 → 开局 → 反制跨端 → 回合交接 → 客机出牌 → 掉线通知
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const PORT = 8098;
const DIR = __dirname;
let failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ok(name, cond, extra) {
  console.log(`  ${cond ? '✔' : '✘'} ${name}${extra !== undefined ? '  ' + extra : ''}`);
  if (!cond) failed++;
}

async function waitUntil(fn, ms = 8000, step = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await sleep(step);
  }
  return false;
}

/* ---------------- DOM 桩 ---------------- */
function makeEl(tag) {
  const handlers = {};
  const el = {
    tagName: tag, className: '', id: '', textContent: '', innerHTML: '',
    value: '', hidden: false, disabled: false, placeholder: '', offsetWidth: 100,
    dataset: {}, style: { setProperty() {}, removeProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(t, f) { (handlers[t] = handlers[t] || []).push(f); },
    removeEventListener() {},
    appendChild(c) { return c; },
    removeChild() {},
    insertBefore(c) { return c; },
    remove() {},
    setAttribute() {}, getAttribute() { return null; },
    focus() {}, blur() {},
    contains() { return false; },
    querySelector() { return makeEl('div'); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }; },
    click() { (handlers.click || []).forEach((f) => f({ preventDefault() {}, stopPropagation() {} })); },
    _handlers: handlers,
  };
  Object.defineProperty(el, 'parentElement', { get() { return makeEl('div'); } });
  Object.defineProperty(el, 'children', {
    get() {
      return new Proxy([], {
        get(t, p) {
          if (p === 'length') return 8;
          if (typeof p === 'string' && /^\d+$/.test(p)) return makeEl('button');
          return t[p];
        },
      });
    },
  });
  return el;
}

function buildCtx(htmlIds) {
  const els = new Map();
  const missing = [];
  const elFor = (id) => {
    if (!htmlIds.has(id)) missing.push(id);
    if (!els.has(id)) els.set(id, makeEl('div'));
    return els.get(id);
  };
  htmlIds.forEach((id) => elFor(id));

  const sandbox = {
    console, Math, JSON, Date, Number, String, Array, Object, Boolean, Error, Promise, RegExp,
    isFinite, isNaN, parseInt, parseFloat, decodeURIComponent, encodeURIComponent,
    URLSearchParams, URL, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval, clearInterval,
    performance: { now: () => Date.now() },
    location: { protocol: 'http:', host: `127.0.0.1:${PORT}`, href: `http://127.0.0.1:${PORT}/game3.html`, reload() {} },
    localStorage: {
      _v: {},
      getItem(k) { return this._v[k] === undefined ? null : this._v[k]; },
      setItem(k, v) { this._v[k] = String(v); },
      removeItem(k) { delete this._v[k]; },
    },
    navigator: { maxTouchPoints: 0, clipboard: { writeText: async () => {} } },
    WebSocket,
    Audio: class { constructor() { this.volume = 1; this.currentTime = 0; this.playbackRate = 1; } play() { return Promise.resolve(); } pause() {} },
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 16),
    document: {
      body: makeEl('body'),
      getElementById(id) { return elFor(id); },
      querySelector() { return makeEl('div'); },
      querySelectorAll() { return []; },
      createElement(tag) { return makeEl(tag); },
      addEventListener() {},
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  return { sandbox, els, missing, elFor };
}

function loadGame(html, htmlIds) {
  const { sandbox, els, missing, elFor } = buildCtx(htmlIds);
  vm.createContext(sandbox);
  const m = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
  vm.runInContext(m[m.length - 1][1], sandbox, { filename: 'game3-inline.js' });
  vm.runInContext(`globalThis.__g3 = {
    get state(){return state}, get setup(){return setup}, NET, ROLES,
    playCard, endTurn, netConnect, netHostStart, openCounterWindow, doCounterFromWindow,
    netSend, netPush, render, netApply, CARDS
  };`, sandbox);
  return { sandbox, game: sandbox.__g3, els, missing, elFor };
}

async function main() {
  const srv = spawn(process.execPath, [path.join(DIR, 'server.js'), String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let srvErr = '';
  srv.stderr.on('data', (d) => { srvErr += d.toString(); });

  try {
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch (_) {}
      await sleep(100);
    }

    const html = fs.readFileSync(path.join(DIR, 'game3.html'), 'utf8');
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

    console.log('\n[1] 页面加载（两个沙箱）');
    const H = loadGame(html, htmlIds);
    const G = loadGame(html, htmlIds);
    ok('房主脚本执行无异常', !!H.game.state && !!H.game.setup);
    ok('客机脚本执行无异常', !!G.game.state && !!G.game.setup);
    ok('脚本用到的 id 都在页面里', H.missing.length === 0 && G.missing.length === 0,
      [...new Set([...H.missing, ...G.missing])].join(',') || '无缺失');

    console.log('\n[1b] 服务器地址解析');
    const S = loadGame(html, htmlIds);
    S.sandbox.location.search = '?srv=' + encodeURIComponent(`ws://127.0.0.1:${PORT}/ws`) + '&code=4321';
    // 重新跑一次大厅初始化，模拟带参数打开
    vm.runInContext('netInitLobby();', S.sandbox);
    ok('?srv= 会填进服务器地址框', S.elFor('netSrv').value === `ws://127.0.0.1:${PORT}/ws`, S.elFor('netSrv').value);
    ok('?code= 会填进房号框', S.elFor('netCode').value === '4321', S.elFor('netCode').value);
    ok('显示将要连接的地址', /将连接/.test(S.elFor('netTarget').textContent), S.elFor('netTarget').textContent);

    console.log('\n[2] 建房 / 加入');
    H.game.NET.myName = '房主';
    await H.game.netConnect();
    ok('房主连上中继', H.game.NET.open);
    H.game.netSend({ t: 'create' });
    ok('拿到房号', await waitUntil(() => /^\d{4}$/.test(H.game.NET.code || '')), H.game.NET.code);

    // 房主建完房：要有「选角色 → 开始对战」的入口，且对手没进房时不能开局
    ok('等待区出现「选角色 → 开始对战」', H.elFor('waitBox').hidden === false && H.elFor('btnGotoSetup').hidden === false);
    H.game.setup.p0 = 'zhangxiang'; H.game.setup.p1 = 'yangkaidong'; H.game.setup.mode = 'human';
    H.game.netHostStart();
    await sleep(300);
    ok('对手没进房时拒绝开局', H.game.state.players.length === 0, 'players=' + H.game.state.players.length);

    G.game.NET.myName = '客机';
    await G.game.netConnect();
    G.game.netSend({ t: 'join', code: H.game.NET.code });
    ok('客机加入成功', await waitUntil(() => G.game.NET.seat === 1 && G.game.NET.code === H.game.NET.code, 5000));
    ok('房主收到对手加入', await waitUntil(() => H.game.NET.oppName === '客机', 5000), H.game.NET.oppName);
    ok('房主等待区提示可以开始了', await waitUntil(() => /对手已加入/.test(H.elFor('waitState').textContent), 3000),
      H.elFor('waitState').textContent);
    ok('客机没有「选角色」入口', G.elFor('btnGotoSetup').hidden === true);

    console.log('\n[3] 开局同步');
    H.game.setup.p0 = 'zhangxiang';
    H.game.setup.p1 = 'yangkaidong';
    H.game.setup.mode = 'human';
    H.game.netHostStart();
    ok('客机收到开局', await waitUntil(() => G.game.state.players.length === 2, 6000));
    ok('双方角色一致',
      H.game.state.players[0].role === G.game.state.players[0].role &&
      H.game.state.players[1].role === G.game.state.players[1].role,
      `${G.game.state.players[0].role} vs ${G.game.state.players[1].role}`);
    ok('客机手牌数量与房主一致',
      G.game.state.players[1].hand.length === H.game.state.players[1].hand.length &&
      G.game.state.players[0].hand.length === H.game.state.players[0].hand.length,
      `${G.game.state.players[1].hand.length}/${H.game.state.players[1].hand.length}`);
    ok('客机看到的是房主回合（不可操作）', G.game.state.current === 0 && G.game.state.players.length === 2);
    ok('名字同步', H.game.state.players[0].name === '房主' && G.game.state.players[0].name === '房主',
      G.game.state.players[0].name + '/' + G.game.state.players[1].name);

    console.log('\n[4] 反制窗口跨端');
    // 给橙方一张无懈可击 + 1 能量，让反制窗口真的有东西可点
    const hostState = H.game.state;
    hostState.players[1].hand.push({ key: 'cleanse', born: 0, isNew: false });
    hostState.players[1].energy = 1;
    hostState.busy = false;
    H.game.netPush(true);
    ok('客机同步到那张无懈可击',
      await waitUntil(() => G.game.state.players[1].hand.some((c) => c.key === 'cleanse'), 4000));

    const orangeHandBefore = H.game.state.players[1].hand.length;
    H.game.__executed = false;
    H.game.openCounterWindow(0, { key: 'quick' }, () => { H.game.__executed = true; }, 0);
    ok('客机弹出反制窗口', await waitUntil(() => !!(G.game.state.counterWindow && G.game.state.counterWindow.active), 4000));
    ok('房主处于等待态', !!(H.game.state.counterWindow && H.game.state.counterWindow.remoteWait));

    G.game.doCounterFromWindow('wuxie');
    ok('房主收到反制并结算',
      await waitUntil(() => !H.game.state.counterWindow && H.game.state.logs.some((l) => /反制成功/.test(l)), 5000),
      (H.game.state.logs.slice(-2).join(' | ')));
    ok('原牌被抵消（未执行）', H.game.__executed === false);
    ok('客机手牌少了一张（反制消耗）',
      await waitUntil(() => G.game.state.players[1].hand.length === orangeHandBefore - 1, 4000),
      `${orangeHandBefore} → ${G.game.state.players[1].hand.length}`);

    console.log('\n[5] 回合交接');
    H.game.endTurn();
    ok('客机接管回合', await waitUntil(() => G.game.state.current === 1, 6000), 'current=' + G.game.state.current);
    ok('客机能量已刷新', await waitUntil(() => G.game.state.players[1].energy > 0, 3000), '能量 ' + G.game.state.players[1].energy);

    console.log('\n[6] 客机出牌回流');
    const gs = G.game.state;
    const affordable = gs.players[1].hand.findIndex((c) => {
      const def = G.game.CARDS ? G.game.CARDS[c.key] : null;
      return def && def.cost <= gs.players[1].energy && !c.sealed;
    });
    const handBefore = gs.players[1].hand.length;
    if (affordable >= 0) {
      G.game.playCard(affordable);
      await sleep(600);
      ok('房主看到客机手牌减少', H.game.state.players[1].hand.length < handBefore,
        `${handBefore} → ${H.game.state.players[1].hand.length}`);
      ok('双方血量一致',
        H.game.state.players[1].hp === G.game.state.players[1].hp &&
        H.game.state.players[0].hp === G.game.state.players[0].hp,
        `${H.game.state.players[0].hp}:${H.game.state.players[1].hp}`);
    } else {
      ok('客机有可出的牌（跳过）', false, '手牌 ' + gs.players[1].hand.map((c) => c.key).join(','));
    }

    console.log('\n[7] 掉线');
    G.sandbox.__g3.NET.ws.close();
    ok('房主收到对手离开', await waitUntil(() => H.game.NET.on === false, 6000));

    console.log('\n' + (failed ? `有 ${failed} 项失败` : '全部通过'));
  } catch (e) {
    failed++;
    console.error('\n测试异常：', e && e.stack || e);
  } finally {
    if (srvErr.trim()) console.error(srvErr.trim());
    srv.kill('SIGKILL');
    process.exit(failed ? 1 : 0);
  }
}

main();
