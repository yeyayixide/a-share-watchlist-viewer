'use strict';

/**
 * 轮询范围：当前自选页面里的股票 + 悬浮窗显示的股票 + 顶栏自选条的股票。
 *
 * 用户要求「只刷当前页面」，切页时由 IPC 更新 tab 并立刻拉一次。
 * 悬浮窗与顶栏自选条的标的可能在别的分类下，必须并进来，否则它们显示的是旧价。
 *
 * 「全部」页 = 未分类的股票（不属于任何分类），不是字面上的全部。
 *
 * @param {{ stocks: object[], settings: { capsule?: { codes?: string[] }, topbar?: { codes?: string[] } } }} data
 * @param {string} tabId 'all' | 分类 id
 * @returns {string[]} 去重后的股票 id
 */
function computePollIds(data, tabId) {
  const stocks = data?.stocks ?? [];
  const idsOf = (s) => (Array.isArray(s.categoryIds) ? s.categoryIds : []);

  let tabStocks = stocks;
  if (tabId && tabId !== 'all') tabStocks = stocks.filter((s) => idsOf(s).includes(tabId));
  else tabStocks = stocks.filter((s) => idsOf(s).length === 0); // 「全部」= 未分类

  const codes = data?.settings?.capsule?.codes ?? [];
  const capsuleStocks = codes.length > 0
    ? stocks.filter((s) => codes.includes(s.id))
    : [...stocks].sort((a, b) => a.sort - b.sort).slice(0, 1);

  const topbarCodes = data?.settings?.topbar?.codes ?? [];
  const topbarStocks = topbarCodes.length > 0 ? stocks.filter((s) => topbarCodes.includes(s.id)) : [];

  const ids = new Set();
  for (const s of tabStocks) ids.add(s.id);
  for (const s of capsuleStocks) ids.add(s.id);
  for (const s of topbarStocks) ids.add(s.id);
  return [...ids];
}

module.exports = { computePollIds };
