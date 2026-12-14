# A 股看板桌面程序 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个只做 A 股的 Windows 桌面看板程序，支持自选股分类 Tab、每股备注、实时行情、分时/K 线详情与桌面悬浮胶囊，数据存本地 JSON。

**Architecture:** Electron 主进程独占所有网络请求与持久化（绕开 CORS、双窗口共享同一份缓存与退避状态），渲染层是零框架的原生 ES modules + 手写 CSS。IPC 通过 `contextBridge` 白名单暴露，写操作在主进程内单队列串行化。

**Tech Stack:** Electron 33、Node 20+ 内置 `fetch` / `node:test`、原生 ES modules、手写 SVG 图表。运行时零依赖，devDependencies 仅 `electron` 与 `electron-builder`。

**Spec:** [docs/superpowers/specs/2026-12-14-a-share-kanban-desktop-design.md](../specs/2026-12-14-a-share-kanban-desktop-design.md)

## Global Constraints

- 只做 A 股：沪深京三市。不支持港股、美股、加密货币、指数。
- 代码规范化：`00`/`30`→`sz`，`60`/`68`→`sh`，`92`→`bj`；其它前缀一律返回 `null`。
- 运行时依赖必须为零；不得引入 React/Vue/构建工具/iconv-lite。
- 行情取数只在主进程，渲染层不得直接 `fetch` 行情。
- 行情缺失一律显示 `--`，**禁止用 `0` 或上一次的值冒充当前值**。
- K 线固定前复权（qfq），页面必须标注复权口径。
- `data.json` 写入必须原子（tmp + rename）；解析失败必须隔离为 `.corrupt-<时间戳>` 而非覆盖。
- 数字显示统一 `font-variant-numeric: tabular-nums`。
- 所有颜色/间距/字号取自 `styles/tokens.css` 的 CSS 变量，不散落硬编码色值。
- 测试全离线，不得依赖外网；网络解析用 `tests/fixtures/` 下的真实响应样本。
- 每个任务结束必须 `npm test` 全绿后再提交。

## Review Focus

规格未明说、但真人使用必然撞上的输入与失败模式，逐条在所属任务补测试：

1. **腾讯响应是 GBK 编码**——按 UTF-8 解码会让所有股票名变乱码（实测 `贵州茅台` → `����ę́`）。Task 4。
2. **科创板成交量单位是「股」，其他板块是「手」**——统一按手会让人把中芯国际的成交量看成实际值的 1/100。Task 4。
3. **分时成交量是当日累计值而非单分钟增量**——直接画柱会得到一条单调爬升的斜坡而非成交量分布。Task 5。
4. **停牌/无成交时腾讯字段为空串**——按 `Number("")` 会得到 `0`，显示成「跌停」或「零成交」。Task 4。
5. **导入的备份来自更新版本**——直接覆盖会让新版数据被旧版写坏，且不可逆。Task 3。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `package.json` | 脚本、devDeps、electron-builder 配置 |
| `src/shared/codes.js` | A 股代码规范化与市场推导（纯函数，主进程与 preload 共用，CommonJS） |
| `src/shared/constants.js` | IPC 频道名、轮询档位、交易时段（CommonJS） |
| `src/main/model.js` | `normalizeData` 数据规范化（纯函数，无 IO） |
| `src/main/store.js` | `data.json` 原子读写、损坏隔离、写队列 |
| `src/main/quotes.js` | 快照取数（腾讯主/东财备）与 GBK 解析 |
| `src/main/kline.js` | 分时与日/周/月 K 取数与解析、MA 计算 |
| `src/main/search.js` | 本地标的池搜索 + smartbox 补搜 |
| `src/main/poller.js` | 轮询调度、退避、广播 |
| `src/main/windows.js` | 主窗口与胶囊窗口的创建与生命周期 |
| `src/main/ipc.js` | IPC 路由与写操作串行化 |
| `src/main/main.js` | app 入口、单实例锁、启动编排 |
| `src/preload/preload.js` | `contextBridge` 白名单 |
| `src/renderer/index.html` | 主窗口骨架 |
| `src/renderer/app.js` | 状态管理与视图路由 |
| `src/renderer/views/board.js` | Tab 栏 + 行情表 + 添加栏 |
| `src/renderer/views/detail.js` | 详情页 |
| `src/renderer/views/chart.js` | SVG 图表绘制（纯函数） |
| `src/renderer/views/settings.js` | 设置页 |
| `src/renderer/capsule/capsule.html` + `capsule.js` | 胶囊窗口 |
| `src/renderer/styles/tokens.css` | 设计令牌 |
| `src/renderer/styles/app.css` / `capsule.css` | 样式 |
| `assets/a-stocks.json` | 5581 条 A 股标的池（复制自参考项目） |
| `tests/*.test.js` | 单元测试 |
| `tests/fixtures/*.txt` | 真实响应样本 |

---

## Task 1: 项目骨架与代码规范化

**Files:**
- Create: `package.json`、`.gitignore`、`src/shared/codes.js`、`src/shared/constants.js`
- Create: `tests/codes.test.js`

**Interfaces:**
- Produces: `normalizeCode(input: string): { id: string, code: string, market: 'sh'|'sz'|'bj' } | null`
- Produces: `marketOf(code: string): 'sh'|'sz'|'bj'|null`
- Produces: `isAShareCode(code: string): boolean`
- Produces: `IPC`（频道名常量对象）、`POLL_OPTIONS`、`isTradingTime(date: Date): boolean`

- [ ] **Step 1: 建骨架**

`package.json` 关键字段：

```json
{
  "name": "dsh-stock-watch",
  "version": "0.1.0",
  "description": "A股看板桌面程序",
  "main": "src/main/main.js",
  "type": "commonjs",
  "scripts": {
    "start": "electron .",
    "test": "node --test tests/",
    "dist": "electron-builder --win --dir"
  },
  "devDependencies": { "electron": "^33.0.0", "electron-builder": "^25.0.0" }
}
```

注意：`type` 保持 `commonjs`（Electron 主进程与 preload 默认），`src/main/**`、`src/preload/**`、`src/shared/**` 全部用 CommonJS。**渲染层不直接引用 `src/shared/`**——它需要的一切都经 `window.api` 从主进程拿，避免 ESM/CJS 混用。渲染层文件用 `<script type="module">` 加载，自身用 ESM。

`.gitignore`：`node_modules/`、`dist/`、`*.log`、`data.json`、`*.corrupt-*`。

- [ ] **Step 2: 写失败测试**

`tests/codes.test.js`：

