'use strict';

/**
 * 快照行情取数与解析。
 *
 * 主源：腾讯 qt.gtimg.cn 批量（GBK 编码）
 * 备源：东财 push2/stock/get 单只（批量 ulist.np 实测持续被重置，见台账 Task 4 裁决）
 *
 * 解析原则：字段缺失或非数字一律为 null，绝不用 0 或旧值填充。
 */

const { normalizeCode } = require('../shared/codes.js');
const { BATCH_SIZE } = require('../shared/constants.js');

const TENCENT_URL = 'https://qt.gtimg.cn/q=';
const EASTMONEY_URL = 'https://push2.eastmoney.com/api/qt/stock/get';

/** 东财 secid 前缀：1=沪，0=深/北 */
const secidOf = (id) => {
  const market = id.slice(0, 2);
  return (market === 'sh' ? '1.' : '0.') + id.slice(2);
};

/**
 * 数值解析：空串、'-'、非数字一律 null；真实的 '0' 保留为 0。
 * @param {unknown} raw
 * @returns {number|null}
 */
function toNum(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (t === '' || t === '-') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * GBK 解码。Node 内置 ICU 支持 gbk；不可用时回落 utf8 并让调用方用标的池兜底名称。
 * @param {Buffer|Uint8Array} buf
 * @returns {string}
 */
function decodeGbk(buf) {
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return Buffer.from(buf).toString('utf8');
  }
}

/** 成交量单位：科创板返回的已是股，其他板块是手 */
function volumeToShares(code, volume) {
  if (volume === null) return null;
  return code.startsWith('68') ? volume : volume * 100;
}

/** 腾讯时间戳 YYYYMMDDHHMMSS → ISO(+08:00) */
function parseTencentTime(raw) {
  if (typeof raw !== 'string' || !/^\d{14}$/.test(raw)) return null;
  const y = raw.slice(0, 4);
  const mo = raw.slice(4, 6);
  const d = raw.slice(6, 8);
  const h = raw.slice(8, 10);
  const mi = raw.slice(10, 12);
  const s = raw.slice(12, 14);
  return `${y}-${mo}-${d}T${h}:${mi}:${s}+08:00`;
}

/**
 * 解析腾讯批量快照。
 * @param {string} text GBK 解码后的文本
 * @returns {Map<string, object>}
 */
function parseTencentSnapshot(text) {
  const out = new Map();
  if (typeof text !== 'string' || text.trim() === '') return out;

  const re = /v_([a-z]{2}\d{6})="([^"]*)";?/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const id = match[1];
    const body = match[2];
    if (!body) continue; // 空响应体：该股不出现，交由上层按 missing/stale 处理

    const normalized = normalizeCode(id);
    if (!normalized) continue; // 非法号段（B 股等）一律忽略

    const f = body.split('~');
    if (f.length < 35) continue; // 字段太少，视为无效行

    const volumeRaw = toNum(f[6]);
    const amountWan = toNum(f[37]);

    out.set(id, {
      id,
      code: normalized.code,
      name: typeof f[1] === 'string' && f[1].trim() !== '' ? f[1].trim() : normalized.code,
      price: toNum(f[3]),
      prevClose: toNum(f[4]),
      open: toNum(f[5]),
      high: toNum(f[33]),
      low: toNum(f[34]),
      change: toNum(f[31]),
      changePct: toNum(f[32]),
      volume: volumeToShares(normalized.code, volumeRaw),
      amount: amountWan === null ? null : amountWan * 10000,
      quoteTime: parseTencentTime(f[30]),
      source: 'tencent',
    });
  }
  return out;
}

/**
 * 解析东财单只响应。价格类字段是放大 10^f59 的整数，需还原。
 * @param {unknown} json
 * @param {string} id
 * @returns {object|null}
 */
function parseEastmoneyStock(json, id) {
  const normalized = normalizeCode(id);
  if (!normalized) return null;
  const d = json && typeof json === 'object' ? json.data : null;
  if (!d || typeof d !== 'object') return null;

  const digits = Number.isInteger(d.f59) ? d.f59 : 2;
  const scale = Math.pow(10, digits);
  const scaled = (v) => {
    const n = toNum(v);
    return n === null ? null : n / scale;
  };

  return {
    id,
    code: normalized.code,
    name: typeof d.f58 === 'string' && d.f58.trim() !== '' ? d.f58.trim() : normalized.code,
    price: scaled(d.f43),
    prevClose: scaled(d.f60),
    open: scaled(d.f46),
    high: scaled(d.f44),
    low: scaled(d.f45),
    change: scaled(d.f169),
    changePct: scaled(d.f170),
    volume: toNum(d.f47),
    amount: toNum(d.f48),
    quoteTime: null, // 东财该组字段不含行情时间
    source: 'eastmoney',
  };
}

/** 默认取数：返回 Buffer，交由调用方解码 */
async function defaultFetchBuf(url, timeoutMs = 10000) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

/** 限并发执行 */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 取一批快照。主源整批失败才切备源；备源逐只请求，单只失败只丢该只。
 * @param {string[]} ids
 * @param {{ fetchBuf?: Function, logger?: object }} deps
 * @returns {Promise<Map<string, object>>}
 */
async function fetchSnapshots(ids, deps = {}) {
  const out = new Map();
  if (!Array.isArray(ids) || ids.length === 0) return out;

  const fetchBuf = deps.fetchBuf ?? defaultFetchBuf;
  const logger = deps.logger;

  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);

    let primaryOk = false;
    try {
      const buf = await fetchBuf(TENCENT_URL + batch.join(','));
      const parsed = parseTencentSnapshot(decodeGbk(buf));
      for (const [id, q] of parsed) out.set(id, q);
      primaryOk = parsed.size > 0;
    } catch (e) {
      try { logger?.warn?.(`腾讯快照失败，切东财备源: ${e?.message}`); } catch { /* 静默 */ }
    }

    if (primaryOk) continue;

    // 备源：逐只请求，限并发 4；单只失败不影响其他
    await mapLimit(batch, 4, async (id) => {
      try {
        const buf = await fetchBuf(
          `${EASTMONEY_URL}?secid=${secidOf(id)}&fields=f43,f44,f45,f46,f47,f48,f57,f58,f59,f60,f169,f170`,
        );
        const q = parseEastmoneyStock(JSON.parse(decodeGbk(buf)), id);
        if (q) out.set(id, q);
      } catch { /* 单只失败静默，上层按 missing/stale 处理 */ }
    });
  }

  return out;
}

module.exports = {
  parseTencentSnapshot,
  parseEastmoneyStock,
  fetchSnapshots,
  decodeGbk,
  toNum,
  parseTencentTime,
  volumeToShares,
  secidOf,
  defaultFetchBuf,
  mapLimit,
};
