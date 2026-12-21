# 短线市场好坏 · 情绪温度计（嵌入式小组件）

单文件、零依赖（无 CDN、无框架）的「短线市场好坏」组件。默认已经接通复盘吧自己的
`GET /api/market/sentiment`；在其他网站使用时可改 `CONFIG` 指向你的接口，或用本机 AKShare 桥降级。

## 文件清单

| 文件 | 作用 |
| --- | --- |
| `web/market-sentiment-widget.html` | 组件本体：内联 CSS + JS，所有配置都在文件里的 `CONFIG` |
| `src/core/market_sentiment.py` | 复盘吧后端：从本地库算七项原始指标 + 近 9 日序列 |
| `src/server/app.py` | 新增 `GET /api/market/sentiment?date=&days=&window=` |
| `tools/sentiment_bridge.py` | 可选：AKShare → JSON 桥（浏览器不能直接 import akshare） |
| `tests/test_market_sentiment.py` | 后端口径单测（离线合成小库） |

## 快速预览

- **在复盘吧里用**：启动 `start.bat` / `python start.py` 后打开
  `http://127.0.0.1:8766/static/market-sentiment-widget.html`，读取真实本地库，同源 API 不需要改任何配置。
- **直接双击 HTML**：`file://` 下自动使用内置示例数据（醒目显示「示例数据」），不请求网络。
- **临时指定数据源**：`?source=api`、`?source=akshare`、`?source=zzshare`、`?source=mock`、`?mock=1`。
- **强制主题**：`?theme=light` / `?theme=dark`；不传则跟随系统 `prefers-color-scheme`。

## 嵌入示例（iframe + 自适应高度）

组件按 iframe 设计：内容高度变化时向父页面发消息，同时同源时也会直接改 `frameElement.style.height`。

```html
<div id="market-sentiment-widget">
  <iframe id="ms-frame"
          src="/static/market-sentiment-widget.html"
          title="短线市场好坏"
          style="display:block;width:100%;height:860px;border:0;background:transparent"
          loading="lazy"></iframe>
</div>
<script>
(function () {
  var frame = document.getElementById('ms-frame');
  window.addEventListener('message', function (e) {
    // 跨域部署时把 '*' 换成你的组件域名；同源也可以校验 e.origin === location.origin
    if (e.source !== frame.contentWindow) return;
    if (e.data && e.data.type === 'market-sentiment:resize') {
      frame.style.height = (e.data.height + 2) + 'px';
    }
  });
  // 可选：让组件跟随宿主页面主题（复盘吧有手动深浅切换时）
  frame.addEventListener('load', function () {
    var theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    frame.contentWindow.postMessage({ type: 'market-sentiment:theme', theme: theme }, '*');
  });
})();
</script>
```

- 宿主页面必须监听 `market-sentiment:resize`，把 `height` 写回 iframe；否则跨域 iframe 只能滚动。
- 子页面监听 `{type:'market-sentiment:theme', theme:'light'|'dark'|'auto'}`；不传或传 `auto` 时按系统主题。
- 复盘吧自身已经是 `/static` 静态挂载，所以 `src="/static/market-sentiment-widget.html"` 直接可用；
  也可把 iframe 放到左/右栏之外的通栏位置。当前版本**没有**擅自改动现有页面布局。

## 数据源与 `CONFIG`

打开 HTML，搜索 `const CONFIG = {`。优先级：`api`（你的后端）→ `akshare`（本机桥）→ `zzshare`（可选）→ `mock`（仅预览）。

