/**
 * 渲染层状态管理与视图路由。
 *
 * 行情推送时只更新受影响的单元格（按 id 定位），不整表重建——
 * 否则拖拽与输入框焦点会被打断。
 */

import { renderBoard, updateBoardQuotes, applyColorMode } from './views/board.js';
import { renderDetail, updateDetailQuotes, repaintChart } from './views/detail.js';
import { renderSettings } from './views/settings.js';

const state = {
  data: null,
  quotes: {},
  status: {},
  lastSuccessAt: null,
  consecutiveFailures: 0,
  trading: false,
  polling: true,
  serverTime: null,
  dataPath: '',
  version: '',
  view: 'board',
  activeTab: 'all',
  activeStockId: null,
  detailPeriod: 'minute',
  detailMA: { ma5: true, ma10: true, ma20: true, ma60: true },
};

const root = document.getElementById('app');
const toastHost = document.getElementById('toast-host');

export function toast(message, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'error' ? ' is-error' : '');
  el.textContent = message;
  toastHost.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

/** 统一的动作集合，供各视图调用 */
const actions = {
  setView(view, stockId = null) {
    state.view = view;
    state.activeStockId = stockId;
    render();
  },
  /** 视图内部状态变化（如点表头排序）后重绘 */
  redraw() { render(); },
  setActiveTab(tabId) {
    state.activeTab = tabId;
    // 换页时让主进程把轮询范围切到这一页，并立刻拉一次
    window.api.setActiveTab?.(tabId);
    render();
  },
  async refreshNow() {
    const res = await window.api.refreshNow();
    if (res?.ok) applyState(res);
    else toast(res?.error ?? '刷新失败', 'error');
  },
  async addStock(code, categoryId) {
    const res = await window.api.addStock(code, categoryId);
    const cat = (state.data?.categories ?? []).find((c) => c.id === categoryId);
    if (res?.ok) {
      if (res.existed) toast(cat ? `已加入分类 · ${cat.name}` : '已加入');
      else toast(cat ? `已加入自选 · ${cat.name}` : '已加入自选 · 全部');
    } else if (res.error === 'no-quote') toast('无法获取行情，未加入', 'error');
    else if (res.error === 'already-in-category') toast(cat ? `已在「${cat.name}」里` : '已在该分类里', 'error');
    else if (res.error === 'already-exists') toast('已在自选中，请到对应分类查看', 'error');
    else toast(res.error ?? '加入失败', 'error');
    return res;
  },
  async removeStock(id) {
    const res = await window.api.removeStock(id);
    if (!res?.ok) toast(res?.error ?? '删除失败', 'error');
    return res;
  },
  async updateStock(id, patch) {
    const res = await window.api.updateStock(id, patch);
    if (!res?.ok) toast(res?.error ?? '保存失败', 'error');
    return res;
  },
  async reorderStocks(orderedIds) {
    const res = await window.api.reorderStocks(orderedIds);
    if (!res?.ok) toast(res?.error ?? '排序失败', 'error');
    return res;
  },
  async createCategory(name) {
    const res = await window.api.createCategory(name);
    if (!res?.ok) toast(res?.error ?? '新建失败', 'error');
    return res;
  },
  async renameCategory(id, name) {
    const res = await window.api.renameCategory(id, name);
    if (!res?.ok) toast(res?.error ?? '重命名失败', 'error');
    return res;
  },
  async deleteCategory(id) {
    const res = await window.api.deleteCategory(id);
    if (!res?.ok) toast(res?.error ?? '删除失败', 'error');
    return res;
  },
  async reorderCategories(orderedIds) {
    const res = await window.api.reorderCategories(orderedIds);
    if (!res?.ok) toast(res?.error ?? '排序失败', 'error');
    return res;
  },
  async setCategoryPin(id, pinned) {
    const res = await window.api.setCategoryPin(id, pinned);
    if (!res?.ok) toast(res?.error ?? '置顶失败', 'error');
    return res;
  },
  async searchSymbols(query) {
    const res = await window.api.searchSymbols(query);
    return res?.ok ? res.results : [];
  },
  async getChart(id, period) {
    const res = await window.api.getChart(id, period);
    if (!res?.ok) throw new Error(res?.error ?? '图表加载失败');
    return res.chart;
  },
  async updateSettings(patch) {
    const res = await window.api.updateSettings(patch);
    if (!res?.ok) toast(res?.error ?? '设置保存失败', 'error');
    return res;
  },
  async exportBackup() {
    const res = await window.api.exportBackup();
    if (res?.ok) toast('备份已导出');
    else if (res?.error !== 'cancelled') toast(res?.error ?? '导出失败', 'error');
  },
  async importBackup() {
    const res = await window.api.importBackup();
    if (res?.ok) toast('导入完成');
    else if (res?.error !== 'cancelled') toast(res?.error ?? '导入失败', 'error');
  },
  openDataFolder() { window.api.openDataFolder(); },
  setCapsuleVisible(v) { window.api.setCapsuleVisible(v); },
  setDetailPeriod(p) { state.detailPeriod = p; render(); },
  toggleMA(key) { state.detailMA[key] = !state.detailMA[key]; render(); },
};

