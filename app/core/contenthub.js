'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');
const download = require('./download');
const versionsApi = require('./versions');
const gameContent = require('./content');

const API = 'https://api.modrinth.com/v2';
// 国内镜像（MCIM）：同时代理 Modrinth 和 CurseForge，官方接口不通时用它
const MCIM = 'https://mod.mcimirror.top';
const MR_MIRROR = `${MCIM}/modrinth/v2`;
const CF_API = `${MCIM}/curseforge/v1`;
const LOADERS = ['fabric', 'forge', 'neoforge', 'quilt'];

// CurseForge 的 classId / 排序字段 / 加载器枚举
const CF_CLASS = { mod: 6, modpack: 4471, resourcepack: 12, shader: 6552, datapack: 6945, world: 17 };
const CF_SORT = { relevance: 2, downloads: 6, newest: 11, updated: 3 };
const CF_LOADER = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };

// 资源类型 -> 安装目录（相对游戏目录 / 版本目录）
const TYPE_DIRS = {
  mod: 'mods',
  resourcepack: 'resourcepacks',
  shader: 'shaderpacks',
  datapack: 'datapacks',
  world: 'saves',
  modpack: '',
};

const TYPE_FACETS = {
  mod: 'mod',
  modpack: 'modpack',
  resourcepack: 'resourcepack',
  shader: 'shader',
  datapack: 'datapack',
};

function safeName(name) {
  const clean = String(name || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, 64) || '整合包';
}

function uniqueDir(root, base) {
  let id = base;
  let index = 2;
  while (fs.existsSync(path.join(root, id))) {
    id = `${base} (${index})`;
    index += 1;
  }
  return id;
}

async function modrinthJson(url) {
  // 走下载模块的请求实现，自动带 UA 与重试
  return download.fetchJson(url);
}

