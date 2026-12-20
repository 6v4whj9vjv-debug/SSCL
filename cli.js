#!/usr/bin/env node
'use strict';

/**
 * SSCL 命令行入口（不依赖 Electron，可直接脚本化启动）
 *
 *   node cli.js list                       列出已安装版本
 *   node cli.js launch <版本id>            启动游戏（前台等待日志）
 *   node cli.js install 1.21.1             安装原版
 *   node cli.js loader neoforge --mc 1.21.1 安装加载器
 *   node cli.js doctor <版本id>            检查依赖 / Java 版本
 *   node cli.js java                       列出检测到的 Java
 *   node cli.js logs                       打开日志目录
 *
 * 通用参数：--game-dir <dir> --java <java.exe> --memory <MB> --json
 */

const fs = require('fs');
const path = require('path');

const paths = require('./app/core/paths');
const versionsApi = require('./app/core/versions');
const launcher = require('./app/core/launcher');
const download = require('./app/core/download');
const loaders = require('./app/core/loaders');
const content = require('./app/core/content');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item.startsWith('--')) {
      const key = item.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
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

function readConfig() {
  const file = paths.dataPath('sscl.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return {};
  }
}

function detectGameDir() {
  const here = path.resolve(__dirname);
  const candidates = [
    path.join(here, '.minecraft'),
    path.join(path.dirname(here), '.minecraft'),
    process.env.APPDATA ? path.join(process.env.APPDATA, '.minecraft') : '',
    path.join(process.env.USERPROFILE || 'C:\\', '.minecraft'),
    'D:\\我的世界\\.minecraft',
    'D:\\.minecraft',
  ].filter(Boolean);
  const count = (dir) => {
    try {
      return fs.readdirSync(path.join(dir, 'versions')).length;
    } catch (_) {
      return -1;
    }
  };
  for (const dir of candidates) if (count(dir) > 0) return path.resolve(dir);
  for (const dir of candidates) if (count(dir) === 0) return path.resolve(dir);
  return path.resolve(candidates[0]);
}

function resolveGameDir(args) {
  const config = readConfig();
  // 配置里的目录只有用户手工选过（gameDirPicked）才优先，否则按新规则重新探测
  const dir = args['game-dir'] || (config.gameDirPicked === true && config.gameDir) || detectGameDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.resolve(dir);
}

function memoryFrom(args, config) {
  const max = Number(args.memory) || (config.memory && config.memory.max) || 4096;
  return { min: Math.min(1024, max), max };
}

async function cmdList(args, gameDir) {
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
  if (!list.length) {
    console.log(`游戏目录 ${gameDir} 下没有已安装版本`);
    return 0;
  }
  console.log(`游戏目录: ${gameDir}`);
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

async function cmdLaunch(args, gameDir) {
  const id = args._[1];
  if (!id) throw new Error('用法: node cli.js launch <版本id>');
  const config = readConfig();
  const settings = {
    ...config,
    memory: memoryFrom(args, config),
  };
  const account = config.account || { name: 'Steve', type: 'offline' };
  const logDir = path.join(gameDir, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const safeId = String(id).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
  const logFile = path.join(logDir, `sscl-cli-${safeId}-${Date.now()}.log`);
  const write = (text) => {
    fs.appendFileSync(logFile, `${text}\n`, 'utf8');
    console.log(text);
  };
  write(`=== SSCL CLI 启动 ===`);
  write(`版本: ${id}  玩家: ${account.name}  游戏目录: ${gameDir}`);
  const result = await launcher.launch(gameDir, id, {
    settings,
    // CLI 不携带正版 token，统一按离线账号启动（避免空 token 被服务端拒绝）
    account: { name: account.name || 'Steve', uuid: '', type: 'offline', accessToken: '', xuid: '' },
    javaPath: args.java || config.javaPath,
    onLog: ({ stream, line }) => write(`[${stream}] ${line}`),
    onExit: (code) => {
      write(`=== 游戏退出，退出码 ${code} ===`);
      process.exitCode = code || 0;
    },
  });
  write(`PID ${result.pid}  Java ${result.java}`);
  write(`日志文件: ${logFile}`);
  return 0;
}

async function cmdInstall(args, gameDir) {
  const mc = args._[1];
  if (!mc) throw new Error('用法: node cli.js install <MC版本>');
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
  if (!loader) throw new Error('用法: node cli.js loader <neoforge|forge|fabric|quilt> --mc 1.21.1');
  const mc = args.mc || args._[2];
  if (!mc) throw new Error('缺少 --mc <MC版本>');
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

async function cmdDoctor(args, gameDir) {
  const id = args._[1];
  if (!id) throw new Error('用法: node cli.js doctor <版本id>');
  const config = readConfig();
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
  if (!id) throw new Error('用法: node cli.js repair <版本id>');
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

function cmdLogs(gameDir) {
  const dir = path.join(gameDir, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  console.log(dir);
  try {
    for (const name of fs.readdirSync(dir).slice(-10)) console.log(`  ${name}`);
  } catch (_) {
    /* ignore */
  }
  return 0;
}

function usage() {
  console.log(`SSCL 命令行 ${require('./app/core/appinfo').VERSION}

用法：node cli.js <命令> [参数]

命令：
  list [--json]                              列出已安装版本
  launch <版本id> [--wait]                   启动游戏并输出日志
  install <MC版本> [--source auto|official|mirror] [--concurrency 24]
  loader <neoforge|forge|fabric|quilt> --mc <MC版本> [--loader-version v]
  doctor <版本id>                            检查依赖与 Java 版本
  repair <版本id>                            只补下缺失的依赖文件
  java                                       列出检测到的 Java
  logs                                       显示日志目录

通用参数：
  --game-dir <目录>   指定 .minecraft 目录（默认读配置）
  --java <java.exe>   指定 Java
  --memory <MB>       最大内存
  --json              以 JSON 输出（list）
`);
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'help';
  const gameDir = resolveGameDir(args);
  switch (command) {
    case 'list':
    case 'ls':
      return cmdList(args, gameDir);
    case 'launch':
    case 'start':
      return cmdLaunch(args, gameDir);
    case 'install':
      return cmdInstall(args, gameDir);
    case 'loader':
      return cmdLoader(args, gameDir);
    case 'doctor':
    case 'check':
      return cmdDoctor(args, gameDir);
    case 'repair':
      return cmdRepair(args, gameDir);
    case 'java':
      return cmdJava();
    case 'logs':
      return cmdLogs(gameDir);
    case 'help':
    case '--help':
    case '-h':
      return usage();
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
