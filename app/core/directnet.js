'use strict';

const net = require('net');
const dgram = require('dgram');
const http = require('http');
const os = require('os');

const DISCOVERY_PORT = 45619;
const APP_TAG = 'sscl-direct/1';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LEN = 10;

const state = {
  host: null,
  client: null,
  pingTimer: null,
};

// 记住上次开房端口，重开时优先复用
let lastHostPort = 0;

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

/* ------------------------------- 网络信息 ------------------------------- */

function localIPv4List() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const info of nets[name] || []) {
      if (info.family === 'IPv4' && !info.internal) out.push({ iface: name, address: info.address });
    }
  }
  return out;
}

function primaryIPv4() {
  const list = localIPv4List();
  const pick = list.find((i) => /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(i.address));
  return (pick || list[0] || { address: '127.0.0.1' }).address;
}

function tcpTest(host, port, timeout = 4000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const started = Date.now();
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

/* ------------------------------- 房间码 -------------------------------- */

function encodeCode(ip, port) {
  const parts = String(ip).split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error('无法编码的地址');
  }
  const buf = Buffer.alloc(6);
  parts.forEach((n, i) => buf.writeUInt8(n, i));
  buf.writeUInt16BE(Number(port) & 0xffff, 4);
  let bits = 0;
  let acc = 0;
  const chars = [];
  for (const byte of buf) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      chars.push(ALPHABET[(acc >> bits) & 31]);
    }
  }
  if (bits > 0) chars.push(ALPHABET[(acc << (5 - bits)) & 31]);
  return `${chars.slice(0, 5).join('')}-${chars.slice(5).join('')}`;
}

function normalizeCode(raw) {
  const clean = String(raw || '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V');
  return clean;
}

function decodeCode(raw) {
  const clean = normalizeCode(raw);
  if (clean.length !== CODE_LEN) throw new Error('房间码长度不对，应为 10 位');
  const bytes = [];
  let acc = 0;
  let bits = 0;
  for (const ch of clean) {
    const value = ALPHABET.indexOf(ch);
    if (value < 0) throw new Error(`房间码包含无效字符「${ch}」`);
    acc = (acc << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  if (bytes.length < 6) throw new Error('房间码无效');
  const ip = bytes.slice(0, 4).join('.');
  const port = (bytes[4] << 8) | bytes[5];
  const first = bytes[0];
  if (first === 0) throw new Error('房间码无效（地址不可用）');
  if (port < 1024) throw new Error('房间码无效（端口异常）');
  return { ip, port, code: `${clean.slice(0, 5)}-${clean.slice(5)}` };
}

/* --------------------------------- UPnP -------------------------------- */

function httpGet(url, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        text += c;
      });
      res.on('end', () => resolve(text));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

function ssdpDiscover(timeout = 2200) {
  return new Promise((resolve) => {
    const locations = new Set();
    const socket = dgram.createSocket('udp4');
    const message = Buffer.from(
      'M-SEARCH * HTTP/1.1\r\n' +
        'HOST: 239.255.255.250:1900\r\n' +
        'MAN: "ssdp:discover"\r\n' +
        'MX: 2\r\n' +
        'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n',
    );
    const done = () => {
      try {
        socket.close();
      } catch (_) {
        /* ignore */
      }
      resolve([...locations]);
    };
    socket.on('message', (msg) => {
      const text = msg.toString('utf8');
      const match = text.match(/LOCATION:\s*(\S+)/i);
      if (match) locations.add(match[1].trim());
    });
    socket.on('error', done);
    socket.bind(() => {
      try {
        socket.send(message, 0, message.length, 1900, '239.255.255.250');
      } catch (_) {
        done();
      }
    });
    setTimeout(done, timeout);
  });
}

function pickTag(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i'));
  return match ? match[1].trim() : '';
}

async function findGateway() {
  const locations = await ssdpDiscover();
  for (const location of locations) {
    try {
      const xml = await httpGet(location);
      const devices = xml.split(/<service>/i).slice(1);
      for (const block of devices) {
        const type = pickTag(block, 'serviceType');
        if (!/WANIPConnection|WANPPPConnection/i.test(type)) continue;
        const control = pickTag(block, 'controlURL');
        if (!control) continue;
        const url = new URL(control, location);
        const base = new URL(location);
        const baseUrl = `http://${base.host}${url.pathname}`;
        return { serviceType: type, controlUrl: baseUrl, location };
      }
    } catch (_) {
      /* 尝试下一个设备 */
    }
  }
  return null;
}

function soap(controlUrl, serviceType, action, body, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const envelope =
      '<?xml version="1.0"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      `<s:Body><u:${action} xmlns:u="${serviceType}">${body}</u:${action}></s:Body></s:Envelope>`;
    const url = new URL(controlUrl);
    const req = http.request(
      {
        host: url.hostname,
        port: url.port || 80,
        path: url.pathname,
        method: 'POST',
        timeout,
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          'Content-Length': Buffer.byteLength(envelope),
          SOAPAction: `"${serviceType}#${action}"`,
          Connection: 'close',
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          text += c;
        });
        res.on('end', () => {
          if (res.statusCode === 200) resolve(text);
          else reject(new Error(text.match(/<errorDescription>([^<]*)/i)?.[1] || `HTTP ${res.statusCode}`));
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('UPnP 请求超时')));
    req.on('error', reject);
    req.write(envelope);
    req.end();
  });
}

