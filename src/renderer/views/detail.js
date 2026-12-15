/**
 * 详情页：头部行情 + 周期切换 + SVG 图表 + 行情摘要 + 备注编辑。
 * 加载/出错/成图三态共用同一固定高度容器，切周期不跳动。
 */

import { drawLineChart, drawCandleChart, clearChart, MA_COLORS } from './chart.js';

const PERIODS = [
  { key: 'minute', label: '分时' },
  { key: 'day', label: '日K' },
  { key: 'week', label: '周K' },
  { key: 'month', label: '月K' },
];

const MA_KEYS = [
  { key: 'ma5', label: 'MA5' },
  { key: 'ma10', label: 'MA10' },
  { key: 'ma20', label: 'MA20' },
  { key: 'ma60', label: 'MA60' },
];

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
const fmtChange = (v) => {
  if (v === null || v === undefined) return '--';
  return `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
};
const trendClass = (v) => (v === null || v === undefined ? 'flat' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

function fmtAmount(v) {
  if (v === null || v === undefined) return '--';
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
  if (v >= 1e4) return `${(v / 1e4).toFixed(2)}万`;
  return v.toFixed(0);
}

/** 成交量：股 → 手 */
function fmtVolume(shares) {
  if (shares === null || shares === undefined) return '--';
  return `${Math.round(shares / 100).toLocaleString('zh-CN')}手`;
}

/* 缓存每个股票+周期的图表数据，避免重复请求 */
const chartCache = new Map();
let renderToken = 0;

export function renderDetail(root, state, actions) {
  const stock = state.data.stocks.find((s) => s.id === state.activeStockId);
  root.replaceChildren();

  if (!stock) {
    const wrap = el('div', 'detail');
    const empty = el('div', 'empty', '该股票已不在自选中');
    const back = el('button', 'btn', '返回看板');
    back.onclick = () => actions.setView('board');
    empty.appendChild(el('br'));
    empty.appendChild(back);
    wrap.appendChild(empty);
    root.appendChild(wrap);
    return;
  }

  const wrap = el('div', 'detail');
  wrap.appendChild(renderHead(stock, state, actions));
  wrap.appendChild(renderToolbar(state, actions));
  wrap.appendChild(renderChartArea(stock, state, actions));
  wrap.appendChild(renderSummary(stock, state));
  wrap.appendChild(renderNoteBar(stock, actions));

  root.appendChild(wrap);

  // 首帧后按实际尺寸绘制
  requestAnimationFrame(() => paintChart(stock, state));
}

function renderHead(stock, state, actions) {
  const head = el('div', 'detail-head');

  const back = el('button', 'btn is-ghost', '← 返回');
  back.onclick = () => actions.setView('board');
  head.appendChild(back);

  head.appendChild(el('span', 'd-name', stock.name));
  // 指数与股票同号（sh000001 vs sz000001），详情页直接显示带前缀的 id 以免歧义
  const isIndex = /^(sh000|sz399|bj899)/.test(String(stock.id ?? ''));
  head.appendChild(el('span', 'd-code', isIndex ? stock.id : stock.code));
  if (isIndex) head.appendChild(el('span', 'idx-tag', '指'));

  const quote = state.quotes?.[stock.id] ?? null;
  const status = state.status?.[stock.id] ?? 'missing';

  const price = el('span', 'd-price', quote && status !== 'missing' ? fmtPrice(quote.price, stock.code) : '--');
  if (status === 'stale') price.style.color = 'var(--text-faint)';
  head.appendChild(price);

  const dir = quote ? trendClass(quote.changePct) : 'flat';
  const change = el('span', `d-change ${dir}`, quote ? `${fmtChange(quote.change)}  ${fmtPct(quote.changePct)}` : '--');
  head.appendChild(change);

  if (status === 'closed') head.appendChild(el('span', 'badge is-closed', '休市'));
  if (status === 'stale') {
    const b = el('span', 'badge is-stale', '旧');
    b.title = state.lastSuccessAt ? `上次成功 ${new Date(state.lastSuccessAt).toLocaleString()}` : '无成功记录';
    head.appendChild(b);
  }

  return head;
}

function renderToolbar(state, actions) {
  const bar = el('div', 'detail-toolbar');

  for (const p of PERIODS) {
    const btn = el('button', 'period-btn' + (state.detailPeriod === p.key ? ' is-active' : ''), p.label);
    btn.onclick = () => actions.setDetailPeriod(p.key);
    bar.appendChild(btn);
  }

  // MA 开关只对 K 线有意义
  if (state.detailPeriod !== 'minute') {
    bar.appendChild(el('span', 'topbar-spacer'));
    for (const m of MA_KEYS) {
      const label = el('label', 'ma-toggle');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(state.detailMA[m.key]);
      cb.onchange = () => actions.toggleMA(m.key);
      label.appendChild(cb);

      const dot = el('span', 'ma-dot');
      dot.style.background = MA_COLORS[m.key];
      dot.style.height = '2px';
      dot.style.width = '10px';
      label.appendChild(dot);
      label.appendChild(el('span', '', m.label));
      bar.appendChild(label);
    }
  }

  const tag = el('span', 'adjust-tag', state.detailPeriod === 'minute' ? '分时' : '前复权');
  tag.id = 'adjust-tag';
  bar.appendChild(tag);

  return bar;
}

function renderChartArea(stock, state, actions) {
  const area = el('div', 'chart-area');

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'chart-host');
  svg.id = 'chart-svg';
  area.appendChild(svg);

  const loading = el('div', 'chart-state', '加载中…');
  loading.id = 'chart-loading';
  area.appendChild(loading);

  const error = el('div', 'chart-state is-error');
  error.id = 'chart-error';
  error.hidden = true;
  area.appendChild(error);

  return area;
}

function renderSummary(stock, state) {
  const sum = el('div', 'detail-summary');
  const quote = state.quotes?.[stock.id] ?? null;
  const status = state.status?.[stock.id] ?? 'missing';
  const missing = status === 'missing' || !quote;

  const rows = [
    ['今开', missing ? '--' : fmtPrice(quote.open, stock.code)],
    ['最高', missing ? '--' : fmtPrice(quote.high, stock.code)],
    ['最低', missing ? '--' : fmtPrice(quote.low, stock.code)],
    ['昨收', missing ? '--' : fmtPrice(quote.prevClose, stock.code)],
    ['成交量', missing ? '--' : fmtVolume(quote.volume)],
    ['成交额', missing ? '--' : fmtAmount(quote.amount)],
    ['行情时间', missing || !quote.quoteTime ? '--' : new Date(quote.quoteTime).toLocaleTimeString('zh-CN')],
  ];

  for (const [k, v] of rows) {
    const kv = el('div', 'kv');
    kv.appendChild(el('span', 'k', k));
    kv.appendChild(el('span', 'v', v));
    sum.appendChild(kv);
  }

  return sum;
}

function renderNoteBar(stock, actions) {
  const bar = el('div', 'detail-note');
  bar.appendChild(el('label', '', '备注'));

  const input = el('input');
  input.type = 'text';
  input.value = stock.note ?? '';
  input.placeholder = '给这只股票写点备注，回车保存';
  input.maxLength = 200;

  let original = stock.note ?? '';

  input.onkeydown = async (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      const value = input.value.trim();
      if (value === original) return;
      await actions.updateStock(stock.id, { note: value });
      original = value;
    } else if (ev.key === 'Escape') {
      input.value = original;
      input.blur();
    }
  };

  input.onblur = async () => {
    const value = input.value.trim();
    if (value === original) return;
    await actions.updateStock(stock.id, { note: value });
    original = value;
  };

  bar.appendChild(input);
  return bar;
}

/** 按实际尺寸绘制图表 */
async function paintChart(stock, state) {
  const token = ++renderToken;
  const svg = document.getElementById('chart-svg');
  const loading = document.getElementById('chart-loading');
  const error = document.getElementById('chart-error');
  if (!svg) return;

  const period = state.detailPeriod;
  const key = `${stock.id}:${period}`;

  loading.hidden = false;
  error.hidden = true;
  clearChart(svg);

  let chart = chartCache.get(key);
  if (!chart) {
    try {
      chart = await window.api.getChart(stock.id, period);
      if (!chart?.ok) throw new Error(chart?.error ?? '图表加载失败');
      chart = chart.chart;
      chartCache.set(key, chart);
    } catch (e) {
      if (token !== renderToken) return;
      loading.hidden = true;
      error.hidden = false;
      error.textContent = `图表加载失败：${e?.message ?? e}`;
      return;
    }
  }

  if (token !== renderToken) return; // 期间切了周期，丢弃旧结果

  loading.hidden = true;

  const rect = svg.getBoundingClientRect();
  const width = Math.max(320, Math.floor(rect.width || svg.parentElement?.clientWidth || 800));
  const height = Math.max(280, Math.floor(rect.height || svg.parentElement?.clientHeight || 360));

  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');

  let drawn = false;
  if (period === 'minute') {
    drawn = drawLineChart(svg, {
      points: chart.points ?? [],
      prevClose: chart.prevClose,
      width,
      height,
      // 集合竞价段接口不给逐笔：9:25 后用今开代表竞价成交价；竞价期间快照今开还是 0，视为无
      sessionOpen: Number.isFinite(state.quotes?.[stock.id]?.open) && state.quotes[stock.id].open > 0
        ? state.quotes[stock.id].open
        : null,
      afterHours: /^(688|300|301)/.test(String(stock.code ?? '')),
      // 序列所属交易日：竞价时段/休市时接口返回上一交易日，图上要标出来
      dataDate: chart.date ?? null,
    });
  } else {
    drawn = drawCandleChart(svg, {
      bars: chart.bars ?? [],
      width,
      height,
      showMA: state.detailMA,
    });
    // 复权口径如实标注
    const tag = document.getElementById('adjust-tag');
    if (tag) tag.textContent = chart.adjusted ? '前复权' : '不复权';
  }

  if (!drawn) {
    error.hidden = false;
    error.textContent = period === 'minute' ? '暂无分时数据（可能休市中）' : '暂无K线数据';
  }
}

/** 行情推送时只更新头部与摘要，不重绘图表 */
export function updateDetailQuotes(root, state, actions) {
  const stock = state.data.stocks.find((s) => s.id === state.activeStockId);
  if (!stock) return;

  const head = root.querySelector('.detail-head');
  if (head) head.replaceWith(renderHead(stock, state, actions));

  const sum = root.querySelector('.detail-summary');
  if (sum) sum.replaceWith(renderSummary(stock, state));
}

/** 供外部在窗口尺寸变化时重绘 */
export function repaintChart(state) {
  const stock = state.data.stocks.find((s) => s.id === state.activeStockId);
  if (stock) paintChart(stock, state);
}

export function clearChartCache() {
  chartCache.clear();
}
