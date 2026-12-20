'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const dgram = require('dgram');
const crypto = require('crypto');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const download = require('./download');
const { dataPath } = require('./paths');

const DISCOVERY_PORT = 45612;
const APP_TAG = 'sscl-voxlink';

const state = {
  frp: { proc: null, config: null, lines: [], running: false, remote: '' },
  voxlink: { host: null, guest: null, room: null, timer: null },
  terracotta: { proc: null, lines: [], running: false },
};

let emitFn = () => {};
function setEmitter(fn) {
  emitFn = fn;
}
function emit(type, payload = {}) {
  try {
    emitFn({ type, time: Date.now(), ...payload });
  } catch (_) {
    /* ignore */
  }
}

function localIPv4List() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const netInfo of nets[name] || []) {
      if (netInfo.family === 'IPv4' && !netInfo.internal) out.push({ iface: name, address: netInfo.address });
    }
  }
  return out;
}

function primaryIPv4() {
  const list = localIPv4List();
  return list.length ? list[0].address : '127.0.0.1';
}

function tcpTest(host, port, timeout = 4000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok, extra = {}) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, ...extra });
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true, { ms: Date.now() - started }));
    socket.once('timeout', () => finish(false, { error: '连接超时' }));
    socket.once('error', (err) => finish(false, { error: err.message }));
    const started = Date.now();
    socket.connect(port, host);
  });
}

/* ---------------------------------- FRP ---------------------------------- */

function frpcCandidates(customPath) {
  const list = [];
  if (customPath) list.push(customPath);
  const binDir = dataPath('bin');
  list.push(path.join(binDir, 'frpc.exe'), path.join(binDir, 'frpc'));
  list.push(path.join(process.cwd(), 'frpc.exe'));
  return list.filter(Boolean);
}

function detectFrpc(customPath) {
  for (const p of frpcCandidates(customPath)) {
    try {
      if (fs.existsSync(p)) {
        return { found: true, path: p, size: fs.statSync(p).size };
      }
    } catch (_) {
      /* ignore */
    }
  }
  return { found: false, path: '', candidates: frpcCandidates(customPath) };
}

async function downloadFrpc(onProgress) {
  const binDir = dataPath('bin');
  fs.mkdirSync(binDir, { recursive: true });
  emit('frp-log', { line: '正在获取 frp 最新版本信息…' });
  const release = await download.fetchLatestRelease('fatedier', 'frp');
  const asset = (release.assets || []).find((a) => /windows_amd64\.zip$/i.test(a.name));
  if (!asset) throw new Error('未找到 Windows amd64 的 frp 发布包');
  const zipPath = path.join(binDir, asset.name);
  emit('frp-log', { line: `开始下载 ${asset.name} (${(asset.size / 1024 / 1024).toFixed(1)} MB)` });
  await download.downloadTo(asset.browser_download_url, zipPath, onProgress);
  emit('frp-log', { line: '下载完成，正在解压 frpc.exe…' });
  const zip = new AdmZip(zipPath);
  const entry = zip.getEntries().find((e) => /(^|\/)frpc(\.exe)?$/i.test(e.entryName));
  if (!entry) throw new Error('压缩包中未找到 frpc.exe');
  const target = path.join(binDir, 'frpc.exe');
  fs.writeFileSync(target, entry.getData());
  try {
    fs.rmSync(zipPath, { force: true });
  } catch (_) {
    /* ignore */
  }
  emit('frp-log', { line: `frpc 已就绪: ${target}` });
  return { path: target, version: release.tag_name };
}

function frpStatus() {
  return {
    running: state.frp.running,
    pid: state.frp.proc ? state.frp.proc.pid : null,
    remote: state.frp.remote,
    lines: state.frp.lines.slice(-120),
  };
}

