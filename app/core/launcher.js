'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const AdmZip = require('adm-zip');
const { resolveVersion, ruleAllowed, libraryPath } = require('./versions');
const gameContent = require('./content');
const appinfo = require('./appinfo');
const memoryHint = require('./memory');

const running = new Map(); // versionId -> child process

// 按 \n 切行：游戏 stdout 是流式的，直接 chunk.toString() 会把半行、半个中文汉字切断
// 中文 Windows 上 JVM 控制台默认是 GBK，所以每行先按 UTF-8 严格解码，失败再退回 GBK
const { TextDecoder } = require('util');
const utf8Strict = new TextDecoder('utf-8', { fatal: true });
let gbkDecoder = null;
try {
  gbkDecoder = new TextDecoder('gbk');
} catch (_) {
  gbkDecoder = null;
}

function decodeLine(buf) {
  try {
    return utf8Strict.decode(buf);
  } catch (_) {
    if (gbkDecoder) {
      try {
        return gbkDecoder.decode(buf);
      } catch (_) {
        /* ignore */
      }
    }
    return buf.toString('utf8');
  }
}

function createLineReader(onLine) {
  let rest = Buffer.alloc(0);
  const emit = (buf) => {
    const text = decodeLine(buf).replace(/\r$/, '');
    if (text.trim()) onLine(text);
  };
  return {
    push(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      rest = rest.length ? Buffer.concat([rest, buf]) : buf;
      let index = rest.indexOf(0x0a);
      while (index >= 0) {
        emit(rest.subarray(0, index));
        rest = rest.subarray(index + 1);
        index = rest.indexOf(0x0a);
      }
      // 单行超长（进度条刷屏）时及时吐出，避免内存一直涨
      if (rest.length > 65536) {
        emit(rest);
        rest = Buffer.alloc(0);
      }
    },
    flush() {
      if (rest.length) emit(rest);
      rest = Buffer.alloc(0);
    },
  };
}

// 引号感知分词：-Dfoo="a b" 这类带空格的自定义参数不会被切坏
function splitArgs(input) {
  const text = String(input == null ? '' : input);
  const out = [];
  let current = '';
  let quote = '';
  let started = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = '';
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started || current) {
        out.push(current);
        current = '';
        started = false;
      }
    } else {
      current += char;
    }
  }
  if (started || current) out.push(current);
  return out;
}

// 内存参数校验：负数 / 超大 / min>max 都不能原样丢给 JVM
function normalizeMemory(memory) {
  const raw = memory || {};
  const notes = [];
  const parse = (value, fallback) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.round(num);
  };
  let min = parse(raw.min, 1024);
  let max = parse(raw.max, 4096);
  if (!Number.isFinite(Number(raw.min)) || Number(raw.min) <= 0) {
    if (raw.min != null) notes.push(`最小内存设置无效（${raw.min}），已改为 1024 MB`);
    min = 1024;
  }
  if (!Number.isFinite(Number(raw.max)) || Number(raw.max) <= 0) {
    if (raw.max != null) notes.push(`最大内存设置无效（${raw.max}），已改为 4096 MB`);
    max = 4096;
  }
  if (min < 128) {
    notes.push(`最小内存 ${min} MB 太小，已提高到 128 MB`);
    min = 128;
  }
  if (max < 256) {
    notes.push(`最大内存 ${max} MB 太小，已提高到 256 MB`);
    max = 256;
  }
  if (max > 65536) {
    notes.push(`最大内存 ${max} MB 超过上限，已限制为 65536 MB`);
    max = 65536;
  }
  if (min > max) {
    notes.push(`最小内存 ${min} MB 大于最大内存 ${max} MB，已把 -Xms 调整为 ${max} MB`);
    min = max;
  }
  return { min, max, notes };
}

// Windows 上被强杀时 Node 会给出无符号的 4294967295，还原成 -1 更接近真实退出码
function normalizeExitCode(code, signal) {
  if (code == null) return -1;
  if ((code >>> 0) === 0xffffffff) return -1;
  if (code > 0x7fffffff) return code - 0x100000000;
  return code;
}

