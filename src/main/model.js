'use strict';

/**
 * 数据模型规范化（纯函数，无 IO）。
 * `normalizeData` 是所有读盘与导入的唯一入口：单条非法只丢该条，不整份拒绝。
 */

const { normalizeCode } = require('../shared/codes.js');
const {
  POLL_OPTIONS,
  DEFAULT_POLL_MS,
  MAX_CAPSULE_CODES,
  MAX_TOPBAR_CODES,
  CAPSULE_MODES,
  CAPSULE_FONT_SIZES,
  CAPSULE_SQUARE_SIZES,
  MAX_NOTE_LEN,
  COLOR_MODES,
  SCHEMA_VERSION,
  DEFAULT_POLL_WINDOW,
  normalizePollWindow,
} = require('../shared/constants.js');

const NAME_MAX = 64;
const CATEGORY_NAME_MAX = 32;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 剥控制字符（保留 \n），去首尾空白，限长；非字符串返回 '' */
function cleanText(raw, max) {
  if (typeof raw !== 'string') return '';
  const stripped = raw.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '');
  const trimmed = stripped.trim();
  return trimmed.slice(0, max);
}

/** 名称：单行，剥控制字符，限 64 字 */
function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX);
}

/**
 * 备注规范化：剥控制字符（保留换行）、去首尾空白、截断 200 字。
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeNote(raw) {
  return cleanText(raw, MAX_NOTE_LEN);
}

const isoOr = (v, fallback) => {
  if (typeof v !== 'string') return fallback;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback;
};

/**
 * 空态数据。
 * @returns {object}
 */
function defaultData() {
  return {
    schemaVersion: SCHEMA_VERSION,
    categories: [],
    stocks: [],
    settings: {
      pollMs: DEFAULT_POLL_MS,
      colorMode: 'red-up',
      capsule: { enabled: true, mode: 'detail', bg: 'transparent', fontSize: 11, squareSize: 8, codes: [] },
      topbar: { codes: [] },
      pollWindow: { ...DEFAULT_POLL_WINDOW },
    },
  };
}

/** 规范化一条分类；非法返回 null */
function normalizeCategory(raw, index) {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const name = cleanText(raw.name, CATEGORY_NAME_MAX);
  if (!name) return null;
  const sort = Number.isSafeInteger(raw.sort) ? raw.sort : index + 1;
  // 置顶分类：排序时排在所有未置顶分类之前；只认布尔 true
  const pinned = raw.pinned === true;
  return { id, name, sort, pinned };
}

/** 规范化一条自选股；非法返回 null */
function normalizeStock(raw, index) {
  if (!isPlainObject(raw)) return null;

  // 身份以号段推导为准；但指数与股票同号（sh000001 上证指数 vs sz000001 平安银行），
  // 存储的 id 与 code 指向同一只时以 id 为准，才能保住带市场前缀的指数身份
  const byId = typeof raw.id === 'string' ? normalizeCode(raw.id) : null;
  const byCode = normalizeCode(typeof raw.code === 'string' ? raw.code : raw.id);
  const normalized = byId && byCode && byId.code === byCode.code ? byId : (byCode ?? byId);
  if (!normalized) return null;

  // 分类：一只股票可同时在多个分类里（categoryIds）；旧的单值 categoryId 读入时自动升级成数组
  const rawIds = Array.isArray(raw.categoryIds)
    ? raw.categoryIds
    : typeof raw.categoryId === 'string' && raw.categoryId.trim() !== ''
      ? [raw.categoryId.trim()]
      : [];
  const categoryIds = [...new Set(
    rawIds.filter((x) => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()),
  )];

  return {
    id: normalized.id,
    code: normalized.code,
    name: cleanName(raw.name) || normalized.code,
    categoryIds,
    note: normalizeNote(raw.note),
    sort: Number.isSafeInteger(raw.sort) ? raw.sort : index + 1,
    addedAt: isoOr(raw.addedAt, new Date(0).toISOString()),
  };
}

