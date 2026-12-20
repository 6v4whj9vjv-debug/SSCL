'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const download = require('./download');
const versionsApi = require('./versions');
const launcher = require('./launcher');
const paths = require('./paths');

const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases';
const FORGE_MAVEN = 'https://maven.minecraftforge.net';
const FABRIC_META = 'https://meta.fabricmc.net/v2';
const QUILT_META = 'https://meta.quiltmc.org/v3';

const LOADERS = {
  neoforge: { label: 'NeoForge', installer: true },
  forge: { label: 'Forge', installer: true },
  fabric: { label: 'Fabric', installer: false },
  quilt: { label: 'Quilt', installer: false },
};

function compareVersions(a, b) {
  const parse = (v) =>
    String(v)
      .split(/[.-]/)
      .map((part) => {
        const num = Number(part.replace(/[^\d]/g, ''));
        return Number.isFinite(num) ? num : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff;
  }
  return String(a).localeCompare(String(b));
}

function parseMavenVersions(xml) {
  const list = [];
  const re = /<version>([^<]+)<\/version>/g;
  let match = re.exec(xml);
  while (match) {
    list.push(match[1].trim());
    match = re.exec(xml);
  }
  return list;
}

// 加载器清单/元数据走官方直连并缓存，避免每次打开弹窗都等镜像超时
const metaCache = new Map();

async function fetchMeta(url, kind = 'json') {
  const hit = metaCache.get(url);
  if (hit && Date.now() - hit.time < 10 * 60 * 1000) return hit.data;
  const data = kind === 'text' ? await download.fetchText(url) : await download.fetchJson(url);
  metaCache.set(url, { time: Date.now(), data });
  return data;
}

/* ---------------------------- 加载器版本清单 ---------------------------- */

async function listLoaderVersions(loader, mcVersion) {
  const mc = String(mcVersion || '').trim();
  if (!LOADERS[loader]) throw new Error(`不支持的加载器: ${loader}`);
  if (loader === 'fabric' || loader === 'quilt') {
    const base = loader === 'fabric' ? FABRIC_META : QUILT_META;
    const list = await fetchMeta(`${base}/versions/loader`);
    return list.map((item) => ({ version: item.version, stable: item.stable !== false })).slice(0, 60);
  }
  if (loader === 'neoforge') {
    if (!mc) throw new Error('请选择 Minecraft 版本');
    if (mc === '1.20.1') {
      const xml = await fetchMeta(`${NEOFORGE_MAVEN}/net/neoforged/forge/maven-metadata.xml`, 'text');
      return parseMavenVersions(xml)
        .filter((v) => v.startsWith('1.20.1-'))
        .sort(compareVersions)
        .reverse()
        .slice(0, 60)
        .map((v) => ({ version: v, stable: true }));
    }
    // NeoForge 版本号与 MC 的对应关系：1.21 -> 21.0.x，1.21.1 -> 21.1.x，1.21.11 -> 21.11.x
    const parts = mc.split('.');
    const prefix = parts.length >= 3 ? `${parts[1]}.${parts[2]}` : `${parts[1] || ''}.0`;
    const xml = await fetchMeta(`${NEOFORGE_MAVEN}/net/neoforged/neoforge/maven-metadata.xml`, 'text');
    const matched = parseMavenVersions(xml).filter((v) => v.startsWith(`${prefix}.`));
    return matched.sort(compareVersions).reverse().slice(0, 60).map((v) => ({ version: v, stable: true }));
  }
  if (!mc) throw new Error('请选择 Minecraft 版本');
  const xml = await fetchMeta(`${FORGE_MAVEN}/net/minecraftforge/forge/maven-metadata.xml`, 'text');
  return parseMavenVersions(xml)
    .filter((v) => v.startsWith(`${mc}-`))
    .sort(compareVersions)
    .reverse()
    .slice(0, 60)
    .map((v) => ({ version: v, stable: true }));
}

function installerUrl(loader, mcVersion, loaderVersion) {
  if (loader === 'neoforge') {
    const artifact = mcVersion === '1.20.1' ? 'forge' : 'neoforge';
    return `${NEOFORGE_MAVEN}/net/neoforged/${artifact}/${loaderVersion}/${artifact}-${loaderVersion}-installer.jar`;
  }
  if (loader === 'forge') {
    return `${FORGE_MAVEN}/net/minecraftforge/forge/${loaderVersion}/forge-${loaderVersion}-installer.jar`;
  }
  throw new Error(`${loader} 不需要安装器`);
}

/* ----------------------------- 基础环境准备 ----------------------------- */

async function ensureVanilla(gameDir, mcVersion, onLog) {
  const dir = path.join(gameDir, 'versions', mcVersion);
  const info = versionsApi.readVersion(dir, mcVersion);
  if (info && (info.jarPath || info.isInstalled)) return false;
  if (onLog) onLog(`先安装原版 ${mcVersion} 作为加载器基础…`);
  await download.installVersion(gameDir, mcVersion, { onLog, onProgress: () => {} });
  return true;
}

// NeoForge / Forge 安装器没有 launcher_profiles.json 会直接拒绝安装
function ensureLauncherProfiles(gameDir) {
  const file = path.join(gameDir, 'launcher_profiles.json');
  let data = null;
  let dirty = false;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    data = null;
  }
  if (!data || typeof data !== 'object') {
    data = { profiles: {}, selectedProfile: 'SSCL', clientToken: crypto.randomBytes(16).toString('hex') };
    dirty = true;
  }
  if (!data.profiles || typeof data.profiles !== 'object' || Array.isArray(data.profiles)) {
    data.profiles = {};
    dirty = true;
  }
  if (!data.profiles.SSCL) {
    data.profiles.SSCL = { name: 'SSCL', type: 'custom', icon: 'Grass', lastVersionId: 'latest-release' };
    dirty = true;
  }
  if (!data.profiles.SSCL.lastVersionId) {
    data.profiles.SSCL.lastVersionId = 'latest-release';
    dirty = true;
  }
  if (!data.selectedProfile) {
    data.selectedProfile = 'SSCL';
    dirty = true;
  }
  if (!data.clientToken) {
    data.clientToken = crypto.randomBytes(16).toString('hex');
    dirty = true;
  }
  if (!data.authenticationDatabase) {
    data.authenticationDatabase = {};
    dirty = true;
  }
  if (!data.selectedUser) {
    data.selectedUser = {};
    dirty = true;
  }
  if (!data.launcherVersion) {
    data.launcherVersion = { name: 'SSCL', format: 21 };
    dirty = true;
  }
  if (dirty) {
    fs.mkdirSync(gameDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  }
  return { file, created: dirty };
}

/* ------------------------------ 版本目录整理 ----------------------------- */

function scanVersionDirs(gameDir) {
  const root = path.join(gameDir, 'versions');
  const list = [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return list;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const jsonPath = versionsApi.findVersionJson(dir, entry.name);
    if (!jsonPath) continue;
    let json = null;
    try {
      json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch (_) {
      continue;
    }
    list.push({ id: entry.name, dir, jsonPath, json, mtime: fs.statSync(jsonPath).mtimeMs });
  }
  return list;
}

// NeoForge 1.20.5+ 的版本 JSON 不自带客户端 jar，需要把安装器生成的 srg 客户端 jar
// 复制成 <版本id>.jar，否则启动时会 NoClassDefFoundError / NoSuchElement
function findSrgClientJar(gameDir, json) {
  const names = (json.libraries || []).map((lib) => lib.name || '').join(' ');
  const strings = ((json.arguments && json.arguments.game) || []).filter((arg) => typeof arg === 'string');
  const isNeoForge = strings.includes('--fml.neoForgeVersion') || /net\.neoforged/.test(names);
  if (!isNeoForge) return '';
  if (!strings.includes('--fml.neoFormVersion')) return '';
  const mcIndex = strings.indexOf('--fml.mcVersion');
  const mcVersion = mcIndex >= 0 ? strings[mcIndex + 1] : versionsApi.guessMcVersion(json);
  const neoIndex = strings.indexOf('--fml.neoFormVersion');
  const neoForm = neoIndex >= 0 ? strings[neoIndex + 1] : '';
  const root = path.join(gameDir, 'libraries', 'net', 'minecraft', 'client');
  const candidates = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(root);
  } catch (_) {
    return '';
  }
  for (const name of dirs) {
    if (mcVersion && !name.startsWith(`${mcVersion}-`)) continue;
    const dir = path.join(root, name);
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch (_) {
      continue;
    }
    for (const file of files) {
      if (!/-srg\.jar$/i.test(file)) continue;
      candidates.push({ file: path.join(dir, file), score: neoForm && file.includes(neoForm) ? 2 : 1 });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.length ? candidates[0].file : '';
}

// 安装器被中断会留下损坏的 jar，启动时才报错很难排查，这里提前校验
function verifyPatchedLibraries(gameDir, json) {
  for (const lib of json.libraries || []) {
    if (!/^net\.neoforged/.test(lib.name || '')) continue;
    const artifact = lib.downloads && lib.downloads.artifact;
    if (!artifact || !artifact.path) continue;
    const file = path.join(gameDir, 'libraries', artifact.path);
    if (!fs.existsSync(file)) continue;
    try {
      new AdmZip(file);
    } catch (_) {
      throw new Error(`加载器补丁文件损坏：${artifact.path}，请删除对应的版本目录后重新安装`);
    }
  }
}

// 统一版本目录：json 里的 id 与文件夹一致，并保证存在 <id>.jar（安装器产物常叫 *-client.jar）
function normalizeVersionDir(dir, gameDir) {
  const folder = path.basename(dir);
  let jsonPath = versionsApi.findVersionJson(dir, folder);
  if (!jsonPath) throw new Error(`安装完成但没找到版本 JSON：${dir}`);
  const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const targetJson = path.join(dir, `${folder}.json`);
  if (json.id !== folder) {
    json.id = folder;
    if (jsonPath !== targetJson) {
      try {
        fs.renameSync(jsonPath, targetJson);
      } catch (_) {
        /* ignore */
      }
    }
  }
  const targetJar = path.join(dir, `${folder}.jar`);
  let copiedFrom = '';
  if (!fs.existsSync(targetJar)) {
    let picked = '';
    // NeoForge 新版本需要 srg 客户端 jar 作为版本 jar
    if (gameDir) {
      const srg = findSrgClientJar(gameDir, json);
      if (srg) picked = srg;
    }
    if (!picked) {
      let jars = [];
      try {
        jars = fs.readdirSync(dir).filter((name) => /\.jar$/i.test(name));
      } catch (_) {
        /* ignore */
      }
      const local = jars.find((name) => /client/i.test(name)) || jars[0];
      if (local) picked = path.join(dir, local);
    }
    if (picked) {
      fs.copyFileSync(picked, targetJar);
      copiedFrom = path.basename(picked);
    }
  }
  fs.writeFileSync(targetJson, JSON.stringify(json, null, 2), 'utf8');
  return { id: folder, dir, jar: fs.existsSync(targetJar) ? targetJar : '', copiedFrom, json };
}

function existingInstallation(gameDir, loader, mcVersion, loaderVersion) {
  for (const item of scanVersionDirs(gameDir)) {
    if (versionsApi.detectLoader(item.json).key !== loader) continue;
    if (versionsApi.guessMcVersion(item.json) !== mcVersion) continue;
    if (loaderVersion && !item.id.includes(loaderVersion)) continue;
    return item;
  }
  return null;
}

function runInstaller(java, jarFile, gameDir, onLog) {
  return new Promise((resolve, reject) => {
    const args = ['-jar', jarFile, '--installClient', gameDir];
    if (onLog) onLog(`执行安装器: java -jar ${path.basename(jarFile)} --installClient ${gameDir}`);
    const child = spawn(java, args, { cwd: gameDir, windowsHide: true });
    let output = '';
    let settled = false;
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (_) {
        /* ignore */
      }
    }, 20 * 60 * 1000);
    const push = (text) => {
      if (!text) return;
      output += text;
      if (onLog) {
        for (const line of String(text).split(/\r?\n/)) {
          if (line.trim()) onLog(line.trim());
        }
      }
    };
    child.stdout.on('data', (chunk) => push(chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => push(chunk.toString('utf8')));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

function findInstalledVersion(gameDir, loader, before, since, loaderVersion) {
  const snapshot = before || new Set();
  const byLoader = scanVersionDirs(gameDir).filter((item) => versionsApi.detectLoader(item.json).key === loader);
  const fresh = byLoader.filter((item) => !snapshot.has(item.id) || (since && item.mtime >= since));
  // 安装器可能把已有版本原地更新（目录不在快照里），退回按加载器版本号匹配
  const matched = fresh.length
    ? fresh
    : byLoader.filter((item) => Boolean(loaderVersion) && item.id.includes(loaderVersion));
  if (!matched.length) return null;
  matched.sort((a, b) => {
    const aHit = loaderVersion && a.id.includes(loaderVersion) ? 1 : 0;
    const bHit = loaderVersion && b.id.includes(loaderVersion) ? 1 : 0;
    if (aHit !== bHit) return bHit - aHit;
    return b.mtime - a.mtime;
  });
  return matched[0];
}

/* ------------------------------ 安装器依赖预下载 ---------------------------- */

// 安装器直连官方 maven 经常失败，这里先把它的依赖用启动器的多源下载器准备好
function collectInstallerLibraries(installerJar) {
  const tasks = [];
  let zip = null;
  try {
    zip = new AdmZip(installerJar);
  } catch (_) {
    return tasks;
  }
  const files = ['install_profile.json', 'version.json'];
  for (const name of files) {
    const entry = zip.getEntry(name);
    if (!entry) continue;
    let json = null;
    try {
      json = JSON.parse(zip.readAsText(entry));
    } catch (_) {
      continue;
    }
    for (const lib of json.libraries || []) {
      const downloads = lib.downloads || {};
      const items = [];
      if (downloads.artifact) items.push(downloads.artifact);
      for (const cls of Object.values(downloads.classifiers || {})) if (cls) items.push(cls);
      for (const item of items) {
        if (item && item.path && item.url) tasks.push({ url: item.url, path: item.path });
      }
    }
  }
  const seen = new Set();
  return tasks.filter((task) => {
    if (seen.has(task.path)) return false;
    seen.add(task.path);
    return true;
  });
}

async function preseedLibraries(gameDir, installerJar, onLog) {
  const tasks = collectInstallerLibraries(installerJar).filter((task) => {
    try {
      return fs.statSync(path.join(gameDir, 'libraries', task.path)).size === 0;
    } catch (_) {
      return true;
    }
  });
  if (!tasks.length) return { total: 0, failed: 0 };
  if (onLog) onLog(`预下载 ${tasks.length} 个安装器依赖（走镜像，避免安装器直连失败）…`);
  let cursor = 0;
  let done = 0;
  let failed = 0;
  const worker = async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor];
      cursor += 1;
      try {
        await download.downloadTo(task.url, path.join(gameDir, 'libraries', task.path));
      } catch (err) {
        failed += 1;
        if (onLog) onLog(`依赖下载失败 ${task.path}: ${err.message}`);
      }
      done += 1;
      if (onLog && done % 10 === 0) onLog(`依赖 ${done}/${tasks.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, tasks.length) }, worker));
  if (onLog) onLog(`依赖准备完成：${done - failed}/${tasks.length}`);
  return { total: tasks.length, failed };
}

/* -------------------------------- 安装流程 ------------------------------- */

async function installMetaLoader(gameDir, { loader, mcVersion, loaderVersion, onLog }) {
  const base = loader === 'fabric' ? FABRIC_META : QUILT_META;
  const list = await listLoaderVersions(loader, mcVersion);
  const version = loaderVersion || (list[0] && list[0].version);
  if (!version) throw new Error(`没有找到 ${LOADERS[loader].label} 支持 ${mcVersion} 的版本`);
  if (onLog) onLog(`获取 ${LOADERS[loader].label} ${version} 的启动配置…`);
  const profile = await fetchMeta(`${base}/versions/loader/${mcVersion}/${version}/profile/json`);
  const id = profile.id || `${loader}-loader-${version}-${mcVersion}`;
  profile.id = id;
  profile.inheritsFrom = mcVersion;
  profile.type = 'release';
  profile.ssclLoader = { loader, version, mcVersion };
  const dir = path.join(gameDir, 'versions', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(profile, null, 2), 'utf8');
  if (onLog) onLog(`已生成版本「${id}」，开始补齐加载器依赖…`);
  // Fabric/Quilt 的 profile 只给 maven 坐标，需要自己把库下载下来
  const defaultBase = loader === 'fabric' ? 'https://maven.fabricmc.net/' : 'https://maven.quiltmc.org/repository/release/';
  const pending = [];
  for (const lib of profile.libraries || []) {
    if (!versionsApi.ruleAllowed(lib.rules, {})) continue;
    const rel = versionsApi.mavenPath(lib.name || '');
    if (!rel) continue;
    const dest = path.join(gameDir, 'libraries', rel);
    try {
      if (fs.statSync(dest).size > 0) continue;
    } catch (_) {
      /* 不存在则下载 */
    }
    const base = String(lib.url || defaultBase).replace(/\/?$/, '/');
    pending.push({ url: base + rel.split(path.sep).join('/'), dest });
  }
  let cursor = 0;
  let failed = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const task = pending[cursor];
      cursor += 1;
      try {
        await download.downloadTo(task.url, task.dest);
      } catch (err) {
        failed += 1;
        if (onLog) onLog(`依赖下载失败 ${path.basename(task.dest)}: ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, pending.length || 1) }, worker));
  if (onLog) onLog(`加载器依赖完成：${pending.length - failed}/${pending.length}`);
  return { id, dir, jar: '', loader, loaderVersion: version, mcVersion, mainClass: profile.mainClass || '' };
}

async function installLoader(gameDir, options = {}) {
  const loader = String(options.loader || '').toLowerCase();
  const mcVersion = String(options.mcVersion || '').trim();
  const log = (line) => options.onLog && options.onLog(line);
  if (!LOADERS[loader]) throw new Error('不支持的加载器，可选 forge / neoforge / fabric / quilt');
  if (!mcVersion) throw new Error('请选择要安装加载器的 Minecraft 版本');
  await ensureVanilla(gameDir, mcVersion, log);

  if (!LOADERS[loader].installer) {
    return installMetaLoader(gameDir, { loader, mcVersion, loaderVersion: options.loaderVersion, onLog: log });
  }

  let loaderVersion = options.loaderVersion;
  if (!loaderVersion) {
    const list = await listLoaderVersions(loader, mcVersion);
    loaderVersion = list[0] && list[0].version;
  }
  if (!loaderVersion) throw new Error(`没有找到 ${LOADERS[loader].label} 支持 ${mcVersion} 的版本`);

  // 已经装过同一个加载器版本时不再重复跑安装器（重复打补丁会直接失败）
  const installed = existingInstallation(gameDir, loader, mcVersion, loaderVersion);
  if (installed && fs.existsSync(path.join(installed.dir, `${installed.id}.json`))) {
    log(`检测到已安装 ${installed.id}，跳过安装`);
    const normalized = normalizeVersionDir(installed.dir, gameDir);
    return {
      id: normalized.id,
      dir: normalized.dir,
      jar: normalized.jar,
      loader,
      loaderVersion,
      mcVersion,
      mainClass: (normalized.json && normalized.json.mainClass) || '',
      alreadyInstalled: true,
    };
  }

  ensureLauncherProfiles(gameDir);
  const required = versionsApi.requiredJavaFor(mcVersion);
  const picked = await launcher.pickJava(required, options.javaPath);
  if (!picked.java) {
    throw new Error(`安装器需要 Java ${required}，当前没有可用的 Java，请先在设置里指定 java.exe`);
  }
  log(`使用 Java ${picked.java.major}: ${picked.java.path}`);

  const installer = path.join(paths.dataPath('tmp'), `installer-${loader}-${loaderVersion}.jar`);
  let needDownload = true;
  try {
    needDownload = fs.statSync(installer).size < 1024;
  } catch (_) {
    needDownload = true;
  }
  if (needDownload) {
    const url = installerUrl(loader, mcVersion, loaderVersion);
    log(`下载安装器: ${url}`);
    await download.downloadTo(url, installer, (p) => {
      if (options.onProgress) options.onProgress({ received: p.received, total: p.total });
    });
  } else {
    log(`复用已下载的安装器: ${installer}`);
  }

  const before = new Set(scanVersionDirs(gameDir).map((item) => item.id));
  const since = Date.now();
  await preseedLibraries(gameDir, installer, log);
  const result = await runInstaller(picked.java.path, installer, gameDir, log);
  let found = findInstalledVersion(gameDir, loader, before, since, loaderVersion);
  if (result.code !== 0) {
    if (!found) {
      const tail = result.output.split(/\r?\n/).filter(Boolean).slice(-6).join(' / ');
      throw new Error(`安装器退出码 ${result.code}${tail ? `：${tail}` : ''}`);
    }
    log(`安装器退出码 ${result.code}，但版本目录已经生成，继续整理`);
  }
  if (!found) found = findInstalledVersion(gameDir, loader, before, since, loaderVersion);
  if (!found) throw new Error('安装器执行完成，但没有找到新生成的版本目录，请查看日志');
  verifyPatchedLibraries(gameDir, found.json);
  const normalized = normalizeVersionDir(found.dir, gameDir);
  const json = normalized.json;
  json.ssclLoader = { loader, version: loaderVersion, mcVersion };
  fs.writeFileSync(path.join(normalized.dir, `${normalized.id}.json`), JSON.stringify(json, null, 2), 'utf8');
  if (normalized.copiedFrom) log(`已将 ${normalized.copiedFrom} 复制为 ${normalized.id}.jar`);
  log(`安装完成: ${normalized.id}`);
  return {
    id: normalized.id,
    dir: normalized.dir,
    jar: normalized.jar,
    loader,
    loaderVersion,
    mcVersion,
    mainClass: json.mainClass || '',
  };
}

/* ------------------------------ 本地安装器包 ----------------------------- */

function detectInstaller(jarFile) {
  const result = { path: jarFile, loader: '', mcVersion: '', id: '' };
  let zip = null;
  try {
    zip = new AdmZip(jarFile);
  } catch (_) {
    return result;
  }
  let profile = null;
  let versionJson = null;
  const profileEntry = zip.getEntry('install_profile.json');
  if (profileEntry) {
    try {
      profile = JSON.parse(zip.readAsText(profileEntry));
    } catch (_) {
      profile = null;
    }
  }
  const versionEntry = zip.getEntry('version.json');
  if (versionEntry) {
    try {
      versionJson = JSON.parse(zip.readAsText(versionEntry));
    } catch (_) {
      versionJson = null;
    }
  }
  const hay = [
    JSON.stringify(profile || {}),
    JSON.stringify(versionJson || {}),
    zip
      .getEntries()
      .slice(0, 400)
      .map((e) => e.entryName)
      .join(' '),
  ].join(' ');
  if (/neoforge/i.test(hay)) result.loader = 'neoforge';
  else if (/minecraftforge|forge/i.test(hay)) result.loader = 'forge';
  else if (/fabric/i.test(hay)) result.loader = 'fabric';
  result.mcVersion =
    (versionJson && versionJson.inheritsFrom) ||
    (profile && profile.install && profile.install.minecraft) ||
    (hay.match(/minecraft[=:"]+(\d+\.\d+(?:\.\d+)?)/) || [])[1] ||
    '';
  result.id = (versionJson && versionJson.id) || '';
  if (!result.mcVersion && result.id) {
    const fromId = result.id.match(/(\d+\.\d+(?:\.\d+)?)/);
    if (fromId) result.mcVersion = fromId[1];
  }
  return result;
}

async function importInstaller(gameDir, jarFile, options = {}) {
  const log = (line) => options.onLog && options.onLog(line);
  const detected = detectInstaller(jarFile);
  if (detected.loader === 'fabric' || detected.loader === 'quilt') {
    return installMetaLoader(gameDir, {
      loader: detected.loader,
      mcVersion: detected.mcVersion,
      onLog: log,
    });
  }
  if (!detected.loader) throw new Error('无法识别这个安装器包（支持 Forge / NeoForge 安装器）');
  if (!detected.mcVersion) throw new Error('无法从安装器包中读出 Minecraft 版本，请改用在线安装');
  log(`识别到 ${LOADERS[detected.loader].label} 安装器，Minecraft ${detected.mcVersion}`);
  await ensureVanilla(gameDir, detected.mcVersion, log);
  ensureLauncherProfiles(gameDir);
  const required = versionsApi.requiredJavaFor(detected.mcVersion);
  const picked = await launcher.pickJava(required, options.javaPath);
  if (!picked.java) throw new Error(`安装器需要 Java ${required}，当前没有可用的 Java`);
  const before = new Set(scanVersionDirs(gameDir).map((item) => item.id));
  const since = Date.now();
  await preseedLibraries(gameDir, jarFile, log);
  const result = await runInstaller(picked.java.path, jarFile, gameDir, log);
  const found = findInstalledVersion(gameDir, detected.loader, before, since, '');
  if (result.code !== 0 && !found) throw new Error(`安装器退出码 ${result.code}，请查看日志`);
  if (!found) throw new Error('安装器执行完成，但没有找到新生成的版本目录');
  verifyPatchedLibraries(gameDir, found.json);
  const normalized = normalizeVersionDir(found.dir, gameDir);
  if (normalized.copiedFrom) log(`已将 ${normalized.copiedFrom} 复制为 ${normalized.id}.jar`);
  return {
    id: normalized.id,
    dir: normalized.dir,
    jar: normalized.jar,
    loader: detected.loader,
    loaderVersion: '',
    mcVersion: detected.mcVersion,
  };
}

module.exports = {
  LOADERS,
  listLoaderVersions,
  installLoader,
  importInstaller,
  detectInstaller,
  ensureLauncherProfiles,
  normalizeVersionDir,
  installerUrl,
};