```js
const { test } = require('node:test');
const assert = require('node:assert');
const { normalizeCode, marketOf, isAShareCode } = require('../src/shared/codes.js');

test('上交所 60/68 开头', () => {
  assert.deepEqual(normalizeCode('600519'), { id: 'sh600519', code: '600519', market: 'sh' });
  assert.deepEqual(normalizeCode('688981'), { id: 'sh688981', code: '688981', market: 'sh' });
  assert.deepEqual(normalizeCode('sh600519'), { id: 'sh600519', code: '600519', market: 'sh' });
  assert.deepEqual(normalizeCode('SH600519'), { id: 'sh600519', code: '600519', market: 'sh' });
});

test('深交所 00/30 开头', () => {
  assert.deepEqual(normalizeCode('000001'), { id: 'sz000001', code: '000001', market: 'sz' });
  assert.deepEqual(normalizeCode('300750'), { id: 'sz300750', code: '300750', market: 'sz' });
  assert.deepEqual(normalizeCode('sz000001'), { id: 'sz000001', code: '000001', market: 'sz' });
});

test('北交所 92 开头', () => {
  assert.deepEqual(normalizeCode('920000'), { id: 'bj920000', code: '920000', market: 'bj' });
  assert.deepEqual(normalizeCode('bj920000'), { id: 'bj920000', code: '920000', market: 'bj' });
});

test('非法输入返回 null', () => {
  for (const bad of ['', '60051', '6005190', '510300', '830799', 'abcdef', null, undefined, 600519]) {
    assert.equal(normalizeCode(bad), null, `应拒绝: ${JSON.stringify(bad)}`);
  }
});

test('前缀与市场不符时以前缀为准并纠正', () => {
  // 用户写了错误的交易所前缀，代码段才是权威
  assert.equal(normalizeCode('sz600519').id, 'sh600519');
  assert.equal(normalizeCode('sh000001').id, 'sz000001');
});

test('marketOf / isAShareCode', () => {
  assert.equal(marketOf('600519'), 'sh');
  assert.equal(marketOf('300750'), 'sz');
  assert.equal(marketOf('920000'), 'bj');
  assert.equal(marketOf('510300'), null);
  assert.equal(isAShareCode('600519'), true);
  assert.equal(isAShareCode('510300'), false);
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/shared/codes.js'`

- [ ] **Step 4: 实现 `src/shared/codes.js`**

导出 `normalizeCode` / `marketOf` / `isAShareCode`。规则：剥掉大小写前缀 `sh|sz|bj`，取纯 6 位数字，按号段定市场（`60`/`68`→sh，`00`/`30`→sz，`92`→bj），其它返回 `null`。**号段优先于用户写的前缀**（测试 5）。

- [ ] **Step 5: 实现 `src/shared/constants.js`**

```js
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
  ON_QUOTES: 'push:quotes',
  ON_STATE: 'push:state',
};
const POLL_OPTIONS = [5000, 10000, 15000, 30000, 60000];
const DEFAULT_POLL_MS = 15000;
const MAX_CAPSULE_CODES = 8;
const MAX_NOTE_LEN = 200;
const BATCH_SIZE = 60;
const BACKOFF_CAP_MS = 60000;
module.exports = { IPC, POLL_OPTIONS, DEFAULT_POLL_MS, MAX_CAPSULE_CODES, MAX_NOTE_LEN, BATCH_SIZE, BACKOFF_CAP_MS };
```

`isTradingTime` 也放这里：周一至周五，且落在 `09:15–09:25` 或 `09:30–11:30` 或 `13:00–15:00`（本地时间 Asia/Shanghai 视为系统时区，不做时区换算）。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm test`
Expected: PASS，6 个测试全绿

- [ ] **Step 7: 提交**

```bash
git add package.json .gitignore src/shared tests/codes.test.js
git commit -m "feat: 项目骨架与A股代码规范化"
```

---

## Task 2: 数据模型规范化

**Files:**
- Create: `src/main/model.js`
- Create: `tests/model.test.js`

**Interfaces:**
- Consumes: `normalizeCode`（Task 1）
- Produces: `defaultData(): Data`、`normalizeData(raw: unknown): { data: Data, dropped: number }`
- `Data = { schemaVersion: 1, categories: Category[], stocks: Stock[], settings: Settings }`
- `Category = { id: string, name: string, sort: number }`
- `Stock = { id: string, code: string, name: string, categoryId: string|null, note: string, sort: number, addedAt: string }`
- `Settings = { pollMs: number, colorMode: 'red-up'|'green-up', capsule: { enabled: boolean, codes: string[] } }`
- Produces: `SCHEMA_VERSION = 1`、`normalizeNote(raw): string`

- [ ] **Step 1: 写失败测试**

`tests/model.test.js` 覆盖：

```js
test('空/非法输入返回空态', () => {
  for (const bad of [null, undefined, 42, 'x', [], {}]) {
    const { data } = normalizeData(bad);
    assert.deepEqual(data.stocks, []);
    assert.deepEqual(data.categories, []);
    assert.equal(data.schemaVersion, 1);
  }
});

test('单条非法只丢该条，其余保留', () => {
  const { data, dropped } = normalizeData({
    stocks: [
      { id: 'sh600519', code: '600519', name: '贵州茅台', categoryId: null, note: '', sort: 1, addedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'bad', code: '510300' },            // 非A股
      { id: 'sz000001', code: '000001', name: '平安银行', categoryId: null, note: '', sort: 2, addedAt: '2026-01-01T00:00:00.000Z' },
    ],
    categories: [],
    settings: {},
  });
  assert.equal(data.stocks.length, 2);
  assert.equal(dropped, 1);
});

test('重复 id 保留第一条', () => {
  const { data } = normalizeData({ stocks: [
    { id: 'sh600519', code: '600519', name: '甲', categoryId: null, note: '', sort: 1, addedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'sh600519', code: '600519', name: '乙', categoryId: null, note: '', sort: 2, addedAt: '2026-01-01T00:00:00.000Z' },
  ]});
  assert.equal(data.stocks.length, 1);
  assert.equal(data.stocks[0].name, '甲');
});

test('schemaVersion 高于当前时抛出', () => {
  assert.throws(() => normalizeData({ schemaVersion: 2, stocks: [], categories: [] }), /schemaVersion/);
});

test('note 剥控制字符、保留换行、截断 200 字', () => {
  assert.equal(normalizeNote('a\u0000b\nc'), 'ab\nc');
  assert.equal(normalizeNote('x'.repeat(300)).length, 200);
  assert.equal(normalizeNote(null), '');
});

