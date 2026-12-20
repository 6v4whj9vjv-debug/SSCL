'use strict';

/*
 * 方案 C 一键安装包：
 *   内置 = 启动器 + jlink 精简 Java 21 + 版本 json/jar + 自研模组（约 250 MB）
 *   首次启动由启动器补 libraries 和 assets（带进度、失败重试）
 *
 *   node scripts/pack-offline.js
 *   产物：dist-offline\SSCL-<版本>-full-setup.exe
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const pkg = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const BUILD = path.join(ROOT, 'build', 'payload');
const GAME = path.join(BUILD, 'game', '.minecraft');
const JRE = path.join(BUILD, 'jre21');
const SRC_MC = path.join(ROOT, '.minecraft');
const VERSION_ID = 'neoforge-21.1.268';
const MC_VERSION = '1.21.1';
const JDK_CANDIDATES = [
  'C:\\Program Files\\Java\\jdk-21.0.11',
  'C:\\Program Files\\Java\\jdk-21',
  'D:\\Program Files\\Java\\jdk-21.0.11',
];

function log(...args) {
  console.log('[pack]', ...args);
}

function copyDir(from, to, filter) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    if (filter && !filter(entry, source)) continue;
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(source, dest, filter);
    else fs.copyFileSync(source, dest);
  }
}

function sizeOf(dir) {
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
      if (entry.isDirectory()) stack.push(full);
      else {
        try {
          total += fs.statSync(full).size;
        } catch (_) {
          /* ignore */
        }
      }
    }
  }
  return total;
}

/* ------------------------------ 1. 游戏文件 ------------------------------ */

