/**
 * 主看板：Tab 栏 + 行情表 + 添加栏。
 *
 * 状态渲染严格按规格 5.6 的四态：
 *   live → 正常；closed → 「休」徽标；stale → 灰显 +「旧」徽标；missing → `--`
 * 绝不显示 0 冒充缺失值。
 */

const TAB_ALL = 'all';

// 与 shared/constants.js 的 MAX_CAPSULE_CODES 保持一致（渲染层无法 require CJS）
const MAX_CAPSULE_CODES = 8;
// 顶栏右侧自选条上限（与 shared/constants.js 的 MAX_TOPBAR_CODES 保持一致）
const MAX_TOPBAR_CODES = 4;

let suggestSeq = 0;

/* ---------------------------------------------------------------- 工具 */

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/** 基金（ETF/LOF：沪 5xxxxx、深 15/16/18xxxx）价格 3 位小数，股票与指数 2 位 */
const isFundCode = (code) => /^(5\d|1[5-8])/.test(String(code ?? ''));
const fmtPrice = (v, code) => (v === null || v === undefined ? '--' : v.toFixed(isFundCode(code) ? 3 : 2));

/** 指数 id：沪 000xxx、深 399xxx、北 899xxx（与同号股票靠前缀区分） */
const isIndexId = (id) => /^(sh000|sz399|bj899)/.test(String(id ?? ''));

const fmtPct = (v) => {
  if (v === null || v === undefined) return '--';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(2)}%`;
};

const fmtChange = (v) => {
  if (v === null || v === undefined) return '--';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(2)}`;
};

/** 成交额：元 → 亿/万 */
function fmtAmount(v) {
  if (v === null || v === undefined) return '--';
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
  if (v >= 1e4) return `${(v / 1e4).toFixed(2)}万`;
  return v.toFixed(0);
}

/** 涨跌方向 class */
function trendClass(v) {
  if (v === null || v === undefined) return 'flat';
  if (v > 0) return 'up';
  if (v < 0) return 'down';
  return 'flat';
}

