'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { mkdtemp, readdir, writeFile, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const { createStore } = require('../src/main/store.js');

const stock = (over = {}) => ({
  id: 'sh600519',
  code: '600519',
  name: '贵州茅台',
  categoryIds: [],
  note: '',
  sort: 1,
  addedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

async function freshDir() {
  return mkdtemp(join(tmpdir(), 'dsh-sw-'));
}

test('文件不存在时以空态启动', async () => {
  const dir = await freshDir();
  try {
    const store = createStore({ filePath: join(dir, 'data.json') });
    const data = await store.load();
    assert.deepEqual(data.stocks, []);
    assert.deepEqual(data.categories, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('mutate 后重新加载能读回', async () => {
  const dir = await freshDir();
  try {
    const p = join(dir, 'data.json');
    const s1 = createStore({ filePath: p });
    await s1.load();
    await s1.mutate((d) => { d.stocks.push(stock({ note: '测试备注' })); });
    await s1.close();

    const s2 = createStore({ filePath: p });
    const data = await s2.load();
    assert.equal(data.stocks[0].note, '测试备注');
    assert.equal(data.stocks[0].name, '贵州茅台');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('损坏文件被隔离而非覆盖', async () => {
  const dir = await freshDir();
  try {
    const p = join(dir, 'data.json');
    await writeFile(p, '{ 这不是 JSON', 'utf8');
    const store = createStore({ filePath: p });
    const data = await store.load();
    assert.deepEqual(data.stocks, []);
    const files = await readdir(dir);
    assert.ok(files.some((f) => f.startsWith('data.json.corrupt-')), `应留下 .corrupt- 文件，实际: ${files}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('并发 mutate 不丢更新', async () => {
  const dir = await freshDir();
  try {
    const store = createStore({ filePath: join(dir, 'data.json') });
    await store.load();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        store.mutate((d) => {
          d.stocks.push(stock({ id: `sh60051${i}`, code: `60051${i}`, name: `S${i}`, sort: i }));
        })),
    );
    assert.equal(store.get().stocks.length, 10);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('mutate 的 fn 抛错时不写盘、不污染内存', async () => {
  const dir = await freshDir();
  try {
    const p = join(dir, 'data.json');
    const store = createStore({ filePath: p });
    await store.load();
    await store.mutate((d) => { d.stocks.push(stock()); });
    const before = store.get().stocks.length;

    await assert.rejects(() => store.mutate(() => { throw new Error('boom'); }), /boom/);
    assert.equal(store.get().stocks.length, before, '内存态不应被污染');

    const s2 = createStore({ filePath: p });
    const onDisk = await s2.load();
    assert.equal(onDisk.stocks.length, before, '磁盘不应被写入');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replace 用于导入，schemaVersion 过高时拒绝且不改动磁盘', async () => {
  const dir = await freshDir();
  try {
    const p = join(dir, 'data.json');
    const store = createStore({ filePath: p });
    await store.load();
    await store.mutate((d) => { d.stocks.push(stock({ name: '原数据' })); });

    await assert.rejects(
      () => store.replace({ schemaVersion: 99, stocks: [], categories: [] }),
      /schemaVersion/,
    );
    assert.equal(store.get().stocks[0].name, '原数据', '拒绝后内存态不应变');

    const s2 = createStore({ filePath: p });
    const onDisk = await s2.load();
    assert.equal(onDisk.stocks[0].name, '原数据', '拒绝后磁盘不应变');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replace 成功后覆盖全部数据', async () => {
  const dir = await freshDir();
  try {
    const p = join(dir, 'data.json');
    const store = createStore({ filePath: p });
    await store.load();
    await store.mutate((d) => { d.stocks.push(stock({ name: '旧的' })); });

    await store.replace({
      schemaVersion: 1,
      categories: [{ id: 'c_1', name: '新分类', sort: 1 }],
      stocks: [stock({ name: '新的', categoryIds: ['c_1'] })],
      settings: { pollMs: 30000 },
    });

    assert.equal(store.get().stocks[0].name, '新的');
    assert.equal(store.get().settings.pollMs, 30000);

    const s2 = createStore({ filePath: p });
    const onDisk = await s2.load();
    assert.equal(onDisk.stocks.length, 1);
    assert.equal(onDisk.categories[0].name, '新分类');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('写盘是原子的：不存在半截文件', async () => {
  const dir = await freshDir();
  try {
    const p = join(dir, 'data.json');
    const store = createStore({ filePath: p });
    await store.load();
    await store.mutate((d) => { d.stocks.push(stock()); });

    const files = await readdir(dir);
    assert.deepEqual(files.filter((f) => f.startsWith('data.json.tmp-')), [], '不应残留 tmp 文件');
    const text = await readFile(p, 'utf8');
    assert.doesNotThrow(() => JSON.parse(text));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('get() 在 load 前返回空态而不抛错', async () => {
  const dir = await freshDir();
  try {
    const store = createStore({ filePath: join(dir, 'data.json') });
    assert.deepEqual(store.get().stocks, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