function offlineUuid(name) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function detectJava() {
  const found = [];
  const push = (p) => {
    if (p && fs.existsSync(p) && !found.includes(p)) found.push(p);
  };
  // 离线安装包自带的 Java 优先：对方机器上没装 Java 也能直接玩
  push(require('./paths').bundledJava());
  const javaHome = process.env.JAVA_HOME;
  if (javaHome) push(path.join(javaHome, 'bin', 'java.exe'));
  for (const dir of (process.env.PATH || '').split(';')) {
    if (dir && /java|jdk|jre/i.test(dir)) push(path.join(dir.trim(), 'java.exe'));
  }
  push('C:\\Program Files\\Java\\jdk-21\\bin\\java.exe');
  const roots = [
    'C:\\Program Files\\Java',
    'C:\\Program Files (x86)\\Java',
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Eclipse Foundation',
    'C:\\Program Files\\Microsoft\\jdk',
    'C:\\Program Files\\Zulu',
    'C:\\Program Files\\Amazon Corretto',
    'C:\\Program Files\\BellSoft',
    'C:\\Program Files\\Semeru',
    'C:\\Program Files\\GraalVM',
    'C:\\Program Files\\Common Files\\Oracle\\Java',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Eclipse Adoptium') : '',
  ].filter(Boolean);
  for (const root of roots) {
    try {
      for (const dir of fs.readdirSync(root)) {
        push(path.join(root, dir, 'bin', 'java.exe'));
      }
    } catch (_) {
      /* ignore */
    }
  }
  return found;
}

function javaMajorVersion(javaPath) {
  return new Promise((resolve) => {
    execFile(javaPath, ['-version'], { windowsHide: true }, (err, stdout, stderr) => {
      const text = `${stderr || ''}${stdout || ''}`;
      const match = text.match(/version "(\d+)(?:\.(\d+))?/);
      if (!match) return resolve(0);
      const major = Number(match[1]);
      resolve(major === 1 ? Number(match[2]) : major);
    });
  });
}

function extractNatives(lib, gameDir, targetDir) {
  const natives = lib.natives;
  if (!natives || !natives.windows) return [];
  const classifier = natives.windows.replace('${arch}', process.arch.includes('x64') ? '64' : '32');
  const name = `${lib.name}:${classifier}`;
  const rel = libraryPath(gameDir, { name, downloads: lib.downloads });
  if (!rel || !fs.existsSync(rel.abs)) return [];
  const written = [];
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const zip = new AdmZip(rel.abs);
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      if (entry.entryName.startsWith('META-INF')) continue;
      const out = path.join(targetDir, path.basename(entry.entryName));
      fs.writeFileSync(out, entry.getData());
      written.push(out);
    }
  } catch (err) {
    console.warn('解压 natives 失败', lib.name, err.message);
  }
  return written;
}

