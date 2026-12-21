'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const AdmZip = require('adm-zip');

const { getStore, detectGameDir, resolveGameRoot, candidatesForGameDir, scanGameDirs } = require('./core/store');
const paths = require('./core/paths');
const versionsApi = require('./core/versions');
const launcher = require('./core/launcher');
const content = require('./core/content');
const download = require('./core/download');
const loaders = require('./core/loaders');
const linkup = require('./core/linkup');
const directnet = require('./core/directnet');
const relay = require('./core/relay');
const contenthub = require('./core/contenthub');
const auth = require('./core/auth');
const skinshop = require('./core/skinshop');
const updateApi = require('./core/update');
const memoryHint = require('./core/memory');
const appinfo = require('./core/appinfo');

const isDev = process.argv.includes('--dev');
const APP_ICON = path.join(__dirname, 'assets', 'icon.ico');
let mainWindow = null;
let splashWindow = null;

// 运行数据（配置/皮肤/日志/临时文件/联机工具）全部放到 D 盘，避免写入 C 盘用户目录
const DATA_ROOT = paths.dataRoot();
const TEMP_ROOT = path.join(DATA_ROOT, 'tmp');
try {
  fs.mkdirSync(TEMP_ROOT, { recursive: true });
  app.setPath('userData', DATA_ROOT);
  app.setPath('sessionData', DATA_ROOT);
  app.setPath('temp', TEMP_ROOT);
  process.env.TEMP = TEMP_ROOT;
  process.env.TMP = TEMP_ROOT;
} catch (err) {
  console.error(`无法使用数据目录 ${DATA_ROOT}，回退到系统默认目录`, err);
}

const gotLock = app.requestSingleInstanceLock();
let pendingDeepLink = '';
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    const link = (argv || []).find((item) => /^sscl:/i.test(item));
    if (link) handleDeepLink(link);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  pendingDeepLink = (process.argv || []).find((item) => /^sscl:/i.test(item)) || '';
}

// 邀请链接：sscl://join?code=XXXXXX（好友点链接直接进启动器并预填房间码）
function handleDeepLink(url) {
  let code = '';
  try {
    const parsed = new URL(url);
    code = parsed.searchParams.get('code') || parsed.pathname.replace(/^\/+/, '').split('/').pop() || '';
  } catch (_) {
    code = String(url || '').replace(/^sscl:\/\//i, '').split(/[/?]/).pop() || '';
  }
  code = String(code).toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!code) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    revealMain();
    sendEvent({ type: 'deeplink-join', code });
  } else {
    pendingDeepLink = `sscl://join?code=${code}`;
  }
}

function sendEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:event', payload);
}
linkup.setEmitter(sendEvent);
directnet.setEmitter(sendEvent);
relay.setEmitter(sendEvent);

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 620,
    height: 368,
    frame: false,
    transparent: true,
    resizable: false,
    show: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    center: true,
    hasShadow: true,
    icon: APP_ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true },
  });
  splashWindow.loadFile(path.join(__dirname, 'renderer', 'splash.html'), {
    query: { ver: app.getVersion() },
  });
  splashWindow.once('ready-to-show', () => splashWindow.show());
}

// 窗口尺寸：按"内容区"要 1280×800（useContentSize），屏幕放不下时才退到工作区大小。
// 以前写 area.width - 20，在 125% 缩放的机器上会变成 1038×646，玩家会以为窗口被缩小了。
function computeWindowSize(area) {
  const want = { width: 1280, height: 800 };
  const min = { width: 900, height: 560 };
  const width = Math.max(Math.min(want.width, area.width), Math.min(min.width, area.width));
  const height = Math.max(Math.min(want.height, area.height), Math.min(min.height, area.height));
  return {
    width: Math.round(width),
    height: Math.round(height),
    clamped: width < want.width || height < want.height,
  };
}

function createMainWindow() {
  const { screen } = require('electron');
  const display = screen.getPrimaryDisplay();
  const area = display.workAreaSize;
  const size = computeWindowSize(area);
  console.log(
    `[window] 屏幕工作区 ${area.width}×${area.height} DIP（缩放 ${Math.round((display.scaleFactor || 1) * 100)}%），窗口内容区 ${size.width}×${size.height}${size.clamped ? '（屏幕放不下 1280×800，已按工作区显示）' : ''}`,
  );
  mainWindow = new BrowserWindow({
    width: size.width,
    height: size.height,
    useContentSize: true,
    minWidth: Math.min(900, size.width),
    minHeight: Math.min(560, size.height),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    show: false,
    hasShadow: true,
    roundedCorners: true,
    title: 'SSCL',
    center: true,
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  // 标题固定是 SSCL：不让页面标题（历史模板里的未保存标记之类）改掉任务栏标题
  mainWindow.on('page-title-updated', (event) => event.preventDefault());

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (!splashWindow) revealMain();
    if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });
  });

  // 启动动画最长停留 5 秒，防止异常时窗口不显示
  setTimeout(revealMain, 5000);

  mainWindow.on('maximize', () => sendEvent({ type: 'window-state', maximized: true }));
  mainWindow.on('unmaximize', () => sendEvent({ type: 'window-state', maximized: false }));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function revealMain() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.destroy();
    splashWindow = null;
  }
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
    mainWindow.center();
    mainWindow.show();
    mainWindow.focus();
  }
}

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('com.sscl.launcher');
  // 注册 sscl:// 协议，邀请链接才能唤起启动器（安装版由安装器写注册表，这里兜底）
  try {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('sscl', process.execPath, [path.resolve(process.argv[1])]);
    } else {
      app.setAsDefaultProtocolClient('sscl');
    }
  } catch (err) {
    console.warn('注册 sscl 协议失败', err.message);
  }
  if (getStore().get('splash') === false) createMainWindow();
  else {
    createSplash();
    createMainWindow();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
  relay.setConfig(getStore().get('linkup.relay') || {});
  download.setConfig(getStore().get('download') || {});
  try {
    const migrated = content.migrateIsolation(gameDir());
    if (migrated.length) console.log(`已标记版本隔离: ${migrated.join(', ')}`);
  } catch (err) {
    console.warn('版本隔离标记迁移失败', err.message);
  }
  setTimeout(autoLoginOnStart, 1500);
  // 上次被强杀/崩溃时留下的 java：父进程已经没了，先清掉再让玩家玩，避免"实例被占用"
  setTimeout(() => {
    try {
      const killed = launcher.killOrphansSync(gameDir());
      if (killed > 0) {
        console.log(`[cleanup] 已清理 ${killed} 个上次残留的游戏进程`);
        sendEvent({ type: 'orphans-cleaned', count: killed });
        getStore().pushNotification({
          title: '已清理残留游戏进程',
          body: `发现 ${killed} 个上次没关掉的游戏进程（父进程已退出），已结束，存档目录不再被占用`,
          kind: 'info',
        });
      }
    } catch (err) {
      console.warn('清理残留进程失败', err.message);
    }
  }, 1200);
  // 启动时就带着邀请链接（双击 sscl:// 链接冷启动）时，等界面加载完再派发
  if (pendingDeepLink) {
    const link = pendingDeepLink;
    pendingDeepLink = '';
    const flush = () => setTimeout(() => handleDeepLink(link), 1200);
    if (mainWindow) mainWindow.webContents.once('did-finish-load', flush);
  }
});

app.on('window-all-closed', () => {
  linkup.dispose();
  directnet.dispose();
  relay.dispose();
  // 关窗口后别把 java 留在后台占内存：整棵进程树一起结束，再按命令行兜一遍
  launcher.stopAll(gameDir());
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  linkup.dispose();
  directnet.dispose();
  relay.dispose();
  launcher.stopAll(gameDir());
  // 未勾选"记住账号"时退出即清空令牌
  if (getStore().get('auth.remember') === false) clearSession();
});

/* ------------------------------- helpers ------------------------------- */

function gameDir() {
  const store = getStore();
  // 容忍"选了 .minecraft 上一级"的情况，自动落到真正有 versions 的那一层
  const dir = resolveGameRoot(store.get('gameDir') || detectGameDir());
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (_) {
      /* ignore */
    }
  }
  return dir;
}

// 目录里有几个版本实例（损坏的也算，玩家在界面上能看到它）
function versionCountOf(dir) {
  try {
    return fs.readdirSync(path.join(dir, 'versions'), { withFileTypes: true }).filter((e) => e.isDirectory()).length;
  } catch (_) {
    return 0;
  }
}

// 版本列表里实际会显示的实例数：目录扫描和首页/版本页用同一个数字，避免"12 个实例"和"9 个版本"打架
function versionListCount(dir) {
  try {
    return versionsApi.scanVersions(dir).length;
  } catch (_) {
    return versionCountOf(dir);
  }
}

function ok(data) {
  return { ok: true, data };
}

function fail(err) {
  return { ok: false, error: err && err.message ? err.message : String(err) };
}

function wrap(fn) {
  return async (event, payload) => {
    try {
      return ok(await fn(payload || {}));
    } catch (err) {
      console.error('IPC 出错', err);
      return fail(err);
    }
  };
}