// 结构性变更成功后主动拉一次状态并重绘：不依赖轮询广播的时机，
// 否则删除/排序/分类改动要等下一轮推送才可见（休市时可能等 60s）。
for (const key of ['addStock', 'removeStock', 'reorderStocks', 'createCategory', 'renameCategory', 'deleteCategory', 'reorderCategories', 'setCategoryPin']) {
  const mutate = actions[key];
  actions[key] = async (...args) => {
    const res = await mutate.apply(actions, args);
    if (res?.ok) {
      try {
        const s = await window.api.getState();
        if (s?.ok) { applyState(s); render(); }
      } catch { /* 同步失败就等广播兜底 */ }
    }
    return res;
  };
}

function applyState(payload) {
  if (!payload) return;
  state.data = payload.data;
  state.quotes = payload.quotes ?? {};
  state.status = payload.status ?? {};
  state.lastSuccessAt = payload.lastSuccessAt ?? null;
  state.consecutiveFailures = payload.consecutiveFailures ?? 0;
  state.trading = Boolean(payload.trading);
  // 兼容旧主进程：字段缺失时按「在刷新时段」处理
  state.polling = payload.polling !== false;
  state.serverTime = payload.serverTime ?? null;
  state.dataPath = payload.dataPath ?? state.dataPath;
  state.version = payload.version ?? state.version;

  document.documentElement.dataset.colorMode = state.data?.settings?.colorMode ?? 'red-up';
  applyColorMode();
}

/** 结构签名：股票 id/顺序/分类/备注 + 分类列表（id、名称、顺序）。变化时必须整表重建，不能只刷行情单元格 */
function structureSignature(s) {
  const stocks = s.data?.stocks ?? [];
  const cats = s.data?.categories ?? [];
  const pins = (state.data?.settings?.topbar?.codes ?? []).join(',');
  return `${stocks.map((x) => `${x.id}:${x.sort}:${(x.categoryIds ?? []).join('+')}:${x.note ?? ''}`).join('|')}#${cats.map((c) => `${c.id}:${c.name}:${c.sort}:${c.pinned ? 1 : 0}`).join(',')}#${pins}`;
}

let lastSig = '';

function render() {
  if (!state.data) return;

  if (state.view === 'detail' && state.activeStockId) {
    renderDetail(root, state, actions);
  } else if (state.view === 'settings') {
    renderSettings(root, state, actions);
  } else {
    renderBoard(root, state, actions);
  }

  lastSig = structureSignature(state);
}

/** 行情更新：只改单元格，不重建表格；结构变了才整表重建 */
function onQuotePush(payload) {
  if (!payload) return;
  const prevView = state.view;
  const prevTab = state.activeTab;
  applyState(payload);

  // 增删股票、改分类、排序、切视图/切页 —— 表格结构变了，增量更新盖不住
  const sig = structureSignature(state);
  const structural = sig !== lastSig || prevView !== state.view || prevTab !== state.activeTab;

  if (structural) {
    render();
  } else if (state.view === 'detail' && state.activeStockId) {
    updateDetailQuotes(root, state, actions);
  } else {
    updateBoardQuotes(root, state, actions);
  }
}

async function boot() {
  // 主进程未就绪时重试，避免白屏
  for (let i = 0; i < 20; i++) {
    try {
      const res = await window.api.getState();
      if (res?.ok) {
        applyState(res);
        break;
      }
    } catch { /* 主进程尚未注册 IPC */ }
    await new Promise((r) => setTimeout(r, 150));
  }

  if (!state.data) {
    root.innerHTML = '<div class="empty">无法连接主进程，请重启程序。</div>';
    return;
  }

  window.api.onStateChange(onQuotePush);

  // 窗口在后台时浏览器会暂停 rAF，图表可能停在「加载中…」不画；
  // 回到前台补画一次（数据走缓存，不重新请求）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (state.view === 'detail' && state.activeStockId) repaintChart(state);
  });

  render();
}

boot();