/**
 * 胶囊背景：transparent 或 #rrggbb，其余回退 transparent（默认透明）。
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeCapsuleBg(raw) {
  if (typeof raw !== 'string') return 'transparent';
  const v = raw.trim().toLowerCase();
  return v === 'transparent' || /^#[0-9a-f]{6}$/.test(v) ? v : 'transparent';
}

/** 规范化 settings */
function normalizeSettings(raw, validStockIds) {
  const base = defaultData().settings;
  if (!isPlainObject(raw)) return base;

  const pollMs = POLL_OPTIONS.includes(raw.pollMs) ? raw.pollMs : DEFAULT_POLL_MS;
  const colorMode = COLOR_MODES.includes(raw.colorMode) ? raw.colorMode : 'red-up';

  const capsuleRaw = isPlainObject(raw.capsule) ? raw.capsule : {};
  const enabled = capsuleRaw.enabled !== false; // 缺省即开，仅显式 false 关
  const mode = CAPSULE_MODES.includes(capsuleRaw.mode) ? capsuleRaw.mode : 'detail';
  const bg = normalizeCapsuleBg(capsuleRaw.bg);
  const fontSize = CAPSULE_FONT_SIZES.includes(capsuleRaw.fontSize) ? capsuleRaw.fontSize : 11;
  const squareSize = CAPSULE_SQUARE_SIZES.includes(capsuleRaw.squareSize) ? capsuleRaw.squareSize : 8;
  const codes = Array.isArray(capsuleRaw.codes)
    ? capsuleRaw.codes.filter((id) => typeof id === 'string' && validStockIds.has(id)).slice(0, MAX_CAPSULE_CODES)
    : [];

  const topbarRaw = isPlainObject(raw.topbar) ? raw.topbar : {};
  const topbarCodes = Array.isArray(topbarRaw.codes)
    ? topbarRaw.codes.filter((id) => typeof id === 'string' && validStockIds.has(id)).slice(0, MAX_TOPBAR_CODES)
    : [];

  return {
    pollMs,
    colorMode,
    capsule: { enabled, mode, bg, fontSize, squareSize, codes },
    topbar: { codes: topbarCodes },
    pollWindow: normalizePollWindow(raw.pollWindow),
  };
}

/**
 * 规范化整份数据。
 * @param {unknown} raw
 * @returns {{ data: object, dropped: number }}
 * @throws {Error} schemaVersion 高于当前版本时
 */
function normalizeData(raw) {
  if (!isPlainObject(raw)) return { data: defaultData(), dropped: 0 };

  if (raw.schemaVersion != null) {
    const v = raw.schemaVersion;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
      return { data: defaultData(), dropped: 0 };
    }
    if (v > SCHEMA_VERSION) {
      throw new Error(`schemaVersion ${v} 高于当前支持的 ${SCHEMA_VERSION}，拒绝加载以免损坏数据`);
    }
  }

  let dropped = 0;

  // 分类：丢弃非法、去重 id、按 sort 升序
  const categories = [];
  const categoryIds = new Set();
  const rawCategories = Array.isArray(raw.categories) ? raw.categories : [];
  rawCategories.forEach((c, i) => {
    const category = normalizeCategory(c, i);
    if (!category || categoryIds.has(category.id)) {
      dropped++;
      return;
    }
    categoryIds.add(category.id);
    categories.push(category);
  });
  categories.sort((a, b) => a.sort - b.sort);

  // 股票：丢弃非法、去重 id、分类 id 指向不存在的分类则剔除
  const stocks = [];
  const stockIds = new Set();
  const rawStocks = Array.isArray(raw.stocks) ? raw.stocks : [];
  rawStocks.forEach((s, i) => {
    const stock = normalizeStock(s, i);
    if (!stock || stockIds.has(stock.id)) {
      dropped++;
      return;
    }
    stock.categoryIds = stock.categoryIds.filter((id) => categoryIds.has(id));
    stockIds.add(stock.id);
    stocks.push(stock);
  });
  stocks.sort((a, b) => a.sort - b.sort);

  return {
    data: {
      schemaVersion: SCHEMA_VERSION,
      categories,
      stocks,
      settings: normalizeSettings(raw.settings, stockIds),
    },
    dropped,
  };
}

module.exports = {
  normalizeData,
  defaultData,
  normalizeNote,
  normalizeCategory,
  normalizeStock,
  normalizeCapsuleBg,
  cleanName,
  SCHEMA_VERSION,
};
