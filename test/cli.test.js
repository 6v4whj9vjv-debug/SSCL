'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const pkg = require('../package.json');
const launcher = require('../app/core/launcher');
const { makeTempDir, rmrf, writeFakeVersion, writeSave, runCli, findJdk21, writeSleepyVersion, sleepSync } = require('./helpers');

function writeConfig(dataDir, config) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'sscl.json'), JSON.stringify(config, null, 2));
}

// 一个完整的临时环境：配置固定的游戏目录（选的是 .minecraft 上一级）、两个版本、两个存档
function makeCliFixture() {
  const tmp = makeTempDir();
  const dataDir = path.join(tmp, 'data');
  const pkgDir = path.join(tmp, '包');
  const gameRoot = path.join(pkgDir, '.minecraft');
  writeFakeVersion(gameRoot, { id: '1.21.1', mcVersion: '1.21.1' });
  writeFakeVersion(gameRoot, { id: '1.19.4', mcVersion: '1.19.4' });
  writeSave(gameRoot, 'OldWorld', 1700000000000);
  writeSave(gameRoot, 'NewWorld', 1700000500000);
  writeConfig(dataDir, {
    gameDir: pkgDir,
    gameDirPicked: true,
    gameDirPickedAt: 1700000000000,
    lastVersionId: '1.21.1',
    account: { name: '测试员', type: 'offline' },
    memory: { min: 512, max: 2048 },
    quickPlay: false,
  });
  return { tmp, dataDir, pkgDir, gameRoot };
}

test('CLI --version 与顶层帮助包含版本号和全部命令', () => {
  const dataDir = makeTempDir();
  try {
    const ver = runCli(['--version'], { dataDir });
    assert.equal(ver.status, 0);
    assert.match(ver.stdout, new RegExp(pkg.version.replace(/\./g, '\\.')));

    const help = runCli([], { dataDir });
    assert.equal(help.status, 0);
    for (const text of ['list', 'launch', 'install', 'loader', 'doctor', 'repair', 'java', 'logs', 'config', 'status', 'kill', '--wait', '--quick-play', '--game-dir', '--restart', '--width', '--height']) {
      assert.ok(help.stdout.includes(text), `顶层帮助缺少 ${text}`);
    }
    assert.match(help.stdout, /--wait\s+前台运行并实时输出日志直到游戏退出/);
    assert.ok(help.stdout.includes('config set gameDir'));
  } finally {
    rmrf(dataDir);
  }
});

test('每个命令的 --help 都可用且列出自己的选项（不再只返回"缺少版本 id"）', () => {
  const dataDir = makeTempDir();
  try {
    const cases = {
      launch: ['--wait', '--quick-play', '--no-quick-play', '--memory', '--java', '--game-dir', '--width', '--height', '--restart', 'strictMissing'],
      list: ['--json', '--game-dir', '正在列的是'],
      install: ['--source', '--concurrency', '--game-dir'],
      loader: ['--mc', '--loader-version', '--java', '--game-dir'],
      doctor: ['--java', '--memory', '--game-dir'],
      repair: ['--game-dir'],
      java: ['用法：node cli.js java'],
      status: ['--json', '--game-dir', '窗口标题'],
      kill: ['--pid', '--all', '--game-dir'],
      logs: ['用法：node cli.js logs', '--follow', '--filter', '--lines', '--list'],
      config: ['--json', '--game-dir', 'config set gameDir'],
    };
    for (const [command, keywords] of Object.entries(cases)) {
      for (const argv of [[command, '--help'], ['help', command]]) {
        const result = runCli(argv, { dataDir });
        assert.equal(result.status, 0, `${argv.join(' ')} 退出码应为 0`);
        const text = result.stdout + result.stderr;
        for (const word of keywords) {
          assert.ok(text.includes(word), `${argv.join(' ')} 缺少「${word}」`);
        }
        assert.ok(!/失败:|缺少版本 id/.test(result.stderr), `${argv.join(' ')} 不应落到业务报错`);
      }
    }
    // 帮助命令不应创建 CLI 日志目录
    assert.equal(fs.existsSync(path.join(dataDir, 'logs')), false);
  } finally {
    rmrf(dataDir);
  }
});

