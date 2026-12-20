'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const zlib = require('zlib');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const AdmZip = require('adm-zip');
const { ruleAllowed, libraryPath, mavenPath, resolveVersion } = require('./versions');

const MIRROR = 'https://bmclapi2.bangbang93.com';
const OFFICIAL_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const UA = require('./appinfo').UA;

// 连接复用：Node 19+ 的全局 agent 默认开 keep-alive，自己 new 的 agent 必须显式开，
// 否则几千个资源文件会反复做 TLS 握手（每个几十到几百毫秒）
const agents = {
  http: new http.Agent({ keepAlive: true, maxSockets: 32 }),
  https: new https.Agent({ keepAlive: true, maxSockets: 32 }),
};

function agentFor(url) {
  return String(url || '').startsWith('http://') ? agents.http : agents.https;
}

// 下载源：official=官方直连，mirror=国内镜像，auto=官方优先，失败或被限速自动切到镜像
const SOURCE_MODES = {
  auto: ['official', 'mirror'],
  mirror: ['mirror'],
  official: ['official'],
};

const config = { source: 'auto', concurrency: 16 };

const CHUNK_MIN_SIZE = 16 * 1024 * 1024; // 16MB 以上才分片（小文件分片反而拖慢整体吞吐）
const MAX_CHUNKS = 6;
const PROBE_TTL = 2 * 60 * 1000;
// 采样 1MB 才判断快慢：部分镜像前几百 KB 是"爆发速度"，采样太小会挑到随后被限速的源
const PROBE_SAMPLE = 1024 * 1024;

function clampConcurrency(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 16;
  return Math.max(1, Math.min(32, Math.round(num)));
}

function getConfig() {
  return { ...config };
}

function setConfig(patch = {}) {
  if (patch.source && SOURCE_MODES[patch.source]) {
    config.source = patch.source;
    SOURCE_ORDER.clear();
  }
  if (patch.concurrency != null) config.concurrency = clampConcurrency(patch.concurrency);
  return getConfig();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function throttle(fn, interval) {
  let last = 0;
  let timer = null;
  return (...args) => {
    const now = Date.now();
    if (now - last >= interval) {
      last = now;
      fn(...args);
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      last = Date.now();
      fn(...args);
    }, interval - (now - last));
  };
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch (_) {
    return String(url || '');
  }
}

function mirrorUrl(url) {
  if (!url) return url;
  return url
    .replace('https://launchermeta.mojang.com', MIRROR)
    .replace('https://piston-meta.mojang.com', MIRROR)
    .replace('https://piston-data.mojang.com', MIRROR)
    .replace('https://libraries.minecraft.net', `${MIRROR}/maven`)
    .replace('https://maven.minecraftforge.net', `${MIRROR}/maven`)
    .replace('https://maven.neoforged.net/releases', `${MIRROR}/maven`)
    .replace('https://maven.fabricmc.net', `${MIRROR}/maven`)
    .replace('https://maven.quiltmc.org/repository/release', `${MIRROR}/maven`)
    .replace('https://resources.download.minecraft.net', `${MIRROR}/assets`)
    .replace('https://launcher.mojang.com', MIRROR);
}

// 按当前下载源给出候选 {key,url} 列表（去重，按优先级）
function candidateTargets(url, mode) {
  const modes = SOURCE_MODES[mode] || SOURCE_MODES[config.source] || SOURCE_MODES.auto;
  const list = [];
  for (const key of modes) {
    const target = key === 'mirror' ? mirrorUrl(url) : url;
    if (target && !list.some((item) => item.url === target)) list.push({ key, url: target });
  }
  return list;
}

function candidateUrls(url, mode) {
  return candidateTargets(url, mode).map((item) => item.url);
}


// ------- 源自适应：不靠"探测瞬时速度"（镜像常见开局快、随后限速），
// 而是按官方优先起步，真实下载过程中发现失败/变慢再整批切换 -------
const SOURCE_ORDER = new Map(); // 逻辑 host -> ['official','mirror']
const RANGE_CACHE = new Map(); // 实际 host -> { time, value: boolean }

