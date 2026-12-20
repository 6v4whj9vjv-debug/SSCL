'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AdmZip = require('adm-zip');
const nbt = require('./nbt');

function serversFile(gameDir) {
  return path.join(gameDir, 'servers.dat');
}

function readServers(gameDir) {
  const file = serversFile(gameDir);
  if (!fs.existsSync(file)) return [];
  try {
    const raw = zlib.gunzipSync(fs.readFileSync(file));
    const root = nbt.parse(raw);
    const list = (root.servers && root.servers.value) || root.servers || [];
    return (Array.isArray(list) ? list : []).map((s, index) => ({
      index,
      name: s.name || '未命名',
      ip: s.ip || '',
      icon: s.icon || '',
      acceptTextures: Boolean(s.acceptTextures),
      hidden: Boolean(s.hidden),
    }));
  } catch (err) {
    console.warn('读取 servers.dat 失败', err.message);
    return [];
  }
}

function writeServers(gameDir, servers) {
  const root = {
    servers: servers.map((s) => ({
      name: s.name || '未命名服务器',
      ip: s.ip || '',
      icon: s.icon || '',
      acceptTextures: { __t: nbt.TAG.BYTE, v: s.acceptTextures === false ? 0 : 1 },
    })),
  };
  const data = nbt.serialize(root);
  fs.mkdirSync(gameDir, { recursive: true });
  fs.writeFileSync(serversFile(gameDir), zlib.gzipSync(data));
  return true;
}

const KINDS = {
  mods: { label: '模组', exts: ['.jar', '.jar.disabled', '.zip'], toggleable: true },
  resourcepacks: { label: '资源包', exts: ['.zip', '.zip.disabled', '.jar'], toggleable: true },
  shaderpacks: { label: '光影包', exts: ['.zip', '.zip.disabled'], toggleable: true },
  saves: { label: '存档', exts: [], toggleable: false, dirs: true },
};

// 版本是否使用"版本隔离"（整合包实例）——与 launcher.js 的启动规则保持一致
const ISOLATION_MARKERS = ['mods', 'saves', 'shaderpacks', 'resourcepacks', 'config'];

function isIsolated(gameDir, versionId) {
  if (!versionId) return false;
  const dir = path.join(gameDir, 'versions', versionId);
  try {
    const json = JSON.parse(fs.readFileSync(path.join(dir, `${versionId}.json`), 'utf8'));
    if (json.ssclGameDir === 'version') return true;
    if (json.ssclGameDir === 'root') return false;
  } catch (_) {
    /* 没有版本 json 时按目录内容判断 */
  }
  return ISOLATION_MARKERS.some((name) => {
    try {
      return fs.statSync(path.join(dir, name)).isDirectory();
    } catch (_) {
      return false;
    }
  });
}

// 把"版本隔离"显式写进版本 JSON，避免每次靠目录内容猜（老实例自动迁移）
function ensureIsolationMarker(gameDir, versionId) {
  const dir = path.join(gameDir, 'versions', versionId);
  let jsonPath = path.join(dir, `${versionId}.json`);
  if (!fs.existsSync(jsonPath)) {
    try {
      const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.json'));
      if (!files.length) return false;
      jsonPath = path.join(dir, files[0]);
    } catch (_) {
      return false;
    }
  }
  try {
    const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (json.ssclGameDir) return false;
    if (!isIsolated(gameDir, versionId)) return false;
    json.ssclGameDir = 'version';
    fs.writeFileSync(jsonPath, JSON.stringify(json, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function migrateIsolation(gameDir) {
  const versionsRoot = path.join(gameDir, 'versions');
  const migrated = [];
  let entries = [];
  try {
    entries = fs.readdirSync(versionsRoot, { withFileTypes: true });
  } catch (_) {
    return migrated;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (ensureIsolationMarker(gameDir, entry.name)) migrated.push(entry.name);
  }
  return migrated;
}

function versionRoot(gameDir, versionId) {
  if (!versionId) return gameDir;
  return isIsolated(gameDir, versionId) ? path.join(gameDir, 'versions', versionId) : gameDir;
}

function resolveDir(gameDir, kind, versionId) {
  return path.join(versionRoot(gameDir, versionId), kind);
}

function dirSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) stack.push(full);
        else total += fs.statSync(full).size;
      } catch (_) {
        /* ignore */
      }
    }
  }
  return total;
}

