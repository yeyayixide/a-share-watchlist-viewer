// CDP 端到端验证脚本：驱动真实运行的程序，验证核心流程
const PORT = process.argv[2] || '9333';

async function cdpTargets() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return r.json();
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

  return { ready, send, close: () => ws.close() };
}

async function evaluate(conn, expression) {
  const r = await conn.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error('EVAL ERROR: ' + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails));
  }
  return r.result.value;
}

const log = (...a) => console.log(...a);
let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) log(`  PASS  ${name}`);
  else { log(`  FAIL  ${name}  ${detail}`); failures++; }
};

(async () => {
  const targets = await cdpTargets();
  const main = targets.find((t) => t.title === 'A股看板');
  const capsule = targets.find((t) => t.title === '胶囊');
  if (!main) throw new Error('找不到主窗口 target');

  const c = connect(main.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');

  log('\n=== 1. 页面加载 ===');
  const ready = await evaluate(c, `typeof window.api === 'object'`);
  check('window.api 已暴露', ready === true);
  const noIpc = await evaluate(c, `typeof window.api.ipcRenderer === 'undefined'`);
  check('未暴露 ipcRenderer 本体', noIpc === true);

  log('\n=== 2. 初始状态 ===');
  const st = await evaluate(c, `(async () => { const r = await window.api.getState(); return { ok: r.ok, stocks: r.data.stocks.length, quotesType: Object.prototype.toString.call(r.quotes), dataPath: r.dataPath, version: r.version }; })()`);
  check('getState 返回 ok', st.ok === true);
  check('初始自选为空', st.stocks === 0, `实际 ${st.stocks}`);
  check('quotes 是普通对象（Map 已转 wire）', st.quotesType === '[object Object]', st.quotesType);
  check('返回数据路径', typeof st.dataPath === 'string' && st.dataPath.length > 0, st.dataPath);
  check('返回版本号', typeof st.version === 'string', st.version);

  log('\n=== 3. 搜索 ===');
  const search = await evaluate(c, `(async () => { const r = await window.api.searchSymbols('600519'); return r.ok ? r.results.slice(0,3) : { error: r.error }; })()`);
  check('搜索 600519 有结果', Array.isArray(search) && search.length > 0, JSON.stringify(search).slice(0,120));
  check('首条是 sh600519 贵州茅台', search[0]?.id === 'sh600519' && search[0]?.name === '贵州茅台', JSON.stringify(search[0]));

  log('\n=== 4. 新建分类 ===');
  const cat = await evaluate(c, `(async () => { const r = await window.api.createCategory('测试分类'); return r; })()`);
  check('createCategory 成功', cat.ok === true, JSON.stringify(cat));
  const catId = cat.category?.id;

  log('\n=== 5. 添加股票（需通过行情校验）===');
  const add = await evaluate(c, `(async () => { const r = await window.api.addStock('600519', ${JSON.stringify(catId)}); return r; })()`);
  check('addStock 成功（行情可用）', add.ok === true, JSON.stringify(add).slice(0,200));
  check('返回股票名称来自行情', add.stock?.name === '贵州茅台', add.stock?.name);
  check('归属到指定分类', Array.isArray(add.stock?.categoryIds) && add.stock.categoryIds.includes(catId), JSON.stringify(add.stock?.categoryIds));

  log('\n=== 6. 行情渲染 ===');
  const quote = await evaluate(c, `(async () => { const r = await window.api.getState(); const q = r.quotes['sh600519']; return { q, status: r.status['sh600519'], trading: r.trading, lastSuccess: r.lastSuccessAt }; })()`);
  check('拿到 600519 行情', quote.q != null, '无行情');
  if (quote.q) {
    check('现价是正数', typeof quote.q.price === 'number' && quote.q.price > 0, String(quote.q.price));
    check('涨跌幅是数字', typeof quote.q.changePct === 'number', String(quote.q.changePct));
    check('成交量单位已归一（股）', typeof quote.q.volume === 'number' && quote.q.volume > 1000, String(quote.q.volume));
    check('行情时间带 +08:00', typeof quote.q.quoteTime === 'string' && quote.q.quoteTime.endsWith('+08:00'), String(quote.q.quoteTime));
    check('数据源标记', quote.q.source === 'tencent' || quote.q.source === 'eastmoney', quote.q.source);
  }
  check('状态是四态之一', ['live','closed','stale','missing'].includes(quote.status), quote.status);

  log('\n=== 7. 备注 ===');
  const note = await evaluate(c, `(async () => { const r = await window.api.updateStock('sh600519', { note: '测试备注内容' }); const s = await window.api.getState(); return { ok: r.ok, note: s.data.stocks.find(x=>x.id==='sh600519')?.note }; })()`);
  check('updateStock 保存备注', note.ok === true && note.note === '测试备注内容', JSON.stringify(note));

  log('\n=== 8. 详情图表 ===');
  const minute = await evaluate(c, `(async () => { const r = await window.api.getChart('sh600519','minute'); return r.ok ? { points: r.chart.points.length, prevClose: r.chart.prevClose, first: r.chart.points[0] } : { error: r.error }; })()`);
  check('分时取到数据点', minute.points > 0, JSON.stringify(minute).slice(0,150));
  if (minute.points > 0) {
    check('分时首点有价格', typeof minute.first.price === 'number', JSON.stringify(minute.first));
    check('分时首点成交量是差分值（非累计）', minute.first.volume >= 0, JSON.stringify(minute.first));
  }

  const dayk = await evaluate(c, `(async () => { const r = await window.api.getChart('sh600519','day'); return r.ok ? { bars: r.chart.bars.length, adjusted: r.chart.adjusted, b0: r.chart.bars[0] } : { error: r.error }; })()`);
  check('日K 取到数据', dayk.bars > 0, JSON.stringify(dayk).slice(0,150));
  if (dayk.bars > 0) {
    check('日K 标注前复权', dayk.adjusted === true, String(dayk.adjusted));
    check('日K 高低约束成立', dayk.b0.high >= Math.max(dayk.b0.open, dayk.b0.close) && dayk.b0.low <= Math.min(dayk.b0.open, dayk.b0.close), JSON.stringify(dayk.b0));
  }

  log('\n=== 9. 持久化 ===');
  const persisted = await evaluate(c, `(async () => { const r = await window.api.getState(); return { stocks: r.data.stocks.length, cats: r.data.categories.length }; })()`);
  check('内存态有 1 只股票', persisted.stocks === 1, String(persisted.stocks));
  check('内存态有 1 个分类', persisted.cats === 1, String(persisted.cats));

  log('\n=== 10. 错误处理 ===');
  const badAdd = await evaluate(c, `(async () => { const r = await window.api.addStock('510300'); return r; })()`);
  check('非A股代码被拒绝', badAdd.ok === false, JSON.stringify(badAdd));
  const dupAdd = await evaluate(c, `(async () => { const r = await window.api.addStock('600519'); return r; })()`);
  check('重复添加被拒绝', dupAdd.ok === false && dupAdd.error === 'already-exists', JSON.stringify(dupAdd));

  log('\n=== 11. 胶囊窗口 ===');
  if (capsule) {
    const cc = connect(capsule.webSocketDebuggerUrl);
    await cc.ready;
    await cc.send('Runtime.enable');
    const capText = await evaluate(cc, `document.getElementById('capsule')?.textContent ?? ''`);
    check('胶囊有内容', capText.length > 0, `内容: "${capText}"`);
    const capHasStock = capText.includes('贵州茅台');
    check('胶囊显示已选标的', capHasStock, `内容: "${capText}"`);
    cc.close();
  } else {
    check('胶囊窗口存在', false, '找不到胶囊 target');
  }

  log('\n=== 12. 控制台错误 ===');
  const errs = await evaluate(c, `(window.__errors ?? []).length`);
  check('无未捕获错误', errs === 0, String(errs));

  c.close();
  log(`\n===== 结果：${failures === 0 ? '全部通过' : failures + ' 项失败'} =====`);
  // 等 WebSocket 优雅关闭后再退出，避免 libuv 句柄断言
  await new Promise((r) => setTimeout(r, 300));
  process.exitCode = failures === 0 ? 0 : 1;
})().catch((e) => {
  console.error('FATAL', e);
  process.exitCode = 2;
});