function sortTargets(targets, order) {
  if (!order || !order.length) return targets;
  const rank = new Map(order.map((key, index) => [key, index]));
  return targets
    .slice()
    .sort((a, b) => (rank.has(a.key) ? rank.get(a.key) : 99) - (rank.has(b.key) ? rank.get(b.key) : 99));
}

// 探测下载源：抓一小段真实数据，同时量延迟、吞吐、是否支持分片
function probeTarget(target, { sample = PROBE_SAMPLE, maxMs = 4000 } = {}, redirects = 0) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const client = String(target.url).startsWith('http://') ? http : https;
    const req = client.request(
      target.url,
      {
        method: 'GET',
        headers: { 'User-Agent': UA, 'Accept-Encoding': 'identity', Connection: 'close' },
        timeout: 6000,
        agent: agentFor(target.url),
      },
      (res) => {
        // 镜像常用 302 跳到真实文件，探测也要跟过去，否则永远量不到速度
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) {
          res.resume();
          const next = new URL(res.headers.location, target.url).toString();
          return probeTarget({ key: target.key, url: next }, { sample, maxMs }, redirects + 1).then(resolve, reject);
        }
        if (res.statusCode >= 400) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const total = Number(res.headers['content-length'] || 0) || 0;
        const range = /bytes/i.test(String(res.headers['accept-ranges'] || ''));
        let received = 0;
        let firstByteAt = 0;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          const elapsed = Math.max(1, Date.now() - started);
          const window = Math.max(1, Date.now() - (firstByteAt || started));
          // 探测是"掐断"响应，必须同时销毁连接，不能把半截连接放回连接池
          req.destroy();
          resolve({
            target,
            ms: elapsed,
            range,
            total,
            bytes: received,
            // 采样窗口内的吞吐（字节/秒），用来看哪个源真的快
            speed: (received / window) * 1000,
          });
        };
        res.on('data', (chunk) => {
          if (!firstByteAt) firstByteAt = Date.now();
          received += chunk.length;
          if (received >= sample || Date.now() - started > maxMs) finish();
        });
        res.on('end', finish);
        res.on('error', finish);
      },
    );
    req.on('timeout', () => req.destroy(new Error('探测超时')));
    req.on('error', (err) => reject(new Error(err.message || '探测失败')));
    req.end();
  });
}

// 自适应换源：官方优先起步；某个源连续失败 2 次就整批切到另一个源。
// 不按"瞬时速度"切源——镜像普遍是开局很快、随后限速，按速度切会来回抖动。
function switchSource(host, source, reason) {
  const current = SOURCE_ORDER.get(host) || SOURCE_MODES[config.source] || SOURCE_MODES.auto;
  const order = current.filter((key) => key !== source).concat(source);
  if (order[0] === current[0]) return false;
  SOURCE_ORDER.set(host, order);
  if (process.env.SSCL_DEBUG) console.log(`[dl] ${host} ${source} ${reason}，改用 ${order[0]}`);
  return true;
}

const FAILS = new Map();
function recordFailure(host, source) {
  if (!host || !source) return;
  const entry = FAILS.get(host) || {};
  entry[source] = (entry[source] || 0) + 1;
  FAILS.set(host, entry);
  if (entry[source] >= 2) {
    switchSource(host, source, '连续失败');
    entry[source] = 0;
  }
}

function orderTargets(url, mode) {
  const targets = candidateTargets(url, mode);
  if (targets.length < 2) return targets;
  const host = hostOf(url);
  const order = SOURCE_ORDER.get(host) || SOURCE_MODES[mode] || SOURCE_MODES[config.source] || SOURCE_MODES.auto;
  return sortTargets(targets, order);
}

async function rangeSupported(target) {
  if (!target) return false;
  const host = hostOf(target.url);
  const cached = RANGE_CACHE.get(host);
  if (cached && Date.now() - cached.time < PROBE_TTL) return cached.value;
  try {
    const meta = await probeTarget(target);
    RANGE_CACHE.set(host, { time: Date.now(), value: meta.range });
    return meta.range;
  } catch (_) {
    RANGE_CACHE.set(host, { time: Date.now(), value: false });
    return false;
  }
}

