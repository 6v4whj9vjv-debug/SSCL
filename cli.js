#!/usr/bin/env node
'use strict';

/**
 * SSCL 命令行入口（不依赖 Electron，可直接脚本化启动）
 *
 *   node cli.js list                       列出已安装版本
 *   node cli.js launch <版本id>            启动游戏（默认后台启动立刻返回；--wait 前台等待日志）
 *   node cli.js status                     查看正在运行的游戏（PID / 窗口标题 / 存活时间）
 *   node cli.js logs [--follow]            tail latest.log 并过滤关键行（--follow 持续跟踪）
 *   node cli.js kill [版本id|--all]        结束当前游戏目录下的游戏进程
 *   node cli.js install 1.21.1             安装原版
 *   node cli.js loader neoforge --mc 1.21.1 安装加载器
 *   node cli.js doctor <版本id>            检查依赖 / Java 版本
 *   node cli.js java                       列出检测到的 Java
 *   node cli.js config [set gameDir <目录>] 显示 / 保存当前生效的数据目录、游戏目录
 *
 * 每个命令都有独立帮助：node cli.js <命令> --help
 */

const fs = require('fs');
const path = require('path');

const paths = require('./app/core/paths');
const versionsApi = require('./app/core/versions');
const launcher = require('./app/core/launcher');
const download = require('./app/core/download');
const loaders = require('./app/core/loaders');
const content = require('./app/core/content');
const appinfo = require('./app/core/appinfo');
const { detectGameDir, resolveGameRoot, versionsCount, scanGameDirs } = require('./app/core/gamedir');
const quickPlayApi = require('./app/core/quickplay');
const clirun = require('./app/core/clirun');
const logtail = require('./app/core/logtail');

// 不带值的开关：写了 --wait 之后的内容不会被它当成参数值吞掉
const BOOLEAN_FLAGS = new Set([
  'wait', 'json', 'help', 'h', 'version', 'no-quick-play', 'no-quickplay',
  'restart', 'follow', 'f', 'all', 'list',
]);
// 值可省略的选项：--quick-play 后面没有其它内容时表示「自动选最近存档」
const OPTIONAL_VALUE_FLAGS = new Set(['quick-play', 'quickplay', 'qp']);

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '-h') {
      args.help = true;
      continue;
    }
    if (item === '-v') {
      args.version = true;
      continue;
    }
    if (item.startsWith('--')) {
      let key = item.slice(2);
      let inline = '';
      let hasInline = false;
      const eq = key.indexOf('=');
      if (eq !== -1) {
        inline = key.slice(eq + 1);
        key = key.slice(0, eq);
        hasInline = true;
      }
      if (hasInline) {
        args[key] = BOOLEAN_FLAGS.has(key) ? !/^(false|0|no|off)$/i.test(inline) : inline;
        continue;
      }
      if (BOOLEAN_FLAGS.has(key)) {
        args[key] = true;
        continue;
      }
      const next = argv[i + 1];
      const nextIsValue = next !== undefined && !next.startsWith('-');
      if (OPTIONAL_VALUE_FLAGS.has(key)) {
        if (nextIsValue) {
          args[key] = next;
          i += 1;
        } else {
          args[key] = true;
        }
        continue;
      }
      if (nextIsValue) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = true;
      }
    } else if (item.startsWith('-') && item.length > 1) {
      args[item.slice(1)] = true;
    } else {
      args._.push(item);
    }
  }
  return args;
}

function pickArg(args, names) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(args, name)) return { present: true, value: args[name] };
  }
  return { present: false, value: undefined };
}

function configFile() {
  return paths.dataPath('sscl.json');
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  } catch (_) {
    return {};
  }
}

/**
 * 解析生效的游戏目录，规则与图形界面（store.js 的 load）保持一致：
 *   1. 命令行 --game-dir 优先（也会像界面一样把「.minecraft 的上一级」自动下钻）
 *   2. 配置里玩家选定过目录（gameDirPicked / gameDirPickedAt）→ 固定用配置里的
 *   3. 没选定过但保存的目录里仍有版本 → 用保存的目录
 *   4. 否则自动探测（项目/启动器旁边的 .minecraft、用户目录、各盘常见位置）
 */
function resolveGameDirInfo(args, config) {
  const explicit = pickArg(args, ['game-dir']);
  if (explicit.present && typeof explicit.value === 'string' && explicit.value) {
    return { dir: resolveGameRoot(explicit.value), source: 'args', sourceLabel: '命令行 --game-dir' };
  }
  const saved = config.gameDir || '';
  const picked = Boolean(config.gameDirPicked || config.gameDirPickedAt);
  if (picked && saved) {
    const stamp = config.gameDirPickedAt ? `（gameDirPickedAt=${config.gameDirPickedAt}）` : '';
    return { dir: resolveGameRoot(saved), source: 'picked', sourceLabel: `配置里玩家选定的目录${stamp}` };
  }
  if (saved) {
    const savedRoot = resolveGameRoot(saved);
    if (versionsCount(savedRoot) > 0) {
      return { dir: savedRoot, source: 'config', sourceLabel: '配置里保存的目录' };
    }
  }
  return { dir: detectGameDir(), source: 'auto', sourceLabel: '自动探测（配置里没有固定目录）' };
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// 写回 sscl.json（保留玩家其它字段），先写临时文件再改名，避免写一半把配置弄坏
function writeConfig(next) {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

// 把游戏目录保存到配置：与 GUI 手动切目录同一语义（gameDirPicked / gameDirPickedAt）
function saveGameDir(rawDir, config, { quiet = false } = {}) {
  const resolved = resolveGameRoot(rawDir);
  if (!resolved) throw new Error('缺少游戏目录路径');
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`游戏目录不存在或不是文件夹: ${resolved}`);
  }
  const previous = config.gameDir || '';
  const same = previous && path.resolve(previous) === path.resolve(resolved);
  const now = Date.now();
  const next = {
    ...config,
    gameDir: resolved,
    gameDirPicked: true,
    gameDirPickedAt: same && config.gameDirPickedAt ? config.gameDirPickedAt : now,
  };
  if (previous && !same) next.gameDirPrev = previous;
  writeConfig(next);
  const count = versionsCount(resolved);
  if (!quiet) {
    console.log(`已保存游戏目录: ${resolved}（${count >= 0 ? `共 ${count} 个版本` : '目录里还没有 versions 文件夹'}）`);
    if (count === 0) console.log('提示: 这个目录里还没有已安装版本，可用 node cli.js list --game-dir <目录> 确认路径。');
    console.log('之后直接运行 node cli.js list / launch 即可，不用再带 --game-dir。');
  }
  return next;
}

function memoryFrom(args, config) {
  const max = Number(args.memory) || (config.memory && config.memory.max) || 4096;
  return { min: Math.min(1024, max), max };
}

