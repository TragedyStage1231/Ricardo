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
└── game4/
    └── game4.html             Game 4 · 星轨弹射（无外部依赖）
```

每个游戏文件夹都是自包含的：它需要的音频就在同一个文件夹里，路径仍是相对路径，
单独把某个 `gameN/` 文件夹拷走也能正常打开。

## 动过的路径

- `index.html` 里四个游戏链接改为 `gameN/gameN.html`（原为 `gameN.html`）。
- `game1/game1.html` 里「音乐播放失败」的提示文案由 `game.html` 改为 `game1.html`。
- 其余 HTML 内容未改动，音频引用（`music.mp3`、`oneclick.mp3`、首页各 mp3）保持原样。

## 原包里本来就缺的东西

- `game5.html`：首页有「Game 5 · 终焉」入口，但压缩包里没有这个文件，点开是空页。
  入口保留未删，补上文件后放到 `game5/game5.html` 即可用。
- `HomeOneclick.mp3`：首页点击音效引用，压缩包里没有，所以首页点击是静音的（不影响其它功能）。
