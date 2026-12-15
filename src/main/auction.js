'use strict';

/**
 * 集合竞价快照记录器。
 *
 * 背景：分时接口（腾讯 web.ifzq、东财 trends2）只从 09:30 起返回逐分钟点，
 * 9:15–9:25 的竞价过程不落库；但轮询在 9:15 就已经在取快照，且竞价期间快照现价字段有值。
 * 所以把竞价时段每次取到的价格按分钟留一份，供分时图补出竞价段曲线。
 *
 * 只存内存：一天一份，跨日自动清空；价格非正 / 非有限一律跳过（竞价初期常为 0 或空）。
 */

const { isAuctionTime } = require('../shared/constants.js');

const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/**
 * @param {{ now?: () => Date }} [opts]
 */
function createAuctionRecorder({ now = () => new Date() } = {}) {
  let day = null;
  let byId = new Map(); // id → Map<'HH:MM', price>

  return {
    /**
     * 记一轮快照。非竞价时段、价格无效时静默跳过。
     * @param {Map<string, object>} quotes
     */
    record(quotes) {
      const d = now();
      if (!isAuctionTime(d)) return;

      const key = ymd(d);
      if (key !== day) {
        day = key;
        byId = new Map();
      }
      const t = hhmm(d);
      for (const [id, q] of quotes) {
        const price = q?.price;
        if (!Number.isFinite(price) || price <= 0) continue;
        let m = byId.get(id);
        if (!m) {
          m = new Map();
          byId.set(id, m);
        }
        m.set(t, price); // 同一分钟多次采样只留最后一次（最接近该分钟收盘状态）
      }
    },

    /**
     * 取某只股票在指定交易日已记录的竞价点（按时间升序）。
     * date 为该分时序列所属交易日；不匹配返回空，避免把今天竞价拼到昨天的曲线上。
     * @param {string} id
     * @param {string|null} date YYYY-MM-DD
     */
    pointsFor(id, date) {
      if (!day || date !== day) return [];
      const m = byId.get(id);
      if (!m) return [];
      return [...m.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([t, price]) => ({ t, price, volume: 0, amount: 0 }));
    },

    getState() {
      return { day, ids: [...byId.keys()] };
    },
  };
}

/**
 * 把竞价点并入分时图数据（纯函数，便于单测）。
 *
 * 两种情形：
 *   1. 分时序列已经是今天（9:30 之后）→ 竞价点按时间顺序前置到序列前；
 *   2. 分时序列还是昨天（9:15–9:30 竞价进行中，接口尚无今日数据）→
 *      只画今日竞价点，昨收改用实时快照的 prevClose（昨天序列的昨收是前天收盘，不对）。
 *
 * @param {object} chart 原始分时数据
 * @param {Array} points 今日竞价点
 * @param {string} today YYYY-MM-DD
 * @param {number|null} livePrevClose 实时快照里的昨收
 */
function applyAuctionPoints(chart, points, today, livePrevClose) {
  if (!Array.isArray(points) || points.length === 0) return chart;

  if (chart && chart.date === today) {
    return { ...chart, points: [...points, ...(chart.points ?? [])] };
  }

  return {
    period: 'minute',
    adjusted: false,
    prevClose: Number.isFinite(livePrevClose) ? livePrevClose : null,
    date: today,
    points: [...points],
    bars: [],
  };
}

module.exports = { createAuctionRecorder, applyAuctionPoints };