function buildLaunch(gameDir, versionId, options = {}) {
  const { info, json, dir } = resolveVersion(gameDir, versionId);
  const settings = options.settings || {};
  const account = options.account || { name: 'Steve', uuid: '' };
  const features = { is_demo_user: false, has_custom_resolution: Boolean(settings.window), has_quick_plays_support: false };
  const classpathEntries = [];
  const classpathNames = new Set();
  const missing = [];
  const nativesDir = path.join(dir, `${versionId}-natives`);

  const pushClasspath = (abs) => {
    if (!abs || !fs.existsSync(abs)) return false;
    // Forge/NeoForge 的 UnionFileSystem 按文件名建索引，classpath 内同名 jar 会直接崩溃
    const key = path.basename(abs).toLowerCase();
    if (classpathNames.has(key)) return true;
    classpathNames.add(key);
    classpathEntries.push(abs);
    return true;
  };

  for (const lib of json.libraries || []) {
    if (!ruleAllowed(lib.rules, features)) continue;
    if (lib.natives) {
      if (!options.skipNatives) extractNatives(lib, gameDir, nativesDir);
      continue;
    }
    const rel = libraryPath(gameDir, lib);
    if (!rel) continue;
    if (!fs.existsSync(rel.abs)) {
      missing.push(rel.rel);
      continue;
    }
    pushClasspath(rel.abs);
  }

  // 加载器安装器产出的客户端 jar 可能叫 neoforge-xxx-client.jar / forge-xxx-client.jar
  const jarGuess = path.join(dir, `${versionId}.jar`);
  const clientCandidates = [];
  if (fs.existsSync(jarGuess)) clientCandidates.push(jarGuess);
  try {
    const jars = fs
      .readdirSync(dir)
      .filter((name) => /\.jar$/i.test(name))
      .map((name) => path.join(dir, name))
      .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
    for (const jar of jars) if (!clientCandidates.includes(jar)) clientCandidates.push(jar);
  } catch (_) {
    /* ignore */
  }
  if (info.inheritsFrom) {
    const inherited = path.join(gameDir, 'versions', info.inheritsFrom, `${info.inheritsFrom}.jar`);
    if (!clientCandidates.includes(inherited)) clientCandidates.push(inherited);
  }
  const clientJar = clientCandidates.find((jar) => fs.existsSync(jar)) || '';
  if (clientJar) pushClasspath(clientJar);
  else missing.push(`${versionId}.jar`);

  const assetIndex = (json.assetIndex && json.assetIndex.id) || json.assets || 'legacy';
  // 整合包实例使用版本隔离：模组/存档/配置都放在版本目录里，避免污染其他版本
  const gameRoot = gameContent.isIsolated(gameDir, versionId) ? dir : gameDir;
  const javaRequired = info.javaRequired || (json.javaVersion && json.javaVersion.majorVersion) || 21;
  // MC 的 --width/--height 是屏幕坐标，按显示缩放换算后才是玩家看到的实际窗口大小
  const windowScale = Number(settings.windowScale) > 1 ? Number(settings.windowScale) : 1;
  const wantWidth = Math.round(((settings.window && settings.window.width) || 1280) * windowScale);
  const wantHeight = Math.round(((settings.window && settings.window.height) || 800) * windowScale);
  const replacements = {
    auth_player_name: account.name,
    version_name: versionId,
    game_directory: gameRoot,
    assets_root: path.join(gameDir, 'assets'),
    game_assets: path.join(gameDir, 'assets', 'virtual', 'legacy'),
    assets_index_name: assetIndex,
    auth_uuid: account.uuid || offlineUuid(account.name),
    auth_access_token: account.accessToken || '0',
    auth_session: account.accessToken ? `token:${account.accessToken}:${account.uuid || offlineUuid(account.name)}` : '-',
    auth_xuid: account.xuid || '',
    clientid: '',
    user_type: account.type === 'msa' ? 'msa' : 'legacy',
    version_type: json.type || 'release',
    user_properties: '{}',
    natives_directory: nativesDir,
    launcher_name: 'SSCL',
    launcher_version: require('./appinfo').VERSION,
    classpath: classpathEntries.join(';'),
    classpath_separator: ';',
    library_directory: path.join(gameDir, 'libraries'),
    resolution_width: String(wantWidth),
    resolution_height: String(wantHeight),
    primary_jar: clientJar,
  };

  const substitute = (arg) => String(arg).replace(/\$\{([^}]+)\}/g, (raw, key) =>
    Object.prototype.hasOwnProperty.call(replacements, key) ? String(replacements[key]) : raw);

  let gameArgs = [];
  let jvmArgs = [];
  if (json.arguments && Array.isArray(json.arguments.game)) {
    const rawGame = json.arguments.game || [];
    for (const arg of rawGame) {
      if (typeof arg === 'string') gameArgs.push(substitute(arg));
      else if (arg && ruleAllowed(arg.rules, features)) {
        const values = Array.isArray(arg.value) ? arg.value : [arg.value];
        values.forEach((v) => v != null && gameArgs.push(substitute(v)));
      }
    }
    const rawJvm = json.arguments.jvm || [];
    for (const arg of rawJvm) {
      if (typeof arg === 'string') jvmArgs.push(substitute(arg));
      else if (arg && ruleAllowed(arg.rules, features)) {
        const values = Array.isArray(arg.value) ? arg.value : [arg.value];
        values.forEach((v) => v != null && jvmArgs.push(substitute(v)));
      }
    }
  }
  if (!gameArgs.length && json.minecraftArguments) {
    gameArgs = json.minecraftArguments.split(' ').map(substitute);
    jvmArgs = [`-Djava.library.path=${nativesDir}`, '-cp', replacements.classpath];
  }
  if (!jvmArgs.some((a) => a === '-cp' || a === '-classpath')) {
    jvmArgs.push('-Djava.library.path=' + nativesDir);
    jvmArgs.push('-cp', replacements.classpath);
  }
  // 一次点击进世界：1.20+ 支持 --quickPlaySingleplayer，直接进上次玩的存档。
  // 玩家在「额外游戏参数」里手写过 --quickPlaySingleplayer 就以玩家为准，不再追加第二份
  const hasQuickPlayArg = [...gameArgs, ...splitArgs(settings.gameArgs)].some((arg) => /^--quickPlay/i.test(String(arg)));
  if (options.quickPlay && !hasQuickPlayArg) {
    gameArgs.push('--quickPlaySingleplayer', String(options.quickPlay));
  }

  const memorySource = settings.memoryAuto ? memoryHint.recommend() : settings.memory;
  const memoryInfo = normalizeMemory(memorySource);
  if (settings.memoryAuto) {
    const total = (os.totalmem() / 1024 / 1024 / 1024).toFixed(1);
    memoryInfo.notes.unshift(`已启用自动内存分配：${memoryInfo.min}–${memoryInfo.max} MB（物理内存 ${total} GB）`);
  }
  const memory = { min: memoryInfo.min, max: memoryInfo.max };
  const extraJvm = splitArgs(settings.jvmArgs);
  const memoryArgs = [`-Xms${memory.min}M`, `-Xmx${memory.max}M`];
  // 版本 JSON 里通常已经带了 launcher 标识，这里只补缺失的部分，避免重复参数
  if (!jvmArgs.some((a) => String(a).startsWith('-Dminecraft.launcher.brand'))) {
    memoryArgs.push('-Dminecraft.launcher.brand=SSCL');
  }
  if (!jvmArgs.some((a) => String(a).startsWith('-Dminecraft.launcher.version'))) {
    memoryArgs.push(`-Dminecraft.launcher.version=${appinfo.VERSION}`);
  }
  const fullArgs = [...memoryArgs, ...jvmArgs, ...extraJvm, json.mainClass || info.mainClass, ...gameArgs];
  const extraGame = splitArgs(settings.gameArgs);
  fullArgs.push(...extraGame);

  // 这个版本实际会加载的模组目录与数量（用于界面"正在加载 3 个模组"这类进度）
  const modsDir = path.join(gameRoot, 'mods');
  let modCount = 0;
  try {
    modCount = fs.readdirSync(modsDir).filter((name) => /\.jar$/i.test(name)).length;
  } catch (_) {
    /* 没有 mods 目录就是 0 个 */
  }

  return {
    info,
    json,
    dir,
    args: fullArgs,
    missing,
    clientJar,
    nativesDir,
    gameRoot,
    modsDir,
    modCount,
    isolated: gameRoot !== gameDir,
    javaRequired,
    classpath: classpathEntries,
    memory,
    memoryNotes: memoryInfo.notes,
    extraJvm,
    extraGame,
  };
}

