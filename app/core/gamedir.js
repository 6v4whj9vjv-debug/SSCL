'use strict';

/**
 * 游戏目录探测（纯 Node，不依赖 Electron，GUI / CLI / 测试共用）
 *
 * 之前这套逻辑只在 store.js 里，cli.js 自己又抄了一份（少了几条规则，还依赖 cwd），
 * 两边经常给出不同的游戏目录。统一挪到这里后：
 *   - Electron 主进程：launcherDir() = 开发态项目根 / 打包后 exe 目录（绿色版为 exe 所在目录）
 *   - 纯 Node（CLI / 测试）：launcherDir() = 项目根（按本文件位置算，不受 cwd 影响）
 */

const fs = require('fs');
const path = require('path');

function versionsCount(dir) {
  try {
    return fs.readdirSync(path.join(dir, 'versions')).length;
  } catch (_) {
    return -1;
  }
}

// 玩家经常把「.minecraft 的上一级」当作游戏目录选中（PCL/HMCL 的目录结构就是这样）。
// 如果这一级的 versions 是空的、而里面的 .minecraft 有版本，就自动下钻一层，
// 避免"包装好了却看不到"（反馈里最劝退的那条）。
function resolveGameRoot(dir) {
  if (!dir) return dir;
  const abs = path.resolve(dir);
  const own = versionsCount(abs);
  const nestedDir = path.join(abs, '.minecraft');
  const inner = versionsCount(nestedDir);
  if (inner > 0 && inner > own) return nestedDir;
  if (own >= 0) return abs;
  return inner >= 0 ? nestedDir : abs;
}

// Electron 主进程里 require('electron') 拿到的是模块对象；纯 Node 里它是 electron 可执行文件路径字符串
function electronApp() {
  try {
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.app) return electron.app;
  } catch (_) {
    /* 纯 Node（CLI / 测试） */
  }
  return null;
}

function isPackaged() {
  const app = electronApp();
  if (!app) return false;
  try {
    return Boolean(app.isPackaged);
  } catch (_) {
    return false;
  }
}

// 启动器所在目录：绿色版（electron-builder portable）把数据放在 exe 旁边，而不是临时解压目录
function launcherDir() {
  const portable = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portable) return path.resolve(portable);
  const app = electronApp();
  if (app) {
    try {
      return app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath();
    } catch (_) {
      /* 拿不到就退回按文件位置计算 */
    }
  }
  // app/core/gamedir.js -> 项目根（开发仓库）；不管从哪个工作目录运行 CLI 都指向同一个地方
  const projectRoot = path.resolve(__dirname, '..', '..');
  // 安装版 / 绿色版里通过 ELECTRON_RUN_AS_NODE 运行 asar 内的 cli.js 时拿不到 app 对象：
  // <exe 目录>\resources\app.asar\app\core -> 启动器目录是 asar 往上两级（不是 resources\app.asar）
  const asarMatch = projectRoot.match(/^(.*?[\\/]app\.asar)(?:[\\/]|$)/i);
  if (asarMatch) return path.resolve(path.dirname(asarMatch[1]), '..');
  return projectRoot;
}

function candidatesForGameDir(rootDir) {
  const root = rootDir || launcherDir();
  const list = [];
  const push = (dir) => {
    if (!dir) return;
    const abs = path.resolve(dir);
    if (!list.includes(abs)) list.push(abs);
  };
  // 1. 启动器自己这一级（有人直接把整合包内容解压到启动器文件夹）
  push(root);
  // 2. 启动器旁边的 .minecraft（最常见，也避免误判成上一级那个）
  push(path.join(root, '.minecraft'));
  // 3. 启动器旁边放着的整合包文件夹：<启动器目录>\<包名>\.minecraft
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const nested = path.join(root, entry.name, '.minecraft');
      if (versionsCount(nested) > 0) push(nested);
    }
  } catch (_) {
    /* ignore */
  }
  // 4. 再试上一级：有人把启动器放在 .minecraft 的同级子目录里
  push(path.join(path.resolve(root, '..'), '.minecraft'));
  if (process.env.APPDATA) push(path.join(process.env.APPDATA, '.minecraft'));
  push(path.join(process.env.USERPROFILE || 'C:\\', '.minecraft'));
  ['D:\\', 'E:\\', 'C:\\'].forEach((drive) => {
    push(path.join(drive, '.minecraft'));
    push(path.join(drive, '我的世界', '.minecraft'));
  });
  return list;
}

function detectGameDir(rootDir) {
  const candidates = candidatesForGameDir(rootDir);
  // 先找真的有版本实例的目录，再退一步找有空 versions 目录的
  for (const dir of candidates) {
    const root = resolveGameRoot(dir);
    if (versionsCount(root) > 0) return root;
  }
  for (const dir of candidates) {
    const root = resolveGameRoot(dir);
    if (versionsCount(root) === 0) return root;
  }
  return resolveGameRoot(candidates[0]);
}

