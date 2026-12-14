'use strict';

/**
 * 轮询调度与退避。
 *
 * 间隔合并规则（规格 5.4）：可见性倍数与失败退避倍数相乘，再钳到 60 秒。
 * 自动刷新只在 9:15–11:30、13:00–15:30 内进行，其余时段完全停发请求，
 * 到下一个时段起点由边界唤醒自动恢复。
 * 用 setTimeout 递归调度而非 setInterval：每次调度前重算间隔，参数变化即时生效。
 * 轮内快照缓存：距上次成功不足当前间隔则复用，不重复请求。
 */

const {
  isPollingWindow,
  msUntilPollingWindow,
  BACKOFF_CAP_MS,
  DEFAULT_POLL_MS,
} = require('../shared/constants.js');

/**
 * 计算下一次轮询间隔。
 * @param {{ pollMs: number, inWindow?: boolean, mainVisible: boolean, capsuleVisible: boolean, failures: number }} p
 * @returns {number|null} null 表示暂停
 */
function computeInterval({ pollMs, inWindow = true, mainVisible, capsuleVisible, failures }) {
  if (!mainVisible && !capsuleVisible) return null;

  // 非自动刷新时段：一个请求都不发（含午休、收盘后、周末）
  if (!inWindow) return null;

  const base = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : DEFAULT_POLL_MS;

  // 可见性：主窗隐藏但胶囊可见时放慢一倍
  let multiplier = 1;
  if (!mainVisible && capsuleVisible) multiplier = Math.max(multiplier, 2);

  // 失败退避：2 次 ×2，3 次及以上 ×4
  const f = Number.isFinite(failures) ? failures : 0;
  if (f >= 3) multiplier *= 4;
  else if (f === 2) multiplier *= 2;

  return Math.min(base * multiplier, BACKOFF_CAP_MS);
}

/**
 * 判定单只股票的行情状态（规格 5.6）。
 * 拿不到数据时无从判断休市，只能标 missing / stale。
 * @param {object|null} quote
 * @param {boolean} hasEverSucceeded
 * @param {boolean} trading
 * @returns {'live'|'closed'|'stale'|'missing'}
 */
function computeQuoteStatus(quote, hasEverSucceeded, trading) {
  if (quote == null) return hasEverSucceeded ? 'stale' : 'missing';
  return trading ? 'live' : 'closed';
}

/**
 * @param {{
 *   fetchQuotes: (ids: string[]) => Promise<Map<string, object>>,
 *   getIds: () => string[],
 *   onQuotes: (quotes: Map<string, object>) => void,
 *   now?: () => Date,
 *   nowMs?: () => number,
 *   logger?: object,
 * }} opts
 */