// 选出满足最低版本要求的 Java：优先用户指定，其次版本刚好够用的（避免误用低版本）
async function pickJava(requiredMajor, preferred) {
  const required = Number(requiredMajor) || 8;
  const list = detectJava();
  const ordered = [];
  if (preferred && fs.existsSync(preferred) && !ordered.includes(preferred)) ordered.push(preferred);
  for (const item of list) if (!ordered.includes(item)) ordered.push(item);
  const evaluated = [];
  for (const candidate of ordered) {
    const major = await javaMajorVersion(candidate);
    if (!major) continue;
    evaluated.push({ path: candidate, major });
  }
  // 同主版本时优先真正的 JDK 目录，而不是 PATH 里的 javapath 软链
  const rank = (candidate) => {
    if (preferred && path.resolve(preferred) === path.resolve(candidate)) return 0;
    if (/javapath/i.test(candidate)) return 2;
    return 1;
  };
  const suitable = evaluated
    .filter((item) => item.major >= required)
    .sort((a, b) => a.major - b.major || rank(a.path) - rank(b.path));
  const best = suitable[0] || null;
  const fallback = evaluated.slice().sort((a, b) => b.major - a.major)[0] || null;
  return { java: best, fallback, required };
}

async function launch(gameDir, versionId, { settings, account, onLog, onExit, onStage, javaPath, quickPlay, detached = false, strictMissing = false }) {
  const built = buildLaunch(gameDir, versionId, { settings, account, quickPlay });
  // CLI 等脚本场景：缺依赖不要警告后硬启（JVM 只会抛 ClassNotFound 且退出码难读），直接拒绝并说明缺什么
  if (strictMissing && built.missing.length) {
    const sample = built.missing.slice(0, 8).join(', ');
    throw new Error(
      `缺少 ${built.missing.length} 个依赖文件，无法启动：${sample}${built.missing.length > 8 ? ' …' : ''}。` +
        `可运行 node cli.js repair ${versionId} 补全；若目录不对请检查 --game-dir`,
    );
  }
  const stage = (id, text, detail) => onStage && onStage({ stage: id, text, detail: detail || '' });
  const required = built.javaRequired;
  const preferred = javaPath || (settings && settings.javaPath) || '';
  stage('check', '正在检查版本文件与 Java 环境', built.missing.length ? `缺 ${built.missing.length} 个依赖文件` : '依赖文件完整');
  const picked = await pickJava(required, preferred);
  if (!picked.java) {
    const found = picked.fallback ? `（检测到 Java ${picked.fallback.major}：${picked.fallback.path}）` : '';
    throw new Error(`没有可用的 Java ${required} 运行环境${found}，请到设置里指定对应版本的 java.exe`);
  }
  const java = picked.java.path;
  stage('java', `Java ${picked.java.major} 已就绪`, java);
  stage('mods', `正在加载 ${built.modCount} 个模组`, `${built.modsDir} · 内存 ${built.memory.min}–${built.memory.max} MB`);
  if (onLog) {
    onLog({ stream: 'launcher', line: `[SSCL] 目标 Java 版本: ${required}，实际使用: Java ${picked.java.major} (${java})` });
    if (preferred && path.resolve(preferred) !== path.resolve(java)) {
      onLog({ stream: 'launcher', line: `[SSCL] 设置里的 Java 不满足要求，已自动切换` });
    }
  }
  if (built.missing.length && onLog) {
    onLog({ stream: 'launcher', line: `[SSCL] 缺少 ${built.missing.length} 个依赖文件，启动可能失败（可在版本详情里一键补全）` });
    onLog({ stream: 'launcher', line: `[SSCL] 缺失清单: ${built.missing.slice(0, 10).join(', ')}${built.missing.length > 10 ? ' …' : ''}` });
  }
  if (onLog && built.memoryNotes && built.memoryNotes.length) {
    built.memoryNotes.forEach((note) => onLog({ stream: 'launcher', line: `[SSCL] ${note}` }));
  }
  // 工作目录用真正生效的游戏目录：非隔离版本 = .minecraft，隔离实例 = versions/<id>
  // 这样游戏自己的 logs/latest.log、crash-reports 才会落在玩家预期的位置
  const cwd = built.gameRoot;
  if (onLog) onLog({ stream: 'launcher', line: `[SSCL] 工作目录: ${cwd}` });
  stage('spawn', '正在启动游戏进程', `${path.basename(java)} · 内存 ${built.memory.max} MB`);
  // detached：给游戏自己的进程组 + 隐藏 java 控制台窗口 + 不接管道（CLI 默认用法：启动后立刻返回，关掉终端游戏也不退出）。
  // --wait / GUI 仍用管道接 stdout/stderr，实时显示日志。
  const child = spawn(java, built.args, {
    cwd,
    windowsHide: detached,
    detached,
    stdio: detached ? 'ignore' : ['ignore', 'pipe', 'pipe'],
  });
  // 脱离模式必须 unref，否则 Node 事件循环会被子进程句柄挂住，CLI 启动完不会退出
  if (detached) child.unref();
  running.set(versionId, { child, pid: child.pid, startedAt: Date.now(), gameDir: cwd, logFile: '' });
  const stdoutLines = createLineReader((line) => onLog && onLog({ stream: 'stdout', line }));
  const stderrLines = createLineReader((line) => onLog && onLog({ stream: 'stderr', line }));
  if (child.stdout) child.stdout.on('data', (chunk) => stdoutLines.push(chunk));
  if (child.stderr) child.stderr.on('data', (chunk) => stderrLines.push(chunk));
  child.on('exit', (code, signal) => {
    stdoutLines.flush();
    stderrLines.flush();
    running.delete(versionId);
    const normalized = normalizeExitCode(code, signal);
    if (onLog) {
      onLog({
        stream: 'launcher',
        line: `[SSCL] 游戏进程退出：退出码 ${normalized}${code !== normalized ? `（原始 ${code}）` : ''}${signal ? ` / 信号 ${signal}` : ''}`,
      });
    }
    if (onExit) onExit(normalized, { raw: code, signal });
  });
  child.on('error', (err) => {
    running.delete(versionId);
    if (onLog) onLog({ stream: 'error', line: `[SSCL] 启动失败: ${err.message}` });
  });
  return {
    pid: child.pid,
    java,
    args: built.args,
    missing: built.missing,
    gameRoot: cwd,
    modsDir: built.modsDir,
    modCount: built.modCount,
    memory: built.memory,
    isolated: built.isolated,
    javaRequired: required,
    quickPlay: quickPlay || '',
    detached,
  };
}