function fmtClock(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 应用涨跌配色（由 app.js 在状态更新时调用） */
export function applyColorMode() {
  // 配色由 CSS 变量 data-color-mode 控制，此处仅确保属性存在
  if (!document.documentElement.dataset.colorMode) {
    document.documentElement.dataset.colorMode = 'red-up';
  }
}

/** 当前 Tab 下的股票列表 */
/** 某只股票所属分类 id 列表（多分类） */
const idsOf = (s) => (Array.isArray(s?.categoryIds) ? s.categoryIds : []);

function stocksOfTab(state) {
  const stocks = [...(state.data?.stocks ?? [])].sort((a, b) => a.sort - b.sort);
  if (state.activeTab === TAB_ALL) return stocks.filter((s) => idsOf(s).length === 0);
  return stocks.filter((s) => idsOf(s).includes(state.activeTab));
}

/**
 * 分类展示顺序：置顶分类在前，其余在后；同层内按 sort 升序。
 * 拖动排序与置顶都只改变这个顺序。
 */
const sortCategories = (cats) => [...(cats ?? [])].sort(
  (a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || a.sort - b.sort,
);

/**
 * 构建 Tab 定义：全部 + 各分类 + 新建。
 *
 * 「全部」只放未分类的股票：从「全部」添加的才留在「全部」，
 * 加到分类里的股票只在那个分类出现（一只股票可同时属于多个分类）。
 */
function buildTabs(state) {
  const stocks = state.data?.stocks ?? [];
  const categories = sortCategories(state.data?.categories);

  const tabs = [{ id: TAB_ALL, name: '全部', count: stocks.filter((s) => idsOf(s).length === 0).length }];
  for (const c of categories) {
    tabs.push({
      id: c.id,
      name: c.name,
      count: stocks.filter((s) => idsOf(s).includes(c.id)).length,
      pinned: c.pinned === true,
    });
  }

  return tabs;
}

/* ---------------------------------------------------------------- 顶栏 */

/** 顶栏状态文案（失败态 / 正常态），首帧与增量推送共用 */
function paintTopbarMeta(meta, state) {
  meta.classList.toggle('is-error', state.consecutiveFailures > 0);
  meta.replaceChildren(el('span', 'dot'));

  if (state.consecutiveFailures > 0) {
    const when = state.lastSuccessAt ? fmtClock(state.lastSuccessAt) : '从未成功';
    meta.appendChild(el('span', '', `行情不可用 · 上次成功 ${when}`));
  } else if (state.polling === false) {
    // 非刷新时段（午休 / 收盘后 / 周末）：明确说停在哪，避免用户以为卡住
    const when = state.lastSuccessAt ? ` · 上次 ${fmtClock(state.lastSuccessAt)}` : '';
    meta.appendChild(el('span', '', `休市 · 暂停刷新${when}`));
  } else {
    const qTime = state.trading ? '交易中' : '休市';
    meta.appendChild(el('span', '', `${qTime} · 拉取 ${fmtClock(state.lastSuccessAt)}`));
  }
}

function renderTopbar(state, actions) {
  const bar = el('div', 'topbar');
  bar.appendChild(el('div', 'brand', 'A股看板'));

  const meta = el('div', 'topbar-meta');
  paintTopbarMeta(meta, state);
  bar.appendChild(meta);

  // 顶栏右侧自选条：选中的股票以紧凑条展示（名称 + 现价 + 涨跌幅）
  const pins = el('div', 'topbar-pins');
  pins.id = 'topbar-pins';
  paintTopbarPins(pins, state, actions);
  bar.appendChild(pins);

  bar.appendChild(el('div', 'topbar-spacer'));

  const refreshBtn = el('button', 'btn', '刷新');
  refreshBtn.onclick = () => actions.refreshNow();
  bar.appendChild(refreshBtn);

  const settingsBtn = el('button', 'btn', '设置');
  settingsBtn.onclick = () => actions.setView('settings');
  bar.appendChild(settingsBtn);

  return bar;
}

/** 重画顶栏自选条；行情推送时增量调用，避免整页重建 */
function paintTopbarPins(wrap, state, actions) {
  wrap.replaceChildren();
  const codes = state.data?.settings?.topbar?.codes ?? [];

  for (const id of codes) {
    const stock = (state.data?.stocks ?? []).find((s) => s.id === id);
    if (!stock) continue;
    const quote = state.quotes?.[id] ?? null;
    const status = state.status?.[id] ?? 'missing';
    const missing = status === 'missing' || quote === null;

    const chip = el('button', 'pin');
    chip.dataset.pinId = id;
    chip.title = `${stock.name} ${stock.code} · 点击看分时`;

    chip.appendChild(el('span', 'pin-name', stock.name));
    chip.appendChild(el('span', 'pin-price', missing ? '--' : fmtPrice(quote.price, stock.code)));
    const pct = el('span', 'pin-pct', missing ? '--' : fmtPct(quote.changePct));
    pct.classList.add(missing ? 'flat' : trendClass(quote.changePct));
    chip.appendChild(pct);

    if (actions) chip.onclick = () => actions.setView('detail', stock.id);
    wrap.appendChild(chip);
  }
}

/* ---------------------------------------------------------------- Tab 栏 */

/** 分类过滤词：输入框在 tab 栏右侧，重绘时保留当前过滤词 */
let tabFilter = '';
/** 归一化：忽略大小写与空白 */
const normTabQuery = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');

function renderTabs(state, actions) {
  const bar = el('div', 'tabs-bar');
  const wrap = el('div', 'tabs');
  const emptyHint = el('span', 'tab-no-match is-hidden', '无匹配分类');
  const tabs = buildTabs(state);
  const buttons = [];

  const input = el('input', 'tab-search');
  input.type = 'search';
  input.id = 'tab-search';
  input.placeholder = '搜索分类';
  input.value = tabFilter;
  input.autocomplete = 'off';
  input.title = '输入分类名快速定位，回车跳到第一个匹配，Esc 清空';

  // 就地显隐已有页签（不重建 DOM，输入时不丢焦点）
  const paintFilter = () => {
    const q = normTabQuery(tabFilter);
    let visible = 0;
    for (const { tab, btn } of buttons) {
      // 「全部」不是分类，过滤时始终保留，随时能回首页
      const hit = tab.id === TAB_ALL || q === '' || normTabQuery(tab.name).includes(q);
      btn.classList.toggle('is-hidden', !hit);
      if (hit) visible++;
    }
    emptyHint.classList.toggle('is-hidden', !(q !== '' && visible <= 1));
  };

  const clearFilter = () => {
    tabFilter = '';
    input.value = '';
    paintFilter();
  };

  // 拖动排序状态：只在同层（置顶/非置顶）之间移动，跨层由「置顶/取消置顶」决定
  let draggingId = null;
  let dropSide = null; // 'before' | 'after'
  let dragJustEnded = false;
  const clearDropMarks = () => {
    for (const { btn } of buttons) btn.classList.remove('is-drop-before', 'is-drop-after');
  };

  for (const tab of tabs) {
    const isCustom = tab.id !== TAB_ALL;
    const btn = el('button', 'tab' + (state.activeTab === tab.id ? ' is-active' : ''));
    btn.dataset.tabId = tab.id;
    btn.appendChild(el('span', '', tab.name));
    if (tab.pinned) {
      const mark = el('span', 'tab-pin', '顶');
      mark.title = '已置顶';
      btn.appendChild(mark);
    }
    btn.appendChild(el('span', 'count', String(tab.count)));

    btn.onclick = () => {
      if (dragJustEnded) { dragJustEnded = false; return; }
      if (tabFilter) clearFilter();
      actions.setActiveTab(tab.id);
    };

    if (isCustom) {
      btn.draggable = true;
      btn.title = '可拖动调整顺序；右键可置顶/重命名/删除';
      // 双击就地重命名
      btn.ondblclick = (ev) => {
        ev.stopPropagation();
        startRename(btn, tab, actions);
      };
      // 右键菜单
      btn.oncontextmenu = (ev) => {
        ev.preventDefault();
        showTabMenu(ev, tab, state, actions);
      };

      btn.ondragstart = (ev) => {
        draggingId = tab.id;
        dropSide = null;
        dragJustEnded = false;
        btn.classList.add('is-dragging');
        try {
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('text/plain', tab.id);
        } catch { /* 忽略 */ }
      };

      btn.ondragover = (ev) => {
        if (!draggingId || draggingId === tab.id) return;
        const from = buttons.find((b) => b.tab.id === draggingId);
        // 置顶与非置顶不混排：跨层不放行，避免松手后位置回弹
        if (!from || Boolean(from.tab.pinned) !== Boolean(tab.pinned)) return;
        ev.preventDefault();
        try { ev.dataTransfer.dropEffect = 'move'; } catch { /* 忽略 */ }
        const rect = btn.getBoundingClientRect();
        dropSide = ev.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
        clearDropMarks();
        btn.classList.add(dropSide === 'before' ? 'is-drop-before' : 'is-drop-after');
      };

      btn.ondragleave = () => {
        btn.classList.remove('is-drop-before', 'is-drop-after');
      };

      btn.ondrop = async (ev) => {
        ev.preventDefault();
        const fromId = draggingId;
        const targetId = tab.id;
        const side = dropSide;
        clearDropMarks();
        btn.classList.remove('is-dragging');
        draggingId = null;
        dropSide = null;
        if (!fromId || fromId === targetId || !side) return;
        // 再校验一次层级：置顶与非置顶之间不允许通过拖拽换位
        const cats = sortCategories(state.data?.categories);
        const fromCat = cats.find((c) => c.id === fromId);
        const targetCat = cats.find((c) => c.id === targetId);
        if (!fromCat || !targetCat || Boolean(fromCat.pinned) !== Boolean(targetCat.pinned)) return;
        dragJustEnded = true;
        setTimeout(() => { dragJustEnded = false; }, 200);

        // 以当前展示顺序为准重排分类 id 列表（保持置顶/非置顶各段相对顺序）
        const ids = cats.map((c) => c.id);
        const fromIdx = ids.indexOf(fromId);
        if (fromIdx < 0) return;
        ids.splice(fromIdx, 1);
        const targetIdx = ids.indexOf(targetId);
        if (targetIdx < 0) return;
        ids.splice(side === 'before' ? targetIdx : targetIdx + 1, 0, fromId);
        await actions.reorderCategories(ids);
      };

      btn.ondragend = () => {
        btn.classList.remove('is-dragging');
        clearDropMarks();
        draggingId = null;
        dropSide = null;
      };
    }

    wrap.appendChild(btn);
    buttons.push({ tab, btn });
  }

  const addBtn = el('button', 'tab-add', '+');
  addBtn.title = '新建分类';
  addBtn.onclick = async () => {
    const name = await promptInline('新分类名称');
    if (!name) return;
    const res = await actions.createCategory(name);
    if (res?.ok) actions.setActiveTab(res.category.id);
  };
  wrap.appendChild(addBtn);

  input.oninput = () => {
    tabFilter = input.value;
    paintFilter();
  };
  input.onkeydown = (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      // 只跳分类；「全部」常显但不算搜索结果
      const hit = buttons.find((b) => b.tab.id !== TAB_ALL && !b.btn.classList.contains('is-hidden'));
      if (!hit) return;
      const id = hit.tab.id;
      clearFilter();
      actions.setActiveTab(id);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      clearFilter();
    }
  };

  paintFilter();

  bar.appendChild(wrap);
  bar.appendChild(emptyHint);
  bar.appendChild(input);
  return bar;
}

function startRename(btn, tab, actions) {
  if (btn.classList.contains('is-editing')) return;
  btn.classList.add('is-editing');
  const original = tab.name;

  const input = el('input');
  input.value = original;
  btn.replaceChildren(input);
  input.focus();
  input.select();

  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (commit && value && value !== original) {
      await actions.renameCategory(tab.id, value);
    } else {
      // 恢复原样：交给下一次渲染
      btn.classList.remove('is-editing');
      btn.replaceChildren(el('span', '', original), el('span', 'count', String(tab.count)));
    }
  };

  input.onkeydown = (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(false);
}

function showTabMenu(ev, tab, state, actions) {
  closeCtxMenu();
  const menu = el('div', 'ctx-menu');
  menu.style.left = `${ev.clientX}px`;
  menu.style.top = `${ev.clientY}px`;

  const mk = (label, onClick, danger = false) => {
    const b = el('button', danger ? 'is-danger' : '', label);
    b.onclick = () => { closeCtxMenu(); onClick(); };
    menu.appendChild(b);
  };

  const ordered = sortCategories(state.data?.categories);
  const idx = ordered.findIndex((c) => c.id === tab.id);
  const cur = idx >= 0 ? ordered[idx] : null;
  const canMoveLeft = idx > 0 && Boolean(ordered[idx - 1].pinned) === Boolean(cur?.pinned);
  const canMoveRight = idx >= 0 && idx < ordered.length - 1 && Boolean(ordered[idx + 1].pinned) === Boolean(cur?.pinned);

  mk(cur?.pinned ? '取消置顶' : '置顶分类', () => {
    actions.setCategoryPin(tab.id, !cur?.pinned);
  });

  mk('重命名', () => {
    const btn = document.querySelector(`.tab[data-tab-id="${tab.id}"]`);
    if (btn) startRename(btn, tab, actions);
  });

  if (canMoveLeft) {
    mk('左移', () => {
      const ids = ordered.map((c) => c.id);
      [ids[idx - 1], ids[idx]] = [ids[idx], ids[idx - 1]];
      actions.reorderCategories(ids);
    });
  }
  if (canMoveRight) {
    mk('右移', () => {
      const ids = ordered.map((c) => c.id);
      [ids[idx], ids[idx + 1]] = [ids[idx + 1], ids[idx]];
      actions.reorderCategories(ids);
    });
  }

  menu.appendChild(el('div', 'sep'));

  mk('删除分类', async () => {
    const ok = await confirmDialog(`删除分类「${tab.name}」？\n\n其下股票不会被删除，只是回到「全部」里、不再属于任何分类。`);
    if (ok) {
      await actions.deleteCategory(tab.id);
      if (state.activeTab === tab.id) actions.setActiveTab(TAB_ALL);
    }
  }, true);

  document.body.appendChild(menu);

  const closer = (e) => {
    if (!menu.contains(e.target)) { closeCtxMenu(); document.removeEventListener('mousedown', closer); }
  };
  setTimeout(() => document.addEventListener('mousedown', closer), 0);
}

function closeCtxMenu() {
  document.querySelectorAll('.ctx-menu').forEach((n) => n.remove());
}

/* ---------------------------------------------------------------- 排序 */

/** 表头列定义；key 为 null 的列不参与排序 */
const SORT_COLUMNS = [
  { key: 'code', label: '代码', type: 'text' },
  { key: 'name', label: '名称', type: 'text' },
  { key: 'price', label: '现价', type: 'num' },
  { key: 'changePct', label: '涨跌幅', type: 'num' },
  { key: 'change', label: '涨跌额', type: 'num' },
  { key: 'amount', label: '成交额', type: 'num' },
  { key: null, label: '备注' },
  { key: null, label: '操作' },
];

/** 当前排序；key 为 null 时按自选里的原始顺序（sort 字段） */
let sortState = { key: null, dir: 'desc' };

/** 取排序用的值；无行情返回 null（永远排最后） */
function sortValueOf(stock, state, key) {
  if (key === 'code') return stock.code ?? '';
  if (key === 'name') return stock.name ?? '';
  const quote = state.quotes?.[stock.id] ?? null;
  const status = state.status?.[stock.id] ?? 'missing';
  if (!quote || status === 'missing') return null;
  const v = quote[key];
  return Number.isFinite(v) ? v : null;
}

/** 按当前排序状态排序，不改动持久化的 sort 字段 */
function applySort(stocks, state) {
  const { key, dir } = sortState;
  if (!key) return stocks;
  const sign = dir === 'asc' ? 1 : -1;
  return [...stocks].sort((a, b) => {
    const va = sortValueOf(a, state, key);
    const vb = sortValueOf(b, state, key);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    if (typeof va === 'string') return sign * va.localeCompare(vb, 'zh-Hans-CN');
    return sign * (va - vb);
  });
}

/**
 * 点表头：换列时数值列先降序、文本列先升序；
 * 同一列再点一次反转方向，第三次回到自选原始顺序（排序时拖拽是禁用的，得有路可退）。
 */
function sortByColumn(key, type, actions) {
  const first = type === 'num' ? 'desc' : 'asc';

  if (sortState.key !== key) {
    sortState = { key, dir: first };
  } else if (sortState.dir === first) {
    sortState = { key, dir: first === 'desc' ? 'asc' : 'desc' };
  } else {
    sortState = { key: null, dir: 'desc' };
  }

  actions.redraw();
}

function renderHeader(actions) {
  const hrow = el('tr');

  for (const col of SORT_COLUMNS) {
    if (!col.key) {
      hrow.appendChild(el('th', '', col.label));
      continue;
    }

    const active = sortState.key === col.key;
    const th = el('th', `th-sort${active ? ' is-sorted' : ''}`, col.label);
    // 箭头常驻占位（未排序时不可见），避免点排序时列宽跳动
    th.appendChild(el('span', 'sort-arrow', active && sortState.dir === 'asc' ? '▲' : '▼'));
    th.title = `按${col.label}排序（再点切换升降序，第三次恢复自选顺序）`;
    th.onclick = () => sortByColumn(col.key, col.type, actions);
    hrow.appendChild(th);
  }

  return hrow;
}

/* ---------------------------------------------------------------- 表格 */

function renderTable(state, actions) {
  const scroll = el('div', 'board-scroll');
  const stocks = applySort(stocksOfTab(state), state);

  if (stocks.length === 0) {
    const empty = el('div', 'empty');
    empty.textContent = state.data.stocks.length === 0
      ? '还没有自选股，在下方输入代码或名称添加'
      : '该分类下暂无股票';
    scroll.appendChild(empty);
    return scroll;
  }

  const table = el('table', 'quotes');

  // 列宽由 CSS 的 col 规则控制，避免名称列挤压行情列
  const colgroup = el('colgroup');
  for (const cls of ['col-code', 'col-name', 'col-price', 'col-pct', 'col-chg', 'col-amount', 'col-note', 'col-ops']) {
    colgroup.appendChild(el('col', cls));
  }
  table.appendChild(colgroup);

  const thead = el('thead');
  thead.appendChild(renderHeader(actions));
  table.appendChild(thead);

  const tbody = el('tbody');
  for (const stock of stocks) {
    tbody.appendChild(renderRow(stock, state, actions));
  }
  table.appendChild(tbody);
  scroll.appendChild(table);

  // 排序视图下拖拽会打乱顺序且无意义，直接禁用；清掉排序后恢复拖拽
  if (!sortState.key) enableDragSort(tbody, stocks, state, actions);
  return scroll;
}

function renderRow(stock, state, actions) {
  const tr = el('tr');
  tr.dataset.stockId = stock.id;
  tr.draggable = !sortState.key;

  const quote = state.quotes?.[stock.id] ?? null;
  const status = state.status?.[stock.id] ?? 'missing';

  tr.appendChild(el('td', 'code', stock.code));

  const nameTd = el('td', 'name');
  nameTd.textContent = stock.name;
  if (isIndexId(stock.id)) nameTd.appendChild(el('span', 'idx-tag', '指'));
  tr.appendChild(nameTd);

  const priceTd = el('td', 'price num');
  const pctTd = el('td', 'pct num');
  const chgTd = el('td', 'chg num');
  const amtTd = el('td', 'amount num');

  paintQuoteCells(priceTd, pctTd, chgTd, amtTd, quote, status, state, stock.code);
  tr.appendChild(priceTd);
  tr.appendChild(pctTd);
  tr.appendChild(chgTd);
  tr.appendChild(amtTd);

  tr.appendChild(renderNoteCell(stock));
  tr.appendChild(renderOpsCell(stock, state, actions));

  tr.onclick = (ev) => {
    if (ev.target.closest('.ops-cell')) return;
    actions.setView('detail', stock.id);
  };

  // 右键：切换该股是否显示在悬浮窗 / 顶栏右侧
  tr.oncontextmenu = (ev) => {
    ev.preventDefault();
    showStockMenu(ev, stock, state, actions);
  };

  return tr;
}

/**
 * 自选行右键菜单：切换「显示在悬浮窗」与「显示在顶栏右侧」。
 * 未配置过任何标的时，悬浮窗默认只显示第一只；这里把当前显示集合当作起点，
 * 避免出现「莫名其妙多出/少了第一只」的割裂感。
 */
function showStockMenu(ev, stock, state, actions) {
  closeCtxMenu();
  const menu = el('div', 'ctx-menu');
  menu.style.left = `${ev.clientX}px`;
  menu.style.top = `${ev.clientY}px`;

  const ordered = [...(state.data?.stocks ?? [])].sort((a, b) => a.sort - b.sort);
  const codes = state.data?.settings?.capsule?.codes ?? [];
  const effective = codes.length === 0 ? ordered.slice(0, 1).map((s) => s.id) : codes;

  const shown = effective.includes(stock.id);
  const isLast = shown && effective.length === 1;
  const isFull = !shown && effective.length >= MAX_CAPSULE_CODES;

  const item = el('button', '', shown ? '✓ 显示在悬浮窗' : '显示在悬浮窗');
  if (isLast) {
    item.disabled = true;
    item.title = '至少保留一只';
  } else if (isFull) {
    item.disabled = true;
    item.title = `悬浮窗最多 ${MAX_CAPSULE_CODES} 只`;
  } else {
    item.onclick = async () => {
      closeCtxMenu();
      const next = shown
        ? effective.filter((id) => id !== stock.id)
        : [...effective, stock.id];
      await actions.updateSettings({ capsule: { codes: next.slice(0, MAX_CAPSULE_CODES) } });
    };
  }
  menu.appendChild(item);

  // 顶栏右侧自选条：与悬浮窗互不影响，可同时勾选
  const pinCodes = state.data?.settings?.topbar?.codes ?? [];
  const pinned = pinCodes.includes(stock.id);
  const pinFull = !pinned && pinCodes.length >= MAX_TOPBAR_CODES;
  const pinItem = el('button', '', pinned ? '✓ 显示在顶栏右侧' : '显示在顶栏右侧');
  if (pinFull) {
    pinItem.disabled = true;
    pinItem.title = `顶栏最多 ${MAX_TOPBAR_CODES} 只`;
  } else {
    pinItem.onclick = async () => {
      closeCtxMenu();
      const next = pinned ? pinCodes.filter((id) => id !== stock.id) : [...pinCodes, stock.id];
      await actions.updateSettings({ topbar: { codes: next.slice(0, MAX_TOPBAR_CODES) } });
    };
  }
  menu.appendChild(pinItem);

  // 多分类股票：行内「删除」只解当前分类，这里保留一条彻底删除的入口
  if (idsOf(stock).length > 1) {
    const del = el('button', 'is-danger', '从自选彻底删除');
    del.onclick = async () => {
      closeCtxMenu();
      const names = idsOf(stock)
        .map((id) => (state.data?.categories ?? []).find((c) => c.id === id)?.name ?? id)
        .join('、');
      if (!(await confirmDialog(`从自选中移除「${stock.name}」？\n\n将同时从「${names}」中删除。`))) return;
      await actions.removeStock(stock.id);
    };
    menu.appendChild(del);
  }

  document.body.appendChild(menu);

  const closer = (e) => {
    if (!menu.contains(e.target)) { closeCtxMenu(); document.removeEventListener('mousedown', closer); }
  };
  setTimeout(() => document.addEventListener('mousedown', closer), 0);
}

/** 按四态填充行情单元格 */
function paintQuoteCells(priceTd, pctTd, chgTd, amtTd, quote, status, state, code) {
  const missing = status === 'missing' || quote === null;

  priceTd.classList.toggle('is-stale', status === 'stale');
  priceTd.replaceChildren();

  if (missing) {
    priceTd.textContent = '--';
    pctTd.textContent = '--';
    pctTd.className = 'pct num flat';
    chgTd.textContent = '--';
    chgTd.className = 'chg num flat';
    amtTd.textContent = '--';
  } else {
    priceTd.textContent = fmtPrice(quote.price, code);

    const dir = trendClass(quote.changePct);
    pctTd.textContent = fmtPct(quote.changePct);
    pctTd.className = `pct num ${dir}`;

    chgTd.textContent = fmtChange(quote.change);
    // 必须保留 chg 语义类：updateBoardQuotes 靠 td.chg 定位，丢类会让增量刷新静默失效
    chgTd.className = `chg num ${dir}`;

    amtTd.textContent = fmtAmount(quote.amount);
  }

  // 状态徽标：stale 与 closed 互斥（规格 5.6）
  if (status === 'stale') {
    const b = el('span', 'badge is-stale', '旧');
    b.title = state.lastSuccessAt ? `上次成功 ${new Date(state.lastSuccessAt).toLocaleString()}` : '无成功记录';
    priceTd.appendChild(b);
  } else if (status === 'closed') {
    const b = el('span', 'badge is-closed', '休');
    b.title = '当前非交易时段';
    priceTd.appendChild(b);
  }
}

/** 备注列：只展示备注；显示不下时点击弹框看全文 */
function renderNoteCell(stock) {
  const td = el('td', 'note-cell');
  if (stock.note) {
    const flag = el('span', 'note-flag', stock.note.replace(/\n/g, ' '));
    flag.title = '点击查看完整备注';
    flag.onclick = (ev) => {
      ev.stopPropagation();
      showNoteDialog(stock);
    };
    td.appendChild(flag);
  }
  return td;
}

/** 操作列：收在最右边的「...」按钮里，与备注完全分开 */
function renderOpsCell(stock, state, actions) {
  const td = el('td', 'ops-cell');
  const ops = el('div', 'row-actions');
  const moreBtn = el('button', 'icon-btn more-btn', '...');
  moreBtn.title = '更多操作';
  moreBtn.onclick = (ev) => {
    ev.stopPropagation();
    showRowMenu(moreBtn, stock, state, actions);
  };
  ops.appendChild(moreBtn);
  td.appendChild(ops);
  return td;
}

/** 备注编辑：行内输入框 */
async function editNote(stock, actions) {
  const value = await promptInline('备注', stock.note);
  if (value === null) return;
  await actions.updateStock(stock.id, { note: value });
}

/** 删除当前行：分类页只解除该分类归属；最后一个分类或在「全部」页才彻底删除 */
async function deleteRowAction(stock, state, actions) {
  const tabId = currentCategoryId(state);
  const others = idsOf(stock).filter((id) => id !== tabId);
  const catName = (state.data?.categories ?? []).find((c) => c.id === tabId)?.name ?? '';
  if (tabId && others.length > 0) {
    const names = others
      .map((id) => (state.data?.categories ?? []).find((c) => c.id === id)?.name ?? id)
      .join('、');
    if (!(await confirmDialog(`从「${catName}」中移除「${stock.name}」？\n\n仍保留在：${names}`))) return;
    await actions.updateStock(stock.id, { categoryIds: others });
    return;
  }
  const message = tabId
    ? `从自选中移除「${stock.name}」？\n\n它当前只在「${catName}」里，将彻底删除。`
    : `从自选中移除「${stock.name}」？`;
  if (!(await confirmDialog(message))) return;
  await actions.removeStock(stock.id);
}

/** 行内「...」菜单：备注 / 顶栏 / 改分类 / 删除 */
function showRowMenu(anchor, stock, state, actions) {
  closeCtxMenu();
  const menu = el('div', 'ctx-menu');
  const rect = anchor.getBoundingClientRect();
  const x = Math.max(8, Math.min(rect.left, window.innerWidth - 170));
  const y = rect.bottom + 4;
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  const mk = (label, onClick, opts = {}) => {
    const b = el('button', opts.danger ? 'is-danger' : '', label);
    if (opts.disabled) {
      b.disabled = true;
      if (opts.title) b.title = opts.title;
    } else {
      b.onclick = () => { closeCtxMenu(); onClick(); };
    }
    menu.appendChild(b);
  };

  mk('备注', () => editNote(stock, actions));

  // 顶栏右侧自选条（最多 MAX_TOPBAR_CODES 只）
  const pinCodes = state.data?.settings?.topbar?.codes ?? [];
  const pinned = pinCodes.includes(stock.id);
  const pinFull = !pinned && pinCodes.length >= MAX_TOPBAR_CODES;
  mk(pinned ? '取消顶栏显示' : '显示在顶栏右侧', async () => {
    const next = pinned ? pinCodes.filter((id) => id !== stock.id) : [...pinCodes, stock.id];
    await actions.updateSettings({ topbar: { codes: next.slice(0, MAX_TOPBAR_CODES) } });
  }, {
    disabled: pinFull,
    title: pinFull ? `顶栏最多 ${MAX_TOPBAR_CODES} 只，先在顶栏取消一只` : '',
  });

  mk('改分类', () => openCategoryMenu(state, anchor, stock, actions));

  menu.appendChild(el('div', 'sep'));
  mk('删除', () => deleteRowAction(stock, state, actions), { danger: true });

  document.body.appendChild(menu);

  // 贴近窗口底部时向上翻转
  const h = menu.offsetHeight;
  if (y + h > window.innerHeight - 8) {
    menu.style.top = `${Math.max(8, rect.top - h - 4)}px`;
  }

  const closer = (e) => {
    if (!menu.contains(e.target)) { closeCtxMenu(); document.removeEventListener('mousedown', closer); }
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { closeCtxMenu(); document.removeEventListener('keydown', onKey); }
  };
  setTimeout(() => {
    document.addEventListener('mousedown', closer);
    document.addEventListener('keydown', onKey);
  }, 0);
}

/** 备注全文弹框：点击备注文字弹出，点遮罩 / 关闭 / Esc 关闭 */
function showNoteDialog(stock) {
  const mask = el('div', 'modal-mask');
  const card = el('div', 'modal-card');

  const head = el('div', 'modal-head');
  head.appendChild(el('span', 'modal-title', `${stock.name} · 备注`));
  const closeBtn = el('button', 'icon-btn', '关闭');
  head.appendChild(closeBtn);
  card.appendChild(head);

  const body = el('div', 'modal-body', stock.note);
  card.appendChild(body);

  mask.appendChild(card);
  document.body.appendChild(mask);

  const close = () => {
    mask.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  closeBtn.onclick = close;
  mask.onclick = (e) => { if (e.target === mask) close(); };
  document.addEventListener('keydown', onKey);
}

/* ---------------------------------------------------------------- 拖拽排序 */

function enableDragSort(tbody, stocks, state, actions) {
  let dragId = null;

  tbody.addEventListener('dragstart', (ev) => {
    const tr = ev.target.closest('tr');
    if (!tr) return;
    dragId = tr.dataset.stockId;
    tr.classList.add('is-dragging');
    ev.dataTransfer.effectAllowed = 'move';
    try { ev.dataTransfer.setData('text/plain', dragId); } catch { /* 忽略 */ }
  });

  tbody.addEventListener('dragend', () => {
    dragId = null;
    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.classList.remove('is-dragging', 'is-drop-target');
    });
  });

  tbody.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    const tr = ev.target.closest('tr');
    tbody.querySelectorAll('tr').forEach((n) => n.classList.remove('is-drop-target'));
    if (tr && tr.dataset.stockId !== dragId) tr.classList.add('is-drop-target');
  });

  tbody.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    const targetTr = ev.target.closest('tr');
    if (!targetTr || !dragId) return;
    const targetId = targetTr.dataset.stockId;
    if (targetId === dragId) return;

    const ids = stocks.map((s) => s.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, dragId);
    await actions.reorderStocks(ids);
  });
}

