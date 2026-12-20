'use strict';

/*
 * SSCL 中继服务器（可独立运行）
 *
 *   node app/core/relay-server.js --signal 25580 --relay 25581
 *
 * 协议：TCP + 换行分隔的 JSON（第一条消息用于握手，之后是原始字节流）
 *   信令端口：register / endpoints / tunnel / resolve / ping / rooms
 *   中继端口：connect
 */

const net = require('net');
const os = require('os');

const VERSION = require('./appinfo').VERSION;
const DEFAULT_SIGNAL_PORT = 25580;
const DEFAULT_RELAY_PORT = 25581;
const TUNNEL_WAIT_MS = 5000;

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

/* ------------------------------ 工具函数 ------------------------------ */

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
          log('收到无法解析的信令消息', line.slice(0, 120));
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

function pipePair(a, b, onBytes) {
  a.on('data', (chunk) => onBytes && onBytes('up', chunk.length));
  b.on('data', (chunk) => onBytes && onBytes('down', chunk.length));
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

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const info of nets[name] || []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address);
    }
  }
  return out;
}

/* ------------------------------ 服务主体 ------------------------------ */

function createRelayServer(options = {}) {
  const signalPort = Number(options.signalPort) || DEFAULT_SIGNAL_PORT;
  const relayPort = Number(options.relayPort) || DEFAULT_RELAY_PORT;
  const bindHost = options.host || '0.0.0.0';
  const rooms = new Map();

  function roomSnapshot(room) {
    return {
      code: room.code,
      name: room.name,
      endpoints: room.endpoints,
      players: room.players,
      idleTunnels: room.idle.size,
      bytes: { up: room.bytes.up, down: room.bytes.down },
      createdAt: room.createdAt,
      mcVersion: room.mcVersion || '',
      mods: room.mods ? { hash: room.mods.hash, count: room.mods.count } : null,
    };
  }

  /* ---------------------------- 信令服务 ---------------------------- */

  const signalServer = net.createServer((socket) => {
    socket.setNoDelay(true);
    let reader = null;

    const forget = () => {
      const code = socket.__room;
      if (!code) return;
      const room = rooms.get(code);
      if (!room) return;
      if (room.controller === socket) {
        rooms.delete(code);
        for (const tunnel of room.idle) {
          try {
            tunnel.destroy();
          } catch (_) {
            /* ignore */
          }
        }
        log(`房间下线 ${code}`);
      } else if (room.idle.delete(socket)) {
        /* 空闲隧道断开，顺势清理 */
      }
    };
    socket.on('close', forget);
    socket.on('error', forget);

    reader = attachLineReader(socket, (msg) => {
      if (msg.op === 'register') {
        const code = String(msg.code || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
        if (code.length < 4) {
          send(socket, { op: 'error', message: '房间码无效' });
          return;
        }
        const previous = rooms.get(code);
        if (previous && previous.controller && previous.controller !== socket) {
          send(previous.controller, { op: 'closed', message: '房间码已被新的开房请求占用' });
          try {
            previous.controller.destroy();
          } catch (_) {
            /* ignore */
          }
        }
        const room = {
          code,
          name: msg.name || 'SSCL 房间',
          endpoints: Array.isArray(msg.endpoints) ? msg.endpoints.filter(Boolean) : [],
          controller: socket,
          idle: new Set(),
          players: 0,
          bytes: { up: 0, down: 0 },
          createdAt: Date.now(),
          // 房间元数据：客户端据此提示版本/模组是否一致
          mcVersion: String(msg.mcVersion || ''),
          mods: msg.mods && Array.isArray(msg.mods.list) ? msg.mods : null,
        };
        rooms.set(code, room);
        socket.__room = code;
        send(socket, { op: 'registered', code, relayPort, serverVersion: VERSION });
        log(`房间注册 ${code}（${room.name}）端点 ${room.endpoints.join(', ') || '无'}`);
        return;
      }

      if (msg.op === 'endpoints') {
        const room = rooms.get(socket.__room);
        if (room) room.endpoints = Array.isArray(msg.endpoints) ? msg.endpoints.filter(Boolean) : room.endpoints;
        return;
      }

      if (msg.op === 'tunnel') {
        const code = String(msg.code || socket.__room || '').toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          send(socket, { op: 'error', message: '房间不存在' });
          socket.destroy();
          return;
        }
        socket.__room = code;
        socket.__tunnel = true;
        socket.__reader = reader;
        room.idle.add(socket);
        // 隧道已就绪，等待服务器派发 open
        send(socket, { op: 'ready' });
        return;
      }

      if (msg.op === 'resolve') {
        const code = String(msg.code || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
        const room = rooms.get(code);
        if (!room) {
          send(socket, { op: 'error', message: '房间不存在或房主已关闭房间' });
          return;
        }
        send(socket, {
          op: 'resolved',
          code: room.code,
          name: room.name,
          endpoints: room.endpoints,
          relay: { port: relayPort },
          players: room.players,
          idleTunnels: room.idle.size,
          createdAt: room.createdAt,
          mcVersion: room.mcVersion || '',
          mods: room.mods || null,
        });
        return;
      }

      if (msg.op === 'ping') {
        send(socket, { op: 'pong', t: msg.t, serverTime: Date.now() });
        return;
      }

      if (msg.op === 'rooms') {
        send(socket, { op: 'rooms', rooms: [...rooms.values()].map(roomSnapshot) });
      }
    });

    socket.on('close', () => {
      if (reader) reader.detach();
    });
  });

  /* ---------------------------- 中继服务 ---------------------------- */

  function firstIdleTunnel(room) {
    for (const tunnel of room.idle) {
      if (!tunnel.destroyed) return tunnel;
      room.idle.delete(tunnel);
    }
    return null;
  }

  async function waitForTunnel(room) {
    const deadline = Date.now() + TUNNEL_WAIT_MS;
    for (;;) {
      const tunnel = firstIdleTunnel(room);
      if (tunnel) return tunnel;
      if (Date.now() > deadline) return null;
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  const relayServer = net.createServer((player) => {
    player.setNoDelay(true);
    let reader = null;
    let settled = false;

    const reject = (message) => {
      if (settled) return;
      settled = true;
      send(player, { op: 'error', message });
      setTimeout(() => {
        try {
          player.destroy();
        } catch (_) {
          /* ignore */
        }
      }, 60);
    };

    reader = attachLineReader(player, async (msg) => {
      if (settled || msg.op !== 'connect') return;
      settled = true;
      const code = String(msg.code || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
      const room = rooms.get(code);
      const rest = reader.detach();
      reader = null;
      if (!room) {
        send(player, { op: 'error', message: '房间不存在或房主已关闭房间' });
        setTimeout(() => player.destroy(), 60);
        return;
      }
      const tunnel = await waitForTunnel(room);
      if (!tunnel) {
        send(player, { op: 'error', message: '房主中继通道已占满，请稍后重试' });
        setTimeout(() => player.destroy(), 60);
        return;
      }
      // 先把隧道切换成原始字节流，再通知房主拨号
      const tunnelReader = tunnel.__reader;
      const tunnelRest = tunnelReader ? tunnelReader.detach() : '';
      tunnel.__reader = null;
      send(player, { op: 'ok', mode: 'relay', serverTime: Date.now() });
      send(tunnel, { op: 'open' });
      if (tunnelRest) tunnel.write(tunnelRest);
      if (rest) tunnel.write(Buffer.from(rest, 'utf8'));
      room.players += 1;
      pipePair(player, tunnel, (dir, bytes) => {
        if (dir === 'up') room.bytes.up += bytes;
        else room.bytes.down += bytes;
      });
      log(`中继转发 ${code}（在线 ${room.players}）`);
    });

    player.on('close', () => {
      if (reader) reader.detach();
    });
    player.on('error', () => {});
    setTimeout(() => {
      if (!settled) reject('握手超时');
    }, 10000);
  });

  // 隧道 socket 上单独挂一个读取器，用于接收 open
  const startedAt = Date.now();
  return {
    rooms,
    async listen() {
      await new Promise((resolve, reject) => {
        signalServer.once('error', reject);
        signalServer.listen(signalPort, bindHost, resolve);
      });
      await new Promise((resolve, reject) => {
        relayServer.once('error', reject);
        relayServer.listen(relayPort, bindHost, resolve);
      });
      log(`SSCL 中继服务 ${VERSION} 已启动`);
      log(`信令端口 ${signalPort} / 中继端口 ${relayPort} / 绑定 ${bindHost}`);
      for (const ip of lanAddresses()) log(`局域网可用地址：${ip}（信令 ${signalPort}，中继 ${relayPort}）`);
      log(`就绪用时 ${Date.now() - startedAt} ms`);
      return { signalPort, relayPort };
    },
    close() {
      try {
        signalServer.close();
      } catch (_) {
        /* ignore */
      }
      try {
        relayServer.close();
      } catch (_) {
        /* ignore */
      }
      for (const room of rooms.values()) {
        try {
          room.controller.destroy();
        } catch (_) {
          /* ignore */
        }
        for (const tunnel of room.idle) {
          try {
            tunnel.destroy();
          } catch (_) {
            /* ignore */
          }
        }
      }
      rooms.clear();
    },
    snapshot() {
      return [...rooms.values()].map(roomSnapshot);
    },
  };
}

/* ------------------------------- 命令行 ------------------------------- */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--signal') out.signalPort = Number(argv[++i]);
    else if (arg === '--relay') out.relayPort = Number(argv[++i]);
    else if (arg === '--host') out.host = argv[++i];
    else if (arg === '--help') out.help = true;
  }
  return out;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('SSCL 中继服务器\n  node app/core/relay-server.js --signal 25580 --relay 25581 --host 0.0.0.0');
    process.exit(0);
  }
  const server = createRelayServer(args);
  server.listen().catch((err) => {
    console.error('中继服务启动失败：', err.message);
    process.exit(1);
  });
  process.on('SIGINT', () => {
    log('正在关闭中继服务…');
    server.close();
    process.exit(0);
  });
}

module.exports = { createRelayServer };