test('config / list：与 GUI 同一套配置与目录规则，能看清当前生效的目录来源', () => {
  const fx = makeCliFixture();
  try {
    const cfg = runCli(['config', '--json'], { dataDir: fx.dataDir });
    assert.equal(cfg.status, 0, cfg.stderr);
    const info = JSON.parse(cfg.stdout);
    assert.equal(path.resolve(info.dataRoot), path.resolve(fx.dataDir));
    assert.equal(path.resolve(info.configFile), path.resolve(fx.dataDir, 'sscl.json'));
    assert.equal(info.configExists, true);
    assert.equal(path.resolve(info.gameDir), path.resolve(fx.gameRoot), '配置选的是上一级，应自动下钻到 .minecraft');
    assert.equal(info.gameDirSource, 'picked');
    assert.match(info.gameDirSourceLabel, /配置里玩家选定的目录/);
    assert.equal(info.gameDirPicked, true);
    assert.equal(info.gameDirPickedAt, 1700000000000);
    assert.equal(info.lastVersionId, '1.21.1');
    assert.equal(info.account, '测试员');
    assert.deepEqual(info.memory, { min: 512, max: 2048 });
    assert.equal(info.quickPlay, false);
    assert.equal(info.versionsInGameDir, 2);
    assert.equal(path.resolve(info.logsDir), path.resolve(fx.dataDir, 'logs'));

    const cfgText = runCli(['config'], { dataDir: fx.dataDir });
    assert.equal(cfgText.status, 0);
    assert.ok(!cfgText.stdout.includes('undefined'), '文本输出不应出现 undefined');
    assert.match(cfgText.stdout, /共 2 个版本/);

    const list = runCli(['list', '--json'], { dataDir: fx.dataDir });
    assert.equal(list.status, 0, list.stderr);
    const versions = JSON.parse(list.stdout);
    const byId = new Map(versions.map((v) => [v.id, v]));
    assert.equal(byId.size, 2);
    assert.equal(byId.get('1.21.1').mcVersion, '1.21.1');
    assert.equal(byId.get('1.21.1').javaRequired, 21);
    assert.equal(byId.get('1.21.1').isolated, false);
    assert.ok(fs.existsSync(byId.get('1.21.1').jar));
    assert.equal(byId.get('1.19.4').javaRequired, 17);

    const listText = runCli(['list'], { dataDir: fx.dataDir });
    assert.match(listText.stdout, /正在列的是: .*\\\.minecraft/);
    assert.match(listText.stdout, /配置里玩家选定的目录/);
    assert.match(listText.stdout, /config set gameDir/);
    assert.ok(listText.stdout.includes('1.21.1'));

    const explicitList = runCli(['list', '--game-dir', fx.pkgDir], { dataDir: fx.dataDir });
    assert.match(explicitList.stdout, /正在列的是: .*\\\.minecraft（命令行 --game-dir）/);
    assert.ok(!explicitList.stdout.includes('本次没有带 --game-dir'));

    // 换一个只有 1 个版本的目录：--game-dir 覆盖一切
    const otherPkg = path.join(fx.tmp, '另一个整合包');
    writeFakeVersion(path.join(otherPkg, '.minecraft'), { id: 'other-1.21.1', mcVersion: '1.21.1' });
    const other = runCli(['list', '--json', '--game-dir', otherPkg], { dataDir: fx.dataDir });
    assert.equal(other.status, 0, other.stderr);
    const otherList = JSON.parse(other.stdout);
    assert.deepEqual(otherList.map((v) => v.id), ['other-1.21.1']);
    const otherCfg = JSON.parse(runCli(['config', '--json', '--game-dir', otherPkg], { dataDir: fx.dataDir }).stdout);
    assert.equal(otherCfg.gameDirSource, 'args');
    assert.equal(path.resolve(otherCfg.gameDir), path.resolve(otherPkg, '.minecraft'));
    assert.equal(otherCfg.versionsInGameDir, 1);
  } finally {
    rmrf(fx.tmp);
  }
});

