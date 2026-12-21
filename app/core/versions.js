'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const LOADER_LABELS = [
  // 注意顺序：NeoForge 的 JSON 里也有 net.fabricmc（mixin），必须先匹配 NeoForge
  { key: 'neoforge', match: /net\.neoforged/i, label: 'NeoForge' },
  { key: 'forge', match: /net\.minecraftforge/i, label: 'Forge' },
  { key: 'quilt', match: /org\.quiltmc/i, label: 'Quilt' },
  { key: 'fabric', match: /net\.fabricmc/i, label: 'Fabric' },
  { key: 'optifine', match: /optifine/i, label: 'OptiFine' },
];

function findVersionJson(dir, folderName) {
  const preferred = path.join(dir, `${folderName}.json`);
  if (fs.existsSync(preferred)) return preferred;
  try {
    const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.json'));
    if (!files.length) return null;
    if (files.length === 1) return path.join(dir, files[0]);
    files.sort((a, b) => fs.statSync(path.join(dir, b)).size - fs.statSync(path.join(dir, a)).size);
    return path.join(dir, files[0]);
  } catch (_) {
    return null;
  }
}

function detectLoader(json) {
  const libs = (json.libraries || []).map((l) => l.name || '').join(' ');
  const haystack = `${json.mainClass || ''} ${libs}`;
  for (const item of LOADER_LABELS) {
    if (item.match.test(haystack)) return { key: item.key, label: item.label };
  }
  return { key: 'vanilla', label: '原版' };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// 从版本 JSON 推断真实的 Minecraft 版本号（加载器版本 / 整合包实例都可能不叫 1.x）
function guessMcVersion(json) {
  const plain = (s) => (/^\d+\.\d+(\.\d+)?$/.test(String(s || '')) ? String(s) : '');
  if (plain(json.inheritsFrom)) return json.inheritsFrom;
  if (plain(json.id)) return json.id;
  const text = JSON.stringify({
    args: json.arguments || json.minecraftArguments || '',
    libs: (json.libraries || []).map((l) => l.name).join(' '),
    main: json.mainClass || '',
  });
  const fml = text.match(/--fml\.mcVersion[\s\S]{0,40}?(\d+\.\d+(?:\.\d+)?)/);
  if (fml) return fml[1];
  const forge = text.match(/net\.minecraftforge:forge:(\d+\.\d+(?:\.\d+)?)-/);
  if (forge) return forge[1];
  const neoLegacy = text.match(/net\.neoforged:forge:(\d+\.\d+(?:\.\d+)?)-/);
  if (neoLegacy) return neoLegacy[1];
  const neo = text.match(/net\.neoforged:neoforge:(\d+)\.(\d+)/);
  if (neo) return `1.${neo[1]}.${neo[2]}`;
  const mc = text.match(/minecraft-client-(\d+\.\d+(?:\.\d+)?)/);
  if (mc) return mc[1];
  return '';
}

// 目标 MC 版本要求的最低 Java 主版本
function requiredJavaFor(mcVersion, fallback) {
  const match = String(mcVersion || '').match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (match) {
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3] || 0);
    if (major > 1 || (major === 1 && (minor > 20 || (minor === 20 && patch >= 5)))) return 21;
    if (major === 1 && minor >= 18) return 17;
    if (major === 1 && minor >= 17) return 16;
    return 8;
  }
  return Number(fallback) || 8;
}

// 坏 json / 空目录不再静默丢弃，返回一个"损坏实例"，让界面上能看到并删除或修复
function corruptedVersion(versionDir, folderName, jsonPath, error) {
  let mtime = new Date(0).toISOString();
  try {
    mtime = fs.statSync(jsonPath || versionDir).mtime.toISOString();
  } catch (_) {
    /* ignore */
  }
  const jarPath = path.join(versionDir, `${folderName}.jar`);
  return {
    id: folderName,
    jsonPath: jsonPath || '',
    jarPath: fs.existsSync(jarPath) ? jarPath : '',
    dir: versionDir,
    type: 'unknown',
    releaseTime: mtime,
    javaVersion: 0,
    javaRequired: 0,
    mcVersion: '',
    mainClass: '',
    inheritsFrom: '',
    loader: { key: 'broken', label: '损坏' },
    size: fs.existsSync(jarPath) ? fs.statSync(jarPath).size : 0,
    jsonSize: 0,
    isolated: false,
    modsDir: path.join(path.dirname(path.dirname(versionDir)), 'mods'),
    isInstalled: false,
    corrupted: true,
    error,
    raw: {},
  };
}

