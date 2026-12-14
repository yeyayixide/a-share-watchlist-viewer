'use strict';

/**
 * 轮询范围：当前自选页面里的股票 + 悬浮窗显示的股票。
 *
 * 用户要求「只刷当前页面」，切页时由 IPC 更新 tab 并立刻拉一次。
 * 悬浮窗的标的可能在别的分类下，必须并进来，否则它显示的是旧价。
 *
 * @param {{ stocks: object[], settings: { capsule?: { codes?: string[] } } }} data
 * @param {string} tabId 'all' | '__uncategorized__' | 分类 id
 * @returns {string[]} 去重后的股票 id
 */
function computePollIds(data, tabId) {
  const stocks = data?.stocks ?? [];

  let tabStocks = stocks;
  if (tabId === '__uncategorized__') tabStocks = stocks.filter((s) => s.categoryId === null);
  else if (tabId && tabId !== 'all') tabStocks = stocks.filter((s) => s.categoryId === tabId);

  const codes = data?.settings?.capsule?.codes ?? [];
  const capsuleStocks = codes.length > 0
    ? stocks.filter((s) => codes.includes(s.id))
    : [...stocks].sort((a, b) => a.sort - b.sort).slice(0, 1);

  const ids = new Set();
  for (const s of tabStocks) ids.add(s.id);
  for (const s of capsuleStocks) ids.add(s.id);
  return [...ids];
}

module.exports = { computePollIds };
