'use strict';

/**
 * CLI 启动记录与互斥判断（纯 Node，不依赖 Electron）
 *
 * CLI 默认后台启动后自身马上退出，所以「谁是我启动的、什么时候启动的、进的哪个存档」
 * 需要落一份小账本到数据目录（cli-runs.json）；status / kill / logs / 下一次 launch
 * 再结合系统里的 java 进程命令行（launcher.listGameProcesses）使用。
 */

const fs = require('fs');
const path = require('path');
const paths = require('./paths');

function runsFile() {
  return paths.dataPath('cli-runs.json');
}

function normPath(p) {
  try {
    return path.resolve(String(p || '')).toLowerCase();
  } catch (_) {
    return String(p || '').toLowerCase();
  }
}

function readRuns() {
  try {
    const parsed = JSON.parse(fs.readFileSync(runsFile(), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && Number(item.pid) > 0);
  } catch (_) {
    return [];
  }
}

function writeRuns(list) {
  try {
    fs.mkdirSync(path.dirname(runsFile()), { recursive: true });
    fs.writeFileSync(runsFile(), JSON.stringify(list, null, 2), 'utf8');
  } catch (_) {
    /* 账本写不进去不影响启动 */
  }
}

function defaultIsAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function registerRun(entry) {
  const pid = Number(entry && entry.pid);
  if (!pid) return;
  const list = readRuns().filter((item) => Number(item.pid) !== pid);
  list.push({ ...entry, pid });
  writeRuns(list.slice(-30));
}

function unregisterRun(pid) {
  const id = Number(pid);
  const list = readRuns();
  const next = list.filter((item) => Number(item.pid) !== id);
  if (next.length !== list.length) writeRuns(next);
}

// 清掉已经退出的旧进程记录（PID 可能被系统复用，所以只保留仍存活的，status 还会再跟命令行核对）
function pruneRuns(isAliveFn = defaultIsAlive) {
  const list = readRuns();
  const alive = typeof isAliveFn === 'function' ? isAliveFn : defaultIsAlive;
  const next = list.filter((item) => {
    try {
      return Boolean(alive(Number(item.pid)));
    } catch (_) {
      return false;
    }
  });
  if (next.length !== list.length) writeRuns(next);
  return next;
}

/**
 * 找出与本次启动冲突的已运行游戏：
 *   - 同实例：同一版本、同一个实际工作目录（隔离实例为 versions/<id>，共用为游戏根目录）
 *   - 同存档：同一工作目录下 quickPlay 目标存档相同（world 会被 session.lock 锁住）
 * processes 来自 launcher.listGameProcesses，每项至少有 pid / versionId / gameDir / save。
 */
function findConflicts(processes, { versionId, launchRoot, save }) {
  const root = normPath(launchRoot);
  const wantVersion = String(versionId || '').toLowerCase();
  const wantSave = String(save || '');
  const conflicts = [];
  for (const proc of processes || []) {
    if (!proc || !proc.pid) continue;
    if (normPath(proc.gameDir) !== root) continue;
    const sameInstance = Boolean(wantVersion) && String(proc.versionId || '').toLowerCase() === wantVersion;
    const sameSave = Boolean(wantSave) && Boolean(proc.save) && String(proc.save) === wantSave;
    if (!sameInstance && !sameSave) continue;
    const reasons = [];
    if (sameInstance) reasons.push('同实例');
    if (sameSave) reasons.push('同存档');
    conflicts.push({ ...proc, reasons });
  }
  return conflicts;
}

function runMatchesGameDir(run, gameDir) {
  return normPath(run && run.gameDir) === normPath(gameDir);
}

module.exports = {
  runsFile,
  normPath,
  readRuns,
  writeRuns,
  registerRun,
  unregisterRun,
  pruneRuns,
  findConflicts,
  runMatchesGameDir,
};
