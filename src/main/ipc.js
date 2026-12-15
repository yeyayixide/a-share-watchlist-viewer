'use strict';

/**
 * IPC 路由。所有写操作走 store.mutate 串行化，完成后广播最新状态。
 *
 * 关键：Electron 结构化克隆**不保留 Map**，主进程内部用 Map 方便查找，
 * 跨 IPC 一律经 toWire() 转普通对象，否则渲染层拿到空对象。
 */

const { dialog, shell, app } = require('electron');
const { dirname } = require('node:path');

const { IPC, SCHEMA_VERSION, CAPSULE_MODES, CAPSULE_FONT_SIZES, CAPSULE_SQUARE_SIZES, MAX_TOPBAR_CODES } = require('../shared/constants.js');
const { normalizeCode } = require('../shared/codes.js');
const { normalizeData, normalizeCapsuleBg } = require('./model.js');
const { computeQuoteStatus } = require('./poller.js');
const { applyAuctionPoints } = require('./auction.js');
const { isTradingTime, isPollingWindow, normalizePollWindow } = require('../shared/constants.js');

const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (error) => ({ ok: false, error: String(error) });

/**
 * 组装渲染层可见的状态快照。
 * @param {{ store: object, poller: object, now?: () => Date }} deps
 */
function buildState({ store, poller, now = () => new Date() }) {
  const data = store.get();
  const pollerState = poller.getState();
  const trading = isTradingTime(now());

  const quotes = {};
  const status = {};
  for (const stock of data.stocks) {
    const q = pollerState.quotes.get(stock.id) ?? null;
    if (q) quotes[stock.id] = q;
    status[stock.id] = computeQuoteStatus(q, pollerState.hasEverSucceeded, trading);
  }

  return {
    data,
    quotes,
    status,
    lastSuccessAt: pollerState.lastSuccessAt,
    consecutiveFailures: pollerState.consecutiveFailures,
    trading,
    // 是否处于自动刷新时段（默认 9:15–11:30 / 13:00–15:30，可配置）；false 时不做任何行情请求
    polling: isPollingWindow(now(), data.settings?.pollWindow),
    serverTime: now().toISOString(),
    dataPath: store.filePath,
    version: app.getVersion(),
  };
}

/**
 * @param {{
 *   ipcMain: object, store: object, poller: object, search: object,
 *   charts: object, windows: object, logger?: object,
 * }} deps
 */
