/* ThemeHunter 操作台前端（Vanilla JS + anime.js） */
const $ = (id) => document.getElementById(id);
const state = {
  date: "",            // 实际使用的交易日（休市日会被后端回退到上一交易日）
  requestedDate: "",   // 用户在日期框里选的日期（可能休市）
  dayInfo: null,       // /api/day 返回：是否休市、实际数据日
  themes: [],
  leaders: [],
  activeTheme: null,
  iso: null,           // 独立个股题材数据，视图来回切换时要重渲染
  view: "zt",          // zt=涨停题材 / burst=爆量题材 / dragon=爆量龙
  burstMult: 2,        // 爆量档位：2 或 3（纯前端切换，不发请求）
  burst: null,         // /api/volume/surge 原始 payload
  burstTheme: null,
  dragons: null,       // /api/volume/dragons 原始 payload
  dragonDate: null,    // 左栏选中的命中日期（null=全部）
  dragonOnlyStrong: false,  // 只看筹码分≥60 的强筹码
  dragonSort: "chip",       // 爆量龙排序：chip=按筹码分降序 / count=原顺序（触发次数）
  fb: null,                 // /api/volume/firstboard 原始 payload（首板·强筹码）
  fbDate: null,             // 首板强筹当前查看的日期
  fbOnlyStrong: false,      // 首板强筹：只看筹码分≥60
  overnight: null,     // /api/overnight/orders 原始 payload
  overnightSort: "amount",  // amount=按隔夜单金额 / ratio=按占流通市值比
  overnightMinAmt: 1e7,     // 金额门槛（元），0=全部；默认 1000 万
  overnightMinRatio: 0.1,   // 占比门槛（%），0=全部；默认 0.1%
  limitdown: null,          // /api/limitdown 原始 payload
  ldDays: null,             // 左栏选中的连跌停档（null=全部）
  ldExcludeST: false,       // 排除 ST（ST 连跌停常把冰点误触）
  notes: null,         // {date, day, themes:{}, stocks:{}, count}
  noteScope: "day",    // day | theme | stock
  noteKey: "",         // 当前 scope 对应的题材名 / 股票代码
  noteStock: null,     // {code, name}：点表格行选中的个股
  noteTimer: null,
  noteOpen: false,     // 笔记区是否展开（记 localStorage）
  noteAutoOpened: false,  // 只在首次渲染时按「有没有笔记」自动展开一次
  leaderSort: "zt_time",  // 龙头梯队默认按涨停时间（早的在前）；null=龙序(final_rank+分组)
  leaderSortDir: 1,    // 自定义排序方向：1 升序 / -1 降序
  leaderFilter: null,  // 连板筛选：null=全部 / 1=首板 / 2=2板 / 3=3板 / 4=4板 / 5=5板 …（全部展开，不合并）
  leaderMvMin: null,   // 流通市值下限（亿），null=不限
  leaderMvMax: null,   // 流通市值上限（亿），null=不限
  leaderExclude: { st: false, gem: false, star: false, bj: false },  // 勾选=排除该类
};

const HOLIDAY_KIND = { weekend: "周末", holiday: "节假日" };

/* ---------- 设备判断 ---------- */
/* 用 CSS 媒体查询而不是 UA：iPad 横屏、桌面浏览器缩窗口都能正确切换 */
const isNarrow = () => window.matchMedia("(max-width: 720px)").matches;
const isTouch = () => window.matchMedia("(hover: none) and (pointer: coarse)").matches;

/* 本地日期（不能用 toISOString：那是 UTC，东八区凌晨会退一天） */
function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* ---------- 主题切换（浅色/深色，Apple 式） ---------- */
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  $("btnTheme").textContent = theme === "dark" ? "☀" : "☾";
  localStorage.setItem("theme", theme);
}
function initTheme() {
  applyTheme(localStorage.getItem("theme") || "dark");
}
function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme");
  applyTheme(cur === "dark" ? "light" : "dark");
}

/* ---------- 动画封装（anime.js，非线性） ---------- */
const A = {
  stagger(elements) {
    if (!elements || !elements.length) return;
    const list = [...elements];
    /* 兜底：标签页在后台/被遮挡时 rAF 会被暂停，动画卡在 opacity:0，
       切回来之前内容一直"消失"。超时后清掉内联样式，保证最终一定可见。 */
    const guard = setTimeout(() => {
      list.forEach((el) => { el.style.opacity = ""; el.style.transform = ""; });
    }, Math.min(480 + list.length * 30 + 500, 4000));
    if (typeof anime === "undefined") { clearTimeout(guard); return; }
    anime({
      targets: elements,
      translateY: [12, 0],
      opacity: [0, 1],
      duration: 480,
      delay: anime.stagger(30),
      easing: "easeOutExpo",
      complete: () => clearTimeout(guard),
    });
  },
  pulse(el) {
    if (typeof anime === "undefined" || !el) return;
    anime({ targets: el, scale: [1, 1.05, 1], duration: 380, easing: "easeOutQuad" });
  },
  number(el, to) {
    if (typeof anime === "undefined") { el.textContent = to; return; }
    const from = parseFloat(el.textContent) || 0;
    anime({
      targets: { v: from },
      v: to,
      duration: 560,
      easing: "easeOutExpo",
      update: (a) => { el.textContent = a.animations[0].currentValue.toFixed(1); },
    });
  },
};

/* ---------- 工具 ---------- */
function setStatus(msg) { $("statusBar").textContent = msg; }
async function api(path, opts = {}) {
  const r = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.detail || r.statusText);
  }
  return r.json();
}
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body || {}) });

/* ---------- 日期解析：休市日标注 + 自动用上一交易日 ---------- */
async function applyDate(dateStr, opts = {}) {
  await flushNote();      // 切日前先把还没落库的笔记发出去（快照带原日期，不会写错天）
  state.requestedDate = dateStr;
  let info;
  try {
    info = await api(`/api/day?date=${dateStr}`);
  } catch (e) {
    // 后端日期接口异常也不能挡住复盘：按用户所选日期直连
    info = {
      requested: dateStr, trade_date: dateStr, is_trading_day: true,
      is_holiday: false, holiday_kind: "", adjusted: false, has_data: true,
    };
  }
  state.dayInfo = info;
  state.date = info.trade_date;
  state.activeTheme = null;

  // 日期框文案：休市日显示「2026-10-24（休市中）」
  $("tradeDate").value = dateStr;
  $("dateSuffix").textContent = info.is_holiday ? "（休市中）" : "";
  const chip = $("dateData");
  const kind = HOLIDAY_KIND[info.holiday_kind] || "";
  const parts = [];
  if (info.adjusted) parts.push(`数据日 ${info.trade_date}`);
  if (info.is_snapshot) parts.push("盘中快照");
  if (parts.length) {
    chip.hidden = false;
    chip.textContent = parts.join(" · ");
    chip.classList.toggle("warn", !!info.is_snapshot);
    $("dateField").title = info.adjusted
      ? `${dateStr} ${kind}休市，自动使用上一交易日 ${info.trade_date} 的数据`
      : "选择交易日";
  } else {
    chip.hidden = true;
    chip.textContent = "";
    chip.classList.remove("warn");
    $("dateField").title = "选择交易日";
  }

  if (!opts.silent) {
    if (info.is_snapshot && !info.adjusted) {
      setStatus(`${dateStr} 为盘中快照（数据不完整），收盘后请重新采集`);
    } else if (info.adjusted && info.has_data) {
      setStatus(`${dateStr} ${kind}休市 · 已用 ${info.trade_date} 数据`);
    } else if (info.adjusted) {
      setStatus(`${dateStr} ${kind}休市 · ${info.trade_date} 无数据，请点采集`);
    } else if (info.is_holiday) {
      setStatus(`${dateStr} ${kind}休市 · 暂无数据`);
    } else {
      setStatus(`已切换到 ${dateStr}`);
    }
  }
  await loadResults();
}

/* ---------- 数据加载 ---------- */
async function loadResults() {
  const d = state.date;
  if (!d) return;
  const [themes, leaders, iso, notes] = await Promise.all([
    api(`/api/themes?date=${d}`),
    api(`/api/leaders?date=${d}`),
    api(`/api/isolated?date=${d}`).catch(() => null),
    api(`/api/notes?date=${d}`).catch(() => null),
  ]);
  // 独立个股题材：1~2 只题材里「没在别的板块出现过」的股票，从主列表拆出来。
  // hidden 是成员全在别处露过面的小题材，主列表也不再显示（避免占位）。
  const isoItems = (iso && iso.items) || [];
  const hidden = new Set((iso && iso.hidden) || []);
  const isoNames = new Set([...isoItems.map((i) => i.theme_name), ...hidden]);
  state.themes = themes.filter((t) => !isoNames.has(t.theme_name));
  state.leaders = leaders;
  state.iso = iso;
  state.notes = notes || { date: d, day: "", themes: {}, stocks: {}, count: 0 };
  state.noteStock = null;
  renderNoteBar();

  loadBreadth(d);                     // 情绪宽度两个视图共用，放分叉之前
  if (state.view === "overnight") {   // 隔夜单是当日竞价数据，与历史日期无关
    await loadOvernight();
    return;
  }
  if (state.view === "limitdown") {   // 领跌按所选交易日算
    await loadLimitDown(d);
    return;
  }
  if (state.view === "burst") {       // 爆量视图只多拉一个接口，不跑涨停那套渲染
    await loadBurst(d);
    return;
  }
  if (state.view === "dragon") {      // 爆量龙同理：一个接口直接出股票池
    await loadDragons(d);
    return;
  }
  if (state.view === "fb") {          // 首板强筹：按日期取当日首板
    await loadFirstBoard(d);
    return;
  }
  renderThemes();
  renderIsolated(iso);
  loadUnassigned(d);
  if (state.activeTheme) renderLeaders(state.activeTheme);
  else if (state.themes.length) selectTheme(state.themes[0].theme_name);
}

/* 独立个股题材：默认收起，点标题展开；点条目照样能在右侧看梯队 */
function renderIsolated(iso) {
  const box = $("isolatedBox");
  const items = (iso && iso.items) || [];
  $("isolatedCount").textContent = items.length;
  if (!items.length) { box.hidden = true; return; }
  box.hidden = false;
  $("isolatedList").innerHTML = items.map((it) => `
    <div class="iso-item" data-theme="${esc(it.theme_name)}" title="点击查看梯队">
      <span class="iso-theme">${esc(it.theme_name)}</span>
      <span class="iso-count">${it.count}</span>
      <span class="iso-stocks">${it.members.map((m) => esc(m.name)).join("、")}</span>
    </div>`).join("");
  $("isolatedList").onclick = (e) => {
    const el = e.target.closest(".iso-item");
    if (el) selectTheme(el.dataset.theme);
  };
  $("btnIsoToggle").onclick = () => {
    const list = $("isolatedList");
    const open = list.hidden;
    list.hidden = !open;
    $("btnIsoToggle").querySelector(".iso-caret").textContent = open ? "▾" : "▸";
  };
}

/* 全市场情绪宽度：涨幅>=9.90 / 涨停 / 创科北>10 */
async function loadBreadth(d) {
  try {
    const r = await api(`/api/breadth?date=${d}`);
    renderBreadth(r);
  } catch (e) { /* 静默，不影响主流程 */ }
}

function renderBreadth(r) {
  const set = (id, v) => {
    const el = $(id);
    if (!el) return;
    const na = (v === null || v === undefined);
    el.textContent = na ? "—" : v;
    el.classList.toggle("na", na);
  };
  set("bdUp", r.up_99);
  set("bdZt", r.limit_up);
  set("bdTech", r.tech_10);
  set("bdAssigned", r.assigned);
  const tip = r.partial
    ? (r.hint || "该日没有全市场快照")
    : `涨幅≥9.90%：${r.up_99} 只\n涨停（封板）：${r.limit_up} 只\n创/科/北 >10%：${r.tech_10} 只\n已归纳：${r.assigned} 只（进了任一题材，含概念补全）\n快照 ${r.total} 只 · ${r.captured_at}`;
  ["bdUpCard", "bdZtCard", "bdTechCard", "bdAssignedCard"].forEach((id) => {
    const el = $(id);
    if (el) el.title = tip;
  });
  const hint = $("bdHint");
  if (hint) hint.textContent = r.partial ? (r.hint || "") : "";
}

/* 未归纳个股：涨停但没归入任何 >=2 只主线板块的（供人工观察） */
async function loadUnassigned(d) {
  try {
    const r = await api(`/api/unassigned?date=${d}`);
    renderUnassigned(r);
  } catch (e) { /* 静默 */ }
}

function renderUnassigned(r) {
  $("unassignedCount").textContent = r.count;
  const box = $("unassignedList");
  box.innerHTML = "";                       // 先清空，否则重复渲染会把股票累加成两份
  if (!r.count) {
    box.innerHTML = `<div class="unassigned-empty">今日涨停股均已归纳到题材</div>`;
    return;
  }
  r.stocks.forEach((s) => {
    const row = document.createElement("div");
    row.className = "unassigned-item";
    row.title = "点击查看详情 · 悬停看最近涨停";
    row.innerHTML = `
      <span class="unassigned-code">${s.code}</span>
      <span class="unassigned-name">${esc(s.name)}</span>
      ${s.status !== "涨停" ? `<span class="unassigned-status">异动${Number(s.high_pct).toFixed(1)}%</span>` : ""}
      <span class="unassigned-reason">${esc(s.reason || "无原因")}</span>
      <button class="unassigned-add" title="手动归纳到题材">归纳</button>`;
    row.onclick = (e) => {
      if (e.target.closest(".unassigned-add")) return;
      pickStock(s.code);
    };
    row.querySelector(".unassigned-add").onclick = (e) => {
      e.stopPropagation();
      openAssign(s.code, s.name);
    };
    bindRowCard(row, s.code);
    box.appendChild(row);
  });
}

/* ---------- 手动归纳到题材 ---------- */
let assignCode = null;
let assignName = "";

function openAssign(code, name) {
  assignCode = code;
  assignName = name;
  $("assignSub").textContent = `${name} ${code}`;
  $("assignFilter").value = "";
  renderAssignList("");
  $("assignModal").classList.add("open");
  setTimeout(() => { const f = $("assignFilter"); if (f) f.focus(); }, 40);
}

function closeAssign() { $("assignModal").classList.remove("open"); }

function renderAssignList(q) {
  const box = $("assignList");
  if (!box) return;
  const kw = (q || "").trim();
  const list = state.themes.filter((t) => !kw || t.theme_name.includes(kw)).slice(0, 80);
  box.innerHTML = "";
  if (!list.length) {
    box.innerHTML = `<div class="assign-empty">没有匹配的题材</div>`;
    return;
  }
  list.forEach((t) => {
    const item = document.createElement("div");
    item.className = "assign-item";
    item.innerHTML = `<span class="assign-name">${esc(t.theme_name)}</span>
                      <span class="assign-count">${t.zt_count} 只涨停</span>`;
    item.onclick = () => doAssign(t.theme_name);
    box.appendChild(item);
  });
}

async function doAssign(theme) {
  if (!assignCode) return;
  const code = assignCode;
  try {
    const r = await post("/api/override/add_to_theme", { date: state.date, theme, code });
    closeAssign();
    cardCache.clear();                       // 归属变了，缓存作废
    setStatus(r.added ? `已把 ${assignName}(${code}) 归纳到「${theme}」` : (r.hint || "未变更"));
    await loadResults();
  } catch (e) {
    setStatus("归纳失败: " + e.message);
  }
}

function renderThemes() {
  $("themeCount").textContent = `${state.themes.length} 个题材 · 按涨停+异动`;
  const list = $("themeList");
  list.innerHTML = "";
  state.themes.forEach((t) => list.appendChild(makeThemeBlock(t)));
  A.stagger(list.querySelectorAll(".theme-item"));
  // 渲染后判断是否还有内容在视口外，决定要不要提示「向下滑动」
  requestAnimationFrame(updateScrollHint);
}

/* 列表超出可视高度且没滚到底时，显示「↓ 向下滑动查看更多」提示 */
function updateScrollHint() {
  const list = $("themeList");
  const hint = $("themeScrollHint");
  if (!list || !hint) return;
  const canScroll = list.scrollHeight > list.clientHeight + 4;
  const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
  hint.classList.toggle("show", canScroll && !atBottom);
}

/* 题材块 = 标题行 + 可展开的龙头区。
   桌面用不上展开区（右侧一直是表格），手机才就地展开。 */
function makeThemeBlock(t) {
  const wrap = document.createElement("div");
  wrap.className = "theme-block";
  wrap.dataset.theme = t.theme_name;

  const zt = t.zt_count || 0;
  const strong = t.strong_count || 0;
  const total = zt + strong;
  const split = strong ? `<i class="t-split">${zt}+${strong}</i>` : "";

  const item = document.createElement("div");
  item.className = "theme-item";
  item.title = `${t.theme_name}：涨停 ${zt} 只` +
    (strong ? ` + 创/科异动 ${strong} 只 = ${total} 只` : "") + "（按涨停+异动排序）";
  item.innerHTML = `<span class="t-name">${t.theme_name}
                     <span class="t-count">${total} 只${split}</span></span>
                     <span class="t-caret">▸</span>`;
  item.onclick = () => onThemeClick(wrap);

  const detail = document.createElement("div");
  detail.className = "theme-detail";

  wrap.append(item, detail);
  return wrap;
}