function parseDimension(args, name) {
  if (!Object.prototype.hasOwnProperty.call(args, name)) return undefined;
  const raw = args[name];
  if (raw === true || raw === '') throw new Error(`--${name} 需要一个像素值，例如 --${name} ${name === 'width' ? '1080' : '606'}`);
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 320 || num > 10000) {
    throw new Error(`--${name} 必须是 320 到 10000 之间的整数（收到: ${raw}）`);
  }
  return num;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function cmdList(args, info) {
  const gameDir = info.dir;
  const list = versionsApi.scanVersions(gameDir);
  if (args.json) {
    console.log(JSON.stringify(list.map((v) => ({
      id: v.id,
      loader: v.loader.key,
      mcVersion: v.mcVersion,
      javaRequired: v.javaRequired,
      isolated: v.isolated,
      jar: v.jarPath,
    })), null, 2));
    return 0;
  }
  const explicitDir = pickArg(args, ['game-dir']).present;
  console.log(`配置: ${configFile()}`);
  console.log(`正在列的是: ${gameDir}（${info.sourceLabel}）`);
  if (!explicitDir) {
    console.log('提示: 本次没有带 --game-dir，列的是配置/自动探测的目录；launch 用过的 --game-dir 会自动记住，也可用 node cli.js config set gameDir <目录> 保存。');
    try {
      const others = scanGameDirs().filter((item) => item.count > 0 && path.resolve(item.path) !== path.resolve(gameDir));
      if (others.length) {
        console.log('本机发现的其它游戏目录（加 --game-dir <目录> 指定）:');
        for (const item of others.slice(0, 8)) console.log(`  - ${item.path}  （${item.count} 个版本）`);
      }
    } catch (_) {
      /* 扫描失败不影响列表 */
    }
  }
  if (!list.length) {
    console.log('这个目录下没有已安装版本。');
    console.log('如果版本在别的目录：用 --game-dir <目录> 指定，或打开图形界面在首页切换目录；node cli.js config 可查看当前生效配置。');
    return 0;
  }
  for (const v of list) {
    if (v.corrupted) {
      console.log(`- ${v.id}  [损坏] ${v.error}`);
      continue;
    }
    const flags = [v.loader.label, v.javaRequired ? `Java ${v.javaRequired}` : '', v.isolated ? '版本隔离' : '共享目录']
      .filter(Boolean)
      .join(' · ');
    let missing = 0;
    try {
      missing = launcher.buildLaunch(gameDir, v.id, { settings: {}, account: {}, skipNatives: true }).missing.length;
    } catch (_) {
      missing = 0;
    }
    console.log(
      `- ${v.id}  [${flags}]${v.jarPath ? '' : '  (无客户端 jar)'}${missing ? `  (缺 ${missing} 个依赖，可跑 repair)` : ''}`,
    );
  }
  return 0;
}