// 单次请求（跟随重定向），不处理源回退
function rawStream(url, redirects = 0, extraHeaders) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('重定向次数过多'));
    const client = String(url).startsWith('http://') ? http : https;
    const req = client.get(
      url,
      {
        headers: {
          'User-Agent': UA,
          Accept: '*/*',
          'Accept-Encoding': 'gzip, deflate, br',
          ...(extraHeaders || {}),
        },
        timeout: 20000,
        agent: agentFor(url),
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return rawStream(next, redirects + 1, extraHeaders).then(resolve, reject);
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let stream = res;
        const encoding = (res.headers['content-encoding'] || '').toLowerCase();
        if (encoding === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());
        resolve({ stream, headers: res.headers, status: res.statusCode, url });
      },
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', (err) => reject(new Error(err.message || '网络请求失败')));
  });
}

function isComplete(dest, size) {
  try {
    const stats = fs.statSync(dest);
    if (!stats.isFile() || stats.size === 0) return false;
    const expect = Number(size) || 0;
    if (expect && stats.size !== expect) return false;
    return true;
  } catch (_) {
    return false;
  }
}

// 统计字节数：计数必须逐块累加（节流只能用在"刷新进度"上，否则会丢字节）
function countStream(onBytes, onTick) {
  const tick = onTick ? throttle(onTick, 120) : null;
  return new Transform({
    transform(chunk, _enc, callback) {
      onBytes(chunk.length);
      if (tick) tick();
      callback(null, chunk);
    },
  });
}

// 空闲看门狗：数据停了 20s 就主动断开，避免卡在死连接上无限等。
// 注意：不能在原始响应上挂 'data' 监听（会把流推进 flowing 模式，pipeline 就收不到数据），
// 只能由计数回调来 touch。
function createIdleWatch(ms, onTimeout) {
  let last = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - last > ms) onTimeout();
  }, 2000);
  if (timer.unref) timer.unref();
  return {
    touch() {
      last = Date.now();
    },
    stop() {
      clearInterval(timer);
    },
  };
}

// 单流下载：多源轮流试，失败自动切线
async function downloadStream(targets, dest, { onProgress, size, host } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    for (const target of targets) {
      const tmp = `${dest}.part`;
      let received = 0;
      try {
        const { stream, headers, status } = await rawStream(target.url, 0, { 'Accept-Encoding': 'identity' });
        if (status === 206) throw new Error('服务端返回了分片内容');
        const total = Number(headers['content-length'] || 0) || Number(size) || 0;
        const report = throttle(() => onProgress && onProgress({ received, total }), 120);
        const watch = createIdleWatch(20000, () => stream.destroy(new Error('下载卡住超过 20s')));
        const counter = countStream(
          (bytes) => {
            received += bytes;
            watch.touch();
          },
          report,
        );
        try {
          await pipeline(stream, counter, fs.createWriteStream(tmp));
        } finally {
          watch.stop();
        }
        if (total && received < total) throw new Error(`下载数据不完整（${received}/${total}）`);
        if (process.env.SSCL_DEBUG) console.log(`[dl] ${target.key} ok ${path.basename(dest)} ${received}/${total} status=${status}`);
        fs.renameSync(tmp, dest);
        return { size: received, total, source: target.key };
      } catch (err) {
        lastError = err;
        recordFailure(host, target.key);
        if (process.env.SSCL_DEBUG) console.log(`[dl] ${target.key} 失败 ${path.basename(dest)}: ${err.message}`);
        try {
          fs.rmSync(tmp, { force: true });
        } catch (_) {
          /* ignore */
        }
      }
    }
    if (attempt < 2) await sleep(400 * attempt);
  }
  throw new Error(lastError ? lastError.message : '下载失败');
}

// 单个分片：从 start 到 end（含）写入独立临时文件
async function downloadRange(target, start, end, part, onBytes) {
  const { stream, status } = await rawStream(target.url, 0, {
    Range: `bytes=${start}-${end}`,
    'Accept-Encoding': 'identity',
  });
  if (status !== 206) {
    stream.resume();
    throw new Error('该下载源不支持分片');
  }
  const watch = createIdleWatch(20000, () => stream.destroy(new Error('分片下载卡住超过 20s')));
  const counter = countStream((bytes) => {
    watch.touch();
    onBytes(bytes);
  });  try {
    await pipeline(stream, counter, fs.createWriteStream(part));
  } finally {
    watch.stop();
  }
  const expect = end - start + 1;
  const stats = fs.statSync(part);
  if (stats.size !== expect) throw new Error(`分片大小不符（${stats.size} ≠ ${expect}）`);
}

