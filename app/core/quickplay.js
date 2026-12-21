'use strict';

/**
 * 一次点击进存档（Minecraft 1.20+ quickPlay）的公共规则：GUI 与 CLI 共用。
 *
 * GUI 在 main.js 的 versions:launch 里调用；CLI 在 cmdLaunch 里调用。
 * 这样"选哪个存档""什么版本支持""存档名校验"只有一份实现，不会出现
 * GUI 默认直接进存档、CLI 却停在主菜单的差异。
 */

const fs = require('fs');
const path = require('path');

// MC 1.20 起原生支持 --quickPlaySingleplayer；版本号形如 "1.21.1"、"1.20"、"24w14a"（快照不认）
function supportsQuickPlay(mcVersion) {
  const match = String(mcVersion || '').match(/^(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || minor >= 20;
}

// 判断一个名字能不能当存档目录名（不能用路径分隔符或 . / ..）
function isSafeSaveName(name) {
  const text = String(name || '');
  if (!text || text === '.' || text === '..') return false;
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(text)) return false;
  return path.basename(text) === text;
}

function saveInfo(savesDir, name) {
  const dir = path.join(savesDir, name);
  try {
    if (!fs.statSync(dir).isDirectory()) return null;
    const stat = fs.statSync(path.join(dir, 'level.dat'));
    if (!stat.isFile()) return null;
    return { name, time: stat.mtimeMs };
  } catch (_) {
    return null;
  }
}

// 列出可用存档：只认带 level.dat 的目录，按 level.dat 修改时间从新到旧
function listSaves(savesDir) {
  let entries = [];
  try {
    entries = fs.readdirSync(savesDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  const list = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const info = saveInfo(savesDir, entry.name);
    if (info) list.push(info);
  }
  return list.sort((a, b) => b.time - a.time || a.name.localeCompare(b.name));
}

// 最近改动的存档名；没有存档返回 ''
function pickRecentSave(savesDir) {
  const list = listSaves(savesDir);
  return list.length ? list[0].name : '';
}

/**
 * 算出这次启动要不要带 quickPlay、带哪个存档。
 *
 * 入参：
 *   launchRoot  游戏实际工作目录（隔离实例是 versions/<id>，共用版本是 .minecraft）
 *   mcVersion   该版本的 MC 版本号（"1.21.1" 等）
 *   enabled     设置/命令行是否允许自动进档（默认 true）
 *   saveName    用户显式指定的存档名（CLI --quick-play <存档名>）
 *
 * 返回 { save, reason, saves? }
 *   save   要传给 --quickPlaySingleplayer 的存档名；'' 表示停在主菜单
 *   reason 'disabled' | 'unsupported-version' | 'no-saves' | 'recent' | 'explicit' | 'save-not-found' | 'invalid-save-name'
 *   saves  仅 save-not-found / invalid-save-name 时附带，便于 CLI 列出可选存档
 */
function resolveQuickPlay({ launchRoot, mcVersion, enabled = true, saveName = '' } = {}) {
  if (enabled === false) return { save: '', reason: 'disabled' };
  if (!supportsQuickPlay(mcVersion)) return { save: '', reason: 'unsupported-version' };
  const savesDir = path.join(launchRoot || '', 'saves');
  const requested = saveName == null ? '' : String(saveName);
  if (requested) {
    if (!isSafeSaveName(requested)) {
      return { save: '', reason: 'invalid-save-name', saves: listSaves(savesDir) };
    }
    if (!saveInfo(savesDir, requested)) {
      return { save: '', reason: 'save-not-found', saves: listSaves(savesDir) };
    }
    return { save: requested, reason: 'explicit' };
  }
  const recent = pickRecentSave(savesDir);
  if (!recent) return { save: '', reason: 'no-saves' };
  return { save: recent, reason: 'recent' };
}

module.exports = {
  supportsQuickPlay,
  isSafeSaveName,
  listSaves,
  pickRecentSave,
  resolveQuickPlay,
};