async function cmdLaunch(args, info, config) {
  const gameDir = info.dir;
  const id = args._[1];
  if (!id) throw new Error('缺少版本 id。用法: node cli.js launch <版本id> [选项]（详见 node cli.js launch --help）');
  ensureDir(gameDir);

  // 先确认版本存在并拿到 MC 版本号（quickPlay 支持判断要用），报错时带上目录提示
  let mcVersion = '';
  try {
    mcVersion = versionsApi.resolveVersion(gameDir, id).info.mcVersion || '';
  } catch (err) {
    throw new Error(`${err.message}（游戏目录: ${gameDir}，来自${info.sourceLabel}；node cli.js list 查看已安装版本，或 --game-dir 指定其它目录）`);
  }

  const width = parseDimension(args, 'width');
  const height = parseDimension(args, 'height');
  const configWindow = config.window && typeof config.window === 'object' ? config.window : {};
  const windowSize = {
    width: width !== undefined ? width : Number(configWindow.width) || 1280,
    height: height !== undefined ? height : Number(configWindow.height) || 800,
    fullscreen: Boolean(configWindow.fullscreen),
  };
  const settings = {
    ...config,
    memory: memoryFrom(args, config),
    // CLI 直接按传入的像素值交给游戏（不再做 GUI 的 DPI 缩放换算），方便和 PCL2 等启动器截图对齐
    window: windowSize,
    windowScale: 1,
  };
  const account = config.account || { name: 'Steve', type: 'offline' };
  const launchRoot = content.versionRoot(gameDir, id);

  // 一次点击进世界：默认行为与 GUI 一致（配置 quickPlay !== false 自动进最近存档）；
  // --quick-play [存档名] 显式开启/指定存档，--no-quick-play 本次停在主菜单
  const explicitFlag = pickArg(args, ['quick-play', 'quickplay', 'qp']);
  const disabledFlag = pickArg(args, ['no-quick-play', 'no-quickplay']);
  let quickPlayEnabled = config.quickPlay !== false;
  let explicitSave = '';
  let explicitRequest = false;
  if (disabledFlag.present && disabledFlag.value !== false) quickPlayEnabled = false;
  if (explicitFlag.present && explicitFlag.value !== false) {
    quickPlayEnabled = true;
    explicitRequest = true;
    if (typeof explicitFlag.value === 'string') explicitSave = explicitFlag.value;
  }
  const target = quickPlayApi.resolveQuickPlay({
    launchRoot,
    mcVersion,
    enabled: quickPlayEnabled,
    saveName: explicitSave,
  });
  if (explicitRequest && explicitSave) {
    if (target.reason === 'unsupported-version') {
      throw new Error(`版本 ${id} 是 Minecraft ${mcVersion}，不支持 quickPlay（需要 1.20 及以上），无法用 --quick-play 指定存档「${explicitSave}」`);
    }
    if (target.reason === 'invalid-save-name') {
      throw new Error(`存档名「${explicitSave}」不合法：不能包含路径分隔符或系统保留字符`);
    }
    if (target.reason === 'save-not-found') {
      const names = (target.saves || []).map((item) => item.name);
      const dir = path.join(launchRoot, 'saves');
      throw new Error(
        `存档「${explicitSave}」不存在（查找目录: ${dir}）。` +
          (names.length ? `可选存档：${names.join('、')}` : '该目录下没有可用存档（存档目录里需要有 level.dat）'),
      );
    }
  }
  const quickPlay = target.save;

  // 同实例 / 同存档互斥：重复启动会双开并让存档被 session.lock 锁住（world already in use）
  const restart = Boolean(args.restart);
  const runningGames = await launcher.listGameProcesses(gameDir);
  const conflicts = clirun.findConflicts(runningGames, { versionId: id, launchRoot, save: quickPlay });
  if (conflicts.length) {
    const describe = (proc) => {
      const bits = [`PID ${proc.pid}`, `版本 ${proc.versionId || '未知'}`];
      if (proc.save) bits.push(`存档「${proc.save}」`);
      if (proc.startedAt) bits.push(`已运行 ${formatDuration(Date.now() - proc.startedAt)}`);
      if (proc.windowTitle) bits.push(`窗口「${proc.windowTitle}」`);
      return `${bits.join(' · ')}（${(proc.reasons || []).join('/') || '冲突'}）`;
    };
    if (!restart) {
      throw new Error(
        `已在运行：${conflicts.map(describe).join('；')}。要重启请加 --restart，或先运行 node cli.js kill${id ? ` ${id}` : ''} 结束。`,
      );
    }
    for (const proc of conflicts) {
      if (!launcher.killProcess(proc.pid)) {
        throw new Error(`--restart 无法结束正在运行的旧游戏 PID ${proc.pid}（可能已退出或权限不足），已中止启动`);
      }
      clirun.unregisterRun(proc.pid);
    }
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && conflicts.some((proc) => launcher.isAlive(proc.pid))) await sleep(150);
    const stillAlive = conflicts.filter((proc) => launcher.isAlive(proc.pid));
    if (stillAlive.length) {
      throw new Error(`--restart 已请求结束旧游戏，但 PID ${stillAlive.map((proc) => proc.pid).join(', ')} 仍在运行，已中止启动`);
    }
    console.log(`已结束旧游戏（PID ${conflicts.map((proc) => proc.pid).join(', ')}），重新启动 ${id}。`);
  }

  const wait = Boolean(args.wait);
  const logDir = paths.dataPath('logs', 'cli');
  fs.mkdirSync(logDir, { recursive: true });
  const safeId = String(id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
  const logFile = path.join(logDir, `sscl-cli-${safeId}-${Date.now()}.log`);
  const writeFileOnly = (text) => {
    try {
      fs.appendFileSync(logFile, `${text}\n`, 'utf8');
    } catch (_) {
      /* 日志写不进去不影响启动 */
    }
  };
  const write = (text) => {
    writeFileOnly(text);
    console.log(text);
  };
  write('=== SSCL CLI 启动 ===');
  write(`版本: ${id}  玩家: ${account.name}  游戏目录: ${gameDir}  配置: ${configFile()}`);
  write(`窗口: ${windowSize.width}×${windowSize.height}${width !== undefined || height !== undefined ? '（命令行 --width/--height）' : '（配置 window）'}  游戏日志: ${path.join(content.versionRoot(gameDir, id), 'logs', 'latest.log')}`);
  if (quickPlay) {
    write(`quickPlay: 直接进入${target.reason === 'explicit' ? '指定' : '最近'}存档「${quickPlay}」（${path.join(launchRoot, 'saves', quickPlay)}）`);
  } else if (target.reason === 'unsupported-version') {
    write(`quickPlay: 跳过（Minecraft ${mcVersion} 不支持，需要 1.20 及以上），将停在主菜单`);
  } else if (target.reason === 'disabled') {
    write('quickPlay: 已关闭（--no-quick-play 或配置 quickPlay:false），将停在主菜单');
  } else if (target.reason === 'no-saves') {
    write(`quickPlay: 没有可用存档（${path.join(launchRoot, 'saves')}），将停在主菜单`);
  }

  let launchedPid = 0;
  const result = await launcher.launch(gameDir, id, {
    settings,
    // CLI 不携带正版 token，统一按离线账号启动（避免空 token 被服务端拒绝）
    account: { name: account.name || 'Steve', uuid: '', type: 'offline', accessToken: '', xuid: '' },
    javaPath: args.java || config.javaPath,
    quickPlay,
    // 默认后台脱离终端：启动后立即返回，关掉终端游戏继续跑；--wait 用原来的前台模式实时看日志
    detached: !wait,
    // 缺依赖时直接失败（退出码 1 + stderr 原因），不把 ClassNotFound 留给游戏进程
    strictMissing: true,
    onStage: wait
      ? (stage) => write(`[阶段] ${stage.text}${stage.detail ? ` · ${stage.detail}` : ''}`)
      : undefined,
    onLog: wait ? ({ stream, line }) => write(`[${stream}] ${line}`) : undefined,
    onExit: wait
      ? (code) => {
          clirun.unregisterRun(launchedPid);
          write(`=== 游戏退出，退出码 ${code} ===`);
          process.exitCode = code || 0;
        }
      : undefined,
  });
  launchedPid = result.pid;
  const startedAt = Date.now();
  const latestLog = path.join(result.gameRoot, 'logs', 'latest.log');
  clirun.registerRun({
    pid: result.pid,
    versionId: id,
    gameDir,
    launchRoot,
    gameRoot: result.gameRoot,
    save: quickPlay || '',
    startedAt,
    java: result.java,
    account: account.name || 'Steve',
    logFile,
    latestLog,
    memory: result.memory,
  });

  // 显式 --game-dir 启动成功后记住它：下次 list / launch / status 不用再重复输入
  if (info.source === 'args') {
    try {
      const fresh = readConfig();
      const before = fresh.gameDir || '';
      saveGameDir(info.dir, fresh, { quiet: true });
      if (!before || clirun.normPath(before) !== clirun.normPath(info.dir)) {
        write(`已记住游戏目录: ${info.dir}（下次不用再带 --game-dir；配置: ${configFile()}）`);
      }
    } catch (err) {
      console.error(`警告: 游戏已启动，但记住游戏目录失败: ${err.message}`);
    }
  }

  writeFileOnly(`启动命令: ${result.java} ${result.args.join(' ')}`);
  write(`PID ${result.pid}  Java ${result.java}  内存 ${result.memory.min}–${result.memory.max} MB  窗口 ${windowSize.width}×${windowSize.height}`);
  if (wait) {
    write(`CLI 日志: ${logFile}`);
    write(`游戏日志: ${latestLog}`);
  } else {
    write(`日志文件: ${logFile}（仅启动信息；游戏自身日志: ${latestLog}）`);
    console.log(
      `已在后台启动 ${id}（PID ${result.pid}），命令已返回，关闭终端不会结束游戏。` +
        `看关键日志: node cli.js logs --follow；查看/结束: node cli.js status / kill；要前台看日志请加 --wait。`,
    );
  }
  return 0;
}

