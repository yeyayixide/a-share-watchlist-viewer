/**
 * 胶囊渲染。订阅主进程状态推送，按 settings.capsule 显示标的。
 *
 * 两种样式（settings.capsule.mode），右键切换：
 *   detail → 名称 + 现价 + 涨跌幅
 *   blocks → 每只一行方块，1% 一格（不足一格按比例截断），不显示名称（摸鱼用）
 *
 * 窗口宽度固定；高度取内容的自然高度上报主进程（windows.resizeCapsule），
 * 多一只股票就多一行，不做等比压缩。
 */

const MAX_ROWS = 8;
const MAX_BLOCKS = 20;
const CAPSULE_WIDTH = 240;
const PAD_X = 20; // 与 CSS 的 #body 左右 padding 一致

const root = document.getElementById('capsule');
const body = document.getElementById('body');

/**
 * 字号 / 方格边长 → CSS 变量。
 * 行高跟着字号走（字号×2），方块行高 = 方格边长 + 10，窗口高度由 scrollHeight 上报。
 */
function applyMetrics(fontSize, squareSize) {
  const font = Number(fontSize) || 11;
  const sq = Number(squareSize) || 8;
  const gap = Math.max(2, Math.round(sq / 4));
  const rowH = Math.round(font * 2);

  root.style.setProperty('--cap-font', `${font}px`);
  root.style.setProperty('--row-h', `${rowH}px`);
  root.style.setProperty('--sq', `${sq}px`);
  root.style.setProperty('--sq-gap', `${gap}px`);
  root.style.setProperty('--block-row-h', `${sq + 10}px`);
  return { sq, gap };
}

