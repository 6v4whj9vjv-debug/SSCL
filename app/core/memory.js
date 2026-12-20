'use strict';

/*
 * 内存分配建议（参考 PCL2 的思路，但不强制）：
 *  - 按物理内存给出"够用又不拖累系统"的堆上限，而不是让人手填一个 8G 吃满
 *  - 常见 JVM 组合给成一键预设，套用时只替换 GC 相关参数，不动用户自己加的 -D 参数
 */

const os = require('os');

// MC 客户端实际能吃下的堆上限，再多只会拖慢 GC
const HEAP_CAP = 12288;

function totalMemMB() {
  return Math.round(os.totalmem() / 1024 / 1024);
}

function round512(value) {
  return Math.max(512, Math.round(value / 512) * 512);
}

function recommend(totalMB) {
  const total = Number(totalMB) || totalMemMB();
  let max;
  if (total <= 4096) max = 1024;
  else if (total <= 6144) max = 1792;
  else if (total <= 8192) max = 2560;
  else if (total <= 12288) max = 4096;
  else if (total <= 16384) max = 6144;
  else if (total <= 24576) max = 8192;
  else max = 10240;

  // 给系统和别的程序留出空间：最多用物理内存的 70%
  max = Math.min(max, Math.floor((total * 0.7) / 512) * 512);
  max = Math.min(max, HEAP_CAP);
  max = Math.max(1024, round512(max));
  const min = Math.max(512, Math.min(2048, round512(max / 4)));

  return {
    total,
    min,
    max,
    // 界面直接用这句话解释"为什么是这个数"
    reason: `物理内存 ${(total / 1024).toFixed(1)} GB，建议分配 ${min}–${max} MB（大致为物理内存的 ${Math.round((max / total) * 100)}%）`,
  };
}

const PRESETS = [
  {
    id: 'g1gc',
    name: 'G1GC 均衡（推荐）',
    args: '-XX:+UseG1GC -XX:G1NewSizePercent=20 -XX:G1ReservePercent=20 -XX:MaxGCPauseMillis=50 -XX:G1HeapRegionSize=32M',
    note: 'Java 9+ 默认收集器，兼顾帧率与卡顿，绝大多数整合包都适用',
  },
  {
    id: 'lowmem',
    name: '低配机 · 省内存',
    args: '-XX:+UseG1GC -XX:MaxGCPauseMillis=60 -XX:G1HeapRegionSize=16M -XX:+UseStringDeduplication',
    note: '8G 以下内存或核显笔记本，GC 更保守，帧数波动小一点',
  },
  {
    id: 'lowpause',
    name: '低停顿 · ZGC（Java 21+）',
    args: '-XX:+UseZGC -XX:+ZGenerational',
    note: '只有 Java 21 及以上支持；堆开到 8G 以上时卡顿明显更少，低版本 Java 会直接报错',
  },
  {
    id: 'serial',
    name: '极省 · SerialGC',
    args: '-XX:+UseSerialGC',
    note: '老机器 / 单核 CPU 兜底，内存占用最低，但大整合包容易掉帧',
  },
];

// 这些参数属于"GC 策略"，套用预设时会被替换掉，其余用户自填参数原样保留
const GC_FLAG = /^-(Xmx|Xms|XX:\+Use\w+GC|XX:Use\w+GC|XX:G1\w+|XX:MaxGCPauseMillis|XX:Z\w+|XX:\+ZGenerational|XX:ParallelGCThreads|XX:ConcGCThreads)/i;

function extractGcFlags(args) {
  const list = String(args || '').match(/"[^"]*"|\S+/g) || [];
  return list.filter((item) => GC_FLAG.test(item.replace(/^"|"$/g, '')));
}

function mergePreset(currentArgs, presetArgs) {
  const list = String(currentArgs || '').match(/"[^"]*"|\S+/g) || [];
  const kept = list.filter((item) => !GC_FLAG.test(item.replace(/^"|"$/g, '')));
  const added = String(presetArgs || '').match(/"[^"]*"|\S+/g) || [];
  return [...kept, ...added].join(' ').trim();
}

function summary() {
  const info = recommend();
  return { ...info, presets: PRESETS };
}

module.exports = { recommend, totalMemMB, PRESETS, extractGcFlags, mergePreset, summary };
