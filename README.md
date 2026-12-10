# Ricardo 资源包（已按游戏分文件夹整理）

入口：用浏览器打开根目录的 `index.html`，「选择游戏」里点进去即可。

## 目录结构

```
Ricardo/
├── index.html                 首页（游戏选择弹窗 + 音乐播放器）
├── avatar.png                 首页头像 / 主视觉
├── Handwrittenbefore.mp3      首页默认播放的曲子
├── Anchored.mp3               首页音乐列表：搁浅
├── FireworksCool.mp3          首页音乐列表：烟花易冷
├── game1/
│   ├── game1.html             Game 1 · 启程
│   └── music.mp3              该游戏的背景音乐
├── game2/
│   └── game2.html             Game 2 · 迷境（无外部依赖）
├── game3/
│   ├── game3.html             Game 3 · 深渊
│   └── oneclick.mp3           该游戏的点击音效
└── game4/                     Game 4 · 苍穹（已改造成可联机）
    ├── game4.html             页面：大厅 / 单机同屏 / 联机对局
    ├── physics.js             共用物理规则（浏览器与服务端同一份）
    ├── server.js              联机服务端：node server.js 后开 http://本机IP:8080/game4.html
    ├── test-online.js         联机自测
    ├── test-client.js         客户端自测
    └── 联机说明.md            启动、玩法、实现要点
```

每个游戏文件夹都是自包含的：它需要的音频就在同一个文件夹里，路径仍是相对路径，
单独把某个 `gameN/` 文件夹拷走也能正常打开（`game4/` 额外需要 Node 才能联机）。

## 动过的路径

- `index.html` 里四个游戏链接改为 `gameN/gameN.html`（原为 `gameN.html`）。
- `game1/game1.html` 里「音乐播放失败」的提示文案由 `game.html` 改为 `game1.html`。
- `game4/` 改造成联机版（见下），其余 HTML 内容未改动；音频引用（`music.mp3`、`oneclick.mp3`、首页各 mp3）保持原样。

## Game 4 联机

`game4/` 里多了 `physics.js`、`server.js` 和自测脚本。要联机：

```bash
cd game4 && node server.js
```

然后两台设备打开终端打印的 `http://本机IP:8080/game4.html`：一人「创建房间」拿房号，一人「加入房间」。
不想开服务端也能用大厅里的「单机同屏」按原方式玩。细节见 `game4/联机说明.md`。

## 原包里本来就缺的东西

- `game5.html`：首页有「Game 5 · 终焉」入口，但压缩包里没有这个文件，点开是空页。
  入口保留未删，补上文件后放到 `game5/game5.html` 即可用。
- `HomeOneclick.mp3`：首页点击音效引用，压缩包里没有，所以首页点击是静音的（不影响其它功能）。
