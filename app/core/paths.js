'use strict';

/**
 * 启动器运行数据根目录：配置、皮肤、日志、临时文件、联机工具全部放在这里。
 * 优先级：
 *   1. 环境变量 SSCL_DATA_DIR（调试/特殊部署）
 *   2. <启动器目录>\data（离线安装包创建的独立数据目录，装到哪数据就在哪）
 *   3. D:\我的世界\SSCL（本机默认，避免写入 C 盘用户目录）
 *   4. <启动器目录>\data（其他机器上兜底自建）
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_DATA_ROOT = 'D:\\我的世界\\SSCL';

function launcherDir() {
  try {
    const { app } = require('electron');
    return app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath();
  } catch (_) {
    return process.cwd();
  }
}

function dataRoot() {
  const custom = process.env.SSCL_DATA_DIR;
  if (custom && path.parse(custom).root) return path.resolve(custom);
  const local = path.join(launcherDir(), 'data');
  // 离线安装包：启动器旁边就有自带的 .minecraft，数据和游戏都跟着安装目录走，
  // 不跟本机其他 SSCL 配置混在一起
  const bundled = fs.existsSync(path.join(launcherDir(), '.minecraft', '.sscl-bundle.json'));
  if (bundled || fs.existsSync(local)) return local;
  try {
    if (fs.existsSync(path.dirname(DEFAULT_DATA_ROOT))) return DEFAULT_DATA_ROOT;
  } catch (_) {
    /* ignore */
  }
  return local;
}

function dataPath(...parts) {
  return path.join(dataRoot(), ...parts);
}

// 离线安装包自带的 Java 21（jlink 精简运行时）；没有就返回空，走自动检测
function bundledJava() {
  const roots = [launcherDir(), process.resourcesPath || ''].filter(Boolean);
  for (const root of roots) {
    for (const rel of [['jre21', 'bin', 'java.exe'], ['resources', 'jre21', 'bin', 'java.exe']]) {
      const file = path.join(root, ...rel);
      try {
        if (fs.existsSync(file)) return file;
      } catch (_) {
        /* ignore */
      }
    }
  }
  return '';
}

module.exports = { dataRoot, dataPath, launcherDir, bundledJava };
