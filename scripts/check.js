'use strict';

// 语法检查：对所有 Node/Electron 源码跑 `node --check`
// 渲染层的 ESM 页面用的是浏览器语法，用 --input-type=module 检查
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TARGETS = ['app', 'scripts', 'test', 'cli.js'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-offline', 'build', '.git', 'docs', 'data']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (/\.(c|m)?js$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

const files = [];
for (const target of TARGETS) {
  const abs = path.join(ROOT, target);
  if (!fs.existsSync(abs)) continue;
  if (fs.statSync(abs).isDirectory()) walk(abs, files);
  else files.push(abs);
}

const os = require('os');

let failed = 0;
for (const file of files) {
  const isModule = file.includes(`${path.sep}renderer${path.sep}`);
  let target = file;
  let temp = null;
  if (isModule) {
    // 渲染层是原生 ESM，用 .mjs 副本让 node --check 按模块语法检查
    temp = path.join(os.tmpdir(), `sscl-check-${process.pid}-${path.basename(file, '.js')}.mjs`);
    fs.copyFileSync(file, temp);
    target = temp;
  }
  const result = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
  if (temp) {
    try {
      fs.unlinkSync(temp);
    } catch (_) {
      /* ignore */
    }
  }
  if (result.status !== 0) {
    failed += 1;
    console.error(`✗ ${path.relative(ROOT, file)}`);
    console.error((result.stderr || '').split('\n').slice(0, 6).join('\n'));
  }
}

console.log(`检查 ${files.length} 个文件，${failed} 个失败`);
process.exit(failed ? 1 : 0);
