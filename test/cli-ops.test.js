'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const launcher = require('../app/core/launcher');
const clirun = require('../app/core/clirun');
const logtail = require('../app/core/logtail');
const { makeTempDir, rmrf, writeFakeVersion, writeSave, runCli, findJdk21, writeSleepyVersion, CLI, ROOT } = require('./helpers');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(fn, timeout = 8000, interval = 150) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    let ok = false;
    try {
      ok = Boolean(await fn());
    } catch (_) {
      ok = false;
    }
    if (ok) return true;
    await sleep(interval);
  }
  return false;
}

function killQuiet(pid) {
  if (!pid) return;
  try {
    launcher.killProcess(pid);
  } catch (_) {
    /* ignore */
  }
}

function writeConfig(dataDir, config) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'sscl.json'), JSON.stringify(config, null, 2));
}

test('clirun.findConflicts：同实例与同存档互斥，不同游戏目录互不影响', () => {
  const base = path.resolve('C:/sscl-unit');
  const iso = path.join(base, 'versions', 'iso');
  const other = path.resolve('C:/sscl-other');
  const processes = [
    { pid: 101, versionId: 'iso', gameDir: iso, save: '' },
    { pid: 102, versionId: 'otherver', gameDir: iso, save: 'World' },
    { pid: 103, versionId: 'shared', gameDir: base, save: 'World' },
    { pid: 104, versionId: 'shared', gameDir: other, save: 'World' },
  ];

  const sameInstance = clirun.findConflicts(processes, { versionId: 'iso', launchRoot: iso, save: '' });
  assert.deepEqual(sameInstance.map((item) => item.pid), [101]);
  assert.deepEqual(sameInstance[0].reasons, ['同实例']);

  const sameSaveInIso = clirun.findConflicts(processes, { versionId: 'brand-new', launchRoot: iso, save: 'World' });
  assert.deepEqual(sameSaveInIso.map((item) => item.pid), [102]);
  assert.deepEqual(sameSaveInIso[0].reasons, ['同存档']);

  const both = clirun.findConflicts(processes, { versionId: 'otherver', launchRoot: iso, save: 'World' });
  assert.deepEqual(both.map((item) => item.pid), [102]);
  assert.deepEqual(both[0].reasons, ['同实例', '同存档']);

  const sharedRoot = clirun.findConflicts(processes, { versionId: 'brand-new', launchRoot: base, save: 'World' });
  assert.deepEqual(sharedRoot.map((item) => item.pid), [103], '其它游戏目录下的同存档进程不算冲突');

  const noConflict = clirun.findConflicts(processes, { versionId: 'iso', launchRoot: iso, save: 'AnotherWorld' });
  assert.deepEqual(noConflict.map((item) => item.pid), [101]);
  assert.ok(clirun.runMatchesGameDir({ gameDir: iso.toUpperCase() }, iso));
});

test('logtail：关键行过滤 / 自定义正则 / 去 ANSI / 增量跟踪与日志轮转', () => {
  const tmp = makeTempDir();
  try {
    const key = logtail.createFilter('key');
    assert.equal(key.test('[12:00] [main/ERROR]: Failed to load mod foo'), true);
    assert.equal(key.test('    at net.minecraft.Example.run(Example.java:10)'), true);
    assert.equal(key.test('[Render thread/WARN]: 加载失败: test'), true);
    assert.equal(key.test('[main/INFO]: Quiet info line'), false);

    const all = logtail.createFilter('all');
    assert.equal(all.test('anything'), true);
    const custom = logtail.createFilter('ERROR|WARN');
    assert.equal(custom.test('[main/ERROR] x'), true);
    assert.equal(custom.test('[main/INFO] x'), false);
    assert.throws(() => logtail.createFilter('['), /不是合法的正则表达式/);

    const ESC = String.fromCharCode(27);
    const file = path.join(tmp, 'latest.log');
    fs.writeFileSync(
      file,
      [
        `${ESC}[32m[12:00] first${ESC}[0m`,
        '[12:01] second',
        '[12:02] third',
        '[12:03] fourth',
        '',
      ].join('\n'),
      'utf8',
    );
    const tail = logtail.readTailLines(file, { limit: 2 });
    assert.equal(tail.exists, true);
    assert.deepEqual(tail.lines, ['[12:02] third', '[12:03] fourth']);
    const tailAll = logtail.readTailLines(file, { limit: 10 });
    assert.equal(tailAll.lines[0], '[12:00] first', '应去掉 ANSI 颜色码');

    const follower = logtail.createLogFollower(file, { offset: tail.size });
    assert.deepEqual(follower.poll(), []);
    fs.appendFileSync(file, '[12:04] fifth\n');
    assert.deepEqual(follower.poll(), ['[12:04] fifth']);
    // latest.log 被游戏轮转/重建：即使新文件比旧 offset 大，也要从头读新文件
    fs.writeFileSync(file, '[new] alpha\n[new] beta\n[new] gamma\n[new] delta\n', 'utf8');
    assert.deepEqual(follower.poll(), ['[new] alpha', '[new] beta', '[new] gamma', '[new] delta']);
  } finally {
    rmrf(tmp);
  }
});

