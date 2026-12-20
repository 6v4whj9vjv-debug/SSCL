'use strict';

/*
 * 打包收尾：清掉旧版本产物 + 把桌面快捷方式指到最新绿色版
 *   - 只保留当前 package.json 里的版本，dist 里不留历史安装包/绿色版
 *   - 桌面快捷方式固定叫「SSCL」，指向 dist\SSCL-<版本>-portable.exe
 *   - 旧名字（SSCL 启动器 0.1 测试版 之类）的快捷方式顺手删掉
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const pkg = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const VERSION = pkg.version;
const SHORTCUT_NAME = 'SSCL';

function log(...args) {
  console.log('[release]', ...args);
}

// 删掉 dist 里其它版本的安装包 / 绿色版 / blockmap
function cleanOldArtifacts() {
  if (!fs.existsSync(DIST)) return [];
  const pattern = /^SSCL-(\d+\.\d+\.\d+)-(setup|portable)(?:\.exe)?(?:\.blockmap)?$/i;
  const removed = [];
  for (const name of fs.readdirSync(DIST)) {
    const match = name.match(pattern);
    if (!match) continue;
    if (match[1] === VERSION) continue;
    try {
      fs.rmSync(path.join(DIST, name), { recursive: true, force: true });
      removed.push(name);
    } catch (err) {
      console.warn('[release] 删除失败', name, err.message);
    }
  }
  return removed;
}

function portablePath() {
  const target = path.join(DIST, `SSCL-${VERSION}-portable.exe`);
  return fs.existsSync(target) ? target : '';
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function runPowerShell(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true,
    encoding: 'utf8',
  });
}

// 重建桌面快捷方式（固定名字 SSCL），并清掉旧名字的 SSCL 快捷方式
// 结果由 PowerShell 写成 JSON 文件再读回来，避免控制台编码把中文路径弄乱
function ensureShortcut() {
  if (process.platform !== 'win32') return { created: false, reason: '非 Windows 平台' };
  const target = portablePath();
  const exe = target || path.join(DIST, 'win-unpacked', 'SSCL.exe');
  if (!fs.existsSync(exe)) return { created: false, reason: `没有可用的可执行文件：${exe}` };

  const resultFile = path.join(process.env.TEMP || ROOT, `sscl-shortcut-${Date.now()}.json`);
  const script = `
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('Desktop')
$target = ${psQuote(exe)}
$dist = ${psQuote(DIST)}
$lnk = Join-Path $desktop '${SHORTCUT_NAME}.lnk'
$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($lnk)
$sc.TargetPath = $target
$sc.WorkingDirectory = $dist
$sc.IconLocation = "$target,0"
$sc.Description = 'SSCL 我的世界启动器 ${VERSION}'
$sc.Save()
$removed = @()
Get-ChildItem -LiteralPath $desktop -Filter '*.lnk' | Where-Object {
  $_.BaseName -like 'SSCL*' -and $_.Name -ne '${SHORTCUT_NAME}.lnk'
} | ForEach-Object {
  $removed += $_.Name
  Remove-Item -LiteralPath $_.FullName -Force
}
@{ lnk = $lnk; target = $target; removed = $removed } | ConvertTo-Json -Compress | Set-Content -LiteralPath ${psQuote(resultFile)} -Encoding UTF8
`;
  runPowerShell(script);
  let parsed = {};
  try {
    parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8').replace(/^\uFEFF/, ''));
    fs.rmSync(resultFile, { force: true });
  } catch (err) {
    return { created: true, target: exe, lnk: '', removed: [], warning: `读取结果失败：${err.message}` };
  }
  return {
    created: true,
    target: parsed.target || exe,
    lnk: parsed.lnk || '',
    removed: Array.isArray(parsed.removed) ? parsed.removed : [],
  };
}

function run() {
  const removed = cleanOldArtifacts();
  if (removed.length) log(`已清理旧版本产物：${removed.join(', ')}`);
  else log('没有需要清理的旧版本产物');
  const result = ensureShortcut();
  if (!result.created) {
    log(`跳过快捷方式：${result.reason}`);
    return result;
  }
  log(`桌面快捷方式 → ${result.lnk}`);
  log(`指向 ${result.target}`);
  if (result.removed.length) log(`已删除旧快捷方式：${result.removed.join(', ')}`);
  return result;
}

if (require.main === module) run();

module.exports = { run, cleanOldArtifacts, ensureShortcut, portablePath };