| 字段 | 说明 |
| --- | --- |
| `dataSource` | `'auto'`（默认按顺序降级）/ `'api'` / `'akshare'` / `'zzshare'` / `'mock'` |
| `date` | `''` = 最新交易日；或 `'YYYY-MM-DD'`（休市日由后端落到上一交易日） |
| `previewMockOnFile` | `file://` 直接打开时用示例数据预览（默认 `true`） |
| `previewMockPaths` | 无后端的静态预览路径前缀，默认 `['/static-html/']`（WorkBuddy 直接预览 HTML 时命中，展示示例数据）；部署到自己的站点后不会命中 |
| `allowMockWhenUnconfigured` | 非 file:// 且一个源都没配时，是否自动落 mock；正式上线保持 `false` |
| `lookbackDays` | 请求天数，默认 9（= 5 日展示 + 前 4 日给 MA5 做平滑） |
| `amountWindow` | 成交额分位窗口，默认 60 个交易日 |
| `api.baseUrl` | 同源留空；跨域填 `https://your-site.com`，并让后端允许该来源 CORS |
| `api.endpoint` | 接口路径，默认 `/api/market/sentiment`；用 `{date}`/`{days}`/`{window}` 占位 |
| `api.method` / `api.headers` / `api.timeoutMs` | 默认 GET / JSON / 9 秒 |
| `api.responsePath` | 收到 JSON 后先降到这一层，如 `{code:0,data:{...}}` 填 `'data'` |
| `api.daysPath` | days 数组在响应里的路径；响应本身就是数组时留空 `''` |
| `api.map.root` / `api.map.day` | 字段重命名（见下） |
| `akshare.bridgeUrl` | 本机桥地址，默认 `http://127.0.0.1:8799/api/market/sentiment` |
| `zzshare.*` | 可选；字段骨架已留，`enabled` 默认 `false` |

### 接口最小 JSON 契约（推荐让后端返回原始指标）

```json
{
  "date": "2026-12-18",
  "asOf": "2026-12-18 15:00",
  "isIntraday": false,
  "source": "我的行情库",
  "days": [
    {
      "date": "2026-12-18",
      "amountYi": 16500, "amountPercentile": 72.0,
      "limitUp": 66, "limitDown": 7, "broken": 14,
      "brokenRate": 17.5,
      "maxBoardMain": 6, "maxBoardTech": 2,
      "prevLimitUpAvgPct": 1.9, "prevBoardPromotePct": 42.9,
      "prevBoardCount": 7, "promotedCount": 3,
      "premiumCovered": 62, "premiumTotal": 63,
      "topBoardBroke": false, "topBoardName": "航天发展", "topBoardHeight": 5,
      "prevBoardPerfByHeight": [{"height": 2, "count": 6, "avgPct": 1.2}],
      "ladder": [{"height": 1, "count": 48}, {"height": 2, "count": 11}],
      "firstBoardClusters": [{"theme": "机器人", "count": 7}]
    }
  ]
}
```

- `days` 按日期升序，建议返回 9 天（`lookbackDays` = `smoothing.window + displayDays - 1` 以上），至少 1 天。
- 七项指标必需：`amountPercentile`（成交额分位，若只给 `amountYi` 无法由组件反推 60 日分位）、
  `limitUp`、`limitDown`、`broken`（或直接给 `brokenRate`）、`maxBoardMain`、`prevLimitUpAvgPct`、`prevBoardPromotePct`。
- 缺失项不会当 0 处理：该项显示「—」，不参与加权，剩余权重自动重新归一化；五项信号所需的辅助字段缺失时对应信号不触发。
- `topBoardBroke`（昨日最高板今日断板）、`prevBoardPerfByHeight`（高标 A 杀判断）、`ladder`（中位梯队断层）、
  `firstBoardClusters`（首板集群）用于状态/信号；`brokenRate` 缺失时会用 `broken / (limitUp + broken)` 自动补。
- `isIntraday: true` 时界面显示「盘中估算」徽标和提示条；`asOf` 显示为「数据截至 …」。

### 字段改名 / 单位换算

`api.map.day` 的格式：`canonicalName: '原始字段路径'` 或 `{ path: 'a.b', scale: 1e-8, offset: 0 }`；
没写的字段默认按同名取值，写 `null` 或 `''` 表示忽略。