test('launch：缺少版本/版本不存在/非法或缺失存档/版本不支持 quickPlay 都给出明确中文报错', () => {
  const fx = makeCliFixture();
  try {
    const noId = runCli(['launch'], { dataDir: fx.dataDir });
    assert.equal(noId.status, 1);
    assert.match(noId.stderr, /缺少版本 id/);
    assert.match(noId.stderr, /launch --help/);

    const noVer = runCli(['launch', 'no-such-id'], { dataDir: fx.dataDir });
    assert.equal(noVer.status, 1);
    assert.match(noVer.stderr, /找不到版本 no-such-id/);
    assert.match(noVer.stderr, /游戏目录: .*\.minecraft/);
    assert.match(noVer.stderr, /node cli\.js list/);

    const badName = runCli(['launch', '1.21.1', '--quick-play', '../evil'], { dataDir: fx.dataDir });
    assert.equal(badName.status, 1);
    assert.match(badName.stderr, /不合法/);

    const missingSave = runCli(['launch', '1.21.1', '--quick-play', '不存在的存档'], { dataDir: fx.dataDir });
    assert.equal(missingSave.status, 1);
    assert.match(missingSave.stderr, /存档「不存在的存档」不存在/);
    assert.match(missingSave.stderr, /可选存档：NewWorld、OldWorld/);

    const oldVersion = runCli(['launch', '1.19.4', '--quick-play', 'NewWorld'], { dataDir: fx.dataDir });
    assert.equal(oldVersion.status, 1);
    assert.match(oldVersion.stderr, /不支持 quickPlay（需要 1\.20 及以上）/);
  } finally {
    rmrf(fx.tmp);
  }
});

test('buildLaunch：quickPlay 参数只注入一次，玩家手写的 --quickPlay 优先', () => {
  const tmp = makeTempDir();
  try {
    writeFakeVersion(tmp, { id: '1.21.1', mcVersion: '1.21.1' });
    writeSave(tmp, 'NewWorld', 1700000500000);
    const countArg = (args, flag) => args.filter((item) => item === flag).length;

    const withRecent = launcher.buildLaunch(tmp, '1.21.1', { settings: {}, account: { name: 'Steve' }, quickPlay: 'NewWorld' });
    assert.equal(countArg(withRecent.args, '--quickPlaySingleplayer'), 1);
    const idx = withRecent.args.indexOf('--quickPlaySingleplayer');
    assert.equal(withRecent.args[idx + 1], 'NewWorld');

    const none = launcher.buildLaunch(tmp, '1.21.1', { settings: {}, account: { name: 'Steve' }, quickPlay: '' });
    assert.equal(countArg(none.args, '--quickPlaySingleplayer'), 0);

    const manual = launcher.buildLaunch(tmp, '1.21.1', {
      settings: { gameArgs: '--quickPlaySingleplayer 手动存档' },
      account: { name: 'Steve' },
      quickPlay: 'NewWorld',
    });
    assert.equal(countArg(manual.args, '--quickPlaySingleplayer'), 1, '不应追加第二份 --quickPlaySingleplayer');
    assert.ok(manual.args.includes('手动存档'));
    assert.equal(manual.args.filter((item) => item === 'NewWorld').length, 0, '玩家手写参数时不应再带自动选出的存档');
  } finally {
    rmrf(tmp);
  }
});