function onThemeClick(wrap) {
  const theme = wrap.dataset.theme;
  const wasOpen = wrap.classList.contains("open");
  const list = $("themeList");

  // 手风琴：同时只展开一个，页面不会越拉越长
  list.querySelectorAll(".theme-block.open").forEach((b) => b.classList.remove("open"));
  list.querySelectorAll(".theme-block.active").forEach((b) => b.classList.remove("active"));

  if (wasOpen) {                    // 再点一次 = 收起
    state.activeTheme = null;
    hideCard();
    return;
  }

  wrap.classList.add("active");
  state.activeTheme = theme;
  if (state.noteScope === "theme") syncNoteInput();

  if (isNarrow()) {
    wrap.classList.add("open");
    renderDetail(wrap);
    /* 只保证第一行龙头露出来，不做整页跳转 */
    const first = wrap.querySelector(".theme-detail").firstElementChild;
    if (first) {
      const fr = first.getBoundingClientRect();
      if (fr.bottom > window.innerHeight - 8) {
        window.scrollBy({ top: fr.top - window.innerHeight * 0.52, behavior: "smooth" });
      }
    }
  } else {
    renderLeaders(theme);
  }
}

/* 展开区里的龙头：两行卡片，手机上点一下可看个股详情 */
function renderDetail(wrap) {
  const theme = wrap.dataset.theme;
  const detail = wrap.querySelector(".theme-detail");
  const rows = state.leaders
    .filter((l) => l.theme_name === theme)
    .sort((a, b) => a.final_rank - b.final_rank);
  detail.innerHTML = "";
  if (!rows.length) {
    detail.innerHTML = `<div class="ldr-empty">这个题材暂无龙头</div>`;
    return;
  }
  rows.forEach((l) => {
    const row = document.createElement("div");
    row.className = "ldr-row";
    const isLeader = !!l.leader_label;
    const badgeCls = "rank-badge" + (isLeader ? "" : " dim") + (l.is_override ? " overridden" : "");
    const label = isLeader ? l.leader_label : "#" + l.final_rank;
    const fd = l.float_mv > 0 ? (l.fengdan_amt / l.float_mv * 100).toFixed(2) + "%" : "-";
    const pct = Number(l.high_pct) || 0;
    row.innerHTML = `
      <span class="ldr-rank"><span class="${badgeCls}">${label}</span></span>
      <span class="ldr-main">
        <span class="stock-code">${l.code}</span><span class="stock-name">${l.name}</span>
      </span>
      <span class="ldr-lb">${l.lianban_height ? l.lianban_height + "板" : "-"}</span>
      <span class="ldr-pct">${pct ? pct.toFixed(2) + "%" : "-"}</span>
      <span class="ldr-sub">封单 ${fd} · 上板 ${l.zt_time || "-"}</span>`;
    bindRowCard(row, l.code);
    row.addEventListener("click", () => selectStockForNote(l.code, l.name));
    detail.appendChild(row);
  });
}

function selectTheme(theme) {
  flushNote();
  state.activeTheme = theme;
  const list = $("themeList");
  list.querySelectorAll(".theme-block.active").forEach((b) => b.classList.remove("active"));
  const cur = [...list.querySelectorAll(".theme-block")]
    .find((b) => b.dataset.theme === theme);
  if (cur) cur.classList.add("active");
  renderLeaders(theme);
  if (state.noteScope === "theme") syncNoteInput();   // 题材页签跟着板块走
}

/* 龙头梯队排序：点表头切换。null=龙序(final_rank + 二级细分分组)；
   其余=自定义排序，平铺展示不再分组。默认方向：连板/涨幅/封单降序，上板时间升序。 */
const LEADER_SORT_DIR = { lianban: -1, high_pct: -1, fd_ratio: -1, float_mv: 1, zt_time: 1 };
const LEADER_SORT_LABEL = {
  rank: "龙序", lianban: "连板", high_pct: "涨幅", fd_ratio: "封单",
  float_mv: "流通市值", zt_time: "涨停时间",
};

function leaderSortValue(l, key) {
  if (key === "lianban")  return Number(l.lianban_height) || 0;
  if (key === "high_pct") return Number(l.high_pct) || 0;
  if (key === "fd_ratio") return l.float_mv > 0 ? (Number(l.fengdan_amt) || 0) / l.float_mv : -1;
  if (key === "float_mv") return Number(l.float_mv) || 0;   // 元，0 视为最小
  if (key === "zt_time")  return l.zt_time || "99:99";   // 没上板时间的排最后
  return Number(l.final_rank) || 0;
}

function setLeaderSort(key) {
  if (key === "rank") {                       // 点「排序」列 → 恢复龙序
    state.leaderSort = null;
    state.leaderSortDir = 1;
  } else if (LEADER_SORT_DIR[key] !== undefined) {
    if (state.leaderSort === key) state.leaderSortDir = -state.leaderSortDir;  // 同列再点：反向
    else { state.leaderSort = key; state.leaderSortDir = LEADER_SORT_DIR[key]; }
  } else return;
  syncSortHead();
  if (state.activeTheme) renderLeaders(state.activeTheme);
}

function syncSortHead() {
  const active = state.leaderSort || "rank";
  document.querySelectorAll("#leaderTable th[data-sort], #leaderSortBar [data-sort]").forEach((el) => {
    const on = el.dataset.sort === active;
    el.classList.toggle("sorted", on);
    if (on && state.leaderSort) el.dataset.dir = state.leaderSortDir > 0 ? "asc" : "desc";
    else el.removeAttribute("data-dir");
  });
  // 升降序按钮：只有自定义排序（非龙序）才可切换
  const dirBtn = $("leaderSortDirBtn");
  if (dirBtn) {
    dirBtn.hidden = !state.leaderSort;
    if (state.leaderSort) {
      dirBtn.textContent = state.leaderSortDir > 0 ? "↑" : "↓";
      dirBtn.title = state.leaderSortDir > 0 ? "当前升序，点击切降序" : "当前降序，点击切升序";
    }
  }
}

/* 板数取真实值（0=异动/未封板，不参与筛选）：1=首板，2=2板 …，全部展开不合并 */
function leaderLianban(l) {
  return Number(l.lianban_height) || 0;
}
function mvYi(l) {
  return l.float_mv > 0 ? l.float_mv / 1e8 : 0;   // 流通市值（亿）
}

/* 板块归属：按代码前缀。30=创业板 68=科创板 8/4/92=北交所，其余主板 */
function leaderBoard(l) {
  const c = String(l.code || "");
  if (c.startsWith("30")) return "gem";
  if (c.startsWith("68")) return "star";
  if (c.startsWith("8") || c.startsWith("4") || c.startsWith("92")) return "bj";
  return "main";
}
/* ST 判定：name 含 ST（*ST/ST），与库内 is_st 一致（实测 21/21 吻合） */
function leaderIsST(l) {
  return /ST/i.test(String(l.name || ""));
}

/* 一行是否通过当前筛选：连板档 + 市值区间 + 排除项，同时生效 */
function leaderMatch(l) {
  if (state.leaderFilter !== null && leaderLianban(l) !== state.leaderFilter) return false;
  const mv = mvYi(l);
  if (state.leaderMvMin !== null && mv > 0 && mv < state.leaderMvMin) return false;
  if (state.leaderMvMax !== null && mv > 0 && mv > state.leaderMvMax) return false;
  const ex = state.leaderExclude || {};
  if (ex.st && leaderIsST(l)) return false;
  if (ex.gem && leaderBoard(l) === "gem") return false;
  if (ex.star && leaderBoard(l) === "star") return false;
  if (ex.bj && leaderBoard(l) === "bj") return false;
  return true;
}

function toggleLeaderExclude(key) {
  if (!(key in state.leaderExclude)) return;
  state.leaderExclude[key] = !state.leaderExclude[key];
  syncExcludeChips();
  if (state.activeTheme) renderLeaders(state.activeTheme);
}

function syncExcludeChips() {
  document.querySelectorAll("#leaderExcludeChips .lfb-ex-chip").forEach((b) => {
    b.classList.toggle("on", !!state.leaderExclude[b.dataset.ex]);
  });
}

function setLeaderFilter(bucket) {
  state.leaderFilter = bucket === null || bucket === undefined ? null : Number(bucket);
  if (state.activeTheme) renderLeaders(state.activeTheme);
}

function setLeaderMv(min, max) {
  state.leaderMvMin = min === null || min === "" || isNaN(min) ? null : Number(min);
  state.leaderMvMax = max === null || max === "" || isNaN(max) ? null : Number(max);
  if (state.activeTheme) renderLeaders(state.activeTheme);
}

