# 复盘吧 · 设计系统（Apple iOS 深色座舱）

## 设计哲学
克制的高级感：靠材质、圆角、间距、留白建立层次，避免霓虹与重渐变。
数据优先：装饰服务于阅读效率。中国市场语义色：红=涨/强势，绿=跌/弱势。

## 色彩 Token
- 背景三层：`#000000`(最底) → `#1c1c1e`(面板) → `rgba(28,28,30,.65)`(玻璃卡片)
- 文字三层：`#f5f5f7` / `#a1a1a6` / `#6e6e73`
- 语义：红 `#ff3b30`（涨/主线/达标）、绿 `#34c759`（跌）、橙 `#ff9f0a`（人工干预/警示）、蓝 `#0a84ff`（链接）
- 玻璃描边：`rgba(255,255,255,.08)`

## 字体
`-apple-system, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif`
数字一律 `font-variant-numeric: tabular-nums`（等宽对齐）。

## 间距（4pt 网格）
4 / 8 / 12 / 16 / 20 / 24 / 32

## 圆角
sm 10 / md 16 / lg 22 / 胶囊 999

## 动效（非线性，只动 transform/opacity）
- `--ease-expo: cubic-bezier(.16,1,.3,1)`（入场/位移）
- `--ease-spring: cubic-bezier(.34,1.56,.64,1)`（弹入/按压反馈）
- 数字滚动、卡片级联入场、Tab 指示器滑动用 anime.js
- `prefers-reduced-motion` 时关闭位移动画，仅保留透明度过渡

## 组件
玻璃卡片（blur 20 + saturate 180%）、胶囊按钮、红色龙标 badge、毛玻璃查询弹窗。
