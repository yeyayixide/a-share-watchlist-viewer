/**
 * SVG 图表绘制（纯函数，操作传入的 <svg> 元素，不查询外部 DOM）。
 *
 * 分时：以昨收为基准线，线上 --up、线下 --down，下方成交量柱。
 * K 线：蜡烛实体 + 上下影线，MA 均线可各自开关，下方成交量柱。
 * 三态（加载/出错/成图）容器高度固定，切换周期不跳动。
 */

import { hhmmToUnits, AXIS_UNITS, LUNCH_UNIT, AXIS_LABELS } from './axis.mjs';

const NS = 'http://www.w3.org/2000/svg';

const MA_COLORS = {
  ma5: '#e8b339',
  ma10: '#4aa8e8',
  ma20: '#c97be0',
  ma60: '#7fd1a8',
};

const PAD = { top: 12, right: 56, bottom: 20, left: 8 };
const VOLUME_RATIO = 0.24; // 成交量区占绘图区高度比例

const mk = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

const cssVar = (name, fallback) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
};

function clearSvg(svg) {
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  svg.replaceChildren();
}

/** 计算价格轴范围并向上取整到易读刻度 */
function niceRange(min, max) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  if (min === max) return { min: min - 1, max: max + 1 };
  const pad = (max - min) * 0.06;
  return { min: min - pad, max: max + pad };
}

/** 画价格网格与右侧刻度 */
function drawGrid(g, { x0, x1, y0, y1, range, textColor, gridColor }) {
  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const y = y1 - (y1 - y0) * t;
    const price = range.min + (range.max - range.min) * t;
    g.appendChild(mk('line', {
      x1: x0, y1: y, x2: x1, y2: y,
      stroke: gridColor, 'stroke-width': 1, 'shape-rendering': 'crispEdges',
    }));
    const label = mk('text', {
      x: x1 + 6, y: y + 3.5,
      fill: textColor, 'font-size': 10, 'font-family': 'monospace',
    });
    label.textContent = price.toFixed(2);
    g.appendChild(label);
  }
}

/** 本地今天的 YYYY-MM-DD，用于判断分时序列是不是当日 */
function todayLocalStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 分时图。
 * @param {SVGElement} svg
 * @param {{ points, prevClose, width, height, sessionOpen?, afterHours?, dataDate? }} opts
 *   sessionOpen 今开（集合竞价成交价，接口不返回竞价逐笔，用它代表竞价时段价格）
 *   afterHours 是否科创板/创业板（15:05–15:30 盘后固定价格交易时段）
 *   dataDate 该分时序列所属交易日（YYYY-MM-DD），非今日时在图上标注
 */
