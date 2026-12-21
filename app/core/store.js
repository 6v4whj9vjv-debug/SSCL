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

// 默认目录对齐：只在"上次玩的实例确实在另一个目录里"时才换，避免两个目录互相抢。
// 单纯"另一个目录里有个更新的文件夹"只作为界面提示，不自动切。
function alignToRecentVersion(currentDir, lastVersionId) {
  if (!lastVersionId) return '';
  const current = path.resolve(currentDir || '');
  if (fs.existsSync(path.join(current, 'versions', lastVersionId))) return '';
  for (const dir of candidatesForGameDir()) {
    const root = resolveGameRoot(dir);
    const resolved = path.resolve(root);
    if (resolved === current) continue;
    if (versionsCount(root) <= 0) continue;
    if (fs.existsSync(path.join(resolved, 'versions', lastVersionId))) return resolved;
  }
  return '';
}

// 默认更新源：本项目自己的 GitHub Releases
const DEFAULT_UPDATE_SOURCE = 'https://github.com/6v4whj9vjv-debug/SSCL';

const defaults = () => ({
  gameDir: detectGameDir(),
  gameDirPicked: false,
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
    // 老版本默认值会跳到上一级目录，导致界面看不到启动器旁边的 .minecraft；
    // 但玩家正在用的目录只要还有版本，就绝不能悄悄换掉（换了他的东西就像"消失"了）。
    if (!parsed || !parsed.gameDirPicked) {
      const saved = merged.gameDir || '';
      const savedCount = saved ? versionsCount(resolveGameRoot(saved)) : -1;
      if (savedCount <= 0) {
        const detected = detectGameDir();
        if (detected && path.resolve(detected) !== path.resolve(saved)) {
          merged.gameDir = detected;
          merged.gameDirPrev = saved || merged.gameDirPrev;
          this.needsSave = true;
        }
      } else {
        // 目录里已经有版本，但玩家最近装/玩的实例在另一个目录：默认对齐到那个目录，
        // 同时把原来的目录记进 gameDirPrev，一键就能切回来（不再"默认开成别的整合包"）
        const aligned = alignToRecentVersion(merged.gameDir, merged.lastVersionId);
        if (aligned && path.resolve(aligned) !== path.resolve(merged.gameDir)) {
          merged.gameDirPrev = merged.gameDir;
          merged.gameDir = aligned;
          merged.gameDirAutoNote = `已按你最近的实例把游戏目录切到 ${aligned}，原目录已记住，可以一键恢复`;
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
    // 自动对齐的提示只在"当前目录确实是它写的那一个"时才保留，避免过期文案一直挂着
    if (merged.gameDirAutoNote && !String(merged.gameDirAutoNote).includes(merged.gameDir)) {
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

module.exports = { getStore, detectGameDir, resolveGameRoot, candidatesForGameDir, versionsCount };