```js
// 你的接口返回 { code:0, data:{ tradeDate, list:[{ tradeDate, turnover(元), ztCount, dtCount, zbCount, ... }] } }
CONFIG.api.responsePath = 'data';
CONFIG.api.daysPath = 'list';
CONFIG.api.map.root = { date: 'tradeDate', asOf: 'asOfTime' };
CONFIG.api.map.day = {
  date: 'tradeDate',
  amountYi: { path: 'turnover', scale: 1e-8 },   // 元 → 亿元
  limitUp: 'ztCount',
  limitDown: 'dtCount',
  broken: 'zbCount',
  maxBoardMain: 'maxBoard',
  prevLimitUpAvgPct: 'prevPremium',
  prevBoardPromotePct: { path: 'promoteRate', scale: 100 }, // 0.42 → 42%
  firstBoardClusters: 'clusters'                 // [{ theme, count }]
  // 其余字段同理；不写的按 canonicalName 同名取
};
```

### 复盘吧后端接口

`GET /api/market/sentiment?date=YYYY-MM-DD&days=9&window=60`

- 口径全部集中在 `src/core/market_sentiment.py` 顶部注释；
- 最新交易日跌停池缺失时，接口会 best-effort 补拉一次（失败不影响其他指标）；
- 最高连板分为 `maxBoardMain`（主板非 ST）和 `maxBoardTech`（创/科），不跨制度比较；
- 首板集群取 `leader_result` 里当日首板封板股按题材分组、≥2 家、最多 12 个；
- 返回字段与上面 JSON 一致（`source` 为「复盘吧 · 本地行情库」）。改阈值/权重只改前端 `CONFIG`，不用重启后端。

## 阈值、权重与状态机（全部在 `CONFIG.thresholds` / `weights` / `positions` / `ui`）

| 配置 | 默认值 / 含义 |
| --- | --- |
| `weights` | 七项各 1（等权）；改任意正数即按权重归一化 |
| `thresholds.*.points` | `[[原始值, 得分], ...]` 分段线性插值；可任意加减控制点做回测 |
| `thresholds.limitDown` | `>10 家`：加权总分再扣 5；`>20 家`：总分封顶 50（`severeAbove/severePenalty/hardCapAbove/hardCapScore`） |
| `thresholds.maxBoard` | `overheatAbove: 7`：>7 板且炸板率较前日上升时，最高板得分封顶为 7 板分 |
| `thresholds.smoothing` | `window: 5` 温度分取 5 日均线；`displayDays: 5` 趋势展示最近 5 日 |
| `thresholds.states` | `iceMax:30` / `repairMax:50` / `activeMax:70`；`weakBelowRepair:'ebb'`（30–50 且均线未向上默认算退潮，可改 `'ice'`）；`climaxDivergence`（>70 时炸板率 >25% 或跌停增加 → 转分歧减仓）；`decline`（温度下降+跌停增加+高标 A 杀 → 退潮空仓） |
| `thresholds.signals` | 机会：冰点回升（<30→>40）、新题材首板集群（≥5 家）、溢价转正、跌停收敛；风险：高温分歧（>75 且炸板率>25%）、最高板断板+中位断层、跌停单日增加 >5；`maxPerGroup: 3` |
| `positions` | `empty` 空仓 / `light` ≤3成 / `half` 半仓 / `normal` 正常仓位 / `reduce` 减仓 的文案与顺序 |
| `ui.scoreBands` | 指标条/分数配色分界 `[35,55,75]`（仅视觉） |
| `ui.stateCopy` | 各状态结论句；改文案不用动逻辑 |

状态机顺序：先判断退潮三条件（温度 5 日均线下降 + 跌停增加 + 高标 A 杀；高标 A 杀 = 昨日 ≥3 板今日均涨幅 ≤ -3%，缺失时用最高板断板兜底）→ >70 高潮（炸板率 >25% 或跌停增加则转分歧、减仓）→ 50–70 活跃 → 30–50 且 5 日均线向上为修复，否则按 `weakBelowRepair` → <30 冰点。

## 降级、缓存与错误态

- 请求顺序 `api` → `akshare` → `zzshare`；全部失败时：
  - 有上一次成功数据（内存或 `localStorage[CONFIG.cacheKey]`）→ **保留数据并渲染**，顶部显示「数据源不可用」徽标 + 琥珀色提示条（含缓存时间、失败原因、重试按钮）；
  - 没有任何缓存 → 整页错误态「数据源不可用」+ 具体原因 + 「重试」/「载入示例预览」。
