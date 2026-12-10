/*
 * physics.js — 磁力推球 · 极性对决 共用物理核心
 * 浏览器（<script>，全局 MagnetPhysics）与 Node 服务端（require）共用同一份规则，
 * 保证单机同屏和联机对局的物理完全一致。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MagnetPhysics = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var W = 940, H = 620;
  var GOAL_H = 200;
  var GOAL_TOP = (H - GOAL_H) / 2;
  var GOAL_BOTTOM = GOAL_TOP + GOAL_H;

  var CFG = {
    playerR: 19,
    ballR: 13,
    playerAccel: 2000,
    playerDamp: 6.5,
    dashImpulse: 900,
    dashCooldown: 1.0,
    dashDuration: 0.18,
    ballDamp: 1.8,
    magnetRange: 165,
    magnetForce: 1250,
    playerMass: 7,
    dashMass: 20,
    ballMass: 1,
    hitRestBall: 0.6,
    hitRestPlayer: 0.5,
    wallRest: 0.82,
    scoreToWin: 3
  };

  var COL = {
    p1: { main: '#4da3ff', light: '#a9d6ff', rgb: '77,163,255' },
    p2: { main: '#ff9646', light: '#ffd0a3', rgb: '255,150,70' },
    attract: '110,190,255',
    repel: '255,95,125'
  };

  var KEYMAPS = [
    { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', polar: 'KeyQ', dash: 'KeyE' },
    { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', polar: 'Slash', dash: 'Period' }
  ];

  function createPlayer(x, y, opts) {
    return {
      x: x, y: y, vx: 0, vy: 0,
      r: CFG.playerR,
      color: opts.color,
      light: opts.light,
      rgb: opts.rgb,
      polar: 1,
      dashCd: 0,
      dashTime: 0,
      mass: CFG.playerMass
    };
  }

  function createMatch() {
    return {
      players: [
        createPlayer(150, H / 2, { color: COL.p1.main, light: COL.p1.light, rgb: COL.p1.rgb }),
        createPlayer(W - 150, H / 2, { color: COL.p2.main, light: COL.p2.light, rgb: COL.p2.rgb })
      ],
      ball: { x: W / 2, y: H / 2, vx: 0, vy: 0, r: CFG.ballR },
      scores: [0, 0],
      freeze: 0.7,
      pendingReset: false,
      message: '',
      messageColor: '#fff',
      gameOver: false,
      winner: -1,
      time: 0,
      serveDir: 1,
      round: 0
    };
  }

  function resetPositions(m) {
    var p1 = m.players[0], p2 = m.players[1];
    p1.x = 150; p1.y = H / 2; p1.vx = p1.vy = 0;
    p2.x = W - 150; p2.y = H / 2; p2.vx = p2.vy = 0;
    p1.polar = p2.polar = 1;
    p1.dashCd = p2.dashCd = 0;
    p1.dashTime = p2.dashTime = 0;
    p1.mass = p2.mass = CFG.playerMass;
    var b = m.ball;
    b.x = W / 2; b.y = H / 2;
    b.vx = m.serveDir * 90;
    b.vy = (Math.random() - 0.5) * 140;
    m.freeze = 0.7;
  }

  function doScore(m, who, ev) {
    m.scores[who]++;
    if (ev) ev.push({ type: 'score', who: who, x: m.ball.x, y: m.ball.y });
    m.round++;
    if (m.scores[who] >= CFG.scoreToWin) {
      m.gameOver = true;
      m.winner = who;
      m.message = '';
      if (ev) ev.push({ type: 'win', who: who });
      return;
    }
    m.message = who === 0 ? 'P1 得分' : 'P2 得分';
    m.messageColor = who === 0 ? COL.p1.main : COL.p2.main;
    m.freeze = 1.25;
    m.pendingReset = true;
    m.serveDir = who === 0 ? 1 : -1;
  }

  function canAct(m) {
    return !m.gameOver && m.freeze <= 0;
  }

  function requestPolar(m, index, ev) {
    if (!canAct(m)) return false;
    var p = m.players[index];
    p.polar *= -1;
    if (ev) ev.push({ type: 'polar', i: index, polar: p.polar });
    return true;
  }

  function requestDash(m, index, mv, ev) {
    if (!canAct(m)) return false;
    var p = m.players[index];
    if (p.dashCd > 0) return false;
    var dx = mv && mv.x ? mv.x : 0;
    var dy = mv && mv.y ? mv.y : 0;
    if (dx === 0 && dy === 0) {
      var s = Math.hypot(p.vx, p.vy);
      if (s > 10) { dx = p.vx / s; dy = p.vy / s; }
      else { dx = index === 0 ? 1 : -1; dy = 0; }
    }
    var l = Math.hypot(dx, dy);
    if (l > 1) { dx /= l; dy /= l; }
    p.vx += dx * CFG.dashImpulse;
    p.vy += dy * CFG.dashImpulse;
    p.dashTime = CFG.dashDuration;
    p.dashCd = CFG.dashCooldown;
    if (ev) ev.push({ type: 'dash', i: index });
    return true;
  }

  function collide(a, b, ma, mb, rest) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var dist = Math.hypot(dx, dy);
    var minD = a.r + b.r;
    if (dist === 0 || dist >= minD) return;
    var nx = dx / dist, ny = dy / dist;
    var invA = 1 / ma, invB = 1 / mb;
    var invSum = invA + invB;
    var overlap = minD - dist;
    a.x -= nx * overlap * (invA / invSum);
    a.y -= ny * overlap * (invA / invSum);
    b.x += nx * overlap * (invB / invSum);
    b.y += ny * overlap * (invB / invSum);
    var rvx = b.vx - a.vx, rvy = b.vy - a.vy;
    var vn = rvx * nx + rvy * ny;
    if (vn > 0) return;
    var j = -(1 + rest) * vn / invSum;
    a.vx -= j * nx * invA;
    a.vy -= j * ny * invA;
    b.vx += j * nx * invB;
    b.vy += j * ny * invB;
  }

  /**
   * 推进一个物理步。
   * @param m      对局状态（createMatch 产物）
   * @param dt     秒（建议 ≤ 1/30）
   * @param inputs [{x,y},{x,y}] 归一化移动方向，长度 ≤ 1
   * @param ev     事件数组（可选）：score / win / dash / polar
   */
  function step(m, dt, inputs, ev) {
    ev = ev || [];
    if (!(dt > 0)) return ev;
    m.time += dt;
    if (m.gameOver) return ev;

    if (m.freeze > 0) {
      m.freeze -= dt;
      if (m.freeze <= 0 && m.pendingReset) {
        m.pendingReset = false;
        m.message = '';
        resetPositions(m);
      }
      return ev;
    }

    var players = m.players, ball = m.ball, i, p;

    for (i = 0; i < players.length; i++) {
      p = players[i];
      var mv = (inputs && inputs[i]) || { x: 0, y: 0 };
      var ix = mv.x || 0, iy = mv.y || 0;
      var l = Math.hypot(ix, iy);
      if (l > 1) { ix /= l; iy /= l; }
      p.vx += ix * CFG.playerAccel * dt;
      p.vy += iy * CFG.playerAccel * dt;
      var damp = Math.exp(-CFG.playerDamp * dt);
      p.vx *= damp; p.vy *= damp;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.dashTime > 0) p.dashTime -= dt;
      if (p.dashCd > 0) p.dashCd -= dt;
      p.mass = p.dashTime > 0 ? CFG.dashMass : CFG.playerMass;
    }

    for (i = 0; i < players.length; i++) {
      p = players[i];
      var dx = ball.x - p.x, dy = ball.y - p.y;
      var dist = Math.hypot(dx, dy);
      if (dist > 0.5 && dist < CFG.magnetRange) {
        var effDist = Math.max(dist, 42);
        var falloff = Math.max(0, 1 - effDist / CFG.magnetRange);
        var strength = CFG.magnetForce * falloff;
        var ux = dx / dist, uy = dy / dist;
        var sign = p.polar === 1 ? -1 : 1;
        ball.vx += ux * sign * strength * dt;
        ball.vy += uy * sign * strength * dt;
      }
    }

    var bd = Math.exp(-CFG.ballDamp * dt);
    ball.vx *= bd; ball.vy *= bd;
    var bs = Math.hypot(ball.vx, ball.vy);
    if (bs > 1500) { ball.vx *= 1500 / bs; ball.vy *= 1500 / bs; }
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;

    for (i = 0; i < players.length; i++) collide(players[i], ball, players[i].mass, CFG.ballMass, CFG.hitRestBall);
    collide(players[0], players[1], players[0].mass, players[1].mass, CFG.hitRestPlayer);

    var r = CFG.wallRest;
    if (ball.y - ball.r < 0) { ball.y = ball.r; ball.vy = Math.abs(ball.vy) * r; }
    if (ball.y + ball.r > H) { ball.y = H - ball.r; ball.vy = -Math.abs(ball.vy) * r; }

    var inGoalBand = ball.y > GOAL_TOP && ball.y < GOAL_BOTTOM;
    if (!inGoalBand) {
      if (ball.x - ball.r < 0) { ball.x = ball.r; ball.vx = Math.abs(ball.vx) * r; }
      if (ball.x + ball.r > W) { ball.x = W - ball.r; ball.vx = -Math.abs(ball.vx) * r; }
    }

    for (i = 0; i < players.length; i++) {
      p = players[i];
      if (p.x < p.r) { p.x = p.r; if (p.vx < 0) p.vx *= -0.3; }
      if (p.x > W - p.r) { p.x = W - p.r; if (p.vx > 0) p.vx *= -0.3; }
      if (p.y < p.r) { p.y = p.r; if (p.vy < 0) p.vy *= -0.3; }
      if (p.y > H - p.r) { p.y = H - p.r; if (p.vy > 0) p.vy *= -0.3; }
    }

    if (ball.y > GOAL_TOP && ball.y < GOAL_BOTTOM) {
      if (ball.x < 0) { doScore(m, 1, ev); return ev; }
      if (ball.x > W) { doScore(m, 0, ev); return ev; }
    }
    return ev;
  }

  return {
    W: W, H: H,
    GOAL_H: GOAL_H, GOAL_TOP: GOAL_TOP, GOAL_BOTTOM: GOAL_BOTTOM,
    CFG: CFG, COL: COL, KEYMAPS: KEYMAPS,
    createMatch: createMatch,
    resetPositions: resetPositions,
    requestPolar: requestPolar,
    requestDash: requestDash,
    step: step,
    canAct: canAct
  };
});