// 分片并发下载：同一文件同时开多路连接，单文件也能吃满带宽
async function downloadChunked(targets, dest, size, { onProgress, chunks, host } = {}) {
  const count = Math.max(2, Math.min(chunks || MAX_CHUNKS, Math.ceil(size / (1024 * 1024))));
  const partSize = Math.ceil(size / count);
  const parts = [];
  const jobs = [];
  let received = 0;
  const report = throttle(() => onProgress && onProgress({ received, total: size }), 120);
  for (let i = 0; i < count; i += 1) {
    const start = i * partSize;
    const end = Math.min(size - 1, start + partSize - 1);
    const part = `${dest}.chunk${i}`;
    parts.push(part);
    jobs.push(
      (async () => {
        let lastError = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          for (const target of targets) {
            try {
              await downloadRange(target, start, end, part, (bytes) => {
                received += bytes;
                report();
              });
              return;
            } catch (err) {
              lastError = err;
              recordFailure(host, target.key);
            }
          }
          if (attempt < 2) await sleep(300 * (attempt + 1));
        }
        throw lastError || new Error('分片下载失败');
      })(),
    );
  }
  const tmp = `${dest}.tmp`;
  try {
    await Promise.all(jobs);
    const out = fs.createWriteStream(tmp, { flags: 'w' });
    for (const part of parts) {
      await new Promise((resolve, reject) => {
        const reader = fs.createReadStream(part);
        reader.on('error', reject);
        reader.on('end', resolve);
        reader.pipe(out, { end: false });
      });
    }
    await new Promise((resolve, reject) => {
      out.on('error', reject);
      out.end(resolve);
    });
    const stats = fs.statSync(tmp);
    if (stats.size !== size) throw new Error(`合并后大小不符（${stats.size} ≠ ${size}）`);
    fs.renameSync(tmp, dest);
    return { size, total: size, chunks: count, source: targets[0].key };
  } finally {
    for (const part of parts) {
      try {
        fs.rmSync(part, { force: true });
      } catch (_) {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

async function downloadTo(url, dest, onProgress, options = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const host = hostOf(url);
  const targets = orderTargets(url, options.mode);
  const size = Number(options.size) || 0;
  if (size >= CHUNK_MIN_SIZE) {
    const canChunk = await rangeSupported(targets[0]);
    if (canChunk) {
      // 单连接只有几百 KB/s 时开多路能成倍提速
      try {
        return await downloadChunked(targets, dest, size, { onProgress, chunks: options.chunks || MAX_CHUNKS, host });
      } catch (_) {
        /* 分片失败退回单流 */
      }
    }
  }
  return downloadStream(targets, dest, { onProgress, size, host });
}

async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function fetchJson(url, mode) {
  const targets = candidateTargets(url, mode);
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    for (const target of targets) {
      try {
        const { stream } = await rawStream(target.url);
        const text = (await readAll(stream)).toString('utf8');
        try {
          return JSON.parse(text);
        } catch (_) {
          throw new Error(`返回内容不是有效 JSON: ${url}`);
        }
      } catch (err) {
        lastError = err;
      }
    }
  }
  throw lastError || new Error('请求失败');
}

async function fetchText(url, mode) {
  const targets = candidateTargets(url, mode);
  let lastError = null;
  for (const target of targets) {
    try {
      const { stream } = await rawStream(target.url);
      return (await readAll(stream)).toString('utf8');
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('请求失败');
}

let versionsCache = { time: 0, data: null };

async function listVersionsManifest() {
  if (versionsCache.data && Date.now() - versionsCache.time < 10 * 60 * 1000) {
    return versionsCache.data;
  }
  const data = await fetchJson(OFFICIAL_MANIFEST);
  versionsCache = { time: Date.now(), data: data.versions || [] };
  return versionsCache.data;
}

// 记住每个版本上次失败的文件，界面上可以直接重试
const lastFailures = new Map();

// 批量下载：文件级并发 + 已完成文件跳过 + 聚合速度（给界面显示 MB/s 和剩余时间）
async function runTasks(tasks, { concurrency, onProgress, onLog, label } = {}) {
  const limit = clampConcurrency(concurrency != null ? concurrency : config.concurrency);
  const pending = [];
  let skipped = 0;
  for (const task of tasks) {
    if (task.skipIfExists) {
      try {
        if (fs.statSync(task.dest).size > 0) {
          skipped += 1;
          continue;
        }
      } catch (_) {
        /* ignore */
      }
    } else if (isComplete(task.dest, task.size)) {
      skipped += 1;
      continue;
    }
    pending.push(task);
  }

  const started = Date.now();
  let cursor = 0;
  let done = 0;
  let failed = 0;
  let bytes = 0;
  let speed = 0;
  const failures = [];
  const samples = [{ time: started, bytes: 0 }];
  const emit = throttle(() => {
    if (!onProgress) return;
    onProgress({ done, total: pending.length, failed, skipped, bytes, speed, label });
  }, 200);
  const meter = setInterval(() => {
    const now = Date.now();
    samples.push({ time: now, bytes });
    while (samples.length > 2 && now - samples[0].time > 3000) samples.shift();
    const first = samples[0];
    const span = (now - first.time) / 1000;
    if (span >= 0.3) speed = Math.max(0, Math.round((bytes - first.bytes) / span));
  }, 500);
  if (meter.unref) meter.unref();

  async function worker() {
    while (cursor < pending.length) {
      const index = cursor;
      cursor += 1;
      const task = pending[index];
      let lastReceived = 0;
      let counted = false;
      try {
        await downloadTo(
          task.url,
          task.dest,
          (p) => {
            const received = Number(p && p.received) || 0;
            if (received > lastReceived) {
              bytes += received - lastReceived;
              lastReceived = received;
              counted = true;
            }
          },
          { size: task.size, mode: task.mode },
        );
        if (!counted) {
          try {
            bytes += fs.statSync(task.dest).size;
          } catch (_) {
            /* ignore */
          }
        }
      } catch (err) {
        failed += 1;
        failures.push({ url: task.url, dest: task.dest, error: err.message });
        if (onLog) onLog(`文件下载失败: ${path.basename(task.dest)} (${err.message})`);
      }
      done += 1;
      emit();
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), Math.max(1, pending.length)) }, worker));
  } finally {
    clearInterval(meter);
  }
  if (onProgress) {
    onProgress({ done, total: pending.length, failed, skipped, bytes, speed, label, finished: true });
  }
  return { done, failed, failures, skipped, total: tasks.length, bytes, elapsed: (Date.now() - started) / 1000 };
}