function readVersion(versionDir, folderName) {
  if (!fs.existsSync(versionDir)) return null;
  const jsonPath = findVersionJson(versionDir, folderName);
  if (!jsonPath) return corruptedVersion(versionDir, folderName, '', '版本目录里没有 json 文件');
  let json;
  try {
    json = readJson(jsonPath);
  } catch (err) {
    return corruptedVersion(versionDir, folderName, jsonPath, `版本 JSON 解析失败：${err.message}`);
  }
  if (!json || typeof json !== 'object') {
    return corruptedVersion(versionDir, folderName, jsonPath, '版本 JSON 内容不是对象');
  }
  const jarPath = path.join(versionDir, `${folderName}.jar`);
  const stats = fs.statSync(jsonPath);
  const mcVersion = guessMcVersion(json);
  // 版本隔离：json 明确标记优先，老实例按目录内容判定（与 content.isIsolated 规则一致）
  const isolated =
    json.ssclGameDir === 'version' ||
    (json.ssclGameDir !== 'root' &&
      ['mods', 'saves', 'shaderpacks', 'resourcepacks', 'config'].some((name) => {
        try {
          return fs.statSync(path.join(versionDir, name)).isDirectory();
        } catch (_) {
          return false;
        }
      }));
  return {
    id: folderName,
    jsonPath,
    jarPath: fs.existsSync(jarPath) ? jarPath : '',
    dir: versionDir,
    type: json.type || 'release',
    releaseTime: json.releaseTime || json.time || stats.mtime.toISOString(),
    javaVersion: (json.javaVersion && json.javaVersion.majorVersion) || requiredJavaFor(mcVersion),
    javaRequired: (json.javaVersion && json.javaVersion.majorVersion) || requiredJavaFor(mcVersion),
    mcVersion,
    mainClass: json.mainClass || '',
    inheritsFrom: json.inheritsFrom || '',
    loader: detectLoader(json),
    size: fs.existsSync(jarPath) ? fs.statSync(jarPath).size : 0,
    jsonSize: stats.size,
    isolated,
    // 共用 mods 在游戏根目录：versions/<id> 的上两级才是 .minecraft，
    // 只上跳一级会得到 versions/mods（不存在的目录），模组数就会显示成 0
    modsDir: path.join(isolated ? versionDir : path.dirname(path.dirname(versionDir)), 'mods'),
    isInstalled: fs.existsSync(jarPath) || Boolean(json.inheritsFrom),
    raw: json,
  };
}

function scanVersions(gameDir) {
  const versionsDir = path.join(gameDir, 'versions');
  if (!fs.existsSync(versionsDir)) return [];
  const list = [];
  for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(versionsDir, entry.name);
    const info = readVersion(dir, entry.name);
    if (info) list.push(info);
  }
  list.sort((a, b) => new Date(b.releaseTime) - new Date(a.releaseTime));
  return list;
}

function findVersionDir(gameDir, id) {
  return path.join(gameDir, 'versions', id);
}

// 库的唯一标识：group:artifact[:classifier]，忽略版本号，用于子版本覆盖父版本
function libraryKey(lib) {
  const parts = String((lib && lib.name) || '').split(':');
  if (parts.length < 2) return '';
  const group = parts[0];
  const artifact = parts[1];
  const classifier = parts[3] || '';
  return `${group}:${artifact}${classifier ? `:${classifier}` : ''}`;
}