async function startFrp(config) {
  if (state.frp.running) throw new Error('隧道已在运行中');
  const detected = detectFrpc(config.frpcPath);
  if (!detected.found) throw new Error('未找到 frpc.exe，请先下载或手动指定路径');
  if (!config.serverAddr) throw new Error('请填写 FRP 服务器地址');
  const test = await tcpTest(config.serverAddr, Number(config.serverPort) || 7000);
  if (!test.ok) throw new Error(`无法连接 FRP 服务器 ${config.serverAddr}:${config.serverPort} — ${test.error}`);

  const workDir = dataPath('linkup');
  fs.mkdirSync(workDir, { recursive: true });
  const confPath = path.join(workDir, 'frpc.toml');
  const lines = [
    `serverAddr = "${config.serverAddr}"`,
    `serverPort = ${Number(config.serverPort) || 7000}`,
    'auth.method = "token"',
    `auth.token = "${config.token || ''}"`,
    '',
    '[[proxies]]',
    'name = "sscl-mc"',
    'type = "tcp"',
    'localIP = "127.0.0.1"',
    `localPort = ${Number(config.localPort) || 25565}`,
    `remotePort = ${Number(config.remotePort) || 25565}`,
  ];
  fs.writeFileSync(confPath, lines.join('\n'), 'utf8');
  state.frp.lines = [`配置文件: ${confPath}`];
  state.frp.remote = `${config.serverAddr}:${config.remotePort}`;
  emit('frp-log', { line: `启动隧道 ${state.frp.remote} → 127.0.0.1:${config.localPort}` });

  const proc = spawn(detected.path, ['-c', confPath], { windowsHide: true, cwd: workDir });
  state.frp.proc = proc;
  state.frp.running = true;
  emit('frp-status', frpStatus());

  const forward = (stream) => (chunk) => {
    const text = chunk.toString('utf8');
    text.split(/\r?\n/).filter(Boolean).forEach((line) => {
      state.frp.lines.push(line);
      if (state.frp.lines.length > 400) state.frp.lines.shift();
      emit('frp-log', { line, stream });
      if (/start proxy success|成功/i.test(line)) emit('frp-ready', { remote: state.frp.remote });
    });
  };
  proc.stdout.on('data', forward('stdout'));
  proc.stderr.on('data', forward('stderr'));
  proc.on('exit', (code) => {
    state.frp.running = false;
    state.frp.proc = null;
    const line = `[frpc 退出] code=${code}`;
    state.frp.lines.push(line);
    emit('frp-log', { line, stream: 'system' });
    emit('frp-status', frpStatus());
  });
  return { configPath: confPath, remote: state.frp.remote, pid: proc.pid };
}

function stopFrp() {
  if (!state.frp.proc) return false;
  try {
    state.frp.proc.kill();
  } catch (_) {
    /* ignore */
  }
  state.frp.proc = null;
  state.frp.running = false;
  emit('frp-status', frpStatus());
  return true;
}

/* -------------------------------- VoxLink -------------------------------- */

function randomRoomCode() {
  let code = '';
  const digits = '0123456789';
  for (let i = 0; i < 6; i += 1) code += digits[crypto.randomInt(0, 10)];
  return code;
}

function stopVoxLinkHost() {
  if (state.voxlink.timer) {
    clearInterval(state.voxlink.timer);
    state.voxlink.timer = null;
  }
  if (state.voxlink.host) {
    try {
      state.voxlink.host.close();
    } catch (_) {
      /* ignore */
    }
    state.voxlink.host = null;
  }
  state.voxlink.room = null;
}

function createVoxLinkRoom({ nickname, mcPort, code }) {
  stopVoxLinkHost();
  const roomCode = code || randomRoomCode();
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', (err) => emit('voxlink-error', { message: err.message }));
  socket.bind(() => {
    try {
      socket.setBroadcast(true);
    } catch (_) {
      /* ignore */
    }
  });
  const payloadBase = {
    app: APP_TAG,
    code: roomCode,
    name: nickname || 'SSCL 房间',
    mcPort: Number(mcPort) || 25565,
    version: 1,
  };
  state.voxlink.room = { ...payloadBase, hostIp: primaryIPv4(), createdAt: Date.now() };
  const send = () => {
    const payload = Buffer.from(JSON.stringify({ ...payloadBase, hostIp: primaryIPv4(), ts: Date.now() }));
    socket.send(payload, 0, payload.length, DISCOVERY_PORT, '255.255.255.255', () => {});
    for (const item of localIPv4List()) {
      const parts = item.address.split('.');
      parts[3] = '255';
      const broadcast = parts.join('.');
      socket.send(payload, 0, payload.length, DISCOVERY_PORT, broadcast, () => {});
    }
  };
  send();
  state.voxlink.timer = setInterval(send, 1500);
  emit('voxlink-host', { room: state.voxlink.room });
  return state.voxlink.room;
}