- `localStorage` 只保存**真实接口**成功返回的规范化 payload；示例数据绝不入缓存。
- 示例数据任何时候都带「示例数据」徽标和提示条，不会伪装成实时行情。
- 盘中（`isIntraday`）时显示「盘中估算」徽标与提示：成交额、炸板率、晋级率、昨日涨停溢价等收盘后才稳定。

## AKShare 降级桥（可选）

AKShare 是 Python 库，纯 HTML 无法直接 import，所以用 `tools/sentiment_bridge.py` 暴露成 JSON：

```bash
# 先预热（首次冷启动要拉多个交易日，较慢；预热后启动很快）
python tools/sentiment_bridge.py --warm --days 9
# 启动，监听 http://127.0.0.1:8799
python tools/sentiment_bridge.py
# 健康检查 / 预览
curl http://127.0.0.1:8799/health
curl "http://127.0.0.1:8799/api/market/sentiment?days=9&window=60"
```

说明与近似口径（界面/响应里的 `source`、`note` 会注明）：

- 涨停/炸板/跌停/昨日涨停池分别来自 `stock_zt_pool_em`、`stock_zt_pool_zbgc_em`、`stock_zt_pool_dtgc_em`、`stock_zt_pool_previous_em`；
- 首板集群用 `所属行业` 近似（AKShare 涨停池没有题材概念）；
- 成交额用「上证指数 + 深证成指」日线成交额代理；若东财指数接口不可用（部分网络环境会失败），成交额返回 `null`，组件按缺项剔除，不编造；
- 缓存文件默认 `%TEMP%/fupanba_sentiment_bridge_cache.json`（可用环境变量 `SENTIMENT_BRIDGE_CACHE` 改路径）；只监听 `127.0.0.1`，响应带 `Access-Control-Allow-Origin: *`；
- 桥没启动或页面是 HTTPS 时，`http://127.0.0.1:8799` 会被拦截，组件会正常走到错误态/缓存态。

### zzshare（可选，只留适配骨架）

`CONFIG.zzshare` 已预留 `market_sentiment` / `sentiment_trend` 两个端点、`responsePath`、`daysPath`、`map.root/day/trend`。
需要注意：zzshare 是 Python SDK，不是浏览器可直接访问的 REST；要使用时请把它（或你的代理）暴露成 JSON，再按实际返回填写 `zzshare.map` 字段名。
`sentiment_trend` 目前只用最后一个点的日期/时间更新「数据截至」与盘中估算标记，不参与七项指标打分；`zzshare` 默认 `enabled: false`，未用真实 zzshare 账号验证字段，接入时请先 `curl` 核对。

## 复盘吧内的接入备注

- `src/server/app.py` 的 `/api/market/sentiment` 是新增接口；`web/` 已被 `app.mount('/static', WEB_DIR)` 静态挂载，打包配置也已包含 `web` 目录。
- 生产/公网部署时：
  - 建议给组件 iframe 设置 `loading="lazy"`，并在外层容器给 `min-height`（首帧消息回来前不跳动）；
  - 如果组件与后端不同源，后端需要允许你的站点来源的 CORS（FastAPI 可用 `CORSMiddleware`），并给 `CONFIG.api.baseUrl` 填后端域名；
  - 复盘吧若启用 Basic Auth（`TH_AUTH`），同源 iframe 会带上认证，跨域时需自行处理接口鉴权（`CONFIG.api.headers`）。
- 需要「复制/导出/回测」时：阈值、权重、文案都在 `CONFIG`；可把不同方案复制成不同 `CONFIG` 版本对比，但不要把阈值写回渲染逻辑。

## 自测

```bash
pytest tests/test_market_sentiment.py -q
# 手动核对真实数据
curl "http://127.0.0.1:8766/api/market/sentiment?date=2026-12-18&days=9&window=60"
```