/* ---------------------------------------------------------------- 添加栏 */

function renderAddbar(state, actions) {
  const bar = el('div', 'addbar');

  const input = el('input');
  input.type = 'text';
  // 提示里点明会加到哪：跟着当前选中的页走，不再二次询问
  const target = (state.data?.categories ?? []).find((c) => c.id === currentCategoryId(state));
  input.placeholder = target
    ? `代码 / 名称 / 拼音加入「${target.name}」，如 600519、gzmt、510300`
    : '代码 / 名称 / 拼音添加，如 600519、贵州茅台、gzmt、510300';
  input.autocomplete = 'off';
  input.id = 'add-input';

  const suggest = el('div', 'suggest');

  bar.appendChild(input);
  bar.appendChild(suggest);

  let timer = null;
  let candidates = [];
  let activeIdx = -1;

  const closeSuggest = () => {
    suggest.classList.remove('is-open');
    suggest.replaceChildren();
    candidates = [];
    activeIdx = -1;
  };

  const paintSuggest = () => {
    suggest.replaceChildren();
    if (candidates.length === 0) { closeSuggest(); return; }
    suggest.classList.add('is-open');

    const catId = currentCategoryId(state);
    const byId = new Map((state.data?.stocks ?? []).map((s) => [s.id, s]));
    candidates.forEach((c, i) => {
      const item = el('div', 'suggest-item' + (i === activeIdx ? ' is-active' : ''));
      const existing = byId.get(c.id);
      // 已在「当前这一页」→ 不可再点；已在别的分类 → 仍可加入本分类
      const inThis = existing ? (catId === null ? true : idsOf(existing).includes(catId)) : false;
      if (inThis) item.classList.add('is-added');

      item.appendChild(el('span', 's-code', c.kind === 'index' ? c.id : c.code));
      item.appendChild(el('span', 's-name', c.name));
      if (c.kind === 'index') item.appendChild(el('span', 'idx-tag', '指'));
      if (inThis) item.appendChild(el('span', 's-hint', catId ? '已在本分类' : '已在自选'));
      else if (existing) item.appendChild(el('span', 's-hint', '可加入本分类'));
      else if (!c.inPool) item.appendChild(el('span', 's-hint', '待校验'));

      item.onclick = async () => {
        if (inThis) return;
        input.value = '';
        closeSuggest();
        await actions.addStock(c.id, currentCategoryId(state));
      };

      suggest.appendChild(item);
    });
  };

  const runSearch = async (q) => {
    try {
      candidates = await actions.searchSymbols(q);
      activeIdx = candidates.length > 0 ? 0 : -1;
      paintSuggest();
    } catch {
      closeSuggest();
    }
  };

  input.oninput = () => {
    const q = input.value.trim();
    if (timer) clearTimeout(timer);
    if (q === '') { closeSuggest(); return; }
    timer = setTimeout(() => runSearch(q), 200);
  };

  input.onkeydown = async (ev) => {
    if (!suggest.classList.contains('is-open')) {
      if (ev.key === 'Enter') {
        const q = input.value.trim();
        if (q) {
          // 搜索防抖还没回来就回车（如输入 gzmt / 茅台）：先取候选，用第一条可加入的
          let code = q;
          // 明确写了 6 位代码就按代码走，避免把「已在本分类」误换成别的候选
          if (!/^(sh|sz|bj)?\d{6}$/i.test(q)) {
            try {
              const catId = currentCategoryId(state);
              const list = await actions.searchSymbols(q);
              const pick = list.find((c) => {
                const ex = (state.data?.stocks ?? []).find((s) => s.id === c.id);
                return !(ex && (catId === null || idsOf(ex).includes(catId)));
              });
              if (pick) code = pick.id;
            } catch { /* 搜索失败则按原输入走 addStock */ }
          }
          input.value = '';
          await actions.addStock(code, currentCategoryId(state));
        }
      }
      return;
    }

    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      activeIdx = Math.min(activeIdx + 1, candidates.length - 1);
      paintSuggest();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      activeIdx = Math.max(activeIdx - 1, 0);
      paintSuggest();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      const c = candidates[activeIdx];
      if (!c) return;
      const catId = currentCategoryId(state);
      const existing = (state.data?.stocks ?? []).find((s) => s.id === c.id);
      const inThis = existing ? (catId === null ? true : idsOf(existing).includes(catId)) : false;
      if (inThis) return;
      input.value = '';
      closeSuggest();
      await actions.addStock(c.id, catId);
    } else if (ev.key === 'Escape') {
      closeSuggest();
    }
  };

  input.onblur = () => {
    // 延迟关闭，让点击候选项先触发
    setTimeout(() => {
      if (!suggest.contains(document.activeElement)) closeSuggest();
    }, 150);
  };

  return bar;
}