// 首次启动的目录选择：扫描本机能找到的游戏目录（各盘 .minecraft、常见启动器目录、启动器旁边），
// 每个目录带上实例数，交给玩家自己挑一次。不再靠"猜哪个像最近的实例"来回切。
const SKIP_DIRS = new Set([
  'windows',
  '$recycle.bin',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  'recovery',
  'perflogs',
  'msocache',
  '$windows.~bt',
  '$windows.~ws',
  'windows.old',
]);

// 名字像"装 Minecraft 的容器"的一级目录：只有这些目录才会再往下看一层
// （例如 D:\我的世界\我的世界启动器\.minecraft）
const CONTAINER_NAME = /我的世界|minecraft|启动器|launcher|整合包|^mc$|^mc[._\-\s]|^games?$|^游戏$/i;

// 这些是游戏目录自身的内容目录，不是"装着启动器/整合包的文件夹"，不再往下钻
const GAME_ROOT_CHILDREN = new Set(['versions', 'libraries', 'assets', 'logs', 'crash-reports', 'saves', 'mods', 'config', 'skins', 'natives', 'runtime']);

function driveRoots() {
  const roots = [];
  for (let code = 67; code <= 90; code += 1) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(root)) roots.push(root);
    } catch (_) {
      /* 没权限/没插盘的盘符跳过 */
    }
  }
  return roots;
}

/**
 * 扫描本机的游戏目录。
 * options.rootDir  启动器目录（默认 launcherDir()；测试里可传临时目录）
 * options.drives   要扫描的盘符列表（默认存在盘符 C:..Z:；测试里可传临时目录模拟）
 * options.hints    是否对「我的世界 / Minecraft / 启动器 ...」这类容器目录多扫一层二级子目录（默认 true）
 */
function scanGameDirs(options = {}) {
  const rootDir = options.rootDir || launcherDir();
  const drives = options.drives || driveRoots();
  const deep = options.hints !== false;
  const seen = new Map();
  const add = (dir, origin) => {
    if (!dir) return;
    let root = '';
    try {
      if (!fs.existsSync(dir)) return;
      root = resolveGameRoot(dir);
    } catch (_) {
      return;
    }
    const key = path.resolve(root).toLowerCase();
    if (seen.has(key)) return;
    const count = versionsCount(root);
    if (count < 0) return;
    seen.set(key, { path: root, count, origin });
  };

  for (const dir of candidatesForGameDir(rootDir)) add(dir, '常见位置');
  for (const drive of drives) {
    add(path.join(drive, '.minecraft'), '磁盘根目录');
    add(path.join(drive, '我的世界', '.minecraft'), '常见命名');
    add(path.join(drive, 'Minecraft', '.minecraft'), '常见命名');
    add(path.join(drive, 'mc', '.minecraft'), '常见命名');
    add(path.join(drive, 'HMCL', '.minecraft'), '常见启动器目录');
    add(path.join(drive, 'PCL', '.minecraft'), '常见启动器目录');
    add(path.join(drive, '我的世界'), '常见命名');
    add(path.join(drive, 'Minecraft'), '常见命名');
    // 磁盘一级子目录里的 .minecraft（跳过系统目录，避免扫 C:\Windows 这种）
    let entries = [];
    try {
      entries = fs.readdirSync(drive, { withFileTypes: true });
    } catch (_) {
      continue; // 读不了这个盘就跳过
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const lower = entry.name.toLowerCase();
      if (entry.name.startsWith('.') || SKIP_DIRS.has(lower)) continue;
      const first = path.join(drive, entry.name);
      add(path.join(first, '.minecraft'), '磁盘一级目录');
      if (!deep || !CONTAINER_NAME.test(entry.name)) continue;
      // 二级子目录：<盘>\<容器>\<子目录>\.minecraft
      // 比如整合包/启动器文件夹被放在 D:\我的世界\我的世界启动器\.minecraft
      let children = [];
      try {
        children = fs.readdirSync(first, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const child of children) {
        if (!child.isDirectory()) continue;
        const childLower = child.name.toLowerCase();
        if (child.name.startsWith('.') || SKIP_DIRS.has(childLower) || GAME_ROOT_CHILDREN.has(childLower)) continue;
        add(path.join(first, child.name, '.minecraft'), '磁盘二级目录');
      }
    }
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
}

module.exports = {
  SKIP_DIRS,
  CONTAINER_NAME,
  versionsCount,
  resolveGameRoot,
  launcherDir,
  isPackaged,
  candidatesForGameDir,
  detectGameDir,
  driveRoots,
  scanGameDirs,
};