/* 一行梯队（龙序与自定义排序共用） */
function makeLeaderRow(l) {
  const tr = document.createElement("tr");
  const isLeader = !!l.leader_label;
  const badgeCls = "rank-badge" + (isLeader ? "" : " dim") + (l.is_override ? " overridden" : "");
  const label = isLeader ? l.leader_label : "#" + l.final_rank;
  const fd = l.float_mv > 0 ? (l.fengdan_amt / l.float_mv * 100).toFixed(2) + "%" : "-";
  const mv = mvYi(l);
  const mvTxt = mv > 0 ? (mv >= 100 ? mv.toFixed(0) : mv.toFixed(1)) + "亿" : "-";
  const pct = Number(l.high_pct) || 0;
  const extra = (l._extras || []).slice(0, 3)
    .map((s) => `<span class="sub-extra">${esc(s)}</span>`).join("");
  tr.innerHTML = `
    <td><span class="${badgeCls}">${label}</span>
        ${l.is_override ? `<span class="sub-rank">原#${l.algo_rank}</span>` : ""}</td>
    <td><span class="stock-code">${l.code}</span><span class="stock-name">${l.name}</span>${extra}</td>
    <td>${l.lianban_height ? l.lianban_height + "板" : "-"}</td>
    <td class="pct">${pct ? pct.toFixed(2) + "%" : "-"}</td>
    <td>${fd}</td><td class="mv">${mvTxt}</td><td>${l.zt_time || "-"}</td>`;
  bindRowCard(tr, l.code);
  tr.addEventListener("click", () => selectStockForNote(l.code, l.name));
  return tr;
}

/* 渲染筛选 chips + 市值区间 + 当前状态；切换条件后即时重渲染列表 */
function renderLeaderFilter(rows) {
  const box = $("leaderFilterChips");
  const status = $("leaderFilterStatus");
  if (!box) return;
  // 统计各连板档数量（只用真实板数，异动 0 不建档）
  const cnt = {};
  let maxH = 0;
  rows.forEach((l) => {
    const h = leaderLianban(l);
    if (h > 0) { cnt[h] = (cnt[h] || 0) + 1; if (h > maxH) maxH = h; }
  });
  // 板数全部展开：首板、2板、3板、4板、5板…（有几板列几板，不合并 4板+）
  const defs = [{ k: null, label: "全部", n: rows.length }];
  for (let h = 1; h <= maxH; h++) {
    if (cnt[h]) defs.push({ k: h, label: h === 1 ? "首板" : h + "板", n: cnt[h] });
  }
  // 当前连板档已无数据（换题材后）→ 回到全部
  if (state.leaderFilter !== null && !cnt[state.leaderFilter]) state.leaderFilter = null;

  box.innerHTML = defs.map((d) => {
    const on = (state.leaderFilter === null ? d.k === null : state.leaderFilter === d.k);
    return `<button class="lfb-chip${on ? " on" : ""}" data-bucket="${d.k === null ? "" : d.k}"
      title="只看${d.label}（${d.n} 只）">${d.label}<b>${d.n}</b></button>`;
  }).join("");

  // 市值区间输入框回填（只在值变化时写，避免打断输入）
  const mvMin = $("leaderMvMin");
  const mvMax = $("leaderMvMax");
  if (mvMin && document.activeElement !== mvMin && mvMin.value !== (state.leaderMvMin ?? "").toString()) {
    mvMin.value = state.leaderMvMin ?? "";
  }
  if (mvMax && document.activeElement !== mvMax && mvMax.value !== (state.leaderMvMax ?? "").toString()) {
    mvMax.value = state.leaderMvMax ?? "";
  }

  // 排除项（ST/创业板/科创板/北交所）显示各自数量，方便判断要不要剔
  const exCnt = { st: 0, gem: 0, star: 0, bj: 0 };
  rows.forEach((l) => {
    if (leaderIsST(l)) exCnt.st++;
    const b = leaderBoard(l);
    if (b !== "main") exCnt[b]++;
  });
  document.querySelectorAll("#leaderExcludeChips .lfb-ex-chip").forEach((b) => {
    const k = b.dataset.ex;
    const n = exCnt[k] || 0;
    b.classList.toggle("on", !!state.leaderExclude[k]);
    b.classList.toggle("empty", n === 0);
    const badge = b.querySelector("b");
    if (badge) badge.textContent = n;
  });

  // 状态文字：连板 + 市值 + 排除项 + 排序方向 + 结果数
  const shown = rows.filter(leaderMatch).length;
  const fLabel = state.leaderFilter === null ? "全部"
    : (state.leaderFilter === 1 ? "首板" : state.leaderFilter + "板");
  const mvTxt = (state.leaderMvMin !== null || state.leaderMvMax !== null)
    ? ` · 市值 ${state.leaderMvMin ?? 0}~${state.leaderMvMax ?? "∞"}亿`
    : "";
  const exNames = { st: "ST", gem: "创业板", star: "科创板", bj: "北交所" };
  const exTxt = Object.keys(exNames).filter((k) => state.leaderExclude[k])
    .map((k) => exNames[k]).join("/");
  const exLabel = exTxt ? ` · 排除 ${exTxt}` : "";
  const sLabel = LEADER_SORT_LABEL[state.leaderSort || "rank"] || "龙序";
  const dirLabel = state.leaderSort ? (state.leaderSortDir > 0 ? "升序" : "降序") : "";
  if (status) {
    status.innerHTML = `筛选 <b>${fLabel}</b>${mvTxt}${exLabel} · 排序 <b>${sLabel}</b>` +
      (dirLabel ? ` <b>${dirLabel}</b>` : "") + ` · <em>${shown}</em> 只`;
  }
}

function renderLeaders(theme) {
  hideCard();
  const themeInfo = state.themes.find((t) => t.theme_name === theme);
  const countHint = themeInfo
    ? `${themeInfo.zt_count} 只涨停` +
      (themeInfo.strong_count ? ` + ${themeInfo.strong_count} 异动` : "") + " · "
    : "";
  $("leaderTitle").innerHTML = `龙头梯队 · ${theme} <span class="hint">${countHint}可调序/移出</span>`;
  const tbody = $("leaderTable").querySelector("tbody");
  tbody.innerHTML = "";
  const allRows = state.leaders.filter((l) => l.theme_name === theme);
  renderLeaderFilter(allRows);        // 用全量算档位数，再按筛选渲染
  const rows = allRows.filter(leaderMatch);
  // 预计算细分标签。支持三层「饮料酒水/矿泉水」→ 分组「饮料酒水」，名后显示「矿泉水」；
  // 两层（「CRO」）行为不变：第一个作分组，其余作标签。
  rows.forEach((l) => {
    const tags = String(l.sub_tags || "").split(",").filter(Boolean);
    const first = tags[0] || "";
    const slash = first.indexOf("/");
    l._group = slash > 0 ? first.slice(0, slash) : first;
    const extras = [];
    if (slash > 0 && first.slice(slash + 1)) extras.push(first.slice(slash + 1));
    tags.slice(1).forEach((s) => extras.push(s));
    l._extras = extras;
  });
  const sortKey = state.leaderSort;

  if (rows.length === 0) {
    const tr = document.createElement("tr");
    tr.className = "leader-empty";
    tr.innerHTML = `<td colspan="7">该筛选下没有股票</td>`;
    tbody.appendChild(tr);
    syncSortHead();
    return;
  }

  if (!sortKey) {
    // 龙序：final_rank 升序，按二级细分分组
    rows.sort((a, b) => a.final_rank - b.final_rank);
    const groups = new Map();
    rows.forEach((l) => {
      if (!groups.has(l._group)) groups.set(l._group, []);
      groups.get(l._group).push(l);
    });
    const ordered = [...groups.entries()].sort((a, b) => {
      if (!a[0]) return 1;          // 无细分永远排最后
      if (!b[0]) return -1;
      return a[1][0].final_rank - b[1][0].final_rank;
    });
    const multi = ordered.filter(([k]) => k).length > 1;
    ordered.forEach(([tag, list]) => {
      if (tag && multi) {
        const head = document.createElement("tr");
        head.className = "sub-head";
        head.innerHTML = `<td colspan="7"><span class="sub-title">${esc(tag)}</span>` +
          `<span class="sub-count">${list.length}</span></td>`;
        tbody.appendChild(head);
      }
      list.forEach((l) => tbody.appendChild(makeLeaderRow(l)));
    });
  } else {
    // 自定义排序：平铺，不显示二级细分分组
    const dir = state.leaderSortDir;
    rows.sort((a, b) => {
      const av = leaderSortValue(a, sortKey), bv = leaderSortValue(b, sortKey);
      const c = sortKey === "zt_time" ? String(av).localeCompare(String(bv)) : av - bv;
      return c * dir;
    });
    rows.forEach((l) => tbody.appendChild(makeLeaderRow(l)));
  }
  syncSortHead();
  A.stagger(tbody.querySelectorAll("tr"));
}

/* ---------- 爆量题材（当日量 >= 前5日最低量 × 2/3） ---------- */
async function loadBurst(d) {
  const hint = $("burstHint");
  if (hint) { hint.hidden = false; hint.textContent = "加载爆量数据…"; }
  // 先清空：否则加载期间上一个视图的涨停题材列表会挂在「爆量板块」标题下，明显误导
  $("themeList").innerHTML = `<div class="unassigned-empty">加载中…</div>`;
  $("themeCount").textContent = "";
  let r;
  try {
    r = await api(`/api/volume/surge?date=${d}`);
  } catch (e) {
    if (hint) hint.textContent = "爆量数据加载失败: " + e.message;
    return;
  }
  state.burst = r;
  if (!r.ready) {
    $("themeCount").textContent = "";
    $("themeList").innerHTML =
      `<div class="unassigned-empty">${esc(r.hint || "该日还没有成交量数据")}</div>`;
    clearBurstTable();
    if (hint) { hint.hidden = false; hint.textContent = r.hint || ""; }
    return;
  }
  if (hint) {
    const bw = (r.base_window || []).map((x) => x.slice(5)).join(" / ");
    hint.textContent = (bw ? `${r.base_desc}（${bw}）` : r.base_desc) +
      (r.partial ? " · 盘中快照，量不完整" : "");
    hint.classList.toggle("warn", !!r.partial);
  }
  renderBurstThemes();
}

function burstSortedThemes() {
  const m = state.burstMult;
  return (state.burst.themes || [])
    .filter((t) => (t["count_" + m] || 0) > 0)
    .sort((a, b) => ((b["count_" + m] || 0) - (a["count_" + m] || 0)) ||
                    ((b["max_" + m] || 0) - (a["max_" + m] || 0)));
}

function renderBurstThemes() {
  const list = $("themeList");
  list.innerHTML = "";
  const m = state.burstMult;
  const th = burstSortedThemes();
  const tot = (state.burst && state.burst.totals) || {};
  $("themeCount").textContent =
    `${th.length} 个板块 · ≥${m}倍 · 去重 ${tot["surge_" + m] || 0} 只` +
    (tot["unmapped_" + m] ? ` · 未归类 ${tot["unmapped_" + m]}` : "");
  th.forEach((t) => list.appendChild(makeBurstBlock(t)));
  A.stagger(list.querySelectorAll(".theme-item"));
  requestAnimationFrame(updateScrollHint);
  if (th.length) selectBurstTheme(th[0].theme_name);
  else clearBurstTable();
}

function makeBurstBlock(t) {
  const m = state.burstMult;
  const n = t["count_" + m] || 0;
  const mx = t["max_" + m] || 0;
  const zt = t.zt_2 || 0;
  const wrap = document.createElement("div");
  wrap.className = "theme-block";
  wrap.dataset.theme = t.theme_name;

  const item = document.createElement("div");
  item.className = "theme-item";
  item.title = `${t.theme_name}：≥${m}倍爆量 ${n} 只` +
    (zt ? `（其中涨停 ${zt} 只）` : "") + `，板块内最高 ${mx.toFixed(2)} 倍`;
  item.innerHTML = `<span class="t-name">${esc(t.theme_name)}
      <span class="t-count">${n} 只${zt ? `<i class="t-split">涨停${zt}</i>` : ""}\
<i class="t-ratio">${mx.toFixed(1)}×</i></span></span>
      <span class="t-caret">▸</span>`;
  item.onclick = () => onBurstClick(wrap);

  const detail = document.createElement("div");
  detail.className = "theme-detail";
  wrap.append(item, detail);
  return wrap;
}

function onBurstClick(wrap) {
  const list = $("themeList");
  const wasOpen = wrap.classList.contains("open");
  list.querySelectorAll(".theme-block.open").forEach((b) => b.classList.remove("open"));
  list.querySelectorAll(".theme-block.active").forEach((b) => b.classList.remove("active"));
  if (wasOpen) { state.burstTheme = null; hideCard(); return; }
  wrap.classList.add("active");
  state.burstTheme = wrap.dataset.theme;
  if (isNarrow()) {
    wrap.classList.add("open");
    renderBurstDetail(wrap);
    const first = wrap.querySelector(".theme-detail").firstElementChild;
    if (first) {
      const fr = first.getBoundingClientRect();
      if (fr.bottom > window.innerHeight - 8) {
        window.scrollBy({ top: fr.top - window.innerHeight * 0.52, behavior: "smooth" });
      }
    }
  } else {
    renderBurstTable(wrap.dataset.theme);
  }
}

function burstRows(theme) {
  const m = state.burstMult;
  return (state.burst.stocks || [])
    .filter((s) => s.theme === theme && s.ratio >= m)
    .sort((a, b) => b.ratio - a.ratio);
}

/* 成交量（股）格式化：亿 / 万 */
function fmtVol(v) {
  const n = Number(v) || 0;
  if (!n) return "-";
  if (n >= 1e8) return (n / 1e8).toFixed(2) + "亿";
  if (n >= 1e4) return (n / 1e4).toFixed(1) + "万";
  return String(Math.round(n));
}

/* 流通市值（元）格式化：亿 */
function fmtMv(v) {
  const n = Number(v) || 0;
  return n > 0 ? (n / 1e8).toFixed(1) + "亿" : "-";
}

function burstTip(s) {
  const src = s.src === "reason"
    ? `涨停原因（${s.reason_date}）：${s.reason}`
    : s.src === "zt_today" ? "当日已在涨停池，归属沿用涨停题材"
      : s.src === "concept" ? "无涨停原因，按同花顺概念归类" : "未归类";
  return src + (s.suspect ? " · 窗口数据不全" : "");
}

/* 手机：就地展开，复用龙头行的两行卡片布局，零新增 CSS */
function renderBurstDetail(wrap) {
  const detail = wrap.querySelector(".theme-detail");
  const rows = burstRows(wrap.dataset.theme);
  detail.innerHTML = "";
  if (!rows.length) {
    detail.innerHTML = `<div class="ldr-empty">该倍数下没有个股</div>`;
    return;
  }
  rows.forEach((s) => {
    const row = document.createElement("div");
    row.className = "ldr-row";
    row.title = burstTip(s);
    row.innerHTML = `
      <span class="ldr-rank"><span class="burst-ratio">${s.ratio.toFixed(1)}×</span></span>
      <span class="ldr-main"><span class="stock-code">${s.code}</span>
        <span class="stock-name">${esc(s.name)}</span></span>
      <span class="ldr-lb">${fmtVol(s.volume)}</span>
      <span class="ldr-pct">${Number(s.high_pct).toFixed(1)}%</span>
      <span class="ldr-sub">基准 ${fmtVol(s.base_volume)}（${(s.base_date || "").slice(5)}）</span>`;
    bindRowCard(row, s.code);
    row.addEventListener("click", () => selectStockForNote(s.code, s.name));
    detail.appendChild(row);
  });
}

function selectBurstTheme(theme) {
  flushNote();
  state.burstTheme = theme;
  const list = $("themeList");
  list.querySelectorAll(".theme-block.active").forEach((b) => b.classList.remove("active"));
  const cur = [...list.querySelectorAll(".theme-block")].find((b) => b.dataset.theme === theme);
  if (cur) cur.classList.add("active");
  renderBurstTable(theme);
  if (state.noteScope === "theme") syncNoteInput();
}

function renderBurstTable(theme) {
  hideCard();
  const rows = burstRows(theme);
  const m = state.burstMult;
  const info = (state.burst.themes || []).find((t) => t.theme_name === theme);
  const mx = info ? (info["max_" + m] || 0) : 0;
  $("leaderTitle").innerHTML = `爆量明细 · ${esc(theme)} ` +
    `<span class="hint">${rows.length} 只 · 最高 ${mx.toFixed(2)} 倍</span>`;
  const tbody = $("burstTable").querySelector("tbody");
  tbody.innerHTML = "";
  rows.forEach((s) => {
    const tr = document.createElement("tr");
    const srcTag = s.src === "reason" ? "原因"
      : s.src === "zt_today" ? "涨停" : (s.src === "concept" ? "概念" : "—");
    tr.title = burstTip(s);
    tr.innerHTML = `
      <td><span class="stock-code">${s.code}</span><span class="stock-name">${esc(s.name)}</span>
          <span class="burst-src">${srcTag}</span></td>
      <td class="pct">${Number(s.high_pct).toFixed(2)}%</td>
      <td class="burst-vol">${fmtVol(s.volume)}</td>
      <td class="burst-vol">${fmtVol(s.base_volume)}</td>
      <td class="burst-ratio">${s.ratio.toFixed(2)}×</td>
      <td class="burst-date">${(s.base_date || "").slice(5)}</td>`;
    tbody.appendChild(tr);
    bindRowCard(tr, s.code);
    tr.addEventListener("click", () => selectStockForNote(s.code, s.name));
  });
  A.stagger(tbody.querySelectorAll("tr"));
}

function clearBurstTable() {
  $("burstTable").querySelector("tbody").innerHTML = "";
  $("leaderTitle").innerHTML = `爆量明细 <span class="hint">← 点击左侧板块查看</span>`;
}


/* ---------- 首板 · 强筹码 ---------- */
async function loadFirstBoard(d) {
  const hint = $("fbHint");
  if (hint) { hint.hidden = false; hint.textContent = "加载首板强筹…"; }
  $("themeList").innerHTML = `<div class="unassigned-empty">加载中…</div>`;
  $("themeCount").textContent = "";
  let r;
  try {
    r = await api(`/api/volume/firstboard?date=${d}`);
  } catch (e) {
    if (hint) hint.textContent = "首板强筹加载失败: " + e.message;
    return;
  }
  state.fb = r;
  state.fbDate = r.date || null;
  if (!r.ready) {
    $("themeList").innerHTML = `<div class="unassigned-empty">${esc(r.hint || "暂无数据")}</div>`;
    clearFbTable();
    if (hint) { hint.hidden = false; hint.textContent = r.hint || ""; }
    return;
  }
  if (hint) hint.textContent = r.desc || "";
  renderFbList();
  renderFbTable();
}

function fbRows() {
  let rows = (state.fb.stocks || []).slice();
  if (state.fbOnlyStrong) rows = rows.filter((s) => (s.score || 0) >= 60);
  return rows;
}

function renderFbList() {
  const list = $("themeList");
  list.innerHTML = "";
  $("themeCount").textContent = `${state.fb.total || 0} 只 · 强筹码 ${state.fb.strong || 0} 只`;
  const dates = state.fb.dates || [];
  dates.forEach((x) => {
    const item = document.createElement("div");
    const on = x.trade_date === state.fbDate;
    item.className = "theme-item" + (on ? " active" : "");
    item.title = `${x.trade_date} 首板 ${x.n} 只，其中强筹码 ${x.s || 0} 只`;
    item.innerHTML = `<span class="t-name">${x.trade_date}
        <span class="t-count">${x.n} 只${x.s ? ` · 强${x.s}` : ""}</span></span>`;
    item.onclick = () => { if (x.trade_date !== state.fbDate) loadFirstBoard(x.trade_date); };
    list.appendChild(item);
  });
  A.stagger(list.querySelectorAll(".theme-item"));
  requestAnimationFrame(updateScrollHint);
}

function renderFbTable() {
  hideCard();
  const rows = fbRows();
  const strongN = (state.fb.stocks || []).filter((s) => (s.score || 0) >= 60).length;
  $("leaderTitle").innerHTML = `首板 · 强筹码 · ${state.fbDate || ""} ` +
    `<span class="hint">${rows.length} 只 · 当日全部首板 ${state.fb.total || 0} 只 · 强筹码 ${strongN} 只 · 按启动前 T-1 筹码分排序</span>`;
  const st = $("fbStatus");
  if (st) st.textContent = `强筹码 ${strongN} 只${state.fbOnlyStrong ? "（已筛选）" : ""}`;
  const btn = $("fbStrongChip");
  if (btn) btn.classList.toggle("on", state.fbOnlyStrong);
  const tbody = $("fbTable").querySelector("tbody");
  tbody.innerHTML = "";
  rows.forEach((s) => {
    const tr = document.createElement("tr");
    const g = s.grade || "";
    const cls = g === "强" ? "strong" : (g === "中" ? "mid" : "weak");
    const mb = s.mv != null ? fmtMv(s.mv * 1e8) : "-";
    tr.innerHTML = `
      <td><span class="stock-code">${s.code}</span><span class="stock-name">${esc(s.name)}</span></td>
      <td>${s.trade_date}</td>
      <td class="chip-cell"><span class="chip-badge ${cls}" title="筹码分 ${s.score}（${g}）· 获利盘 ${s.profit}% · 溢价 ${s.premium}% · 250位置 ${s.pos250}% · 上方真空 ${s.vacuum}%">${Math.round(s.score)} ${g}</span></td>
      <td>${s.profit}%</td>
      <td>${s.premium > 0 ? "+" : ""}${s.premium}%</td>
      <td>${s.pos250}%</td>
      <td>${s.vacuum}%</td>
      <td>${s.conc90}</td>
      <td>${s.turn_t}%</td>
      <td>${mb}</td>
      <td class="dragon-reason" title="${esc(s.reason || "")}">${esc(s.reason || "—")}</td>`;
    tbody.appendChild(tr);
    bindRowCard(tr, s.code);
    tr.addEventListener("click", () => selectStockForNote(s.code, s.name));
  });
  A.stagger(tbody.querySelectorAll("tr"));
}

function clearFbTable() {
  $("fbTable").querySelector("tbody").innerHTML = "";
  $("leaderTitle").innerHTML = `首板 · 强筹码 <span class="hint">← 点击左侧日期切换</span>`;
}

/* ---------- 爆量龙（近30个交易日：涨停日量 >= 前5日最高量 × 2） ---------- */
async function loadDragons(d) {
  const hint = $("dragonHint");
  if (hint) { hint.hidden = false; hint.textContent = "加载爆量龙…"; }
  // 先清空：否则加载期间上一个视图的列表会挂在「爆量龙」标题下
  $("themeList").innerHTML = `<div class="unassigned-empty">加载中…</div>`;
  $("themeCount").textContent = "";
  let r;
  try {
    r = await api(`/api/volume/dragons?date=${d}`);
  } catch (e) {
    if (hint) hint.textContent = "爆量龙加载失败: " + e.message;
    return;
  }
  state.dragons = r;
  state.dragonDate = null;
  if (!r.ready) {
    $("themeList").innerHTML =
      `<div class="unassigned-empty">${esc(r.hint || "暂无数据")}</div>`;
    clearDragonTable();
    if (hint) { hint.hidden = false; hint.textContent = r.hint || ""; }
    return;
  }
  if (hint) {
    const f = r.filtered || {};
    hint.textContent = (r.desc || "") +
      (r.window && r.window.length
        ? `（${r.window[0].slice(5)} ~ ${r.window[r.window.length - 1].slice(5)}）` : "") +
      ((f.lianban || f.break_low)
        ? ` · 剔除 连板兑现 ${f.lianban || 0} / 破信号低点 ${f.break_low || 0}` : "") +
      (r.hint ? " · " + r.hint : "");
    hint.classList.toggle("warn", !!(r.lack && r.lack.length));
  }
  renderDragonList();
  renderDragonTable();
}

/* 左栏：全部 + 按「符合条件日期」分组（点击过滤右表），最新日期在最上 */
function dragonDateCounts() {
  const map = new Map();
  (state.dragons.stocks || []).forEach((s) => (s.hits || []).forEach((h) => {
    map.set(h.date, (map.get(h.date) || 0) + 1);
  }));
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

function renderDragonList() {
  const list = $("themeList");
  list.innerHTML = "";
  const total = (state.dragons.stocks || []).length;
  $("themeCount").textContent =
    `${total} 只 · ${dragonDateCounts().length} 个触发日` +
    (state.dragons.lack && state.dragons.lack.length ? " · 数据不全" : "");
  const mk = (label, count, date, title) => {
    const item = document.createElement("div");
    item.className = "theme-item" + ((state.dragonDate || "") === (date || "") ? " active" : "");
    item.title = title;
    item.innerHTML = `<span class="t-name">${esc(label)}
        <span class="t-count">${count} 只</span></span>`;
    item.onclick = () => {
      state.dragonDate = date;
      list.querySelectorAll(".theme-item").forEach((x) => x.classList.remove("active"));
      item.classList.add("active");
      renderDragonTable();
      // 手机上右表在左栏下方，点完日期把它滚进视野（表格为空时不动）
      if (isNarrow() && $("dragonTable").querySelector("tbody tr")) {
        $("dragonTable").scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    };
    return item;
  };
  list.appendChild(mk("全部", total, "", "窗口内所有命中过的股票"));
  dragonDateCounts().forEach(([date, n]) => {
    list.appendChild(mk(date, n, date, `${date} 当天涨停且量达前5日最高量 2 倍的股票`));
  });
  A.stagger(list.querySelectorAll(".theme-item"));
  requestAnimationFrame(updateScrollHint);
}

function dragonRows() {
  let rows = (state.dragons.stocks || []).slice();
  if (state.dragonOnlyStrong) rows = rows.filter((s) => (s.chip_score || 0) >= 60);
  if (state.dragonDate) rows = rows.filter((s) => (s.hits || []).some((h) => h.date === state.dragonDate));
  if (state.dragonSort === "chip") {
    const sc = (s) => (s.chip_score == null ? -99 : s.chip_score);
    rows.sort((a, b) => sc(b) - sc(a) || b.hit_count - a.hit_count
      || String(b.last_date || "").localeCompare(String(a.last_date || "")));
  }
  return rows;
}

function chipCellHtml(s) {
  if (s.chip_score == null) return `<span class="chip-badge weak" title="该触发日还没有筹码数据">—</span>`;
  const ch = s.chip || {};
  const g = s.chip_grade || "";
  const cls = g === "强" ? "strong" : (g === "中" ? "mid" : "weak");
  const tip = `筹码分 ${s.chip_score}（${g}）· 获利盘 ${ch.profit}% · 溢价 ${ch.premium}% · ` +
    `250日位置 ${ch.pos250}% · 上方真空 ${ch.vacuum}% · 90%集中度 ${ch.conc90} · 触发日换手 ${ch.turn_t}%`;
  return `<span class="chip-badge ${cls}" title="${esc(tip)}">${Math.round(s.chip_score)} ${g}</span>`;
}

function dragonHitTip(h) {
  const band = h.band === "active" ? "30-200亿档" : "30-120亿档";
  const ztKind = h.zt_sealed
    ? (h.is_yizi ? "一字/竞价" : "封板")
    : "炸板";
  const zt = `${h.zt_date.slice(5)} ${h.zt_time || ""}${" " + ztKind}`;
  return `${h.date}：后两日 ${fmtVol(h.v2)} + ${fmtVol(h.v3)} = ${fmtVol(h.v2 + h.v3)}，` +
    `前两日 ${fmtVol(h.v1)} + ${fmtVol(h.v2)} = ${fmtVol(h.v1 + h.v2)}` +
    ` → ${h.ratio.toFixed(2)}× · 流通 ${fmtMv(h.mv)}（${band}）` +
    ` · 低点 ${h.low > 0 ? h.low.toFixed(2) : "-"} · 涨停 ${zt.trim()}`;
}

function renderDragonTable() {
  hideCard();
  const rows = dragonRows();
  const sel = state.dragonDate || "";
  $("leaderTitle").innerHTML = `爆量龙 · ${sel || `近 ${state.dragons.window_days} 个交易日`} ` +
    `<span class="hint">${rows.length} 只 · ${state.dragons.desc || ""}</span>`;
  const tbody = $("dragonTable").querySelector("tbody");
  tbody.innerHTML = "";
  const strongN = (state.dragons.stocks || []).filter((s) => (s.chip_score || 0) >= 60).length;
  const st = $("dragonChipStatus");
  if (st) st.textContent = `强筹码 ${strongN} 只${state.dragonOnlyStrong ? "（已筛选）" : ""}` +
    (state.dragonSort === "chip" ? " · 按筹码分排序" : "");
  const cs = $("dragonStrongChip");
  if (cs) cs.classList.toggle("on", state.dragonOnlyStrong);
  const scBtn = $("dragonSortChip"), cntBtn = $("dragonSortCount");
  if (scBtn) scBtn.classList.toggle("on", state.dragonSort === "chip");
  if (cntBtn) cntBtn.classList.toggle("on", state.dragonSort === "count");
  rows.forEach((s) => {
    const tr = document.createElement("tr");
    const dates = (s.hits || []).map((h) =>
      `<span class="dragon-date${sel && h.date === sel ? " on" : ""}">${h.date.slice(5)}</span>`
    ).join("");
    tr.title = (s.hits || []).map(dragonHitTip).join("\n");
    const lb = s.lianban > 0 ? (s.lianban === 1 ? "首板" : s.lianban + " 板") : "—";
    tr.innerHTML = `
      <td><span class="stock-code">${s.code}</span><span class="stock-name">${esc(s.name)}</span></td>
      <td class="dragon-dates">${dates}</td>
      <td class="dragon-count" title="近30个交易日内触发次数">${s.hit_count}</td>
      <td class="burst-ratio" title="后两日合计量 / 前两日合计量（最大一次）">${s.max_ratio.toFixed(2)}×</td>
      <td class="chip-cell">${chipCellHtml(s)}</td>
      <td class="dragon-mv" title="触发日流通市值">${fmtMv(s.mv)}</td>
      <td class="dragon-low" title="触发日（最近一次 ${s.last_date}）的日内最低价，跌破即破位">${s.sig_low > 0 ? s.sig_low.toFixed(2) : "-"}</td>
      <td>${lb}</td>
      <td class="burst-date">${s.zt_time || "-"}</td>
      <td class="dragon-reason" title="${esc(s.reason || "")}">${esc(s.reason || "")}</td>`;
    tbody.appendChild(tr);
    bindRowCard(tr, s.code);
    tr.addEventListener("click", () => selectStockForNote(s.code, s.name));
  });
  A.stagger(tbody.querySelectorAll("tr"));
}

function clearDragonTable() {
  $("dragonTable").querySelector("tbody").innerHTML = "";
  $("leaderTitle").innerHTML = `爆量龙 <span class="hint">← 点击左侧日期查看</span>`;
}

/* 视图切换：只切 DOM 显隐 + 重渲染，涨停那套状态原样保留 */
async function setView(v) {
  if (state.view === v) return;
  state.view = v;
  document.body.classList.toggle("burst", v !== "zt");
  document.querySelectorAll("#viewScope .seg-btn")
    .forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  $("themeHeadLabel").textContent =
    v === "burst" ? "爆量板块"
      : v === "dragon" ? "爆量龙 · 按日期"
      : v === "fb" ? "首板 · 强筹码"
      : v === "overnight" ? "隔夜单 · 排序方式"
      : v === "limitdown" ? "领跌 · 连跌停档"
      : "题材强度";
  $("burstMult").hidden = v !== "burst";
  $("burstHint").hidden = v !== "burst";
  $("dragonHint").hidden = v !== "dragon";
  if ($("dragonFilterBar")) $("dragonFilterBar").hidden = v !== "dragon";
  if ($("fbHint")) $("fbHint").hidden = v !== "fb";
  if ($("fbFilterBar")) $("fbFilterBar").hidden = v !== "fb";
  if ($("fbTable")) $("fbTable").hidden = v !== "fb";
  $("overnightHint").hidden = v !== "overnight";
  $("limitdownHint").hidden = v !== "limitdown";
  $("leaderTable").hidden = v !== "zt";
  $("burstTable").hidden = v !== "burst";
  $("dragonTable").hidden = v !== "dragon";
  $("overnightTable").hidden = v !== "overnight";
  $("limitdownTable").hidden = v !== "limitdown";
  // 梯队的连板筛选/排序条只属于涨停视图，切到其他视图必须一起收起
  if ($("leaderFilterBar")) $("leaderFilterBar").hidden = v !== "zt";
  if ($("leaderSortBar")) $("leaderSortBar").hidden = v !== "zt";
  if ($("overnightFilterBar")) $("overnightFilterBar").hidden = v !== "overnight";
  if ($("limitdownFilterBar")) $("limitdownFilterBar").hidden = v !== "limitdown";
  const cand = $("btnCandidates");
  if (cand) cand.hidden = v !== "zt";
  hideCard();
  // 三张表共用 right 容器，不归零会继承上一张表的滚动位置（表头被顶出视口）
  const right = document.querySelector("main .right");
  if (right) right.scrollTop = 0;
  const scroller = document.querySelector(".theme-scroll");
  if (scroller) scroller.scrollTop = 0;

  if (v === "burst") {
    state.activeTheme = null;
    $("leaderTitle").innerHTML = `爆量明细 <span class="hint">← 点击左侧板块查看</span>`;
    if (state.date) await loadBurst(state.date);
  } else if (v === "dragon") {
    state.activeTheme = null;
    $("leaderTitle").innerHTML = `爆量龙 <span class="hint">← 点击左侧日期查看</span>`;
    if (state.date) await loadDragons(state.date);
  } else if (v === "fb") {
    state.activeTheme = null;
    $("leaderTitle").innerHTML = `首板 · 强筹码 <span class="hint">← 点击左侧日期切换</span>`;
    if (state.date) await loadFirstBoard(state.date);
  } else if (v === "overnight") {
    state.activeTheme = null;
    $("leaderTitle").innerHTML = `隔夜单 <span class="hint">← 点击左侧排序方式</span>`;
    await loadOvernight();
  } else if (v === "limitdown") {
    state.activeTheme = null;
    $("leaderTitle").innerHTML = `领跌品种 <span class="hint">← 点击左侧连跌停档</span>`;
    if (state.date) await loadLimitDown(state.date);
  } else {
    state.burstTheme = null;
    renderThemes();
    renderIsolated(state.iso);
    if (state.date) loadUnassigned(state.date);
    if (state.themes.length) selectTheme(state.themes[0].theme_name);
  }
}

/* ---------- 隔夜单（全市场集合竞价买方未匹配量） ---------- */
async function loadOvernight(force) {
  const hint = $("overnightHint");
  if (hint) {
    hint.hidden = false;
    hint.classList.remove("warn");
    hint.textContent = "扫描全市场集合竞价…（约 10-15 秒）";
  }
  $("themeList").innerHTML = `<div class="unassigned-empty">扫描中…</div>`;
  $("themeCount").textContent = "";
  $("overnightTable").querySelector("tbody").innerHTML = "";
  let r;
  try {
    r = await api(`/api/overnight/orders${force ? "?force=true" : ""}`);
  } catch (e) {
    if (hint) hint.textContent = "隔夜单加载失败: " + e.message;
    $("themeList").innerHTML = `<div class="unassigned-empty">加载失败</div>`;
    return;
  }
  state.overnight = r;
  if (!r.ready) {
    $("themeList").innerHTML = `<div class="unassigned-empty">${esc(r.hint || "暂无数据")}</div>`;
    $("leaderTitle").innerHTML = `隔夜单 <span class="hint">${esc(r.hint || "")}</span>`;
    if (hint) hint.textContent = r.hint || "";
    return;
  }
  if (hint) {
    const stageTxt = r.stage === "live" ? "实时竞价（09:15-09:25）" : "竞价终态";
    hint.textContent = `${r.desc || ""} · 扫描 ${r.total} 只 · ${stageTxt} ${r.updated}` +
      (r.failed_batches ? ` · ${r.failed_batches} 批失败，榜单可能不全` : "");
    hint.classList.toggle("warn", !!r.failed_batches);
  }
  renderOvernightFilter();
  renderOvernightList();
  renderOvernightTable();
}

/* 当前排序方式下的全量列表 */
function overnightAll() {
  const r = state.overnight || {};
  return (state.overnightSort === "ratio" ? r.by_ratio : r.by_amount) || [];
}

/* 按门槛过滤后的列表 */
function overnightRows() {
  const isRatio = state.overnightSort === "ratio";
  const min = isRatio ? (state.overnightMinRatio || 0) : (state.overnightMinAmt || 0);
  if (!min) return overnightAll();
  return overnightAll().filter((x) => (isRatio ? x.ratio_pct : x.order_amt) >= min);
}

/* 门槛 chips：金额榜按金额、占比榜按占比，切换排序各自记住门槛 */
function renderOvernightFilter() {
  const box = $("overnightFilterChips");
  const status = $("overnightFilterStatus");
  if (!box) return;
  const isRatio = state.overnightSort === "ratio";
  const cur = isRatio ? state.overnightMinRatio : state.overnightMinAmt;
  const defs = isRatio
    ? [{ v: 0, l: "全部" }, { v: 0.05, l: "≥0.05%" }, { v: 0.1, l: "≥0.1%" },
       { v: 0.3, l: "≥0.3%" }, { v: 0.5, l: "≥0.5%" }]
    : [{ v: 0, l: "全部" }, { v: 5e6, l: "≥500万" }, { v: 1e7, l: "≥1000万" },
       { v: 3e7, l: "≥3000万" }, { v: 1e8, l: "≥1亿" }];
  box.innerHTML = defs.map((d) =>
    `<button class="lfb-chip${Number(cur) === d.v ? " on" : ""}" data-v="${d.v}">${d.l}</button>`
  ).join("");
  if (status) {
    status.innerHTML = `显示 <em>${overnightRows().length}</em> 只 / ` +
      `共 ${overnightAll().length} 只有隔夜买单`;
  }
}

/* 左栏：两种排序方式（点击切换右表） */
function renderOvernightList() {
  const list = $("themeList");
  list.innerHTML = "";
  const r = state.overnight || {};
  const defs = [
    { k: "amount", label: "按隔夜单金额",
      tip: "买方未匹配量 × 100 × 竞价价，谁挂的钱最多" },
    { k: "ratio", label: "按占流通市值",
      tip: "隔夜单 / 流通市值，小盘股更容易冲榜" },
  ];
  $("themeCount").textContent = r.positive
    ? `${r.positive} 只有隔夜单 · ${r.stage === "live" ? "实时" : "终态"}`
    : `扫描 ${r.total || 0} 只`;
  defs.forEach((d) => {
    const n = (d.k === "ratio" ? r.by_ratio : r.by_amount) || [];
    const el = document.createElement("div");
    el.className = "theme-item" + (state.overnightSort === d.k ? " active" : "");
    el.title = d.tip + "（再点一次刷新）";
    el.innerHTML = `<span class="t-name">${d.label}
        <span class="t-count">${n.length} 条</span></span>`;
    el.onclick = () => {
      if (state.overnightSort === d.k) { loadOvernight(true); return; }  // 再点=重扫
      state.overnightSort = d.k;
      renderOvernightFilter();
      renderOvernightList();
      renderOvernightTable();
      if (isNarrow() && $("overnightTable").querySelector("tbody tr")) {
        $("overnightTable").scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    };
    list.appendChild(el);
  });
  A.stagger(list.querySelectorAll(".theme-item"));
  requestAnimationFrame(updateScrollHint);
}

function fmtYi(v) {
  const n = Number(v) || 0;
  if (n <= 0) return "-";
  const yi = n / 1e8;
  return (yi >= 100 ? yi.toFixed(0) : yi.toFixed(2)) + "亿";
}

function renderOvernightTable() {
  const tbody = $("overnightTable").querySelector("tbody");
  tbody.innerHTML = "";
  const r = state.overnight || {};
  const isRatio = state.overnightSort === "ratio";
  const rows = overnightRows();
  $("leaderTitle").innerHTML = `隔夜单 · 全市场 ` +
    `<span class="hint">按${isRatio ? "占流通市值" : "隔夜单金额"}排序 · ${rows.length} 只` +
    `${r.stage === "live" ? " · 实时" : ""}</span>`;
  rows.forEach((x, i) => {
    const tr = document.createElement("tr");
    tr.title = `未匹配 ${x.unmatched_lots.toLocaleString()} 手 · ` +
      `竞价成交额 ${fmtYi(x.auction_amount)} · 竞价量比 ${x.volume_ratio}`;
    tr.innerHTML = `
      <td class="on-idx">${i + 1}</td>
      <td><span class="stock-code">${x.code}</span><span class="stock-name">${esc(x.name)}</span></td>
      <td class="pct">${x.pct >= 0 ? "+" : ""}${x.pct.toFixed(2)}%</td>
      <td class="on-amt">${fmtYi(x.order_amt)}</td>
      <td class="on-ratio">${x.ratio_pct.toFixed(2)}%</td>
      <td>${fmtYi(x.mv)}</td>`;
    tbody.appendChild(tr);
    bindRowCard(tr, x.code);
    tr.addEventListener("click", () => selectStockForNote(x.code, x.name));
  });
  A.stagger(tbody.querySelectorAll("tr"));
}

/* ---------- 领跌品种 / 情绪冰点（连跌停 ≥2 / ≥3） ---------- */
async function loadLimitDown(d) {
  const hint = $("limitdownHint");
  if (hint) {
    hint.hidden = false;
    hint.classList.remove("warn");
    hint.textContent = "计算连跌停…";
  }
  $("themeList").innerHTML = `<div class="unassigned-empty">加载中…</div>`;
  $("themeCount").textContent = "";
  $("limitdownTable").querySelector("tbody").innerHTML = "";
  renderLimitDownFilter();          // 先把开关画出来，别等接口
  let r;
  try {
    r = await api(`/api/limitdown?date=${d}`);
  } catch (e) {
    if (hint) hint.textContent = "领跌加载失败: " + e.message;
    $("themeList").innerHTML = `<div class="unassigned-empty">加载失败</div>`;
    return;
  }
  state.limitdown = r;
  state.ldDays = null;
  if (!r.ready) {
    if (hint) hint.textContent = r.hint || "暂无数据";
    $("themeList").innerHTML = `<div class="unassigned-empty">${esc(r.hint || "暂无数据")}</div>`;
    return;
  }
  if (hint) hint.classList.remove("warn");
  renderLimitDownFilter();
  renderLimitDownList();
  renderLimitDownTable();
  refreshLimitDownHint();
}

/* 排除 ST 后的底表（ST 连跌停经常把冰点误触，所以给开关） */
function ldBase() {
  const items = (state.limitdown || {}).items || [];
  if (!state.ldExcludeST) return items;
  return items.filter((x) => !/ST/i.test(x.name || ""));
}

/* 冰点：底表里出现 ≥3 连跌停 */
function ldIce() {
  const base = ldBase();
  const maxDays = base.reduce((m, x) => Math.max(m, x.days), 0);
  const codes = base.filter((x) => x.days >= 3);
  return { maxDays, codes, triggered: codes.length > 0 };
}

function refreshLimitDownHint() {
  const hint = $("limitdownHint");
  if (!hint) return;
  const r = state.limitdown || {};
  const base = ldBase();
  const ice = ldIce();
  if (ice.triggered) {
    hint.classList.add("warn");
    hint.textContent = `⚠ 情绪冰点：${ice.codes.length} 只 ≥3 连跌停` +
      `（最长 ${ice.maxDays} 连：${ice.codes.map((x) => x.name).join("、")}）` +
      (state.ldExcludeST ? " · 已排除 ST" : "");
  } else {
    hint.classList.remove("warn");
    hint.textContent = `今日跌停 ${r.total_down || 0} 只 · 连跌≥2 共 ${base.length} 只 · ` +
      `最长 ${ice.maxDays} 连（未触发冰点` + (state.ldExcludeST ? "，已排除 ST" : "") + `）`;
  }
}

/* 排除 ST 开关 */
function renderLimitDownFilter() {
  const box = $("limitdownFilterChips");
  const status = $("limitdownFilterStatus");
  if (!box) return;
  let btn = box.querySelector(".lfb-chip");
  if (!btn) {                              // 理论上不会发生，兜底重建
    box.innerHTML = `<button class="lfb-chip" data-ex="1">排除 ST</button>`;
    btn = box.querySelector(".lfb-chip");
  }
  if (btn) btn.classList.toggle("on", !!state.ldExcludeST);
  if (status) {
    const r = state.limitdown || {};
    status.innerHTML = `跌停 <b>${r.total_down || 0}</b> · 连跌≥2 <em>${ldBase().length}</em>`;
  }
}

function renderLimitDownList() {
  const list = $("themeList");
  list.innerHTML = "";
  const r = state.limitdown || {};
  const base = ldBase();
  const counts = {};
  base.forEach((x) => { counts[x.days] = (counts[x.days] || 0) + 1; });
  $("themeCount").textContent =
    `${r.total_down || 0} 跌停 · ${base.length} 连跌≥2`;
  const mk = (label, n, days, tip) => {
    const el = document.createElement("div");
    el.className = "theme-item" + (state.ldDays === days ? " active" : "");
    el.title = tip || "";
    el.innerHTML = `<span class="t-name">${esc(label)}
        <span class="t-count">${n} 只</span></span>`;
    el.onclick = () => {
      state.ldDays = days;
      renderLimitDownList();
      renderLimitDownTable();
      if (isNarrow() && $("limitdownTable").querySelector("tbody tr")) {
        $("limitdownTable").scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    };
    list.appendChild(el);
  };
  mk("全部领跌", base.length, null, "连续跌停 ≥2 的全部个股");
  Object.keys(counts).sort((a, b) => Number(b) - Number(a)).forEach((k) => {
    mk(`${k} 连跌停`, counts[k], Number(k),
      `${k} 连跌停：连续 ${k} 个交易日封死跌停`);
  });
  A.stagger(list.querySelectorAll(".theme-item"));
  requestAnimationFrame(updateScrollHint);
}

function renderLimitDownTable() {
  const tbody = $("limitdownTable").querySelector("tbody");
  tbody.innerHTML = "";
  const rows = ldBase().filter(
    (x) => state.ldDays === null || x.days === Number(state.ldDays));
  $("leaderTitle").innerHTML = `领跌品种 ` +
    `<span class="hint">连跌停 ≥2${state.ldExcludeST ? " · 已排除 ST" : ""}` +
    `${state.ldDays ? ` · 只看 ${state.ldDays} 连` : ""} · ${rows.length} 只</span>`;
  if (!rows.length) {
    const tr = document.createElement("tr");
    tr.className = "leader-empty";
    tr.innerHTML = `<td colspan="7">今日没有连跌停 ≥2 的品种</td>`;
    tbody.appendChild(tr);
    return;
  }
  rows.forEach((x) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="ld-days">${x.days} 连</td>
      <td><span class="stock-code">${x.code}</span><span class="stock-name">${esc(x.name)}</span></td>
      <td class="pct">${x.pct.toFixed(2)}%</td>
      <td>${x.first_time || "-"}</td>
      <td>${x.last_time || "-"}</td>
      <td>${x.turnover_pct.toFixed(2)}%</td>
      <td>${(x.start_date || "").slice(5)}</td>`;
    tbody.appendChild(tr);
    bindRowCard(tr, x.code);
    tr.addEventListener("click", () => selectStockForNote(x.code, x.name));
  });
  A.stagger(tbody.querySelectorAll("tr"));
}