async function upnpMapPort(internalPort, internalIp, description) {
  const gateway = await findGateway();
  if (!gateway) throw new Error('网络中未发现支持 UPnP 的路由器');
  const external = await soap(
    gateway.controlUrl,
    gateway.serviceType,
    'GetExternalIPAddress',
    '<NewRemoteHost></NewRemoteHost>',
  );
  const externalIp = pickTag(external, 'NewExternalIPAddress');
  if (!externalIp || /^0\.0\.0\.0$/.test(externalIp)) throw new Error('路由器未获取到公网地址');
  await soap(
    gateway.controlUrl,
    gateway.serviceType,
    'AddPortMapping',
    '<NewRemoteHost></NewRemoteHost>' +
      `<NewExternalPort>${internalPort}</NewExternalPort>` +
      '<NewProtocol>TCP</NewProtocol>' +
      `<NewInternalPort>${internalPort}</NewInternalPort>` +
      `<NewInternalClient>${internalIp}</NewInternalClient>` +
      '<NewEnabled>1</NewEnabled>' +
      `<NewPortMappingDescription>${description}</NewPortMappingDescription>` +
      '<NewLeaseDuration>0</NewLeaseDuration>',
  );
  return { externalIp, controlUrl: gateway.controlUrl, serviceType: gateway.serviceType };
}

async function upnpUnmapPort(port) {
  if (!state.host || !state.host.upnp) return false;
  try {
    const { controlUrl, serviceType } = state.host.upnp;
    await soap(
      controlUrl,
      serviceType,
      'DeletePortMapping',
      `<NewRemoteHost></NewRemoteHost><NewExternalPort>${port}</NewExternalPort><NewProtocol>TCP</NewProtocol>`,
    );
    return true;
  } catch (_) {
    return false;
  }
}