async function cmdInstall(args, gameDir) {
  const mc = args._[1];
  if (!mc) throw new Error('缺少 MC 版本。用法: node cli.js install <MC版本> [--source auto|official|mirror] [--concurrency 24]');
  ensureDir(gameDir);
  if (args.source) download.setConfig({ source: args.source });
  if (args.concurrency) download.setConfig({ concurrency: Number(args.concurrency) });
  const result = await download.installVersion(gameDir, mc, {
    onLog: (line) => console.log(line),
    onProgress: (p) => {
      if (p.total && (p.done === p.total || p.done % 25 === 0)) process.stdout.write(`\r进度 ${p.done}/${p.total}`);
    },
  });
  console.log(`\n完成: ${result.done - result.failed} 成功 / ${result.failed} 失败`);
  if (result.failures.length) {
    console.log('失败文件：');
    for (const f of result.failures) console.log(`- ${f.dest}  ${f.error}`);
  }
  return result.failed ? 1 : 0;
}

async function cmdLoader(args, gameDir) {
  const loader = args._[1] || args.loader;
  if (!loader) throw new Error('缺少加载器类型。用法: node cli.js loader <neoforge|forge|fabric|quilt> --mc <MC版本> [--loader-version <版本>]');
  const mc = args.mc || args._[2];
  if (!mc) throw new Error('缺少 --mc <MC版本>。用法: node cli.js loader <neoforge|forge|fabric|quilt> --mc <MC版本> [--loader-version <版本>]');
  ensureDir(gameDir);
  const result = await loaders.installLoader(gameDir, {
    loader,
    mcVersion: mc,
    loaderVersion: args['loader-version'] || '',
    javaPath: args.java || readConfig().javaPath,
    onLog: (line) => console.log(line),
    onProgress: (p) => {
      if (p.total) process.stdout.write(`\r安装器下载 ${Math.round((p.received / p.total) * 100)}%`);
    },
  });
  console.log(`\n安装完成: ${result.id} (${result.dir})`);
  return 0;
}

async function cmdDoctor(args, info, config) {
  const gameDir = info.dir;
  const id = args._[1];
  if (!id) throw new Error('缺少版本 id。用法: node cli.js doctor <版本id>');
  const built = launcher.buildLaunch(gameDir, id, { settings: { ...config, memory: memoryFrom(args, config) } });
  const picked = await launcher.pickJava(built.javaRequired, args.java || config.javaPath);
  console.log(`版本: ${id}`);
  console.log(`游戏目录: ${built.gameRoot}${content.isIsolated(gameDir, id) ? '（版本隔离）' : ''}`);
  console.log(`需要 Java: ${built.javaRequired}`);
  console.log(`可用 Java: ${picked.java ? `${picked.java.major} (${picked.java.path})` : '无（不满足要求）'}`);
  console.log(`classpath 条目: ${built.classpath.length}`);
  console.log(`缺失依赖: ${built.missing.length ? built.missing.join(', ') : '无'}`);
  return built.missing.length || !picked.java ? 1 : 0;
}

async function cmdRepair(args, gameDir) {
  const id = args._[1];
  if (!id) throw new Error('缺少版本 id。用法: node cli.js repair <版本id>');
  ensureDir(gameDir);
  const result = await download.repairVersion(gameDir, id, {
    onLog: (line) => console.log(line),
    onProgress: (p) => {
      if (p.total) process.stdout.write(`\r补全 ${p.done}/${p.total}  ${Math.round((p.speed || 0) / 1024)} KB/s`);
    },
  });
  console.log(`\n完成: ${result.done} 成功 / ${result.failed} 失败（缺失 ${result.total} 个）`);
  return result.failed ? 1 : 0;
}

async function cmdJava() {
  const list = launcher.detectJava();
  for (const item of list) {
    const major = await launcher.javaMajorVersion(item);
    console.log(`Java ${major || '?'}  ${item}`);
  }
  if (!list.length) console.log('没有检测到 Java');
  return 0;
}

/* ------------------------------ status / kill ------------------------------ */

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function processSourceLabel(proc, run) {
  if (run) return 'SSCL CLI';
  if (proc && proc.sscl) return 'SSCL（界面/其它）';
  return '其它启动器/手动';
}

async function cmdStatus(args, info) {
  const gameDir = info.dir;
  const processes = await launcher.listGameProcesses(gameDir);
  const aliveRuns = clirun.pruneRuns(launcher.isAlive);
  const runByPid = new Map(aliveRuns.map((run) => [Number(run.pid), run]));
  const items = processes.map((proc) => {
    const run = runByPid.get(Number(proc.pid));
    const startedAt = Number(proc.startedAt || (run && run.startedAt) || 0);
    return {
      pid: proc.pid,
      versionId: proc.versionId || (run && run.versionId) || '',
      gameDir: proc.gameDir || (run && run.gameRoot) || '',
      windowTitle: proc.windowTitle || '',
      startedAt,
      aliveMs: startedAt ? Math.max(0, Date.now() - startedAt) : 0,
      save: proc.save || (run && run.save) || '',
      source: processSourceLabel(proc, run),
      account: (run && run.account) || '',
      cliLog: (run && run.logFile) || '',
      latestLog: (run && run.latestLog) || '',
    };
  });
  if (args.json) {
    console.log(JSON.stringify(items, null, 2));
    return 0;
  }
  console.log(`游戏目录: ${gameDir}（${info.sourceLabel}）`);
  if (!items.length) {
    console.log('没有检测到正在运行的游戏进程。');
    return 0;
  }
  for (const item of items) {
    console.log(`PID ${item.pid}  版本 ${item.versionId || '未知'}  来源: ${item.source}`);
    console.log(`  窗口: ${item.windowTitle || '（暂无窗口标题，可能还在启动或已隐藏）'}`);
    console.log(`  已运行: ${item.startedAt ? formatDuration(item.aliveMs) : '未知'}${item.save ? `  存档: ${item.save}` : ''}${item.account ? `  账号: ${item.account}` : ''}`);
    if (item.latestLog) console.log(`  游戏日志: ${item.latestLog}`);
    if (item.cliLog) console.log(`  CLI 日志: ${item.cliLog}`);
  }
  console.log('结束游戏: node cli.js kill <版本id> / kill --pid <PID> / kill --all');
  return 0;
}