/** 当前宽度下能放下多少格（20 格上限与宽度取小） */
function maxBlocksFor({ sq, gap }) {
  const usable = CAPSULE_WIDTH - PAD_X;
  return Math.min(MAX_BLOCKS, Math.max(1, Math.floor((usable + gap) / (sq + gap))));
}

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const isFundCode = (code) => /^(5\d|1[5-8])/.test(String(code ?? ''));
const fmtPrice = (v, code) => (v === null || v === undefined ? '--' : v.toFixed(isFundCode(code) ? 3 : 2));
const fmtPct = (v) => {
  if (v === null || v === undefined) return '--';
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
};
const trendClass = (v) => (v === null || v === undefined ? 'flat' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

let lastMode = 'detail';

/** 把内容自然高度同步给主进程（窗口高度 = 内容高度） */
function reportSize() {
  window.api.resizeCapsule(Math.ceil(root.scrollHeight));
}

/**
 * 显示哪些标的：
 * - 未在自选界面右键配置时，只显示「全部」里的第一只
 * - 配置后按所选顺序显示（最多 8 只）
 */
function visibleStocks(data) {
  const stocks = [...data.stocks].sort((a, b) => a.sort - b.sort);
  const codes = data.settings?.capsule?.codes ?? [];
  if (codes.length === 0) return stocks.slice(0, 1);
  return codes
    .map((id) => stocks.find((s) => s.id === id))
    .filter(Boolean)
    .slice(0, MAX_ROWS);
}

function renderDetail(stocks, quotes, status) {
  for (const stock of stocks) {
    const quote = quotes?.[stock.id] ?? null;
    const st = status?.[stock.id] ?? 'missing';

    const row = el('div', 'row');
    if (st === 'stale') row.appendChild(el('span', 'stale-dot'));
    row.appendChild(el('span', 'name', stock.name));

    if (st === 'missing' || !quote) {
      row.appendChild(el('span', 'price', '--'));
      row.appendChild(el('span', 'pct flat', '--'));
    } else {
      const dir = trendClass(quote.changePct);
      row.appendChild(el('span', 'price', fmtPrice(quote.price, stock.code)));
      row.appendChild(el('span', `pct ${dir}`, fmtPct(quote.changePct)));
    }

    body.appendChild(row);
  }
}

/**
 * 涨跌幅 → 方块：1% 一格，不足 1% 按比例截取（0.5% → 半格，2.3% → 两格 + 0.3 格）。
 * 返回整格数与末尾不满一格的占比；受宽度上限约束，超出直接填满。
 */
function blocksOf(pct, cap) {
  if (pct === null || pct === undefined) return { full: 0, frac: 0 };
  const v = Math.min(cap, Math.abs(pct));
  const full = Math.floor(v);
  const frac = Math.round((v - full) * 100) / 100;
  return { full, frac: frac > 0 ? frac : 0 };
}

function renderBlocks(stocks, quotes, status, metrics) {
  const cap = maxBlocksFor(metrics);

  for (const stock of stocks) {
    const quote = quotes?.[stock.id] ?? null;
    const st = status?.[stock.id] ?? 'missing';
    const row = el('div', 'block-row');

    if (st === 'missing' || !quote) {
      row.appendChild(el('span', 'sq flat is-missing'));
      row.title = `${stock.name} 行情不可用`;
      body.appendChild(row);
      continue;
    }

    const dir = trendClass(quote.changePct);
    const { full, frac } = blocksOf(quote.changePct, cap);
    for (let i = 0; i < full; i++) row.appendChild(el('span', `sq ${dir}`));

    // 不足一格的部分按比例截断宽度，1 格 = 1%
    if (frac > 0) {
      const part = el('span', `sq ${dir} is-part`);
      part.style.width = `${Math.max(1, Math.round(frac * metrics.sq))}px`;
      row.appendChild(part);
    }

    row.title = `${stock.name} ${fmtPrice(quote.price, stock.code)} ${fmtPct(quote.changePct)}`;
    body.appendChild(row);
  }
}

function render(payload) {
  if (!payload?.data) return;

  const { data, quotes, status } = payload;
  document.documentElement.dataset.colorMode = data.settings?.colorMode ?? 'red-up';

  const mode = data.settings?.capsule?.mode === 'blocks' ? 'blocks' : 'detail';
  lastMode = mode;
  root.dataset.mode = mode;

  const bg = data.settings?.capsule?.bg ?? 'transparent';
  root.dataset.bg = bg === 'transparent' ? 'clear' : 'solid';
  root.style.background = bg === 'transparent' ? 'transparent' : bg;

  const metrics = applyMetrics(data.settings?.capsule?.fontSize, data.settings?.capsule?.squareSize);

  body.replaceChildren();

  const stocks = visibleStocks(data);
  if (stocks.length === 0) {
    body.appendChild(el('div', 'unavailable', '暂无自选'));
    reportSize();
    return;
  }

  // 明细模式下全部无数据 → 整块标不可用；方块模式逐行显示空槽，更便于逐只判断
  const anyData = stocks.some((s) => {
    const q = quotes?.[s.id];
    return q && status?.[s.id] !== 'missing';
  });
  if (!anyData && mode === 'detail') {
    body.appendChild(el('div', 'unavailable', '行情不可用'));
    reportSize();
    return;
  }

  if (mode === 'blocks') renderBlocks(stocks, quotes, status, metrics);
  else renderDetail(stocks, quotes, status);

  reportSize();
}

async function boot() {
  for (let i = 0; i < 20; i++) {
    try {
      const res = await window.api.getState();
      if (res?.ok) { render(res); break; }
    } catch { /* 主进程尚未就绪 */ }
    await new Promise((r) => setTimeout(r, 150));
  }

  window.api.onStateChange((payload) => render(payload));

  // 双击打开并聚焦主窗口
  body.ondblclick = () => window.api.showMain();

  // 按住任意位置即可拖动：交给主进程跟随光标移动窗口（拖拽区会吞掉指针事件，
  // 所以不能用 -webkit-app-region: drag，否则双击和右键都失效）
  body.onmousedown = (ev) => { if (ev.button === 0) window.api.startCapsuleDrag(); };
  document.addEventListener('mouseup', () => window.api.endCapsuleDrag());
  window.addEventListener('blur', () => window.api.endCapsuleDrag());

  // 右键切换样式，摸鱼时一键互换
  document.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    window.api.updateSettings({ capsule: { mode: lastMode === 'blocks' ? 'detail' : 'blocks' } });
  });
}

boot();
