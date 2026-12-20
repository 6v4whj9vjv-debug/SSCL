'use strict';

/*
 * SSCL 中继客户端（纯 Node，可在主进程或脚本里直接使用）
 *
 * 与 relay-server.js 配套：
 *   - 开房：向信令服务注册房间（房间码与 IP 无关），并保持一组中继隧道
 *   - 加入：先用房间码向信令服务解析房主端点，直连可用就直连，否则自动走中继
 */

const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CONFIG = { host: '', signalPort: 25580, relayPort: 25581 };
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LEN = 6;
const TUNNEL_POOL = 3;

const state = {
  config: { ...DEFAULT_CONFIG },
  host: null,
  client: null,
  pingTimer: null,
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

/* ------------------------------ 基础工具 ------------------------------ */

function randomCode(len = CODE_LEN) {
  let out = '';
  for (let i = 0; i < len; i += 1) out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return out;
}

function normalizeCode(raw) {
  // 中继房间码使用独立字母表（已排除易混字符），这里只做大写与去符号
  return String(raw || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
}

function attachLineReader(socket, onLine) {
  let buffer = '';
  const handler = (chunk) => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) {
        try {
          onLine(JSON.parse(line));
        } catch (_) {
          /* 忽略非法行 */
        }
      }
      index = buffer.indexOf('\n');
    }
  };
  socket.on('data', handler);
  return {
    detach() {
      socket.removeListener('data', handler);
      return buffer;
    },
  };
}

function send(socket, payload) {
  try {
    socket.write(`${JSON.stringify(payload)}\n`);
  } catch (_) {
    /* ignore */
  }
}

function connect(host, port, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    socket.setNoDelay(true);
    const fail = (err) => {
      socket.removeListener('connect', ok);
      socket.destroy();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const ok = () => {
      socket.setTimeout(0);
      socket.removeListener('error', fail);
      resolve(socket);
    };
    socket.setTimeout(timeout, () => fail(new Error(`连接 ${host}:${port} 超时`)));
    socket.once('connect', ok);
    socket.once('error', fail);
  });
}

function tcpTest(host, port, timeout = 2500) {
  return new Promise((resolve) => {
    const started = Date.now();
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
    socket.connect(port, host);
  });
}

function waitFor(check, timeout, message) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const value = check();
      if (value) return resolve(value);
      if (Date.now() - started > timeout) return reject(new Error(message));
      setTimeout(tick, 60);
    };
    tick();
  });
}

function pipePair(a, b, counters) {
  a.on('data', (chunk) => {
    counters.up += chunk.length;
  });
  b.on('data', (chunk) => {
    counters.down += chunk.length;
  });
  a.pipe(b);
  b.pipe(a);
  const close = () => {
    try {
      a.destroy();
    } catch (_) {
      /* ignore */
    }
    try {
      b.destroy();
    } catch (_) {
      /* ignore */
    }
  };
  a.on('error', close);
  b.on('error', close);
  a.on('close', close);
  b.on('close', close);
}

function parseEndpoint(text) {
  const value = String(text || '').trim();
  const index = value.lastIndexOf(':');
  if (index <= 0) return null;
  const host = value.slice(0, index).replace(/^\[|\]$/g, '');
  const port = Number(value.slice(index + 1));
  if (!host || !Number.isInteger(port) || port <= 0) return null;
  return { host, port, text: `${host}:${port}` };
}

/*
 * 模组指纹：房间内双方不必真的传文件，只比对文件名 + 内容摘要，
 * 就能提示"缺哪几个 / 版本不一致"，比进游戏崩了再找原因省事。
 */
function modsFingerprint(dir, limit = 200) {
  if (!dir) return null;
  const items = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.jar(\.disabled)?$/i.test(name)) continue;
      try {
        const buffer = fs.readFileSync(path.join(dir, name));
        items.push({
          n: name,
          h: crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 10),
          s: buffer.length,
        });
      } catch (_) {
        /* 单个文件读不到就跳过 */
      }
    }
  } catch (_) {
    return null;
  }
  items.sort((a, b) => a.n.localeCompare(b.n));
  const hash = crypto.createHash('sha1').update(items.map((i) => `${i.n}:${i.h}`).join('|')).digest('hex').slice(0, 12);
  return { dir, hash, count: items.length, list: items.slice(0, limit) };
}