async function cmdKill(args, info) {
  const gameDir = info.dir;
  const processes = await launcher.listGameProcesses(gameDir);
  let targets = [];
  let pidOnly = null;
  if (args.pid !== undefined) {
    if (args.pid === true) throw new Error('--pid 需要一个进程号，例如 --pid 12345');
    const n = Number(args.pid);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`--pid 必须是正整数（收到: ${args.pid}）`);
    pidOnly = n;
    const found = processes.find((proc) => Number(proc.pid) === n);
    if (found) {
      targets = [found];
    } else {
      const run = clirun.readRuns().find((item) => Number(item.pid) === n);
      if (!launcher.isAlive(n)) {
        console.log(`PID ${n} 没有在运行（可能已退出），已清理记录。`);
        clirun.unregisterRun(n);
        return 0;
      }
      targets = [{ pid: n, versionId: (run && run.versionId) || '', source: run ? 'SSCL CLI' : '指定 PID' }];
    }
  } else if (args.all) {
    targets = processes;
  } else if (args._[1]) {
    const want = String(args._[1]).toLowerCase();
    targets = processes.filter((proc) => String(proc.versionId || '').toLowerCase() === want);
    if (!targets.length) {
      console.log(`没有正在运行的版本 ${args._[1]}。`);
      return 0;
    }
  } else if (processes.length === 1) {
    targets = processes;
  } else if (!processes.length) {
    console.log(`游戏目录 ${gameDir} 下没有正在运行的游戏进程。`);
    return 0;
  } else {
    throw new Error(
      `游戏目录下有 ${processes.length} 个正在运行的游戏（${processes.map((proc) => `PID ${proc.pid} 版本 ${proc.versionId || '?'}`).join('；')}）。` +
        '要全部结束请加 --all，或指定版本id / --pid <PID>。',
    );
  }

  if (!targets.length) {
    console.log(`游戏目录 ${gameDir} 下没有正在运行的游戏进程。`);
    return 0;
  }
  let failed = 0;
  for (const proc of targets) {
    const label = `PID ${proc.pid}${proc.versionId ? `（版本 ${proc.versionId}）` : ''}`;
    if (launcher.killProcess(proc.pid)) {
      clirun.unregisterRun(proc.pid);
      console.log(`已结束 ${label}`);
    } else {
      console.error(`结束 ${label} 失败：进程可能已退出或权限不足（可尝试手动 taskkill /PID ${proc.pid} /T /F）`);
      failed += 1;
    }
  }
  return failed ? 1 : 0;
}

/* --------------------------------- logs --------------------------------- */

function collectLogTargets(info, config) {
  const gameDir = info.dir;
  const map = new Map();
  const add = (versionId, file, source) => {
    const key = path.resolve(file).toLowerCase();
    if (map.has(key)) return;
    map.set(key, { versionId: versionId || '', file, source });
  };
  // 共享日志放最前面：非版本隔离的版本也会写到这里，去重时保留「共享目录」这个准确标签
  add('', path.join(gameDir, 'logs', 'latest.log'), '游戏目录 logs');
  if (config.lastVersionId) {
    try {
      const resolved = versionsApi.resolveVersion(gameDir, config.lastVersionId);
      const vid = resolved.id || config.lastVersionId;
      add(vid, path.join(content.versionRoot(gameDir, vid), 'logs', 'latest.log'), '配置里的最近版本');
    } catch (_) {
      /* 最近版本不在当前目录时忽略 */
    }
  }
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(gameDir, 'versions'), { withFileTypes: true });
  } catch (_) {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry || !entry.isDirectory()) continue;
    add(entry.name, path.join(gameDir, 'versions', entry.name, 'logs', 'latest.log'), '版本隔离日志');
  }
  return [...map.values()].map((item) => {
    let stat = null;
    try {
      stat = fs.statSync(item.file);
    } catch (_) {
      stat = null;
    }
    const exists = Boolean(stat && stat.isFile());
    return { ...item, exists, size: exists ? stat.size : 0, mtime: exists ? stat.mtimeMs : 0 };
  });
}

function resolveLogTarget(args, info, config) {
  const gameDir = info.dir;
  const id = args._[1];
  if (id) {
    try {
      versionsApi.resolveVersion(gameDir, id);
    } catch (err) {
      throw new Error(`${err.message}（游戏目录: ${gameDir}，来自${info.sourceLabel}；node cli.js list 查看已安装版本）`);
    }
    const file = path.join(content.versionRoot(gameDir, id), 'logs', 'latest.log');
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch (_) {
      stat = null;
    }
    const exists = Boolean(stat && stat.isFile());
    return { versionId: id, file, source: '指定的版本', exists, size: exists ? stat.size : 0, mtime: exists ? stat.mtimeMs : 0 };
  }
  const candidates = collectLogTargets(info, config);
  const existing = candidates.filter((item) => item.exists).sort((a, b) => b.mtime - a.mtime);
  if (existing.length) return { ...existing[0], source: existing[0].source };
  return candidates[0] || { versionId: '', file: path.join(gameDir, 'logs', 'latest.log'), source: '默认位置', exists: false, size: 0, mtime: 0 };
}

function parseLineLimit(raw) {
  if (raw === undefined) return 80;
  if (raw === true) throw new Error('--lines 需要正整数，例如 --lines 120');
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100000) throw new Error(`--lines 必须是 1 到 100000 之间的整数（收到: ${raw}）`);
  return n;
}

