'use strict';

// 从 CHANGELOG.md 里取出指定版本的段落，用于生成 Release 说明
// 用法：node scripts/changelog-section.js 0.1.2 > notes.md
const fs = require('fs');
const path = require('path');

const version = String(process.argv[2] || '').replace(/^v/i, '');
const file = path.join(__dirname, '..', 'CHANGELOG.md');
const text = fs.readFileSync(file, 'utf8');
const lines = text.split(/\r?\n/);

const start = lines.findIndex((line) => new RegExp(`^##\\s*\\[?v?${version.replace(/\./g, '\\.')}\\]?`, 'i').test(line));
if (start < 0) {
  console.error(`CHANGELOG.md 里没有找到版本 ${version} 的段落`);
  process.exit(1);
}
let end = lines.length;
for (let i = start + 1; i < lines.length; i += 1) {
  if (/^##\s/.test(lines[i])) {
    end = i;
    break;
  }
}
process.stdout.write(`${lines.slice(start, end).join('\n').trim()}\n`);