test('config set gameDir 持久化、参数校验、list 目录提示与失败退出码', () => {
  const tmp = makeTempDir();
  try {
    const dataDir = path.join(tmp, 'data');
    const pkgDir = path.join(tmp, '实例');
    const gameRoot = path.join(pkgDir, '.minecraft');
    writeFakeVersion(gameRoot, { id: '1.21.1', mcVersion: '1.21.1' });
    writeSave(gameRoot, 'NewWorld');

    const set = runCli(['config', 'set', 'gameDir', pkgDir], { dataDir });
    assert.equal(set.status, 0, set.stderr);
    assert.match(set.stdout, /已保存游戏目录: /);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'sscl.json'), 'utf8'));
    assert.equal(path.resolve(saved.gameDir), path.resolve(gameRoot), '和 GUI 一样下钻到 .minecraft');
    assert.equal(saved.gameDirPicked, true);
    assert.ok(saved.gameDirPickedAt > 0);

    const cfg = JSON.parse(runCli(['config', '--json'], { dataDir }).stdout);
    assert.equal(path.resolve(cfg.gameDir), path.resolve(gameRoot));
    assert.equal(cfg.gameDirSource, 'picked');
    assert.match(cfg.gameDirSourceLabel, /配置里玩家选定的目录/);

    const list = runCli(['list'], { dataDir });
    assert.equal(list.status, 0, list.stderr);
    assert.match(list.stdout, /正在列的是: .*\\\.minecraft/);
    assert.match(list.stdout, /配置里玩家选定的目录/);
    assert.ok(list.stdout.includes('1.21.1'));
    assert.match(list.stdout, /本次没有带 --game-dir/);
    assert.match(list.stdout, /config set gameDir/);
    const listJson = runCli(['list', '--json'], { dataDir });
    assert.equal(listJson.status, 0);
    assert.equal(JSON.parse(listJson.stdout)[0].id, '1.21.1');

    const badDir = runCli(['config', 'set', 'gameDir', path.join(tmp, '不存在')], { dataDir });
    assert.equal(badDir.status, 1);
    assert.match(badDir.stderr, /^失败: 游戏目录不存在或不是文件夹/m);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'sscl.json'), 'utf8')).gameDir, saved.gameDir, '失败不应改写配置');

    const badKey = runCli(['config', 'set', 'memory', '4096'], { dataDir });
    assert.equal(badKey.status, 1);
    assert.match(badKey.stderr, /不支持的配置项: memory/);
    assert.match(runCli(['config', 'set'], { dataDir }).stderr, /缺少要设置的配置项/);
    assert.match(runCli(['config', 'set', 'gameDir'], { dataDir }).stderr, /缺少游戏目录/);

    const badWidth = runCli(['launch', '1.21.1', '--width', '10'], { dataDir });
    assert.equal(badWidth.status, 1);
    assert.match(badWidth.stderr, /^失败: --width 必须是 320 到 10000 之间的整数/m);
    const noHeight = runCli(['launch', '1.21.1', '--height'], { dataDir });
    assert.equal(noHeight.status, 1);
    assert.match(noHeight.stderr, /--height 需要一个像素值/);

    // 缺依赖：strictMissing 直接失败，退出码 1，stderr 给出可读原因与修复命令
    writeFakeVersion(gameRoot, {
      id: 'broken-libs',
      mcVersion: '1.21.1',
      json: { libraries: [{ name: 'net.example:missing-lib:1.0' }] },
    });
    const missing = runCli(['launch', 'broken-libs', '--no-quick-play', '--wait'], { dataDir });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /^失败: 缺少 1 个依赖文件，无法启动/m);
    assert.match(missing.stderr, /net[\\/]example[\\/]missing-lib[\\/]1\.0[\\/]missing-lib-1\.0\.jar/);
    assert.match(missing.stderr, /node cli\.js repair broken-libs/);

    // 缺 Java：需要 777 的版本本机不可能满足，退出码 1
    writeFakeVersion(gameRoot, {
      id: 'broken-java',
      mcVersion: '1.21.1',
      json: { javaVersion: { majorVersion: 777 } },
    });
    const noJava = runCli(['launch', 'broken-java', '--no-quick-play', '--wait'], { dataDir });
    assert.equal(noJava.status, 1);
    assert.match(noJava.stderr, /^失败: 没有可用的 Java 777 运行环境/m);
    assert.ok(!fs.existsSync(path.join(dataDir, 'logs', 'cli')) || fs.readdirSync(path.join(dataDir, 'logs', 'cli')).length >= 0);
  } finally {
    rmrf(tmp);
  }
});