test('CLI launch 端到端：默认后台脱离终端并自动进最近存档；--wait 前台等待并退出', { skip: !findJdk21() }, () => {
  const jdk = findJdk21();
  if (!jdk) return;
  const tmp = makeTempDir();
  try {
    // ---------- 1. 默认（脱离终端）：立刻返回，游戏进程继续运行并收到 --quickPlaySingleplayer ----------
    const pkgDir = path.join(tmp, '包');
    const gameRoot = path.join(pkgDir, '.minecraft');
    writeSleepyVersion(gameRoot, jdk);
    writeSave(gameRoot, 'OldWorld', 1700000000000);
    writeSave(gameRoot, 'NewWorld', 1700000500000);
    const dataDir1 = path.join(tmp, 'data1');
    fs.mkdirSync(dataDir1, { recursive: true });

    const detached = runCli(['launch', 'sleepy', '--game-dir', pkgDir, '--java', jdk.java, '--memory', '256', '--width', '1080', '--height', '606'], {
      dataDir: dataDir1,
      timeout: 20000,
    });
    assert.equal(detached.status, 0, `后台启动失败: ${detached.stderr}`);
    assert.match(detached.stdout, /quickPlay: 直接进入最近存档「NewWorld」/);
    assert.match(detached.stdout, /窗口: 1080×606/);
    assert.match(detached.stdout, /已在后台启动 sleepy（PID \d+）/);
    assert.match(detached.stdout, /已记住游戏目录: /);
    assert.ok(detached.elapsedMs < 4000, `不应等游戏退出（耗时 ${detached.elapsedMs}ms）`);
    const pidMatch = detached.stdout.match(/（PID (\d+)）/);
    assert.ok(pidMatch, '应输出 PID');
    const pid = Number(pidMatch[1]);
    // 显式 --game-dir 成功后自动记到配置，下次不用再带
    const persisted = JSON.parse(fs.readFileSync(path.join(dataDir1, 'sscl.json'), 'utf8'));
    assert.equal(path.resolve(persisted.gameDir), path.resolve(gameRoot));
    assert.equal(persisted.gameDirPicked, true);
    assert.ok(persisted.gameDirPickedAt > 0);
    const cfgAfter = JSON.parse(runCli(['config', '--json'], { dataDir: dataDir1 }).stdout);
    assert.equal(path.resolve(cfgAfter.gameDir), path.resolve(gameRoot));
    assert.match(cfgAfter.gameDirSourceLabel, /配置里玩家选定的目录/);

    // CLI 已退出，Java 仍在睡眠中；它启动时把收到的参数写进 marker.txt
    const marker = path.join(gameRoot, 'marker.txt');
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(marker) && Date.now() < deadline) {
      sleepSync(150);
    }
    assert.ok(fs.existsSync(marker), 'CLI 退出后游戏进程应继续运行并写出 marker');
    const argsFromGame = fs.readFileSync(marker, 'utf8').split(/\r?\n/);
    assert.ok(argsFromGame.includes('--quickPlaySingleplayer'), `游戏未收到 quickPlay 参数: ${argsFromGame.join(' ')}`);
    assert.equal(argsFromGame[argsFromGame.indexOf('--quickPlaySingleplayer') + 1], 'NewWorld');
    assert.ok(argsFromGame.includes('--width'), `游戏未收到窗口宽度参数: ${argsFromGame.join(' ')}`);
    assert.equal(argsFromGame[argsFromGame.indexOf('--width') + 1], '1080');
    assert.equal(argsFromGame[argsFromGame.indexOf('--height') + 1], '606');

    // 清理睡眠中的 Java
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else {
      try {
        process.kill(pid);
      } catch (_) {
        /* ignore */
      }
    }

    // ---------- 2. --wait --no-quick-play：前台等待、实时日志、返回游戏退出码，且不带 quickPlay ----------
    const pkg2 = path.join(tmp, '包2');
    const gameRoot2 = path.join(pkg2, '.minecraft');
    writeSleepyVersion(gameRoot2, jdk);
    writeSave(gameRoot2, 'NewWorld', 1700000500000);
    const dataDir2 = path.join(tmp, 'data2');
    fs.mkdirSync(dataDir2, { recursive: true });

    const waited = runCli(
      ['launch', 'sleepy', '--wait', '--no-quick-play', '--game-dir', pkg2, '--java', jdk.java, '--memory', '256'],
      { dataDir: dataDir2, timeout: 30000 },
    );
    assert.equal(waited.status, 0, `--wait 应返回游戏退出码 0: ${waited.stderr}`);
    assert.match(waited.stdout, /quickPlay: 已关闭/);
    assert.match(waited.stdout, /PID \d+/);
    assert.match(waited.stdout, /=== 游戏退出，退出码 0 ===/);
    assert.ok(waited.elapsedMs >= 3500, `--wait 应等游戏退出（耗时 ${waited.elapsedMs}ms）`);
    const waitedArgs = fs.readFileSync(path.join(gameRoot2, 'marker.txt'), 'utf8').split(/\r?\n/);
    assert.ok(!waitedArgs.includes('--quickPlaySingleplayer'), '--no-quick-play 不应把 quickPlay 传给游戏');
    // CLI 不传 --width/--height 时默认 1280×800（config.window 未设置）
    assert.equal(waitedArgs[waitedArgs.indexOf('--width') + 1], '1280');
    assert.equal(waitedArgs[waitedArgs.indexOf('--height') + 1], '800');
    // CLI 日志文件写入了启动信息
    const cliLogs = fs.readdirSync(path.join(dataDir2, 'logs', 'cli'));
    assert.ok(cliLogs.some((name) => name.startsWith('sscl-cli-sleepy-')));
  } finally {
    rmrf(tmp);
  }
});