/* ------------------------------ 隧道监听 -------------------------------- */

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function listenPreferred(server, candidates, host) {
  for (const port of candidates) {
    try {
      return await listen(server, port, host);
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
    }
  }
  return listen(server, 0, host);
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

/* -------------------------------- 房主端 -------------------------------- */

function hostSnapshot() {
  if (!state.host) return null;
  const h = state.host;
  return {
    code: h.code,
    lanCode: h.lanCode,
    publicEndpoint: h.publicEndpoint,
    lanEndpoint: h.lanEndpoint,
    port: h.port,
    mcPort: h.mcPort,
    name: h.name,
    upnp: h.upnp ? { externalIp: h.upnp.externalIp } : null,
    upnpError: h.upnpError,
    clients: h.active,
    totalConnections: h.total,
    bytes: { up: h.bytes.up, down: h.bytes.down },
    startedAt: h.startedAt,
  };
}

async function startHost({ mcPort = 25565, nickname = '', useUpnp = true } = {}) {
  stopHost();
  const lanIp = primaryIPv4();
  const counters = { up: 0, down: 0 };
  const host = {
    mcPort: Number(mcPort) || 25565,
    name: nickname || `${os.hostname()} 的房间`,
    active: 0,
    total: 0,
    bytes: counters,
    startedAt: Date.now(),
    server: null,
    socket: null,
    sockets: new Set(),
    timer: null,
    upnp: null,
    upnpError: '',
  };

  const server = net.createServer((client) => {
    host.total += 1;
    host.active += 1;
    const remote = net.connect(host.mcPort, '127.0.0.1');
    remote.setNoDelay(true);
    client.setNoDelay(true);
    host.sockets.add(client);
    host.sockets.add(remote);
    const forget = () => {
      host.sockets.delete(client);
      host.sockets.delete(remote);
    };
    client.once('close', forget);
    remote.once('close', forget);
    pipePair(client, remote, counters);
    const dec = () => {
      host.active = Math.max(0, host.active - 1);
      emit('direct-status', snapshot());
    };
    client.on('close', dec);
    emit('direct-status', snapshot());
  });
  server.on('error', (err) => emit('direct-log', { line: `隧道监听错误: ${err.message}`, stream: 'error' }));
  host.server = server;
  // 优先复用上次的端口，保证重新开房后房间码不变，好友无需换码
  host.port = await listenPreferred(server, [...new Set([lastHostPort, 0])], '0.0.0.0');
  lastHostPort = host.port;
  host.lanEndpoint = `${lanIp}:${host.port}`;
  host.code = encodeCode(lanIp, host.port);
  host.lanCode = host.code;

  if (useUpnp) {
    try {
      const result = await upnpMapPort(host.port, lanIp, 'SSCL DirectNet');
      host.upnp = result;
      host.publicEndpoint = `${result.externalIp}:${host.port}`;
      host.code = encodeCode(result.externalIp, host.port);
    } catch (err) {
      host.upnpError = err.message;
      emit('direct-log', { line: `UPnP 自动映射失败：${err.message}`, stream: 'system' });
    }
  }

  // 局域网广播：同一网络的好友无需输入任何地址即可看到房间
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  socket.on('error', () => {});
  socket.bind(() => {
    try {
      socket.setBroadcast(true);
    } catch (_) {
      /* ignore */
    }
  });
  host.socket = socket;
  const announce = () => {
    const payload = Buffer.from(
      JSON.stringify({
        app: APP_TAG,
        code: host.code,
        lanCode: host.lanCode,
        name: host.name,
        ip: lanIp,
        port: host.port,
        mcPort: host.mcPort,
        ts: Date.now(),
      }),
    );
    const targets = new Set(['255.255.255.255']);
    for (const item of localIPv4List()) {
      const parts = item.address.split('.');
      parts[3] = '255';
      targets.add(parts.join('.'));
    }
    for (const target of targets) {
      socket.send(payload, 0, payload.length, DISCOVERY_PORT, target, () => {});
    }
  };
  announce();
  host.timer = setInterval(announce, 2000);

  state.host = host;
  emit('direct-host', { host: hostSnapshot() });
  emit('direct-status', snapshot());
  return hostSnapshot();
}

function stopHost() {
  const host = state.host;
  if (!host) return false;
  if (host.timer) clearInterval(host.timer);
  // 主动断开已有隧道连接，让加入端真实感知到房间已关闭
  if (host.sockets) {
    for (const sock of host.sockets) {
      try {
        sock.destroy();
      } catch (_) {
        /* ignore */
      }
    }
    host.sockets.clear();
  }
  if (host.socket) {
    try {
      host.socket.close();
    } catch (_) {
      /* ignore */
    }
  }
  if (host.server) {
    try {
      host.server.close();
    } catch (_) {
      /* ignore */
    }
  }
  if (host.upnp) upnpUnmapPort(host.port);
  state.host = null;
  emit('direct-host', { host: null });
  emit('direct-status', snapshot());
  return true;
}

/* -------------------------------- 加入端 -------------------------------- */

function clientSnapshot() {
  if (!state.client) return null;
  const c = state.client;
  return {
    code: c.code,
    target: `${c.remoteIp}:${c.remotePort}`,
    localAddress: c.localPort ? `127.0.0.1:${c.localPort}` : '',
    status: c.status,
    latency: c.latency,
    lost: c.lost,
    reconnectCount: c.reconnects,
    active: c.active,
    totalConnections: c.total,
    bytes: { up: c.bytes.up, down: c.bytes.down },
    lastError: c.lastError,
    startedAt: c.startedAt,
  };
}

function stopPing() {
  if (state.pingTimer) {
    clearInterval(state.pingTimer);
    state.pingTimer = null;
  }
}

async function join({ code } = {}) {
  leave();
  const target = decodeCode(code);
  const probe = await tcpTest(target.ip, target.port, 5000);
  if (!probe.ok) {
    throw new Error(`无法连接到房主 ${target.ip}:${target.port}（${probe.error || '连接失败'}），请确认房主已开房且端口已放行`);
  }

  const counters = { up: 0, down: 0 };
  const client = {
    code: target.code,
    remoteIp: target.ip,
    remotePort: target.port,
    status: 'online',
    latency: probe.ms,
    lost: 0,
    reconnects: 0,
    active: 0,
    total: 0,
    bytes: counters,
    lastError: '',
    startedAt: Date.now(),
    server: null,
    localPort: 0,
    closing: false,
  };

  const server = net.createServer(async (local) => {
    client.total += 1;
    client.active += 1;
    local.setNoDelay(true);
    emit('direct-status', snapshot());
    let remote = null;
    for (let attempt = 1; attempt <= 3 && !remote; attempt += 1) {
      remote = await new Promise((resolve) => {
        const sock = net.connect(client.remotePort, client.remoteIp);
        const fail = () => {
          sock.destroy();
          resolve(null);
        };
        sock.setTimeout(4000, fail);
        sock.once('connect', () => {
          sock.setTimeout(0);
          sock.removeListener('error', fail);
          sock.removeListener('timeout', fail);
          resolve(sock);
        });
        sock.once('error', fail);
      });
      if (!remote && attempt < 3) {
        client.reconnects += 1;
        client.status = 'reconnecting';
        emit('direct-status', snapshot());
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
    if (!remote) {
      client.lastError = '隧道重连失败，房主可能已关闭房间';
      client.active = Math.max(0, client.active - 1);
      client.status = 'offline';
      emit('direct-status', snapshot());
      try {
        local.destroy();
      } catch (_) {
        /* ignore */
      }
      return;
    }
    remote.setNoDelay(true);
    client.status = 'online';
    client.lastError = '';
    pipePair(local, remote, counters);
    const dec = () => {
      client.active = Math.max(0, client.active - 1);
      emit('direct-status', snapshot());
    };
    local.on('close', dec);
  });
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') client.lastError = err.message;
  });
  client.server = server;
  const candidates = [];
  for (let i = 0; i < 14; i += 1) candidates.push(25565 + i);
  client.localPort = await listenPreferred(server, candidates, '127.0.0.1');
  state.client = client;

  stopPing();
  const ping = async () => {
    if (!state.client) return;
    const c = state.client;
    const result = await tcpTest(c.remoteIp, c.remotePort, 3000);
    if (result.ok) {
      c.latency = result.ms;
      if (c.status === 'offline' || c.status === 'reconnecting') {
        c.status = 'online';
        // 从异常状态恢复记一次重连，面板才有真实的重连次数
        if (c.lost > 0) c.reconnects += 1;
      }
      c.lost = 0;
    } else {
      c.lost += 1;
      c.latency = 0;
      if (c.lost === 1) c.status = 'reconnecting';
      if (c.lost >= 3) {
        c.status = 'offline';
        c.lastError = result.error || '与房主的连接已中断';
      }
    }
    emit('direct-status', snapshot());
  };
  state.pingTimer = setInterval(ping, 3000);
  emit('direct-status', snapshot());
  return clientSnapshot();
}

function leave() {
  stopPing();
  const client = state.client;
  if (!client) return false;
  state.client = null;
  try {
    client.server.close();
  } catch (_) {
    /* ignore */
  }
  emit('direct-status', snapshot());
  return true;
}

/* ------------------------------ 局域网发现 ------------------------------ */

function discover(timeout = 2600) {
  return new Promise((resolve) => {
    const rooms = new Map();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const finish = async () => {
      try {
        socket.close();
      } catch (_) {
        /* ignore */
      }
      const list = [...rooms.values()];
      await Promise.all(
        list.map(async (room) => {
          const probe = await tcpTest(room.ip, room.port, 1200);
          room.reachable = probe.ok;
          room.latency = probe.ms || 0;
        }),
      );
      resolve(list.filter((room) => room.reachable));
    };
    socket.on('message', (msg, rinfo) => {
      try {
        const data = JSON.parse(msg.toString('utf8'));
        if (data.app !== APP_TAG || !data.code) return;
        rooms.set(data.code, {
          code: data.code,
          lanCode: data.lanCode || data.code,
          name: data.name || '未命名房间',
          ip: rinfo.address,
          hostIp: data.ip,
          port: data.port,
          mcPort: data.mcPort,
          ts: data.ts,
        });
      } catch (_) {
        /* 忽略非法广播 */
      }
    });
    socket.on('error', () => {});
    socket.bind({ port: DISCOVERY_PORT, address: '0.0.0.0', exclusive: false }, () => {
      try {
        socket.setBroadcast(true);
      } catch (_) {
        /* ignore */
      }
    });
    setTimeout(finish, timeout);
  });
}

// 监听 Minecraft 自身的局域网广播（UDP 4445），可直接取到开放世界的端口
function scanLanWorlds(timeout = 2400) {
  return new Promise((resolve) => {
    const worlds = new Map();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const finish = () => {
      try {
        socket.close();
      } catch (_) {
        /* ignore */
      }
      resolve([...worlds.values()]);
    };
    socket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      const motd = text.match(/\[MOTD\]([\s\S]*?)\[\/MOTD\]/);
      const ad = text.match(/\[AD\]([\s\S]*?)\[\/AD\]/);
      if (!ad) return;
      const port = Number(ad[1]);
      if (!port) return;
      worlds.set(`${rinfo.address}:${port}`, {
        motd: (motd ? motd[1] : '局域网世界').replace(/§./g, '').trim(),
        port,
        host: rinfo.address,
      });
    });
    socket.on('error', () => {});
    socket.bind({ port: 4445, address: '0.0.0.0', exclusive: false }, () => {
      try {
        socket.setBroadcast(true);
      } catch (_) {
        /* ignore */
      }
    });
    setTimeout(finish, timeout);
  });
}

function snapshot() {
  return {
    host: hostSnapshot(),
    client: clientSnapshot(),
    ips: localIPv4List(),
  };
}

function dispose() {
  stopHost();
  leave();
}

module.exports = {
  setEmitter,
  startHost,
  stopHost,
  join,
  leave,
  discover,
  scanLanWorlds,
  snapshot,
  localIPv4List,
  primaryIPv4,
  dispose,
};