async function joinVoxLinkRoom({ code, timeout = 20000 }) {
  if (!/^\d{6}$/.test(code)) throw new Error('房间码必须是 6 位数字');
  if (state.voxlink.guest) {
    try {
      state.voxlink.guest.close();
    } catch (_) {
      /* ignore */
    }
    state.voxlink.guest = null;
  }
  const started = Date.now();
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  state.voxlink.guest = socket;
  emit('voxlink-search', { code });
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      try {
        socket.close();
      } catch (_) {
        /* ignore */
      }
      state.voxlink.guest = null;
      resolve(result);
    };
    socket.on('error', (err) => finish({ ok: false, error: err.message }));
    socket.on('message', async (msg, rinfo) => {
      try {
        const data = JSON.parse(msg.toString('utf8'));
        if (data.app !== APP_TAG || data.code !== code) return;
        emit('voxlink-discovered', { host: rinfo.address, port: data.mcPort, name: data.name });
        const probe = await tcpTest(rinfo.address, data.mcPort, 3500);
        finish({
          ok: true,
          host: rinfo.address,
          port: data.mcPort,
          name: data.name,
          reachable: probe.ok,
          probeError: probe.error || '',
          elapsed: Date.now() - started,
          address: `${rinfo.address}:${data.mcPort}`,
        });
      } catch (_) {
        /* 忽略无效广播 */
      }
    });
    socket.bind({ port: DISCOVERY_PORT, address: '0.0.0.0', exclusive: false }, () => {
      try {
        socket.setBroadcast(true);
      } catch (_) {
        /* ignore */
      }
    });
    setTimeout(() => finish({ ok: false, error: '未在局域网内发现该房间码，请确认双方处于同一网络' }), timeout);
  });
}

function voxlinkStatus() {
  return { room: state.voxlink.room, searching: Boolean(state.voxlink.guest) };
}

/* ------------------------------- Terracotta ------------------------------- */

function terracottaStatus() {
  return {
    running: state.terracotta.running,
    pid: state.terracotta.proc ? state.terracotta.proc.pid : null,
    lines: state.terracotta.lines.slice(-160),
  };
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function findFileRecursive(dir, pattern) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (pattern.test(entry.name)) return full;
    }
  }
  return '';
}

function extractTarGz(file, outDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn('tar', ['-xzf', file, '-C', outDir], { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('error', reject);
    proc.on('exit', (code) => (code === 0 ? resolve(true) : reject(new Error(`解压失败: ${stderr || code}`))));
  });
}