// 进程是否还活着：强退/被任务管理器结束后立刻能发现，界面不会一直显示"运行中"
function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function status() {
  const list = [];
  for (const [id, entry] of running) {
    if (!isAlive(entry.pid)) {
      running.delete(id);
      continue;
    }
    list.push({ id, pid: entry.pid, startedAt: entry.startedAt });
  }
  return list;
}

/* --------------------------- 外部已在跑的游戏进程 --------------------------- */

// 强退启动器 / 上次没关干净时，游戏可能还在后台跑：这时再点启动就是双开，
// 存档目录还会被 session.lock 占着。这里直接问系统要 java 进程的命令行，
// 找出命令行里带 Minecraft 主类、且 --gameDir 落在我们游戏目录里的进程。
let externalCache = { at: 0, key: '', list: [] };
const EXTERNAL_TTL = 4000;

function parseArg(commandLine, name) {
  const match = commandLine.match(new RegExp(`--${name}\\s+(?:"([^"]+)"|(\\S+))`));
  return match ? match[1] || match[2] || '' : '';
}

// PowerShell 的 ConvertTo-Json 把日期序列化成 /Date(1797832890029)/
function parseCimDate(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  const match = String(value).match(/\/Date\((\d+)\)\//);
  if (match) return Number(match[1]);
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

function listGameProcesses(gameDir) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !gameDir) return resolve([]);
    const key = path.resolve(gameDir).toLowerCase();
    if (externalCache.key === key && Date.now() - externalCache.at < EXTERNAL_TTL) {
      // 缓存里可能包含刚被 kill / 自己退出的进程：先按 PID 存活过滤，kill 后 status / logs --follow 能立刻感知
      const cached = externalCache.list || [];
      const alive = cached.filter((item) => isAlive(Number(item.pid)));
      if (alive.length !== cached.length) externalCache = { ...externalCache, list: alive };
      return resolve(alive);
    }
    // 命令行里不要出现双引号：execFile 会二次转义，PowerShell 收到 \" 会直接语法报错
    const script =
      "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;" +
      "$ErrorActionPreference='SilentlyContinue';" +
      "$list = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'java.exe' -or $_.Name -eq 'javaw.exe' };" +
      "$titles=@{}; Get-Process -Name java,javaw -ErrorAction SilentlyContinue | ForEach-Object { $titles[[int]$_.Id] = [string]$_.MainWindowTitle };" +
      "@($list) | Select-Object ProcessId,CommandLine,CreationDate,@{Name='WindowTitle';Expression={ $titles[[int]$_.ProcessId] }} | ConvertTo-Json -Compress";
    // 用 -EncodedCommand 传脚本：避免参数里的引号/花括号被 Windows 命令行二次转义
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) return resolve(externalCache.list || []);
        let raw = [];
        try {
          const parsed = JSON.parse(String(stdout || '[]').trim() || '[]');
          raw = Array.isArray(parsed) ? parsed : [parsed];
        } catch (_) {
          return resolve(externalCache.list || []);
        }
        const root = path.resolve(gameDir).toLowerCase();
        const list = [];
        for (const item of raw) {
          const cmd = String(item.CommandLine || '');
          if (!cmd) continue;
          // 原版 / Forge / NeoForge / Fabric 的主类都在这个范围内
          if (!/net\.minecraft\.client\.main\.Main|BootstrapLauncher|net\.minecraft\.launchwrapper/.test(cmd)) continue;
          const dir = parseArg(cmd, 'gameDir');
          if (!dir) continue;
          const abs = path.resolve(dir).toLowerCase();
          // 隔离实例的 gameDir 是 versions/<id>，也算在当前游戏目录里
          if (abs !== root && !abs.startsWith(root + path.sep)) continue;
          list.push({
            pid: item.ProcessId,
            versionId: parseArg(cmd, 'version'),
            gameDir: dir,
            startedAt: parseCimDate(item.CreationDate),
            isolated: abs !== root,
            save: parseArg(cmd, 'quickPlaySingleplayer'),
            windowTitle: String(item.WindowTitle || ''),
            // 是否由 SSCL（GUI 或 CLI）启动：buildLaunch 会加 -Dminecraft.launcher.brand=SSCL
            sscl: /-Dminecraft\.launcher\.brand=SSCL(?:\s|$)/.test(cmd),
          });
        }
        externalCache = { at: Date.now(), key, list };
        resolve(list);
      },
    );
  });
}

