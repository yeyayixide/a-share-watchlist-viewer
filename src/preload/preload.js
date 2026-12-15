'use strict';

/**
 * preload：通过 contextBridge 暴露白名单 API。
 * 绝不暴露 ipcRenderer 本体；订阅回调只传 payload，不透传 event 对象。
 */

const { contextBridge, ipcRenderer } = require('electron');
const { IPC } = require('../shared/constants.js');

/** 订阅一个主进程推送频道，返回取消函数 */
function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const listener = (_event, payload) => {
    try { cb(payload); } catch (e) {
      console.error('[preload] 回调抛错', e);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  /* 读 */
  getState: () => ipcRenderer.invoke(IPC.GET_STATE),
  searchSymbols: (query, limit) => ipcRenderer.invoke(IPC.SEARCH, query, limit),
  getChart: (id, period) => ipcRenderer.invoke(IPC.GET_CHART, id, period),

  /* 自选 */
  addStock: (code, categoryId) => ipcRenderer.invoke(IPC.ADD_STOCK, code, categoryId),
  removeStock: (id) => ipcRenderer.invoke(IPC.REMOVE_STOCK, id),
  updateStock: (id, patch) => ipcRenderer.invoke(IPC.UPDATE_STOCK, id, patch),
  reorderStocks: (orderedIds) => ipcRenderer.invoke(IPC.REORDER_STOCKS, orderedIds),

  /* 分类 */
  createCategory: (name) => ipcRenderer.invoke(IPC.CREATE_CATEGORY, name),
  renameCategory: (id, name) => ipcRenderer.invoke(IPC.RENAME_CATEGORY, id, name),
  deleteCategory: (id) => ipcRenderer.invoke(IPC.DELETE_CATEGORY, id),
  reorderCategories: (orderedIds) => ipcRenderer.invoke(IPC.REORDER_CATEGORIES, orderedIds),
  setCategoryPin: (id, pinned) => ipcRenderer.invoke(IPC.SET_CATEGORY_PIN, id, pinned),

  /* 设置与备份 */
  updateSettings: (patch) => ipcRenderer.invoke(IPC.UPDATE_SETTINGS, patch),
  exportBackup: () => ipcRenderer.invoke(IPC.EXPORT_BACKUP),
  importBackup: () => ipcRenderer.invoke(IPC.IMPORT_BACKUP),
  openDataFolder: () => ipcRenderer.invoke(IPC.OPEN_DATA_FOLDER),

  /* 动作 */
  refreshNow: () => ipcRenderer.invoke(IPC.REFRESH_NOW),
  setCapsuleVisible: (visible) => ipcRenderer.invoke(IPC.SET_CAPSULE_VISIBLE, visible),
  resizeCapsule: (height) => ipcRenderer.send(IPC.CAPSULE_RESIZE, height),
  startCapsuleDrag: () => ipcRenderer.send(IPC.CAPSULE_DRAG_START),
  endCapsuleDrag: () => ipcRenderer.send(IPC.CAPSULE_DRAG_END),
  showMain: () => ipcRenderer.invoke(IPC.SHOW_MAIN),
  setActiveTab: (tabId) => ipcRenderer.invoke(IPC.SET_ACTIVE_TAB, tabId),
  hideToTray: () => ipcRenderer.invoke(IPC.HIDE_TO_TRAY),

  /* 订阅 */
  onQuotes: (cb) => subscribe(IPC.ON_QUOTES, cb),
  onStateChange: (cb) => subscribe(IPC.ON_STATE, cb),
};

contextBridge.exposeInMainWorld('api', api);