function skinDir() {
  const dir = path.join(gameDir(), 'skins');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function logsDir() {
  const dir = path.join(gameDir(), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// 启动器自己的日志集中放在数据目录里，一次启动一个文件，启动器阶段 + 游戏 stdout 都在同一条时间线上
function sessionsDir() {
  const dir = path.join(DATA_ROOT, 'logs', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function stamp() {
  const now = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

function sessionFileName(versionId) {
  const safeId = String(versionId).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `session-${day}-${safeId}.log`;
}

// 让"切到后台不暂停"可选，并且永远先备份玩家的 options.txt
function patchPauseOnLostFocus(gameRoot, enabled) {
  if (!enabled) return { changed: false, reason: 'disabled' };
  const file = path.join(gameRoot, 'options.txt');
  try {
    if (!fs.existsSync(file)) return { changed: false, reason: 'no-options' };
    const raw = fs.readFileSync(file, 'utf8');
    if (/^pauseOnLostFocus:false\s*$/m.test(raw)) return { changed: false, reason: 'already-off' };
    const backup = `${file}.sscl-backup`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
    const next = /^pauseOnLostFocus:/m.test(raw)
      ? raw.replace(/^pauseOnLostFocus:.*$/m, 'pauseOnLostFocus:false')
      : `${raw.replace(/\s*$/, '')}\npauseOnLostFocus:false\n`;
    fs.writeFileSync(file, next, 'utf8');
    return { changed: true, backup };
  } catch (err) {
    return { changed: false, reason: err.message };
  }
}

// 当前生效的模组目录（隔离实例走 versions/<id>/mods），联机时用于比对模组清单
function modsDirFor(versionId) {
  const id = versionId || getStore().get('lastVersionId') || '';
  try {
    if (id && content.isIsolated(gameDir(), id)) {
      return path.join(gameDir(), 'versions', id, 'mods');
    }
  } catch (_) {
    /* ignore */
  }
  return path.join(gameDir(), 'mods');
}

// 只数 jar 数量，不解析内容，用于"我看到了 N 个模组"这类即时确认
function countJars(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => /\.jar$/i.test(name) && !/\.jar\.disabled$/i.test(name)).length;
  } catch (_) {
    return 0;
  }
}

let lastLogFile = '';
let loaderTask = null;
const missingCache = new Map();
// 玩家自己点了"停止游戏"：退出时不该弹崩溃提示
const intentionalStops = new Set();

// 游戏崩溃时会在实例目录（或 .minecraft）下写 crash-reports，退出时顺手找出来。
// 隔离实例写在 versions/<id>/crash-reports，共用实例写在根目录，两处都要找。
function latestCrashReport(roots, since) {
  const dirs = [].concat(roots || []).filter(Boolean);
  let files = [];
  for (const rootDir of dirs) {
    const dir = path.join(rootDir, 'crash-reports');
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.toLowerCase().endsWith('.txt')) continue;
        const full = path.join(dir, name);
        const stats = fs.statSync(full);
        if (since && stats.mtimeMs < since - 5000) continue;
        files.push({ path: full, name, time: stats.mtimeMs });
      }
    } catch (_) {
      /* 这个目录没有崩溃报告 */
    }
  }
  files = files.sort((a, b) => b.time - a.time);
  if (!files.length) return null;
  const latest = files[0];
  let headline = '';
  try {
    const text = fs.readFileSync(latest.path, 'utf8').split(/\r?\n/).slice(0, 12);
    headline = text.find((line) => line.startsWith('Description:')) || text.find((line) => line.trim()) || '';
    headline = headline.replace(/^Description:\s*/, '').slice(0, 160);
  } catch (_) {
    /* ignore */
  }
  return { ...latest, headline };
}

// 离线安装包在 .minecraft 里放一个说明文件，告诉启动器自带的是哪个实例/哪个 MC 版本
function readBundle() {
  try {
    const file = path.join(gameDir(), '.sscl-bundle.json');
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const data = JSON.parse(text);
    if (!data || !data.versionId) return null;
    return data;
  } catch (_) {
    return null;
  }
}

// 资源文件（assets）是否齐全：没索引直接算缺失；有索引就按 hash 抽查 objects
function assetStatus(dir, mcVersion) {
  try {
    const jsonPath = path.join(dir, 'versions', mcVersion, `${mcVersion}.json`);
    const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const indexId = (json.assetIndex && json.assetIndex.id) || json.assets || '';
    const indexFile = path.join(dir, 'assets', 'indexes', `${indexId}.json`);
    if (!indexId || !fs.existsSync(indexFile)) return { total: 0, missing: -1, indexId };
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    const objects = Object.values(index.objects || {});
    let missing = 0;
    for (const obj of objects) {
      const sub = obj.hash.slice(0, 2);
      if (!fs.existsSync(path.join(dir, 'assets', 'objects', sub, obj.hash))) missing += 1;
    }
    return { total: objects.length, missing, indexId };
  } catch (_) {
    return { total: 0, missing: -1, indexId: '' };
  }
}

// 盯游戏自己的 latest.log：
//   1. 只读本次启动之后新写入的内容（否则会读到上次的日志，2 秒就误报"已进入游戏"）；
//   2. 把每一行都并入会话日志（时间线只在一个文件里，不用再对着两个文件看）；
//   3. 一路跟到进存档：主菜单可交互、以及之后"正在进入存档 N%"。
function startLogPump(rootDir, versionId, options = {}) {
  const file = path.join(rootDir, 'logs', 'latest.log');
  const launchTime = options.since || Date.now();
  const minDelay = options.minDelay == null ? 6000 : options.minDelay;
  const writeLog = options.writeLog || (() => {});
  const quickPlay = options.quickPlay || '';
  const deadline = launchTime + 30 * 60 * 1000; // 一直跟到退出，最长 30 分钟
  let base = -1;
  let carry = '';
  let sawSession = false;
  let soundReady = false;
  let atlasReady = false;
  let createdCount = 0;
  let readyAt = 0;
  let readySent = false;
  let worldLoading = false;
  let worldDone = false;
  let lastStage = '';
  let lastProgress = -1;
  let finished = false;
  const stop = () => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
  };
  const notifyStage = (detail) => {
    if (detail === lastStage) return;
    lastStage = detail;
    sendEvent({ type: 'launch-stage', versionId, stage: 'boot', text: detail, detail: '' });
  };
  const timer = setInterval(() => {
    if (finished) return;
    if (Date.now() > deadline) {
      stop();
      return;
    }
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch (_) {
      return; // 游戏还没开始写日志
    }
    if (base < 0) base = stat.mtimeMs < launchTime - 1000 ? stat.size : 0;
    if (stat.size < base) {
      base = 0; // 日志被重写（新一次会话）
      carry = '';
    }
    if (stat.size === base) return;
    let chunk = '';
    try {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(stat.size - base);
      fs.readSync(fd, buf, 0, buf.length, base);
      fs.closeSync(fd);
      chunk = buf.toString('utf8');
    } catch (_) {
      return;
    }
    base = stat.size;
    const lines = (carry + chunk).split(/\r?\n/);
    carry = lines.pop() || '';
    for (const line of lines) {
      if (!line) continue;
      writeLog(`[game] ${line}`);
      if (/Setting user:|Backend library: LWJGL/i.test(line)) sawSession = true;
      if (/Sound engine started/i.test(line)) soundReady = true;
      if (/Created: \d+x\d+(?:x\d+)?\s+\S*atlas/i.test(line)) atlasReady = true;
      if (/Created: /.test(line)) createdCount += 1;

      // 进存档阶段：内置服务器启动 → 生成地形 N% → 加载完成
      // 游戏日志可能被汉化（"准备生成区域中：0%"）也可能保留英文，两种都要认
      const spawn = line.match(/Preparing spawn area:\s*(\d+)%/i) || line.match(/准备生成区域中[:：]\s*(\d+)%/);
      if (spawn) {
        worldLoading = true;
        const progress = Number(spawn[1]);
        if (progress !== lastProgress) {
          lastProgress = progress;
          sendEvent({
            type: 'launch-stage',
            versionId,
            stage: 'world',
            text: `正在进入存档 · 生成地形 ${progress}%`,
            progress,
          });
        }
      }
      if (/Starting integrated minecraft server|正在启动内置服务器/i.test(line)) {
        sendEvent({ type: 'launch-world', versionId, phase: 'loading', text: '正在启动内置服务器' });
      }
      // 只有真的在进存档之后才算"进档完成"：主菜单加载配方时也有 "Loaded 1399 advancements"
      if (worldLoading && /Loaded \d+ advancements|Saving chunks|Started serving|joined the game|加入了游戏|已加载 \d+ 个进度/i.test(line)) {
        if (!worldDone) {
          worldDone = true;
          sendEvent({ type: 'launch-world', versionId, phase: 'ready', text: '已进入存档' });
        }
      }
    }
    const elapsed = Date.now() - launchTime;
    if (!readySent) {
      if (sawSession && !soundReady) notifyStage(`游戏已接管日志，正在初始化渲染（${Math.round(elapsed / 1000)} 秒）`);
      else if (soundReady && !atlasReady) notifyStage('声音引擎已就绪，正在加载材质与界面');
      const condReady = sawSession && soundReady && (atlasReady || createdCount >= 4) && elapsed >= minDelay;
      if (condReady) {
        if (!readyAt) readyAt = Date.now();
        if (Date.now() - readyAt >= 1500) {
          readySent = true;
          sendEvent({ type: 'launch-ready', versionId, quickPlay });
          notifyStage(quickPlay ? `已进入游戏，正在进入存档「${quickPlay}」` : '已进入主界面，选存档后会自动显示进档进度');
        }
      }
    }
    // 游戏退出后停：进程不在了就不用再读
    if (!launcher.runningIds().includes(versionId) && !worldLoading) stop();
  }, 700);
  return stop;
}


function listSkins() {  const dirs = [skinDir(), path.join(app.getPath('userData'), 'skins')];
  const seen = new Set();
  const list = [];
  for (const dir of dirs) {
    try {
      for (const file of fs.readdirSync(dir)) {
        if (!/\.png$/i.test(file)) continue;
        const full = path.join(dir, file);
        if (seen.has(full)) continue;
        seen.add(full);
        const stats = fs.statSync(full);
        list.push({ name: file.replace(/\.png$/i, ''), path: full, size: stats.size, mtime: stats.mtimeMs });
      }
    } catch (_) {
      /* ignore */
    }
  }
  return list.sort((a, b) => b.mtime - a.mtime);
}