function diffMods(remote, local) {
  const remoteList = (remote && remote.list) || [];
  const localList = (local && local.list) || [];
  const localByName = new Map(localList.map((i) => [i.n, i]));
  const remoteByName = new Map(remoteList.map((i) => [i.n, i]));
  const missing = remoteList.filter((i) => !localByName.has(i.n)).map((i) => i.n);
  const extra = localList.filter((i) => !remoteByName.has(i.n)).map((i) => i.n);
  const mismatched = remoteList
    .filter((i) => localByName.has(i.n) && localByName.get(i.n).h !== i.h)
    .map((i) => i.n);
  return {
    remoteCount: remoteList.length,
    localCount: localList.length,
    missing: missing.slice(0, 30),
    extra: extra.slice(0, 30),
    mismatched: mismatched.slice(0, 30),
    same: !missing.length && !extra.length && !mismatched.length,
  };
}

/* ------------------------------- 配置 ------------------------------- */

function setConfig(partial = {}) {
  state.config = {
    host: partial.host != null ? String(partial.host).trim() : state.config.host,
    signalPort: Number(partial.signalPort) || state.config.signalPort,
    relayPort: Number(partial.relayPort) || state.config.relayPort,
  };
  return getConfig();
}

function getConfig() {
  return { ...state.config };
}

function requireConfig(override) {
  const config = { ...state.config, ...(override || {}) };
  if (!config.host) throw new Error('还没有配置中继服务器地址，请先在「中继设置」里填写');
  return config;
}

/* -------------------------------- 房主 -------------------------------- */

function hostSnapshot() {
  if (!state.host) return null;
  const h = state.host;
  return {
    code: h.code,
    name: h.name,
    mcPort: h.mcPort,
    endpoints: h.endpoints,
    relay: { host: h.config.host, signalPort: h.config.signalPort, relayPort: h.config.relayPort },
    players: h.players,
    totalConnections: h.total,
    latency: h.latency,
    idleTunnels: [...h.tunnels].filter((t) => t.__idle).length,
    bytes: { up: h.bytes.up, down: h.bytes.down },
    lastError: h.lastError,
    startedAt: h.startedAt,
    mcVersion: h.mcVersion || '',
    mods: h.mods ? { hash: h.mods.hash, count: h.mods.count } : null,
    invite: `sscl://join?code=${h.code || h.pendingCode}`,
  };
}

async function startHost({ mcPort = 25565, nickname = '', endpoints = [], code = '', config, modsDir = '', mcVersion = '' } = {}) {
  stopHost();
  const cfg = requireConfig(config);
  const signal = await connect(cfg.host, cfg.signalPort, 6000);
  const mods = modsFingerprint(modsDir);
  const host = {
    code: '',
    pendingCode: normalizeCode(code) || randomCode(),
    name: nickname || 'SSCL 房间',
    mcPort: Number(mcPort) || 25565,
    endpoints: (endpoints || []).map((e) => (typeof e === 'string' ? e : e && e.text)).filter(Boolean),
    config: cfg,
    mods,
    mcVersion,
    signal,
    tunnels: new Set(),
    players: 0,
    total: 0,
    latency: 0,
    bytes: { up: 0, down: 0 },
    lastError: '',
    startedAt: Date.now(),
  };

  const reader = attachLineReader(signal, (msg) => {
    if (msg.op === 'registered') {
      host.code = msg.code;
      emit('relay-log', { line: `中继房间已注册：${msg.code}（信令 ${cfg.host}:${cfg.signalPort}）`, stream: 'system' });
      emit('relay-status', snapshot());
      for (let i = 0; i < TUNNEL_POOL; i += 1) openTunnel(host).catch(() => {});
    } else if (msg.op === 'pong') {
      host.latency = Date.now() - msg.t;
      emit('relay-status', snapshot());
    } else if (msg.op === 'error') {
      host.lastError = msg.message;
      emit('relay-log', { line: `信令服务：${msg.message}`, stream: 'error' });
    } else if (msg.op === 'closed') {
      host.lastError = msg.message;
      emit('relay-log', { line: `信令服务：${msg.message}`, stream: 'error' });
    }
  });
  host.reader = reader;

  state.host = host;
  send(signal, {
    op: 'register',
    code: host.pendingCode,
    name: host.name,
    endpoints: host.endpoints,
    mcVersion: host.mcVersion,
    mods: host.mods ? { hash: host.mods.hash, count: host.mods.count, list: host.mods.list } : null,
  });
  try {
    await waitFor(() => host.code, 7000, '中继注册超时，请检查服务器地址与端口');
  } catch (err) {
    state.host = null;
    try {
      signal.destroy();
    } catch (_) {
      /* ignore */
    }
    throw err;
  }

  state.pingTimer = state.pingTimer || setInterval(() => {
    if (state.host && !state.host.signal.destroyed) send(state.host.signal, { op: 'ping', t: Date.now() });
    if (state.client && state.client.signal && !state.client.signal.destroyed) {
      send(state.client.signal, { op: 'ping', t: Date.now() });
    }
  }, 3000);
  state.pingTimer.unref && state.pingTimer.unref();

  signal.on('close', () => {
    if (state.host === host) {
      host.lastError = '与信令服务的连接已断开';
      emit('relay-status', snapshot());
    }
  });

  emit('relay-status', snapshot());
  return hostSnapshot();
}