export function drawLineChart(svg, { points, prevClose, width, height, sessionOpen, afterHours = false, dataDate = null }) {
  clearSvg(svg);
  if (!Array.isArray(points) || points.length === 0) return false;

  const upColor = cssVar('--up', '#f0524d');
  const downColor = cssVar('--down', '#1fbf75');
  const textColor = cssVar('--text-faint', '#63717f');
  const gridColor = cssVar('--border', '#263140');

  const x0 = PAD.left;
  const x1 = width - PAD.right;
  const y0 = PAD.top;
  const y1 = height - PAD.bottom;
  const chartH = (y1 - y0) * (1 - VOLUME_RATIO);
  const volTop = y0 + chartH + 6;
  const volH = y1 - volTop;

  const prices = points.map((p) => p.price);
  const base = Number.isFinite(prevClose) ? prevClose : prices[0];
  const maxDev = Math.max(...prices.map((p) => Math.abs(p - base)), base * 0.001);
  const range = { min: base - maxDev * 1.08, max: base + maxDev * 1.08 };

  const yOf = (price) => y0 + chartH - ((price - range.min) / (range.max - range.min)) * chartH;
  const unitW = (x1 - x0) / AXIS_UNITS;
  const xOfUnits = (u) => x0 + u * unitW;

  // 只保留能定位到时间轴上的点（时间解析不出来就跳过，不让它挤到左端）
  const pts = [];
  for (const p of points) {
    const u = hhmmToUnits(p.t);
    if (u === null) continue;
    pts.push({ u, price: p.price, volume: p.volume });
  }
  if (pts.length === 0) return false;

  const g = mk('g');
  drawGrid(g, { x0, x1, y0, y1: y0 + chartH, range, textColor, gridColor });

  // 基准线（昨收）
  if (Number.isFinite(base)) {
    const yBase = yOf(base);
    g.appendChild(mk('line', {
      x1: x0, y1: yBase, x2: x1, y2: yBase,
      stroke: textColor, 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: 0.7,
    }));
  }

  /* ---------------------------------------------------- 集合竞价 / 盘后时段
   * 分时接口只给连续竞价逐笔（9:30–11:30、13:00–15:00），竞价段没有数据。
   * 这里用浅色底纹 + 文字标注把「时段」画出来，再用点线标出该时段的成交价：
   *   9:15–9:30  开盘集合竞价 → 开盘价（9:25 撮合结果）
   *   15:00–15:30 盘后固定价格（科创/创业板，成交价恒为收盘价），主板无交易
   */
  const band = (u0, u1) => g.appendChild(mk('rect', {
    x: xOfUnits(u0), y: y0, width: Math.max(0, xOfUnits(u1) - xOfUnits(u0)), height: y1 - y0,
    fill: gridColor, opacity: 0.22,
  }));
  const caption = (u, text) => {
    const t = mk('text', {
      x: xOfUnits(u), y: y0 + 11, fill: textColor, 'font-size': 9,
      'text-anchor': 'middle', opacity: 0.85,
    });
    t.textContent = text;
    g.appendChild(t);
  };
  const dottedPriceLine = (u0, u1, price) => g.appendChild(mk('line', {
    x1: xOfUnits(u0), y1: yOf(price), x2: xOfUnits(u1), y2: yOf(price),
    stroke: price >= base ? upColor : downColor, 'stroke-width': 1.2,
    'stroke-dasharray': '1 3', 'stroke-linecap': 'round', opacity: 0.9,
  }));

  band(0, 15);
  caption(7.5, '集合竞价');
  if (Number.isFinite(sessionOpen)) dottedPriceLine(0, 15, sessionOpen);

  // 序列所属交易日不是今天（竞价时段今天还没数据、或节假日休市）→ 明确标注来源日期，
  // 否则会把上一交易日的曲线当今日分时看
  if (dataDate && dataDate !== todayLocalStr()) {
    const tag = mk('text', {
      x: x1, y: y0 + 11, fill: textColor, 'font-size': 9,
      'text-anchor': 'end', opacity: 0.9,
    });
    tag.textContent = `${dataDate.slice(5)} 数据`;
    g.appendChild(tag);
  }

  band(255, AXIS_UNITS);
  const closePrice = pts.length && pts[pts.length - 1].u >= 255 ? pts[pts.length - 1].price : null;
  if (afterHours) {
    caption(270, '盘后固定价格');
    if (closePrice !== null) dottedPriceLine(255, AXIS_UNITS, closePrice);
  } else {
    caption(270, '收盘后无交易');
  }

  // 面积填充 + 折线：以基准线分色
  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOfUnits(p.u).toFixed(2)},${yOf(p.price).toFixed(2)}`).join(' ');
  const lineColor = pts[pts.length - 1].price >= base ? upColor : downColor;

  g.appendChild(mk('path', {
    d: `${pathD} L${xOfUnits(pts[pts.length - 1].u).toFixed(2)},${yOf(base).toFixed(2)} L${xOfUnits(pts[0].u).toFixed(2)},${yOf(base).toFixed(2)} Z`,
    fill: lineColor, opacity: 0.12,
  }));
  g.appendChild(mk('path', {
    d: pathD, fill: 'none', stroke: lineColor, 'stroke-width': 1.4,
    'stroke-linejoin': 'round', 'stroke-linecap': 'round',
  }));

  // 午休折叠处画一条竖线，说明 11:30 与 13:00 是同一点
  g.appendChild(mk('line', {
    x1: xOfUnits(LUNCH_UNIT), y1: y0, x2: xOfUnits(LUNCH_UNIT), y2: y1,
    stroke: gridColor, 'stroke-width': 1, 'stroke-dasharray': '2 4', opacity: 0.9,
  }));

  // 成交量柱
  const maxVol = Math.max(...pts.map((p) => p.volume), 1);
  const barW = Math.max(1, unitW * 0.7);
  pts.forEach((p, i) => {
    const h = (p.volume / maxVol) * volH;
    const prev = i === 0 ? base : pts[i - 1].price;
    const color = p.price >= prev ? upColor : downColor;
    g.appendChild(mk('rect', {
      x: xOfUnits(p.u) - barW / 2,
      y: volTop + volH - h,
      width: barW, height: Math.max(0.5, h),
      fill: color, opacity: 0.55,
    }));
  });

  // 时间轴刻度：固定时刻，不随数据条数变化
  for (const [text, u] of AXIS_LABELS) {
    const label = mk('text', {
      x: xOfUnits(u), y: y1 + 14,
      fill: textColor, 'font-size': 10,
      'text-anchor': u === 0 ? 'start' : (u === AXIS_UNITS ? 'end' : 'middle'),
    });
    label.textContent = text;
    g.appendChild(label);
  }

  svg.appendChild(g);
  return true;
}

/** 简单移动平均 */
function calcMA(closes, n) {
  if (!Array.isArray(closes) || closes.length === 0) return [];
  const out = new Array(closes.length).fill(null);
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= n) sum -= closes[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/**
 * K 线图。
 * @param {SVGElement} svg
 * @param {{ bars, width, height, showMA }} opts
 */
export function drawCandleChart(svg, { bars, width, height, showMA = {} }) {
  clearSvg(svg);
  if (!Array.isArray(bars) || bars.length === 0) return false;

  const upColor = cssVar('--up', '#f0524d');
  const downColor = cssVar('--down', '#1fbf75');
  const textColor = cssVar('--text-faint', '#63717f');
  const gridColor = cssVar('--border', '#263140');

  const x0 = PAD.left;
  const x1 = width - PAD.right;
  const y0 = PAD.top;
  const y1 = height - PAD.bottom;
  const chartH = (y1 - y0) * (1 - VOLUME_RATIO);
  const volTop = y0 + chartH + 6;
  const volH = y1 - volTop;

  const closes = bars.map((b) => b.close);
  const maSeries = {
    ma5: calcMA(closes, 5),
    ma10: calcMA(closes, 10),
    ma20: calcMA(closes, 20),
    ma60: calcMA(closes, 60),
  };

  // 价格范围含均线，避免线跑出画布
  let lo = Math.min(...bars.map((b) => b.low));
  let hi = Math.max(...bars.map((b) => b.high));
  for (const key of Object.keys(maSeries)) {
    if (!showMA[key]) continue;
    for (const v of maSeries[key]) {
      if (v === null) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  const range = niceRange(lo, hi);

  const g = mk('g');
  drawGrid(g, { x0, x1, y0, y1: y0 + chartH, range, textColor, gridColor });

  const n = bars.length;
  const slot = (x1 - x0) / n;
  const bodyW = Math.max(1, slot * 0.62);
  const yOf = (v) => y0 + chartH - ((v - range.min) / (range.max - range.min)) * chartH;
  const xOf = (i) => x0 + slot * i + slot / 2;

  // 蜡烛
  bars.forEach((b, i) => {
    const cx = xOf(i);
    const rising = b.close >= b.open;
    const color = rising ? upColor : downColor;

    g.appendChild(mk('line', {
      x1: cx, y1: yOf(b.high), x2: cx, y2: yOf(b.low),
      stroke: color, 'stroke-width': 1,
    }));

    const top = yOf(Math.max(b.open, b.close));
    const bottom = yOf(Math.min(b.open, b.close));
    const h = Math.max(1, bottom - top);
    g.appendChild(mk('rect', {
      x: cx - bodyW / 2, y: top, width: bodyW, height: h,
      fill: rising ? 'none' : color, stroke: color, 'stroke-width': 1,
    }));
  });

  // 均线
  for (const [key, series] of Object.entries(maSeries)) {
    if (!showMA[key]) continue;
    const color = MA_COLORS[key];
    let d = '';
    let started = false;
    series.forEach((v, i) => {
      if (v === null) return;
      d += `${started ? 'L' : 'M'}${xOf(i).toFixed(2)},${yOf(v).toFixed(2)}`;
      started = true;
    });
    if (d) {
      g.appendChild(mk('path', {
        d, fill: 'none', stroke: color, 'stroke-width': 1.1,
        'stroke-linejoin': 'round', opacity: 0.9,
      }));
    }
  }

  // 成交量柱
  const maxVol = Math.max(...bars.map((b) => b.volume ?? 0), 1);
  bars.forEach((b, i) => {
    const h = ((b.volume ?? 0) / maxVol) * volH;
    const rising = b.close >= b.open;
    g.appendChild(mk('rect', {
      x: xOf(i) - bodyW / 2, y: volTop + volH - h,
      width: bodyW, height: Math.max(0.5, h),
      fill: rising ? upColor : downColor, opacity: 0.5,
    }));
  });

  // 日期刻度
  const step = Math.max(1, Math.floor(n / 5));
  for (let i = 0; i < n; i += step) {
    const label = mk('text', {
      x: xOf(i), y: y1 + 14,
      fill: textColor, 'font-size': 10, 'text-anchor': 'middle',
    });
    label.textContent = (bars[i].date ?? '').slice(5); // MM-DD
    g.appendChild(label);
  }

  svg.appendChild(g);
  return true;
}

/** 清空并留白（加载/出错态） */
export function clearChart(svg) {
  clearSvg(svg);
}

export { MA_COLORS };