// 同步拿上一次扫描结果（首页首屏用，避免为了查进程把界面卡住），同时后台刷新
function cachedGameProcesses(gameDir) {
  if (!gameDir) return [];
  const key = path.resolve(gameDir).toLowerCase();
  if (externalCache.key === key && Date.now() - externalCache.at < EXTERNAL_TTL) return externalCache.list;
  listGameProcesses(gameDir);
  return externalCache.key === key ? externalCache.list : [];
}

// 结束外部进程：连带子进程一起结束，和"停止游戏"一致
function killProcess(pid) {
  if (!pid) return false;
  try {
    require('child_process').execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    externalCache = { at: 0, key: '', list: [] };
    return true;
  } catch (_) {
    return false;
  }
}

function stop(versionId) {
  const entry = running.get(versionId);
  if (!entry) return false;
  const child = entry.child || entry;
  if (process.platform === 'win32' && entry.pid) {
    // Java 是子进程，直接 kill 只会结束一层，用 taskkill /T 结束整棵进程树
    try {
      require('child_process').execFileSync('taskkill', ['/PID', String(entry.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch (_) {
      /* 进程可能已经退出 */
    }
  } else {
    try {
      child.kill();
    } catch (_) {
      /* ignore */
    }
  }
  running.delete(versionId);
  // PID 树之外再按命令行扫一遍：javaw 子进程/被重新拉起的进程不一定挂在原 PID 下
  try {
    if (entry.gameDir) killSweepSync(entry.gameDir, versionId);
  } catch (_) {
    /* ignore */
  }
  return true;
}

function runningIds() {
  return status().map((item) => item.id);
}

// 启动器退出时把所有游戏进程树一起收掉：不然关掉窗口后 java 会留在后台占内存
function stopAll(gameDir) {
  const ids = Array.from(running.keys());
  const results = ids.map((id) => {
    try {
      return { id, stopped: stop(id) };
    } catch (_) {
      return { id, stopped: false };
    }
  });
  // 再兜一次底：所有落在游戏目录下的 java 进程一起清掉（含子进程/残留）
  if (gameDir) {
    try {
      killSweepSync(gameDir);
    } catch (_) {
      /* ignore */
    }
  }
  return results;
}

/* ---------------------- 按命令行/游戏目录兜底结束进程 ---------------------- */
// 只 kill PID 覆盖不到这些情况：javaw 子进程、父进程已退出的残留、启动器被强杀后留下的进程。
// 这里直接按 "--gameDir 落在当前游戏目录下" 扫，必要时再按 --version 精确到某个实例。

function buildSweepScript(rootDir, versionId) {
  const root = path.resolve(rootDir).toLowerCase().replace(/'/g, "''");
  const ver = String(versionId || '').replace(/'/g, "''");
  return (
    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;" +
    "$ErrorActionPreference='SilentlyContinue';" +
    `$root='${root}';$ver='${ver}';$killed=0;` +
    "$list = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'java.exe' -or $_.Name -eq 'javaw.exe' };" +
    'foreach ($p in $list) {' +
    '  $cmd = [string]$p.CommandLine;' +
    "  if ($cmd -notmatch 'net.minecraft.client.main.Main|BootstrapLauncher|launchwrapper') { continue }" +
    "  $m = [regex]::Match($cmd, '--gameDir\\s+(?:\"([^\"]+)\"|(\\S+))');" +
    '  if (-not $m.Success) { continue }' +
    '  $dir = $m.Groups[1].Value; if (-not $dir) { $dir = $m.Groups[2].Value }' +
    "  $dir = $dir.TrimEnd('\\\\').ToLower();" +
    `  if (-not ($dir -eq $root -or $dir.StartsWith($root + '\\'))) { continue }` +
    "  if ($ver -ne '') { $vm = [regex]::Match($cmd, '--version\\s+(?:\"([^\"]+)\"|(\\S+))'); $v = $vm.Groups[1].Value; if (-not $v) { $v = $vm.Groups[2].Value }; if ($v -ne $ver) { continue } }" +
    '  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $killed++' +
    '}' +
    '$killed'
  );
}

function killSweepSync(rootDir, versionId) {
  if (process.platform !== 'win32' || !rootDir) return 0;
  try {
    const encoded = Buffer.from(buildSweepScript(rootDir, versionId), 'utf16le').toString('base64');
    const out = require('child_process').execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 20000, encoding: 'utf8' },
    );
    externalCache = { at: 0, key: '', list: [] };
    const dead = Number(String(out || '').trim().split(/\s+/).pop());
    return Number.isFinite(dead) ? dead : 0;
  } catch (_) {
    return 0;
  }
}

// 只清理"父进程已经没了"的残留：覆盖启动器被强杀/崩溃后留下的 java
function killOrphansSync(rootDir) {
  if (process.platform !== 'win32' || !rootDir) return 0;
  const root = path.resolve(rootDir).toLowerCase().replace(/'/g, "''");
  const script =
    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;" +
    "$ErrorActionPreference='SilentlyContinue';" +
    `$root='${root}';$killed=0;` +
    "$list = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'java.exe' -or $_.Name -eq 'javaw.exe' };" +
    'foreach ($p in $list) {' +
    '  $cmd = [string]$p.CommandLine;' +
    "  if ($cmd -notmatch 'net.minecraft.client.main.Main|BootstrapLauncher|launchwrapper') { continue }" +
    "  $m = [regex]::Match($cmd, '--gameDir\\s+(?:\"([^\"]+)\"|(\\S+))');" +
    '  if (-not $m.Success) { continue }' +
    '  $dir = $m.Groups[1].Value; if (-not $dir) { $dir = $m.Groups[2].Value }' +
    "  $dir = $dir.TrimEnd('\\\\').ToLower();" +
    `  if (-not ($dir -eq $root -or $dir.StartsWith($root + '\\'))) { continue }` +
    '  $parent = Get-Process -Id $p.ParentProcessId -ErrorAction SilentlyContinue;' +
    '  if ($parent) { continue }' +
    '  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $killed++' +
    '}' +
    '$killed';
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const out = require('child_process').execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 20000, encoding: 'utf8' },
    );
    externalCache = { at: 0, key: '', list: [] };
    const dead = Number(String(out || '').trim().split(/\s+/).pop());
    return Number.isFinite(dead) ? dead : 0;
  } catch (_) {
    return 0;
  }
}

module.exports = {
  launch,
  buildLaunch,
  stop,
  stopAll,
  killSweepSync,
  killOrphansSync,
  status,
  runningIds,
  listGameProcesses,
  cachedGameProcesses,
  killProcess,
  isAlive,
  detectJava,
  javaMajorVersion,
  offlineUuid,
  pickJava,
  splitArgs,
  normalizeMemory,
  normalizeExitCode,
  createLineReader,
};