/* ------------------------------ 账户 / 登录 ------------------------------ */

function accountInfo() {
  const store = getStore();
  const account = store.get('account') || {};
  const tokens = store.get('auth') || {};
  return {
    name: account.name || 'Steve',
    uuid: account.uuid || '',
    type: account.type === 'msa' ? 'msa' : 'offline',
    skin: account.skin || '',
    skinUrl: String(account.skinUrl || '').replace(/^http:\/\//i, 'https://'),
    skinVariant: account.skinVariant || 'classic',
    expiresAt: tokens.expiresAt || 0,
    xuid: tokens.xuid || '',
    remember: tokens.remember !== false,
  };
}

function saveLogin(result) {
  getStore().patch({
    auth: {
      kind: 'msa',
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresAt: result.expiresAt || 0,
      xuid: result.xuid || '',
    },
    account: {
      name: result.name,
      uuid: result.uuid,
      type: 'msa',
      skinUrl: result.skinUrl || '',
      skinVariant: result.skinVariant || 'classic',
    },
  });
  sendEvent({ type: 'account-changed' });
}

// 返回可用的正版 token，必要时用 refresh_token 续期
async function ensureMinecraftToken() {
  const store = getStore();
  const tokens = store.get('auth') || {};
  if (tokens.kind !== 'msa' || !tokens.refreshToken) {
    throw new Error('正版登录信息已丢失，请重新登录微软账号');
  }
  if (tokens.accessToken && tokens.expiresAt - Date.now() > 5 * 60 * 1000) return tokens;
  const fresh = await auth.refreshLogin(tokens.refreshToken);
  saveLogin(fresh);
  return getStore().get('auth');
}

// 清空登录态（退出登录 / 不记住账号时使用）
function clearSession() {
  getStore().patch({
    auth: { kind: 'offline', accessToken: '', refreshToken: '', expiresAt: 0, xuid: '' },
    account: { type: 'offline', uuid: '', skinUrl: '' },
  });
  sendEvent({ type: 'account-changed' });
}

// 启动时用 refresh_token 静默续期，实现"授权一次，之后自动登录"
async function autoLoginOnStart() {
  const account = getStore().get('account') || {};
  const tokens = getStore().get('auth') || {};
  if (account.type !== 'msa' || tokens.kind !== 'msa' || !tokens.refreshToken) return;
  if (tokens.remember === false) {
    clearSession();
    return;
  }
  try {
    if (tokens.accessToken && tokens.expiresAt - Date.now() > 5 * 60 * 1000) {
      // token 还有效，只刷新一次档案以同步皮肤
      const profile = await auth.fetchProfile(tokens.accessToken);
      const skin = auth.pickSkin(profile);
      getStore().patch({
        account: { ...getStore().get('account'), name: profile.name, skinUrl: skin.url, skinVariant: skin.variant },
      });
      sendEvent({ type: 'account-changed' });
      sendEvent({ type: 'auth:auto', name: profile.name, refreshed: false });
      return;
    }
    const fresh = await auth.refreshLogin(tokens.refreshToken);
    saveLogin(fresh);
    sendEvent({ type: 'auth:auto', name: fresh.name, refreshed: true });
  } catch (err) {
    console.error('自动登录失败', err.message);
    getStore().pushNotification({ title: '自动登录失败', body: `${err.message}，请重新登录微软账号`, kind: 'warn' });
    sendEvent({ type: 'notifications-changed' });
  }
}



/* -------------------------------- IPC ---------------------------------- */

const handlers = {
  'app:info': wrap(() => {
    const store = getStore();
    const mine = new Set(launcher.status().map((item) => item.pid));
    // 这里用缓存结果，首页首屏不为查进程而卡住；界面随后会用 processes:list 补一次
    const external = launcher.cachedGameProcesses(gameDir()).filter((p) => !mine.has(p.pid));
    return {
      version: app.getVersion(),
      gameDir: gameDir(),
      gameDirPrev: store.get('gameDirPrev') || '',
      userData: app.getPath('userData'),
      platform: `${process.platform} ${os.arch()}`,
      hostname: os.hostname(),
      totalMem: Math.round(os.totalmem() / 1024 / 1024),
      store: store.data,
      running: launcher.runningIds(),
      external,
      ips: linkup.localIPv4List(),
    };
  }),
  'app:minimize': wrap(() => {
    if (mainWindow) mainWindow.minimize();
    return true;
  }),
  'app:toggle-maximize': wrap(() => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  }),
  'app:close': wrap(() => {
    if (mainWindow) mainWindow.close();
    return true;
  }),
  'app:open-external': wrap(({ url }) => shell.openExternal(url)),
  'app:open-path': wrap(({ target }) => shell.openPath(target)),
  'app:reveal': wrap(({ target }) => shell.showItemInFolder(target)),

  'settings:get': wrap(() => ({ ...getStore().data, version: app.getVersion() })),
  'settings:patch': wrap((patch) => getStore().patch(patch)),
  'settings:choose-dir': wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    return { canceled: false, path: res.filePaths[0] };
  }),
  'settings:choose-file': wrap(async ({ filters, title } = {}) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: filters || [{ name: '可执行文件', extensions: ['exe'] }],
      title,
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    return { canceled: false, path: res.filePaths[0] };
  }),
  'settings:detect-game-dir': wrap(() => ({ detected: detectGameDir(), current: gameDir() })),

  /* --------------------------- 游戏目录：显式可见地切换 --------------------------- */
  // 首次启动：扫描本机能找到的所有游戏目录，让玩家自己选一次（之后不再自动切换）
  'game:scan-dirs': wrap(() => {
    const current = gameDir();
    const lastVersionId = getStore().get('lastVersionId') || '';
    return {
      current,
      picked: Boolean(getStore().get('gameDirPickedAt')),
      dirs: scanGameDirs().map((item) => ({
        ...item,
        count: versionListCount(item.path),
        current: path.resolve(item.path) === path.resolve(current),
        hasLast: Boolean(lastVersionId) && fs.existsSync(path.join(item.path, 'versions', lastVersionId)),
      })),
    };
  }),
  // 玩家选定目录：记住选择，之后启动器不再自己换目录
  'game:choose-dir': wrap(({ dir }) => {
    if (!dir) throw new Error('没有指定目录');
    const dest = resolveGameRoot(dir);
    if (!fs.existsSync(dest)) throw new Error(`这个目录不存在：${dest}`);
    const before = { path: gameDir(), count: versionListCount(gameDir()) };
    const patch = {
      gameDir: dest,
      gameDirPicked: true,
      gameDirPickedAt: Date.now(),
      gameDirAutoNote: '',
    };
    // 选的就是当前目录时不要污染「恢复上一次」
    if (path.resolve(dest) !== path.resolve(before.path)) patch.gameDirPrev = before.path;
    getStore().patch(patch);
    missingCache.clear();
    return { changed: path.resolve(dest) !== path.resolve(before.path), before, after: { path: dest, count: versionListCount(dest) } };
  }),
  // 当前目录、上一次目录、其它探测到的目录（各自有几个版本），界面拿去直接展示
  'game:dirs': wrap(() => {
    const current = gameDir();
    const prev = getStore().get('gameDirPrev') || '';
    const lastVersionId = getStore().get('lastVersionId') || '';
    const info = (dir) => {
      if (!dir) return null;
      const root = resolveGameRoot(dir);
      const entry = { path: root, count: versionListCount(root), exists: fs.existsSync(root) };
      try {
        entry.hasLast = Boolean(lastVersionId) && fs.existsSync(path.join(root, 'versions', lastVersionId));
      } catch (_) {
        entry.hasLast = false;
      }
      try {
        entry.newest = fs
          .readdirSync(path.join(root, 'versions'), { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .reduce((acc, e) => Math.max(acc, fs.statSync(path.join(root, 'versions', e.name)).mtimeMs), 0);
      } catch (_) {
        entry.newest = 0;
      }
      return entry;
    };
    const others = [];
    for (const candidate of candidatesForGameDir()) {
      const root = resolveGameRoot(candidate);
      const resolved = path.resolve(root);
      if (resolved === path.resolve(current)) continue;
      if (prev && resolved === path.resolve(prev)) continue;
      const count = versionCountOf(root);
      if (count <= 0) continue;
      if (others.some((item) => path.resolve(item.path) === resolved)) continue;
      others.push(info(root));
    }
    others.sort((a, b) => b.count - a.count);
    const previous = prev && fs.existsSync(prev) ? { path: prev, count: versionListCount(prev) } : null;
    // 首页建议：优先"上次玩的实例在那边"，其次"那边有刚装的更新实例"
    const currentInfo = info(current);
    const pool = [...others];
    if (previous) pool.push({ ...info(previous.path), isPrev: true });
    const suggest =
      pool.find((item) => item.hasLast) ||
      pool
        .filter((item) => item.newest > (currentInfo.newest || 0) + 60000)
        .sort((a, b) => b.newest - a.newest)[0] ||
      null;
    return {
      current: currentInfo,
      previous,
      others,
      suggest: suggest ? { path: suggest.path, count: suggest.count, hasLast: suggest.hasLast, isPrev: Boolean(suggest.isPrev) } : null,
      picked: getStore().get('gameDirPicked') === true,
      autoNote: getStore().get('gameDirAutoNote') || '',
    };
  }),
  // 切换前把"从哪来、到哪去、各有多少版本"一起返回，界面弹确认框用真实数据
  'game:dir-info': wrap(({ dir }) => {
    if (!dir) throw new Error('没有指定目录');
    const root = resolveGameRoot(dir);
    return { path: root, count: versionListCount(root), exists: fs.existsSync(root) };
  }),
  'game:switch-dir': wrap(({ dir }) => {
    if (!dir) throw new Error('没有指定目录');
    const before = { path: gameDir(), count: versionListCount(gameDir()) };
    const dest = resolveGameRoot(dir);
    const after = { path: dest, count: versionListCount(dest) };
    if (path.resolve(dest) === path.resolve(before.path)) return { changed: false, before, after };
    if (!fs.existsSync(dest)) throw new Error(`这个目录不存在：${dest}`);
    getStore().patch({ gameDir: dest, gameDirPrev: before.path, gameDirPicked: true, gameDirPickedAt: Date.now() });
    missingCache.clear();
    return { changed: true, before, after };
  }),
  // 切错了能一键回到上一次的目录
  'game:restore-dir': wrap(() => {
    const prev = getStore().get('gameDirPrev') || '';
    if (!prev) throw new Error('没有可以恢复的上一次目录');
    if (!fs.existsSync(prev)) throw new Error(`上一次的目录已经不在了：${prev}`);
    const before = { path: gameDir(), count: versionListCount(gameDir()) };
    const dest = resolveGameRoot(prev);
    getStore().patch({ gameDir: dest, gameDirPrev: before.path });
    missingCache.clear();
    return { changed: true, before, after: { path: dest, count: versionListCount(dest) } };
  }),

  /* --------------------- 离线安装包首次启动向导 --------------------- */
  'setup:status': wrap(() => {
    const bundle = readBundle();
    const settings = getStore().data;
    const dir = gameDir();
    const versionId = (bundle && bundle.versionId) || '';
    const mcVersion = (bundle && bundle.mcVersion) || '';
    let missingLibs = 0;
    if (versionId) {
      try {
        const built = launcher.buildLaunch(dir, versionId, { settings, account: {}, skipNatives: true });
        missingLibs = built.missing.length;
      } catch (_) {
        missingLibs = -1;
      }
    }
    const assets = mcVersion ? assetStatus(dir, mcVersion) : { total: 0, missing: -1 };
    return {
      needed: Boolean(bundle) && settings.setupDone !== true,
      bundle: bundle ? { versionId, mcVersion } : null,
      gameDir: dir,
      missingLibs,
      assetsTotal: assets.total,
      assetsMissing: assets.missing,
      javaReady: launcher.detectJava().length > 0,
      nickname: (settings.account && settings.account.name) || 'Steve',
      versionCount: versionsApi.scanVersions(dir).length,
    };
  }),
  'setup:run': wrap(async () => {
    const bundle = readBundle();
    if (!bundle) throw new Error('这个安装目录里没有自带整合包，跳过首次安装');
    const dir = gameDir();
    const push = (payload) => sendEvent({ type: 'setup-progress', ...payload });
    let failed = 0;
    push({ phase: 'libs', label: '正在检查游戏依赖库（Java 运行所需）', done: 0, total: 0 });
    const libs = await download.repairVersion(dir, bundle.versionId, {
      onProgress: (p) => push({ phase: 'libs', ...p }),
      onLog: (line) => push({ phase: 'libs', log: line }),
    });
    failed += libs.failed || 0;
    push({ phase: 'assets', label: '正在下载游戏资源（材质、音效、语言）', done: 0, total: 0 });
    const assets = await download.installVersion(dir, bundle.mcVersion, {
      includeAssets: true,
      onProgress: (p) => push({ phase: 'assets', ...p }),
      onLog: (line) => push({ phase: 'assets', log: line }),
    });
    failed += assets.failed || 0;
    missingCache.clear();
    const status = assetStatus(dir, bundle.mcVersion);
    return { failed, assetsMissing: status.missing, assetsTotal: status.total };
  }),
  'setup:retry': wrap(async () => {
    const bundle = readBundle();
    if (!bundle) throw new Error('没有可重试的安装任务');
    const push = (payload) => sendEvent({ type: 'setup-progress', ...payload });
    push({ phase: 'libs', label: '正在重试失败的依赖文件', done: 0, total: 0 });
    const libs = await download.retryFailed(bundle.versionId, {
      onProgress: (p) => push({ phase: 'libs', ...p }),
      onLog: (line) => push({ phase: 'libs', log: line }),
    });
    push({ phase: 'assets', label: '正在重试失败的资源文件', done: 0, total: 0 });
    const assets = await download.retryFailed(bundle.mcVersion, {
      onProgress: (p) => push({ phase: 'assets', ...p }),
      onLog: (line) => push({ phase: 'assets', log: line }),
    });
    missingCache.clear();
    const status = assetStatus(gameDir(), bundle.mcVersion);
    return { failed: (libs.failed || 0) + (assets.failed || 0), assetsMissing: status.missing, assetsTotal: status.total };
  }),
  'setup:finish': wrap(({ nickname }) => {
    const name = String(nickname || '').trim() || 'Steve';
    getStore().patch({
      setupDone: true,
      account: {
        ...getStore().get('account'),
        name,
        uuid: '',
        type: 'offline',
        skinUrl: '',
        skinVariant: 'classic',
      },
      auth: { kind: 'offline', accessToken: '', refreshToken: '', expiresAt: 0, xuid: '', remember: true },
    });
    getStore().pushNotification({ title: '安装完成', body: `已用离线昵称 ${name} 准备好，可以开始游戏了`, kind: 'success' });
    sendEvent({ type: 'notifications-changed' });
    return { nickname: name };
  }),


  // 玩家把整合包放在启动器旁边却看不到时的兜底提示：告诉他探测到了哪个目录、有几个版本
  'game:dir-hint': wrap(() => {
    const current = gameDir();
    const detected = resolveGameRoot(detectGameDir());
    const count = (dir) => {
      try {
        return fs.readdirSync(path.join(dir, 'versions'), { withFileTypes: true }).filter((e) => e.isDirectory()).length;
      } catch (_) {
        return 0;
      }
    };
    return {
      current,
      currentCount: count(current),
      detected,
      detectedCount: count(detected),
      same: path.resolve(current) === path.resolve(detected),
      suggest: path.resolve(current) !== path.resolve(detected) && count(detected) > count(current),
    };
  }),

  'versions:list': wrap(async () => {
    const dir = gameDir();
    const settings = getStore().data;
    const running = launcher.status();
    const mine = new Set(running.map((item) => item.pid));
    let external = [];
    try {
      external = (await launcher.listGameProcesses(dir)).filter((p) => !mine.has(p.pid));
    } catch (_) {
      external = [];
    }
    const list = versionsApi.scanVersions(dir);
    return list.map((info) => {
      const modCount = info.corrupted ? 0 : countJars(info.modsDir);
      const runningNow = running.some((item) => item.id === info.id);
      const externalNow = external.find((p) => p.versionId === info.id) || null;
      if (info.corrupted) return { ...info, modCount, running: runningNow, external: externalNow };
      // 用合并后的完整版本描述算一遍缺失依赖，界面可以直接提示"缺 N 个依赖"
      let mtime = 0;
      try {
        mtime = fs.statSync(info.jsonPath).mtimeMs;
      } catch (_) {
        /* ignore */
      }
      const key = `${info.id}|${info.jsonPath}|${mtime}`;
      let cached = missingCache.get(key);
      if (!cached) {
        try {
          const built = launcher.buildLaunch(dir, info.id, { settings, account: {}, skipNatives: true });
          cached = { missing: built.missing || [], clientJar: built.clientJar };
        } catch (err) {
          cached = { missing: [], clientJar: '', error: err.message };
        }
        missingCache.set(key, cached);
      }
      return {
        ...info,
        missing: cached.missing,
        missingCount: cached.missing.length,
        clientJar: cached.clientJar,
        missingError: cached.error || '',
        modCount,
        running: runningNow,
        external: externalNow,
      };
    });
  }),

  // 切换版本隔离：给这个版本一个独立的 mods/存档目录，或者改回和其他版本共用
  'versions:isolate': wrap(({ id, isolated }) => {
    const versionDir = path.join(gameDir(), 'versions', id);
    if (!fs.existsSync(versionDir)) throw new Error(`找不到版本 ${id}`);
    let jsonPath = versionsApi.findVersionJson(versionDir, id);
    if (!jsonPath) throw new Error(`版本 ${id} 没有 json，无法切换隔离`);
    let json;
    try {
      json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch (err) {
      throw new Error(`版本 JSON 无法解析：${err.message}`);
    }
    json.ssclGameDir = isolated ? 'version' : 'root';
    fs.writeFileSync(jsonPath, JSON.stringify(json, null, 2), 'utf8');

    let copied = 0;
    if (isolated) {
      // 打开隔离时把根目录 mods 里的模组复制过去，否则"独立"之后整合包就空了
      const target = path.join(versionDir, 'mods');
      const source = path.join(gameDir(), 'mods');
      try {
        fs.mkdirSync(target, { recursive: true });
        for (const name of fs.readdirSync(source)) {
          if (!/\.jar(\.disabled)?$/i.test(name)) continue;
          const dest = path.join(target, name);
          if (fs.existsSync(dest)) continue;
          fs.copyFileSync(path.join(source, name), dest);
          copied += 1;
        }
      } catch (_) {
        /* ignore */
      }
    }
    missingCache.clear();
    return {
      id,
      isolated: content.isIsolated(gameDir(), id),
      copied,
      modsDir: content.resolveDir(gameDir(), 'mods', id),
      modCount: countJars(content.resolveDir(gameDir(), 'mods', id)),
    };
  }),

  'content:count': wrap(({ kind = 'mods', versionId }) => {
    const dir = content.resolveDir(gameDir(), kind, versionId);
    return { dir, count: countJars(dir), versionId: versionId || '' };
  }),

  'versions:doctor': wrap(({ id }) => {
    const dir = gameDir();
    try {
      const built = launcher.buildLaunch(dir, id, { settings: getStore().data, account: {}, skipNatives: true });
      return {
        id,
        missing: built.missing,
        missingCount: built.missing.length,
        javaRequired: built.javaRequired,
        gameRoot: built.gameRoot,
        clientJar: built.clientJar,
        memory: built.memory,
        memoryNotes: built.memoryNotes,
        corrupted: false,
      };
    } catch (err) {
      return { id, missing: [], missingCount: 0, corrupted: Boolean(err.message.includes('损坏')), error: err.message };
    }
  }),
  'versions:repair': wrap(async ({ id }) => {
    const result = await download.repairVersion(gameDir(), id, {
      onProgress: (p) => sendEvent({ type: 'download-progress', id, ...p }),
      onLog: (line) => sendEvent({ type: 'download-log', id, line }),
    });
    missingCache.clear();
    if (result.failed) {
      getStore().pushNotification({ title: '依赖补全未完成', body: `${id} 还有 ${result.failed} 个文件失败`, kind: 'warn' });
    } else {
      getStore().pushNotification({ title: '依赖已补全', body: `${id} 的依赖文件已就绪`, kind: 'success' });
    }
    sendEvent({ type: 'notifications-changed' });
    return result;
  }),
  'versions:detail': wrap(({ id }) => {
    const { info, json, dir } = versionsApi.resolveVersion(gameDir(), id);
    return {
      info: { ...info, raw: undefined },
      json: { id: json.id, mainClass: json.mainClass, type: json.type, javaVersion: json.javaVersion, assets: json.assets },
      dir,
      isolated: content.isIsolated(gameDir(), id),
      gameRoot: content.versionRoot(gameDir(), id),
      modsDir: path.join(content.versionRoot(gameDir(), id), 'mods'),
      javaRequired: info.javaRequired,
    };
  }),
  'versions:launch': wrap(async ({ id }) => {
    const store = getStore();
    const settings = store.data;
    // 已经有一个进程在跑时先拦住，避免"强退后再点没反应"
    if (launcher.status().some((item) => item.id === id)) {
      throw new Error(`${id} 已经在运行中，先点「停止游戏」再启动（不用关启动器重开）`);
    }
    // 强退启动器后游戏可能还在后台跑：这种"外部进程"不在内存表里，
    // 光靠 launcher.status() 拦不住，会双开并让存档被 session.lock 占住。
    const minePids = new Set(launcher.status().map((item) => item.pid));
    let externalClash = null;
    try {
      const external = (await launcher.listGameProcesses(gameDir())).filter((p) => !minePids.has(p.pid));
      externalClash = external.find((p) => p.versionId === id || (!p.isolated && !p.versionId)) || null;
    } catch (_) {
      /* 拿不到进程列表就不拦，按老逻辑走 */
    }
    if (externalClash) {
      throw new Error(
        `检测到 ${externalClash.versionId || id} 已经在后台运行（PID ${externalClash.pid}，不是这次启动器的进程）。` +
          '先把那个游戏窗口关掉；如果窗口已经找不到了，点下面的「结束这个进程」。结束之后等 5–10 秒再启动，存档不会被写坏。',
      );
    }
    // 内存填错（多打一个零之类）时先拦下来，别让游戏窗口闪一下就没了
    const totalMB = Math.round(os.totalmem() / 1024 / 1024);
    const memSetting = settings.memoryAuto ? memoryHint.recommend() : settings.memory || {};
    const maxMem = Number(memSetting.max);
    if (Number.isFinite(maxMem) && maxMem > totalMB) {
      throw new Error(
        `最大内存填了 ${maxMem} MB，超过你电脑的可用内存（本机共 ${totalMB} MB）。到「默认配置」把最大内存调到 ${Math.max(1024, Math.round(totalMB * 0.6))} MB 左右再启动。`,
      );
    }
    if (Number.isFinite(maxMem) && maxMem <= 0) {
      throw new Error('最大内存必须大于 0 MB，请到「默认配置」重新设置');
    }
    const stage = (stageId, text, detail) =>
      sendEvent({ type: 'launch-stage', versionId: id, stage: stageId, text, detail: detail || '' });
    stage('check', '正在检查版本文件与 Java 环境', '');
    const account = settings.account || { name: 'Steve' };
    const launchAccount = {
      name: account.name,
      uuid: account.uuid || '',
      type: account.type === 'msa' ? 'msa' : 'offline',
      accessToken: '',
      xuid: '',
    };
    if (launchAccount.type === 'msa') {
      const tokens = await ensureMinecraftToken();
      launchAccount.accessToken = tokens.accessToken;
      launchAccount.xuid = tokens.xuid || '';
    }
    // 启动日志集中到数据目录：<数据目录>/logs/sessions/session-时间-版本.log
    // 启动器自己的阶段 + 游戏 stdout/stderr 写同一个文件，时间线能对上
    const logFile = path.join(sessionsDir(), sessionFileName(id));
    lastLogFile = logFile;
    let logError = '';
    const writeLog = (text) => {
      try {
        fs.appendFileSync(logFile, `[${stamp()}] ${text}\n`, 'utf8');
      } catch (err) {
        if (!logError) logError = err.message;
      }
    };
    writeLog(`=== SSCL 启动日志 ===`);
    writeLog(`时间: ${new Date().toLocaleString()}`);
    writeLog(`版本: ${id}`);
    writeLog(`玩家: ${launchAccount.name} (${launchAccount.type})`);
    writeLog(`游戏目录: ${gameDir()}`);
    writeLog(`配置: ${store.file || ''}`);
    // 每次启动都顺手校验一遍依赖（缺什么补什么）：离线安装包首次启动、玩家删过文件都能救回来
    try {
      const repaired = await download.repairVersion(gameDir(), id, {
        onProgress: (p) => {
          if (p && p.total) {
            sendEvent({
              type: 'launch-stage',
              versionId: id,
              stage: 'check',
              text: `正在补全依赖文件 ${p.done || 0}/${p.total}`,
              detail: p.speed ? `${(p.speed / 1024 / 1024).toFixed(1)} MB/s` : '',
            });
          }
        },
        onLog: (line) => writeLog(`[repair] ${line}`),
      });
      if (repaired.failed) {
        throw new Error(`还有 ${repaired.failed} 个依赖文件没下载成功，检查网络后在版本详情里点「补全依赖」再试`);
      }
      if (repaired.done) writeLog(`[repair] 已自动补全 ${repaired.done} 个依赖文件`);
      missingCache.clear();
    } catch (err) {
      if (/还有 \d+ 个依赖文件/.test(err.message)) throw err;
      writeLog(`[repair] 自动补全失败（继续尝试启动）：${err.message}`);
    }
    const startedAt = Date.now();
    let stopReadyWatch = null;
    // 判断"能不能玩了"：进程 stdout 是最及时的来源，latest.log 只是兜底。
    // 两个来源共用同一套标记，随便哪个先到都算数，且只发一次 launch-ready。
    const readyState = { fired: false, session: false, sound: false, atlas: false, created: 0 };
    const fireReady = () => {
      if (readyState.fired) return;
      // 刚起进程就报"已进入游戏"没有意义，至少等几秒
      if (Date.now() - startedAt < 6000) return;
      readyState.fired = true;
      sendEvent({ type: 'launch-ready', versionId: id, quickPlay });
    };
    const trackReady = (line) => {
      if (readyState.fired || !line) return;
      if (/Setting user:|Backend library: LWJGL/i.test(line)) readyState.session = true;
      if (/Sound engine started/i.test(line)) readyState.sound = true;
      if (/Created: \d+x\d+(?:x\d+)?\s+\S*atlas/i.test(line)) readyState.atlas = true;
      if (/Created: /.test(line)) readyState.created += 1;
      if (readyState.session && readyState.sound && (readyState.atlas || readyState.created >= 4)) fireReady();
    };
    // 默认就开：玩家要的是拍图/挂机不被暂停，而不是自己去设置里翻开关。
    // 只改游戏真正会读的那个 options.txt（隔离实例在 versions/<id>，共用版本在 .minecraft 根目录）。
    const launchRoot = content.isIsolated(gameDir(), id) ? content.versionRoot(gameDir(), id) : gameDir();
    const pauseWanted = settings.pauseOnLostFocus !== false;
    const pausePatch = patchPauseOnLostFocus(launchRoot, pauseWanted);
    writeLog(`[options] ${path.join(launchRoot, 'options.txt')} → ${pausePatch.changed ? '已改为 false' : pausePatch.reason}`);
    if (pausePatch.changed) writeLog(`[options] 已备份到 ${pausePatch.backup}`);
    if (pausePatch.reason === 'no-options') {
      // 第一次启动时游戏还没生成 options.txt：等它建好再写，下次启动就生效
      setTimeout(() => {
        const retry = patchPauseOnLostFocus(launchRoot, pauseWanted);
        if (retry.changed) writeLog(`[options] 补写成功：${path.join(launchRoot, 'options.txt')}`);
      }, 8000);
    }
    // 分辨率要按显示缩放换算：MC 的 --width/--height 是屏幕坐标（DIP），
    // 125% 缩放下直接传 1280×800 只会得到 1024×640 的内容区，玩家会以为"窗口被缩小了"。
    const { screen } = require('electron');
    const windowScale = (screen.getPrimaryDisplay().scaleFactor || 1) > 1 ? screen.getPrimaryDisplay().scaleFactor : 1;
    writeLog(`[window] 显示缩放 ${Math.round(windowScale * 100)}%，游戏窗口按 ${settings.window ? settings.window.width : 1280}×${settings.window ? settings.window.height : 800} 传给游戏`);

    // 一次点击进世界：1.20+ 支持 quickPlay，直接进最近改动的那个存档（没存档或版本太老就不加参数）
    let quickPlay = '';
    if (settings.quickPlay !== false) {
      try {
        const mcVersion = versionsApi.resolveVersion(gameDir(), id).info.mcVersion || '';
        const match = String(mcVersion).match(/^(\d+)\.(\d+)/);
        const supported = match && (Number(match[1]) > 1 || Number(match[2]) >= 20);
        if (supported) {
          const savesDir = path.join(launchRoot, 'saves');
          const saves = fs
            .readdirSync(savesDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(savesDir, entry.name, 'level.dat')))
            .map((entry) => ({ name: entry.name, time: fs.statSync(path.join(savesDir, entry.name, 'level.dat')).mtimeMs }))
            .sort((a, b) => b.time - a.time);
          if (saves.length) quickPlay = saves[0].name;
        }
      } catch (_) {
        quickPlay = '';
      }
    }
    const recentLines = [];
    const result = await launcher.launch(gameDir(), id, {
      settings: { ...settings, windowScale },
      quickPlay,
      account: launchAccount,
      onStage: (payload) => sendEvent({ type: 'launch-stage', versionId: id, ...payload }),
      onLog: ({ stream, line }) => {
        // 游戏自己的日志行会由 startLogPump 以 [game] 写进会话日志，这里跳过，避免重复两份
        const isGameLogLine = /\[[A-Za-z0-9 _-]+\/(INFO|WARN|ERROR|DEBUG|FATAL)\]/.test(String(line || ''));
        if (!isGameLogLine) writeLog(`[${stream}] ${line}`);
        recentLines.push(String(line || ''));
        while (recentLines.length > 60) recentLines.shift();
        trackReady(String(line || ''));
        sendEvent({ type: 'launch-log', versionId: id, stream, line });
      },
      onExit: (code) => {
        if (stopReadyWatch) stopReadyWatch();
        const stoppedByUser = intentionalStops.delete(id);
        writeLog(`=== 游戏进程退出，退出码 ${code}${stoppedByUser ? '（玩家手动停止）' : ''} ===`);
        const crash =
          code === 0 || stoppedByUser
            ? null
            : latestCrashReport([content.versionRoot(gameDir(), id), gameDir()], startedAt);
        if (crash) {
          writeLog(`=== 崩溃报告: ${crash.path} ===`);
          writeLog(`=== ${crash.headline || '（未解析到 Description）'} ===`);
        }
        // 没有崩溃报告时，把最后几行游戏输出留在通知和弹窗里，别只回一个 -1
        const tail = recentLines.slice(-12).join('\n');
        const reason = crash
          ? crash.headline || '已生成崩溃报告'
          : code === -1
            ? '进程被强制结束或异常终止（没有生成崩溃报告）'
            : `游戏进程返回了 ${code}`;
        const body = stoppedByUser
          ? `${id} 已被手动停止`
          : crash
            ? `${id} 异常退出（码 ${code}）：${reason}\n崩溃报告：${crash.path}`
            : `${id} 异常退出（码 ${code}）：${reason}\n日志：${logFile}`;
        getStore().pushNotification({
          title: crash ? '游戏崩溃' : stoppedByUser ? '游戏已停止' : '游戏异常退出',
          body,
          kind: code === 0 || stoppedByUser ? 'success' : 'warn',
        });
        sendEvent({ type: 'notifications-changed' });
        sendEvent({
          type: 'launch-exit',
          versionId: id,
          code,
          stopped: stoppedByUser,
          crashReport: crash ? crash.path : '',
          crashHeadline: crash ? crash.headline : '',
          reason,
          tail,
          logFile,
        });
      },
    });
    writeLog(`=== 启动命令 ===`);
    writeLog(`${result.java} ${result.args.join(' ')}`);
    writeLog(`=== 模组 ${result.modCount} 个（${result.modsDir}），内存 ${result.memory.min}–${result.memory.max} MB ===`);
    // 盯住游戏自己的 latest.log，等它真正进到主界面再告诉界面"已就绪"，
    // 这样黑屏期间玩家能看到"正在加载 / 已进入游戏"而不是干等
    stopReadyWatch = startLogPump(result.gameRoot, id, { since: startedAt, writeLog, quickPlay });
    getStore().patch({ lastVersionId: id });
    getStore().pushNotification({
      title: '游戏已启动',
      body: `${id} 正在启动（${result.modCount} 个模组，Java ${path.basename(result.java)}）`,
      kind: 'success',
    });
    sendEvent({ type: 'notifications-changed' });
    sendEvent({ type: 'launch-started', versionId: id, pid: result.pid, logFile });
    // 启动完不跟游戏抢前台：如果启动器这会儿还占着焦点，主动让出去
    try {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) mainWindow.blur();
    } catch (_) {
      /* ignore */
    }
    return { ...result, logFile, logError };
  }),
  // 日志集中在一处：数据目录下的 logs/sessions，一次启动一个文件
  'versions:log-path': wrap(({ id }) => {
    const dir = sessionsDir();
    if (!id) return { dir, file: lastLogFile };
    const safeId = String(id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
    let files = [];
    try {
      files = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith(`-${safeId}.log`))
        .map((name) => {
          const full = path.join(dir, name);
          const stat = fs.statSync(full);
          return { path: full, mtime: stat.mtimeMs, size: stat.size };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch (_) {
      files = [];
    }
    if (files.length) return { dir, file: files[0].path, size: files[0].size };
    return { dir, file: lastLogFile };
  }),
  // 会话列表：按时间倒序，界面用来串时间线
  'logs:sessions': wrap(() => {
    const dir = sessionsDir();
    let files = [];
    try {
      files = fs
        .readdirSync(dir)
        .filter((name) => name.startsWith('session-') && name.endsWith('.log'))
        .map((name) => {
          const full = path.join(dir, name);
          const stat = fs.statSync(full);
          const match = name.match(/^session-(\d{8})-(\d{6})-(.+)\.log$/);
          return {
            path: full,
            name,
            size: stat.size,
            mtime: stat.mtimeMs,
            startedAt: match
              ? new Date(
                  Number(match[1].slice(0, 4)),
                  Number(match[1].slice(4, 6)) - 1,
                  Number(match[1].slice(6, 8)),
                  Number(match[2].slice(0, 2)),
                  Number(match[2].slice(2, 4)),
                  Number(match[2].slice(4, 6)),
                ).getTime()
              : stat.mtimeMs,
            versionId: match ? match[3].replace(/_/g, ' ') : name,
          };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch (_) {
      files = [];
    }
    return { dir, sessions: files.slice(0, 200), latest: lastLogFile };
  }),
  'logs:read': wrap(({ file, tail }) => {
    const dir = sessionsDir();
    const target = file && path.resolve(file).startsWith(path.resolve(dir)) ? file : lastLogFile;
    if (!target || !fs.existsSync(target)) return { file: target || '', text: '（还没有启动日志）' };
    const limit = Number(tail) > 0 ? Number(tail) : 400000;
    const stat = fs.statSync(target);
    const start = Math.max(0, stat.size - limit);
    const fd = fs.openSync(target, 'r');
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return { file: target, size: stat.size, text: buf.toString('utf8') };
  }),
  'logs:reveal': wrap(({ file }) => {
    if (file && fs.existsSync(file)) {
      shell.showItemInFolder(file);
      return { ok: true };
    }
    shell.openPath(sessionsDir());
    return { ok: true };
  }),
  'logs:open': wrap(() => {
    const dir = sessionsDir();
    shell.openPath(dir);
    return dir;
  }),
  'versions:stop': wrap(({ id }) => {
    const stopped = launcher.stop(id);
    if (stopped) intentionalStops.add(id);
    return stopped;
  }),
  // 外部进程：以前没启动器什么事，现在界面要能看见并处理，双开和存档锁定才不会莫名其妙
  'processes:list': wrap(async () => {
    const mine = new Set(launcher.status().map((item) => item.pid));
    const external = (await launcher.listGameProcesses(gameDir())).filter((p) => !mine.has(p.pid));
    return { gameDir: gameDir(), running: launcher.status(), external };
  }),
  'processes:kill': wrap(({ pid }) => ({ pid, killed: launcher.killProcess(pid) })),
  // 供界面恢复"正在运行"状态（重开启动器 / 强退游戏后自检）
  'launch:status': wrap(() =>
    launcher.status().map((item) => ({
      ...item,
      versionId: item.id,
      logFile: lastLogFile,
    })),
  ),
  'versions:reveal': wrap(({ id }) => shell.showItemInFolder(path.join(gameDir(), 'versions', id))),
  'versions:delete': wrap(({ id }) => {
    fs.rmSync(path.join(gameDir(), 'versions', id), { recursive: true, force: true });
    return true;
  }),
  'versions:import': wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'openDirectory'],
      filters: [{ name: '版本包', extensions: ['zip', 'jar', 'json'] }],
      title: '选择要导入的版本 / 整合包',
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const target = res.filePaths[0];
    const versionsRoot = path.join(gameDir(), 'versions');
    fs.mkdirSync(versionsRoot, { recursive: true });
    const stats = fs.statSync(target);
    const imported = [];
    if (stats.isDirectory()) {
      const hasVersions = fs.existsSync(path.join(target, 'versions'));
      if (hasVersions) {
        for (const entry of fs.readdirSync(path.join(target, 'versions'), { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          fs.cpSync(path.join(target, 'versions', entry.name), path.join(versionsRoot, entry.name), { recursive: true });
          imported.push(entry.name);
        }
      } else {
        const name = path.basename(target);
        fs.cpSync(target, path.join(versionsRoot, name), { recursive: true });
        imported.push(name);
      }
    } else if (/\.zip$/i.test(target)) {
      const name = path.basename(target, path.extname(target));
      const dest = path.join(versionsRoot, name);
      const zip = new AdmZip(target);
      zip.extractAllTo(dest, true);
      const inner = fs.readdirSync(dest);
      if (inner.includes('versions')) {
        fs.cpSync(path.join(dest, 'versions'), versionsRoot, { recursive: true });
        fs.rmSync(dest, { recursive: true, force: true });
      }
      imported.push(name);
    } else {
      const name = path.basename(target, path.extname(target));
      const dir = path.join(versionsRoot, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(target, path.join(dir, `${name}${path.extname(target)}`));
      imported.push(name);
    }
    getStore().pushNotification({ title: '导入完成', body: `已导入 ${imported.length} 个版本`, kind: 'success' });
    return { canceled: false, imported };
  }),

  'java:detect': wrap(async () => {
    const list = launcher.detectJava();
    const out = [];
    for (const p of list) out.push({ path: p, major: await launcher.javaMajorVersion(p) });
    return out;
  }),

  'content:list': wrap(({ kind, versionId }) => content.listContent(gameDir(), kind, { versionId })),
  'content:toggle': wrap(({ path: p }) => ({ path: content.toggleContent(p) })),
  'content:delete': wrap(({ path: p }) => content.deleteContent(p)),
  'content:reveal': wrap(({ path: p }) => shell.showItemInFolder(p)),
  'content:open-dir': wrap(({ kind, versionId }) => {
    const dir = content.resolveDir(gameDir(), kind, versionId);
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  }),
  'mods:meta': wrap(({ paths }) => paths.map((p) => ({ path: p, ...content.readModMeta(p) }))),

  'servers:list': wrap(() => content.readServers(gameDir())),
  'servers:save': wrap(({ servers }) => {
    content.writeServers(gameDir(), servers);
    return content.readServers(gameDir());
  }),

  'linkup:status': wrap(() => ({
    frp: linkup.frpStatus(),
    voxlink: linkup.voxlinkStatus(),
    terracotta: linkup.terracottaStatus(),
    ips: linkup.localIPv4List(),
  })),
  'linkup:frp-detect': wrap(({ frpcPath } = {}) => linkup.detectFrpc(frpcPath)),
  'linkup:frp-download': wrap(async () => {
    const progress = (p) => sendEvent({ type: 'frp-progress', ...p });
    return linkup.downloadFrpc(progress);
  }),
  'linkup:frp-test': wrap(({ host, port }) => linkup.tcpTest(host, Number(port) || 7000)),
  'linkup:frp-start': wrap(async (cfg) => {
    const store = getStore();
    store.set('linkup.frp', { ...store.get('linkup.frp'), ...cfg });
    return linkup.startFrp({ ...store.get('linkup.frp') });
  }),
  'linkup:frp-stop': wrap(() => linkup.stopFrp()),
  'linkup:voxlink-create': wrap((cfg) => {
    const store = getStore();
    store.set('linkup.voxlink', { ...store.get('linkup.voxlink'), ...cfg });
    return linkup.createVoxLinkRoom(cfg);
  }),
  'linkup:voxlink-join': wrap(({ code }) => linkup.joinVoxLinkRoom({ code })),
  'linkup:voxlink-stop': wrap(() => {
    linkup.stopVoxLinkHost();
    return true;
  }),
  'linkup:tc-download': wrap(async () => {
    const result = await linkup.downloadTerracotta((p) => sendEvent({ type: 'tc-progress', ...p }));
    const store = getStore();
    store.set('linkup.terracotta', {
      toolPath: result.path,
      sha256: result.sha256,
      verified: result.verified,
      version: result.version,
    });
    return result;
  }),
  'linkup:tc-verify': wrap(({ filePath }) => {
    const crypto = require('crypto');
    const digest = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    return { path: filePath, sha256: digest, size: fs.statSync(filePath).size };
  }),
  'linkup:tc-start': wrap(({ toolPath }) => linkup.startTerracotta(toolPath || getStore().get('linkup.terracotta.toolPath'))),
  'linkup:tc-input': wrap(({ text }) => linkup.terracottaInput(text)),
  'linkup:tc-stop': wrap(() => linkup.stopTerracotta()),

  'direct:status': wrap(() => directnet.snapshot()),
  'direct:discover': wrap(() => directnet.discover()),
  'direct:lan-worlds': wrap(() => directnet.scanLanWorlds()),
  'direct:host-start': wrap(async ({ mcPort, nickname, useUpnp } = {}) => {
    getStore().patch({ linkup: { direct: { nickname: nickname || '', mcPort: Number(mcPort) || 25565 } } });
    return directnet.startHost({ mcPort, nickname, useUpnp: useUpnp !== false });
  }),
  'direct:host-stop': wrap(() => directnet.stopHost()),
  'direct:join': wrap(async ({ code }) => {
    const result = await directnet.join({ code });
    getStore().patch({ linkup: { direct: { lastCode: result.code } } });
    return result;
  }),
  'direct:leave': wrap(() => directnet.leave()),
  'direct:add-server': wrap(({ name, port }) => {
    const address = `127.0.0.1:${Number(port) || 25565}`;
    const list = content.readServers(gameDir());
    const exist = list.find((s) => s.ip === address);
    if (exist) return { address, added: false };
    list.push({ name: name || 'SSCL 联机房间', ip: address });
    content.writeServers(gameDir(), list);
    return { address, added: true };
  }),

  'relay:status': wrap(() => relay.snapshot()),
  'relay:config-save': wrap(({ host, signalPort, relayPort } = {}) => {
    const config = relay.setConfig({ host, signalPort, relayPort });
    getStore().patch({ linkup: { relay: config } });
    return config;
  }),
  'relay:host-start': wrap(async ({ mcPort, nickname, endpoints, code, versionId } = {}) =>
    relay.startHost({
      mcPort,
      nickname,
      endpoints: Array.isArray(endpoints) ? endpoints : [],
      code,
      modsDir: modsDirFor(versionId),
      mcVersion: getStore().get('lastVersionId') || '',
    }),
  ),
  'relay:host-stop': wrap(() => relay.stopHost()),
  'relay:join': wrap(async ({ code, versionId }) => {
    const result = await relay.join({ code, modsDir: modsDirFor(versionId) });
    getStore().patch({ linkup: { relayCode: result.code } });
    return result;
  }),
  'relay:leave': wrap(() => relay.leave()),
  'relay:switch': wrap(({ mode }) => relay.switchMode(mode)),
  'relay:resolve': wrap(({ code }) => relay.resolveRoom(code)),

  'download:manifest': wrap(async () => {
    const list = await download.listVersionsManifest();
    return list
      .filter((v) => v.type === 'release' || v.type === 'snapshot')
      .slice(0, 120)
      .map((v) => ({ id: v.id, type: v.type, releaseTime: v.releaseTime }));
  }),
  'download:config': wrap(() => download.getConfig()),
  'download:config-save': wrap((cfg) => {
    const next = download.setConfig(cfg || {});
    getStore().patch({ download: next });
    return next;
  }),
  'download:version': wrap(async ({ id }) => {
    const result = await download.installVersion(gameDir(), id, {
      onProgress: (p) => sendEvent({ type: 'download-progress', id, ...p }),
      onLog: (line) => sendEvent({ type: 'download-log', id, line }),
    });
    getStore().pushNotification({
      title: '版本下载完成',
      body: `${id} 已安装${result.failed ? `（${result.failed} 个文件失败，可重试）` : ''}`,
      kind: result.failed ? 'warn' : 'success',
    });
    sendEvent({ type: 'notifications-changed' });
    return result;
  }),
  'download:retry': wrap(async ({ id }) => {
    const result = await download.retryFailed(id, {
      onProgress: (p) => sendEvent({ type: 'download-progress', id, ...p }),
      onLog: (line) => sendEvent({ type: 'download-log', id, line }),
    });
    return result;
  }),
  'download:failures': wrap(({ id }) => download.failedList(id)),

  'loaders:catalog': wrap(({ loader }) => Object.entries(loaders.LOADERS).map(([key, meta]) => ({ key, ...meta })).filter((item) => !loader || item.key === loader)),
  'loaders:versions': wrap(({ loader, mcVersion }) => loaders.listLoaderVersions(loader, mcVersion)),
  'loaders:install': wrap(async ({ loader, mcVersion, loaderVersion, javaPath }) => {
    if (loaderTask) throw new Error('已有加载器安装任务在进行中，请等待完成');
    loaderTask = loaders.installLoader(gameDir(), {
      loader,
      mcVersion,
      loaderVersion,
      javaPath,
      onLog: (line) => sendEvent({ type: 'loader-log', line }),
      onProgress: (p) => sendEvent({ type: 'loader-progress', ...p }),
    });
    let result;
    try {
      result = await loaderTask;
    } finally {
      loaderTask = null;
    }
    getStore().pushNotification({
      title: '加载器安装完成',
      body: `${result.id} 已就绪，可以直接启动`,
      kind: 'success',
    });
    sendEvent({ type: 'notifications-changed' });
    return result;
  }),
  'loaders:import-installer': wrap(async () => {
    if (loaderTask) throw new Error('已有加载器安装任务在进行中，请等待完成');
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: '安装器', extensions: ['jar'] }],
      title: '选择 Forge / NeoForge 安装器 jar',
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    loaderTask = loaders.importInstaller(gameDir(), res.filePaths[0], {
      onLog: (line) => sendEvent({ type: 'loader-log', line }),
      onProgress: (p) => sendEvent({ type: 'loader-progress', ...p }),
    });
    let result;
    try {
      result = await loaderTask;
    } finally {
      loaderTask = null;
    }
    getStore().pushNotification({ title: '加载器安装完成', body: `${result.id} 已就绪`, kind: 'success' });
    sendEvent({ type: 'notifications-changed' });
    return { canceled: false, ...result };
  }),
  'loaders:detect-installer': wrap(({ filePath }) => loaders.detectInstaller(filePath)),
  'download:modrinth-search': wrap(({ query, loader }) => download.searchModrinth(query, { loader })),
  'download:modrinth-install': wrap(({ projectId, loader, versionId }) =>
    download.installModrinthProject(projectId, gameDir(), { loader, versionId, onLog: (line) => sendEvent({ type: 'mod-log', line }) }),
  ),

  'hub:search': wrap((opts) => contenthub.search(opts)),
  'hub:game-versions': wrap(() => contenthub.gameVersions()),
  'hub:files': wrap((opts) => contenthub.files(opts)),
  'hub:install': wrap(async (opts) => {
    const result = await contenthub.install({
      ...opts,
      gameDir: gameDir(),
      onProgress: (p) => sendEvent({ type: 'hub-progress', ...p }),
      onLog: (line) => sendEvent({ type: 'hub-log', line }),
    });
    getStore().pushNotification({ title: '安装完成', body: `${result.filename} 已安装到 ${result.dir}`, kind: 'success' });
    sendEvent({ type: 'notifications-changed' });
    return result;
  }),
  'hub:modpack': wrap(async (opts) => {
    const result = await contenthub.installModpack({
      ...opts,
      gameDir: gameDir(),
      onProgress: (p) => sendEvent({ type: 'hub-progress', ...p }),
      onLog: (line) => sendEvent({ type: 'hub-log', line }),
    });
    getStore().pushNotification({
      title: '整合包安装完成',
      body: `${result.name} 已创建版本「${result.id}」`,
      kind: 'success',
    });
    sendEvent({ type: 'notifications-changed' });
    return result;
  }),

  'auth:status': wrap(() => accountInfo()),
  'auth:device-start': wrap(() => auth.startDeviceCode()),
  'auth:device-poll': wrap(async ({ deviceCode }) => {
    const res = await auth.pollDeviceCode(deviceCode);
    if (res.pending) return { pending: true, interval: res.interval };
    const result = await auth.loginWithMicrosoft(res.accessToken, res.refreshToken);
    saveLogin(result);
    getStore().pushNotification({ title: '正版登录成功', body: `已登录微软账号 ${result.name}`, kind: 'success' });
    sendEvent({ type: 'notifications-changed' });
    return { pending: false, account: accountInfo() };
  }),
  'auth:refresh': wrap(async () => {
    const tokens = await ensureMinecraftToken();
    const profile = await auth.fetchProfile(tokens.accessToken);
    const skin = auth.pickSkin(profile);
    getStore().patch({ account: { ...getStore().get('account'), skinUrl: skin.url, skinVariant: skin.variant } });
    sendEvent({ type: 'account-changed' });
    return accountInfo();
  }),
  'auth:offline': wrap(({ name }) => {
    const finalName = String(name || '').trim() || 'Steve';
    getStore().patch({
      auth: { kind: 'offline', accessToken: '', refreshToken: '', expiresAt: 0, xuid: '' },
      account: { name: finalName, uuid: '', type: 'offline', skinUrl: '', skinVariant: 'classic' },
    });
    sendEvent({ type: 'account-changed' });
    return accountInfo();
  }),
  'auth:remember': wrap(({ remember }) => {
    const value = remember !== false;
    getStore().patch({ auth: { remember: value } });
    if (!value) clearSession();
    return accountInfo();
  }),
  'auth:logout': wrap(() => {
    clearSession();
    return accountInfo();
  }),

  'skin:list': wrap(() => listSkins()),
  'skin:load': wrap(({ filePath }) => {
    const data = fs.readFileSync(filePath);
    return { dataUrl: `data:image/png;base64,${data.toString('base64')}`, size: data.length };
  }),
  'skin:apply': wrap(async ({ filePath, name, variant }) => {
    const store = getStore();
    const account = store.get('account') || {};
    const target = path.join(skinDir(), `${(name || 'skin').replace(/[\\/:*?"<>|]/g, '_')}.png`);
    if (filePath) fs.copyFileSync(filePath, target);
    store.patch({ account: { ...account, skin: target, skinVariant: variant || account.skinVariant || 'classic' } });
    let uploaded = false;
    let uploadError = '';
    if (account.type === 'msa') {
      try {
        const tokens = await ensureMinecraftToken();
        await auth.uploadSkin(tokens.accessToken, fs.readFileSync(target), variant || account.skinVariant || 'classic');
        const profile = await auth.fetchProfile(tokens.accessToken);
        const skin = auth.pickSkin(profile);
        store.patch({ account: { ...store.get('account'), skinUrl: skin.url, skinVariant: skin.variant } });
        uploaded = true;
        sendEvent({ type: 'account-changed' });
      } catch (err) {
        uploadError = err.message;
      }
    }
    return { path: target, uploaded, uploadError };
  }),
  // 自制皮肤：渲染层画好后以 base64 PNG 提交保存
  'skin:save-data': wrap(({ dataUrl, name }) => {
    const raw = String(dataUrl || '').replace(/^data:image\/png;base64,/, '');
    if (!raw) throw new Error('没有可保存的皮肤数据');
    const buffer = Buffer.from(raw, 'base64');
    if (buffer.length < 32 || buffer[0] !== 0x89 || buffer[1] !== 0x50) throw new Error('皮肤数据不是有效的 PNG');
    const safe = (name || `my-skin-${Date.now()}`).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
    const target = path.join(skinDir(), `${safe}.png`);
    fs.writeFileSync(target, buffer);
    return { path: target, size: buffer.length };
  }),
  'skin:search-online': wrap(({ keyword, page }) => skinshop.searchSkins(keyword, page)),
  'skin:download-online': wrap(async ({ tid, name }) => {
    const dir = path.join(app.getPath('userData'), 'skins');
    return skinshop.downloadSkin(tid, dir, name);
  }),
  'skin:import': wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: '皮肤图片', extensions: ['png'] }],
      title: '选择皮肤文件（64x64 或 64x32 PNG）',
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const src = res.filePaths[0];
    const target = path.join(skinDir(), path.basename(src));
    fs.copyFileSync(src, target);
    return { canceled: false, path: target };
  }),
  'skin:delete': wrap(({ filePath }) => {
    fs.rmSync(filePath, { force: true });
    return true;
  }),

  'notifications:list': wrap(() => getStore().get('notifications') || []),
  'notifications:push': wrap((notif) => getStore().pushNotification(notif)),
  'notifications:clear': wrap(() => {
    getStore().set('notifications', []);
    return [];
  }),
  'notifications:read-all': wrap(() => {
    const list = (getStore().get('notifications') || []).map((n) => ({ ...n, read: true }));
    getStore().set('notifications', list);
    return list;
  }),

  // 检查更新：更新源可配置，失败必须带原因返回给界面
  'update:check': wrap(async () => {
    const source = getStore().get('update.source') || '';
    const result = await updateApi.check(source);
    getStore().patch({ update: { lastCheck: Date.now(), lastVersion: result.version } });
    return result;
  }),
  'update:download': wrap(async ({ url, name }) => {
    const dir = path.join(app.getPath('userData'), 'updates');
    fs.mkdirSync(dir, { recursive: true });
    return updateApi.downloadUpdate({
      url,
      name,
      dir,
      onProgress: (p) => sendEvent({ type: 'update-progress', ...p }),
    });
  }),
  'update:run': wrap(async ({ filePath }) => {
    if (!filePath || !fs.existsSync(filePath)) throw new Error('安装包不存在，请重新下载');
    const message = await shell.openPath(filePath);
    if (message) throw new Error(`无法打开安装包：${message}`);
    return true;
  }),
  'update:reveal': wrap(({ filePath }) => {
    if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
    else shell.openPath(path.join(app.getPath('userData'), 'updates'));
    return true;
  }),

  // 内存优化：只给建议和预设，是否启用由用户决定
  'memory:summary': wrap(() => memoryHint.summary()),
  'memory:apply-recommend': wrap(() => {
    const info = memoryHint.recommend();
    getStore().patch({ memory: { min: info.min, max: info.max }, memoryAuto: true });
    return { ...info, memoryAuto: true };
  }),
  'memory:apply-preset': wrap(({ presetId }) => {
    const preset = memoryHint.PRESETS.find((item) => item.id === presetId);
    if (!preset) throw new Error('未知的 JVM 预设');
    const merged = memoryHint.mergePreset(getStore().get('jvmArgs') || '', preset.args);
    getStore().patch({ jvmArgs: merged, jvmPreset: preset.id });
    return { jvmArgs: merged, preset };
  }),

  'relay:rooms': wrap(() => relay.listRooms()),

  'system:stats': wrap(() => {
    const mem = process.memoryUsage();
    let versionCount = 0;
    let modCount = 0;
    try {
      versionCount = versionsApi.scanVersions(gameDir()).length;
    } catch (_) {
      /* ignore */
    }
    try {
      modCount = content.listContent(gameDir(), 'mods').items.length;
    } catch (_) {
      /* ignore */
    }
    // 当前版本的模组数按"这个版本实际会加载的 mods 目录"算，
    // 和版本列表、启动确认框、资源面板保持同一个数
    const lastVersionId = getStore().get('lastVersionId') || '';
    let lastModCount = 0;
    if (lastVersionId) {
      try {
        lastModCount = countJars(content.resolveDir(gameDir(), 'mods', lastVersionId));
      } catch (_) {
        lastModCount = 0;
      }
    }
    return {
      versionCount,
      modCount,
      lastVersionId,
      lastModCount,
      gameDir: gameDir(),
      rss: Math.round(mem.rss / 1024 / 1024),
      freeMem: Math.round(os.freemem() / 1024 / 1024),
      totalMem: Math.round(os.totalmem() / 1024 / 1024),
      uptime: Math.round(process.uptime()),
    };
  }),

  'splash:done': wrap(() => {
    revealMain();
    return true;
  }),
};

Object.entries(handlers).forEach(([channel, fn]) => ipcMain.handle(channel, fn));