async function cmdLogs(args, info, config) {
  const filterSpec = args.filter === undefined || args.filter === true ? 'key' : String(args.filter);
  const filter = logtail.createFilter(filterSpec);
  const limit = parseLineLimit(args.lines);
  const follow = Boolean(args.follow || args.f);

  if (args.list) {
    const all = collectLogTargets(info, config).filter((item) => item.exists).sort((a, b) => b.mtime - a.mtime);
    console.log(`游戏目录: ${info.dir}（${info.sourceLabel}）`);
    if (!all.length) {
      console.log('还没有找到任何 latest.log（先启动一次游戏）。');
      return 0;
    }
    console.log('找到的 latest.log（最近更新的在前）:');
    for (const item of all) {
      console.log(`  ${item.versionId ? `[${item.versionId}] ` : '[共享目录] '}${item.file}  ${formatBytes(item.size)}  ${new Date(item.mtime).toLocaleString('zh-CN', { hour12: false })}`);
    }
    return 0;
  }

  const target = resolveLogTarget(args, info, config);
  const filterName = filter.label === 'key' ? '关键行（ERROR / 异常 / 加载失败 / STAGE 等）' : filter.label === 'all' ? '全部行' : `正则 /${filter.label}/i`;
  if (!target.exists) {
    console.error(`没有找到游戏日志: ${target.file}${target.versionId ? `（版本 ${target.versionId}）` : ''}。先启动一次游戏再试，或用 --game-dir 确认目录。`);
    return 1;
  }
  console.log(`游戏日志: ${target.file}${target.versionId ? `（版本 ${target.versionId}，${target.source}）` : `（${target.source}）`}`);
  console.log(`筛选: ${filterName}${follow ? '  [持续跟踪中，Ctrl+C 结束]' : ''}`);
  const tail = logtail.readTailLines(target.file, { limit });
  if (tail.truncated) console.log(`（文件 ${formatBytes(tail.size)}，仅读取末尾 ${limit} 行范围）`);
  let printed = 0;
  for (const line of tail.lines) {
    if (filter.test(line)) {
      console.log(line);
      printed += 1;
    }
  }
  if (!follow) {
    if (!printed) console.log(`（最后 ${tail.lines.length} 行里没有匹配的日志行；可用 --filter all 查看全部）`);
    console.log(`共 ${printed} 行匹配。`);
    return 0;
  }

  const launchRoot = target.versionId ? content.versionRoot(info.dir, target.versionId) : info.dir;
  const targetFileKey = path.resolve(target.file).toLowerCase();
  const trackedAlive = () =>
    clirun.readRuns().some((run) => {
      if (!run.latestLog || path.resolve(run.latestLog).toLowerCase() !== targetFileKey) return false;
      return launcher.isAlive(Number(run.pid));
    });
  const isRunning = async () => {
    if (trackedAlive()) return true;
    const procs = await launcher.listGameProcesses(info.dir);
    return procs.some((proc) => {
      if (target.versionId && String(proc.versionId || '').toLowerCase() === String(target.versionId).toLowerCase()) return true;
      return clirun.normPath(proc.gameDir) === clirun.normPath(launchRoot);
    });
  };
  let running = await isRunning();
  let sawRunning = running;
  let lastActivity = Date.now();
  let lastCheck = Date.now();
  let stoppedByUser = false;
  const onSigint = () => {
    stoppedByUser = true;
  };
  process.once('SIGINT', onSigint);
  const follower = logtail.createLogFollower(target.file, { offset: tail.size });
  try {
    while (!stoppedByUser) {
      const lines = follower.poll();
      if (lines.length) {
        lastActivity = Date.now();
        for (const line of lines) {
          if (filter.test(line)) {
            console.log(line);
            printed += 1;
          }
        }
      }
      if (Date.now() - lastCheck >= 700) {
        running = await isRunning();
        if (running) sawRunning = true;
        lastCheck = Date.now();
      }
      const quietMs = Date.now() - Math.max(lastActivity, follower.lastReadAt);
      if (!running && quietMs >= (sawRunning ? 1200 : 1000)) {
        console.log(
          sawRunning
            ? '=== 游戏进程已退出，日志已静止，停止跟踪 ==='
            : '=== 没有检测到正在运行的游戏，日志已静止，停止跟踪（先启动游戏，或在游戏运行时执行 logs --follow）===',
        );
        break;
      }
      await sleep(200);
    }
    if (stoppedByUser) {
      for (const line of follower.flush()) {
        if (filter.test(line)) {
          console.log(line);
          printed += 1;
        }
      }
      console.log('\n=== 已停止跟踪 ===');
    }
  } finally {
    process.removeListener('SIGINT', onSigint);
  }
  return 0;
}

function cmdConfigSet(args) {
  // args._ = ['config', 'set', 'gameDir', '<目录>']
  const key = args._[2];
  if (!key) throw new Error('缺少要设置的配置项。用法: node cli.js config set gameDir <目录>');
  if (String(key).toLowerCase() !== 'gamedir') throw new Error(`不支持的配置项: ${key}（目前支持: gameDir）`);
  let value = args._[3];
  if (!value || value === true) {
    if (typeof args['game-dir'] === 'string') value = args['game-dir'];
  }
  if (!value) throw new Error('缺少游戏目录。用法: node cli.js config set gameDir <目录>（路径含空格时请加引号）');
  saveGameDir(value, readConfig());
  return 0;
}

function cmdConfig(args, info, config) {
  const infoOut = {
    dataRoot: paths.dataRoot(),
    configFile: configFile(),
    configExists: fs.existsSync(configFile()),
    gameDir: info.dir,
    gameDirSource: info.source,
    gameDirSourceLabel: info.sourceLabel,
    gameDirFromConfig: config.gameDir || '',
    gameDirPicked: Boolean(config.gameDirPicked || config.gameDirPickedAt),
    gameDirPickedAt: config.gameDirPickedAt || 0,
    lastVersionId: config.lastVersionId || '',
    account: (config.account && config.account.name) || 'Steve',
    memory: config.memory || { min: 1024, max: 4096 },
    quickPlay: config.quickPlay !== false,
    versionsInGameDir: versionsCount(info.dir),
    logsDir: paths.dataPath('logs'),
  };
  if (args.json) {
    console.log(JSON.stringify(infoOut, null, 2));
    return 0;
  }
  console.log(`数据目录: ${infoOut.dataRoot}`);
  console.log(`配置文件: ${infoOut.configFile}${infoOut.configExists ? '' : '（不存在，全部用默认值）'}`);
  console.log(`游戏目录: ${infoOut.gameDir}（${infoOut.gameDirSourceLabel}，共 ${infoOut.versionsInGameDir >= 0 ? infoOut.versionsInGameDir : 0} 个版本）`);
  if (infoOut.gameDirFromConfig) {
    console.log(`配置里的 gameDir: ${infoOut.gameDirFromConfig}${infoOut.gameDirPicked ? `（已选定，gameDirPickedAt=${infoOut.gameDirPickedAt || '未记录'}）` : '（未选定）'}`);
  }
  console.log(`最近版本: ${infoOut.lastVersionId || '（未记录）'}`);
  console.log(`账号: ${infoOut.account}    内存: ${infoOut.memory.min}–${infoOut.memory.max} MB    quickPlay: ${infoOut.quickPlay ? '开启' : '关闭'}`);
  console.log(`CLI 日志目录: ${path.join(infoOut.logsDir, 'cli')}`);
  console.log('提示: 命令行里可用 --game-dir <目录> 临时覆盖游戏目录；launch 用过的 --game-dir 启动成功后会记住，也可用 node cli.js config set gameDir <目录> 保存。');
  return 0;
}

/* ------------------------------- 帮助文本 ------------------------------- */