/* ---------- 复盘笔记（日 / 题材 / 个股三级） ---------- */
/* 保存一律用「输入时的快照」，不是保存时的 state——
   否则切日期/切板块之后，防抖才触发，内容会写到错误的日期上。 */
let notePending = null;          // {date, scope, key, content}

function noteKeyNow() {
  if (state.noteScope === "theme") return state.activeTheme || "";
  if (state.noteScope === "stock") return state.noteStock ? state.noteStock.code : "";
  return "";
}

function noteValueOf(scope, key) {
  const n = state.notes || {};
  if (scope === "day") return n.day || "";
  if (scope === "theme") return (n.themes || {})[key] || "";
  return (n.stocks || {})[key] || "";
}

function noteCountOf(n) {
  return ((n && n.day) ? 1 : 0)
    + Object.keys((n && n.themes) || {}).length
    + Object.keys((n && n.stocks) || {}).length;
}

function setNoteOpen(open) {
  state.noteOpen = !!open;
  localStorage.setItem("noteOpen", state.noteOpen ? "1" : "0");
  $("noteBody").hidden = !state.noteOpen;
  $("noteBar").classList.toggle("open", state.noteOpen);
  $("noteToggle").textContent = state.noteOpen ? "▴" : "▾";
  if (state.noteOpen) syncNoteInput();
}

