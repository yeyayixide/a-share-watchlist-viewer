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
};