function commandHelp(command) {
  const map = {
    list: `用法：node cli.js list [--json] [--game-dir <目录>]

列出游戏目录下已安装的版本（原版 / NeoForge / Forge / Fabric / Quilt）。

选项：
  --json              以 JSON 数组输出（字段：id, loader, mcVersion, javaRequired, isolated, jar）
  --game-dir <目录>   指定游戏目录（默认与 GUI 一致：读 sscl.json 里选定/保存的目录，否则自动探测）
  --help, -h          查看本命令帮助

输出会先标明「正在列的是: <实际生效的游戏目录>」以及目录来源（配置里玩家选定的目录 / 命令行 --game-dir / 自动探测），
并提示配置文件位置；若本次没带 --game-dir，结尾会提醒当前用的是配置/自动探测的目录。
版本在别的目录时，加 --game-dir <目录> 临时查看，或先执行 node cli.js config set gameDir <目录> 保存。`,
    launch: `用法：node cli.js launch <版本id> [选项]

启动指定版本。默认启动后立即返回（游戏进程脱离终端，关掉终端也不会退出）；
加 --wait 则前台运行、实时输出日志，直到游戏退出并返回其退出码。

选项：
  --wait                      前台等待：实时输出启动阶段 / stdout / stderr，日志同时写入文件，退出码与游戏一致
                              （不带 --wait 时这些输出不会显示，只打印 PID 与日志位置）
  --quick-play [存档名]       直接进入存档（Minecraft 1.20+，传给游戏 --quickPlaySingleplayer）：
                                · 不带存档名：自动进入最近改动的存档（默认行为，与 GUI「一次点击进世界」相同）
                                · 带存档名：进入指定存档；存档不存在会报错并列出可选存档
  --no-quick-play             本次不自动进档、停在主菜单（覆盖配置里的 quickPlay）
  --width <像素>              游戏窗口宽度（320–10000；默认读配置 window.width，否则 1280）
  --height <像素>             游戏窗口高度（320–10000；默认读配置 window.height，否则 800）
                              CLI 直接按传入像素交给游戏，不做 DPI 缩放；如对齐 PCL2 的 1080×606：
                              --width 1080 --height 606
  --restart                   同实例/同存档已在运行时，先结束旧游戏进程（taskkill /T /F）再重启；
                              不带 --restart 时会报错并显示已在运行的 PID、版本、存档、已运行时长
  --game-dir <目录>           指定游戏目录（会像界面一样自动下钻到 .minecraft）；
                              带 --game-dir 启动成功后会自动记住到 sscl.json，下次不用再输入
  --java <java.exe>           指定 Java（默认用配置 javaPath 或自动挑选满足版本要求的）
  --memory <MB>               最大内存（覆盖配置 memory.max，默认 4096）
  --help, -h                  查看本命令帮助

说明：
  · quickPlay 规则与 GUI 共用（app/core/quickplay.js）：只对 MC 1.20+ 生效；存档在版本实际工作目录下查找
    （版本隔离实例为 versions/<id>/saves，共用版本为 <游戏目录>/saves），只认带 level.dat 的存档目录
  · 配置文件里 quickPlay:false 时不会自动进档；显式写 --quick-play 仍可开启
  · 启动前会检查已运行的游戏进程（launcher.listGameProcesses + cli-runs.json 账本）：
    同一实例或同一存档已在运行时会拒绝启动并提示 PID，避免双开 / world already in use
  · 版本不存在、缺 Java、缺依赖（strictMissing）、参数不合法、已在运行等失败场景退出码为 1，原因输出到 stderr
  · CLI 自己的启动记录（含完整启动命令行）在 <数据目录>/logs/cli；游戏自身日志在 <实例或游戏目录>/logs/latest.log
  · 启动后可用 node cli.js logs --follow 持续看关键日志，用 node cli.js status / kill 查看和结束游戏

示例：
  node cli.js launch 1.21.1
  node cli.js launch 1.21.1 --width 1080 --height 606 --quick-play "新的世界"
  node cli.js launch 1.21.1 --restart
  node cli.js launch 1.21.1 --wait
  node cli.js launch 1.21.1 --quick-play "新的世界"
  node cli.js launch 1.21.1 --no-quick-play --wait`,
    install: `用法：node cli.js install <MC版本> [选项]

下载并安装指定原版 Minecraft（版本 json、客户端 jar、libraries、assets）。

选项：
  --source <auto|official|mirror>   下载源（默认读配置，通常为 auto：多源择优）
  --concurrency <N>                 并发下载数（默认读配置，通常 16）
  --game-dir <目录>                 指定游戏目录
  --help, -h                        查看本命令帮助

示例：
  node cli.js install 1.21.1
  node cli.js install 1.21.1 --source mirror --concurrency 24`,
    loader: `用法：node cli.js loader <neoforge|forge|fabric|quilt> --mc <MC版本> [选项]

安装模组加载器并生成对应版本。

选项：
  --mc <MC版本>              必填，要安装加载器的 Minecraft 版本（如 1.21.1）
  --loader-version <版本>    指定加载器版本（不填则用最新/默认）
  --java <java.exe>          安装器需要的 Java（默认用配置 javaPath 或自动检测）
  --game-dir <目录>          指定游戏目录
  --help, -h                 查看本命令帮助

示例：
  node cli.js loader neoforge --mc 1.21.1
  node cli.js loader fabric --mc 1.21.1 --loader-version 0.16.0`,
    doctor: `用法：node cli.js doctor <版本id> [选项]

检查指定版本的依赖完整性、classpath 条目、需要的 Java 版本以及本机可用 Java。
有缺失依赖或没有满足要求的 Java 时退出码为 1，可直接用于脚本检查。

选项：
  --java <java.exe>     指定优先检查的 Java
  --memory <MB>         按指定最大内存构造启动参数
  --game-dir <目录>     指定游戏目录
  --help, -h            查看本命令帮助`,
    repair: `用法：node cli.js repair <版本id> [选项]

只补下缺失的依赖文件（libraries / assets / 客户端 jar），不重装已有文件。

选项：
  --game-dir <目录>     指定游戏目录
  --help, -h            查看本命令帮助`,
    java: `用法：node cli.js java

列出本机检测到的 Java 及其主版本号（用于选择满足版本要求的 Java）。

选项：
  --help, -h            查看本命令帮助

说明：--java 指定 Java 只对 launch / doctor / loader 生效，不是本命令的参数。`,
    status: `用法：node cli.js status [--json] [--game-dir <目录>]

列出当前游戏目录下正在运行的游戏进程：PID、版本、窗口标题、存活时间、存档，以及来源
（SSCL CLI / SSCL 界面 / 其它启动器或手动）。用于确认「游戏是否还开着 / 能否重启」。

选项：
  --json              以 JSON 输出（字段：pid, versionId, gameDir, windowTitle, startedAt, aliveMs, save, source, account, cliLog, latestLog）
  --game-dir <目录>   查看其它游戏目录下的进程
  --help, -h          查看本命令帮助`,
    kill: `用法：node cli.js kill [版本id] [--pid <PID>] [--all] [--game-dir <目录>]

结束正在运行的游戏进程（taskkill /T /F 结束整棵进程树，并清理 SSCL 的运行记录）。
  · 不带参数：当前目录下只有 1 个游戏时直接结束它；有多个时会报错并要求指定
  · 指定版本id：结束该版本正在运行的进程
  · --pid <PID>：结束指定 PID（可配合 node cli.js status 查看）
  · --all：结束当前目录下检测到的全部游戏进程（谨慎：包括其它启动器启动的）

选项：
  --game-dir <目录>   只处理该游戏目录下的进程
  --help, -h          查看本命令帮助`,
    logs: `用法：node cli.js logs [版本id] [选项]

查看/tail 游戏自身日志 latest.log，默认只显示关键行（ERROR / 异常堆栈 / 加载失败 / 阶段 / 崩溃等）。
不带版本id时自动挑选：正在由 SSCL CLI 运行的版本 → 配置里的最近版本 → 最近更新的 latest.log
（共享目录 <游戏目录>/logs/latest.log 或版本隔离 <游戏目录>/versions/<id>/logs/latest.log）。

选项：
  --follow, -f         持续跟踪追加的关键日志行（Ctrl+C 结束）；对应游戏进程退出且日志静止约 1 秒后自动结束
  --lines <N>          初始显示最后 N 行（默认 80）
  --filter <key|all|正则>   key=关键行（默认），all=全部行，其它按正则表达式匹配（忽略大小写）
  --list               列出找到的全部 latest.log 及大小/修改时间，不显示内容
  --game-dir <目录>    指定游戏目录
  --help, -h           查看本命令帮助

示例：
  node cli.js logs
  node cli.js logs 1.21.1 --lines 120 --filter all
  node cli.js logs --follow --filter "ERROR|Exception|STAGE"
  node cli.js logs --list

说明：CLI 自己的启动记录（含完整启动命令行）在 <数据目录>/logs/cli，可用 node cli.js config 查看数据目录。`,
    config: `用法：node cli.js config [--json] [--game-dir <目录>]
      node cli.js config set gameDir <目录>

不带参数：显示当前生效的数据目录、配置文件路径、游戏目录及其来源（命令行 / 配置选定 / 配置保存 / 自动探测）、
最近版本、账号、内存、quickPlay 开关等。排查「CLI 和 GUI 用的不是同一套目录/配置」时先跑这个命令。

config set gameDir <目录>：把游戏目录保存进 sscl.json（与 GUI 手动选目录同一语义），之后 list / launch /
status / logs / kill 默认都用它，不用再每次带 --game-dir。launch 时显式带过并启动成功的 --game-dir 也会自动记住。

选项：
  --json              以 JSON 输出（仅查看模式）
  --game-dir <目录>   临时按命令行指定目录预览解析结果（查看模式）；或作为 config set gameDir 的路径来源
  --help, -h          查看本命令帮助`,
  };
  return map[command] || '';
}