async function installVersion(gameDir, versionId, { onProgress, onLog, includeAssets = true } = {}) {
  const log = (msg) => onLog && onLog(msg);
  const manifest = await fetchJson(OFFICIAL_MANIFEST);
  const entry = (manifest.versions || []).find((v) => v.id === versionId);
  if (!entry) throw new Error(`版本清单中没有 ${versionId}`);
  log(`解析版本清单: ${versionId}`);
  const detail = await fetchJson(entry.url);
  const versionDir = path.join(gameDir, 'versions', versionId);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(versionDir, `${versionId}.json`), JSON.stringify(detail, null, 2), 'utf8');

  const tasks = [];
  if (detail.downloads && detail.downloads.client) {
    tasks.push({
      url: detail.downloads.client.url,
      dest: path.join(versionDir, `${versionId}.jar`),
      size: detail.downloads.client.size,
    });
  }
  for (const lib of detail.libraries || []) {
    if (!ruleAllowed(lib.rules, {})) continue;
    if (lib.downloads && lib.downloads.artifact && lib.downloads.artifact.url) {
      tasks.push({
        url: lib.downloads.artifact.url,
        dest: path.join(gameDir, 'libraries', lib.downloads.artifact.path || mavenPath(lib.name)),
        size: lib.downloads.artifact.size,
      });
    }
    if (lib.natives && lib.natives.windows && lib.downloads && lib.downloads.classifiers) {
      const classifier = lib.natives.windows.replace('${arch}', '64');
      const cls = lib.downloads.classifiers[classifier];
      if (cls && cls.url) {
        tasks.push({
          url: cls.url,
          dest: path.join(gameDir, 'libraries', cls.path || mavenPath(`${lib.name}:${classifier}`)),
          size: cls.size,
        });
      }
    }
  }

  if (includeAssets && detail.assetIndex && detail.assetIndex.url) {
    try {
      const index = await fetchJson(detail.assetIndex.url);
      const indexDest = path.join(gameDir, 'assets', 'indexes', `${detail.assetIndex.id}.json`);
      fs.mkdirSync(path.dirname(indexDest), { recursive: true });
      fs.writeFileSync(indexDest, JSON.stringify(index), 'utf8');
      for (const obj of Object.values(index.objects || {})) {
        const sub = obj.hash.slice(0, 2);
        tasks.push({
          url: `https://resources.download.minecraft.net/${sub}/${obj.hash}`,
          dest: path.join(gameDir, 'assets', 'objects', sub, obj.hash),
          size: obj.size,
          skipIfExists: true,
        });
      }
      log(`资源索引 ${detail.assetIndex.id}: ${Object.keys(index.objects || {}).length} 个对象`);
    } catch (err) {
      log(`资源索引下载失败: ${err.message}`);
    }
  }

  const cfg = getConfig();
  log(`共 ${tasks.length} 个文件（${cfg.source === 'official' ? '官方直连' : cfg.source === 'mirror' ? '国内镜像' : '自动择优'}，文件并发 ${cfg.concurrency}，大文件分片）`);

  const result = await runTasks(tasks, { concurrency: cfg.concurrency, onProgress, onLog });
  log(`完成: ${result.done - result.failed} 成功 / ${result.failed} 失败 / 跳过已存在 ${result.skipped}`);
  if (result.failures.length) {
    lastFailures.set(versionId, result.failures);
    log(`有 ${result.failures.length} 个文件失败，可在界面上点「重试失败项」`);
  } else {
    lastFailures.delete(versionId);
  }

  // 解压 natives
  const nativesDir = path.join(versionDir, `${versionId}-natives`);
  for (const lib of detail.libraries || []) {
    if (!lib.natives || !lib.natives.windows) continue;
    const classifier = lib.natives.windows.replace('${arch}', '64');
    const rel = libraryPath(gameDir, { name: `${lib.name}:${classifier}` });
    if (!rel || !fs.existsSync(rel.abs)) continue;
    try {
      const zip = new AdmZip(rel.abs);
      fs.mkdirSync(nativesDir, { recursive: true });
      for (const e of zip.getEntries()) {
        if (e.isDirectory || e.entryName.startsWith('META-INF')) continue;
        fs.writeFileSync(path.join(nativesDir, path.basename(e.entryName)), e.getData());
      }
    } catch (_) {
      /* ignore */
    }
  }
  return { versionId, failed: result.failed, done: result.done, skipped: result.skipped, failures: result.failures };
}