test('sort 非法时按数组下标重排', () => {
  const { data } = normalizeData({ stocks: [
    { id: 'sh600519', code: '600519', name: 'A', sort: 'oops', addedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'sz000001', code: '000001', name: 'B', sort: null, addedAt: '2026-01-01T00:00:00.000Z' },
  ]});
  assert.deepEqual(data.stocks.map(s => s.sort), [1, 2]);
});

test('分类被引用但不存在时股票转为未分类', () => {
  const { data } = normalizeData({
    categories: [],
    stocks: [{ id: 'sh600519', code: '600519', name: 'A', categoryId: 'c_gone', sort: 1, addedAt: '2026-01-01T00:00:00.000Z' }],
  });
  assert.equal(data.stocks[0].categoryId, null);
});

test('pollMs 非法回落默认 15000', () => {
  assert.equal(normalizeData({ settings: { pollMs: 777 } }).data.settings.pollMs, 15000);
  assert.equal(normalizeData({ settings: { pollMs: 30000 } }).data.settings.pollMs, 30000);
});

test('capsule.codes 过滤掉不在自选中的 id', () => {
  const { data } = normalizeData({
    stocks: [{ id: 'sh600519', code: '600519', name: 'A', sort: 1, addedAt: '2026-01-01T00:00:00.000Z' }],
    settings: { capsule: { enabled: true, codes: ['sh600519', 'sz000001'] } },
  });
  assert.deepEqual(data.settings.capsule.codes, ['sh600519']);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/main/model.js'`

- [ ] **Step 3: 实现 `src/main/model.js`**

`normalizeData` 是读盘与导入的唯一入口。顺序：校验 `schemaVersion`（高于 `SCHEMA_VERSION` 抛错）→ 规范化分类（丢弃非法、按 `sort` 升序重排）→ 规范化股票（`normalizeCode` 校验、去重、`categoryId` 指向不存在的分类则置 `null`、`sort` 非法按原下标重排）→ 规范化 settings（`pollMs` 必须在 `POLL_OPTIONS` 内，否则回落 `DEFAULT_POLL_MS`；`colorMode` 白名单；`capsule.codes` 过滤到自选内且最多 8 个）→ 返回 `{ data, dropped }`。

- [ ] **Step 4: 运行确认通过**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/main/model.js tests/model.test.js
git commit -m "feat: 数据模型规范化"
```

---

## Task 3: 本地持久化

**Files:**
- Create: `src/main/store.js`
- Create: `tests/store.test.js`

**Interfaces:**
- Consumes: `normalizeData`、`defaultData`（Task 2）
- Produces: `createStore({ filePath, logger }): Store`
- `Store` 方法：`load(): Promise<Data>`、`get(): Data`、`mutate(fn: (draft: Data) => void): Promise<Data>`、`replace(data: Data): Promise<Data>`、`close(): Promise<void>`
- `mutate` 串行化：并发调用排队执行，每次返回写入后的完整 `Data`

- [ ] **Step 1: 写失败测试**

`tests/store.test.js`（用 `node:fs/promises` 在 `os.tmpdir()` 下建临时目录）：

```js
test('文件不存在时以空态启动', async () => {
  const store = createStore({ filePath: join(tmp, 'data.json') });
  const data = await store.load();
  assert.deepEqual(data.stocks, []);
});

test('mutate 后重新加载能读回', async () => {
  const p = join(tmp, 'data.json');
  const s1 = createStore({ filePath: p });
  await s1.load();
  await s1.mutate(d => { d.stocks.push({ id: 'sh600519', code: '600519', name: '贵州茅台', categoryId: null, note: '测试', sort: 1, addedAt: '2026-01-01T00:00:00.000Z' }); });
  const s2 = createStore({ filePath: p });
  const data = await s2.load();
  assert.equal(data.stocks[0].note, '测试');
});

test('损坏文件被隔离而非覆盖', async () => {
  const p = join(tmp, 'data.json');
  await writeFile(p, '{ 这不是 JSON', 'utf8');
  const store = createStore({ filePath: p });
  const data = await store.load();
  assert.deepEqual(data.stocks, []);
  const files = await readdir(tmp);
  assert.ok(files.some(f => f.startsWith('data.json.corrupt-')), '应留下 .corrupt- 文件');
});

test('并发 mutate 不丢更新', async () => {
  const store = createStore({ filePath: join(tmp, 'data.json') });
  await store.load();
  await Promise.all(Array.from({ length: 10 }, (_, i) =>
    store.mutate(d => { d.stocks.push({ id: `sh60051${i}`, code: `60051${i}`, name: `S${i}`, categoryId: null, note: '', sort: i, addedAt: '2026-01-01T00:00:00.000Z' }); })
  ));
  assert.equal(store.get().stocks.length, 10);
});

test('replace 用于导入，且 schemaVersion 过高时拒绝且不改动磁盘', async () => {
  const p = join(tmp, 'data.json');
  const store = createStore({ filePath: p });
  await store.load();
  await store.mutate(d => { d.stocks.push({ id: 'sh600519', code: '600519', name: '原数据', categoryId: null, note: '', sort: 1, addedAt: '2026-01-01T00:00:00.000Z' }); });
  await assert.rejects(() => store.replace({ schemaVersion: 99, stocks: [], categories: [] }), /schemaVersion/);
  assert.equal(store.get().stocks[0].name, '原数据', '拒绝后内存态与磁盘都不应变');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/main/store.js'`

- [ ] **Step 3: 实现 `src/main/store.js`**

要点：
- 写盘：`writeFile(tmp)` → `rename(tmp, path)`，`tmp` 名含 `pid` 与时间戳。
- 加载：`ENOENT` → 空态；`SyntaxError` → `rename(path, path + '.corrupt-' + Date.now())` 后返回空态；`schemaVersion` 过高 → 抛出。
- `mutate` 用一条 `Promise` 链串行化：`this.queue = this.queue.then(() => doMutate(fn))`，`doMutate` 在**深拷贝的 draft** 上执行 `fn`，再 `normalizeData` 校验，通过后写盘并替换内存态。`fn` 抛错则不写盘、不污染内存。
- `replace` 先 `normalizeData`（会抛 `schemaVersion` 错误），通过后才写盘。

- [ ] **Step 4: 运行确认通过**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/main/store.js tests/store.test.js
git commit -m "feat: 本地JSON原子持久化与损坏隔离"
```

---

## Task 4: 快照行情解析

**Files:**
- Create: `src/main/quotes.js`、`tests/fixtures/tencent-snapshot.txt`、`tests/fixtures/eastmoney-ulist.json`
- Create: `tests/quotes.test.js`

**Interfaces:**
- Consumes: `normalizeCode`、`BATCH_SIZE`（Task 1）
- Produces: `parseTencentSnapshot(text: string): Map<string, Quote>`
- Produces: `parseEastmoneyUlist(json: unknown): Map<string, Quote>`
- Produces: `fetchSnapshots(ids: string[], deps): Promise<Map<string, Quote>>`
- `Quote = { id, code, name, price, prevClose, open, high, low, change, changePct, volume, amount, quoteTime, source }`，任一数值缺失为 `null`
- `volume` 统一为**股**，`amount` 统一为**元**

- [ ] **Step 1: 存真实 fixture**

把实测响应存成文件（**必须用 GBK 解码后转存为 UTF-8 文本**，或直接存 GBK 原始字节并在测试里按 GBK 解码）：

`tests/fixtures/tencent-snapshot.txt` 内容为一行（UTF-8），由 `scripts/fetch-fixtures.mjs` 抓真实响应后按 GBK 解码再转存。**fixture 必须包含至少一只 60 开头、一只 68 开头、一只 92 开头的股票**，否则成交量单位与北交所解析分支无法被测试覆盖。

抓取脚本（一次性使用，脚本本身不入库，fixture 入库）：

```js
// scripts/fetch-fixtures.mjs
const r = await fetch('https://qt.gtimg.cn/q=sh600519,sh688981,bj920000', { headers: { 'user-agent': 'Mozilla/5.0' } });
const text = new TextDecoder('gbk').decode(Buffer.from(await r.arrayBuffer()));
await writeFile('tests/fixtures/tencent-snapshot.txt', text, 'utf8');
```

同理抓 `tests/fixtures/eastmoney-ulist.json`（`push2.eastmoney.com/api/qt/ulist.np/get?fields=f2,f3,f12,f14,f18&secids=1.600519`）、`tencent-minute.json`、`tencent-kline-day.json`。

- [ ] **Step 2: 写失败测试**

`tests/quotes.test.js`：

```js
test('解析腾讯快照基本字段', () => {
  const m = parseTencentSnapshot(readFixture('tencent-snapshot.txt'));
  const q = m.get('sh600519');
  assert.equal(q.code, '600519');
  assert.equal(q.name, '贵州茅台');          // Review Focus 1：GBK 必须正确解码
  assert.equal(q.price, 1546.91);
  assert.equal(q.prevClose, 1542.00);
  assert.equal(q.change, 4.91);
  assert.equal(q.changePct, 0.32);
  assert.equal(q.quoteTime, '2026-12-14T11:12:15+08:00');
});

test('科创板成交量单位是股，其他板块是手', () => {   // Review Focus 2
  const m = parseTencentSnapshot(readFixture('tencent-snapshot.txt'));
  assert.equal(m.get('sh600519').volume, 16139 * 100);   // 手 → 股
  assert.equal(m.get('sh688981').volume, 19417057);      // 已是股，不再乘 100
});

test('成交额统一为元', () => {
  const m = parseTencentSnapshot(readFixture('tencent-snapshot.txt'));
  assert.equal(m.get('sh600519').amount, 249102 * 10000);  // [37] 单位万元
});

test('停牌空字段解析为 null 而非 0', () => {        // Review Focus 4
  // 构造一条现价/涨跌/涨跌幅全为空串的响应（停牌形态）
  const fields = new Array(40).fill('');
  fields[1] = '贵州茅台'; fields[2] = '600519'; fields[4] = '1542.00';
  const q = parseTencentSnapshot(`v_sh600519="${fields.join('~')}";`).get('sh600519');
  assert.equal(q.price, null);
  assert.equal(q.changePct, null);
  assert.notEqual(q.price, 0);
  assert.equal(q.prevClose, 1542.00, '非空字段仍应正常解析');
});

test('整行非法时该股不出现在结果中', () => {
  const m = parseTencentSnapshot('v_sh600519="1~贵州茅台~600519~1546.91~1542.00~1535.00";v_sz000001="";');
  assert.equal(m.has('sz000001'), false);
  assert.equal(m.has('sh600519'), true);
});

test('东财备源解析', () => {
  const m = parseEastmoneyUlist(JSON.parse(readFixture('eastmoney-ulist.json')));
  assert.equal(m.get('sh600519').name, '贵州茅台');
  assert.equal(m.get('sh600519').price, 1547.26);
});

test('主源整批失败才切备源', async () => {
  const calls = [];
  const deps = {
    fetchText: async (url) => { calls.push(url); if (url.includes('qt.gtimg.cn')) throw new Error('down'); return readFixture('eastmoney-ulist.json'); },
    fetchJson: async (url) => { calls.push(url); if (url.includes('qt.gtimg.cn')) throw new Error('down'); return JSON.parse(readFixture('eastmoney-ulist.json')); },
  };
  const m = await fetchSnapshots(['sh600519'], deps);
  assert.ok(calls.some(u => u.includes('push2.eastmoney.com')));
  assert.equal(m.get('sh600519').source, 'eastmoney');
});
```

- [ ] **Step 3: 运行确认失败**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/main/quotes.js'`

- [ ] **Step 4: 实现 `src/main/quotes.js`**

要点：
- `decodeGbk(buf)`：`new TextDecoder('gbk').decode(buf)`；若抛错（ICU 缺失）回落 `latin1` 并记 warn——数字字段不受影响，名称由本地标的池兜底（Review Focus 1）。
- 解析 `v_<id>="f0~f1~...";`，按分号/换行切分，正则 `/^v_([a-z]{2}\d{6})="(.*)";?$/`。
- 字段映射（实测）：`[1]` 名称、`[3]` 现价、`[4]` 昨收、`[5]` 今开、`[6]` 成交量、`[30]` 时间戳 `YYYYMMDDHHMMSS`、`[31]` 涨跌额、`[32]` 涨跌幅、`[33]` 最高、`[34]` 最低、`[37]` 成交额（万元）。
- `toNum(s)`：`s == null || s.trim() === ''` → `null`，否则 `Number` 且非有限则 `null`。**绝不回落 0**（Review Focus 4）。
- 成交量单位：`code.startsWith('68')` → 已是股；否则 ×100（Review Focus 2）。
- 成交额：`[37] × 10000`。
- 时间戳转 ISO 带 `+08:00` 偏移。
- `fetchSnapshots`：按 `BATCH_SIZE` 分批；每批先腾讯，整批抛错再东财；结果按 id 合并。

- [ ] **Step 5: 运行确认通过**

Run: `npm test`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src/main/quotes.js tests/quotes.test.js tests/fixtures/
git commit -m "feat: 腾讯/东财快照解析与GBK解码"
```

---

## Task 5: 分时与K线

**Files:**
- Create: `src/main/kline.js`、`tests/fixtures/tencent-minute.json`、`tests/fixtures/tencent-kline-day.json`
- Create: `tests/kline.test.js`

**Interfaces:**
- Consumes: `normalizeCode`（Task 1）
- Produces: `parseMinute(json: unknown, id: string): { prevClose: number|null, points: { t: string, price: number, volume: number, amount: number }[] }`
- Produces: `parseKline(json: unknown, id: string, period: 'day'|'week'|'month'): { adjusted: boolean, bars: Bar[] }`
- Produces: `calcMA(closes: number[], n: number): (number|null)[]`
- `Bar = { date: string, open: number, close: number, high: number, low: number, volume: number }`
- Produces: `fetchChart(id: string, period: 'minute'|'day'|'week'|'month', deps): Promise<{ period, adjusted: boolean, prevClose: number|null, points: Point[], bars: Bar[] }>`
- Produces: `createChartCache({ fetchChart, now }): { get(id, period): Promise<ChartResult> }` —— 按规格 5.4 的 TTL 缓存：分时 60 秒、日K 5 分钟、周/月K 30 分钟。同一 `id+period` 在 TTL 内直接返回上次结果，不发请求。

- [ ] **Step 1: 写失败测试**

`tests/kline.test.js`：

```js
test('分时成交量做差分转单分钟增量', () => {          // Review Focus 3
  const { points } = parseMinute(JSON.parse(readFixture('tencent-minute.json')), 'sh600519');
  // fixture 前两行累计量 379 / 1672
  assert.equal(points[0].volume, 379);
  assert.equal(points[1].volume, 1672 - 379);
  assert.ok(points.slice(1).every(p => p.volume >= 0), '差分结果不应为负');
});

test('分时解析价格与时间', () => {
  const { points, prevClose } = parseMinute(JSON.parse(readFixture('tencent-minute.json')), 'sh600519');
  assert.equal(points[0].t, '09:30');
  assert.equal(points[0].price, 1535.00);
  assert.equal(prevClose, 1542.00);
});

test('日K解析开收高低顺序正确', () => {
  const { bars, adjusted } = parseKline(JSON.parse(readFixture('tencent-kline-day.json')), 'sh600519', 'day');
  assert.equal(adjusted, true);
  const b = bars[0];
  assert.equal(b.open, 1489.88);
  assert.equal(b.close, 1513.00);
  assert.equal(b.high, 1518.51);
  assert.equal(b.low, 1472.80);
  assert.ok(b.high >= Math.max(b.open, b.close), 'high 必须是最大');
  assert.ok(b.low <= Math.min(b.open, b.close), 'low 必须是最小');
});

test('qfq 键缺失时回落不复权并如实标注', () => {
  const raw = { data: { sh600519: { day: [['2026-12-04', '1', '2', '3', '0.5', '100']] } } };
  const { adjusted, bars } = parseKline(raw, 'sh600519', 'day');
  assert.equal(adjusted, false);
  assert.equal(bars.length, 1);
});

test('MA 计算：前 n-1 位为 null', () => {
  const ma = calcMA([1, 2, 3, 4, 5], 3);
  assert.deepEqual(ma, [null, null, 2, 3, 4]);
});

test('K线数据不足 n 根时 MA 全为 null 而不报错', () => {
  assert.deepEqual(calcMA([1, 2], 5), [null, null]);
});

test('K线为空时不抛错', () => {
  const { bars } = parseKline({ data: { sh600519: {} } }, 'sh600519', 'day');
  assert.deepEqual(bars, []);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/main/kline.js'`

- [ ] **Step 3: 实现 `src/main/kline.js`**

要点：
- 分时：`data[id].data.data` 为 `"HHMM price cumVolume cumAmount"`，按空格切分。**成交量是当日累计值**，第一根保留原值，其后取与前一根的差值并钳到 `>= 0`（Review Focus 3）。`prevClose` 取 `data[id].qt[id][4]`。
- K 线：周期键 `qfq${period}`，缺失回落 `${period}`，`adjusted` 如实反映。行结构 `[date, open, close, high, low, volume]`（实测顺序，已用 high/low 约束验证）。
- `calcMA`：长度与输入相同，前 `n-1` 位 `null`。
- `fetchChart`：分时走 `minute/query`，K 线走 `fqkline/get?param=<id>,<period>,,,<limit>,qfq`（日 320 / 周 160 / 月 120）。无备源，失败直接抛错。

- [ ] **Step 4: 运行确认通过**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/main/kline.js tests/kline.test.js tests/fixtures/tencent-minute.json tests/fixtures/tencent-kline-day.json
git commit -m "feat: 分时与K线解析及MA计算"
```
---

## Task 6: 标的搜索

**Files:**
- Create: `src/main/search.js`、`assets/a-stocks.json`（从 `C:\Users\Administrator\.dsh\profiles\desktop\node_modules\dsh-stock-kanban\data\a_stocks.json` 复制）
- Create: `tests/search.test.js`

**Interfaces:**
- Consumes: `normalizeCode`（Task 1）
- Produces: `createSearch({ poolPath }): { search(query: string, limit?: number): Promise<Candidate[]> }`
- `Candidate = { id, code, name, market, inPool: boolean }`

- [ ] **Step 1: 写失败测试**

```js
test('代码前缀匹配', async () => {
  const r = await search.search('600519');
  assert.equal(r[0].id, 'sh600519');
  assert.equal(r[0].name, '贵州茅台');
});

test('名称包含匹配', async () => {
  const r = await search.search('茅台');
  assert.ok(r.some(c => c.code === '600519'));
});

test('空查询返回空数组', async () => {
  assert.deepEqual(await search.search(''), []);
  assert.deepEqual(await search.search('   '), []);
});

test('结果最多 limit 条，默认 12', async () => {
  assert.ok((await search.search('60')).length <= 12);
  assert.ok((await search.search('60', 3)).length <= 3);
});

test('代码精确命中排在最前', async () => {
  const r = await search.search('000001');
  assert.equal(r[0].code, '000001');
});

test('标的池缺失时降级为纯代码候选而不崩溃', async () => {
  const s = createSearch({ poolPath: '/nonexistent.json' });
  const r = await s.search('600519');
  assert.equal(r[0].id, 'sh600519');
  assert.equal(r[0].inPool, false);
});

test('非A股代码不出现在结果中', async () => {
  const r = await search.search('510300');
  assert.equal(r.length, 0);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/main/search.js'`

- [ ] **Step 3: 实现 `src/main/search.js`**

池在首次 `search` 时惰性加载并缓存。排序：代码完全相等 > 代码前缀 > 名称包含 > 名称首字。输入 6 位纯数字且池中未命中时，构造单个 `inPool: false` 候选（能否加入由 Task 7 的行情校验决定）。标的池读不到时记 warn，仅按代码构造候选。

- [ ] **Step 4: 运行确认通过**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/main/search.js assets/a-stocks.json tests/search.test.js
git commit -m "feat: 本地标的池搜索"
```

---

## Task 7: 轮询调度

**Files:**
- Create: `src/main/poller.js`
- Create: `tests/poller.test.js`

**Interfaces:**
- Consumes: `fetchSnapshots`（Task 4）、`isTradingTime`、`BACKOFF_CAP_MS`（Task 1）
- Produces: `createPoller({ fetchQuotes, getIds, onQuotes, now }): Poller`
- `Poller` 方法：`start()`、`stop()`、`refreshNow()`、`setVisible(mainVisible: boolean, capsuleVisible: boolean)`、`getState(): { quotes: Map<string, Quote>, lastSuccessAt: string|null, consecutiveFailures: number }`
- Produces: `computeInterval({ pollMs, trading, mainVisible, capsuleVisible, failures }): number | null`（`null` = 暂停）
- Produces: `computeQuoteStatus(quote: Quote|null, hasEverSucceeded: boolean, trading: boolean): 'live'|'closed'|'stale'|'missing'`

- [ ] **Step 1: 写失败测试**

```js
test('computeInterval：全部可见且开市按 pollMs', () => {
  assert.equal(computeInterval({ pollMs: 15000, trading: true, mainVisible: true, capsuleVisible: true, failures: 0 }), 15000);
});

test('computeInterval：主窗隐藏但胶囊可见 ×2', () => {
  assert.equal(computeInterval({ pollMs: 15000, trading: true, mainVisible: false, capsuleVisible: true, failures: 0 }), 30000);
});

test('computeInterval：休市 ×4', () => {
  assert.equal(computeInterval({ pollMs: 15000, trading: false, mainVisible: true, capsuleVisible: true, failures: 0 }), 60000);
});

test('computeInterval：两个窗口都隐藏则暂停', () => {
  assert.equal(computeInterval({ pollMs: 15000, trading: true, mainVisible: false, capsuleVisible: false, failures: 0 }), null);
});

test('computeInterval：多个条件取最大倍数', () => {
  // 隐藏(×2) + 休市(×4) → 取 ×4，不是 ×8
  assert.equal(computeInterval({ pollMs: 15000, trading: false, mainVisible: false, capsuleVisible: true, failures: 0 }), 60000);
});

test('computeInterval：失败退避 ×2 / ×4，上限 60 秒', () => {
  assert.equal(computeInterval({ pollMs: 15000, trading: true, mainVisible: true, capsuleVisible: true, failures: 2 }), 30000);
  assert.equal(computeInterval({ pollMs: 15000, trading: true, mainVisible: true, capsuleVisible: true, failures: 3 }), 60000);
  assert.equal(computeInterval({ pollMs: 60000, trading: false, mainVisible: true, capsuleVisible: true, failures: 5 }), 60000);
});

test('computeQuoteStatus：四态与优先级', () => {          // 规格 5.6
  const q = { price: 10 };
  assert.equal(computeQuoteStatus(null, false, true), 'missing');
  assert.equal(computeQuoteStatus(null, true, true), 'stale');    // 曾经成功过但现在拿不到
  assert.equal(computeQuoteStatus(q, true, false), 'closed');     // 有数据但休市
  assert.equal(computeQuoteStatus(q, true, true), 'live');
});

test('成功后失败计数复位', async () => {
  let fail = true;
  const p = createPoller({
    fetchQuotes: async () => { if (fail) throw new Error('x'); return new Map(); },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date('2026-12-14T02:00:00Z'),
  });
  p.setVisible(true, true);
  await p.refreshNow();
  assert.equal(p.getState().consecutiveFailures, 1);
  fail = false;
  await p.refreshNow();
  assert.equal(p.getState().consecutiveFailures, 0);
});

test('refreshNow 失败时不广播空结果', async () => {
  const seen = [];
  const p = createPoller({
    fetchQuotes: async () => { throw new Error('x'); },
    getIds: () => ['sh600519'],
    onQuotes: (q) => seen.push(q),
    now: () => new Date(),
  });
  await p.refreshNow();
  assert.equal(seen.length, 0);
});

test('无自选时不发请求', async () => {
  let called = 0;
  const p = createPoller({ fetchQuotes: async () => { called++; return new Map(); }, getIds: () => [], onQuotes: () => {}, now: () => new Date() });
  await p.refreshNow();
  assert.equal(called, 0);
});

test('一轮内快照缓存被复用，不重复请求', async () => {   // 规格 5.4
  let called = 0;
  const p = createPoller({
    fetchQuotes: async () => { called++; return new Map([['sh600519', { id: 'sh600519', price: 10 }]]); },
    getIds: () => ['sh600519'],
    onQuotes: () => {},
    now: () => new Date(),
  });
  p.setVisible(true, true);
  await p.refreshNow();
  await p.refreshNow();          // 同一毫秒内连续两次，应命中轮内缓存
  assert.equal(called, 1);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `npm test`
Expected: FAIL — `Cannot find module '../src/main/poller.js'`

- [ ] **Step 3: 实现 `src/main/poller.js`**

`computeInterval` 纯函数按规格 5.4 的合并规则：先取 `max(可见性倍数, 休市倍数)`，再乘失败退避倍数（failures ≥3 → ×4，=2 → ×2），最后 `Math.min(..., BACKOFF_CAP_MS)`。

`computeQuoteStatus` 纯函数实现规格 5.6：`quote == null` 时按 `hasEverSucceeded` 返回 `missing` / `stale`；有数据时按 `trading` 返回 `live` / `closed`。

`setTimeout` 递归调度而非 `setInterval`，每次调度前重算间隔。轮内快照缓存：`refreshNow` 记住上次成功的 `fetchedAt`，若距现在小于当前间隔则直接复用不发请求。

- [ ] **Step 4: 运行确认通过**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/main/poller.js tests/poller.test.js
git commit -m "feat: 轮询调度与退避"
```

---

## Task 8: Electron 主进程与窗口

**Files:**
- Create: `src/main/windows.js`、`src/main/main.js`

**Interfaces:**
- Consumes: `createStore`（Task 3）、`createPoller`（Task 7）、`createSearch`（Task 6）、`fetchChart`（Task 5）
- Produces: `createWindows({ preloadPath, rendererDir, capsuleStatePath }): Windows`
- `Windows` 方法：`createMain()`、`createCapsule()`、`showCapsule()`、`hideCapsule()`、`toggleCapsule()`、`broadcast(channel, payload)`、`getVisibility(): { main: boolean, capsule: boolean }`、`destroyAll()`

- [ ] **Step 1: 实现 `src/main/windows.js`**

主窗口：`1280×800`、`minWidth: 960`、`minHeight: 600`、`backgroundColor: '#0f1319'`、`webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false }`。

胶囊窗口：`width: 240, height: 56`、`frame: false`、`transparent: true`、`alwaysOnTop: true`、`skipTaskbar: true`、`resizable: false`、`hasShadow: false`、同样 `webPreferences`。位置从 `capsuleStatePath` 读，越界钳回主显示器 `workArea` 内；拖动结束由渲染层 `moved` 事件回传坐标并落盘。

`main.js` 编排：单实例锁（第二次启动聚焦已有窗口）→ `app.whenReady()` → 加载 store → 建窗口 → 注册 IPC → 启动 poller。`before-quit` 时 `store.close()`。

- [ ] **Step 2: 冒烟验证**

Run: `npm start`
Expected: 出现深色主窗口，标题「A股看板」；胶囊窗口出现在屏幕右上角。控制台无未捕获异常。

- [ ] **Step 3: 提交**

```bash
git add src/main/windows.js src/main/main.js
git commit -m "feat: Electron主进程与双窗口"
```

---

## Task 9: IPC 与 preload

**Files:**
- Create: `src/main/ipc.js`、`src/preload/preload.js`

**Interfaces:**
- Consumes: `Store`、`Poller`、`Search`、`fetchChart`、`IPC`（Task 1）
- Produces: `registerIpc({ ipcMain, store, poller, search, charts, windows, logger })`
- Produces: `window.api`（渲染层可见），方法签名严格对应规格第 7 节
- Produces: `toWire(state): WireState` —— **把 `Map` 转成普通对象再跨 IPC**。Electron 的结构化克隆**不保留 `Map`**，直接传 `Map` 到渲染层会得到空对象。`WireState = { data: Data, quotes: Record<string, Quote>, status: Record<string, 'live'|'closed'|'stale'|'missing'>, lastSuccessAt: string|null, serverTime: string }`

- [ ] **Step 1: 实现 `src/main/ipc.js`**

每个 `IPC.*` 频道一个 handler。写操作统一走 `store.mutate`，完成后 `windows.broadcast(IPC.ON_STATE, toWire(state))`。`ADD_STOCK` 特殊：先 `fetchSnapshots([id])` 取一次行情，取不到返回 `{ ok: false, error: 'no-quote' }`，取到才写入（规格 6.2）。`EXPORT_BACKUP` / `IMPORT_BACKUP` 用 `dialog.showSaveDialog` / `showOpenDialog`；导入前 `dialog.showMessageBox` 显式确认，取消则返回 `{ ok: false, error: 'cancelled' }`。

`toWire` 是唯一出口：主进程内部用 `Map` 方便查找，跨 IPC 一律先转普通对象。`status` 字段由 `computeQuoteStatus`（Task 7）逐只算出，渲染层只消费不计算。

**所有 handler 包一层 try/catch**，错误统一返回 `{ ok: false, error: message }`，不把异常抛给渲染层（否则渲染层只看到 `Error invoking remote method`）。

- [ ] **Step 2: 实现 `src/preload/preload.js`**

`contextBridge.exposeInMainWorld('api', {...})`，只暴露规格第 7 节列出的方法。`onQuotes` / `onStateChange` 返回取消订阅函数，且**回调内不透传 `event` 对象**（只传 payload）。

- [ ] **Step 3: 冒烟验证**

主窗口 DevTools 执行：

```js
await window.api.getState()          // 返回 { data, quotes, status, lastSuccessAt }
await window.api.createCategory('测试')  // 返回 { ok: true, ... }
typeof window.api.ipcRenderer        // 'undefined' —— 不得暴露
```

Expected: 前两项成功；`getState().quotes` 是**普通对象**而非空对象（验证 `toWire` 生效）；第三项为 `undefined`。

- [ ] **Step 4: 提交**

```bash
git add src/main/ipc.js src/preload/preload.js
git commit -m "feat: IPC路由与contextBridge白名单"
```

---

## Task 10: 主看板界面

**Files:**
- Create: `src/renderer/index.html`、`src/renderer/app.js`、`src/renderer/views/board.js`
- Create: `src/renderer/styles/tokens.css`、`src/renderer/styles/app.css`

**Interfaces:**
- Consumes: `window.api`（Task 9）
- Produces: `renderBoard(root: HTMLElement, state: AppState, actions: Actions)`
- `AppState = { data: Data, quotes: Record<string, Quote>, activeTab: string, activeStockId: string|null, view: 'board'|'detail'|'settings' }`

- [ ] **Step 1: 建 `tokens.css`**

定义 `--bg` `--surface` `--surface-hover` `--border` `--text` `--text-dim` `--text-faint` `--up` `--down` `--flat` `--accent` `--warn` `--danger` 与间距/字号阶梯。深色为默认，`@media (prefers-color-scheme: light)` 覆盖同一批变量。`[data-color-mode="green-up"]` 时交换 `--up` / `--down`。

- [ ] **Step 2: 实现 `board.js`**

结构：顶栏（行情时间 / 拉取时间 / 刷新 / 设置）→ Tab 栏 → 表格 → 添加栏。

关键行为：
- Tab：「全部」恒在首位；其后按 `sort` 排分类；有未分类股票时插入「未分类」；末尾 `+`。
- 双击 Tab 就地 `contenteditable` 重命名，回车提交、Esc 取消；重名给非阻断提示。
- 右键 Tab 弹上下文菜单（删除 / 左移 / 右移），删除时二次确认并说明「股票将转入未分类」。
- 行点击进详情；hover 显示 `备注` `改分类` `删除`。
- 状态渲染严格按规格 5.6：`missing` 显示 `--`，`stale` 加 `.is-stale` 类并显示「旧」徽标 + `title` 显示上次成功时间，`closed` 显示「休」徽标。
- 备注非空时行尾显示角标，`title` 为全文。
- 拖拽排序用 HTML5 `draggable`，`dragstart` 记录 id，`dragover` 计算插入位，`drop` 调 `reorderStocks`。
- 添加栏：输入 `input` 事件防抖 200ms 调 `searchSymbols`，下拉最多 12 条；选中后弹分类选择（默认当前 Tab），确认调 `addStock`；`no-quote` 错误显示「无法获取行情，未加入」。
- 数字列统一 `font-variant-numeric: tabular-nums`，涨跌色用 `--up` / `--down` 变量。

- [ ] **Step 3: 实现 `app.js`**

持有 `AppState`，订阅 `onQuotes` / `onStateChange`，按 `view` 分发到 `board` / `detail` / `settings`。行情推送时**只重绘受影响的行**（按 id 定位 DOM 节点更新文本），不整表重建——否则拖拽与输入框焦点会被打断。

- [ ] **Step 4: 冒烟验证**

Run: `npm start`
Expected: 窗口显示空态「还没有自选股，在下方输入代码添加」；添加 `600519` 后表格出现一行，现价与涨跌幅有值且与腾讯一致；新建分类后 Tab 出现；拖动行可改顺序。

- [ ] **Step 5: 提交**

```bash
git add src/renderer/index.html src/renderer/app.js src/renderer/views/board.js src/renderer/styles/
git commit -m "feat: 主看板Tab分类与行情表"
```

---

## Task 11: 详情页与图表

**Files:**
- Create: `src/renderer/views/detail.js`、`src/renderer/views/chart.js`

**Interfaces:**
- Consumes: `window.api.getChart`（Task 9）
- Produces: `renderDetail(root, state, actions)`
- Produces: `drawLineChart(svg: SVGElement, opts)`、`drawCandleChart(svg: SVGElement, opts)`

- [ ] **Step 1: 实现 `chart.js`（纯函数，无 DOM 查询副作用）**

两个绘制函数接收 `{ points|bars, width, height, padding, showMA: {ma5,ma10,ma20,ma60}, prevClose }`，产出 SVG 字符串或直接操作传入的 `<svg>`。

- 折线（分时）：横轴 09:30–11:30 / 13:00–15:00 共 240 格；以 `prevClose` 为基准线，线上 `--up`、线下 `--down`；下方成交量柱。
- 蜡烛（K 线）：实体 + 上下影线；MA 线各自开关；下方成交量柱。
- 坐标轴文字用 `--text-faint`，网格用 `--border`。
- **切周期时容器高度固定**（`min-height: 360px`），加载/出错/成图三态共用同一高度。

- [ ] **Step 2: 实现 `detail.js`**

头部（返回 / 名称代码 / 现价 / 涨跌）、周期切换（分时 / 日K / 周K / 月K）、图表区、下方行情摘要（今开/最高/最低/昨收/成交量/成交额）、备注编辑框。复权口径在 K 线模式下显示「前复权」，回落不复权时显示「不复权」。备注回车保存调 `updateStock`。

- [ ] **Step 3: 冒烟验证**

Run: `npm start`，点进 `600519`
Expected: 分时图正常显示；切日K/周K/月K 图表更新且卡片高度不变；MA 开关即时生效；备注可编辑并保存。

- [ ] **Step 4: 提交**

```bash
git add src/renderer/views/detail.js src/renderer/views/chart.js
git commit -m "feat: 详情页与SVG图表"
```

---

## Task 12: 设置页与悬浮胶囊

**Files:**
- Create: `src/renderer/views/settings.js`、`src/renderer/capsule/capsule.html`、`src/renderer/capsule/capsule.js`、`src/renderer/styles/capsule.css`

**Interfaces:**
- Consumes: `window.api`（Task 9）
- Produces: `renderSettings(root, state, actions)`

- [ ] **Step 1: 实现 `settings.js`**

控件：涨跌配色（两选一）、刷新间隔（`POLL_OPTIONS` 五档）、胶囊开关 + 显示标的（多选，最多 `MAX_CAPSULE_CODES` 只，超出禁用其余复选框）、数据文件路径 + 「打开所在文件夹」、导出/导入按钮、页脚版本号与免责声明。

- [ ] **Step 2: 实现胶囊**

`capsule.html` 极简：一个容器，内含最多 8 行「名称 现价 涨跌幅」。`capsule.js` 订阅 `onQuotes` 与 `onStateChange`，按 `settings.capsule.codes` 渲染。无数据时整块显示「行情不可用」。`-webkit-app-region: drag` 让整枚可拖动（按钮除外设 `no-drag`）。单击调 `showMain`；右键弹菜单（隐藏胶囊 / 打开设置 / 退出）。

- [ ] **Step 3: 冒烟验证**

Run: `npm start`
Expected: 设置页可改配色与间隔并即时生效；胶囊显示选定标的且价格随主窗口同步刷新；拖动胶囊后重启，位置保持；关闭胶囊后主窗口隐藏时轮询暂停（DevTools Network 无新请求）。

- [ ] **Step 4: 提交**

```bash
git add src/renderer/views/settings.js src/renderer/capsule/ src/renderer/styles/capsule.css
git commit -m "feat: 设置页与悬浮胶囊"
```

---

## Task 13: 打包与文档

**Files:**
- Create: `README.md`、`electron-builder.yml`
- Modify: `package.json`（补 `build` 字段引用 yml）

**Interfaces:** 无新增导出。

- [ ] **Step 1: 配 electron-builder**

`electron-builder.yml`：`appId: com.local.dsh-stock-watch`、`productName: A股看板`、`directories.output: dist`、`files` 包含 `src/**/*`、`assets/**/*`、`package.json`、`win.target: dir`（先出 unpacked，NSIS 作为后续可选）。

- [ ] **Step 2: 写 README**

包含：程序用途与边界（仅 A 股）、`npm install` / `npm start` / `npm test` / `npm run dist` 四条命令、数据文件位置与备份方法、行情来源（腾讯，前复权）、已知限制（不含法定节假日休市判定、K 线无备源、行情仅供参考不构成投资建议）。

- [ ] **Step 3: 构建验证**

Run: `npm run dist`
Expected: 产出 `dist/win-unpacked/A股看板.exe`，双击可启动，冒烟「添加 600519 → 显示价格 → 新建分类 → 重启数据还在」。

- [ ] **Step 4: 提交**

```bash
git add README.md electron-builder.yml package.json
git commit -m "chore: 打包配置与README"
```

---

## 执行顺序与依赖

Task 1 → 2 → 3 → 4 → 5 → 6 → 7 可严格串行（后一个消费前一个的导出）。Task 8、9 依赖 1–7；Task 10、11、12 依赖 9；Task 13 依赖全部。

Task 10/11/12 之间无相互依赖，可由不同执行者并行，但都要先有 Task 9 的 `window.api` 契约。