/* ---------------------------------------------------------------- 交互小工具 */

/** 行内输入框；返回 null 表示取消 */
function promptInline(title, initial = '') {
  return new Promise((resolve) => {
    const wrap = el('div', 'ctx-menu');
    wrap.style.left = '50%';
    wrap.style.top = '30%';
    wrap.style.transform = 'translateX(-50%)';
    wrap.style.minWidth = '280px';

    const label = el('div', '', title);
    label.style.padding = '4px 8px 8px';
    label.style.fontSize = '12px';
    label.style.color = 'var(--text-dim)';
    wrap.appendChild(label);

    const input = el('input');
    input.value = initial;
    input.style.width = '100%';
    input.style.background = 'var(--surface)';
    input.style.border = '1px solid var(--accent)';
    input.style.borderRadius = '4px';
    input.style.color = 'var(--text)';
    input.style.font = 'inherit';
    input.style.padding = '6px 8px';
    input.style.outline = 'none';
    wrap.appendChild(input);

    document.body.appendChild(wrap);
    input.focus();
    input.select();

    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      wrap.remove();
      document.removeEventListener('mousedown', outside, true);
      resolve(v);
    };
    const outside = (e) => { if (!wrap.contains(e.target)) finish(null); };

    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(input.value.trim()); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    };

    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
  });
}

