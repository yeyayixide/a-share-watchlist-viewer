'use strict';

/** IPC 频道名（主进程与 preload 共用；渲染层不直接引用本文件） */
const IPC = {
  GET_STATE: 'app:getState',
  ADD_STOCK: 'stock:add',
  REMOVE_STOCK: 'stock:remove',
  UPDATE_STOCK: 'stock:update',
  REORDER_STOCKS: 'stock:reorder',
  CREATE_CATEGORY: 'category:create',
  RENAME_CATEGORY: 'category:rename',
  DELETE_CATEGORY: 'category:delete',
  REORDER_CATEGORIES: 'category:reorder',
  SET_CATEGORY_PIN: 'category:setPin',
  SEARCH: 'symbol:search',
  GET_CHART: 'chart:get',
  UPDATE_SETTINGS: 'settings:update',
  EXPORT_BACKUP: 'backup:export',
  IMPORT_BACKUP: 'backup:import',
  OPEN_DATA_FOLDER: 'app:openDataFolder',
  REFRESH_NOW: 'quotes:refreshNow',
  SET_CAPSULE_VISIBLE: 'capsule:setVisible',
  SHOW_MAIN: 'app:showMain',
  SET_ACTIVE_TAB: 'app:setActiveTab',
  HIDE_TO_TRAY: 'app:hideToTray',
  CAPSULE_MOVED: 'capsule:moved',
  CAPSULE_MENU: 'capsule:menu',
  CAPSULE_RESIZE: 'capsule:resize',
  CAPSULE_DRAG_START: 'capsule:dragStart',
  CAPSULE_DRAG_END: 'capsule:dragEnd',
  ON_QUOTES: 'push:quotes',
  ON_STATE: 'push:state',
};

/** 刷新间隔可选档位（毫秒）。最低 1 秒 */
const POLL_OPTIONS = [1000, 2000, 3000, 5000, 10000, 15000, 30000, 60000];
const DEFAULT_POLL_MS = 1000;

/** 胶囊最多显示的标的数 */
const MAX_CAPSULE_CODES = 8;

/** 顶栏右侧自选条最多显示的标的数 */
const MAX_TOPBAR_CODES = 4;

/** 胶囊显示样式：明细（名称+价格+涨跌幅）/ 方块（涨跌幅方块，不显示名称） */
const CAPSULE_MODES = ['detail', 'blocks'];

/** 胶囊字号与方格边长可选档位（px） */
const CAPSULE_FONT_SIZES = [10, 11, 12, 13, 14, 16];
const CAPSULE_SQUARE_SIZES = [6, 8, 10, 12, 14];

/** 备注最大长度（字符） */
const MAX_NOTE_LEN = 200;

/** 腾讯快照单批上限 */
const BATCH_SIZE = 60;

/** 轮询与退避的硬上限（毫秒） */
const BACKOFF_CAP_MS = 60000;

/** 涨跌配色 */
const COLOR_MODES = ['red-up', 'green-up'];

/** 数据 schema 版本 */
const SCHEMA_VERSION = 1;

/**
 * 是否处于 A 股交易时段（含集合竞价）。
 * 按「周一至周五 + 时段表」判定，不含法定节假日。
 * @param {Date} date 本地时间
 * @returns {boolean}
 */
function isTradingTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  const day = d.getDay();
  if (day === 0 || day === 6) return false;

  const minutes = d.getHours() * 60 + d.getMinutes();
  const at = (h, m) => h * 60 + m;

  if (minutes >= at(9, 15) && minutes <= at(9, 25)) return true; // 集合竞价
  if (minutes >= at(9, 30) && minutes <= at(11, 30)) return true; // 上午连续竞价
  if (minutes >= at(13, 0) && minutes <= at(15, 0)) return true; // 下午连续竞价
  return false;
}

/** 自动刷新时段默认值（HH:MM）。设置页可改，落盘在 settings.pollWindow */
const DEFAULT_POLL_WINDOW = Object.freeze({
  enabled: true,
  morningStart: '09:15',
  morningEnd: '11:30',
  afternoonStart: '13:00',
  afternoonEnd: '15:30',
});