/* 页签角标：本日=有无笔记，题材/个股=各自条数，0 条隐藏 */
function syncNoteBadges() {
  const n = state.notes || {};
  const counts = {
    day: n.day ? 1 : 0,
    theme: Object.keys(n.themes || {}).length,
    stock: Object.keys(n.stocks || {}).length,
  };
  document.querySelectorAll("#noteTabs .seg-btn").forEach((b) => {
    let badge = b.querySelector(".tab-badge");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "tab-badge";
      b.appendChild(badge);
    }
    const c = counts[b.dataset.scope] || 0;
    badge.textContent = c > 0 ? c : "";
    badge.classList.toggle("show", c > 0);
  });
}

function renderNoteBar() {
  const bar = $("noteBar");
  if (!bar) return;
  // 只在本会话首次渲染时按「有没有笔记」自动展开一次，之后听用户的
  if (!state.noteAutoOpened) {
    state.noteAutoOpened = true;
    if (noteCountOf(state.notes)) state.noteOpen = true;
  }
  $("noteBody").hidden = !state.noteOpen;
  bar.classList.toggle("open", state.noteOpen);
  $("noteToggle").textContent = state.noteOpen ? "▴" : "▾";
  syncNoteBadges();
  syncNoteInput();
}

function syncNoteInput() {
  const tabs = $("noteTabs");
  const input = $("noteInput");
  if (!tabs || !input) return;

  tabs.querySelector('[data-scope="stock"]').hidden = !state.noteStock;
  // 上下文没了就退回「本日」，避免写到一个不存在的 key 上
  if (state.noteScope === "theme" && !state.activeTheme) state.noteScope = "day";
  if (state.noteScope === "stock" && !state.noteStock) state.noteScope = "day";

  state.noteKey = noteKeyNow();
  [...tabs.querySelectorAll(".seg-btn")]
    .forEach((b) => b.classList.toggle("on", b.dataset.scope === state.noteScope));

  input.value = noteValueOf(state.noteScope, state.noteKey);
  input.placeholder = state.noteScope === "day"
    ? "今天怎么想的…（失焦自动保存，清空即删除）"
    : state.noteScope === "theme"
      ? `关于「${state.activeTheme}」的看法…`
      : `关于 ${state.noteStock ? state.noteStock.name : ""} 的看法…`;

  const cnt = noteCountOf(state.notes);
  $("noteMeta").textContent = input.value.length
    ? `${input.value.length} 字`
    : (cnt ? `本日 ${cnt} 条` : "");
  loadNoteHistory();
}