function openTunnel(host) {
  if (state.host !== host) return Promise.resolve(null);
  const alive = [...host.tunnels].filter((t) => !t.destroyed).length;
  if (alive >= TUNNEL_POOL) return Promise.resolve(null);
  return new Promise((resolve) => {
    const socket = net.connect(host.config.signalPort, host.config.host);
    socket.setNoDelay(true);
    socket.__idle = true;
    const reader = attachLineReader(socket, (msg) => {
      if (msg.op === 'open') {
        socket.__idle = false;
        reader.detach();
        bridgeToGame(host, socket);
        emit('relay-status', snapshot());
        openTunnel(host);
      } else if (msg.op === 'ready') {
        socket.__idle = true;
        emit('relay-status', snapshot());
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      host.tunnels.delete(socket);
      if (state.host === host) setTimeout(() => openTunnel(host), 1000);
      emit('relay-status', snapshot());
    });
    host.tunnels.add(socket);
    send(socket, { op: 'tunnel', code: host.code });
    resolve(socket);
  });
}

function bridgeToGame(host, tunnel) {
  const local = net.connect(host.mcPort, '127.0.0.1');
  local.setNoDelay(true);
  host.players += 1;
  host.total += 1;
  let closed = false;
  const dec = () => {
    if (closed) return;
    closed = true;
    host.players = Math.max(0, host.players - 1);
    emit('relay-status', snapshot());
  };
  tunnel.on('close', dec);
  local.on('error', (err) => {
    emit('relay-log', { line: `转发到本机 ${host.mcPort} 失败：${err.message}`, stream: 'error' });
    try {
      tunnel.destroy();
    } catch (_) {
      /* ignore */
    }
    dec();
  });
  local.once('connect', () => {
    pipePair(local, tunnel, host.bytes);
    emit('relay-log', { line: `中继通道建立，转发到本机 127.0.0.1:${host.mcPort}`, stream: 'system' });
    emit('relay-status', snapshot());
  });
  local.on('close', dec);
}

function stopHost() {
  const host = state.host;
  if (!host) return false;
  state.host = null;
  try {
    host.reader.detach();
  } catch (_) {
    /* ignore */
  }
  for (const tunnel of host.tunnels) {
    try {
      tunnel.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  host.tunnels.clear();
  try {
    host.signal.destroy();
  } catch (_) {
    /* ignore */
  }
  emit('relay-status', snapshot());
  return true;
}

/* -------------------------------- 加入端 -------------------------------- */

function clientSnapshot() {
  if (!state.client) return null;
  const c = state.client;
  return {
    code: c.code,
    name: c.name,
    mode: c.mode,
    status: c.status,
    latency: c.latency,
    lost: c.lost,
    reconnectCount: c.reconnects,
    localAddress: c.localPort ? `127.0.0.1:${c.localPort}` : '',
    directTarget: c.directTarget ? c.directTarget.text : '',
    relayEndpoint: `${c.relay.host}:${c.relay.port}`,
    active: c.active,
    totalConnections: c.total,
    bytes: { up: c.bytes.up, down: c.bytes.down },
    lastError: c.lastError,
    switched: c.switched,
    startedAt: c.startedAt,
    mcVersion: c.mcVersion || '',
    mods: c.mods || null,
  };
}

// 房间大厅：向信令服务要一份当前在线房间列表
async function listRooms(config) {
  const cfg = requireConfig(config);
  const signal = await connect(cfg.host, cfg.signalPort, 6000);
  let rooms = null;
  const reader = attachLineReader(signal, (msg) => {
    if (msg.op === 'rooms') rooms = Array.isArray(msg.rooms) ? msg.rooms : [];
  });
  try {
    send(signal, { op: 'rooms' });
    await waitFor(() => rooms, 6000, '信令服务没有返回房间列表');
  } finally {
    reader.detach();
    try {
      signal.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  return (rooms || [])
    .map((room) => ({
      code: room.code,
      name: room.name,
      players: Number(room.players) || 0,
      mcVersion: room.mcVersion || '',
      modsCount: room.mods ? Number(room.mods.count) || 0 : 0,
      endpoints: Array.isArray(room.endpoints) ? room.endpoints : [],
      createdAt: room.createdAt || 0,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function resolveRoom(code, config) {
  const cfg = requireConfig(config);
  const clean = normalizeCode(code);
  const signal = await connect(cfg.host, cfg.signalPort, 6000);
  let result = null;
  let failure = '';
  const reader = attachLineReader(signal, (msg) => {
    if (msg.op === 'resolved') result = msg;
    else if (msg.op === 'error') failure = msg.message;
  });
  send(signal, { op: 'resolve', code: clean });
  await waitFor(() => result || failure, 6000, '信令服务无响应');
  const rest = reader.detach();
  void rest;
  signal.destroy();
  if (!result) throw new Error(failure || '房间不存在或房主已关闭房间');
  return result;
}

async function join({ code, config, modsDir = '' } = {}) {
  leave();
  const cfg = requireConfig(config);
  const clean = normalizeCode(code);
  if (clean.length < 4) throw new Error('房间码至少 4 位');

  const signal = await connect(cfg.host, cfg.signalPort, 6000);
  let resolved = null;
  let failure = '';
  const reader = attachLineReader(signal, (msg) => {
    if (msg.op === 'resolved') resolved = msg;
    else if (msg.op === 'error') failure = msg.message;
    else if (msg.op === 'pong' && state.client) {
      state.client.latency = Date.now() - msg.t;
      state.client.relayOk = true;
      emit('relay-status', snapshot());
    }
  });
  send(signal, { op: 'resolve', code: clean });
  await waitFor(() => resolved || failure, 6000, '信令服务无响应，请检查中继服务器配置');
  if (!resolved) {
    reader.detach();
    signal.destroy();
    throw new Error(failure || '房间不存在或房主已关闭房间');
  }

  const client = {
    code: resolved.code || clean,
    name: resolved.name || 'SSCL 房间',
    signal,
    reader,
    mode: 'relay',
    status: 'online',
    latency: 0,
    lost: 0,
    reconnects: 0,
    active: 0,
    total: 0,
    bytes: { up: 0, down: 0 },
    lastError: '',
    localPort: 0,
    server: null,
    relay: { host: cfg.host, port: resolved.relay.port || cfg.relayPort },
    endpoints: (resolved.endpoints || []).map(parseEndpoint).filter(Boolean),
    directTarget: null,
    switched: '',
    relayOk: false,
    configOverride: cfg,
    startedAt: Date.now(),
    mcVersion: resolved.mcVersion || '',
  };

  // 模组一致性：房主注册时带了清单就顺手比对，加入前就能知道缺什么
  {
    const localMods = modsFingerprint(modsDir);
    const remoteMods = resolved.mods && Array.isArray(resolved.mods.list) ? resolved.mods : null;
    client.mods = {
      remoteCount: remoteMods ? remoteMods.count : 0,
      localCount: localMods ? localMods.count : 0,
      diff: remoteMods && localMods ? diffMods(remoteMods, localMods) : null,
      remoteHash: remoteMods ? remoteMods.hash : '',
      localHash: localMods ? localMods.hash : '',
    };
  }

  // 直连优先：解析到的端点先探一遍
  const best = await probeEndpoints(client.endpoints);
  if (best) {
    client.mode = 'direct';
    client.directTarget = best;
    client.latency = best.ms;
  }

  const server = net.createServer(async (local) => {
    local.setNoDelay(true);
    client.total += 1;
    client.active += 1;
    emit('relay-status', snapshot());
    let remote = null;
    try {
      if (client.mode === 'direct' && client.directTarget) {
        try {
          remote = await dialDirect(client);
        } catch (_) {
          // 直连失败立刻回落到中继，保证这次连接能通
          client.mode = 'relay';
          client.switched = 'relay';
          client.lastError = '直连失败，已回落到中继';
          emit('relay-log', { line: '直连失败，本条连接改走中继', stream: 'error' });
          remote = await dialRelay(client);
        }
      } else {
        remote = await dialRelay(client);
      }
    } catch (err) {
      client.lastError = err.message;
    }
    if (!remote) {
      client.active = Math.max(0, client.active - 1);
      client.lastError = client.lastError || '建立通道失败';
      try {
        local.destroy();
      } catch (_) {
        /* ignore */
      }
      emit('relay-status', snapshot());
      return;
    }
    pipePair(local, remote, client.bytes);
    const dec = () => {
      client.active = Math.max(0, client.active - 1);
      emit('relay-status', snapshot());
    };
    local.on('close', dec);
    remote.on('close', dec);
  });
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') client.lastError = err.message;
  });
  const candidates = [];
  for (let i = 0; i < 14; i += 1) candidates.push(25565 + i);
  client.localPort = await listenPreferred(server, candidates);
  client.server = server;
  state.client = client;

  // 立刻打一次信令 ping，中继模式下也能马上显示延迟
  send(signal, { op: 'ping', t: Date.now() });
  await new Promise((r) => setTimeout(r, 350));

  state.pingTimer = state.pingTimer || setInterval(tick, 3000);
  state.pingTimer.unref && state.pingTimer.unref();
  emit('relay-log', {
    line: `已进入房间 ${client.code}（${client.mode === 'direct' ? '直连' : '中继'}模式）`,
    stream: 'system',
  });
  emit('relay-status', snapshot());
  return clientSnapshot();
}

async function probeEndpoints(endpoints) {
  let best = null;
  for (const endpoint of endpoints) {
    const probe = await tcpTest(endpoint.host, endpoint.port, 2000);
    if (probe.ok && (!best || probe.ms < best.ms)) best = { ...endpoint, ms: probe.ms };
  }
  return best;
}

async function dialDirect(client) {
  const target = client.directTarget;
  return new Promise((resolve, reject) => {
    const socket = net.connect(target.port, target.host);
    socket.setNoDelay(true);
    const fail = (err) => {
      socket.destroy();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    socket.setTimeout(4000, () => fail(new Error('直连超时')));
    socket.once('connect', () => {
      socket.setTimeout(0);
      socket.removeListener('error', fail);
      resolve(socket);
    });
    socket.once('error', fail);
  });
}

async function dialRelay(client) {
  const socket = await connect(client.relay.host, client.relay.port, 6000);
  let ack = null;
  const reader = attachLineReader(socket, (msg) => {
    ack = msg;
  });
  send(socket, { op: 'connect', code: client.code });
  await waitFor(() => ack, 8000, '中继握手超时');
  const rest = reader.detach();
  if (ack.op !== 'ok') {
    try {
      socket.destroy();
    } catch (_) {
      /* ignore */
    }
    throw new Error(ack.message || '中继拒绝连接');
  }
  if (rest) socket.unshift(Buffer.from(rest, 'utf8'));
  return socket;
}

async function tick() {
  const client = state.client;
  if (!client) return;
  if (client.mode === 'direct' && client.directTarget) {
    const probe = await tcpTest(client.directTarget.host, client.directTarget.port, 2500);
    if (probe.ok) {
      client.latency = probe.ms;
      client.status = 'online';
      client.lost = 0;
      client.lastError = '';
    } else {
      client.lost += 1;
      client.latency = 0;
      client.status = client.lost >= 3 ? 'offline' : 'reconnecting';
      client.lastError = probe.error || '直连已中断';
      if (client.lost >= 3) await autoFallback(client);
    }
  } else if (client.signal && !client.signal.destroyed) {
    send(client.signal, { op: 'ping', t: Date.now() });
    if (client.status !== 'online') client.status = 'online';
  }
  emit('relay-status', snapshot());
}

async function autoFallback(client) {
  if (state.client !== client) return;
  try {
    const resolved = await resolveRoom(client.code, client.configOverride);
    client.endpoints = (resolved.endpoints || []).map(parseEndpoint).filter(Boolean);
    client.relay = { host: client.relay.host, port: resolved.relay.port || client.relay.port };
    const best = await probeEndpoints(client.endpoints);
    if (best) {
      client.directTarget = best;
      client.mode = 'direct';
      client.latency = best.ms;
      client.status = 'online';
      client.lost = 0;
      client.lastError = '';
      client.switched = 'direct-recovered';
      emit('relay-log', { line: '直连已恢复，继续使用直连模式', stream: 'system' });
    } else {
      client.directTarget = null;
      client.mode = 'relay';
      client.status = 'online';
      client.lost = 0;
      client.lastError = '';
      client.switched = 'relay';
      client.reconnects += 1;
      emit('relay-log', { line: '直连不可用，已自动切换到中继模式（游戏内需重新连接世界）', stream: 'error' });
    }
  } catch (err) {
    client.mode = 'relay';
    client.status = 'online';
    client.lost = 0;
    client.switched = 'relay';
    client.lastError = err.message;
    emit('relay-log', { line: `自动切换中继：${err.message}`, stream: 'error' });
  }
  emit('relay-status', snapshot());
}

async function switchMode(mode) {
  const client = state.client;
  if (!client) throw new Error('还没有加入房间');
  if (mode === 'relay') {
    client.mode = 'relay';
    client.directTarget = client.directTarget || null;
    client.switched = 'manual-relay';
    client.status = 'online';
    client.lost = 0;
    client.latency = 0;
    emit('relay-log', { line: '已手动切换到中继模式', stream: 'system' });
  } else if (mode === 'direct') {
    const best = await probeEndpoints(client.endpoints);
    if (!best) throw new Error('房主直连端点当前不可达，无法切回直连');
    client.directTarget = best;
    client.mode = 'direct';
    client.latency = best.ms;
    client.status = 'online';
    client.lost = 0;
    client.switched = 'manual-direct';
    emit('relay-log', { line: `已手动切换到直连（${best.text}）`, stream: 'system' });
  } else {
    throw new Error('未知模式');
  }
  emit('relay-status', snapshot());
  return clientSnapshot();
}

function listenPreferred(server, candidates) {
  return new Promise((resolve, reject) => {
    let index = 0;
    const tryListen = () => {
      if (index >= candidates.length) {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
        return;
      }
      const port = candidates[index];
      const onError = (err) => {
        server.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE') {
          index += 1;
          tryListen();
        } else {
          reject(err);
        }
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve(server.address().port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    };
    tryListen();
  });
}

function leave() {
  const client = state.client;
  if (!client) return false;
  state.client = null;
  try {
    client.reader.detach();
  } catch (_) {
    /* ignore */
  }
  try {
    client.signal.destroy();
  } catch (_) {
    /* ignore */
  }
  try {
    client.server.close();
  } catch (_) {
    /* ignore */
  }
  emit('relay-status', snapshot());
  return true;
}

function snapshot() {
  return {
    config: getConfig(),
    host: hostSnapshot(),
    client: clientSnapshot(),
  };
}

function dispose() {
  stopHost();
  leave();
  if (state.pingTimer) {
    clearInterval(state.pingTimer);
    state.pingTimer = null;
  }
}

module.exports = {
  setEmitter,
  setConfig,
  getConfig,
  startHost,
  stopHost,
  join,
  leave,
  switchMode,
  resolveRoom,
  listRooms,
  modsFingerprint,
  snapshot,
  dispose,
  randomCode,
  normalizeCode,
};