function usage(topic) {
  const name = topic === 'ls' ? 'list' : topic === 'start' ? 'launch' : topic === 'check' ? 'doctor' : topic;
  const help = name ? commandHelp(name) : '';
  if (help) {
    console.log(help);
    return 0;
  }
  console.log(`SSCL 命令行 ${appinfo.VERSION}

用法：node cli.js <命令> [参数]
      node cli.js <命令> --help    查看该命令的完整选项（如 node cli.js launch --help）

命令：
  list | ls [--json]                   列出已安装版本（并标出正在列的是哪个游戏目录）
  launch | start <版本id> [选项]        启动游戏（默认后台启动立即返回；--wait 前台看日志）
  status [--json]                      查看正在运行的游戏（PID / 窗口标题 / 存活时间 / 存档）
  kill [版本id|--pid N|--all]           结束正在运行的游戏进程
  logs [版本id] [--follow]             查看/tail latest.log 并过滤关键行（--filter key|all|正则）
  install <MC版本> [选项]               安装原版（--source auto|official|mirror，--concurrency N）
  loader <加载器> --mc <MC版本> [选项]   安装加载器（neoforge|forge|fabric|quilt，--loader-version）
  doctor | check <版本id>               检查依赖与 Java 版本
  repair <版本id>                       只补下缺失的依赖文件
  java                                 列出检测到的 Java
  config [--json]                      显示当前生效的数据目录 / 配置文件 / 游戏目录
  config set gameDir <目录>            保存游戏目录到配置（以后不用再带 --game-dir）
  help [命令]                          查看总帮助或某个命令的详细说明

launch 选项摘要：
  --wait                    前台运行并实时输出日志直到游戏退出（默认不带：后台脱离终端、启动后立即返回）
  --quick-play [存档名]      直接进入存档（MC 1.20+）：不带存档名=最近存档，带存档名=指定存档
  --no-quick-play           本次不自动进档，停在主菜单
  --width <像素>            窗口宽度（默认读配置 window.width，否则 1280；例如 PCL2 对齐用 --width 1080）
  --height <像素>           窗口高度（默认读配置 window.height，否则 800；例如 --height 606）
  --restart                 若同实例/同存档已在运行，先结束旧进程再启动（默认拒绝并提示 PID）
  启动成功后，显式带过的 --game-dir 会自动记住到 sscl.json，下次不用再输入。

通用参数：
  --game-dir <目录>   指定游戏目录（默认与 GUI 相同：读 sscl.json 的选定/保存目录，否则自动探测）
  --java <java.exe>   指定 Java（默认用配置 javaPath 或自动检测）
  --memory <MB>       最大内存（覆盖配置）
  --json              以 JSON 输出（list / status / config）
  --help, -h          查看帮助（也可写在命令后，如 node cli.js launch --help）

失败场景（版本不存在 / 缺 Java / 缺依赖 / 已在运行 / 参数不合法）退出码均为 1，原因写在 stderr。

示例：
  node cli.js list
  node cli.js config set gameDir "D:\\我的世界\\我的世界启动器\\.minecraft"
  node cli.js launch 1.21.1 --width 1080 --height 606 --quick-play "新的世界"
  node cli.js status
  node cli.js logs --follow
  node cli.js kill 1.21.1
  node cli.js config`);
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'help';

  if (args.version) {
    console.log(`SSCL CLI ${appinfo.VERSION}`);
    return 0;
  }
  if (command === 'help') return usage(args._[1] || '');
  if (args.help || args.h) return usage(command);
  if (command === 'java') return cmdJava();

  const config = readConfig();
  const info = resolveGameDirInfo(args, config);
  switch (command) {
    case 'list':
    case 'ls':
      return cmdList(args, info);
    case 'launch':
    case 'start':
      return cmdLaunch(args, info, config);
    case 'install':
      return cmdInstall(args, info.dir);
    case 'loader':
      return cmdLoader(args, info.dir);
    case 'doctor':
    case 'check':
      return cmdDoctor(args, info, config);
    case 'repair':
      return cmdRepair(args, info.dir);
    case 'logs':
      return cmdLogs(args, info, config);
    case 'status':
      return cmdStatus(args, info);
    case 'kill':
      return cmdKill(args, info);
    case 'config':
      if (args._[1] && String(args._[1]).toLowerCase() === 'set') return cmdConfigSet(args);
      return cmdConfig(args, info, config);
    default:
      console.error(`未知命令: ${command}`);
      usage();
      return 1;
  }
}

main().then(
  (code) => {
    if (typeof code === 'number' && code !== 0) process.exitCode = code;
  },
  (err) => {
    console.error(`失败: ${err.message}`);
    process.exitCode = 1;
  },
);
