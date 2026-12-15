'use strict';

/**
 * 应用入口。编排：单实例锁 → 加载数据 → 建窗口 → 注册 IPC → 启动轮询。
 *
 * 行情取数全部在主进程：两个窗口共用一份缓存与退避状态，渲染层不发网络请求。
 */

const { app, ipcMain, dialog, Menu } = require('electron');
const { join } = require('node:path');

const { createStore } = require('./store.js');
const { createSearch } = require('./search.js');
const { fetchSnapshots } = require('./quotes.js');
const { fetchChart, createChartCache } = require('./kline.js');
const { createPoller } = require('./poller.js');
const { createAuctionRecorder } = require('./auction.js');
const { computePollIds: computePollIdsOf } = require('./scope.js');
const { createWindows } = require('./windows.js');
const { registerIpc } = require('./ipc.js');
const { IPC } = require('../shared/constants.js');

const ROOT = join(__dirname, '..', '..');
const RENDERER_DIR = join(ROOT, 'src', 'renderer');
const PRELOAD_PATH = join(ROOT, 'src', 'preload', 'preload.js');
const POOL_PATH = join(ROOT, 'assets', 'a-stocks.json');

// 单实例：第二次启动聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.error('[stock-watch] 未取得单实例锁，退出');
  app.quit();
} else {
  bootstrap();
}

// 主进程异常不要静默消失，至少留下痕迹
process.on('uncaughtException', (e) => console.error('[stock-watch][uncaught]', e));
process.on('unhandledRejection', (e) => console.error('[stock-watch][unhandled]', e));

function bootstrap() {
  // Windows 任务栏分组/图标缓存按 AppUserModelID 归并，不设会沿用 electron.exe 的图标
  if (process.platform === 'win32') app.setAppUserModelId('com.dsh.stockwatch');

  const logger = {
    info: (...a) => console.log('[stock-watch]', ...a),
    warn: (...a) => console.warn('[stock-watch]', ...a),
  };

  let store = null;
  let poller = null;
  let windows = null;

  app.on('second-instance', () => {
    try { windows?.showMain(); } catch { /* 窗口可能尚未创建 */ }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null); // 桌面看板不需要菜单栏

    const userData = app.getPath('userData');
    store = createStore({ filePath: join(userData, 'data.json'), logger });

    try {
      await store.load();
    } catch (e) {
      // schemaVersion 过高：拒绝加载并明确提示，不静默覆盖
      dialog.showErrorBox(
        '无法加载数据',
        `数据文件由更新版本的程序创建，当前版本无法安全读取。\n\n${e?.message ?? e}\n\n文件位置：${store.filePath}`,
      );
    }

    const search = createSearch({ poolPath: POOL_PATH, logger });
    // 启动后在后台预热标的池（约 7600 条，含拼音），首次输入搜索不再等读盘
    Promise.resolve().then(() => search.warm?.()).catch(() => {});

    // 轮询范围：当前自选页面 + 胶囊显示的标的（不是全部自选）
    const scope = { tab: 'all' };

    const computePollIds = () => computePollIdsOf(store.get(), scope.tab);

    windows = createWindows({
      preloadPath: PRELOAD_PATH,
      rendererDir: RENDERER_DIR,
      capsuleStatePath: join(userData, 'capsule-state.json'),
      trayIconPath: join(ROOT, 'assets', 'tray.png'),
      appIconPath: join(ROOT, 'assets', 'icon.png'),
      logger,
    });

    // 集合竞价 9:15–9:25 的快照价：分时接口不落库，只能在轮询时自行留存
    const auction = createAuctionRecorder();

    poller = createPoller({
      fetchQuotes: (ids) => fetchSnapshots(ids, { logger }),
      getIds: () => computePollIds(),
      onQuotes: (quotes) => {
        // 先记竞价点，再做广播：广播中途抛错也不影响采集
        try { auction.record(quotes); } catch (e) { logger.warn('竞价记录失败', e?.message); }
        // 广播状态而非裸行情：渲染层需要 status 才能正确渲染四态
        try {
          const { buildState } = require('./ipc.js');
          windows.broadcast(IPC.ON_STATE, buildState({ store, poller }));
        } catch (e) {
          logger.warn('状态广播失败', e?.message);
        }
      },
      logger,
    });
    poller.setPollMs(store.get().settings.pollMs);
    poller.setWindow(store.get().settings.pollWindow);

    const charts = createChartCache({ fetchChart });

    registerIpc({ ipcMain, store, poller, search, charts, windows, scope, auction, logger });

    // 可见性变化驱动轮询节奏
    windows.onEvent((kind) => {
      if (kind !== 'visibility') return;
      const v = windows.getVisibility();
      poller.setVisible(v.main, v.capsule);
    });

    windows.createMain();
    windows.createTray(); // 右下角常驻，主窗口关闭后靠它唤起

    // 胶囊按设置决定是否显示
    if (store.get().settings.capsule.enabled) {
      windows.createCapsule();
      windows.showCapsule();
    }

    poller.setVisible(windows.getVisibility().main, windows.getVisibility().capsule);
    poller.start();

    app.on('activate', () => {
      if (!windows.getMain()) windows.createMain();
      else windows.showMain();
    });
  });

  app.on('window-all-closed', () => {
    // 主窗口关闭已改为隐藏，这里只处理真正没有窗口可用的异常情况
    if (!windows?.isCapsuleVisible()) {
      // 有托盘时留在托盘，用户可从托盘退出
      if (!windows?.hasTray?.()) app.quit();
    }
  });

  app.on('before-quit', () => {
    windows?.markQuitting();
    windows?.destroyTray();
    try { poller?.stop(); } catch { /* 静默 */ }
    try { store?.close(); } catch { /* 静默 */ }
  });
}