/** 'HH:MM' → 当日分钟数；非法返回 null */
function hhmmToMinutes(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/**
 * 规范化时段配置：非法字段逐项回落默认，「开始 >= 结束」整段回落默认。
 * 主进程写入前与读取时都走这里，避免脏配置把轮询卡死或放开。
 * @param {unknown} raw
 * @returns {{ enabled: boolean, morningStart: string, morningEnd: string, afternoonStart: string, afternoonEnd: string }}
 */
function normalizePollWindow(raw) {
  const d = DEFAULT_POLL_WINDOW;
  const src = raw && typeof raw === 'object' ? raw : {};

  const pick = (key) => (hhmmToMinutes(src[key]) === null ? d[key] : String(src[key]).trim());
  const mk = (sKey, eKey) => {
    const s = pick(sKey);
    const e = pick(eKey);
    return hhmmToMinutes(s) < hhmmToMinutes(e) ? [s, e] : [d[sKey], d[eKey]];
  };

  const [morningStart, morningEnd] = mk('morningStart', 'morningEnd');
  const [afternoonStart, afternoonEnd] = mk('afternoonStart', 'afternoonEnd');

  return { enabled: src.enabled !== false, morningStart, morningEnd, afternoonStart, afternoonEnd };
}

/**
 * 是否处于「自动刷新时段」：默认 9:15–11:30、13:00–15:30，可由设置页改写。
 *
 * 与 isTradingTime 的差别（刻意分开，不要合并）：
 *   - 含 9:25–9:30 的竞价结果到开盘的空档：这段时间要刷，才能第一时间看到开盘价；
 *   - 含 15:00–15:30 的盘后固定价格交易：科创/创业板此时仍在成交；
 *   - 不含 11:30–13:00 午休：这段一律不刷。
 * isTradingTime 表示「有没有实时成交」，决定行情状态 live/closed；
 * isPollingWindow 表示「该不该发请求」，决定轮询开关。
 *
 * @param {Date} date 本地时间
 * @param {object} [win] 时段配置，缺省用 DEFAULT_POLL_WINDOW；enabled=false 表示不限时段（全天刷新）
 * @returns {boolean}
 */
function isPollingWindow(date, win = DEFAULT_POLL_WINDOW) {
  const w = normalizePollWindow(win);
  if (!w.enabled) return true; // 关闭限流：任何时间都刷

  const d = date instanceof Date ? date : new Date(date);
  const day = d.getDay();
  if (day === 0 || day === 6) return false;

  const minutes = d.getHours() * 60 + d.getMinutes();
  const inRange = (s, e) => minutes >= hhmmToMinutes(s) && minutes <= hhmmToMinutes(e);
  return inRange(w.morningStart, w.morningEnd) || inRange(w.afternoonStart, w.afternoonEnd);
}

/**
 * 距离下一个刷新时段起点还有多少毫秒；已在时段内返回 0。
 * 用于非交易时段的边界唤醒：停轮询后必须能在开盘那一刻自己醒过来。
 * @param {Date} date 本地时间
 * @param {object} [win] 时段配置
 * @returns {number}
 */
function msUntilPollingWindow(date, win = DEFAULT_POLL_WINDOW) {
  const w = normalizePollWindow(win);
  const d = date instanceof Date ? date : new Date(date);
  if (isPollingWindow(d, w)) return 0;

  const base = d.getTime();
  const starts = [w.morningStart, w.afternoonStart].map(hhmmToMinutes);
  for (let i = 0; i <= 8; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const wd = day.getDay();
    if (wd === 0 || wd === 6) continue;
    for (const startMin of starts) {
      const t = new Date(
        day.getFullYear(), day.getMonth(), day.getDate(),
        Math.floor(startMin / 60), startMin % 60, 0, 0,
      ).getTime();
      if (t > base) return t - base;
    }
  }
  return 60 * 60 * 1000; // 兜底：一小时后重算（覆盖长假等情况）
}

/** 集合竞价时段 9:15–9:25（含）。快照此时有价，但分时接口不落库，只能自行采集 */
function isAuctionTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  const day = d.getDay();
  if (day === 0 || day === 6) return false;
  const minutes = d.getHours() * 60 + d.getMinutes();
  return minutes >= 9 * 60 + 15 && minutes <= 9 * 60 + 25;
}

module.exports = {
  IPC,
  POLL_OPTIONS,
  DEFAULT_POLL_MS,
  MAX_CAPSULE_CODES,
  MAX_TOPBAR_CODES,
  CAPSULE_MODES,
  CAPSULE_FONT_SIZES,
  CAPSULE_SQUARE_SIZES,
  MAX_NOTE_LEN,
  BATCH_SIZE,
  BACKOFF_CAP_MS,
  COLOR_MODES,
  SCHEMA_VERSION,
  isTradingTime,
  isAuctionTime,
  DEFAULT_POLL_WINDOW,
  hhmmToMinutes,
  normalizePollWindow,
  isPollingWindow,
  msUntilPollingWindow,
};