function registerIpc({ ipcMain, store, poller, search, charts, windows, scope, auction, logger }) {
  const warn = (...args) => { try { logger?.warn?.(...args); } catch { /* 静默 */ } };

  /** 统一包装：错误不外抛，返回 { ok:false, error } */
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (_event, ...args) => {
      try {
        return await fn(...args);
      } catch (e) {
        warn(`${channel} 失败: ${e?.message}`);
        return fail(e?.message ?? e);
      }
    });
  };

  const broadcastState = () => {
    try {
      windows.broadcast(IPC.ON_STATE, buildState({ store, poller }));
    } catch (e) {
      warn(`状态广播失败: ${e?.message}`);
    }
  };

  const currentState = () => buildState({ store, poller });

  /* ---------------------------------------------------------------- 读 */

  handle(IPC.GET_STATE, async () => ok(currentState()));

  handle(IPC.SEARCH, async (query, limit) => {
    const results = await search.search(query, limit);
    return ok({ results });
  });

  handle(IPC.GET_CHART, async (id, period) => {
    const normalized = normalizeCode(id);
    if (!normalized) return fail('invalid-code');
    let chart = await charts.get(normalized.id, period);

    // 分时接口不给 9:15–9:25 的竞价点，用轮询时自己采的补上
    if (period === 'minute' && auction) {
      const now = new Date();
      const p2 = (n) => String(n).padStart(2, '0');
      const today = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
      const pre = auction.pointsFor(normalized.id, today);
      if (pre.length > 0) {
        const live = poller.getState().quotes.get(normalized.id) ?? null;
        chart = applyAuctionPoints(chart, pre, today, live?.prevClose ?? null);
      }
    }

    return ok({ chart });
  });

  /* ---------------------------------------------------------------- 自选 */

  handle(IPC.ADD_STOCK, async (input, categoryId) => {
    const normalized = normalizeCode(input);
    if (!normalized) return fail('invalid-code');

    const targetCat = typeof categoryId === 'string' && categoryId !== '' ? categoryId : null;
    const existing = store.get().stocks.find((s) => s.id === normalized.id);

    // 已存在：允许把它再加进别的分类（一只股票可同时在多个分类里），
    // 但同一分类内不重复；从「全部」页添加不改变归属，直接拒绝
    if (existing) {
      if (targetCat === null) return fail('already-exists');
      if (existing.categoryIds.includes(targetCat)) return fail('already-in-category');
      if (!store.get().categories.some((c) => c.id === targetCat)) return fail('no-category');
      let updated = existing;
      await store.mutate((draft) => {
        const stock = draft.stocks.find((s) => s.id === normalized.id);
        if (!stock) throw new Error('not-found');
        if (!stock.categoryIds.includes(targetCat)) stock.categoryIds.push(targetCat);
        updated = { ...stock, categoryIds: [...stock.categoryIds] };
      });
      broadcastState();
      return ok({ existed: true, stock: updated });
    }

    // 加入前必须拿到一次有效行情，避免加入死代码（规格 6.2）
    const fetched = await poller.fetchOnce([normalized.id]);
    const quote = fetched?.get?.(normalized.id);
    if (!quote || quote.price === null) return fail('no-quote');

    // 种进缓存：新行立刻有数据，不必等下一轮轮询
    poller.seedQuote(normalized.id, quote);

    let added = null;
    await store.mutate((draft) => {
      if (draft.stocks.some((s) => s.id === normalized.id)) throw new Error('already-exists');
      const categoryExists = targetCat !== null && draft.categories.some((c) => c.id === targetCat);
      const maxSort = draft.stocks.reduce((m, s) => Math.max(m, s.sort), 0);
      added = {
        id: normalized.id,
        code: normalized.code,
        name: quote.name || normalized.code,
        categoryIds: categoryExists ? [targetCat] : [],
        note: '',
        sort: maxSort + 1,
        addedAt: new Date().toISOString(),
      };
      draft.stocks.push(added);
    });

    broadcastState();
    return ok({ stock: added });
  });

  handle(IPC.REMOVE_STOCK, async (id) => {
    let removed = false;
    await store.mutate((draft) => {
      const before = draft.stocks.length;
      draft.stocks = draft.stocks.filter((s) => s.id !== id);
      removed = draft.stocks.length !== before;
      // 同时从胶囊显示列表与顶栏自选条移除，避免悬空引用
      draft.settings.capsule.codes = draft.settings.capsule.codes.filter((c) => c !== id);
      if (draft.settings.topbar?.codes) {
        draft.settings.topbar.codes = draft.settings.topbar.codes.filter((c) => c !== id);
      }
    });
    broadcastState();
    return removed ? ok() : fail('not-found');
  });

  handle(IPC.UPDATE_STOCK, async (id, patch) => {
    if (!patch || typeof patch !== 'object') return fail('invalid-patch');
    await store.mutate((draft) => {
      const stock = draft.stocks.find((s) => s.id === id);
      if (!stock) throw new Error('not-found');
      if (Object.prototype.hasOwnProperty.call(patch, 'note')) stock.note = patch.note;
      // 多分类：整组覆盖，过滤掉不存在的分类并去重
      if (Object.prototype.hasOwnProperty.call(patch, 'categoryIds')) {
        const ids = Array.isArray(patch.categoryIds) ? patch.categoryIds : [];
        const valid = ids.filter((x) => typeof x === 'string' && draft.categories.some((c) => c.id === x));
        stock.categoryIds = [...new Set(valid)];
      }
      // 兼容旧字段：单值语义（null 表示移出全部分类）
      if (Object.prototype.hasOwnProperty.call(patch, 'categoryId')) {
        const exists = typeof patch.categoryId === 'string' && draft.categories.some((c) => c.id === patch.categoryId);
        stock.categoryIds = exists ? [patch.categoryId] : [];
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'name')) stock.name = patch.name;
    });
    broadcastState();
    return ok();
  });

  handle(IPC.REORDER_STOCKS, async (orderedIds) => {
    if (!Array.isArray(orderedIds)) return fail('invalid-order');
    await store.mutate((draft) => {
      const index = new Map(orderedIds.map((id, i) => [id, i]));
      // 未出现在 orderedIds 的排在其后，保持相对顺序
      const present = draft.stocks.filter((s) => index.has(s.id));
      const rest = draft.stocks.filter((s) => !index.has(s.id));
      present.sort((a, b) => index.get(a.id) - index.get(b.id));
      const merged = [...present, ...rest];
      merged.forEach((s, i) => { s.sort = i + 1; });
      draft.stocks = merged;
    });
    broadcastState();
    return ok();
  });

  /* ---------------------------------------------------------------- 分类 */

  handle(IPC.CREATE_CATEGORY, async (name) => {
    let created = null;
    await store.mutate((draft) => {
      const maxSort = draft.categories.reduce((m, c) => Math.max(m, c.sort), 0);
      created = {
        id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name,
        sort: maxSort + 1,
      };
      draft.categories.push(created);
    });
    if (!created) return fail('invalid-name');
    broadcastState();
    return ok({ category: created });
  });

  handle(IPC.RENAME_CATEGORY, async (id, name) => {
    await store.mutate((draft) => {
      const c = draft.categories.find((x) => x.id === id);
      if (!c) throw new Error('not-found');
      c.name = name;
    });
    broadcastState();
    return ok();
  });

  handle(IPC.DELETE_CATEGORY, async (id) => {
    await store.mutate((draft) => {
      draft.categories = draft.categories.filter((c) => c.id !== id);
      // 从各分类中剔除该分类；股票本身不删（规格 4.2），失去全部分类的股票回到「全部」
      for (const s of draft.stocks) {
        s.categoryIds = (s.categoryIds ?? []).filter((x) => x !== id);
      }
    });
    broadcastState();
    return ok();
  });

  handle(IPC.REORDER_CATEGORIES, async (orderedIds) => {
    if (!Array.isArray(orderedIds)) return fail('invalid-order');
    await store.mutate((draft) => {
      const index = new Map(orderedIds.map((id, i) => [id, i]));
      draft.categories.sort((a, b) => {
        const ai = index.has(a.id) ? index.get(a.id) : Number.MAX_SAFE_INTEGER;
        const bi = index.has(b.id) ? index.get(b.id) : Number.MAX_SAFE_INTEGER;
        return ai - bi;
      });
      draft.categories.forEach((c, i) => { c.sort = i + 1; });
    });
    broadcastState();
    return ok();
  });

  // 置顶 / 取消置顶：置顶分类排在所有未置顶分类之前，组内顺序保持
  handle(IPC.SET_CATEGORY_PIN, async (id, pinned) => {
    let found = false;
    await store.mutate((draft) => {
      const c = draft.categories.find((x) => x.id === id);
      if (!c) throw new Error('not-found');
      c.pinned = pinned === true;
      found = true;
    });
    broadcastState();
    return found ? ok() : fail('not-found');
  });

  /* ---------------------------------------------------------------- 设置 */

  handle(IPC.UPDATE_SETTINGS, async (patch) => {
    if (!patch || typeof patch !== 'object') return fail('invalid-patch');
    await store.mutate((draft) => {
      if (Object.prototype.hasOwnProperty.call(patch, 'pollMs')) draft.settings.pollMs = patch.pollMs;
      if (Object.prototype.hasOwnProperty.call(patch, 'colorMode')) draft.settings.colorMode = patch.colorMode;
      if (Object.prototype.hasOwnProperty.call(patch, 'pollWindow')) {
        draft.settings.pollWindow = normalizePollWindow(patch.pollWindow);
      }
      if (patch.capsule && typeof patch.capsule === 'object') {
        if (Object.prototype.hasOwnProperty.call(patch.capsule, 'enabled')) {
          draft.settings.capsule.enabled = patch.capsule.enabled !== false;
        }
        if (CAPSULE_MODES.includes(patch.capsule.mode)) {
          draft.settings.capsule.mode = patch.capsule.mode;
        }
        if (typeof patch.capsule.bg === 'string') {
          draft.settings.capsule.bg = normalizeCapsuleBg(patch.capsule.bg);
        }
        if (CAPSULE_FONT_SIZES.includes(patch.capsule.fontSize)) {
          draft.settings.capsule.fontSize = patch.capsule.fontSize;
        }
        if (CAPSULE_SQUARE_SIZES.includes(patch.capsule.squareSize)) {
          draft.settings.capsule.squareSize = patch.capsule.squareSize;
        }
        if (Array.isArray(patch.capsule.codes)) {
          draft.settings.capsule.codes = patch.capsule.codes;
        }
      }
      if (patch.topbar && typeof patch.topbar === 'object' && Array.isArray(patch.topbar.codes)) {
        draft.settings.topbar = {
          codes: patch.topbar.codes
            .filter((x) => typeof x === 'string' && draft.stocks.some((s) => s.id === x))
            .slice(0, MAX_TOPBAR_CODES),
        };
      }
    });

    // 可见性变化驱动轮询节奏
    const settings = store.get().settings;
    poller.setPollMs?.(settings.pollMs);
    // 时段改动立即重排：否则要等当前这一轮跑完才生效
    if (Object.prototype.hasOwnProperty.call(patch, 'pollWindow')) {
      poller.setWindow?.(settings.pollWindow);
    }

    // 胶囊 / 顶栏自选条的标的变了要立刻取数，否则新加的那只要等下一轮
    if ((patch.capsule && Array.isArray(patch.capsule.codes))
      || (patch.topbar && Array.isArray(patch.topbar.codes))) {
      poller.refreshNow({ force: true }).catch(() => {});
    }

    // 胶囊开关即时生效
    if (settings.capsule.enabled) windows.showCapsule();
    else windows.hideCapsule();

    broadcastState();
    return ok();
  });

  /* ---------------------------------------------------------------- 备份 */

  handle(IPC.EXPORT_BACKUP, async () => {
    const win = windows.getMain();
    const stamp = new Date().toISOString().slice(0, 10);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出备份',
      defaultPath: `a-share-watch-backup-${stamp}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePath) return fail('cancelled');

    const payload = {
      ...store.get(),
      exportedAt: new Date().toISOString(),
      appVersion: app.getVersion(),
    };
    const { writeFile } = require('node:fs/promises');
    await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
    return ok({ path: filePath });
  });

  handle(IPC.IMPORT_BACKUP, async () => {
    const win = windows.getMain();
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '导入备份',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (canceled || !filePaths?.[0]) return fail('cancelled');

    const { readFile } = require('node:fs/promises');
    const text = await readFile(filePaths[0], 'utf8');

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return fail('invalid-json');
    }

    // 导入前显式确认，覆盖式（规格 6.4）
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['取消', '确认覆盖'],
      defaultId: 0,
      cancelId: 0,
      title: '确认导入',
      message: '导入将覆盖当前全部自选、分类与备注。',
      detail: '此操作不可撤销。建议先导出当前数据作为备份。',
    });
    if (response !== 1) return fail('cancelled');

    await store.replace(parsed); // schemaVersion 过高会抛错，被 handle 捕获
    broadcastState();
    return ok();
  });

  /* ---------------------------------------------------------------- 其它 */

  handle(IPC.OPEN_DATA_FOLDER, async () => {
    shell.showItemInFolder(store.filePath);
    return ok();
  });

  handle(IPC.REFRESH_NOW, async () => {
    await poller.refreshNow({ force: true });
    broadcastState();
    return ok(currentState());
  });

  handle(IPC.SET_CAPSULE_VISIBLE, async (visible) => {
    if (visible) windows.showCapsule();
    else windows.hideCapsule();
    broadcastState();
    return ok();
  });

  // 胶囊按内容高度自适窗口（高频、无返回，用 on 而非 handle）
  ipcMain.on(IPC.CAPSULE_RESIZE, (_event, height) => {
    try { windows.resizeCapsule(height); } catch (e) { warn(`胶囊调整尺寸失败: ${e?.message}`); }
  });

  // 按住即拖：drag 区域会吞掉指针事件，改为主进程跟随光标移动窗口
  ipcMain.on(IPC.CAPSULE_DRAG_START, () => {
    try { windows.startCapsuleDrag(); } catch (e) { warn(`胶囊拖动开始失败: ${e?.message}`); }
  });

  ipcMain.on(IPC.CAPSULE_DRAG_END, () => {
    try { windows.stopCapsuleDrag(); } catch (e) { warn(`胶囊拖动结束失败: ${e?.message}`); }
  });

  handle(IPC.SHOW_MAIN, async () => {
    windows.showMain();
    return ok();
  });

  /**
   * 切换自选页面：轮询只覆盖当前页面 + 胶囊里的标的，
   * 切换时立刻拉一次，别的页面切过来就有数。
   */
  handle(IPC.SET_ACTIVE_TAB, async (tabId) => {
    if (scope) scope.tab = typeof tabId === 'string' && tabId !== '' ? tabId : 'all';
    await poller.refreshNow({ force: true });
    broadcastState();
    return ok();
  });

  handle(IPC.HIDE_TO_TRAY, async () => {
    windows.hideMain();
    return ok();
  });

  return { buildState, currentState, broadcastState };
}

module.exports = { registerIpc, buildState };
