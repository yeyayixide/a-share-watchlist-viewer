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

/**
 * 是否处于「自动刷新时段」：9:15–11:30、13:00–15:30。
 *
 * 与 isTradingTime 的差别（刻意分开，不要合并）：
 *   - 含 9:25–9:30 的竞价结果到开盘的空档：这段时间要刷，才能第一时间看到开盘价；
 *   - 含 15:00–15:30 的盘后固定价格交易：科创/创业板此时仍在成交；
 *   - 不含 11:30–13:00 午休：这段一律不刷。
 * isTradingTime 表示「有没有实时成交」，决定行情状态 live/closed；
 * isPollingWindow 表示「该不该发请求」，决定轮询开关。
 *
 * @param {Date} date 本地时间
 * @returns {boolean}
 */
function isPollingWindow(date) {
  const d = date instanceof Date ? date : new Date(date);
  const day = d.getDay();
  if (day === 0 || day === 6) return false;

  const minutes = d.getHours() * 60 + d.getMinutes();
  const at = (h, m) => h * 60 + m;

  if (minutes >= at(9, 15) && minutes <= at(11, 30)) return true;
  if (minutes >= at(13, 0) && minutes <= at(15, 30)) return true;
  return false;
}

/**
 * 距离下一个刷新时段起点还有多少毫秒；已在时段内返回 0。
 * 用于非交易时段的边界唤醒：停轮询后必须能在开盘那一刻自己醒过来。
 * @param {Date} date 本地时间
 * @returns {number}
 */
function msUntilPollingWindow(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (isPollingWindow(d)) return 0;

  const base = d.getTime();
  const starts = [[9, 15], [13, 0]];
  for (let i = 0; i <= 8; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const wd = day.getDay();
    if (wd === 0 || wd === 6) continue;
    for (const [h, m] of starts) {
      const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0).getTime();
      if (t > base) return t - base;
    }
  }
  return 60 * 60 * 1000; // 兜底：一小时后重算（覆盖长假等情况）
}

module.exports = {
  IPC,
  POLL_OPTIONS,
  DEFAULT_POLL_MS,
  MAX_CAPSULE_CODES,
  CAPSULE_MODES,
  CAPSULE_FONT_SIZES,
  CAPSULE_SQUARE_SIZES,
  MAX_NOTE_LEN,
  BATCH_SIZE,
  BACKOFF_CAP_MS,
  COLOR_MODES,
  SCHEMA_VERSION,
  isTradingTime,
  isPollingWindow,
  msUntilPollingWindow,
};