async function downloadTerracotta(onProgress) {
  const binDir = dataPath('bin');
  fs.mkdirSync(binDir, { recursive: true });
  emit('tc-log', { line: '正在查询 Terracotta 官方发布…' });
  const release = await download.fetchLatestRelease('burningtnt', 'Terracotta');
  const assets = release.assets || [];
  const asset =
    assets.find((a) => /windows-x86_64/i.test(a.name)) ||
    assets.find((a) => /windows/i.test(a.name) && !/arm64/i.test(a.name)) ||
    assets.find((a) => /windows/i.test(a.name));
  if (!asset) throw new Error('未找到适用于 Windows 的官方构建');
  emit('tc-log', { line: `下载 ${asset.name} (${(asset.size / 1024 / 1024).toFixed(1)} MB)` });
  const pkgPath = path.join(binDir, asset.name);
  await download.downloadTo(asset.browser_download_url, pkgPath, onProgress);

  // 先对官方发布包做摘要校验，再解压
  const digest = sha256File(pkgPath);
  const expected = (asset.digest || '').replace(/^sha256:/, '');
  const verified = expected ? expected.toLowerCase() === digest.toLowerCase() : true;
  emit('tc-log', {
    line: verified
      ? `SHA-256 校验通过: ${digest}`
      : `SHA-256 校验失败！期望 ${expected}，实际 ${digest}`,
    stream: verified ? 'stdout' : 'error',
  });
  if (!verified) throw new Error('官方发布包校验失败，已停止解压');

  let finalPath = pkgPath;
  if (/\.tar\.gz$/i.test(pkgPath) || /\.tgz$/i.test(pkgPath)) {
    emit('tc-log', { line: '解压官方工具包…' });
    const outDir = path.join(binDir, 'terracotta-pkg');
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    await extractTarGz(pkgPath, outDir);
    const exe = findFileRecursive(outDir, /^terracotta.*\.exe$/i) || findFileRecursive(outDir, /\.exe$/i);
    if (!exe) throw new Error('压缩包内未找到可执行文件');
    finalPath = path.join(binDir, 'terracotta.exe');
    fs.copyFileSync(exe, finalPath);
    try {
      fs.rmSync(pkgPath, { force: true });
    } catch (_) {
      /* ignore */
    }
  } else if (/\.zip$/i.test(pkgPath)) {
    emit('tc-log', { line: '解压官方工具…' });
    const zip = new AdmZip(pkgPath);
    const entry = zip.getEntries().find((e) => /\.exe$/i.test(e.entryName));
    if (!entry) throw new Error('压缩包内未找到可执行文件');
    finalPath = path.join(binDir, 'terracotta.exe');
    fs.writeFileSync(finalPath, entry.getData());
    try {
      fs.rmSync(pkgPath, { force: true });
    } catch (_) {
      /* ignore */
    }
  }

  return { path: finalPath, sha256: digest, expected, verified, version: release.tag_name };
}

function startTerracotta(toolPath) {
  if (state.terracotta.running) throw new Error('官方工具已在运行');
  if (!toolPath || !fs.existsSync(toolPath)) throw new Error('请先下载或指定 terracotta.exe 路径');
  const proc = spawn(toolPath, [], { windowsHide: true, cwd: path.dirname(toolPath) });
  state.terracotta.proc = proc;
  state.terracotta.running = true;
  state.terracotta.lines = ['[启动] ' + toolPath];
  const forward = (stream) => (chunk) => {
    chunk
      .toString('utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .forEach((line) => {
        state.terracotta.lines.push(line);
        if (state.terracotta.lines.length > 500) state.terracotta.lines.shift();
        emit('tc-log', { line, stream });
      });
  };
  proc.stdout.on('data', forward('stdout'));
  proc.stderr.on('data', forward('stderr'));
  proc.on('exit', (code) => {
    state.terracotta.running = false;
    state.terracotta.proc = null;
    emit('tc-log', { line: `[进程退出] code=${code}`, stream: 'system' });
    emit('tc-status', terracottaStatus());
  });
  emit('tc-status', terracottaStatus());
  return { pid: proc.pid };
}

function terracottaInput(text) {
  if (!state.terracotta.proc) return false;
  state.terracotta.proc.stdin.write(text.endsWith('\n') ? text : `${text}\n`);
  return true;
}

function stopTerracotta() {
  if (!state.terracotta.proc) return false;
  state.terracotta.proc.kill();
  state.terracotta.proc = null;
  state.terracotta.running = false;
  emit('tc-status', terracottaStatus());
  return true;
}

function dispose() {
  stopFrp();
  stopVoxLinkHost();
  stopTerracotta();
}

module.exports = {
  setEmitter,
  localIPv4List,
  primaryIPv4,
  tcpTest,
  detectFrpc,
  downloadFrpc,
  startFrp,
  stopFrp,
  frpStatus,
  createVoxLinkRoom,
  joinVoxLinkRoom,
  stopVoxLinkHost,
  voxlinkStatus,
  downloadTerracotta,
  startTerracotta,
  terracottaInput,
  stopTerracotta,
  terracottaStatus,
  dispose,
  emit,
};