// 补全实例缺失的库（不重下已有文件，也不覆盖版本 JSON）
async function repairVersion(gameDir, versionId, { onProgress, onLog } = {}) {
  const { json } = resolveVersion(gameDir, versionId);
  const tasks = [];
  const mavenBase = (name) => {
    const text = String(name || '');
    if (/net\.neoforged/.test(text)) return 'https://maven.neoforged.net/releases';
    if (/net\.minecraftforge/.test(text)) return 'https://maven.minecraftforge.net';
    if (/net\.fabricmc/.test(text)) return 'https://maven.fabricmc.net';
    if (/org\.quiltmc/.test(text)) return 'https://maven.quiltmc.org/repository/release';
    return 'https://libraries.minecraft.net';
  };
  const pushLib = (name) => {
    const rel = mavenPath(name);
    if (!rel) return;
    const dest = path.join(gameDir, 'libraries', rel);
    if (isComplete(dest)) return;
    tasks.push({ url: `${mavenBase(name)}/${rel.split(path.sep).join('/')}`, dest });
  };
  for (const lib of json.libraries || []) {
    if (!ruleAllowed(lib.rules, {})) continue;
    const artifact = lib.downloads && lib.downloads.artifact;
    if (artifact && artifact.url) {
      const dest = path.join(gameDir, 'libraries', artifact.path || mavenPath(lib.name));
      if (!isComplete(dest, artifact.size)) tasks.push({ url: artifact.url, dest, size: artifact.size });
    } else if (lib.name) {
      pushLib(lib.name);
    }
    if (lib.natives && lib.natives.windows) {
      const classifier = lib.natives.windows.replace('${arch}', '64');
      const name = `${lib.name}:${classifier}`;
      const cls = lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[classifier];
      const dest = path.join(gameDir, 'libraries', (cls && cls.path) || mavenPath(name));
      if (!isComplete(dest, cls && cls.size)) {
        tasks.push({ url: (cls && cls.url) || `${mavenBase(lib.name)}/${mavenPath(name).split(path.sep).join('/')}`, dest });
      }
    }
  }
  // NeoForge 的 universal / client jar 不在 libraries 列表里，FML 是按版本号去 maven 目录找的，
  // 少了它会报 "Module neoforge not found"，所以这里按约定补上
  const nfMatch = /^neoforge-(.+)$/i.exec(String(versionId));
  if (nfMatch) {
    for (const suffix of ['universal', 'client']) {
      const rel = `net/neoforged/neoforge/${nfMatch[1]}/neoforge-${nfMatch[1]}-${suffix}.jar`;
      const dest = path.join(gameDir, 'libraries', rel);
      if (isComplete(dest)) continue;
      tasks.push({ url: `https://maven.neoforged.net/releases/${rel}`, dest });
    }
  }
  if (!tasks.length) {
    if (onLog) onLog('依赖检查通过，没有缺失文件');
    return { versionId, total: 0, done: 0, failed: 0, failures: [], skipped: 0 };
  }
  if (onLog) onLog(`需要补全 ${tasks.length} 个依赖文件`);
  const result = await runTasks(tasks, { onProgress, onLog });
  return { versionId, total: tasks.length, ...result };
}