async function loadNoteHistory() {
  const box = $("noteHistory");
  if (!box) return;
  if (state.noteScope === "day" || !state.noteKey || !state.date) {
    box.hidden = true;
    return;
  }
  const q = `date=${state.date}&scope=${state.noteScope}` +
            `&key=${encodeURIComponent(state.noteKey)}`;
  try {
    const r = await api(`/api/notes?${q}`);
    const hist = (r.history || []).filter((h) => h.trade_date !== state.date);
    if (!hist.length) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<div class="nh-head">历史 · ${hist.length} 条</div>` +
      hist.map((h) => `<div class="nh-item">
        <span class="nh-date">${h.trade_date.slice(5)}</span>
        <span class="nh-text">${esc(h.content)}</span></div>`).join("");
  } catch (e) {
    box.hidden = true;
  }
}

function setNoteScope(scope) {
  if (!["day", "theme", "stock"].includes(scope)) return;
  if (scope === "theme" && !state.activeTheme) {
    if ($("noteMeta")) $("noteMeta").textContent = "先在左侧选一个题材";
    return;
  }
  if (scope === "stock" && !state.noteStock) return;
  flushNote();                    // 上一页签没存完的先发出去
  state.noteScope = scope;
  setNoteOpen(true);              // 点页签即展开，避免「按钮没反应」
  syncNoteInput();
}

/* 点表格行 = 选中个股（只记录，不打扰：不自动切页签、不自动展开） */
function selectStockForNote(code, name) {
  state.noteStock = { code, name };
  const tab = $("noteTabs").querySelector('[data-scope="stock"]');
  if (tab) tab.hidden = false;
  if (state.noteScope === "stock") syncNoteInput();
}

function applyNoteLocally(p, r) {
  const n = state.notes;
  if (!n) return;
  const text = (p.content || "").trim();
  if (p.scope === "day") {
    n.day = text;
  } else {
    const bucket = p.scope === "theme"
      ? (n.themes = n.themes || {}) : (n.stocks = n.stocks || {});
    if (text) bucket[p.key] = text;
    else delete bucket[p.key];
  }
  n.count = noteCountOf(n);
}

async function flushNote() {
  if (state.noteTimer) { clearTimeout(state.noteTimer); state.noteTimer = null; }
  const p = notePending;
  notePending = null;
  if (!p || !p.date) return;
  if (p.scope !== "day" && !p.key) return;
  try {
    const r = await post("/api/note", p);
    applyNoteLocally(p, r);
    syncNoteBadges();
    const t = new Date().toLocaleTimeString("zh-CN", { hour12: false }).slice(0, 5);
    if ($("noteMeta")) $("noteMeta").textContent = r.deleted ? "已清空" : `已保存 ${t}`;
  } catch (e) {
    if ($("noteMeta")) $("noteMeta").textContent = "保存失败: " + e.message;
  }
}

/* ---------- 个股悬浮卡：悬停梯队看涨停原因 / 题材 / 同题材共性 ---------- */
const cardCache = new Map();
let cardTimer = null;

function ensureCard() {
  let el = $("stockCard");
  if (!el) {
    el = document.createElement("div");
    el.id = "stockCard";
    el.className = "stock-card";
    document.body.appendChild(el);
  }
  return el;
}

function hideCard() {
  const el = $("stockCard");
  if (el) el.classList.remove("show");
}

function placeCard(el, x, y) {
  const gap = 14;
  const r = el.getBoundingClientRect();
  let left = x + gap;
  let top = y + gap;
  if (left + r.width > window.innerWidth - 10) left = x - r.width - gap;
  if (top + r.height > window.innerHeight - 10) top = window.innerHeight - r.height - 10;
  el.style.left = Math.max(10, left) + "px";
  el.style.top = Math.max(10, top) + "px";
}

function bindRowCard(tr, code) {
  tr.dataset.code = code;
  /* 触屏设备没有 hover：点一下直接把详情卡推到屏幕底部 */
  if (isTouch()) {
    tr.addEventListener("click", () => showCard(code, 0, 0, true));
    return;
  }
  tr.addEventListener("mouseenter", (e) => {
    clearTimeout(cardTimer);
    const { clientX: x, clientY: y } = e;
    cardTimer = setTimeout(() => showCard(code, x, y), 320);
  });
  tr.addEventListener("mousemove", (e) => {
    const el = $("stockCard");
    if (el && el.classList.contains("show")) placeCard(el, e.clientX, e.clientY);
  });
  tr.addEventListener("mouseleave", () => {
    clearTimeout(cardTimer);
    hideCard();
  });
}

async function showCard(code, x, y, sheet) {
  const key = `${state.date}:${code}`;
  const el = ensureCard();
  let c = cardCache.get(key);
  if (!c) {
    el.innerHTML = `<div class="sc-loading">加载中…</div>`;
    el.classList.add("show");
    if (!sheet) placeCard(el, x, y);
    try {
      c = await api(`/api/stock/card?date=${state.date}&code=${code}`);
      cardCache.set(key, c);
    } catch (err) {
      el.innerHTML = `<div class="sc-loading">${esc(err.message)}</div>`;
      return;
    }
  }
  el.innerHTML = cardHtml(c);
  el.classList.add("show");
  if (!sheet) placeCard(el, x, y);
}

function cardHtml(c) {
  const pct = Number(c.high_pct) || 0;
  const kws = (c.keywords || []).map((k) => `<span class="sc-kw">${esc(k)}</span>`).join("");
  const themes = (c.themes || []).map((t) =>
    `<span class="sc-theme">${esc(t.name)}${t.label ? `<i>${esc(t.label)}</i>` : ""}</span>`).join("");
  const common = (c.common || []).map((x) =>
    `<span class="sc-common">${esc(x.kw)}<i>×${x.n}</i></span>`).join("");
  const peers = (c.peers || []).map((p) =>
    `<span class="sc-peer">${esc(p.name)}${p.lianban ? `<i>${p.lianban}板</i>` : ""}</span>`).join("");
  const cpts = (c.concepts || []).map((n) => `<span class="sc-cpt">${esc(n)}</span>`).join("");
  const recent = (c.recent || []).length
    ? `<div class="sc-sec"><div class="sc-lab">最近涨停 <span class="sc-note">近 ${c.recent.length} 次</span></div>
        <div class="sc-recent">${c.recent.map((x) => `<div class="sc-recent-row">
          <span class="sc-rd">${esc((x.date || "").slice(5))}</span>
          <span class="sc-rt">${esc(x.zt_time || "-")}</span>
          <span class="sc-rr">${esc(x.reason || "无原因")}</span></div>`).join("")}</div></div>`
    : "";
  const myNote = c.note
    ? `<div class="sc-sec"><div class="sc-lab">我的笔记</div>
        <div class="sc-mynote">${esc(c.note)}</div></div>`
    : "";
  const fmv = c.float_mv ? (c.float_mv / 1e8).toFixed(1) + "亿" : "-";
  return `
    <div class="sc-head">
      <span class="sc-name">${esc(c.name)}</span>
      <span class="sc-status s${c.sealed}">${esc(c.status)}</span>
    </div>
    <div class="sc-sub">
      <span class="sc-code">${esc(c.code)}</span>
      <span class="sc-pct">${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%</span>
      <span class="sc-lb">${c.lianban_height ? c.lianban_height + "板" : "首板"}</span>
    </div>
    ${kws ? `<div class="sc-sec"><div class="sc-lab">涨停原因</div><div class="sc-kws">${kws}</div></div>` : ""}
    ${recent}
    ${myNote}
    ${themes ? `<div class="sc-sec"><div class="sc-lab">所属题材</div><div class="sc-kws">${themes}</div></div>` : ""}
    ${common ? `<div class="sc-sec"><div class="sc-lab">同题材共性 <span class="sc-note">算法归纳 · 非新闻</span></div>
       <div class="sc-kws">${common}</div>${peers ? `<div class="sc-peers">${peers}</div>` : ""}</div>` : ""}
    ${cpts ? `<div class="sc-sec"><div class="sc-lab">同花顺概念 <span class="sc-note">共 ${c.concept_total} 个</span></div>
       <div class="sc-kws">${cpts}</div></div>` : ""}
    <div class="sc-foot">封单 ${c.fengdan_pct ? c.fengdan_pct.toFixed(2) + "%" : "-"}
      · 换手 ${c.turnover ? c.turnover.toFixed(1) + "%" : "-"}
      · 上板 ${esc(c.zt_time || "-")} · 流通 ${fmv}</div>`;
}

/* ---------- 历史回顾（自定义下拉，避免原生 option 在 Windows 上样式失效） ---------- */
async function loadDates() {
  try {
    const dates = await api("/api/dates");
    const menu = $("historyMenu");
    menu.innerHTML = "";
    dates.forEach((row) => {
      const d = typeof row === "string" ? row : row.date;
      const holiday = typeof row === "string" ? false : !row.is_trading_day;
      const item = document.createElement("div");
      item.className = "dropdown-item";
      item.textContent = holiday ? `${d}（休市中）` : d;
      item.onclick = () => {
        closeDropdown();
        applyDate(d).catch((e) => setStatus("加载失败: " + e.message));
      };
      menu.appendChild(item);
    });
  } catch (e) { /* 无历史数据时静默 */ }
}

function toggleDropdown() {
  $("historyDropdown").classList.toggle("open");
}
function closeDropdown() {
  $("historyDropdown").classList.remove("open");
}

/* ---------- 个股查询（验证归类准不准） ---------- */
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

async function searchStock() {
  const q = $("stockSearch").value.trim();
  if (!q) return;
  setStatus(`查询「${q}」…`);
  try {
    const r = await api(`/api/stock/search?date=${state.date}&q=${encodeURIComponent(q)}`);
    renderSearch(r);
    setStatus(`查询「${q}」：${r.results.length} 条`);
  } catch (e) { setStatus("查询失败: " + e.message); }
}

function renderSearch(r) {
  $("searchTitle").textContent = `查询「${r.query}」 · ${r.date}`;
  $("searchBody").innerHTML = r.results.length
    ? r.results.map(stockCard).join("")
    : `<div class="sc-note">${esc(r.note || "未找到该股票")}</div>`;
  $("searchModal").classList.add("open");
}

function closeSearch() { $("searchModal").classList.remove("open"); }

/* ---------- 搜索实时建议（输入即搜，不用回车） ---------- */
async function suggestStock(q) {
  try {
    const r = await api(`/api/stock/search?date=${state.date}&q=${encodeURIComponent(q)}`);
    renderSuggest(r);
  } catch (e) { /* 静默失败，不打扰输入 */ }
}

function renderSuggest(r) {
  const box = $("searchSuggest");
  if (!r.results.length) {
    box.innerHTML = `<div class="suggest-empty">未找到「${esc(r.query)}」</div>`;
  } else {
    box.innerHTML = r.results.map((s) => `
      <div class="suggest-item" onclick="pickStock('${s.code}')">
        <span class="suggest-code">${s.code}</span>
        <span class="suggest-name">${s.name}</span>
        <span class="suggest-status">${s.status}</span>
      </div>`).join("");
  }
  box.classList.add("open");
}

function pickStock(code) {
  $("stockSearch").value = code;
  closeSuggest();
  searchStock();
}

function closeSuggest() { $("searchSuggest").classList.remove("open"); }

function stockCard(s) {
  const badgeCls = s.sealed === 1 ? "" : s.sealed === 2 ? "alt" : "none";
  const stats = [
    `连板 <b>${s.lianban_height ? s.lianban_height + "板" : "-"}</b>`,
    `涨幅 <b>${s.high_pct ? Number(s.high_pct).toFixed(2) + "%" : "-"}</b>`,
    `上板 <b>${esc(s.zt_time || "-")}</b>`,
  ];
  if (s.turnover) stats.push(`换手 <b>${Number(s.turnover).toFixed(1)}%</b>`);
  const themes = s.themes.length
    ? s.themes.map((t) => {
        const rank = t.leader_label ? " · " + esc(t.leader_label)
          : t.final_rank ? " · #" + t.final_rank : "";
        return `<span class="sc-tag hot">${esc(t.theme_name)} ${Number(t.zt_count || 0)}只涨停${rank}</span>`;
      }).join("")
    : `<span class="sc-tag">未归入任何题材</span>`;
  const concepts = s.concepts.length
    ? s.concepts.slice(0, 12).map((c) => `<span class="sc-tag">${esc(c)}</span>`).join("")
    : `<span class="sc-tag">无概念缓存</span>`;
  let note = "";
  if (!s.in_pool) {
    note = `<div class="sc-note">当日未涨停，也未进入创/科异动池（异动池口径：30/68 开头且涨幅 &gt;9.90%）</div>`;
  } else if (!s.themes.length) {
    note = `<div class="sc-note">在当日池中，但没被任何题材吸收：涨停原因未命中主线词，也不属于该主线核心概念。</div>`;
  }
  const reasonText = s.reason || (s.sealed === 2
    ? "（创/科异动无涨停原因，按同花顺概念归属）"
    : "（数据源未给原因）");
  const anomalyLine = s.anomaly_content
    ? `<div class="sc-reason"><b>异动解读：</b>${esc(s.anomaly_content)}</div>` : "";
  return `
    <div class="stock-result">
      <div class="sc-head">
        <span class="sc-name">${esc(s.name || "-")}</span>
        <span class="sc-code">${esc(s.code)}</span>
        ${s.anomaly_tag ? `<span class="sc-badge alt">${esc(s.anomaly_tag)}</span>` : ""}
        <span class="sc-badge ${badgeCls}">${esc(s.status)}</span>
      </div>
      <div class="sc-reason"><b>${s.sealed === 2 ? "异动原因" : "涨停原因"}：</b>${esc(reasonText)}</div>
      ${anomalyLine}
      <div class="sc-stats">${stats.join("")}</div>
      <div class="sc-section"><b>所属题材：</b>${themes}</div>
      <div class="sc-section"><b>同花顺概念：</b>${concepts}${s.concept_total > 12 ? `<span class="sc-note"> 共 ${s.concept_total} 个</span>` : ""}</div>
      ${note}
    </div>`;
}

/* ---------- 补全候选（板块外围概念里未纳入的池内个股） ---------- */
async function showCandidates() {
  if (!state.activeTheme) return setStatus("请先在左侧选择题材");
  setStatus(`查看「${state.activeTheme}」补全候选…`);
  try {
    const r = await api(`/api/theme/candidates?date=${state.date}&theme=${encodeURIComponent(state.activeTheme)}`);
    renderCandidates(r);
    setStatus(`「${r.theme}」补全候选：${r.total} 只`);
  } catch (e) { setStatus("候选查询失败: " + e.message); }
}

function renderCandidates(r) {
  $("searchTitle").textContent = `${r.theme} · 补全候选 ${r.total} 只 · ${r.date}`;
  if (!r.groups.length) {
    const core = (r.core_concepts || []).join("、") || "未配置";
    $("searchBody").innerHTML = `<div class="sc-note">没有外围概念候选。核心概念（${esc(core)}）已全量纳入本板块。</div>`;
  } else {
    const parts = r.groups.map((g) => `
      <div class="cand-group">
        <div class="cand-head">${esc(g.concept)} · ${g.count} 只</div>
        ${g.stocks.map((s) => `
          <div class="cand-row">
            <span class="sc-name">${esc(s.name)}</span>
            <span class="sc-code">${esc(s.code)}</span>
            <span class="sc-badge ${s.status === "涨停" ? "" : "alt"}">${esc(s.status)}</span>
            <span class="cand-reason">${esc(s.reason || "—")}</span>
          </div>`).join("")}
      </div>`).join("");
    $("searchBody").innerHTML = parts +
      `<div class="sc-note">这些股只命中「外围概念」，不在核心概念里，所以没有自动并入。
       判断确实属于主线的话，把对应概念名加进 config/default.yaml 的 theme_core_concepts 即可。</div>`;
  }
  $("searchModal").classList.add("open");
}

/* ---------- 事件绑定 ---------- */
$("tradeDate").onchange = (e) => {
  applyDate(e.target.value).catch((err) => setStatus("加载失败: " + err.message));
};

$("historyBtn").onclick = (e) => { e.stopPropagation(); toggleDropdown(); };
document.addEventListener("click", (e) => {
  if (!$("historyDropdown").contains(e.target)) closeDropdown();
});

// 搜索实时反馈：输入即搜（debounce 300ms），不用回车
let searchTimer = null;
$("stockSearch").addEventListener("input", (e) => {
  const q = e.target.value.trim();
  clearTimeout(searchTimer);
  if (!q) { closeSuggest(); return; }
  searchTimer = setTimeout(() => suggestStock(q), 300);
});
$("stockSearch").onkeydown = (e) => {
  if (e.key === "Enter") { e.preventDefault(); searchStock(); }
};
// 点击搜索框外部关闭下拉
document.addEventListener("click", (e) => {
  if (!e.target.closest(".search-field")) closeSuggest();
});
$("btnCloseSearch").onclick = closeSearch;
$("searchModal").onclick = (e) => {
  if (e.target === $("searchModal")) closeSearch();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeSearch();
});

$("btnFetch").onclick = async () => {
  setStatus("采集中（涨停池+炸板池+连板更新）…");
  try {
    const r = await post("/api/fetch", { date: state.requestedDate || state.date });
    const head = r.is_holiday
      ? `${r.requested_date} 休市 · 已采集 ${r.trade_date}：`
      : "采集完成：";
    let msg = `${head}涨停 ${r.zt} 只，炸板 ${r.zhaban} 只`;
    if (r.is_intraday) msg += "（盘中快照，收盘后请重新采集）";
    if (r.auto_run && r.auto_run.skipped === false) {
      msg += `，已复盘 ${r.auto_run.themes_count || 0} 个题材`;
    } else if (r.auto_run && r.auto_run.reason) {
      msg += `，${r.auto_run.reason}`;
    }
    setStatus(msg);
    await applyDate(state.requestedDate || state.date, { silent: true });
    setStatus(msg);
  } catch (e) { setStatus("采集失败: " + e.message); }
};

$("btnBackfill").onclick = async () => {
  const raw = prompt(
    "回填最近多少个交易日？\n（4 月起约需 150；库里已有的日期会自动跳过，可反复跑）",
    "30");
  if (raw === null) return;
  const days = Math.max(1, Math.min(400, parseInt(raw, 10) || 30));
  if (!confirm(`将回填最近 ${days} 个交易日的涨停/题材数据（约需几分钟），确定？`)) return;
  setStatus(`历史回填中…（最近 ${days} 个交易日，请勿关闭页面）`);
  try {
    const r = await post("/api/backfill", { days });
    const fail = (r.failed || []).length;
    setStatus(`历史回填完成：新增 ${r.done.length} 个交易日` +
      (r.skipped ? `，跳过已有 ${r.skipped}` : "") +
      (fail ? `，失败 ${fail} 天（可再点一次补齐）` : ""));
    await loadDates();
    await applyDate(state.requestedDate || state.date, { silent: true });
  } catch (e) { setStatus("历史回填失败: " + e.message); }
};

$("btnRun").onclick = async () => {
  setStatus("复盘计算中…");
  try {
    const r = await post("/api/run", { date: state.requestedDate || state.date });
    const head = r.is_holiday
      ? `${r.requested_date} 休市 · 已用 ${r.trade_date} 复盘：`
      : "复盘完成：";
    let msg = `${head}${r.themes_count || 0} 个题材，${r.exported} 只成分股`;
    if (r.is_intraday) msg += "（盘中快照，收盘后请重新复盘）";
    await applyDate(state.requestedDate || state.date, { silent: true });
    setStatus(msg);
  } catch (e) { setStatus("复盘失败: " + e.message); }
};

/* ---------- 导入同花顺：粘贴 / 生成 TXT / 生成图片 ---------- */
// 粘贴：同花顺一次粘贴有 200 字上限，自动分组逐组复制
// TXT ：一个文件装整个板块，「添加股票 → 上传 txt」一次导入（主力路径）
// 图片：同花顺图片识别只认 6 位数字、一次 10~20 只，按 12 只一批出图（兜底路径）
let clipState = { sizes: [], index: 0, total: 0, count: 0, scope: "single" };
let thsState = { scope: "single", source: "", dir: "", files: [], images: [], skipped: [],
                 total: 0, themes: 0, days: 1, dates: [], rangeLabel: "" };
let imgOpt = { font: 40, line: 56, pad: 36, dpr: 2 };

/* 「合并最近 N 个交易日」：上限来自输入框的 max，兜底 5 */
function readThsDays() {
  const inp = $("thsDays");
  const cap = Math.max(1, parseInt((inp && inp.max) || "5", 10) || 5);
  const raw = parseInt((inp && inp.value) || "1", 10);
  return Math.max(1, Math.min(Number.isFinite(raw) ? raw : 1, cap));
}

/* 把后端解析出的日期集合写到输入框旁边：多日时显示「首 ~ 尾（N 个交易日）」 */
function setThsRange(r) {
  if (r && Array.isArray(r.dates)) {
    thsState.dates = r.dates;
    thsState.rangeLabel = r.range_label || "";
  }
  const el = $("thsRange");
  if (!el) return;
  if (!thsState.rangeLabel) { el.textContent = ""; return; }
  el.textContent = thsState.dates.length > 1
    ? `${thsState.rangeLabel}（${thsState.dates.length} 天，同一题材合并）`
    : thsState.rangeLabel;
}

function openThs() {
  const dragon = state.view === "dragon";
  const fb = state.view === "fb";
  if (!dragon && !fb && !state.activeTheme) return setStatus("请先在左侧选择题材");
  const keepDays = thsState.days || 1;   // 记住上次选的合并天数，其余状态重置
  thsState = { scope: "single", source: dragon ? "dragon" : (fb ? "firstboard" : ""), dir: "",
               files: [], images: [], skipped: [],
               total: 0, themes: 0, days: keepDays, dates: [], rangeLabel: "" };
  // 页面缓存与脚本版本不一致时缺 #thsModal：退化成纯粘贴，绝不抛错
  // （顶层抛错会中断后续所有绑定，白天模式按钮就是这么失效的）
  if (!$("thsModal")) {
    doClip(0)
      .then(() => { const m = $("clipModal"); if (m) m.classList.add("open"); })
      .catch((e) => setStatus("复制失败: " + e.message));
    return;
  }
  const clear = (id) => { const el = $(id); if (el) el.innerHTML = ""; };
  clear("thsFiles");
  clear("thsHint");
  clear("thsProgress");
  const dayInput = $("thsDays");
  if (dayInput) dayInput.value = thsState.days;
  // 爆量龙池自带 30 日滚动窗口，不参与「合并最近 N 个交易日」
  const dayRow = $("thsDaysRow");
  if (dayRow) dayRow.hidden = dragon || fb;
  setThsRange();
  const single = $("thsIncludeSingle");
  if (single) single.checked = false;
  renderThsScope();
  $("thsModal").classList.add("open");
  doClip(0).catch((e) => {
    const hint = $("clipHint");
    if (hint) hint.textContent = e.message;
    const box = $("clipGroups");
    if (box) box.innerHTML = "";
    const next = $("btnClipNext");
    if (next) {
      next.textContent = "剪贴板不可用，请用下面的「生成 TXT」";
      next.onclick = null;
    }
  });
}

/* 爆量龙模式下的导出范围：single=左栏当前筛选的命中日，all=整个池子 */
function dragonHitDate() {
  return thsState.source === "dragon" && thsState.scope === "single"
    ? (state.dragonDate || "") : "";
}

function renderThsScope() {
  const dragon = thsState.source === "dragon";
  const fb = thsState.source === "firstboard";
  const pool = dragon || fb;
  document.querySelectorAll("#thsScope .seg-btn").forEach((b) => {
    b.classList.toggle("on", b.dataset.scope === thsState.scope);
    b.textContent = pool
      ? (b.dataset.scope === "single" ? "当前筛选" : "整个池子")
      : (b.dataset.scope === "single" ? "当前题材" : "全部题材");
  });
  const sub = $("thsSub");
  if (sub) {
    const range = (!pool && thsState.dates.length > 1) ? ` · 近 ${thsState.dates.length} 日合并` : "";
    sub.textContent = dragon
      ? (thsState.scope === "all" ? "爆量龙池（整个池子）"
         : `爆量龙池${state.dragonDate ? " · 命中日 " + state.dragonDate : "（全部）"}`)
      : fb
        ? `首板强筹 · ${state.fbDate || state.date}${state.fbOnlyStrong ? " · 仅强筹码" : ""}`
      : (thsState.scope === "single"
        ? `当前题材：${state.activeTheme || "未选择"}`
        : "全部题材，每个题材一个板块") + range;
  }
  const row = $("thsIncludeRow");
  if (row) row.hidden = pool || thsState.scope !== "all";
}

async function doClip(idx) {
  const dragon = thsState.source === "dragon";
  const fb = thsState.source === "firstboard";
  const pool = dragon || fb;
  const r = await post("/api/clipboard", {
    date: fb ? (state.fbDate || state.date) : state.date,
    theme: (!pool && thsState.scope === "single") ? state.activeTheme : null,
    group_index: idx,
    days: pool ? 1 : thsState.days,
    source: thsState.source,
    hit_date: dragonHitDate(),
    strong_only: (dragon && state.dragonOnlyStrong) || (fb && state.fbOnlyStrong),
  });
  clipState = {
    sizes: r.group_sizes, index: idx, total: r.total_groups,
    count: r.count, scope: thsState.scope,
  };
  setThsRange(r);
  renderThsScope();
  renderClip();
}

function renderClip() {
  const label = thsState.source === "dragon"
    ? `「${thsState.scope === "all" ? "爆量龙池" : "爆量龙" + (state.dragonDate ? "·" + state.dragonDate.slice(5) : "")}」`
    : thsState.source === "firstboard"
      ? `「首板强筹${state.fbDate ? "·" + state.fbDate.slice(5) : ""}${state.fbOnlyStrong ? "·仅强" : ""}」`
    : (clipState.scope === "single" ? `「${state.activeTheme}」` : "全部题材");
  const dayTag = thsState.dates.length > 1 ? `近 ${thsState.dates.length} 日` : "";
  const hint = $("clipHint");
  if (hint) {
    const head = clipState.total > 1
      ? `${label}${dayTag}共 ${clipState.count} 只代码，超过同花顺单次粘贴上限，分 ${clipState.total} 组逐组复制`
      : `${label}${dayTag}共 ${clipState.count} 只代码，一次粘贴即可`;
    hint.textContent = clipState.total > 10
      ? `${head} · 组数较多，建议改用下面的「生成 TXT」`
      : head;
  }
  const box = $("clipGroups");
  if (!box) return;
  box.innerHTML = "";
  clipState.sizes.forEach((size, i) => {
    const done = i <= clipState.index;
    const div = document.createElement("div");
    div.className = "clip-group" + (done ? " done" : "") + (i === clipState.index ? " current" : "");
    div.title = "点这一组直接复制";
    div.innerHTML = `<span class="clip-no">第 ${i + 1} 组</span>
                     <span class="clip-size">${size} 只</span>
                     <span class="clip-status">${done ? "✓ 已复制" : "待复制"}</span>`;
    /* 组数多时逐组点「下一组」太累：点哪组就复制哪组（按钮保留，顺序粘贴仍然顺手） */
    div.onclick = () => { doClip(i).catch((e) => setStatus("复制失败: " + e.message)); };
    box.appendChild(div);
  });
  const next = clipState.index + 1;
  const btn = $("btnClipNext");
  if (next >= clipState.total) {
    btn.textContent = "全部复制完成";
    btn.onclick = closeClip;
  } else {
    btn.textContent = `复制第 ${next + 1} 组（${clipState.sizes[next]} 只）`;
    btn.onclick = async () => { await doClip(next); };
  }
}

function closeClip() {
  const m = $("thsModal") || $("clipModal");
  if (m) m.classList.remove("open");
}

/* 生成 TXT */
async function doThsTxt() {
  const btn = $("thsTxtBtn");
  btn.disabled = true;
  $("thsProgress").textContent = "正在生成…";
  const dragon = thsState.source === "dragon";
  const fb = thsState.source === "firstboard";
  const pool = dragon || fb;
  try {
    const r = await post("/api/export/ths", {
      date: fb ? (state.fbDate || state.date) : state.date,
      theme: (!pool && thsState.scope === "single") ? state.activeTheme : null,
      scope: thsState.scope,
      include_single: $("thsIncludeSingle").checked,
      days: pool ? 1 : thsState.days,
      source: thsState.source,
      hit_date: dragonHitDate(),
      strong_only: (dragon && state.dragonOnlyStrong) || (fb && state.fbOnlyStrong),
    });
    setThsRange(r);
    renderThsScope();
    thsState.dir = r.dir || "";
    thsState.files = r.files || [];
    thsState.skipped = r.skipped || [];
    thsState.total = r.total || 0;
    thsState.themes = r.themes || 0;
    renderThsFiles(r.hint);
    const dayTag = thsState.dates.length > 1 ? `近 ${thsState.dates.length} 日 · ` : "";
    $("thsProgress").textContent = r.total
      ? `${dayTag}已生成 ${thsState.files.length} 个 txt，共 ${r.total} 只 / ${r.themes} 个题材`
      : "";
    if (r.dir && $("thsReveal").checked && thsState.files.length) {
      await revealPath(thsState.files[0].path);
    }
  } catch (e) {
    $("thsProgress").textContent = "生成失败: " + e.message;
  } finally {
    btn.disabled = false;
  }
}

/* 生成图片：canvas 渲染 → base64 → 一次回传落盘 */
async function doThsImg() {
  const dragon = thsState.source === "dragon";
  const fb = thsState.source === "firstboard";
  const pool = dragon || fb;
  if (!pool && thsState.scope !== "single") {
    return setStatus("图片请切到「当前题材」再生成：同花顺一次只识别 10~20 只");
  }
  const btn = $("thsImgBtn");
  btn.disabled = true;
  $("thsProgress").textContent = "正在渲染图片…";
  try {
    const r = await post("/api/export/ths", {
      date: fb ? (state.fbDate || state.date) : state.date,
      theme: pool ? null : state.activeTheme, scope: "single",
      include_single: false,
      days: pool ? 1 : thsState.days,
      source: thsState.source,
      hit_date: dragonHitDate(),
      strong_only: (dragon && state.dragonOnlyStrong) || (fb && state.fbOnlyStrong),
    });
    setThsRange(r);
    if (r.img_opt) imgOpt = r.img_opt;
    if (!r.images || !r.images.length) {
      $("thsProgress").textContent = r.hint || "没有可出图的题材";
      return;
    }
    thsState.dir = r.dir || "";
    thsState.files = r.files || [];
    renderThsFiles(r.hint);

    const canvases = [];
    for (const b of r.images) canvases.push(await codeCanvas(b.codes));
    $("thsProgress").textContent = `已渲染 ${canvases.length} 张，正在保存…`;

    /* 手机没有「本地磁盘」这个概念：不往电脑落盘，直接交到相册/系统分享 */
    if (isNarrow()) {
      const res = await saveImagesToPhone(canvases);
      $("thsProgress").textContent = res.msg;
      return;
    }

    const items = canvases.map((c, i) => ({
      path: r.images[i].path,
      data_b64: c.toDataURL("image/png").split(",")[1],
    }));
    const up = await post("/api/export/ths/image", { items });
    let msg = `图片已保存 ${up.saved}/${items.length} 张`;
    if (up.failed && up.failed.length) {
      msg += `，${up.failed.length} 张失败（${up.failed.map((f) => f.name).join("、")}）`;
    }
    if (items.length > 3) msg += " · 张数较多，建议优先用 TXT";
    $("thsProgress").textContent = msg;
    if ($("thsReveal").checked) await revealPath(r.images[0].path);
  } catch (e) {
    $("thsProgress").textContent = "图片生成失败: " + e.message + "（TXT 已可用）";
  } finally {
    btn.disabled = false;
  }
}

/* 白底黑字、单列竖排、图内只有 6 位数字 —— 同花顺 OCR 只认代码，
   混进日期/题材名会被当成股票代码读走 */
async function codeCanvas(codes) {
  const { font, line, pad, dpr } = imgOpt;
  try { await document.fonts.ready; } catch (_) { /* 老浏览器忽略 */ }
  const spec = `600 ${font}px Consolas, "SF Mono", "DejaVu Sans Mono", monospace`;
  const probe = document.createElement("canvas").getContext("2d");
  probe.font = spec;
  const w = Math.ceil(probe.measureText("000000").width) + pad * 2;
  const h = pad * 2 + codes.length * line;

  const c = document.createElement("canvas");
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const g = c.getContext("2d");
  g.scale(dpr, dpr);
  g.fillStyle = "#ffffff";          // 必须实底：透明底会被 OCR 当黑底，直接废
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#000000";
  g.font = spec;
  g.textAlign = "center";
  g.textBaseline = "middle";
  codes.forEach((code, i) => g.fillText(code, w / 2, pad + line * (i + 0.5)));
  return c;
}

/* ---------- 手机端图片落地 ----------
   桌面走「POST 给后端写磁盘」，手机没有可写的路径，改走两条路：
   1) 有 Web Share API（HTTPS 页面）→ 调系统分享面板，用户选「存储到照片」
   2) 纯 http（局域网直连）→ 页面内预览，长按图片存相册
   不再用 <a download>：多张连续下载会被浏览器拦，且 iOS 落在「文件」里不直观。 */
function canvasToFile(canvas, name) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      resolve(blob ? new File([blob], name, { type: "image/png" }) : null);
    }, "image/png");
  });
}

function showImagePreview(canvases) {
  const box = $("thsFiles");
  if (!box) return;
  box.innerHTML = "";
  canvases.forEach((c, i) => {
    const img = document.createElement("img");
    img.src = c.toDataURL("image/png");
    img.className = "ths-preview";
    img.alt = `第 ${i + 1} 张`;
    box.appendChild(img);
  });
}

async function saveImagesToPhone(canvases) {
  const safe = (state.activeTheme || "题材").replace(/[\\/:*?"<>|\s]/g, "");
  /* 多日合并时文件名用区间（state.date 只代表请求的那一天，会和张数对不上） */
  const stamp = thsState.rangeLabel
    ? thsState.rangeLabel.replace(/\s*~\s*/, "_").replace(/\s/g, "")
    : state.date;
  const files = [];
  for (let i = 0; i < canvases.length; i++) {
    const f = await canvasToFile(canvases[i], `${safe}_${stamp}_${i + 1}.png`);
    if (f) files.push(f);
  }
  if (!files.length) return { mode: "none", count: 0, msg: "图片生成失败，可改用 TXT" };

  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title: `复盘吧 · ${state.activeTheme || ""}` });
      return { mode: "share", count: files.length,
               msg: `已交给系统分享，选「存储到照片」；共 ${files.length} 张` };
    } catch (e) {
      if (e && e.name === "AbortError") return { mode: "abort", count: 0, msg: "已取消" };
      /* 其他异常继续走预览 */
    }
  }

  showImagePreview(canvases);
  return { mode: "preview", count: files.length,
           msg: `已生成 ${files.length} 张：长按图片 → 存储到照片，再去同花顺「添加股票 → 上传图片」` };
}

function renderThsFiles(hint) {
  const box = $("thsFiles");
  box.innerHTML = "";
  const notes = [];
  if (hint) notes.push(hint);
  if (thsState.skipped.length) {
    const names = thsState.skipped.slice(0, 4).map((s) => s.theme).join("、");
    notes.push(`另有 ${thsState.skipped.length} 个只含 1 只的题材未导出（${names}…）`);
  }
  $("thsHint").textContent = notes.join(" · ");
  /* 手机上没有可操作的本地路径，文件行和「定位」按钮都是干扰 */
  if (isNarrow()) return;
  thsState.files.forEach((f) => {
    const row = document.createElement("div");
    row.className = "ths-file";
    row.innerHTML = `<span class="ths-file-name">${esc(f.name)}</span>
                     <span class="ths-count">${f.count} 只</span>
                     <button class="ghost ths-loc" title="在资源管理器中定位">定位</button>`;
    row.querySelector(".ths-loc").onclick = () => revealPath(f.path);
    box.appendChild(row);
  });
}

async function revealPath(p) {
  const hint = $("thsHint");
  if (!p) {                              // 刷新后 state 清空，别静默失败
    if (hint) hint.textContent = "还没有可定位的文件，请先点「生成 TXT」";
    return;
  }
  try {
    const r = await post("/api/export/reveal", { path: p });
    if (!r.ok && hint) hint.textContent = r.hint || "";
  } catch (e) {
    let msg = `无法自动打开：${p}`;
    try { await navigator.clipboard.writeText(p); msg += "（路径已复制）"; } catch (_) {}
    if (hint) hint.textContent = msg;
  }
}

/* 打开当日导出目录：目录由后端按日期解析，不依赖前端 state（刷新后会是空的） */
async function openThsFolder() {
  const hint = $("thsHint");
  try {
    const r = await post("/api/export/open", { date: state.date, days: thsState.days });
    if (hint) hint.textContent = r.ok ? "" : (r.hint || "");
  } catch (e) {
    if (hint) hint.textContent = "打开文件夹失败: " + e.message;
  }
}

const _bind = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
_bind("btnCandidates", showCandidates);
_bind("btnTheme", toggleTheme);
_bind("btnCloseAssign", closeAssign);

/* ---------- 手机端「更多」菜单（桌面端这些按钮是摊平的，按钮本身不显示） ---------- */
(function bindMore() {
  const btn = $("btnMore");
  const panel = $("morePanel");
  const header = document.querySelector("header");
  if (!btn || !panel || !header) return;

  const setOpen = (on) => {
    header.classList.toggle("more-open", on);
    btn.setAttribute("aria-expanded", on ? "true" : "false");
  };

  btn.onclick = (e) => {
    e.stopPropagation();
    setOpen(!header.classList.contains("more-open"));
  };

  panel.addEventListener("click", (e) => {
    if (e.target.closest("#historyDropdown")) return;   // 下拉里还有一层，别抢
    if (e.target.closest("button")) setOpen(false);
  });

  document.addEventListener("click", (e) => {
    if (!header.classList.contains("more-open")) return;
    if (e.target.closest("#morePanel") || e.target.closest("#btnMore")) return;
    setOpen(false);
  });

  window.addEventListener("resize", () => { if (!isNarrow()) setOpen(false); });
})();

/* 触屏：点空白处收掉个股详情卡（桌面靠 mouseleave，手机没有） */
document.addEventListener("click", (e) => {
  if (!isTouch()) return;
  const el = $("stockCard");
  if (!el || !el.classList.contains("show")) return;
  if (el.contains(e.target) || e.target.closest("#leaderTable tr, .ldr-row")) return;
  el.classList.remove("show");
});
{
  const f = $("assignFilter");
  if (f) f.oninput = (e) => renderAssignList(e.target.value);
  const m = $("assignModal");
  if (m) m.onclick = (e) => { if (e.target === m) closeAssign(); };
}

/* ---------- 应用内更新 ---------- */
let updateInfo = null;

async function checkUpdate() {
  try {
    const r = await api("/api/update/check");
    updateInfo = r;
    const btn = $("btnUpdate");
    if (r && r.has_update) {
      btn.hidden = false;
      btn.textContent = `更新 v${r.latest}`;
      btn.title = (r.notes || "") + `（当前 ${r.current}）`;
    } else {
      btn.hidden = true;
    }
  } catch (e) { /* 忽略网络错误 */ }
}

function waitForRestart() {
  const started = Date.now();
  const timer = setInterval(async () => {
    try {
      const r = await api("/api/version");
      if (r && r.version) { clearInterval(timer); location.reload(); }
    } catch (e) { /* 服务还没起来 */ }
    if (Date.now() - started > 90000) clearInterval(timer);
  }, 2000);
}

$("btnUpdate").onclick = async () => {
  if (!updateInfo || !updateInfo.has_update) return;
  const ok = confirm(`发现新版本 ${updateInfo.latest}（当前 ${updateInfo.current}）。\n更新会重启程序，data/ 与 .env 会保留，继续？`);
  if (!ok) return;
  setStatus("正在下载更新…");
  $("btnUpdate").disabled = true;
  try {
    const r = await post("/api/update/apply", {});
    if (!r.ok) {
      setStatus("更新失败：" + (r.message || "未知错误"));
      $("btnUpdate").disabled = false;
      return;
    }
    setStatus("更新中，程序将自动重启，请稍候…");
    waitForRestart();
  } catch (e) {
    setStatus("更新失败: " + e.message);
    $("btnUpdate").disabled = false;
  }
};

/* ---------- 版本自检：前端有更新时自动刷新，避免旧页面调新接口报错 ---------- */
const APP_VERSION = (document.querySelector('meta[name="app-version"]') || {}).content || "";
async function checkAppVersion() {
  try {
    const r = await api("/api/version");
    if (r && r.version && APP_VERSION && r.version !== APP_VERSION) {
      setStatus("检测到前端已更新，正在自动刷新…");
      setTimeout(() => location.reload(), 600);
    }
  } catch (e) { /* 网络抖动忽略 */ }
}
setInterval(checkAppVersion, 30000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkAppVersion();
});

/* ---------- 导入同花顺面板绑定（缺节点只跳过，不牵连其它按钮） ---------- */
function bindThs() {
  const btn = $("btnClipboard");
  if (btn) btn.onclick = openThs;
  if (!$("thsModal")) return;            // 旧页面：openThs 内部已退化为纯粘贴

  /* 记住上次选的「合并最近 N 个交易日」，下次打开弹窗直接用 */
  try {
    const saved = parseInt(localStorage.getItem("ths.days") || "1", 10);
    const cap = Math.max(1, parseInt(($("thsDays") || {}).max || "5", 10) || 5);
    if (Number.isFinite(saved) && saved >= 1) thsState.days = Math.min(saved, cap);
  } catch (_) { /* 隐私模式忽略 */ }
  const scope = $("thsScope");
  if (scope) {
    scope.onclick = async (e) => {
      const b = e.target.closest(".seg-btn");
      if (!b || b.dataset.scope === thsState.scope) return;
      thsState.scope = b.dataset.scope;
      renderThsScope();
      try {
        await doClip(0);
      } catch (err) {
        const h = $("clipHint");
        if (h) h.textContent = err.message;
      }
    };
  }
  const close = $("btnCloseThs");
  if (close) close.onclick = closeClip;
  const modal = $("thsModal");
  if (modal) modal.onclick = (e) => { if (e.target === modal) closeClip(); };
  const txt = $("thsTxtBtn");
  if (txt) txt.onclick = doThsTxt;
  const img = $("thsImgBtn");
  if (img) img.onclick = doThsImg;
  const openBtn = $("thsOpenBtn");
  if (openBtn) openBtn.onclick = openThsFolder;

  /* 合并最近 N 个交易日：改了就重新解析粘贴分组，并把上一次的文件结果清掉
     （N 变了，旧目录和旧文件行都已经不对应）。防抖 300ms，避免连点数字框发一串请求 */
  const daysInput = $("thsDays");
  if (daysInput) {
    let timer = 0;
    daysInput.onchange = daysInput.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const n = readThsDays();
        daysInput.value = n;
        if (n === thsState.days) return;
        thsState.days = n;
        thsState.dates = [];
        thsState.rangeLabel = "";
        try { localStorage.setItem("ths.days", String(n)); } catch (_) { /* 隐私模式忽略 */ }
        const rng = $("thsRange");
        if (rng) rng.textContent = "解析中…";
        ["thsFiles", "thsProgress", "thsHint"].forEach((id) => {
          const el = $(id);
          if (el) el.innerHTML = "";
        });
        try {
          await doClip(0);
        } catch (err) {
          if (rng) rng.textContent = err.message;
        }
      }, 300);
    };
  }
}
try { bindThs(); } catch (e) { console.error("绑定导入同花顺面板失败", e); }

/* ---------- 题材框架管理（开盘啦层级表） ---------- */
const fwState = { groups: [], query: "", onlyManual: false, timer: 0 };

async function loadFramework(q = "") {
  const r = await api(`/api/framework/themes?q=${encodeURIComponent(q)}`);
  fwState.groups = r.groups || [];
  const s = r.stats || {};
  $("fwStats").textContent =
    `${s.themes || 0} 个一级题材 · ${s.total || 0} 条` +
    (s.manual ? ` · 手工 ${s.manual}` : "") +
    (s.disabled ? ` · 停用 ${s.disabled}` : "");
  renderFramework();
}

function fwRow(theme, sub, item, isThemeRow) {
  const badge = item.source === "manual"
    ? `<span class="fw-badge manual">手工</span>`
    : `<span class="fw-badge">框架</span>`;
  const off = item.enabled === 0 ? " off" : "";
  const label = isThemeRow ? theme : sub;
  const note = item.note ? `<span class="fw-note">${esc(item.note)}</span>` : "";
  const toggleText = item.enabled === 0 ? "启用" : "停用";
  const delBtn = item.source === "manual"
    ? `<button data-act="del">删除</button>` : "";
  return `
    <div class="fw-row${off}" data-theme="${esc(theme)}" data-sub="${esc(sub)}">
      <span class="fw-label">${esc(label)}</span>
      ${badge}${note}
      <span class="fw-row-actions">
        <button data-act="rename">改名</button>
        <button data-act="toggle">${toggleText}</button>
        ${delBtn}
      </span>
    </div>`;
}

function renderFramework() {
  const box = $("fwList");
  let groups = fwState.groups;
  if (fwState.onlyManual) {
    groups = groups
      .map((g) => {
        const subs = (g.subs || []).filter((s) => s.source === "manual");
        if (g.source !== "manual" && !subs.length) return null;
        return { ...g, subs };
      })
      .filter(Boolean);
  }
  if (!groups.length) {
    box.innerHTML = `<div class="sc-note">没有匹配的题材</div>`;
    return;
  }
  box.innerHTML = groups.map((g) => `
    <div class="fw-group">
      ${fwRow(g.theme_name, "", g, true)}
      <div class="fw-subs">
        ${(g.subs || []).map((s) => fwRow(g.theme_name, s.sub_name, s, false)).join("")}
        <button class="fw-add-sub" data-act="add-sub" data-theme="${esc(g.theme_name)}">+ 添加细分词</button>
      </div>
    </div>`).join("");
}

async function loadLoose() {
  try {
    const r = await api("/api/framework/loose");
    $("fwLooseCount").textContent = r.count || 0;
    const box = $("fwLooseList");
    if (!r.items || !r.items.length) {
      box.innerHTML = `<div class="sc-note">没有未归类词，全部都能归到大板块</div>`;
      return;
    }
    box.innerHTML = r.items.map((it) => `
      <div class="fw-loose-row" data-name="${esc(it.name)}">
        <span class="fw-label">${esc(it.name)}</span>
        <span class="fw-note">${it.days}天 · ${it.total}只</span>
        <input list="fwThemeOptions" class="fw-loose-input" placeholder="归到哪个大板块">
        <button data-act="assign-loose">归入</button>
      </div>`).join("");
  } catch (e) {
    $("fwLooseList").innerHTML = `<div class="sc-note">未归类词加载失败: ${esc(e.message)}</div>`;
  }
}

function fillThemeOptions() {
  const dl = $("fwThemeOptions");
  if (!dl) return;
  const names = [...new Set(fwState.groups.map((g) => g.theme_name))].sort();
  dl.innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join("");
}

async function fwRefresh(msg) {
  await loadFramework(fwState.query);
  try {
    const d = state.requestedDate || state.date;
    const r = await post("/api/framework/apply", { date: d });
    if (r.skipped) {
      setStatus(`${msg || ""} · ${r.reason}`);
    } else {
      setStatus(`${msg || ""} · 已按新框架重算 ${r.themes_count || 0} 个题材`);
      await applyDate(d, { silent: true });
    }
  } catch (e) {
    setStatus(`${msg || ""} · 重算失败: ${e.message}`);
  }
}

function bindFramework() {
  const btn = $("btnFramework");
  if (!btn) return;
  const modal = $("fwModal");

  btn.onclick = async () => {
    modal.classList.add("open");
    setStatus("加载题材框架…");
    try {
      await loadFramework("");
      fillThemeOptions();
      await loadLoose();
      setStatus("题材框架已加载");
    } catch (e) { setStatus("题材框架加载失败: " + e.message); }
    setTimeout(() => $("fwQuery").focus(), 120);
  };
  $("btnCloseFw").onclick = () => modal.classList.remove("open");
  modal.onclick = (e) => { if (e.target === modal) modal.classList.remove("open"); };

  /* 从发布方拉最新框架。应用更新包会保留 data/，所以框架只能走这条通道。
     注意：同步完只改了框架，当天的复盘结果要重算才生效。 */
  const syncBtn = $("btnFwSync");
  if (syncBtn) {
    syncBtn.onclick = async () => {
      syncBtn.disabled = true;
      syncBtn.textContent = "同步中…";
      setStatus("正在拉取最新框架…");
      try {
        const r = await post("/api/framework/sync", {});
        const ra = r.reanalyze || {};
        let msg = `框架已更新：${r.rows} 条 / ${r.themes} 个题材（版本 ${r.version}）`;
        if (ra.ok) msg += ` · 已按新框架重算 ${ra.date}（${ra.themes} 个题材）`;
        else if (ra.skipped) msg += ` · ${ra.reason}`;
        else if (ra.reason) msg += ` · 重算失败：${ra.reason}`;
        setStatus(msg);
        await loadFramework("");
        fillThemeOptions();
        if (ra.ok && state.date) await loadDay(state.date);   // 刷新当天数据
      } catch (e) {
        setStatus("框架同步失败: " + e.message);
      } finally {
        syncBtn.disabled = false;
        syncBtn.textContent = "同步框架";
      }
    };
  }

  // 搜索框：同时做归类预览（防抖 380ms）
  $("fwQuery").oninput = () => {
    clearTimeout(fwState.timer);
    const q = $("fwQuery").value.trim();
    fwState.timer = setTimeout(async () => {
      fwState.query = q;
      try {
        if (q) {
          const m = await api(`/api/framework/match?q=${encodeURIComponent(q)}`);
          const themes = (m.themes || []);
          const cls = m.exact ? "exact" : "";
          $("fwMatch").innerHTML = themes.length
            ? `归到：${themes.map((t) => `<b>${esc(t)}</b>`).join(" / ")}` +
              (m.exact ? `<span class="fw-badge ${cls}">精确命中</span>` : `<span class="fw-badge">包含匹配</span>`)
            : `<span class="sc-note">框架里没有匹配，会独立成题材</span>`;
        } else {
          $("fwMatch").innerHTML = "";
        }
        await loadFramework(q);
      } catch (e) { $("fwMatch").textContent = "查询失败: " + e.message; }
    }, 380);
  };

  // 新增（一级题材 + 可选细分）
  $("btnFwAdd").onclick = async () => {
    const theme = $("fwNewTheme").value.trim();
    const sub = $("fwNewSub").value.trim();
    if (!theme) return setStatus("请先填一级题材名");
    try {
      await post("/api/framework/themes", { theme_name: theme, sub_name: sub });
      $("fwNewTheme").value = ""; $("fwNewSub").value = "";
      await fwRefresh(`已添加：${theme}${sub ? " / " + sub : ""}`);
    } catch (e) { setStatus("添加失败: " + e.message); }
  };

  $("fwOnlyManual").onchange = (e) => {
    fwState.onlyManual = e.target.checked;
    renderFramework();
  };

  // 未归类词：展开/收起 + 归入大板块
  $("btnFwLooseToggle").onclick = () => {
    const box = $("fwLooseList");
    const open = box.hidden;
    box.hidden = !open;
    $("btnFwLooseToggle").querySelector(".fw-caret").textContent = open ? "▾" : "▸";
    if (open) loadLoose();
  };

  $("fwLooseList").onclick = async (ev) => {
    const el = ev.target.closest("[data-act='assign-loose']");
    if (!el) return;
    const row = el.closest(".fw-loose-row");
    const name = row.dataset.name;
    const input = row.querySelector(".fw-loose-input");
    const theme = (input.value || "").trim();
    if (!theme) { input.focus(); return setStatus("请先选一个要归入的大板块"); }
    try {
      await post("/api/framework/themes", { theme_name: theme, sub_name: name });
      await fwRefresh(`已把「${name}」归入「${theme}」，以后自动生效`);
      await loadLoose();
      fillThemeOptions();
    } catch (e) { setStatus("归入失败: " + e.message); }
  };

  // 行内操作（事件委托）
  $("fwList").onclick = async (ev) => {
    const el = ev.target.closest("[data-act]");
    if (!el) return;
    const act = el.dataset.act;
    const theme = el.dataset.theme || el.closest(".fw-row")?.dataset.theme;
    const sub = el.closest(".fw-row")?.dataset.sub ?? "";
    if (act === "add-sub") {
      const name = prompt(`给「${theme}」添加细分词（如 冰雪产业）`);
      if (!name || !name.trim()) return;
      try {
        await post("/api/framework/themes", { theme_name: theme, sub_name: name.trim() });
        await fwRefresh(`已添加细分：${theme} / ${name.trim()}`);
      } catch (e) { setStatus("添加失败: " + e.message); }
      return;
    }
    if (act === "rename") {
      const cur = sub || theme;
      const name = prompt("改名（一级题材或细分词）", cur);
      if (!name || !name.trim() || name.trim() === cur) return;
      try {
        await api("/api/framework/themes", {
          method: "PUT",
          body: JSON.stringify(sub
            ? { theme_name: theme, sub_name: sub, new_sub: name.trim() }
            : { theme_name: theme, sub_name: "", new_theme: name.trim(), new_sub: "" }),
        });
        await fwRefresh("已改名");
      } catch (e) { setStatus("改名失败: " + e.message); }
      return;
    }
    if (act === "toggle") {
      const row = el.closest(".fw-row");
      const to = row.classList.contains("off") ? 1 : 0;
      try {
        await api("/api/framework/themes", {
          method: "PUT",
          body: JSON.stringify({ theme_name: theme, sub_name: sub, enabled: to }),
        });
        await fwRefresh(to ? "已启用" : "已停用");
      } catch (e) { setStatus("操作失败: " + e.message); }
      return;
    }
    if (act === "del") {
      if (!confirm(`删除「${sub || theme}」？`)) return;
      try {
        const r = await api("/api/framework/themes", {
          method: "DELETE",
          body: JSON.stringify({ theme_name: theme, sub_name: sub }),
        });
        await fwRefresh(r.message || "已删除");
      } catch (e) { setStatus("删除失败: " + e.message); }
    }
  };

  $("btnFwImport").onclick = async () => {
    if (!confirm("用框架文件重导？框架数据会整批替换，手工添加的题材保留。")) return;
    try {
      const r = await post("/api/framework/import", {});
      await fwRefresh(`重导完成：${r.imported} 条（手工数据已保留）`);
    } catch (e) { setStatus("重导失败: " + e.message); }
  };

  $("btnFwExport").onclick = async () => {
    try {
      const r = await api("/api/framework/export");
      const blob = new Blob([r.yaml], { type: "text/yaml;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `kpl_framework_${localToday()}.yaml`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      setStatus(`已导出 ${r.count} 条细分词`);
    } catch (e) { setStatus("导出失败: " + e.message); }
  };
}
try { bindFramework(); } catch (e) { console.error("绑定题材框架面板失败", e); }

/* ---------- 爆量题材：视图切换 / 倍数切换 / 回补 ---------- */
try {
  $("viewScope").addEventListener("click", (e) => {
    const b = e.target.closest(".seg-btn");
    if (b && b.dataset.view !== state.view) setView(b.dataset.view).catch(() => {});
  });

  const dsc = $("dragonStrongChip");
  if (dsc) {
    dsc.addEventListener("click", () => {
      state.dragonOnlyStrong = !state.dragonOnlyStrong;
      if (state.dragons && state.dragons.ready) renderDragonTable();
    });
  }
  const fbc = $("fbStrongChip");
  if (fbc) {
    fbc.addEventListener("click", () => {
      state.fbOnlyStrong = !state.fbOnlyStrong;
      if (state.fb && state.fb.ready) renderFbTable();
    });
  }
  const sortChip = $("dragonSortChip"), sortCount = $("dragonSortCount");
  if (sortChip && sortCount) {
    const setSort = (v) => {
      if (state.dragonSort === v) return;
      state.dragonSort = v;
      if (state.dragons && state.dragons.ready) renderDragonTable();
    };
    sortChip.addEventListener("click", () => setSort("chip"));
    sortCount.addEventListener("click", () => setSort("count"));
  }

  // 切倍数纯前端重渲染：左栏家数与右栏明细都来自同一份 payload，不会打架
  $("burstMult").addEventListener("click", (e) => {
    const b = e.target.closest(".seg-btn");
    const m = b ? Number(b.dataset.mult) : 0;
    if (!m || m === state.burstMult) return;
    state.burstMult = m;
    [...$("burstMult").querySelectorAll(".seg-btn")]
      .forEach((x) => x.classList.toggle("on", Number(x.dataset.mult) === m));
    if (state.burst && state.burst.ready) renderBurstThemes();
  });

  $("btnVolBackfill").addEventListener("click", async () => {
    const btn = $("btnVolBackfill");
    if (!confirm("回补全市场近 20 个交易日的逐日成交量（约 6-10 分钟，只需跑一次），确定？")) return;
    btn.disabled = true;
    try {
      const r = await post("/api/volume/backfill", { days: 20 });
      if (r.already) setStatus("爆量回补已在运行中…");
      const timer = setInterval(async () => {
        let j;
        try { j = await api("/api/volume/job"); } catch (e) { return; }
        const pct = j.total ? Math.floor((j.done / j.total) * 100) : 0;
        setStatus(`爆量回补中… ${pct}%（${j.done}/${j.total}，失败 ${j.fail}）`);
        if (j.running) return;
        clearInterval(timer);
        btn.disabled = false;
        setStatus(j.message || "爆量回补完成");
        try { await post("/api/volume/scan", { date: state.date }); } catch (e) { /* 下次访问会自愈 */ }
        if (state.view === "burst") await loadBurst(state.date);
      }, 1000);
    } catch (e) {
      btn.disabled = false;
      setStatus("爆量回补启动失败: " + e.message);
    }
  });
} catch (e) { console.error("绑定爆量面板失败", e); }

/* ---------- 复盘笔记：展开/页签/输入 ---------- */
try {
  state.noteOpen = localStorage.getItem("noteOpen") === "1";
  $("noteBody").hidden = !state.noteOpen;

  $("noteToggle").addEventListener("click", () => setNoteOpen(!state.noteOpen));

  $("noteTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".seg-btn");
    if (b && !b.hidden) setNoteScope(b.dataset.scope);
  });

  const input = $("noteInput");
  input.addEventListener("input", () => {
    // 快照当前上下文：之后切日期/切板块，这份内容仍然写回它原本的日期
    notePending = {
      date: state.date,
      scope: state.noteScope,
      key: state.noteScope === "day" ? "" : state.noteKey,
      content: input.value,
    };
    $("noteMeta").textContent = input.value.length ? `${input.value.length} 字` : "未保存";
    if (state.noteTimer) clearTimeout(state.noteTimer);
    state.noteTimer = setTimeout(flushNote, 900);
  });
  input.addEventListener("blur", () => { flushNote(); });
} catch (e) { console.error("绑定笔记失败", e); }

/* ---------- 龙头梯队排序 + 连板筛选 ---------- */
try {
  $("leaderTable").querySelector("thead").addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (th) setLeaderSort(th.dataset.sort);
  });
  const sortBar = $("leaderSortBar");
  if (sortBar) sortBar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-sort]");
    if (b) setLeaderSort(b.dataset.sort);
  });
  // 连板筛选 chips：点已有档位切换，「全部」清空
  $("leaderFilterChips").addEventListener("click", (e) => {
    const b = e.target.closest(".lfb-chip");
    if (!b) return;
    const v = b.dataset.bucket;
    setLeaderFilter(v === "" ? null : Number(v));
  });
  // 升降序切换
  $("leaderSortDirBtn").addEventListener("click", () => {
    if (!state.leaderSort) return;
    state.leaderSortDir = -state.leaderSortDir;
    syncSortHead();
    if (state.activeTheme) renderLeaders(state.activeTheme);
  });
  // 市值区间：输入即生效（防抖 250ms，避免每敲一个数字就重渲染）
  let mvTimer = null;
  const applyMv = () => {
    const mn = $("leaderMvMin").value.trim();
    const mx = $("leaderMvMax").value.trim();
    setLeaderMv(mn === "" ? null : Number(mn), mx === "" ? null : Number(mx));
  };
  ["leaderMvMin", "leaderMvMax"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("input", () => {
      if (mvTimer) clearTimeout(mvTimer);
      mvTimer = setTimeout(applyMv, 250);
    });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); el.blur(); } });
    el.addEventListener("blur", () => { if (mvTimer) clearTimeout(mvTimer); applyMv(); });
  });
  // 排除项：ST / 创业板 / 科创板 / 北交所
  $("leaderExcludeChips").addEventListener("click", (e) => {
    const b = e.target.closest(".lfb-ex-chip");
    if (b) toggleLeaderExclude(b.dataset.ex);
  });
  syncExcludeChips();
  syncSortHead();   // 初始高亮「龙序」
} catch (e) { console.error("绑定龙头排序失败", e); }

/* ---------- 隔夜单门槛切换 ---------- */
try {
  const ofc = $("overnightFilterChips");
  if (ofc) ofc.addEventListener("click", (e) => {
    const b = e.target.closest(".lfb-chip");
    if (!b) return;
    const v = Number(b.dataset.v) || 0;
    if (state.overnightSort === "ratio") state.overnightMinRatio = v;
    else state.overnightMinAmt = v;
    renderOvernightFilter();
    renderOvernightTable();
  });
} catch (e) { console.error("绑定隔夜单门槛失败", e); }

/* ---------- 领跌：排除 ST ---------- */
try {
  const ldf = $("limitdownFilterChips");
  if (ldf) ldf.addEventListener("click", (e) => {
    if (!e.target.closest(".lfb-chip")) return;
    state.ldExcludeST = !state.ldExcludeST;
    state.ldDays = null;                 // 档位可能变化，回到全部
    renderLimitDownFilter();
    renderLimitDownList();
    renderLimitDownTable();
    refreshLimitDownHint();
  });
} catch (e) { console.error("绑定领跌筛选失败", e); }

/* ---------- 题材列表滚动提示 ---------- */
$("themeList").addEventListener("scroll", updateScrollHint, { passive: true });
window.addEventListener("resize", updateScrollHint);

/* ---------- 启动 ---------- */
initTheme();
const today = localToday();
setTimeout(checkUpdate, 1500);
$("tradeDate").max = today;      // 不允许选未来日期
loadDates();
applyDate(today).catch((e) => setStatus("加载失败: " + e.message));
