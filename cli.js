#!/usr/bin/env node
'use strict';

/**
 * SSCL 命令行入口（不依赖 Electron，可直接脚本化启动）
 *
 *   node cli.js list                       列出已安装版本
 *   node cli.js launch <版本id>            启动游戏（默认后台启动立刻返回；--wait 前台等待日志）
 *   node cli.js install 1.21.1             安装原版
 *   node cli.js loader neoforge --mc 1.21.1 安装加载器
 *   node cli.js doctor <版本id>            检查依赖 / Java 版本
 *   node cli.js java                       列出检测到的 Java
 *   node cli.js config                     显示当前生效的数据目录 / 配置文件 / 游戏目录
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
const { detectGameDir, resolveGameRoot, versionsCount } = require('./app/core/gamedir');
const quickPlayApi = require('./app/core/quickplay');

// 不带值的开关：写了 --wait 之后的内容不会被它当成参数值吞掉
const BOOLEAN_FLAGS = new Set(['wait', 'json', 'help', 'h', 'version', 'no-quick-play', 'no-quickplay']);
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

function memoryFrom(args, config) {
  const max = Number(args.memory) || (config.memory && config.memory.max) || 4096;
  return { min: Math.min(1024, max), max };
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
  console.log(`配置: ${configFile()}`);
  console.log(`游戏目录: ${gameDir}（${info.sourceLabel}）`);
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

  const settings = {
    ...config,
    memory: memoryFrom(args, config),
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
  if (quickPlay) {
    write(`quickPlay: 直接进入${target.reason === 'explicit' ? '指定' : '最近'}存档「${quickPlay}」（${path.join(launchRoot, 'saves', quickPlay)}）`);
  } else if (target.reason === 'unsupported-version') {
    write(`quickPlay: 跳过（Minecraft ${mcVersion} 不支持，需要 1.20 及以上），将停在主菜单`);
  } else if (target.reason === 'disabled') {
    write('quickPlay: 已关闭（--no-quick-play 或配置 quickPlay:false），将停在主菜单');
  } else if (target.reason === 'no-saves') {
    write(`quickPlay: 没有可用存档（${path.join(launchRoot, 'saves')}），将停在主菜单`);
  }

  const result = await launcher.launch(gameDir, id, {
    settings,
    // CLI 不携带正版 token，统一按离线账号启动（避免空 token 被服务端拒绝）
    account: { name: account.name || 'Steve', uuid: '', type: 'offline', accessToken: '', xuid: '' },
    javaPath: args.java || config.javaPath,
    quickPlay,
    // 默认后台脱离终端：启动后立即返回，关掉终端游戏继续跑；--wait 用原来的前台模式实时看日志
    detached: !wait,
    onStage: wait
      ? (stage) => write(`[阶段] ${stage.text}${stage.detail ? ` · ${stage.detail}` : ''}`)
      : undefined,
    onLog: wait ? ({ stream, line }) => write(`[${stream}] ${line}`) : undefined,
    onExit: wait
      ? (code) => {
          write(`=== 游戏退出，退出码 ${code} ===`);
          process.exitCode = code || 0;
        }
      : undefined,
  });
  writeFileOnly(`启动命令: ${result.java} ${result.args.join(' ')}`);
  write(`PID ${result.pid}  Java ${result.java}  内存 ${result.memory.min}–${result.memory.max} MB`);
  if (wait) {
    write(`日志文件: ${logFile}`);
  } else {
    write(`日志文件: ${logFile}（仅启动信息；游戏自身日志: ${path.join(launchRoot, 'logs', 'latest.log')}）`);
    console.log(`已在后台启动 ${id}（PID ${result.pid}），命令已返回，关闭终端不会结束游戏。要前台看日志请加 --wait。`);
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

function cmdLogs(info) {
  const dir = path.join(info.dir, 'logs');
  console.log(dir);
  try {
    for (const name of fs.readdirSync(dir).slice(-10)) console.log(`  ${name}`);
  } catch (_) {
    console.log('（目录不存在或还没有日志）');
  }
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
  console.log('提示: 命令行里可用 --game-dir <目录> 临时覆盖游戏目录（不改配置文件）。');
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

输出第一行会显示配置文件和生效的游戏目录；若版本在别的目录，加 --game-dir 或用图形界面切换。`,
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
  --game-dir <目录>           指定游戏目录（不改配置文件；也会像界面一样自动下钻到 .minecraft）
  --java <java.exe>           指定 Java（默认用配置 javaPath 或自动挑选满足版本要求的）
  --memory <MB>               最大内存（覆盖配置 memory.max，默认 4096）
  --help, -h                  查看本命令帮助

说明：
  · quickPlay 规则与 GUI 共用（app/core/quickplay.js）：只对 MC 1.20+ 生效；存档在版本实际工作目录下查找
    （版本隔离实例为 versions/<id>/saves，共用版本为 <游戏目录>/saves），只认带 level.dat 的存档目录
  · 配置文件里 quickPlay:false 时不会自动进档；显式写 --quick-play 仍可开启
  · CLI 自己的启动记录在 <数据目录>/logs/cli；游戏自身日志在 <实例或游戏目录>/logs/latest.log

示例：
  node cli.js launch 1.21.1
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
    logs: `用法：node cli.js logs [--game-dir <目录>]

显示当前游戏目录下的 logs 目录路径，并列出最近 10 个日志文件。
（CLI 自己写出的启动记录在 <数据目录>/logs/cli，可用 node cli.js config 查看数据目录。）`,
    config: `用法：node cli.js config [--json] [--game-dir <目录>]

显示当前生效的数据目录、配置文件路径、游戏目录及其来源（命令行 / 配置选定 / 配置保存 / 自动探测）、
最近版本、账号、内存、quickPlay 开关等。排查「CLI 和 GUI 用的不是同一套目录/配置」时先跑这个命令。

选项：
  --json              以 JSON 输出
  --game-dir <目录>   临时按命令行指定目录预览解析结果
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
  list | ls [--json]                   列出已安装版本
  launch | start <版本id> [选项]        启动游戏（默认后台启动立即返回；--wait 前台看日志）
  install <MC版本> [选项]               安装原版（--source auto|official|mirror，--concurrency N）
  loader <加载器> --mc <MC版本> [选项]   安装加载器（neoforge|forge|fabric|quilt，--loader-version）
  doctor | check <版本id>               检查依赖与 Java 版本
  repair <版本id>                       只补下缺失的依赖文件
  java                                 列出检测到的 Java
  logs                                 显示游戏日志目录
  config [--json]                      显示当前生效的数据目录 / 配置文件 / 游戏目录
  help [命令]                          查看总帮助或某个命令的详细说明

launch 选项摘要：
  --wait                    前台运行并实时输出日志直到游戏退出（默认不带：后台脱离终端、启动后立即返回）
  --quick-play [存档名]      直接进入存档（MC 1.20+）：不带存档名=最近存档，带存档名=指定存档
  --no-quick-play           本次不自动进档，停在主菜单

通用参数：
  --game-dir <目录>   指定游戏目录（默认与 GUI 相同：读 sscl.json 的选定/保存目录，否则自动探测）
  --java <java.exe>   指定 Java（默认用配置 javaPath 或自动检测）
  --memory <MB>       最大内存（覆盖配置）
  --json              以 JSON 输出（list / config）
  --help, -h          查看帮助（也可写在命令后，如 node cli.js launch --help）

示例：
  node cli.js list
  node cli.js launch 1.21.1
  node cli.js launch 1.21.1 --quick-play "新的世界"
  node cli.js launch 1.21.1 --wait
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
      return cmdLogs(info);
    case 'config':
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
