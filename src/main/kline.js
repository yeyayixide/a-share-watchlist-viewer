'use strict';

/**
 * 分时与 K 线取数与解析。
 *
 * 分时：web.ifzq.gtimg.cn/appstock/app/minute/query
 *   data[id].data.data 为 "HHMM price cumVolume cumAmount"，
 *   成交量是**当日累计值**，必须差分转单分钟增量（见台账 Review Focus 3）。
 *
 * K 线：web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=<id>,<period>,,,<limit>,qfq
 *   行结构 [日期, 开, 收, 高, 低, 成交量]（实测并用高低约束交叉验证）
 *   前复权键为 qfq<period>，缺失回落 <period>（不复权，如实标注）
 */

const { normalizeCode } = require('../shared/codes.js');
const { decodeGbk, toNum, defaultFetchBuf } = require('./quotes.js');

const MINUTE_URL = 'https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=';
const KLINE_URL = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=';

/** 各周期取多少根 */
const KLINE_LIMIT = { day: 320, week: 160, month: 120 };

/** 缓存 TTL（毫秒） */
const CACHE_TTL = {
  minute: 60 * 1000,
  day: 5 * 60 * 1000,
  week: 30 * 60 * 1000,
  month: 30 * 60 * 1000,
};

/** "0930" → "09:30" */
function formatHHMM(raw) {
  const t = String(raw ?? '').trim();
  if (!/^\d{4}$/.test(t)) return null;
  return `${t.slice(0, 2)}:${t.slice(2, 4)}`;
}

/**
 * 解析分时。
 * @param {unknown} json
 * @param {string} id
 * @returns {{ prevClose: number|null, points: { t: string, price: number, volume: number, amount: number }[] }}
 */
function parseMinute(json, id) {
  const empty = { prevClose: null, points: [] };
  const normalized = normalizeCode(id);
  if (!normalized) return empty;

  const node = json && typeof json === 'object' ? json.data?.[id] : null;
  if (!node || typeof node !== 'object') return empty;

  const rows = Array.isArray(node.data?.data) ? node.data.data : [];
  if (rows.length === 0) return empty;

  // 昨收在 qt 数组第 4 位
  const qt = node.qt?.[id];
  const prevClose = Array.isArray(qt) ? toNum(qt[4]) : null;

  const points = [];
  let prevCum = 0;
  for (const row of rows) {
    if (typeof row !== 'string') continue;
    const parts = row.trim().split(/\s+/);
    if (parts.length < 3) continue;

    const t = formatHHMM(parts[0]);
    const price = toNum(parts[1]);
    const cum = toNum(parts[2]);
    const amount = toNum(parts[3]);
    if (t === null || price === null || cum === null) continue;

    // 累计量差分：首根保留原值，其后取差值并钳到非负
    const volume = points.length === 0 ? cum : Math.max(0, cum - prevCum);
    prevCum = cum;

    points.push({ t, price, volume, amount });
  }

  return { prevClose, points };
}

/**
 * 解析 K 线。
 * @param {unknown} json
 * @param {string} id
 * @param {'day'|'week'|'month'} period
 * @returns {{ adjusted: boolean, bars: { date, open, close, high, low, volume }[] }}
 */
function parseKline(json, id, period) {
  const empty = { adjusted: false, bars: [] };
  const normalized = normalizeCode(id);
  if (!normalized) return empty;
  if (!Object.prototype.hasOwnProperty.call(KLINE_LIMIT, period)) return empty;

  const node = json && typeof json === 'object' ? json.data?.[id] : null;
  if (!node || typeof node !== 'object') return empty;

  const qfqKey = 'qfq' + period;
  let rows = node[qfqKey];
  let adjusted = true;
  if (!Array.isArray(rows)) {
    rows = node[period];
    adjusted = false;
  }
  if (!Array.isArray(rows)) return empty;

  const bars = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const [date, open, close, high, low, volume] = row;
    const o = toNum(open);
    const c = toNum(close);
    const h = toNum(high);
    const l = toNum(low);
    if (typeof date !== 'string' || o === null || c === null || h === null || l === null) continue;
    bars.push({ date, open: o, close: c, high: h, low: l, volume: toNum(volume) });
  }

  return { adjusted, bars };
}

/**
 * 简单移动平均。长度与输入相同，前 n-1 位为 null。
 * @param {number[]} closes
 * @param {number} n
 * @returns {(number|null)[]}
 */
function calcMA(closes, n) {
  if (!Array.isArray(closes) || closes.length === 0) return [];
  if (!Number.isInteger(n) || n <= 0) return closes.map(() => null);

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
 * 取分时或 K 线。
 * @param {string} id
 * @param {'minute'|'day'|'week'|'month'} period
 * @param {{ fetchBuf?: Function }} deps
 */
async function fetchChart(id, period, deps = {}) {
  const normalized = normalizeCode(id);
  if (!normalized) throw new Error(`非法代码: ${id}`);
  const fetchBuf = deps.fetchBuf ?? defaultFetchBuf;

  if (period === 'minute') {
    const buf = await fetchBuf(MINUTE_URL + id);
    const { prevClose, points } = parseMinute(JSON.parse(decodeGbk(buf)), id);
    return { period, adjusted: false, prevClose, points, bars: [] };
  }

  if (!Object.prototype.hasOwnProperty.call(KLINE_LIMIT, period)) {
    throw new Error(`非法周期: ${period}`);
  }
  const limit = KLINE_LIMIT[period];
  const buf = await fetchBuf(`${KLINE_URL}${id},${period},,,${limit},qfq`);
  const { adjusted, bars } = parseKline(JSON.parse(decodeGbk(buf)), id, period);
  return { period, adjusted, prevClose: null, points: [], bars };
}

/**
 * 按周期 TTL 缓存图表结果。失败结果不缓存。
 * @param {{ fetchChart: Function, now?: () => number }} opts
 */
function createChartCache({ fetchChart: fetcher, now = () => Date.now() }) {
  const store = new Map(); // key: `${id}:${period}` → { at, value }

  return {
    async get(id, period) {
      const key = `${id}:${period}`;
      const hit = store.get(key);
      const ttl = CACHE_TTL[period] ?? 0;
      if (hit && now() - hit.at < ttl) return hit.value;

      const value = await fetcher(id, period); // 抛错则直接向上传，不写缓存
      store.set(key, { at: now(), value });
      return value;
    },
    clear() {
      store.clear();
    },
  };
}

module.exports = {
  parseMinute,
  parseKline,
  calcMA,
  fetchChart,
  createChartCache,
  formatHHMM,
  KLINE_LIMIT,
  CACHE_TTL,
};
