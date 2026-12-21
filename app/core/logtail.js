'use strict';

/**
 * latest.log 查看与跟踪（纯 Node，供 cli.js logs 使用）
 *   - 默认过滤关键行（ERROR / FATAL / Exception / 加载 / 阶段 / 崩溃等）
 *   - 自定义 --filter 支持正则，--filter all 不过滤
 *   - follow 轮询追加内容，支持 latest.log 被重命名 / 新建后的重新读取
 */

const fs = require('fs');

// 调试时值得看的行：错误/异常/堆栈 + 加载阶段 + 加载器 / 图形库起始信息
const KEY_PATTERN = new RegExp(
  [
    'error', 'fatal', 'exception', 'throwable', 'caused by', 'failed', 'failure',
    'unable to', 'could not', 'cannot', 'crash', 'stage', 'warn', 'mixin',
    'modlauncher', 'launchservice', 'neoforge', 'forge', 'fabric', 'loading',
    'loaded', 'starting', 'stopping', 'stopped', 'preparing', 'sound engine',
    'created:', 'backend library', 'opengl', 'lwjgl', 'missing', 'corrupt',
    '加载失败', '阶段', '崩溃', String.raw`^\s*at\s+[\w$.<>]+\(`,
  ].join('|'),
  'i',
);

function stripAnsi(text) {
  return String(text == null ? '' : text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

function createFilter(spec) {
  const value = spec === undefined || spec === null || spec === '' || spec === true ? 'key' : String(spec);
  if (/^all$/i.test(value)) return { label: 'all', test: () => true };
  if (/^key$/i.test(value)) return { label: 'key', test: (line) => KEY_PATTERN.test(line) };
  let re;
  try {
    re = new RegExp(value, 'i');
  } catch (err) {
    throw new Error(`--filter 不是合法的正则表达式：${err.message}`);
  }
  return { label: value, test: (line) => re.test(line) };
}

// 从文件末尾读最多 maxBytes 字节，返回最后 limit 行（limit<=0 表示不返回内容，只拿 size）
function readTailLines(file, { limit = 80, maxBytes = 512 * 1024 } = {}) {
  let st;
  try {
    st = fs.statSync(file);
  } catch (_) {
    return { exists: false, lines: [], size: 0, truncated: false };
  }
  if (!st.isFile()) return { exists: false, lines: [], size: 0, truncated: false };
  const size = st.size;
  const bytes = Math.max(0, Math.min(size, maxBytes));
  const start = size - bytes;
  let text = '';
  if (bytes > 0) {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      const read = fs.readSync(fd, buf, 0, bytes, start);
      text = buf.subarray(0, read).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  }
  // 从中间截断时丢掉第一行残片
  if (start > 0) {
    const nl = text.indexOf('\n');
    text = nl >= 0 ? text.slice(nl + 1) : '';
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  lines = lines.map((line) => stripAnsi(line).replace(/\r$/, ''));
  lines = limit > 0 ? lines.slice(-limit) : [];
  return { exists: true, lines, size, truncated: start > 0 };
}

/**
 * 增量读取追加到文件末尾的完整行。
 * offset 为 null 表示「等文件出现后从头读」；传数字（例如 tail.size）表示从该偏移继续。
 */
function createLogFollower(file, { offset = null, maxChunk = 512 * 1024 } = {}) {
  let pos = offset === null || offset === undefined ? 0 : Math.max(0, Number(offset) || 0);
  let initialized = offset !== null && offset !== undefined;
  let ident = '';
  let pending = Buffer.alloc(0);
  let lastReadAt = Date.now();
  const emitBuffer = (raw) => stripAnsi(raw.toString('utf8')).replace(/\r$/, '');

  return {
    get offset() {
      return pos;
    },
    get lastReadAt() {
      return lastReadAt;
    },
    poll() {
      let st;
      try {
        st = fs.statSync(file);
      } catch (_) {
        return [];
      }
      if (!st.isFile()) return [];
      const currentIdent = `${st.ino || ''}:${st.birthtimeMs || ''}`;
      if (!initialized) {
        initialized = true;
        pos = 0;
        ident = currentIdent;
        pending = Buffer.alloc(0);
      } else if (!ident) {
        // 从已有 offset 开始跟踪：第一次见到文件时记下身份，之后才能识别 latest.log 被轮转/新建
        ident = currentIdent;
        if (st.size < pos) {
          pos = 0;
          pending = Buffer.alloc(0);
        }
      } else if (currentIdent !== ident) {
        pos = 0;
        pending = Buffer.alloc(0);
        ident = currentIdent;
      } else if (st.size < pos) {
        pos = 0;
        pending = Buffer.alloc(0);
        ident = currentIdent;
      }
      if (st.size === pos) return [];
      const lines = [];
      let remaining = st.size - pos;
      const fd = fs.openSync(file, 'r');
      try {
        while (remaining > 0) {
          const len = Math.min(remaining, maxChunk);
          const buf = Buffer.alloc(len);
          const read = fs.readSync(fd, buf, 0, len, pos);
          if (!read) break;
          pos += read;
          remaining -= read;
          lastReadAt = Date.now();
          pending = pending.length ? Buffer.concat([pending, buf.subarray(0, read)]) : Buffer.from(buf.subarray(0, read));
          let index = pending.indexOf(0x0a);
          while (index >= 0) {
            lines.push(emitBuffer(pending.subarray(0, index)));
            pending = pending.subarray(index + 1);
            index = pending.indexOf(0x0a);
          }
          if (pending.length > 1024 * 1024) {
            lines.push(stripAnsi(pending.toString('utf8')));
            pending = Buffer.alloc(0);
          }
        }
      } finally {
        fs.closeSync(fd);
      }
      return lines;
    },
    flush() {
      if (!pending.length) return [];
      const line = emitBuffer(pending);
      pending = Buffer.alloc(0);
      return [line];
    },
  };
}

module.exports = { KEY_PATTERN, stripAnsi, createFilter, readTailLines, createLogFollower };