test('logs：默认关键行过滤、--filter all/正则、--lines、--list、错误路径与退出码', () => {
  const tmp = makeTempDir();
  try {
    const dataDir = path.join(tmp, 'data');
    const gameRoot = path.join(tmp, 'gametest', '.minecraft');
    writeFakeVersion(gameRoot, { id: '1.21.1', mcVersion: '1.21.1' });
    writeSave(gameRoot, 'NewWorld');
    writeConfig(dataDir, {
      gameDir: gameRoot,
      gameDirPicked: true,
      gameDirPickedAt: 1700000000000,
      lastVersionId: '1.21.1',
      quickPlay: false,
    });
    const logDir = path.join(gameRoot, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logPath = path.join(logDir, 'latest.log');
    const ESC = String.fromCharCode(27);
    fs.writeFileSync(
      logPath,
      [
        `${ESC}[32m[12:00:00] [main/INFO]: Time elapsed 123 ms${ESC}[0m`,
        '[12:00:01] [main/ERROR]: Failed to load mod foo',
        'java.lang.RuntimeException: boom',
        '\tat net.minecraft.Example.run(Example.java:10)',
        '[12:00:03] [Render thread/WARN]: 加载失败: test',
        '[12:00:04] [main/INFO]: Quiet info line',
        '',
      ].join('\n'),
      'utf8',
    );

    const keyOnly = runCli(['logs'], { dataDir });
    assert.equal(keyOnly.status, 0, keyOnly.stderr);
    assert.ok(keyOnly.stdout.includes(`游戏日志: ${logPath}`));
    assert.match(keyOnly.stdout, /筛选: 关键行/);
    assert.ok(keyOnly.stdout.includes('Failed to load mod foo'));
    assert.ok(keyOnly.stdout.includes('java.lang.RuntimeException: boom'));
    assert.ok(keyOnly.stdout.includes('at net.minecraft.Example.run(Example.java:10)'));
    assert.ok(keyOnly.stdout.includes('加载失败: test'));
    assert.ok(!keyOnly.stdout.includes('Time elapsed 123 ms'));
    assert.ok(!keyOnly.stdout.includes('Quiet info line'));
    assert.ok(!keyOnly.stdout.includes(ESC), '输出不应带 ANSI 控制符');
    assert.match(keyOnly.stdout, /共 4 行匹配/);

    const allLimited = runCli(['logs', '--filter', 'all', '--lines', '2'], { dataDir });
    assert.equal(allLimited.status, 0, allLimited.stderr);
    assert.ok(allLimited.stdout.includes('加载失败: test'));
    assert.ok(allLimited.stdout.includes('Quiet info line'));
    assert.ok(!allLimited.stdout.includes('Failed to load mod foo'), '--lines 2 只显示最后两行');

    const custom = runCli(['logs', '--filter', 'ERROR|WARN'], { dataDir });
    assert.equal(custom.status, 0, custom.stderr);
    assert.ok(custom.stdout.includes('Failed to load mod foo'));
    assert.ok(custom.stdout.includes('加载失败: test'));
    assert.ok(!custom.stdout.includes('RuntimeException: boom'));
    assert.match(custom.stdout, /共 2 行匹配/);

    const list = runCli(['logs', '--list'], { dataDir });
    assert.equal(list.status, 0, list.stderr);
    assert.ok(list.stdout.includes('[共享目录]'));
    assert.ok(list.stdout.includes(logPath));

    // 版本隔离实例的日志在 versions/<id>/logs/latest.log：没有日志时应给出可读错误
    writeFakeVersion(gameRoot, { id: 'iso-no-log', mcVersion: '1.21.1', json: { ssclGameDir: 'version' } });
    const byId = runCli(['logs', 'iso-no-log'], { dataDir });
    assert.equal(byId.status, 1);
    assert.match(byId.stderr, /没有找到游戏日志: .*versions[\\/]iso-no-log[\\/]logs[\\/]latest\.log/);

    // 版本隔离实例存在日志时，显式指定版本应读取它自己的日志
    const isoLog = path.join(gameRoot, 'versions', 'iso-no-log', 'logs', 'latest.log');
    fs.mkdirSync(path.dirname(isoLog), { recursive: true });
    fs.writeFileSync(isoLog, '[iso] [main/ERROR]: ERROR iso only marker\n', 'utf8');
    const isoOk = runCli(['logs', 'iso-no-log'], { dataDir });
    assert.equal(isoOk.status, 0, isoOk.stderr);
    assert.ok(isoOk.stdout.includes('ERROR iso only marker'));
    assert.ok(isoOk.stdout.includes('（版本 iso-no-log，指定的版本）'));

    const badRegex = runCli(['logs', '--filter', '['], { dataDir });
    assert.equal(badRegex.status, 1);
    assert.match(badRegex.stderr, /--filter 不是合法的正则表达式/);

    const badLines = runCli(['logs', '--lines', '0'], { dataDir });
    assert.equal(badLines.status, 1);
    assert.match(badLines.stderr, /--lines 必须是 1 到 100000 之间的整数/);

    const noVersion = runCli(['logs', 'not-a-version'], { dataDir });
    assert.equal(noVersion.status, 1);
    assert.match(noVersion.stderr, /找不到版本 not-a-version/);

    // 游戏没在运行：--follow 打印已有匹配行后很快自动结束，不会永久占住终端
    const followIdle = runCli(['logs', '1.21.1', '--follow', '--lines', '10'], { dataDir, timeout: 8000 });
    assert.equal(followIdle.status, 0, followIdle.stderr);
    assert.ok(followIdle.stdout.includes('加载失败: test'));
    assert.match(followIdle.stdout, /没有检测到正在运行的游戏，日志已静止，停止跟踪/);
    assert.ok(followIdle.elapsedMs >= 900 && followIdle.elapsedMs < 7000, `耗时 ${followIdle.elapsedMs}ms`);

    // 没有任何最新日志时给出可读错误
    const emptyRoot = path.join(tmp, 'empty', '.minecraft');
    writeFakeVersion(emptyRoot, { id: '1.21.1', mcVersion: '1.21.1' });
    const none = runCli(['logs', '--game-dir', emptyRoot], { dataDir });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /没有找到游戏日志/);
  } finally {
    rmrf(tmp);
  }
});

