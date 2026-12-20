'use strict';

// 打包入口：避免 CI 环境触发 electron-builder 的隐式 publish，并默认使用国内镜像
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const env = { ...process.env };
const isCI = Boolean(process.env.GITHUB_ACTIONS || process.env.CI);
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

const CACHE_ROOT = pickCacheRoot();
const TMP_ROOT = path.join(CACHE_ROOT, 'temp');
fs.mkdirSync(TMP_ROOT, { recursive: true });
env.ELECTRON_CACHE = env.ELECTRON_CACHE || path.join(CACHE_ROOT, 'electron');
env.electron_config_cache = env.electron_config_cache || path.join(CACHE_ROOT, 'electron');
env.ELECTRON_BUILDER_CACHE = env.ELECTRON_BUILDER_CACHE || path.join(CACHE_ROOT, 'electron-builder');
env.TEMP = TMP_ROOT;
env.TMP = TMP_ROOT;

const args = ['electron-builder', '--win', ...process.argv.slice(2)];
// CI 里没有 git 远端配置，显式关掉隐式发布，Release 资产交给 workflow 上传
if (isCI) args.push('--publish', 'never');

const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const result = spawnSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });
const status = result.status == null ? 1 : result.status;

// 打包成功后统一收尾：清理旧版本产物 + 重建桌面快捷方式（CI 上跳过，没有桌面）
if (status === 0 && !isCI) {
  try {
    require('./release').run();
  } catch (err) {
    console.warn('[release] 收尾失败（不影响已生成的安装包）：', err.message);
  }
}

process.exit(status);
