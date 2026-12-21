'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { makeTempDir, rmrf } = require('./helpers');
const gamedir = require('../app/core/gamedir');

function touchVersion(gameDir, id) {
  fs.mkdirSync(path.join(gameDir, 'versions', id), { recursive: true });
}

test('resolveGameRoot：选到 .minecraft 上一级时自动下钻到有版本的 .minecraft', () => {
  const root = makeTempDir();
  try {
    // 只有下一级 .minecraft 有版本
    fs.mkdirSync(path.join(root, '.minecraft', 'versions', '1.21.1'), { recursive: true });
    assert.equal(gamedir.resolveGameRoot(root), path.join(root, '.minecraft'));

    // 自己就有 versions 目录时保持原样
    const own = makeTempDir();
    touchVersion(own, '1.21.1');
    assert.equal(gamedir.resolveGameRoot(own), own);
    rmrf(own);
  } finally {
    rmrf(root);
  }
});

test('launcherDir：纯 Node 下按文件位置定位项目根，不受 cwd 影响', () => {
  const rootDir = gamedir.launcherDir();
  assert.equal(rootDir, path.resolve(__dirname, '..'));
  assert.equal(gamedir.isPackaged(), false);
});

test('scanGameDirs：磁盘二级目录 <盘>\\<我的世界容器>\\<启动器>\\ .minecraft 也能扫到', () => {
  const fakeDrive = makeTempDir('sscl-drive-');
  const fakeLauncher = makeTempDir('sscl-launcher-');
  try {
    // 1. 一级：D:\我的世界\.minecraft
    const one = path.join(fakeDrive, '我的世界', '.minecraft');
    touchVersion(one, '1.21.1');
    // 2. 二级：D:\我的世界\我的世界启动器\.minecraft（本次反馈里扫不到的那种）
    const two = path.join(fakeDrive, '我的世界', '我的世界启动器', '.minecraft');
    touchVersion(two, 'neoforge-21.1.268');
    touchVersion(two, '1.21.1');
    // 3. 普通名字的目录不往下钻第二层，避免全盘乱扫
    const deep = path.join(fakeDrive, '普通目录', '二级目录', '.minecraft');
    touchVersion(deep, 'x');
    // 4. 游戏目录自身的内容目录不再往下钻
    const contentDir = path.join(fakeDrive, '我的世界', '版本隔离', '.minecraft', 'versions');
    fs.mkdirSync(contentDir, { recursive: true });

    const result = gamedir.scanGameDirs({ rootDir: fakeLauncher, drives: [fakeDrive] });
    const found = new Map(result.map((item) => [path.resolve(item.path).toLowerCase(), item]));
    assert.ok(found.has(path.resolve(one).toLowerCase()), '应扫到 我的世界\\.minecraft');
    assert.ok(found.has(path.resolve(two).toLowerCase()), '应扫到 我的世界\\我的世界启动器\\.minecraft');
    assert.equal(found.get(path.resolve(two).toLowerCase()).count, 2);
    assert.ok(!found.has(path.resolve(deep).toLowerCase()), '普通目录不应被二次下钻');
    // 按实例数从多到少排序
    for (let i = 1; i < result.length; i += 1) {
      assert.ok(result[i - 1].count >= result[i].count);
    }
  } finally {
    rmrf(fakeDrive);
    rmrf(fakeLauncher);
  }
});

test('detectGameDir：启动器目录旁的 .minecraft 优先于其它位置', () => {
  const fakeLauncher = makeTempDir('sscl-launcher-');
  try {
    const beside = path.join(fakeLauncher, '.minecraft');
    touchVersion(beside, '1.21.1');
    assert.equal(gamedir.detectGameDir(fakeLauncher), beside);
  } finally {
    rmrf(fakeLauncher);
  }
});