// Modrinth：官方优先，失败了自动走国内镜像；反过来也成立
async function withModrinth(pathAndQuery, preferMirror) {
  const order = preferMirror ? [MR_MIRROR, API] : [API, MR_MIRROR];
  let lastError = null;
  for (const base of order) {
    try {
      return await modrinthJson(`${base}${pathAndQuery}`);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Modrinth 接口不可用');
}

async function cfJson(pathAndQuery) {
  return download.fetchJson(`${CF_API}${pathAndQuery}`);
}

function cfIcon(item) {
  const logo = item && item.logo;
  if (!logo) return '';
  return logo.thumbnailUrl || logo.url || '';
}

async function searchCurseforge({ query, type, loader, gameVersion, offset, limit, sort }) {
  const params = new URLSearchParams({
    gameId: '432',
    classId: String(CF_CLASS[type] || 6),
    index: String(offset || 0),
    pageSize: String(limit || 20),
    sortField: String(CF_SORT[sort] || 2),
    sortOrder: 'desc',
  });
  if (query) params.set('searchFilter', query);
  if (gameVersion) params.set('gameVersion', gameVersion);
  if (loader && CF_LOADER[loader]) params.set('modLoaderType', String(CF_LOADER[loader]));
  const data = await cfJson(`/mods/search?${params.toString()}`);
  const hits = (data.data || []).map((item) => ({
    id: String(item.id),
    slug: item.slug || '',
    title: item.name || '',
    description: item.summary || '',
    icon: cfIcon(item),
    author: (item.authors && item.authors[0] && item.authors[0].name) || '',
    downloads: item.downloadCount || 0,
    follows: item.favoriteCount || 0,
    categories: (item.categories || []).map((c) => (c && c.name ? String(c.name).toLowerCase() : '')).filter(Boolean),
    versions: [],
    projectType: type,
    latestVersion: item.latestFiles && item.latestFiles[0] ? item.latestFiles[0].displayName || '' : '',
  }));
  return { total: (data.pagination && data.pagination.totalCount) || hits.length, hits, source: 'curseforge' };
}

async function search({ query = '', type = 'mod', loader = '', gameVersion = '', offset = 0, limit = 20, sort = 'relevance', source = 'modrinth', mirror = false } = {}) {
  // 只有模组/整合包才按加载器过滤，资源包/光影/地图没有加载器概念
  const effectiveLoader = type === 'mod' || type === 'modpack' ? loader : '';
  if (source === 'curseforge') {
    return searchCurseforge({ query, type, loader: effectiveLoader, gameVersion, offset, limit, sort });
  }
  const projectType = TYPE_FACETS[type] || 'mod';
  const facets = [[`project_type:${projectType}`]];
  if (effectiveLoader && LOADERS.includes(effectiveLoader)) facets.push([`categories:${effectiveLoader}`]);
  if (gameVersion) facets.push([`versions:${gameVersion}`]);
  const params = new URLSearchParams({
    query: query || '',
    limit: String(limit),
    offset: String(offset),
    index: sort,
    facets: JSON.stringify(facets),
  });
  const data = await withModrinth(`/search?${params.toString()}`, mirror);
  return {
    total: data.total_hits || 0,
    source: 'modrinth',
    hits: (data.hits || []).map((hit) => ({
      id: hit.project_id,
      slug: hit.slug,
      title: hit.title,
      description: hit.description,
      icon: hit.icon_url || '',
      author: hit.author,
      downloads: hit.downloads,
      follows: hit.follows,
      categories: hit.categories || [],
      versions: hit.versions || [],
      projectType: hit.project_type,
      latestVersion: hit.latest_version || '',
    })),
  };
}

// 可作为"可选新版本"的游戏版本清单（不列本地已装实例）
let gameVersionCache = { time: 0, list: [] };
async function gameVersions() {
  if (gameVersionCache.list.length && Date.now() - gameVersionCache.time < 30 * 60 * 1000) {
    return gameVersionCache.list;
  }
  let list = [];
  try {
    const tags = await withModrinth('/tag/game_version', false);
    list = tags
      .filter((tag) => tag.version_type === 'release')
      .map((tag) => tag.version)
      .filter((version) => /^\d+\.\d+(\.\d+)?$/.test(version));
  } catch (_) {
    list = [];
  }
  if (!list.length) {
    try {
      const manifest = await download.listVersionsManifest();
      list = manifest.filter((v) => v.type === 'release').map((v) => v.id);
    } catch (_) {
      list = [];
    }
  }
  if (list.length) gameVersionCache = { time: Date.now(), list };
  return list;
}

async function files({ projectId, type = 'mod', loader = '', gameVersion = '', source = 'modrinth', mirror = false } = {}) {
  const effectiveLoader = type === 'mod' || type === 'modpack' ? loader : '';
  if (source === 'curseforge') {
    const params = new URLSearchParams({ pageSize: '50', sortField: '3', sortOrder: 'desc' });
    if (gameVersion) params.set('gameVersion', gameVersion);
    if (effectiveLoader && CF_LOADER[effectiveLoader]) params.set('modLoaderType', String(CF_LOADER[effectiveLoader]));
    const data = await cfJson(`/mods/${projectId}/files?${params.toString()}`);
    return (data.data || [])
      .filter((file) => file.isAvailable !== false && file.downloadUrl)
      .map((file) => ({
        id: String(file.id),
        name: file.displayName || file.fileName,
        versionNumber: file.displayName || file.fileName,
        loaders: [],
        gameVersions: file.gameVersions || [],
        downloads: file.downloadCount || 0,
        files: [
          {
            url: file.downloadUrl,
            filename: file.fileName,
            primary: true,
            size: file.fileLength || file.fileSizeOnDisk || 0,
          },
        ],
      }));
  }
  const params = new URLSearchParams();
  if (effectiveLoader && LOADERS.includes(effectiveLoader)) params.set('loaders', JSON.stringify([effectiveLoader]));
  if (gameVersion) params.set('game_versions', JSON.stringify([gameVersion]));
  const suffix = params.toString() ? `?${params.toString()}` : '';
  const list = await withModrinth(`/project/${projectId}/version${suffix}`, mirror);
  return list.map((v) => ({
    id: v.id,
    name: v.name,
    versionNumber: v.version_number,
    loaders: v.loaders || [],
    gameVersions: v.game_versions || [],
    downloads: v.downloads || 0,
    files: (v.files || []).map((f) => ({ url: f.url, filename: f.filename, primary: Boolean(f.primary), size: f.size, hashes: f.hashes })),
  }));
}

function pickFile(version) {
  if (!version) return null;
  return version.files.find((f) => f.primary) || version.files[0] || null;
}

async function install({ gameDir, projectId, type = 'mod', loader = '', gameVersion = '', versionId = '', saveName = '', source = 'modrinth', mirror = false, onProgress, onLog } = {}) {
  const list = await files({ projectId, type, loader, gameVersion, source, mirror });
  if (!list.length) {
    throw new Error(
      source === 'curseforge'
        ? '这个项目没有可下载文件（作者可能关闭了第三方下载），换一个项目，或者切到 Modrinth 源再试'
        : '没有匹配当前版本 / 加载器的文件，试试切换筛选条件',
    );
  }
  const version = list[0];
  const file = pickFile(version);
  if (!file) throw new Error('该项目没有可下载文件');

  let dir;
  const root = gameContent.versionRoot(gameDir, versionId);
  if (type === 'datapack') {
    if (!saveName) throw new Error('请选择要安装数据包的存档');
    dir = path.join(root, 'saves', saveName, 'datapacks');
  } else if (type === 'modpack') {
    throw new Error('整合包请使用整合包安装流程');
  } else if (type === 'world') {
    dir = path.join(root, 'saves');
  } else {
    dir = path.join(root, TYPE_DIRS[type] || 'mods');
  }
  fs.mkdirSync(dir, { recursive: true });

  // 世界/地图是压缩包，要解开成 saves\<存档名> 才能被游戏识别
  if (type === 'world') {
    const tmp = path.join(os.tmpdir(), `sscl-world-${projectId}-${Date.now()}.zip`);
    if (onLog) onLog(`下载地图 ${file.filename} → ${dir}`);
    await download.downloadTo(
      file.url,
      tmp,
      (p) => onProgress && onProgress({ ...p, projectId, phase: 'download' }),
      { size: file.size },
    );
    const zip = new AdmZip(tmp);
    const entries = zip.getEntries().filter((e) => !e.isDirectory);
    const tops = new Set(entries.map((e) => e.entryName.split('/')[0]));
    const baseName = safeName(path.basename(file.filename, path.extname(file.filename))).slice(0, 40);
    const singleRoot = tops.size === 1 ? [...tops][0] : '';
    const saveDir = path.join(dir, singleRoot && entries.some((e) => e.entryName === `${singleRoot}/level.dat`) ? singleRoot : baseName);
    fs.mkdirSync(saveDir, { recursive: true });
    for (const entry of entries) {
      const rel = singleRoot && entry.entryName.startsWith(`${singleRoot}/`) ? entry.entryName.slice(singleRoot.length + 1) : entry.entryName;
      if (!rel) continue;
      const target = path.join(saveDir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, entry.getData());
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch (_) {
      /* ignore */
    }
    if (onLog) onLog(`已安装地图 ${path.basename(saveDir)}`);
    return { file: saveDir, dir, filename: path.basename(saveDir), versionName: version.name, versionNumber: version.versionNumber };
  }

  const dest = path.join(dir, file.filename);
  if (onLog) onLog(`下载 ${file.filename} → ${dir}`);
  await download.downloadTo(
    file.url,
    dest,
    (p) => onProgress && onProgress({ ...p, projectId, phase: 'download' }),
    { size: file.size },
  );
  if (onLog) onLog(`已安装 ${file.filename}（${version.name}）`);
  return { file: dest, dir, filename: file.filename, versionName: version.name, versionNumber: version.versionNumber };
}

/* ------------------------------- 整合包安装 ------------------------------ */

async function ensureVanilla(gameDir, mcVersion, onLog) {
  const dir = path.join(gameDir, 'versions', mcVersion);
  const info = versionsApi.readVersion(dir, mcVersion);
  if (info && info.isInstalled) return false;
  if (onLog) onLog(`先安装原版 ${mcVersion} 作为整合包基础…`);
  await download.installVersion(gameDir, mcVersion, { onLog });
  return true;
}

async function loaderProfile(mcVersion, loader, loaderVersion) {
  if (loader === 'fabric') {
    return download.fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${mcVersion}/${loaderVersion}/profile/json`);
  }
  if (loader === 'quilt') {
    return download.fetchJson(`https://meta.quiltmc.org/v3/versions/loader/${mcVersion}/${loaderVersion}/profile/json`);
  }
  return null;
}

function extractOverrides(zip, instanceDir) {
  let count = 0;
  for (const entry of zip.getEntries()) {
    const name = entry.entryName;
    const match = name.match(/^(client-)?overrides\/(.+)$/);
    if (!match || entry.isDirectory) continue;
    const target = path.join(instanceDir, match[2]);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
    count += 1;
  }
  return count;
}

async function installModpack({ gameDir, projectId, gameVersion = '', source = 'modrinth', mirror = false, onProgress, onLog } = {}) {
  if (source === 'curseforge') {
    throw new Error('CurseForge 整合包是 manifest.json 格式，暂时不能自动安装；请切到 Modrinth 源装同等整合包，或用「导入版本」装本地整合包');
  }
  const list = await files({ projectId, type: 'modpack', gameVersion, source, mirror });
  if (!list.length) throw new Error('该整合包没有匹配的版本文件');
  const version = list[0];
  const file = pickFile(version);
  if (!file) throw new Error('整合包没有可下载文件');

  const tmp = path.join(os.tmpdir(), `sscl-pack-${projectId}-${Date.now()}.mrpack`);
  if (onLog) onLog(`下载整合包 ${file.filename}`);
  await download.downloadTo(
    file.url,
    tmp,
    (p) => onProgress && onProgress({ ...p, phase: 'pack' }),
    { size: file.size },
  );
  const zip = new AdmZip(tmp);
  const indexEntry = zip.getEntry('modrinth.index.json');
  if (!indexEntry) throw new Error('文件不是有效的 Modrinth 整合包（缺少 modrinth.index.json）');
  const index = JSON.parse(zip.readAsText(indexEntry));
  const deps = index.dependencies || {};
  const mcVersion = deps.minecraft || gameVersion;
  if (!mcVersion) throw new Error('整合包没有声明 Minecraft 版本');
  if (onLog) onLog(`整合包：${index.name || version.name} · MC ${mcVersion}`);

  const versionsRoot = path.join(gameDir, 'versions');
  fs.mkdirSync(versionsRoot, { recursive: true });
  const instanceId = uniqueDir(versionsRoot, safeName(index.name || version.name));
  const instanceDir = path.join(versionsRoot, instanceId);
  fs.mkdirSync(instanceDir, { recursive: true });

  await ensureVanilla(gameDir, mcVersion, onLog);

  const loaderKey = deps['fabric-loader'] ? 'fabric' : deps['quilt-loader'] ? 'quilt' : deps.forge ? 'forge' : deps.neoforge ? 'neoforge' : '';
  let json = null;
  let loaderNote = '';
  if (loaderKey === 'fabric' || loaderKey === 'quilt') {
    const loaderVersion = deps[`${loaderKey}-loader`];
    try {
      json = await loaderProfile(mcVersion, loaderKey, loaderVersion);
      if (onLog) onLog(`已生成 ${loaderKey} ${loaderVersion} 的加载器配置`);
    } catch (err) {
      if (onLog) onLog(`加载器配置获取失败：${err.message}`);
      loaderNote = `未能获取 ${loaderKey} 加载器配置，请手动安装 ${loaderKey}`;
    }
  } else if (loaderKey === 'forge' || loaderKey === 'neoforge') {
    loaderNote = `该整合包使用 ${loaderKey} ${deps[loaderKey]}，需要先用官方安装器装好该加载器，再启动本版本`;
    if (onLog) onLog(loaderNote);
  }
  if (!json) json = { id: instanceId, inheritsFrom: mcVersion, type: 'release' };
  json.id = instanceId;
  json.inheritsFrom = mcVersion;
  json.ssclGameDir = 'version';
  json.type = 'release';
  if (!json.mainClass) json.mainClass = 'net.minecraft.client.main.Main';
  fs.writeFileSync(path.join(instanceDir, `${instanceId}.json`), JSON.stringify(json, null, 2), 'utf8');

  // 整合包内的配置/资源
  const overrideCount = extractOverrides(zip, instanceDir);
  if (onLog) onLog(`已解压 overrides ${overrideCount} 个文件`);
  fs.mkdirSync(path.join(instanceDir, 'mods'), { recursive: true });

  // 下载依赖文件：文件级并发（原来是一个一个排队，几十个模组能等十几分钟）
  const items = (index.files || []).filter((f) => !(f.env && f.env.client === 'unsupported'));
  const tasks = items
    .map((item) => ({
      url: (item.downloads || [])[0],
      dest: path.join(instanceDir, item.path),
      size: item.fileSize,
    }))
    .filter((task) => task.url);
  const result = await download.runTasks(tasks, {
    concurrency: download.getConfig().concurrency,
    onLog,
    onProgress: (p) => onProgress && onProgress({ ...p, phase: 'files', projectId }),
  });
  const done = result.total || tasks.length;
  const failed = result.failed;
  try {
    fs.rmSync(tmp, { force: true });
  } catch (_) {
    /* ignore */
  }
  if (onLog) onLog(`整合包安装完成：${instanceId}（${done - failed}/${done} 个文件）`);
  return {
    id: instanceId,
    dir: instanceDir,
    mcVersion,
    loader: loaderKey || 'vanilla',
    files: done,
    failed,
    overrides: overrideCount,
    note: loaderNote,
    name: index.name || version.name,
  };
}

module.exports = { search, files, gameVersions, install, installModpack, LOADERS, TYPE_DIRS };