function readModMeta(file) {
  const meta = { loader: '未知', name: path.basename(file).replace(/\.jar(\.disabled)?$/i, ''), version: '', authors: [], description: '' };
  try {
    const zip = new AdmZip(file);
    const fabric = zip.getEntry('fabric.mod.json');
    if (fabric) {
      const json = JSON.parse(zip.readAsText(fabric));
      meta.loader = 'Fabric';
      meta.name = json.name || meta.name;
      meta.version = json.version || '';
      meta.authors = (json.authors || []).map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean);
      meta.description = typeof json.description === 'string' ? json.description : '';
      return meta;
    }
    const quilt = zip.getEntry('quilt.mod.json');
    if (quilt) {
      const json = JSON.parse(zip.readAsText(quilt));
      meta.loader = 'Quilt';
      meta.name = (json.quilt_loader && json.quilt_loader.metadata && json.quilt_loader.metadata.name) || meta.name;
      meta.version = (json.quilt_loader && json.quilt_loader.version) || '';
      return meta;
    }
    const toml = zip.getEntry('META-INF/mods.toml') || zip.getEntry('META-INF/neoforge.mods.toml');
    if (toml) {
      const text = zip.readAsText(toml);
      meta.loader = toml.entryName.includes('neoforge') ? 'NeoForge' : 'Forge';
      const name = text.match(/displayName\s*=\s*"([^"]+)"/);
      const version = text.match(/version\s*=\s*"([^"]+)"/);
      const authors = text.match(/authors\s*=\s*"([^"]+)"/);
      const desc = text.match(/description\s*=\s*"""([\s\S]*?)"""/) || text.match(/description\s*=\s*"([^"]+)"/);
      if (name) meta.name = name[1];
      if (version) meta.version = version[1];
      if (authors) meta.authors = authors[1].split(',').map((s) => s.trim());
      if (desc) meta.description = desc[1].trim().slice(0, 200);
      return meta;
    }
    const legacy = zip.getEntry('mcmod.info');
    if (legacy) {
      const text = zip.readAsText(legacy);
      const json = JSON.parse(text.startsWith('[') ? text : `[${text}]`.replace(/}\s*{/g, '},{'));
      const first = Array.isArray(json) ? json[0] : json;
      if (first) {
        meta.loader = 'Forge';
        meta.name = first.name || meta.name;
        meta.version = first.version || '';
        meta.authors = first.authorList || (first.author ? [first.author] : []);
        meta.description = (first.description || '').slice(0, 200);
      }
      return meta;
    }
  } catch (err) {
    meta.error = err.message;
  }
  return meta;
}

function listContent(gameDir, kind, options = {}) {
  const config = KINDS[kind];
  if (!config) throw new Error(`未知类型: ${kind}`);
  const dir = resolveDir(gameDir, kind, options.versionId);
  const root = versionRoot(gameDir, options.versionId);
  const items = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return { dir, root, isolated: root !== gameDir, items: [], exists: false };
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (kind === 'saves') {
      if (!entry.isDirectory()) continue;
      const stats = fs.statSync(full);
      items.push({
        name: entry.name,
        path: full,
        enabled: true,
        isDir: true,
        size: dirSize(full),
        mtime: stats.mtimeMs,
      });
      continue;
    }
    if (entry.isDirectory() && kind === 'resourcepacks') {
      items.push({ name: entry.name, path: full, enabled: true, isDir: true, size: dirSize(full), mtime: fs.statSync(full).mtimeMs });
      continue;
    }
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (!config.exts.some((ext) => lower.endsWith(ext))) continue;
    const disabled = lower.endsWith('.disabled');
    const stats = fs.statSync(full);
    items.push({
      name: disabled ? entry.name.replace(/\.disabled$/i, '') : entry.name,
      path: full,
      enabled: !disabled,
      isDir: false,
      size: stats.size,
      mtime: stats.mtimeMs,
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return { dir, root, isolated: root !== gameDir, items, exists: true };
}

function toggleContent(filePath) {
  const disabled = filePath.toLowerCase().endsWith('.disabled');
  const target = disabled ? filePath.replace(/\.disabled$/i, '') : `${filePath}.disabled`;
  fs.renameSync(filePath, target);
  return target;
}

function deleteContent(filePath) {
  fs.rmSync(filePath, { recursive: true, force: true });
  return true;
}

module.exports = {
  listContent,
  readModMeta,
  toggleContent,
  deleteContent,
  resolveDir,
  versionRoot,
  isIsolated,
  ensureIsolationMarker,
  migrateIsolation,
  readServers,
  writeServers,
};