function prepareGame() {
  for (const id of [MC_VERSION, VERSION_ID]) {
    const src = path.join(SRC_MC, 'versions', id);
    if (!fs.existsSync(src)) throw new Error(`缺少源版本目录：${src}`);
  }
  const modsSrc = path.join(SRC_MC, 'mods');
  const mods = fs.existsSync(modsSrc) ? fs.readdirSync(modsSrc).filter((n) => /\.jar$/i.test(n)) : [];
  if (!mods.length) throw new Error(`源 mods 目录里没有 jar：${modsSrc}`);

  // 清理旧 payload（保留 jre21，避免每次重新 jlink）
  for (const name of ['game']) {
    const target = path.join(BUILD, name);
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
  }

  for (const id of [MC_VERSION, VERSION_ID]) {
    copyDir(path.join(SRC_MC, 'versions', id), path.join(GAME, 'versions', id), (entry, full) => {
      if (entry.isDirectory()) return !['logs', 'crash-reports', 'mods'].includes(entry.name) && !/_natives$|natives$/.test(entry.name);
      const name = entry.name.toLowerCase();
      return name.endsWith('.json') || name.endsWith('.jar') || name === 'command_history.txt' || name === 'options.txt';
    });
  }

  // 自带实例用版本隔离：模组只给它自己用，玩家以后开新版本不会串味
  const instDir = path.join(GAME, 'versions', VERSION_ID);
  const jsonPath = path.join(instDir, `${VERSION_ID}.json`);
  const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  json.ssclGameDir = 'version';
  fs.writeFileSync(jsonPath, JSON.stringify(json, null, 2), 'utf8');
  copyDir(modsSrc, path.join(instDir, 'mods'), (entry) => entry.isFile() && /\.jar$/i.test(entry.name));

  // NeoForge 要用的库远不止版本 json 里列的那些（还有 minecraft client 等），
  // 直接整份 libraries 带上，首启就不用再赌网络；assets 仍然留给首次启动下载
  const libsSrc = path.join(SRC_MC, 'libraries');
  if (!fs.existsSync(libsSrc)) throw new Error(`缺少源 libraries 目录：${libsSrc}`);
  copyDir(libsSrc, path.join(GAME, 'libraries'));
  log(`依赖库已内置：${(sizeOf(path.join(GAME, 'libraries')) / 1024 / 1024).toFixed(0)} MB`);

  fs.writeFileSync(
    path.join(GAME, '.sscl-bundle.json'),
    JSON.stringify({ versionId: VERSION_ID, mcVersion: MC_VERSION, mods, builtAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
  log(`游戏文件就绪：${mods.length} 个模组，${(sizeOf(GAME) / 1024 / 1024).toFixed(1)} MB`);
}

/* ------------------------------- 2. Java ------------------------------- */

function findJdk() {
  for (const dir of JDK_CANDIDATES) {
    if (fs.existsSync(path.join(dir, 'bin', 'jlink.exe'))) return dir;
  }
  throw new Error(`找不到带 jlink 的 JDK 21，试过：${JDK_CANDIDATES.join('、')}`);
}

// 模组会用到各种 jdk.* 模块（例如 nashorn 要 jdk.dynalink、mixin 要 java.compiler），
// 与其一个个补，直接把 JDK 21 的全部模块打进去：体积只比最小集多 20MB 左右，但不会缺模块
const MODULES = 'ALL-MODULE-PATH';

function prepareJava(force) {
  const jdk = findJdk();
  const javaExe = path.join(JRE, 'bin', 'java.exe');
  if (!force && fs.existsSync(javaExe)) {
    log(`Java 运行时已存在：${(sizeOf(JRE) / 1024 / 1024).toFixed(1)} MB`);
    return;
  }
  if (fs.existsSync(JRE)) fs.rmSync(JRE, { recursive: true, force: true });
  log(`用 ${jdk} 生成精简 Java 运行时…`);
  const args = [
    '--module-path',
    path.join(jdk, 'jmods'),
    '--add-modules',
    MODULES,
    '--output',
    JRE,
    '--strip-debug',
    '--no-header-files',
    '--no-man-pages',
    '--compress=zip-6',
  ];
  let res = spawnSync(path.join(jdk, 'bin', 'jlink.exe'), args, { encoding: 'utf8' });
  if (res.status !== 0) {
    // 老版本 jlink 不认 zip-6，退回数字写法
    args[args.length - 1] = '--compress=2';
    res = spawnSync(path.join(jdk, 'bin', 'jlink.exe'), args, { encoding: 'utf8' });
  }
  if (res.status !== 0 || !fs.existsSync(javaExe)) {
    throw new Error(`jlink 失败：${(res.stderr || '').slice(0, 400)}`);
  }
  log(`Java 运行时就绪：${(sizeOf(JRE) / 1024 / 1024).toFixed(1)} MB`);
}

/* ------------------------------ 3. 打包 ------------------------------ */

function buildInstaller() {
  const env = { ...process.env };
  delete env.CI;
  const CACHE_ROOT = 'D:\\开发缓存';
  env.ELECTRON_CACHE = env.ELECTRON_CACHE || `${CACHE_ROOT}\\electron`;
  env.electron_config_cache = env.electron_config_cache || `${CACHE_ROOT}\\electron`;
  env.ELECTRON_BUILDER_CACHE = env.ELECTRON_BUILDER_CACHE || `${CACHE_ROOT}\\electron-builder`;
  env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';
  env.ELECTRON_BUILDER_BINARIES_MIRROR =
    env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/';
  const tmp = `${CACHE_ROOT}\\temp`;
  fs.mkdirSync(tmp, { recursive: true });
  env.TEMP = tmp;
  env.TMP = tmp;

  log('调用 electron-builder 生成一键安装包…');
  const result = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['electron-builder', '--win', '--config', 'electron-builder.offline.yml', '--publish', 'never'],
    { stdio: 'inherit', cwd: ROOT, env, shell: process.platform === 'win32' },
  );
  if (result.status !== 0) throw new Error('electron-builder 打包失败');
  const outDir = path.join(ROOT, 'dist-offline');
  const exe = fs
    .readdirSync(outDir)
    .filter((name) => name.endsWith('.exe') && !name.includes('uninstaller'))
    .map((name) => ({ name, size: fs.statSync(path.join(outDir, name)).size }))
    .sort((a, b) => b.size - a.size)[0];
  if (!exe) throw new Error('没有生成安装包');
  log(`完成：dist-offline\\${exe.name}（${(exe.size / 1024 / 1024).toFixed(0)} MB）`);
  return exe;
}

function main() {
  const forceJava = process.argv.includes('--force-java');
  const skipPayload = process.argv.includes('--skip-payload');
  fs.mkdirSync(BUILD, { recursive: true });
  if (!skipPayload) {
    prepareGame();
    prepareJava(forceJava);
  }
  const exe = buildInstaller();
  console.log(`\n一键安装包：${path.join(ROOT, 'dist-offline', exe.name)}`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[pack] 失败：', err.message);
    process.exitCode = 1;
  }
}