// 合并父子版本的库列表：同一个 group:artifact(:classifier) 只保留一份，子版本覆盖父版本
// 必须去重，否则 classpath 里会出现同名 jar（如两份 gson-2.10.1.jar），
// Forge/NeoForge 的 UnionFileSystem 会直接抛 "Duplicate key" 崩溃。
function mergeLibraries(parentLibs, childLibs) {
  const list = [];
  const index = new Map();
  for (const lib of [...(parentLibs || []), ...(childLibs || [])]) {
    if (!lib || typeof lib !== 'object') continue;
    const key = libraryKey(lib);
    if (key && index.has(key)) {
      list[index.get(key)] = lib;
    } else {
      if (key) index.set(key, list.length);
      list.push(lib);
    }
  }
  return list;
}

function mergeJson(child, parent) {
  if (!parent) {
    const only = { ...child };
    only.libraries = mergeLibraries([], child.libraries);
    return only;
  }
  const merged = { ...parent, ...child };
  merged.libraries = mergeLibraries(parent.libraries, child.libraries);
  merged.arguments = {
    game: [...((parent.arguments && parent.arguments.game) || []), ...((child.arguments && child.arguments.game) || [])],
    jvm: [...((parent.arguments && parent.arguments.jvm) || []), ...((child.arguments && child.arguments.jvm) || [])],
  };
  if (!merged.arguments.game.length) delete merged.arguments;
  merged.minecraftArguments = child.minecraftArguments || parent.minecraftArguments || '';
  return merged;
}

// 递归解析 inheritsFrom，得到完整可启动的描述
function resolveVersion(gameDir, id, seen = new Set()) {
  if (seen.has(id)) throw new Error(`版本继承出现循环: ${id}`);
  seen.add(id);
  const dir = findVersionDir(gameDir, id);
  const info = readVersion(dir, id);
  if (!info) throw new Error(`找不到版本 ${id}`);
  if (info.corrupted) throw new Error(`版本 ${id} 已损坏：${info.error}`);
  let json = info.raw;
  if (info.inheritsFrom) {
    const parent = resolveVersion(gameDir, info.inheritsFrom, seen);
    json = mergeJson(json, parent.json);
  } else {
    json = mergeJson(json, null);
  }
  return { info, json, dir };
}

function systemVersion() {
  try {
    if (typeof process.getSystemVersion === 'function') return process.getSystemVersion();
  } catch (_) {
    /* ignore */
  }
  return os.release();
}

function ruleAllowed(rules, features) {
  if (!Array.isArray(rules) || !rules.length) return true;
  let allowed = false;
  for (const rule of rules) {
    const os_ = rule.os || {};
    let match = true;
    if (os_.name && os_.name !== 'windows') match = false;
    if (os_.arch && !process.arch.includes(os_.arch === 'x86' ? 'ia32' : os_.arch)) match = false;
    if (os_.version && !new RegExp(os_.version).test(systemVersion())) match = false;
    if (rule.features) {
      for (const [key, val] of Object.entries(rule.features)) {
        if (Boolean(features[key]) !== Boolean(val)) match = false;
      }
    }
    if (match) allowed = rule.action === 'allow';
  }
  return allowed;
}

function mavenPath(name) {
  const parts = name.split(':');
  if (parts.length < 3) return '';
  const [group, artifact, version] = parts;
  const classifier = parts.length > 3 ? parts[3] : '';
  const ext = parts.length > 4 && parts[4] ? parts[4] : 'jar';
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
  return path.join(...group.split('.'), artifact, version, file);
}

function libraryPath(gameDir, lib) {
  const artifact = lib.downloads && lib.downloads.artifact;
  const rel = (artifact && artifact.path) || mavenPath(lib.name || '');
  if (!rel) return null;
  return {
    abs: path.join(gameDir, 'libraries', rel),
    rel,
    url: (artifact && artifact.url) || '',
    size: (artifact && artifact.size) || 0,
  };
}

module.exports = {
  scanVersions,
  readVersion,
  resolveVersion,
  ruleAllowed,
  libraryPath,
  mavenPath,
  mergeJson,
  mergeLibraries,
  libraryKey,
  guessMcVersion,
  requiredJavaFor,
  findVersionJson,
  detectLoader,
};
