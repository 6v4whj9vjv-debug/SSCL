'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const CONFIG_NAME = 'sscl.json';

// 启动器所在目录：开发态是项目根，打包后是 exe 同级目录
function launcherDir() {
  try {
    if (app.isPackaged) return path.dirname(app.getPath('exe'));
  } catch (_) {
    /* ignore */
  }
  return app.getAppPath();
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

function candidatesForGameDir() {
  const list = [];
  const push = (dir) => {
    const abs = path.resolve(dir);
    if (!list.includes(abs)) list.push(abs);
  };
  // 1. 启动器自己这一级（有人直接把整合包内容解压到启动器文件夹）
  push(launcherDir());
  // 2. 启动器旁边的 .minecraft（最常见，也避免误判成上一级那个）
  push(path.join(launcherDir(), '.minecraft'));
  // 3. 启动器旁边放着的整合包文件夹：<启动器目录>\<包名>\.minecraft
  try {
    for (const entry of fs.readdirSync(launcherDir(), { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const nested = path.join(launcherDir(), entry.name, '.minecraft');
      if (versionsCount(nested) > 0) push(nested);
    }
  } catch (_) {
    /* ignore */
  }
  // 4. 再试上一级：有人把启动器放在 .minecraft 的同级子目录里
  push(path.join(path.resolve(launcherDir(), '..'), '.minecraft'));
  if (process.env.APPDATA) push(path.join(process.env.APPDATA, '.minecraft'));
  push(path.join(process.env.USERPROFILE || 'C:\\', '.minecraft'));
  ['D:\\', 'E:\\', 'C:\\'].forEach((root) => {
    push(path.join(root, '.minecraft'));
    push(path.join(root, '我的世界', '.minecraft'));
  });
  return list;
}

function versionsCount(dir) {
  try {
    return fs.readdirSync(path.join(dir, 'versions')).length;
  } catch (_) {
    return -1;
  }
}

function detectGameDir() {
  const candidates = candidatesForGameDir();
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

function scanGameDirs() {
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

  for (const dir of candidatesForGameDir()) add(dir, '常见位置');
  for (const drive of driveRoots()) {
    add(path.join(drive, '.minecraft'), '磁盘根目录');
    add(path.join(drive, '我的世界', '.minecraft'), '常见命名');
    add(path.join(drive, 'Minecraft', '.minecraft'), '常见命名');
    add(path.join(drive, 'mc', '.minecraft'), '常见命名');
    add(path.join(drive, 'HMCL', '.minecraft'), '常见启动器目录');
    add(path.join(drive, 'PCL', '.minecraft'), '常见启动器目录');
    add(path.join(drive, '我的世界'), '常见命名');
    add(path.join(drive, 'Minecraft'), '常见命名');
    // 磁盘一级子目录里的 .minecraft（跳过系统目录，避免扫 C:\Windows 这种）
    try {
      for (const entry of fs.readdirSync(drive, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        add(path.join(drive, entry.name, '.minecraft'), '磁盘一级目录');
      }
    } catch (_) {
      /* 读不了这个盘就跳过 */
    }
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
}

// 默认更新源：本项目自己的 GitHub Releases
const DEFAULT_UPDATE_SOURCE = 'https://github.com/6v4whj9vjv-debug/SSCL';

const defaults = () => ({
  gameDir: detectGameDir(),
  gameDirPicked: false,
  // 玩家在「先选一个游戏目录」里选定过一次的时间戳：有值就不再自动切换，也不再弹选择
  gameDirPickedAt: 0,
  // 上一次用过的游戏目录：切错了能一键回来，避免"一键把自己的东西变没了"
  gameDirPrev: '',
  // 自动对齐目录时留下的一句话，第一次进首页提示玩家（可一键恢复）
  gameDirAutoNote: '',
  javaPath: '',
  memory: { min: 1024, max: 4096 },
  memoryAuto: false,
  jvmPreset: '',
  jvmArgs: '',
  gameArgs: '',
  update: { source: DEFAULT_UPDATE_SOURCE, lastCheck: 0, lastVersion: '', skipVersion: '' },
  window: { width: 1280, height: 800, fullscreen: false },
  account: { name: 'Steve', uuid: '', skin: '', type: 'offline', skinUrl: '', skinVariant: 'classic' },
  auth: { kind: 'offline', accessToken: '', refreshToken: '', expiresAt: 0, xuid: '', remember: true },
  lastVersionId: '',
  download: { source: 'auto', concurrency: 16 },
  bgIntensity: 1,
  splash: true,
  launchAnimation: true,
  // 点「开始游戏」就直接启动，不再弹一次「确认启动」；玩家想留确认可以在默认配置里打开
  launchConfirm: false,
  // 启动后直接进入上次的存档（1.20+ 的 quickPlay），一次点击就能玩
  quickPlay: true,
  // 切到后台不暂停：默认开启（拍图/挂机不被暂停），首次改写会备份 options.txt
  pauseOnLostFocus: true,
  acrylic: true,
  closeToTray: false,
  linkup: {
    frp: {
      serverAddr: '',
      serverPort: 7000,
      token: '',
      remotePort: 25565,
      localPort: 25565,
      frpcPath: '',
      autoStart: false,
    },
    voxlink: {
      roomCode: '',
      nickname: '',
      hostPort: 25565,
      relay: '',
    },
    terracotta: {
      toolPath: '',
      verified: false,
      sha256: '',
      version: '',
    },
    direct: {
      nickname: '',
      mcPort: 25565,
      lastCode: '',
    },
    relay: {
      host: '',
      signalPort: 25580,
      relayPort: 25581,
      code: '',
    },
  },
  notifications: [],
  frpLogs: [],
  versionConfigs: {},
});

class Store {
  constructor() {
    this.file = path.join(app.getPath('userData'), CONFIG_NAME);
    this.data = this.load();
    if (this.needsSave) {
      this.needsSave = false;
      this.save();
    }
  }

  load() {
    const base = defaults();
    let parsed = {};
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      parsed = JSON.parse(raw);
    } catch (_) {
      parsed = {};
    }
    const merged = mergeDeep(base, parsed || {});
    // 老配置里更新源是空的，接上默认的 GitHub 仓库地址（用户自己填过的保留）
    if (!merged.update || !merged.update.source) {
      merged.update = { ...(merged.update || {}), source: DEFAULT_UPDATE_SOURCE };
      this.needsSave = true;
    }
    // 目录只在"保存的那个已经不存在或没有版本"时才重新探测；
    // 玩家选过之后（gameDirPicked）绝不再自动切换，换目录一律由玩家在界面上确认。
    if (!parsed || (!parsed.gameDirPicked && !parsed.gameDirPickedAt)) {
      const saved = merged.gameDir || '';
      const savedCount = saved ? versionsCount(resolveGameRoot(saved)) : -1;
      if (savedCount <= 0) {
        const detected = detectGameDir();
        if (detected && path.resolve(detected) !== path.resolve(saved)) {
          merged.gameDir = detected;
          merged.gameDirPrev = saved || merged.gameDirPrev;
          this.needsSave = true;
        }
      }
    } else if (merged.gameDir) {
      // 就算手工选过，也把「选了 .minecraft 上一级」这种情况自动纠正到真正的游戏目录
      const normalized = resolveGameRoot(merged.gameDir);
      if (normalized !== path.resolve(merged.gameDir)) {
        merged.gameDir = normalized;
        this.needsSave = true;
      }
    }
    // 旧版本留下的"已自动切换目录"提示不再使用，读到就清掉
    if (merged.gameDirAutoNote) {
      merged.gameDirAutoNote = '';
      this.needsSave = true;
    }
    return merged;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      console.error('保存配置失败', err);
    }
  }

  get(key) {
    if (!key) return this.data;
    return key.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), this.data);
  }

  set(key, value) {
    const parts = key.split('.');
    let node = this.data;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (typeof node[parts[i]] !== 'object' || node[parts[i]] === null) node[parts[i]] = {};
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = value;
    this.save();
    return value;
  }

  patch(partial) {
    // 用户手工改过游戏目录就打上标记，之后不再自动纠正
    if (partial && Object.prototype.hasOwnProperty.call(partial, 'gameDir')) partial.gameDirPicked = true;
    this.data = mergeDeep(this.data, partial);
    this.save();
    return this.data;
  }

  pushNotification(notif) {
    const list = this.data.notifications || [];
    list.unshift({ time: Date.now(), read: false, ...notif });
    this.data.notifications = list.slice(0, 80);
    this.save();
    return this.data.notifications;
  }
}

function mergeDeep(base, patch) {
  if (Array.isArray(patch)) return patch.slice();
  if (patch === null || typeof patch !== 'object') return patch;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  Object.keys(patch).forEach((key) => {
    const b = base ? base[key] : undefined;
    const p = patch[key];
    if (p && typeof p === 'object' && !Array.isArray(p)) out[key] = mergeDeep(b || {}, p);
    else out[key] = p;
  });
  return out;
}

let store = null;
function getStore() {
  if (!store) store = new Store();
  return store;
}

module.exports = { getStore, detectGameDir, resolveGameRoot, candidatesForGameDir, versionsCount, scanGameDirs };
