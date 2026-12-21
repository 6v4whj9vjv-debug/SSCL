'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

// 游戏目录探测（detectGameDir / resolveGameRoot / candidatesForGameDir / scanGameDirs）
// 已挪到纯 Node 的 gamedir.js：CLI、测试和 Electron 主进程用同一套规则，这里继续原样导出保持兼容
const { detectGameDir, resolveGameRoot, candidatesForGameDir, versionsCount, scanGameDirs } = require('./gamedir');

const CONFIG_NAME = 'sscl.json';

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