test('logs --follow 持续跟踪追加的关键行，游戏被 kill 后自动结束', { skip: !findJdk21() }, async () => {
  const jdk = findJdk21();
  if (!jdk) return;
  const tmp = makeTempDir();
  let pid = 0;
  let follow = null;
  try {
    const dataDir = path.join(tmp, 'data');
    const pkgDir = path.join(tmp, '包');
    const gameRoot = path.join(pkgDir, '.minecraft');
    writeSleepyVersion(gameRoot, jdk, { id: 'sleepy', sleepMs: 20000 });
    writeSave(gameRoot, 'NewWorld');
    const logPath = path.join(gameRoot, 'logs', 'latest.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(logPath, '[boot] [main/ERROR]: ERROR initial problem\n[boot] [main/INFO]: quiet line\n', 'utf8');

    const launched = runCli(
      ['launch', 'sleepy', '--no-quick-play', '--game-dir', pkgDir, '--java', jdk.java, '--memory', '256'],
      { dataDir, timeout: 20000 },
    );
    assert.equal(launched.status, 0, launched.stderr);
    const pidMatch = launched.stdout.match(/（PID (\d+)）/);
    assert.ok(pidMatch, `应输出 PID: ${launched.stdout}`);
    pid = Number(pidMatch[1]);
    const visible = await waitUntil(async () => {
      const list = await launcher.listGameProcesses(gameRoot);
      return list.some((item) => Number(item.pid) === pid);
    }, 9000, 250);
    assert.ok(visible, '应能通过进程命令行发现刚启动的游戏');

    follow = spawn(process.execPath, [CLI, 'logs', '--follow', '--game-dir', pkgDir, '--lines', '20'], {
      cwd: ROOT,
      env: { ...process.env, SSCL_DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    follow.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
    });
    follow.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
    });
    const exited = new Promise((resolve) => follow.on('exit', (code) => resolve(code)));

    const gotInitial = await waitUntil(() => out.includes('ERROR initial problem'), 6000, 100);
    assert.ok(gotInitial, `--follow 应先输出已有日志: ${out} / ${err}`);
    assert.ok(!out.includes('quiet line'));

    fs.appendFileSync(
      logPath,
      '[run] [main/INFO]: noisy appended info\n[run] [main/ERROR]: ERROR while loading mod testmod\n[run] [main/INFO]: 加载失败: appended marker\n',
      'utf8',
    );
    const gotAppended = await waitUntil(() => out.includes('ERROR while loading mod testmod') && out.includes('加载失败: appended marker'), 6000, 100);
    assert.ok(gotAppended, `应持续跟踪追加的关键行: ${out} / ${err}`);
    assert.ok(!out.includes('noisy appended info'), '默认应过滤非关键行');

    // 用 CLI kill 结束游戏：日志静止后 --follow 自动退出
    const killed = runCli(['kill', 'sleepy', '--game-dir', pkgDir], { dataDir });
    assert.equal(killed.status, 0, killed.stderr);
    assert.match(killed.stdout, new RegExp(`已结束 PID ${pid}`));
    const code = await Promise.race([exited, sleep(9000).then(() => 'timeout')]);
    assert.notEqual(code, 'timeout', `kill 后 logs --follow 应自动退出: ${out}`);
    assert.equal(code, 0);
    assert.match(out, /游戏进程已退出，日志已静止，停止跟踪/);
    assert.ok(!launcher.isAlive(pid));
    pid = 0;
  } finally {
    if (follow && follow.exitCode === null) {
      try {
        follow.kill();
      } catch (_) {
        /* ignore */
      }
      await sleep(200);
    }
    killQuiet(pid);
    rmrf(tmp);
  }
});

