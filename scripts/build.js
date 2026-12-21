'use strict';

// 打包入口：避免 CI 环境触发 electron-builder 的隐式 publish，并默认使用国内镜像
// 打包成功后必须执行收尾（清理旧产物 + 重建桌面快捷方式），并自检结果；任何一步失败退出码非 0
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));

// 只有真在 GitHub Actions 上才跳过收尾（runner 没有桌面）；
// 本地 shell 里带的 CI=true 不算，否则会出现「打包成功但没清旧包、快捷方式还是旧的」
const isGithubActions = /^true$/i.test(process.env.GITHUB_ACTIONS || '');
const isCI = isGithubActions || /^(1|true)$/i.test(process.env.CI || '');
const skipRelease = isGithubActions || process.argv.includes('--no-release');

const env = { ...process.env };
delete env.CI;

env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';
env.ELECTRON_BUILDER_BINARIES_MIRROR =
  env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/';

// 缓存与临时目录：本机优先放 D 盘（避免占 C 盘），CI 上放 runner 的临时目录
function pickCacheRoot() {
  if (process.env.SSCL_CACHE_ROOT) return process.env.SSCL_CACHE_ROOT;
  if (isCI) return path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'sscl-cache');
  if (process.platform === 'win32' && fs.existsSync('D:\\')) return 'D:\\开发缓存';
  return path.join(os.tmpdir(), 'sscl-cache');
}

// 打包前断言：版本号两处一致、入口文件存在，避免打出名字和版本对不上的包
function preflight() {
  const fail = (message) => {
    throw new Error(message);
  };
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) fail(`package.json 版本号格式不对：${pkg.version}`);
  let lockVersion = '';
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
    lockVersion = (lock.packages && lock.packages[''] && lock.packages[''].version) || lock.version || '';
  } catch (err) {
    fail(`读不到 package-lock.json：${err.message}`);
  }
  if (lockVersion !== pkg.version) {
    fail(`版本号不一致：package.json ${pkg.version} / package-lock.json ${lockVersion}，先跑 npm version`);
  }
  const entry = path.join(ROOT, pkg.main || 'app/main.js');
  if (!fs.existsSync(entry)) fail(`入口文件不存在：${entry}`);
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  console.log(`[build] 前置检查通过：版本 ${pkg.version}，入口 ${path.relative(ROOT, entry)}`);
  return pkg.version;
}

try {
  preflight();
} catch (err) {
  console.error(`[build] 前置检查失败：${err.message}`);
  process.exitCode = 1;
  return;
}

const CACHE_ROOT = pickCacheRoot();
const TMP_ROOT = path.join(CACHE_ROOT, 'temp');
fs.mkdirSync(TMP_ROOT, { recursive: true });
env.ELECTRON_CACHE = env.ELECTRON_CACHE || path.join(CACHE_ROOT, 'electron');
env.electron_config_cache = env.electron_config_cache || path.join(CACHE_ROOT, 'electron');
env.ELECTRON_BUILDER_CACHE = env.ELECTRON_BUILDER_CACHE || path.join(CACHE_ROOT, 'electron-builder');
env.TEMP = TMP_ROOT;
env.TMP = TMP_ROOT;

const args = ['electron-builder', '--win', ...process.argv.slice(2).filter((arg) => arg !== '--no-release')];
// CI 里没有 git 远端配置，显式关掉隐式发布，Release 资产交给 workflow 上传
if (isCI) args.push('--publish', 'never');

const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const result = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
const status = result.status == null ? 1 : result.status;

if (status !== 0) {
  console.error(`[build] electron-builder 退出码 ${status}，打包失败，收尾未执行`);
  process.exitCode = status;
  return;
}
console.log('[build] 打包完成');

if (skipRelease) {
  console.log(
    `[build] 跳过收尾：${isGithubActions ? 'GitHub Actions 没有桌面，Release 资产由 workflow 上传' : '显式指定了 --no-release'}`
  );
  process.exitCode = 0;
  return;
}

// 打包成功后统一收尾：清理旧版本产物 + 重建桌面快捷方式，收尾完再自检一遍
try {
  const release = require('./release');
  release.run();
  const report = release.verify();
  for (const item of report.checks) {
    console.log(`[release] ${item.ok ? '通过' : '失败'} ${item.name}${item.detail ? `（${item.detail}）` : ''}`);
  }
  if (!report.ok) throw new Error(report.problems.join('；'));
  console.log(`[build] 收尾成功：桌面快捷方式已指向 ${path.basename(report.shortcut.target)}`);
  process.exitCode = 0;
} catch (err) {
  console.error(`[build] 收尾失败：${err.message}`);
  console.error('[build] 安装包已生成但没有完成收尾（旧包可能还在、桌面快捷方式可能指向旧版本）；修好后单独跑 npm run release');
  process.exitCode = 1;
}