async function retryFailed(versionId, { onProgress, onLog } = {}) {
  const failures = lastFailures.get(versionId) || [];
  if (!failures.length) return { versionId, retried: 0, failed: 0, failures: [] };
  if (onLog) onLog(`重试 ${failures.length} 个失败文件…`);
  const result = await runTasks(failures, { onProgress, onLog });
  if (result.failures.length) lastFailures.set(versionId, result.failures);
  else lastFailures.delete(versionId);
  return { versionId, retried: failures.length, failed: result.failed, failures: result.failures };
}

function failedList(versionId) {
  return (lastFailures.get(versionId) || []).map((f) => ({ url: f.url, dest: f.dest, error: f.error }));
}

async function fetchLatestRelease(owner, repo) {
  return fetchJson(`https://api.github.com/repos/${owner}/${repo}/releases/latest`);
}

async function searchModrinth(query, { loader = '', limit = 12 } = {}) {
  const params = new URLSearchParams({ query, limit: String(limit) });
  if (loader) params.set('facets', JSON.stringify([[`categories:${loader}`]]));
  return fetchJson(`https://api.modrinth.com/v2/search?${params.toString()}`);
}

async function installModrinthProject(projectId, gameDir, { versionId, loader, onLog } = {}) {
  const params = new URLSearchParams();
  if (loader) params.set('loaders', JSON.stringify([loader]));
  if (versionId) params.set('game_versions', JSON.stringify([versionId]));
  const versions = await fetchJson(`https://api.modrinth.com/v2/project/${projectId}/version?${params.toString()}`);
  if (!versions.length) throw new Error('没有匹配当前版本/加载器的文件');
  const primary = versions[0].files.find((f) => f.primary) || versions[0].files[0];
  const dest = path.join(gameDir, 'mods', primary.filename);
  await downloadTo(primary.url, dest, null, { size: primary.size });
  if (onLog) onLog(`已安装 ${primary.filename}`);
  return { file: dest, name: versions[0].name };
}

module.exports = {
  fetchJson,
  fetchText,
  downloadTo,
  installVersion,
  repairVersion,
  runTasks,
  isComplete,
  listVersionsManifest,
  fetchLatestRelease,
  searchModrinth,
  installModrinthProject,
  getConfig,
  setConfig,
  retryFailed,
  failedList,
  mirrorUrl,
};