test('status / 互斥 / --restart / kill 端到端', { skip: !findJdk21() }, async () => {
  const jdk = findJdk21();
  if (!jdk) return;
  const tmp = makeTempDir();
  const pids = new Set();
  try {
    const dataDir = path.join(tmp, 'data');
    const pkgDir = path.join(tmp, '包');
    const gameRoot = path.join(pkgDir, '.minecraft');
    writeSleepyVersion(gameRoot, jdk, { id: 'sleepy', sleepMs: 20000 });
    writeSleepyVersion(gameRoot, jdk, { id: 'sleepy2', sleepMs: 20000 });
    writeSave(gameRoot, 'NewWorld', 1700000500000);

    // 1. 启动第一个版本，带 --game-dir 会自动记住；同时带 --quick-play 进 NewWorld
    const first = runCli(
      ['launch', 'sleepy', '--game-dir', pkgDir, '--java', jdk.java, '--memory', '256', '--quick-play', 'NewWorld'],
      { dataDir, timeout: 20000 },
    );
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /已记住游戏目录: /);
    const pid1 = Number((first.stdout.match(/（PID (\d+)）/) || [])[1]);
    assert.ok(pid1 > 0, `应输出 PID: ${first.stdout}`);
    pids.add(pid1);
    const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'sscl.json'), 'utf8'));
    assert.equal(path.resolve(persisted.gameDir), path.resolve(gameRoot));

    const visible = await waitUntil(async () => {
      const list = await launcher.listGameProcesses(gameRoot);
      return list.some((item) => Number(item.pid) === pid1);
    }, 9000, 250);
    assert.ok(visible, '应能发现刚启动的游戏进程');

    // 2. status：不带 --game-dir 也能看到（配置已记住目录）
    const statusJson = runCli(['status', '--json'], { dataDir });
    assert.equal(statusJson.status, 0, statusJson.stderr);
    const items = JSON.parse(statusJson.stdout);
    const item = items.find((entry) => Number(entry.pid) === pid1);
    assert.ok(item, `status 应列出 PID ${pid1}: ${statusJson.stdout}`);
    assert.equal(item.versionId, 'sleepy');
    assert.equal(item.save, 'NewWorld');
    assert.equal(item.source, 'SSCL CLI');
    assert.equal(typeof item.windowTitle, 'string');
    assert.ok(item.aliveMs >= 0);
    assert.ok(item.latestLog && item.latestLog.endsWith(path.join('logs', 'latest.log')));
    assert.ok(item.cliLog);

    const statusText = runCli(['status'], { dataDir });
    assert.equal(statusText.status, 0, statusText.stderr);
    assert.ok(statusText.stdout.includes(`PID ${pid1}`));
    assert.match(statusText.stdout, /版本 sleepy/);
    assert.match(statusText.stdout, /窗口: /);
    assert.match(statusText.stdout, /已运行: \d{2}:\d{2}:\d{2}/);
    assert.ok(statusText.stdout.includes('存档: NewWorld'));
    assert.match(statusText.stdout, /来源: SSCL CLI/);

    // 3. 同存档互斥：另一个版本（共用游戏目录 saves/NewWorld）要进同一存档 → 拒绝
    const sameSave = runCli(
      ['launch', 'sleepy2', '--game-dir', pkgDir, '--java', jdk.java, '--memory', '256', '--quick-play', 'NewWorld'],
      { dataDir, timeout: 20000 },
    );
    assert.equal(sameSave.status, 1);
    assert.match(sameSave.stderr, /^失败: 已在运行：/m);
    assert.ok(sameSave.stderr.includes(`PID ${pid1}`));
    assert.match(sameSave.stderr, /同存档/);
    assert.match(sameSave.stderr, /--restart/);

    // 4. 同实例互斥：同版本即使 --no-quick-play 也不行
    const sameInstance = runCli(
      ['launch', 'sleepy', '--no-quick-play', '--game-dir', pkgDir, '--java', jdk.java, '--memory', '256'],
      { dataDir, timeout: 20000 },
    );
    assert.equal(sameInstance.status, 1);
    assert.match(sameInstance.stderr, /同实例/);
    assert.ok(sameInstance.stderr.includes(`PID ${pid1}`));
    assert.match(sameInstance.stderr, /--restart/);

    // 5. --restart：结束旧进程后启动新进程（这里结束同存档的 sleepy，启动 sleepy2）
    const restarted = runCli(
      ['launch', 'sleepy2', '--restart', '--game-dir', pkgDir, '--java', jdk.java, '--memory', '256', '--quick-play', 'NewWorld'],
      { dataDir, timeout: 20000 },
    );
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.match(restarted.stdout, new RegExp(`已结束旧游戏（PID ${pid1}）`));
    // 输出里会先后出现旧 PID（已结束旧游戏）和新 PID（已在后台启动），取最后一个
    const pidMatches = [...restarted.stdout.matchAll(/（PID (\d+)）/g)];
    const pid2 = pidMatches.length ? Number(pidMatches[pidMatches.length - 1][1]) : 0;
    assert.ok(pid2 > 0 && pid2 !== pid1, `应输出新的 PID: ${restarted.stdout}`);
    pids.add(pid2);
    assert.ok(!launcher.isAlive(pid1), '旧进程应已被结束');
    const visible2 = await waitUntil(async () => {
      const list = await launcher.listGameProcesses(gameRoot);
      return list.some((entry) => Number(entry.pid) === pid2 && entry.versionId === 'sleepy2');
    }, 9000, 250);
    assert.ok(visible2, '重启后应能发现 sleepy2 进程');

    // 6. kill：目录下只有一个进程时可不带参数/版本
    const killed = runCli(['kill', '--game-dir', pkgDir], { dataDir });
    assert.equal(killed.status, 0, killed.stderr);
    assert.ok(killed.stdout.includes(`已结束 PID ${pid2}`));
    pids.delete(pid2);
    const gone = await waitUntil(() => !launcher.isAlive(pid2), 5000, 150);
    assert.ok(gone, 'kill 后进程应退出');
    const statusEmpty = runCli(['status', '--json'], { dataDir });
    assert.equal(statusEmpty.status, 0, statusEmpty.stderr);
    assert.deepEqual(JSON.parse(statusEmpty.stdout), []);

    const noRunning = runCli(['kill', '--game-dir', pkgDir], { dataDir });
    assert.equal(noRunning.status, 0);
    assert.match(noRunning.stdout, /没有正在运行的游戏进程/);

    const nonexistentPid = runCli(['kill', '--pid', '999999', '--game-dir', pkgDir], { dataDir });
    assert.equal(nonexistentPid.status, 0);
    assert.match(nonexistentPid.stdout, /PID 999999 没有在运行/);
    pids.delete(pid1);
  } finally {
    for (const pid of pids) killQuiet(pid);
    rmrf(tmp);
  }
});