function createPoller({ fetchQuotes, getIds, onQuotes, now = () => new Date(), nowMs = () => Date.now(), logger } = {}) {
  let quotes = new Map();
  let lastSuccessAt = null;
  let lastSuccessMs = 0;
  let consecutiveFailures = 0;
  let hasEverSucceeded = false;

  let mainVisible = true;
  let capsuleVisible = false;

  let timer = null;
  let running = false;
  let inFlight = null;

  const warn = (...args) => { try { logger?.warn?.(...args); } catch { /* 静默 */ } };

  function currentInterval() {
    const data = {
      pollMs: optsPollMs(),
      inWindow: isPollingWindow(now(), optsWindow()),
      mainVisible,
      capsuleVisible,
      failures: consecutiveFailures,
    };
    return computeInterval(data);
  }

  let pollMsProvider = () => DEFAULT_POLL_MS;
  const optsPollMs = () => pollMsProvider();

  // 自动刷新时段（设置页可改）；未注入时用默认 9:15–11:30 / 13:00–15:30
  let windowProvider = () => undefined;
  const optsWindow = () => windowProvider();

  async function doRefresh({ force = false } = {}) {
    const ids = typeof getIds === 'function' ? getIds() : [];
    if (!Array.isArray(ids) || ids.length === 0) return quotes;

    // 轮内缓存：距上次成功不足当前间隔则复用。force 用于手动刷新与前台恢复
    const interval = currentInterval();
    const ttl = interval ?? DEFAULT_POLL_MS;
    if (!force && hasEverSucceeded && nowMs() - lastSuccessMs < ttl) {
      return quotes;
    }

    try {
      const fresh = await fetchQuotes(ids);
      if (!(fresh instanceof Map)) throw new Error('fetchQuotes 必须返回 Map');

      // 合并：新数据覆盖，未取到的保留旧值（供上层标 stale）
      for (const [id, q] of fresh) quotes.set(id, q);

      consecutiveFailures = 0;
      hasEverSucceeded = true;
      lastSuccessMs = nowMs();
      lastSuccessAt = now().toISOString();

      // 只有真正拿到数据才广播，失败不广播空结果
      if (fresh.size > 0) {
        try { onQuotes(quotes); } catch (e) { warn(`onQuotes 回调抛错: ${e?.message}`); }
      }
      return quotes;
    } catch (e) {
      consecutiveFailures++;
      warn(`行情刷新失败（连续 ${consecutiveFailures} 次）: ${e?.message}`);
      return quotes; // 不广播
    }
  }

  /**
   * 安排一次「时段起点唤醒」。分段最长 1 小时，避免跨周末/长假时定时器过久。
   * 醒来看是否已进入刷新时段：进了就正常排轮询，没进继续等。
   */
  function armWindowWake() {
    const wait = msUntilPollingWindow(now(), optsWindow());
    const delay = wait > 0 ? Math.min(wait, 60 * 60 * 1000) : 60 * 60 * 1000;
    timer = setTimeout(() => {
      timer = null;
      if (!running) return;
      if (isPollingWindow(now(), optsWindow())) schedule();
      else armWindowWake();
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function schedule(delay) {
    if (!running) return;
    const interval = delay === undefined ? currentInterval() : delay;
    if (interval === null) {
      timer = null;
      // 两种 null：①两个窗口都隐藏 → 等 setVisible 唤醒；②非刷新时段 → 排边界唤醒
      if (mainVisible || capsuleVisible) armWindowWake();
      return;
    }
    timer = setTimeout(async () => {
      timer = null;
      // 定时轮次已经由 interval 节流，必须真拉一次；
      // 走 TTL 判断会因为抖动把这一轮吞掉，实际间隔变成 2~3 个 interval
      const startedAt = nowMs();
      await refreshNow({ force: true });
      // 扣掉本轮请求耗时，否则实际周期 = interval + 网络耗时，设 1 秒会跑成 1.4 秒。
      // 剩余 <= 0（含首轮的 0ms 启动）交回 currentInterval()，避免立即重跑成死循环
      const remain = interval - (nowMs() - startedAt);
      schedule(remain > 0 ? remain : undefined);
    }, interval);
    if (typeof timer.unref === 'function') timer.unref();
  }

  async function refreshNow(opts) {
    if (inFlight) return inFlight;
    inFlight = doRefresh(opts).finally(() => { inFlight = null; });
    return inFlight;
  }

  return {
    start() {
      running = true;
      // 首轮立即取一次（0ms），否则要等满一个间隔，启动首屏会一直是 `--`
      schedule(0);
    },
    stop() {
      running = false;
      if (timer) { clearTimeout(timer); timer = null; }
    },
    refreshNow,
    setVisible(main, capsule) {
      mainVisible = Boolean(main);
      capsuleVisible = Boolean(capsule);
      if (!running) return;
      // 可见性变化立即重排：暂停中恢复需要唤醒
      if (timer) { clearTimeout(timer); timer = null; }
      schedule();
    },
    setPollMs(ms) {
      if (Number.isFinite(ms) && ms > 0) pollMsProvider = () => ms;
    },
    /**
     * 更新自动刷新时段。改动后立即重排，避免要等当前这一轮跑完才生效。
     * @param {object} win settings.pollWindow
     */
    setWindow(win) {
      windowProvider = () => win;
      if (!running) return;
      if (timer) { clearTimeout(timer); timer = null; }
      schedule();
    },
    /**
     * 一次性取指定 id 的行情，不广播、不改缓存、不影响失败计数。
     * 供「加入自选前校验行情」使用（规格 6.2）。
     * @param {string[]} ids
     * @returns {Promise<Map<string, object>>}
     */
    async fetchOnce(ids) {
      if (!Array.isArray(ids) || ids.length === 0) return new Map();
      try {
        return await fetchQuotes(ids);
      } catch (e) {
        warn(`fetchOnce 失败: ${e?.message}`);
        return new Map();
      }
    },
    /**
     * 把已取得的行情直接种进缓存，让新加的股票立刻有数据，
     * 不必等下一轮轮询（否则用户会看到最长一个间隔的 `--`）。
     * @param {string} id
     * @param {object} quote
     */
    seedQuote(id, quote) {
      if (typeof id !== 'string' || id === '') return;
      if (!quote || typeof quote !== 'object') return;
      quotes.set(id, quote);
      if (!hasEverSucceeded) {
        hasEverSucceeded = true;
        lastSuccessMs = nowMs();
        lastSuccessAt = now().toISOString();
      }
    },
    getState() {
      return { quotes, lastSuccessAt, consecutiveFailures, hasEverSucceeded };
    },
  };
}

module.exports = { createPoller, computeInterval, computeQuoteStatus };
