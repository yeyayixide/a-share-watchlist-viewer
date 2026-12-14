'use strict';

/**
 * 本地 JSON 持久化：原子写（tmp + rename）、损坏隔离、写队列串行化。
 *
 * - 写盘先写同目录 tmp 文件再 rename，避免半截文件。
 * - 解析失败把原文件重命名为 `.corrupt-<时间戳>` 保留现场，再以空态继续。
 * - 所有变更经一条 Promise 链串行，并发 mutate 不会互相覆盖。
 * - mutate 在深拷贝的 draft 上执行，fn 抛错则内存与磁盘都不变。
 */

const { mkdir, readFile, rename, writeFile, unlink, copyFile } = require('node:fs/promises');
const { dirname } = require('node:path');

const { normalizeData, defaultData } = require('./model.js');

/**
 * @param {{ filePath: string, logger?: { warn?: Function, info?: Function } }} opts
 */
function createStore({ filePath, logger } = {}) {
  if (!filePath) throw new Error('createStore 需要 filePath');

  let current = defaultData();
  let loaded = false;
  let queue = Promise.resolve();

  const warn = (...args) => { try { logger?.warn?.(...args); } catch { /* 静默 */ } };

  async function writeAtomic(data) {
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
      // 覆盖前留一份上一版，误删/误写时可直接回滚
      try { await copyFile(filePath, `${filePath}.bak`); } catch { /* 首次运行没有旧文件 */ }
      await rename(tmp, filePath);
    } catch (e) {
      // 写失败时清掉 tmp，避免残留
      try { await unlink(tmp); } catch { /* 可能已不存在 */ }
      throw e;
    }
  }

  async function doLoad() {
    let text;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (e) {
      if (e?.code === 'ENOENT') {
        current = defaultData();
        loaded = true;
        return current;
      }
      throw e;
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      // 损坏：隔离现场后以空态继续，绝不静默覆盖用户数据
      const quarantine = `${filePath}.corrupt-${Date.now()}`;
      try {
        await rename(filePath, quarantine);
        warn(`数据文件损坏，已隔离到 ${quarantine}`);
      } catch (renameErr) {
        warn(`数据文件损坏且无法隔离: ${renameErr?.message}`);
      }
      current = defaultData();
      loaded = true;
      return current;
    }

    // schemaVersion 过高会抛错，交由调用方决定如何提示用户
    const { data, dropped } = normalizeData(parsed);
    if (dropped > 0) warn(`加载时丢弃了 ${dropped} 条非法记录`);
    current = data;
    loaded = true;
    return current;
  }

  /** 串行执行一个任务；无论成败都不阻断后续任务 */
  function enqueue(task) {
    const run = queue.then(task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return {
    get filePath() { return filePath; },

    async load() {
      return enqueue(doLoad);
    },

    get() {
      return loaded ? current : defaultData();
    },

    /**
     * 在 draft 上执行变更并落盘。返回写入后的完整数据。
     * @param {(draft: object) => void} fn
     */
    async mutate(fn) {
      return enqueue(async () => {
        const draft = JSON.parse(JSON.stringify(current));
        fn(draft); // 抛错则整个任务失败，current 与磁盘均不变

        const { data } = normalizeData(draft);
        await writeAtomic(data);
        current = data;
        loaded = true;
        return current;
      });
    },

    /**
     * 整份替换（导入备份用）。schemaVersion 过高会抛错且不改动任何状态。
     * @param {unknown} raw
     */
    async replace(raw) {
      return enqueue(async () => {
        const { data } = normalizeData(raw); // 可能抛 schemaVersion 错误
        await writeAtomic(data);
        current = data;
        loaded = true;
        return current;
      });
    },

    async close() {
      await queue.catch(() => undefined);
    },
  };
}

module.exports = { createStore };