function confirmDialog(message) {
  return Promise.resolve(window.confirm(message));
}

/** 选择目标分类：弹出菜单。返回分类 id / null（不分类）/ undefined（取消） */
/**
 * 新增自选时该落到哪个分类：跟着当前选中的页走，不再弹选择框。
 * 分类页 → 该分类；全部 → 不分类，只在「全部」里出现（之后可用行内「改分类」调整）。
 */
function currentCategoryId(state) {
  const tab = state.activeTab;
  if (tab === TAB_ALL) return null;
  return (state.data?.categories ?? []).some((c) => c.id === tab) ? tab : null;
}

/** 行内「改分类」菜单：可多选（一只股票能同时属于多个分类），点选即生效，Esc/点外面关闭 */
function openCategoryMenu(state, anchor, stock, actions) {
  const cats = sortCategories(state.data?.categories);
  closeCtxMenu();
  if (cats.length === 0) return;

  let current = [...idsOf(stock)];

  const menu = el('div', 'ctx-menu');
  const rect = anchor?.getBoundingClientRect?.();
  const x = Math.max(8, rect ? rect.left : window.innerWidth / 2 - 80);
  const y = rect ? rect.bottom + 4 : Math.round(window.innerHeight / 3);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  const apply = async (next) => {
    current = next;
    await actions.updateStock(stock.id, { categoryIds: next });
  };

  for (const c of cats) {
    const b = el('button', '', `${current.includes(c.id) ? '✓ ' : ''}${c.name}`);
    b.dataset.categoryId = c.id;
    b.onclick = async () => {
      const next = current.includes(c.id)
        ? current.filter((x) => x !== c.id)
        : [...current, c.id];
      b.textContent = `${next.includes(c.id) ? '✓ ' : ''}${c.name}`;
      await apply(next);
    };
    menu.appendChild(b);
  }

  menu.appendChild(el('div', 'sep'));
  const clear = el('button', '', '移出全部分类（只在「全部」显示）');
  clear.onclick = async () => {
    for (const b of menu.querySelectorAll('button[data-category-id]')) {
      b.textContent = b.dataset.categoryId ? b.textContent.replace(/^✓ /, '') : b.textContent;
    }
    await apply([]);
  };
  menu.appendChild(clear);

  document.body.appendChild(menu);

  // 贴近窗口底部时向上翻转，避免菜单超出可视区
  const h = menu.offsetHeight;
  if (y + h > window.innerHeight - 8) {
    menu.style.top = `${Math.max(8, y - h - (rect?.height ?? 0) - 8)}px`;
  }

  const closer = (e) => { if (!menu.contains(e.target)) { closeCtxMenu(); document.removeEventListener('mousedown', closer, true); } };
  const onKey = (e) => { if (e.key === 'Escape') { closeCtxMenu(); document.removeEventListener('keydown', onKey, true); } };
  setTimeout(() => {
    document.addEventListener('mousedown', closer, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
}

/* ---------------------------------------------------------------- 导出 */

export function renderBoard(root, state, actions) {
  // 当前页可能已经不存在（分类被删），回落「全部」重新渲染
  if (state.activeTab !== TAB_ALL && !buildTabs(state).some((t) => t.id === state.activeTab)) {
    actions.setActiveTab(TAB_ALL);
    return;
  }

  root.replaceChildren();

  root.appendChild(renderTopbar(state, actions));
  root.appendChild(renderTabs(state, actions));
  root.appendChild(renderTable(state, actions));
  root.appendChild(renderAddbar(state, actions));
}

/**
 * 增量更新：只改已有行的行情单元格，不重建表格。
 * 这样拖拽与输入框焦点不会被打断。
 * 结构变化（如从空态变为有数据、Tab 切换）时由调用方走 renderBoard 整表重建。
 */
export function updateBoardQuotes(root, state, actions) {
  // 顶栏与自选条不依赖表格是否存在，先更新
  const meta = root.querySelector('.topbar-meta');
  if (meta) paintTopbarMeta(meta, state);

  // 顶栏右侧自选条同样要跟着走
  const pins = root.querySelector('#topbar-pins');
  if (pins) paintTopbarPins(pins, state, actions);

  const tbody = root.querySelector('table.quotes tbody');
  if (!tbody) return;

  for (const tr of tbody.querySelectorAll('tr[data-stock-id]')) {
    const id = tr.dataset.stockId;
    const stock = state.data.stocks.find((s) => s.id === id);
    if (!stock) continue;

    const quote = state.quotes?.[id] ?? null;
    const status = state.status?.[id] ?? 'missing';

    const priceTd = tr.querySelector('td.price');
    const pctTd = tr.querySelector('td.pct');
    const chgTd = tr.querySelector('td.chg');
    const amtTd = tr.querySelector('td.amount');

    if (priceTd && pctTd && chgTd && amtTd) {
      paintQuoteCells(priceTd, pctTd, chgTd, amtTd, quote, status, state, stock.code);
    }
  }
}
