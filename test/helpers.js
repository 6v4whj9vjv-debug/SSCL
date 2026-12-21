'use strict';

// 测试用临时目录与假版本（纯 Node，不启动 Electron）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'cli.js');

function makeTempDir(prefix = 'sscl-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (_) {
    /* Windows 上刚退出的文件偶尔还被占用，清理失败不影响测试结论 */
  }
}

// 与 app/core/versions.js 的 requiredJavaFor 保持一致（1.20.5+ → 21，1.18+ → 17，1.17 → 16，其余 8）
function requiredJavaFor(mcVersion) {
  const m = String(mcVersion || '').match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return 8;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3] || 0);
  if (major > 1 || (major === 1 && (minor > 20 || (minor === 20 && patch >= 5)))) return 21;
  if (major === 1 && minor >= 18) return 17;
  if (major === 1 && minor >= 17) return 16;
  return 8;
}

// 同步睡眠（测试里等待后台进程写文件用）
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// 在 gameDir 下放一个最小可解析版本：versions/<id>/<id>.json + <id>.jar
function writeFakeVersion(gameDir, { id = '1.21.1', mcVersion = '1.21.1', mainClass = 'net.minecraft.client.main.Main', json: extra = {} } = {}) {
  const dir = path.join(gameDir, 'versions', id);
  fs.mkdirSync(dir, { recursive: true });
  const json = {
    id: mcVersion,
    type: 'release',
    mainClass,
    ssclGameDir: 'root',
    assetIndex: { id: 'test' },
    assets: 'test',
    javaVersion: { majorVersion: requiredJavaFor(mcVersion) },
    arguments: {
      game: [
        '--version',
        '${version_name}',
        '--gameDir',
        '${game_directory}',
        {
          rules: [{ action: 'allow', features: { has_custom_resolution: true } }],
          value: ['--width', '${resolution_width}', '--height', '${resolution_height}'],
        },
      ],
      jvm: [],
    },
    libraries: [],
    ...extra,
  };
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(json, null, 2));
  fs.writeFileSync(path.join(dir, `${id}.jar`), 'fake-jar');
  return dir;
}

function writeSave(gameDir, name, mtimeMs) {
  const dir = path.join(gameDir, 'saves', name);
  fs.mkdirSync(dir, { recursive: true });
  const level = path.join(dir, 'level.dat');
  fs.writeFileSync(level, 'fake-level');
  if (mtimeMs) fs.utimesSync(level, new Date(mtimeMs), new Date(mtimeMs));
  return dir;
}

// 运行 CLI，返回 { status, stdout, stderr, elapsedMs }
function runCli(args, { dataDir, cwd = ROOT, timeout = 60000, env = {} } = {}) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
    env: {
      ...process.env,
      ...(dataDir ? { SSCL_DATA_DIR: dataDir } : {}),
      ...env,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error || null,
    elapsedMs: Date.now() - started,
  };
}

// 找一个带 javac 的 JDK 21：端到端启动测试需要真 Java 来跑一个睡眠类
function findJdk21() {
  const roots = [
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Microsoft',
    'C:\\Program Files\\Zulu',
    'C:\\Program Files\\Amazon Corretto',
    process.env.JAVA_HOME || '',
  ].filter(Boolean);
  const candidates = [];
  for (const root of roots) {
    try {
      for (const dir of fs.readdirSync(root)) {
        candidates.push(path.join(root, dir, 'bin'));
      }
    } catch (_) {
      /* ignore */
    }
  }
  for (const bin of candidates) {
    const java = path.join(bin, 'java.exe');
    const javac = path.join(bin, 'javac.exe');
    if (!fs.existsSync(java) || !fs.existsSync(javac)) continue;
    try {
      const out = execFileSync(javac, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const match = `${out}`.match(/javac (\d+)/);
      if (match && Number(match[1]) >= 21) return { java, javac };
    } catch (_) {
      /* ignore */
    }
  }
  return null;
}

const SLEEPY_SOURCE = [
  'package net.minecraft.client.main;',
  'public class Main {',
  '  public static void main(String[] args) throws Exception {',
  '    String marker = System.getProperty("sscl.marker", "");',
  '    if (!marker.isEmpty()) {',
  '      java.nio.file.Files.writeString(java.nio.file.Path.of(marker), String.join("\\n", args));',
  '    }',
  '    Thread.sleep(Long.parseLong(System.getProperty("sscl.sleep", "4000")));',
  '  }',
  '}',
].join('\n');

// 编译 net.minecraft.client.main.Main.class（放在 versions/<id>/<id>.jar 里）并返回版本目录。
// 主类必须带 net.minecraft.client.main.Main，launcher.listGameProcesses 才会把它识别成 Minecraft 游戏进程。
function writeSleepyVersion(gameDir, jdk, { id = 'sleepy', sleepMs = 4000 } = {}) {
  const work = makeTempDir('sscl-java-');
  const srcDir = path.join(work, 'src', 'net', 'minecraft', 'client', 'main');
  const src = path.join(srcDir, 'Main.java');
  const classes = path.join(work, 'classes');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(classes, { recursive: true });
  fs.writeFileSync(src, SLEEPY_SOURCE, 'utf8');
  try {
    execFileSync(jdk.javac, ['-encoding', 'UTF-8', '-d', classes, src], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const dir = writeFakeVersion(gameDir, {
      id,
      mcVersion: '1.21.1',
      mainClass: 'net.minecraft.client.main.Main',
      json: {
        arguments: {
          game: [
            '--version',
            '${version_name}',
            '--gameDir',
            '${game_directory}',
            {
              rules: [{ action: 'allow', features: { has_custom_resolution: true } }],
              value: ['--width', '${resolution_width}', '--height', '${resolution_height}'],
            },
          ],
          jvm: [
            '-Dsscl.marker=${game_directory}/marker.txt',
            `-Dsscl.sleep=${Number(sleepMs) || 4000}`,
          ],
        },
      },
    });
    const AdmZip = require('adm-zip');
    const zip = new AdmZip();
    zip.addLocalFile(path.join(classes, 'net', 'minecraft', 'client', 'main', 'Main.class'), 'net/minecraft/client/main', 'Main.class');
    zip.writeZip(path.join(dir, `${id}.jar`));
    return dir;
  } finally {
    rmrf(work);
  }
}

module.exports = {
  sleepSync,
  ROOT,
  CLI,
  makeTempDir,
  rmrf,
  writeFakeVersion,
  writeSave,
  runCli,
  findJdk21,
  writeSleepyVersion,
};
