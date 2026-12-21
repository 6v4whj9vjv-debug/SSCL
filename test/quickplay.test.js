'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { makeTempDir, rmrf, writeSave } = require('./helpers');
const qp = require('../app/core/quickplay');

test('supportsQuickPlay：只对 MC 1.20 及以上正式版本生效', () => {
  assert.equal(qp.supportsQuickPlay('1.20'), true);
  assert.equal(qp.supportsQuickPlay('1.20.1'), true);
  assert.equal(qp.supportsQuickPlay('1.21.1'), true);
  assert.equal(qp.supportsQuickPlay('1.21.11'), true);
  assert.equal(qp.supportsQuickPlay('2.0'), true);
  assert.equal(qp.supportsQuickPlay('1.19.4'), false);
  assert.equal(qp.supportsQuickPlay('1.12.2'), false);
  assert.equal(qp.supportsQuickPlay('24w14a'), false);
  assert.equal(qp.supportsQuickPlay(''), false);
  assert.equal(qp.supportsQuickPlay(undefined), false);
});

test('isSafeSaveName：拒绝路径穿越与非法字符', () => {
  assert.equal(qp.isSafeSaveName('新的世界'), true);
  assert.equal(qp.isSafeSaveName('My World 1.21'), true);
  assert.equal(qp.isSafeSaveName('..'), false);
  assert.equal(qp.isSafeSaveName('.'), false);
  assert.equal(qp.isSafeSaveName(''), false);
  assert.equal(qp.isSafeSaveName('../evil'), false);
  assert.equal(qp.isSafeSaveName('a/b'), false);
  assert.equal(qp.isSafeSaveName('a\\b'), false);
  assert.equal(qp.isSafeSaveName('a:b'), false);
  assert.equal(qp.isSafeSaveName('a\nb'), false);
});

test('listSaves / pickRecentSave：只认带 level.dat 的目录，按 level.dat 修改时间排序', () => {
  const root = makeTempDir();
  try {
    writeSave(root, 'OldWorld', 1700000000000);
    writeSave(root, 'NewWorld', 1700000500000);
    fs.mkdirSync(path.join(root, 'saves', 'Broken'), { recursive: true });
    fs.writeFileSync(path.join(root, 'saves', 'not-a-save.txt'), 'x');
    const list = qp.listSaves(path.join(root, 'saves'));
    assert.deepEqual(list.map((item) => item.name), ['NewWorld', 'OldWorld']);
    assert.equal(qp.pickRecentSave(path.join(root, 'saves')), 'NewWorld');
    assert.equal(qp.pickRecentSave(path.join(root, 'no-such-dir')), '');
  } finally {
    rmrf(root);
  }
});

test('resolveQuickPlay：最近存档 / 指定存档 / 开关 / 版本不支持的完整规则', () => {
  const root = makeTempDir();
  try {
    writeSave(root, 'OldWorld', 1700000000000);
    writeSave(root, 'NewWorld', 1700000500000);
    const base = { launchRoot: root, mcVersion: '1.21.1' };

    // 默认开启：自动进最近改动的存档
    assert.deepEqual(qp.resolveQuickPlay(base), { save: 'NewWorld', reason: 'recent' });
    // 显式指定已有存档
    assert.deepEqual(qp.resolveQuickPlay({ ...base, saveName: 'OldWorld' }), { save: 'OldWorld', reason: 'explicit' });
    // 关闭开关
    assert.deepEqual(qp.resolveQuickPlay({ ...base, enabled: false }), { save: '', reason: 'disabled' });
    // 版本不支持（1.19.4）
    assert.deepEqual(qp.resolveQuickPlay({ ...base, mcVersion: '1.19.4' }), { save: '', reason: 'unsupported-version' });
    // 指定存档不存在：返回可选存档列表
    const missing = qp.resolveQuickPlay({ ...base, saveName: '不存在的存档' });
    assert.equal(missing.save, '');
    assert.equal(missing.reason, 'save-not-found');
    assert.deepEqual(missing.saves.map((item) => item.name), ['NewWorld', 'OldWorld']);
    // 非法存档名
    const invalid = qp.resolveQuickPlay({ ...base, saveName: '../evil' });
    assert.equal(invalid.reason, 'invalid-save-name');
  } finally {
    rmrf(root);
  }
});

test('resolveQuickPlay：没有存档时停在主菜单', () => {
  const root = makeTempDir();
  try {
    assert.deepEqual(qp.resolveQuickPlay({ launchRoot: root, mcVersion: '1.21.1' }), { save: '', reason: 'no-saves' });
  } finally {
    rmrf(root);
  }
});
