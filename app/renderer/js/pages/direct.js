import { call } from '../api.js';
import { $, icon, esc, toast, copyText, fmtBytes } from '../ui.js';

const state = {
  tab: 'create',
  status: null,
  worlds: [],
  rooms: [],
  scanning: false,
  discovering: false,
  logs: [],
};

let root = null;
let ctxRef = null;

export async function mount(container, ctx) {
  root = container;
  ctxRef = ctx;
  const settings = await call('settings:get');
  state.config = (settings.linkup && settings.linkup.direct) || { nickname: '', mcPort: 25565, lastCode: '' };
  state.relayCfg = (settings.linkup && settings.linkup.relay) || { host: '', signalPort: 25580, relayPort: 25581 };
  state.relay = null;
  state.relayHost = null;
  state.relayClient = null;
  state.__hostKey = undefined;
  state.__clientKey = undefined;
  state.logs = [];
  renderShell();
  try {
    applyStatus(await call('direct:status'));
  } catch (_) {
    /* 状态获取失败不影响页面 */
  }
  try {
    applyRelay(await call('relay:status'));
  } catch (_) {
    /* 中继未配置时忽略 */
  }
  if (state.config.lastCode) {
    const input = $('#dCode', root);
    if (input) input.value = state.config.lastCode;
  }
  // 从 sscl:// 邀请链接进来时直接切到加入页并预填房间码
  const inviteCode = ctx && ctx.params && ctx.params.code;
  if (inviteCode) {
    switchTab('join');
    const input = $('#dCode', root);
    if (input) input.value = inviteCode;
    state.inviteCode = inviteCode;
    pushLog(`已从邀请链接带入房间码 ${inviteCode}，点「加入房间」即可`, 'system');
  }
  return {
    onEvent(event) {
      handleEvent(event);
    },
    destroy() {},
  };
}

function handleEvent(event) {
  if (!event || !event.type) return;
  if (event.type === 'direct-status') {
    applyStatus({ ...(state.status || {}), host: event.host, client: event.client });
    return;
  }
  if (event.type === 'direct-log') {
    pushLog(event.line, event.stream);
    return;
  }
  if (event.type === 'relay-status') {
    applyRelay({ config: event.config, host: event.host, client: event.client });
    return;
  }
  if (event.type === 'relay-log') {
    pushLog(event.line, event.stream);
  }
}

/* --------------------------------- 骨架 --------------------------------- */

function renderShell() {
  root.innerHTML = `
    <div class="page-head">
      <div class="mode-tabs">
        <button class="active">直连星空（自研）</button>
        <button data-goto="linkup">其他联机方式</button>
      </div>
      <div class="head-row" style="margin-top:12px">
        <div class="grow">
          <h1>联机 · 直连星空</h1>
          <p class="page-sub">开房拿到房间码，好友输入即可连上。局域网/已映射端口走直连优先，连不通自动回落到中继，跨省也能进；面板实时显示直连或中继模式与延迟。</p>
        </div>
        <div class="row" style="gap:8px;padding-top:6px" id="dHeadPills"></div>
      </div>
    </div>

    <div class="toolbar" style="margin-top:16px">
      <div class="tabs" id="dTabs">
        <button data-tab="create" class="active">创建房间</button>
        <button data-tab="join">加入房间</button>
      </div>
      <div class="grow"></div>
      <span class="text-xs muted" id="dIpInfo"></span>
    </div>

    <section id="dCreate" class="detail-layout">
      <div class="panel pad">
        <div class="section-title" style="margin-top:0">开房设置</div>
        <div class="form-grid">
          <div class="field full">
            <label>房间名称</label>
            <input class="input" id="dName" placeholder="例如：星空生存小屋">
          </div>
          <div class="field">
            <label>游戏端口</label>
            <input class="input" id="dMcPort" value="25565" placeholder="25565">
          </div>
          <div class="field">
            <label>端口映射</label>
            <div class="row" style="height:32px;gap:8px">
              <div class="switch on" id="dUpnp"></div>
              <span class="text-xs muted">自动申请公网映射</span>
            </div>
          </div>
          <div class="field full">
            <label>中继服务器（跨省联机用，留空只用直连码）</label>
            <div class="row" style="gap:8px">
              <input class="input grow" id="dRelayHost" placeholder="中继服务器 IP 或域名，例如 relay.example.com">
              <input class="input" id="dRelaySignal" style="width:104px" placeholder="信令端口">
              <input class="input" id="dRelayPort" style="width:104px" placeholder="中继端口">
              <button class="btn ghost" id="dRelaySave">${icon('save')}保存</button>
            </div>
            <p class="text-xs muted" style="margin-top:6px;line-height:1.7">
              服务端启动命令：<span class="mono">node app/core/relay-server.js --signal 25580 --relay 25581</span>，默认信令 25580 / 中继 25581。
            </p>
          </div>
        </div>
        <div class="inline-actions" style="margin-top:14px">
          <button class="btn ghost" id="dScanWorlds">${icon('wifi')}检测局域网世界</button>
          <button class="btn primary" id="dStartHost">${icon('play')}开房</button>
        </div>
        <div id="dWorldBox" class="mt-14"></div>
        <div class="step-list" style="margin-top:16px">
          <div class="step-item"><span class="idx">1</span><span>在游戏里按 <b>Esc → 对局域网开放</b>，聊天栏会显示开放端口。</span></div>
          <div class="step-item"><span class="idx">2</span><span>把端口填到上面（点「检测局域网世界」可以自动识别），点开房。</span></div>
          <div class="step-item"><span class="idx">3</span><span>把房间码发给好友；同一网络的好友会自动看到你的房间。</span></div>
        </div>
      </div>
      <div class="panel pad" id="dHostBox">
        <div class="section-title" style="margin-top:0">房间状态</div>
        <div class="empty">${icon('link')}<div>还没有开房</div></div>
      </div>
    </section>

    <section id="dJoin" class="detail-layout hidden">
      <div class="panel pad">
        <div class="section-title" style="margin-top:0">输入房间码</div>
        <div class="field">
          <label>房间码</label>
          <input class="input mono selectable" id="dCode" placeholder="ABCDE-FGHJK" maxlength="11" style="font-size:15px;letter-spacing:2px;height:40px">
        </div>
        <div class="inline-actions" style="margin-top:14px">
          <button class="btn primary" id="dJoin">${icon('link')}加入房间</button>
          <button class="btn ghost" id="dDiscover">${icon('search')}扫描附近房间</button>
          <button class="btn ghost" id="dLobby">${icon('server')}房间大厅</button>
        </div>
        <div id="dLobbyBox" class="mt-14"></div>
        <div id="dRooms" class="mt-14"></div>
        <div class="step-list" style="margin-top:16px">
          <div class="step-item"><span class="idx">1</span><span>连接成功后本机会出现一个 <b>127.0.0.1:端口</b> 的入口。</span></div>
          <div class="step-item"><span class="idx">2</span><span>在游戏里「多人游戏 → 直接连接」粘贴该地址，或点「写入服务器列表」。</span></div>
        </div>
      </div>
      <div class="panel pad" id="dClientBox">
        <div class="section-title" style="margin-top:0">连接状态</div>
        <div class="empty">${icon('wifi')}<div>还没有加入房间</div></div>
      </div>
    </section>

    <div class="panel" style="margin-top:16px">
      <div class="panel-head"><h3>直连日志</h3><div class="grow"></div><button class="btn sm ghost" id="dClearLog">清空</button></div>
      <div class="console" id="dLog" style="height:130px;margin:12px 16px 16px"></div>
    </div>
  `;

  $('#dName', root).value = state.config.nickname || '';
  $('#dMcPort', root).value = state.config.mcPort || 25565;
  $('#dRelayHost', root).value = state.relayCfg.host || '';
  $('#dRelaySignal', root).value = state.relayCfg.signalPort || 25580;
  $('#dRelayPort', root).value = state.relayCfg.relayPort || 25581;
  bind();
}

function bind() {
  const toLinkup = root.querySelector('[data-goto="linkup"]');
  if (toLinkup) toLinkup.addEventListener('click', () => ctxRef.navigate('linkup'));

  root.querySelectorAll('#dTabs button').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  const upnp = $('#dUpnp', root);
  upnp.addEventListener('click', () => upnp.classList.toggle('on'));

  $('#dCode', root).addEventListener('input', (e) => {
    const clean = e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 10);
    // 10 位是直连码（5-5 分组），6 位左右是通用码；只有直连码才插入分隔符
    e.target.value = clean.length === 10 ? `${clean.slice(0, 5)}-${clean.slice(5)}` : clean;
  });
  $('#dCode', root).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinRoom();
  });

  $('#dStartHost', root).addEventListener('click', startHost);
  $('#dScanWorlds', root).addEventListener('click', scanWorlds);
  $('#dDiscover', root).addEventListener('click', discoverRooms);
  $('#dLobby', root).addEventListener('click', loadLobby);
  $('#dJoin', root).addEventListener('click', joinRoom);
  $('#dRelaySave', root).addEventListener('click', saveRelayConfig);
  $('#dClearLog', root).addEventListener('click', () => {
    state.logs = [];
    $('#dLog', root).innerHTML = '';
  });
}

function switchTab(tab) {
  state.tab = tab;
  root.querySelectorAll('#dTabs button').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  $('#dCreate', root).classList.toggle('hidden', tab !== 'create');
  $('#dJoin', root).classList.toggle('hidden', tab !== 'join');
}

/* -------------------------------- 状态渲染 ------------------------------- */

function applyRelay(snapshot) {
  if (!snapshot) return;
  state.relay = snapshot;
  state.relayHost = snapshot.host || null;
  state.relayClient = snapshot.client || null;
  if (snapshot.config) state.relayCfg = snapshot.config;
  applyStatus({ ...(state.status || { ips: [] }), host: state.host, client: state.client });
}

function applyStatus(status) {
  if (!status) return;
  state.status = status;
  state.host = status.host || null;
  state.client = status.client || null;

  const pills = [];
  if (state.host || state.relayHost) pills.push('<span class="pill on">房间已开启</span>');
  else if (state.client || state.relayClient) pills.push('<span class="pill on">已连接</span>');
  else pills.push('<span class="pill">未联机</span>');
  const activeClient = state.relayClient || state.client;
  if (activeClient && activeClient.latency) pills.push(`<span class="pill">${activeClient.latency} ms</span>`);
  if (state.relayClient) {
    pills.push(
      `<span class="pill ${state.relayClient.mode === 'direct' ? 'on' : ''}">${state.relayClient.mode === 'direct' ? '直连模式' : '中继模式'}</span>`,
    );
  }
  $('#dHeadPills', root).innerHTML = pills.join('');
  $('#dIpInfo', root).textContent = (status.ips || []).map((i) => i.address).join(' · ') || '未连接网络';

  const hostKey = `${state.host ? `${state.host.code}|${state.host.port}` : 'none'}#${state.relayHost ? state.relayHost.code : 'none'}`;
  if (hostKey !== state.__hostKey) {
    state.__hostKey = hostKey;
    renderHostBox();
  } else {
    updateHostStats();
  }

  const relayClient = state.relayClient;
  const clientKey = relayClient
    ? `relay|${relayClient.code}|${relayClient.localAddress}`
    : state.client
      ? `direct|${state.client.code}|${state.client.localAddress}`
      : 'none';
  if (clientKey !== state.__clientKey) {
    state.__clientKey = clientKey;
    renderClientBox();
  } else {
    updateClientStats();
  }

  if (!state.host && !state.relayHost && (state.client || state.relayClient)) switchTab('join');
}

// 邀请文案：房间码 + 可点击的 sscl:// 链接，好友点开就会打开启动器并带入房间码
function inviteText(host) {
  const lines = [`【SSCL 联机邀请】${host.name || '我的房间'}`];
  lines.push(`房间码：${host.code}`);
  lines.push(`邀请链接：sscl://join?code=${host.code}`);
  if (host.mcVersion) lines.push(`游戏版本：${host.mcVersion}`);
  if (host.mods) lines.push(`模组数量：${host.mods.count} 个（版本不一致会被提示）`);
  lines.push('已经在游戏里「对局域网开放」了，点链接或在 SSCL 里粘贴房间码就能进。');
  return lines.join('\n');
}

function updateHostStats() {  const box = $('#dHostStats', root);
  if (!box) return;
  const h = state.host;
  const r = state.relayHost;
  const rows = [];
  if (h) {
    rows.push(`<div class="kv"><span>直连在线</span><span>${h.clients} 人 / 累计 ${h.totalConnections}</span></div>`);
    rows.push(`<div class="kv"><span>直连流量</span><span>↑ ${fmtBytes(h.bytes.up)} · ↓ ${fmtBytes(h.bytes.down)}</span></div>`);
    rows.push(`<div class="kv"><span>映射状态</span><span>${esc(h.upnp ? '公网端口已映射' : h.upnpError || '仅局域网可用')}</span></div>`);
  }
  if (r) {
    rows.push(`<div class="kv"><span>中继在线</span><span>${r.players} 人 / 累计 ${r.totalConnections}</span></div>`);
    rows.push(`<div class="kv"><span>中继隧道</span><span>空闲 ${r.idleTunnels} 条 · 延迟 ${r.latency || '—'} ms</span></div>`);
    rows.push(`<div class="kv"><span>中继流量</span><span>↑ ${fmtBytes(r.bytes.up)} · ↓ ${fmtBytes(r.bytes.down)}</span></div>`);
  }
  box.innerHTML = rows.join('');
}

function renderHostBox() {
  const box = $('#dHostBox', root);
  if (!box) return;
  const h = state.host;
  const r = state.relayHost;
  if (!h && !r) {
    box.innerHTML = `
      <div class="section-title" style="margin-top:0">房间状态</div>
      <div class="empty">${icon('link')}<div>还没有开房</div></div>`;
    return;
  }
  box.innerHTML = `
    <div class="section-title" style="margin-top:0">房间状态</div>
    ${r ? `<div class="text-xs muted">通用房间码（中继信令，跨省可用）</div>
    <div class="room-code small" id="dRelayCode">${esc(r.code)}</div>
    <div class="inline-actions" style="margin-top:8px">
      <button class="btn sm" data-copy-relay>${icon('copy')}复制通用码</button>
      <button class="btn sm" data-copy-invite>${icon('link')}复制邀请链接</button>
      <span class="tag">中继 ${esc(r.relay.host)}:${r.relay.signalPort}</span>
    </div>
    <div class="kv"><span>房间人数</span><span>${r.players} 人在线</span></div>
    ${r.mods ? `<div class="kv"><span>房间模组</span><span>${r.mods.count} 个 · 指纹 ${esc(r.mods.hash.slice(0, 6))}</span></div>` : `<div class="kv"><span>房间模组</span><span>未读到模组目录（不影响联机）</span></div>`}
    ${r.mcVersion ? `<div class="kv"><span>房间版本</span><span>${esc(r.mcVersion)}</span></div>` : ''}` : `<div class="text-xs muted">未配置中继服务器，只能使用下面的直连码</div>`}
    ${h ? `<div class="text-xs muted" style="margin-top:12px">直连房间码（同网络 / 已映射端口时最快）</div>
    <div class="room-code small" id="dHostCode" style="margin-top:4px">${esc(h.code)}</div>
    <div class="inline-actions" style="margin-top:8px">
      <button class="btn sm ghost" data-copy-code>${icon('copy')}复制直连码</button>
      <button class="btn sm ghost" data-copy-lan>${icon('copy')}复制局域网码</button>
    </div>` : ''}
    <div class="inline-actions" style="margin-top:10px">
      <div class="grow"></div>
      <button class="btn sm ghost" data-stop-host style="color:#ff9d9d">${icon('stop')}关闭房间</button>
    </div>
    <div id="dHostStats" style="margin-top:10px"></div>
    ${h ? `<div class="kv"><span>本机地址</span><span class="mono">${esc(h.lanEndpoint)}</span></div>
    <div class="kv"><span>世界端口</span><span class="mono">127.0.0.1:${h.mcPort}</span></div>
    ${h.publicEndpoint ? `<div class="kv"><span>公网入口</span><span class="mono">${esc(h.publicEndpoint)}</span></div>` : ''}` : ''}
    <div class="hint" style="margin-top:10px;font-size:10.5px;color:rgba(255,255,255,.32);line-height:1.7">
      ${r ? '通用码由中继服务解析：好友加入时会先尝试直连你的地址，不通再自动走中继转发，双方都不需要公网 IP。' : '路由器未自动映射端口：同一 Wi-Fi / 局域网内可直接加入；跨网络需要中继服务器。'}
    </div>
  `;
  updateHostStats();
  const copyRelay = box.querySelector('[data-copy-relay]');
  if (copyRelay) copyRelay.addEventListener('click', () => copyText(r.code));
  const copyInvite = box.querySelector('[data-copy-invite]');
  if (copyInvite) {
    copyInvite.addEventListener('click', () => {
      copyText(inviteText(r));
      toast('邀请链接已复制，直接发给好友即可', 'ok', 3200);
    });
  }
  const copyCode = box.querySelector('[data-copy-code]');
  if (copyCode) copyCode.addEventListener('click', () => copyText(h.code));
  const copyLan = box.querySelector('[data-copy-lan]');
  if (copyLan) copyLan.addEventListener('click', () => copyText(h.lanCode));
  box.querySelector('[data-stop-host]').addEventListener('click', async () => {
    await call('direct:host-stop');
    await call('relay:host-stop');
    toast('房间已关闭', 'info');
    applyStatus(await call('direct:status'));
    applyRelay(await call('relay:status'));
  });
}

function updateClientStats() {
  const c = state.relayClient || state.client;
  if (!c) return;
  const pill = $('#dClientPill', root);
  if (pill) {
    pill.className = `pill ${c.status === 'online' ? 'on' : c.status === 'reconnecting' ? 'warn' : 'err'}`;
    pill.textContent = c.status === 'online' ? '在线' : c.status === 'reconnecting' ? '重连中' : '已断开';
  }
  const lat = $('#dClientLatency', root);
  if (lat) lat.textContent = c.latency ? `${c.latency} ms` : '—';
  const stats = $('#dClientStats', root);
  if (!stats) return;
  if (state.relayClient) {
    const modeText = c.mode === 'direct' ? '直连（优先）' : '中继（跨省）';
    const diff = c.mods && c.mods.diff;
    const modsRow = diff
      ? `<div class="kv"><span>模组一致性</span><span style="color:${diff.same ? '#8ee0a8' : '#ffc38a'}">${
          diff.same ? `一致（${diff.localCount} 个）` : `房主 ${diff.remoteCount} / 本机 ${diff.localCount}`
        }</span></div>`
      : c.mods && c.mods.remoteCount
        ? `<div class="kv"><span>房主模组</span><span>${c.mods.remoteCount} 个（本机未读到模组目录）</span></div>`
        : '';
    const missingRow =
      diff && diff.missing.length
        ? `<div class="kv"><span>缺少</span><span style="max-width:240px">${esc(diff.missing.slice(0, 4).join('、'))}${diff.missing.length > 4 ? ` 等 ${diff.missing.length} 个` : ''}</span></div>`
        : '';
    const extraRow =
      diff && diff.extra.length
        ? `<div class="kv"><span>本机多出</span><span style="max-width:240px">${esc(diff.extra.slice(0, 4).join('、'))}${diff.extra.length > 4 ? ` 等 ${diff.extra.length} 个` : ''}</span></div>`
        : '';
    const mismatchRow =
      diff && diff.mismatched.length
        ? `<div class="kv"><span>同名不同版</span><span style="max-width:240px">${esc(diff.mismatched.slice(0, 4).join('、'))}</span></div>`
        : '';
    stats.innerHTML = `
      <div class="kv"><span>连接方式</span><span>${modeText}</span></div>
      <div class="kv"><span>房间</span><span>${esc(c.name)}</span></div>
      ${c.mcVersion ? `<div class="kv"><span>房间版本</span><span>${esc(c.mcVersion)}</span></div>` : ''}
      ${modsRow}${missingRow}${extraRow}${mismatchRow}
      ${c.directTarget ? `<div class="kv"><span>房主地址</span><span class="mono">${esc(c.directTarget)}</span></div>` : ''}
      <div class="kv"><span>中继服务器</span><span class="mono">${esc(c.relayEndpoint)}</span></div>
      <div class="kv"><span>自动/手动切换</span><span>${esc(c.switched || '未切换')}</span></div>
      <div class="kv"><span>活跃连接</span><span>${c.active} 条 / 累计 ${c.totalConnections}</span></div>
      <div class="kv"><span>流量</span><span>↑ ${fmtBytes(c.bytes.up)} · ↓ ${fmtBytes(c.bytes.down)}</span></div>
      ${c.lastError ? `<div class="kv"><span>最近错误</span><span style="color:#ff9d9d">${esc(c.lastError)}</span></div>` : ''}
    `;
    const addr = $('#dClientAddr', root);
    if (addr) addr.textContent = c.localAddress || '';
    return;
  }
  stats.innerHTML = `
    <div class="kv"><span>远端地址</span><span class="mono">${esc(c.target)}</span></div>
    <div class="kv"><span>重连次数</span><span>${c.reconnectCount}</span></div>
    <div class="kv"><span>活跃连接</span><span>${c.active} 条 / 累计 ${c.totalConnections}</span></div>
    <div class="kv"><span>流量</span><span>↑ ${fmtBytes(c.bytes.up)} · ↓ ${fmtBytes(c.bytes.down)}</span></div>
    ${c.lastError ? `<div class="kv"><span>最近错误</span><span style="color:#ff9d9d">${esc(c.lastError)}</span></div>` : ''}
  `;
  const addr = $('#dClientAddr', root);
  if (addr) addr.textContent = c.localAddress || '';
}

function renderClientBox() {
  const box = $('#dClientBox', root);
  if (!box) return;
  const relayClient = state.relayClient;
  const c = relayClient || state.client;
  if (!c) {
    box.innerHTML = `
      <div class="section-title" style="margin-top:0">连接状态</div>
      <div class="empty">${icon('wifi')}<div>还没有加入房间</div></div>`;
    return;
  }
  box.innerHTML = `
    <div class="section-title" style="margin-top:0">
      <span>连接状态</span><div class="grow"></div>
      <span class="pill ${relayClient ? (relayClient.mode === 'direct' ? 'on' : 'warn') : ''}" id="dClientPill">在线</span>
    </div>
    ${relayClient ? `<div class="text-xs muted" style="margin-bottom:6px">当前模式：${relayClient.mode === 'direct' ? '直连优先' : '中继转发'}</div>` : ''}
    <div class="endpoint">
      <span class="value" id="dClientAddr">${esc(c.localAddress)}</span>
      <button class="btn sm ghost" data-copy-addr>${icon('copy')}</button>
    </div>
    <div class="inline-actions" style="margin-top:10px">
      <span class="tag">延迟 <b id="dClientLatency" style="margin-left:4px">—</b></span>
      <button class="btn sm ghost" data-add-server>${icon('server')}写入服务器列表</button>
      ${relayClient ? `<button class="btn sm ghost" data-switch="${relayClient.mode === 'direct' ? 'relay' : 'direct'}">${icon('refresh')}${relayClient.mode === 'direct' ? '切到中继' : '切回直连'}</button>` : ''}
      <div class="grow"></div>
      <button class="btn sm ghost" data-leave style="color:#ff9d9d">断开</button>
    </div>
    <div id="dClientStats"></div>
    <div class="hint" style="margin-top:10px;font-size:10.5px;line-height:1.7;color:rgba(255,255,255,.36)">
      建议顺序：先在 SSCL 里进房间，再启动游戏（否则游戏可能收不到局域网广播）。若游戏内连不上，先看 Windows 防火墙/杀毒是否拦了启动器的入站连接，放行后重试。
    </div>
  `;
  updateClientStats();
  box.querySelector('[data-copy-addr]').addEventListener('click', () => copyText(c.localAddress));
  box.querySelector('[data-leave]').addEventListener('click', async () => {
    await call('direct:leave');
    await call('relay:leave');
    toast('已断开房间', 'info');
    applyStatus(await call('direct:status'));
    applyRelay(await call('relay:status'));
  });
  const switchBtn = box.querySelector('[data-switch]');
  if (switchBtn) {
    switchBtn.addEventListener('click', async () => {
      switchBtn.classList.add('disabled');
      try {
        await call('relay:switch', { mode: switchBtn.dataset.switch });
        applyRelay(await call('relay:status'));
      } catch (err) {
        toast(err.message, 'err', 3600);
      } finally {
        switchBtn.classList.remove('disabled');
      }
    });
  }
  box.querySelector('[data-add-server]').addEventListener('click', async () => {
    const res = await call('direct:add-server', { name: `SSCL 房间 ${c.code}`, port: c.localAddress.split(':')[1] });
    toast(res.added ? `已写入服务器列表：${res.address}` : '服务器列表中已存在该地址', 'ok');
  });
}

/* -------------------------------- 交互动作 ------------------------------- */

async function startHost() {
  const nickname = $('#dName', root).value.trim();
  const mcPort = Number($('#dMcPort', root).value) || 25565;
  const useUpnp = $('#dUpnp', root).classList.contains('on');
  const btn = $('#dStartHost', root);
  btn.classList.add('disabled');
  btn.innerHTML = `${icon('refresh')}正在开房…`;
  pushLog(`正在启动直连隧道，世界端口 127.0.0.1:${mcPort}`, 'system');
  try {
    const host = await call('direct:host-start', { mcPort, nickname, useUpnp });
    state.host = host;
    pushLog(`房间就绪：${host.code}（映射 ${host.port}）`, 'system');
    toast(`房间已开启：${host.code}`, 'ok', 3600);
    applyStatus(await call('direct:status'));
    if (state.relayCfg.host) {
      try {
        const endpoints = [host.lanEndpoint, host.publicEndpoint].filter(Boolean);
        pushLog(`正在向中继 ${state.relayCfg.host}:${state.relayCfg.signalPort} 注册通用房间码…`, 'system');
        const relayHost = await call('relay:host-start', { mcPort, nickname, endpoints });
        pushLog(`通用房间码：${relayHost.code}（中继 ${relayHost.relay.host}）`, 'system');
        toast(`通用房间码：${relayHost.code}（跨省可用）`, 'ok', 5000);
        applyRelay(await call('relay:status'));
      } catch (err) {
        pushLog(`中继注册失败：${err.message}`, 'error');
        toast(`中继注册失败：${err.message}`, 'warn', 4600);
      }
    } else {
      pushLog('未配置中继服务器，本次只提供直连码', 'system');
    }
  } catch (err) {
    toast(err.message, 'err', 4200);
    pushLog(err.message, 'error');
  } finally {
    btn.classList.remove('disabled');
    btn.innerHTML = `${icon('play')}开房`;
  }
}

async function scanWorlds() {
  const btn = $('#dScanWorlds', root);
  btn.classList.add('disabled');
  $('#dWorldBox', root).innerHTML = '<span class="text-xs muted">正在监听游戏广播…</span>';
  try {
    const worlds = await call('direct:lan-worlds');
    state.worlds = worlds;
    if (!worlds.length) {
      $('#dWorldBox', root).innerHTML =
        '<span class="text-xs muted">没有检测到局域网世界，请先在游戏里「对局域网开放」后重试。</span>';
      return;
    }
    $('#dWorldBox', root).innerHTML = `
      <div class="chip-row" style="margin-top:0">
        ${worlds
          .map(
            (w) =>
              `<button class="chip" data-port="${w.port}">${esc(w.motd || '局域网世界')} · ${w.port}</button>`,
          )
          .join('')}
      </div>`;
    $('#dWorldBox', root)
      .querySelectorAll('[data-port]')
      .forEach((chip) => {
        chip.addEventListener('click', () => {
          $('#dMcPort', root).value = chip.dataset.port;
          toast(`已选择端口 ${chip.dataset.port}`, 'ok', 1600);
        });
      });
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.classList.remove('disabled');
  }
}

async function loadLobby() {
  const btn = $('#dLobby', root);
  const box = $('#dLobbyBox', root);
  if (!btn || !box) return;
  btn.classList.add('disabled');
  box.innerHTML = '<span class="text-xs muted">正在从中继服务器读取公开房间…</span>';
  try {
    const rooms = await call('relay:rooms');
    if (!rooms.length) {
      box.innerHTML = '<span class="text-xs muted">中继服务器上暂时没有公开房间。房主开房时填了中继服务器，房间才会出现在这里。</span>';
      return;
    }
    box.innerHTML = `
      <div class="list" style="margin-top:0">
        ${rooms
          .map(
            (room) => `<div class="list-row">
              <div class="badge">${icon('server')}</div>
              <div class="info">
                <div class="title">${esc(room.name)} <span class="dim mono">${esc(room.code)}</span></div>
                <div class="sub">
                  <span>${room.players} 人在线</span>
                  ${room.mcVersion ? `<span>${esc(room.mcVersion)}</span>` : ''}
                  ${room.modsCount ? `<span>${room.modsCount} 个模组</span>` : ''}
                </div>
              </div>
              <div class="actions"><button class="btn sm" data-lobby-join="${esc(room.code)}">加入</button></div>
            </div>`,
          )
          .join('')}
      </div>`;
    box.querySelectorAll('[data-lobby-join]').forEach((b) => {
      b.addEventListener('click', () => {
        $('#dCode', root).value = b.dataset.lobbyJoin;
        joinRoom();
      });
    });
  } catch (err) {
    box.innerHTML = `<span class="text-xs" style="color:#ff9d9d">读取房间大厅失败：${esc(err.message)}</span>
      <div class="text-xs muted" style="margin-top:6px">房间大厅来自你自己配置的中继服务器，未配置或服务器未启动时会失败。</div>`;
  } finally {
    btn.classList.remove('disabled');
  }
}

async function discoverRooms() {
  const btn = $('#dDiscover', root);
  btn.classList.add('disabled');
  state.discovering = true;
  $('#dRooms', root).innerHTML = '<span class="text-xs muted">正在扫描同一网络中的房间…</span>';
  try {
    const rooms = await call('direct:discover');
    state.rooms = rooms;
    if (!rooms.length) {
      $('#dRooms', root).innerHTML = '<span class="text-xs muted">附近没有发现房间，确认双方在同一网络，或直接输入房间码。</span>';
      return;
    }
    $('#dRooms', root).innerHTML = `
      <div class="list" style="margin-top:0">
        ${rooms
          .map(
            (room) => `<div class="list-row">
              <div class="badge">${icon('wifi')}</div>
              <div class="info">
                <div class="title">${esc(room.name)} <span class="dim mono">${esc(room.code)}</span></div>
                <div class="sub"><span>${esc(room.ip)}:${room.port}</span><span>${room.latency} ms</span></div>
              </div>
              <div class="actions"><button class="btn sm" data-join-code="${esc(room.code)}">加入</button></div>
            </div>`,
          )
          .join('')}
      </div>`;
    $('#dRooms', root).querySelectorAll('[data-join-code]').forEach((b) => {
      b.addEventListener('click', () => {
        $('#dCode', root).value = b.dataset.joinCode;
        joinRoom();
      });
    });
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.classList.remove('disabled');
    state.discovering = false;
  }
}

async function joinRoom() {
  const code = $('#dCode', root).value.trim();
  if (!code) {
    toast('请先输入房间码', 'err');
    return;
  }
  const btn = $('#dJoin', root);
  btn.classList.add('disabled');
  const isDirectCode = /^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(code.toUpperCase());
  pushLog(`正在连接房间 ${code}（${isDirectCode ? '直连码' : '通用码'}）…`, 'system');
  try {
    if (isDirectCode) {
      const client = await call('direct:join', { code });
      pushLog(`已直连，本地入口 ${client.localAddress}`, 'system');
      toast(`已连接，游戏内输入 ${client.localAddress}`, 'ok', 4200);
      applyStatus(await call('direct:status'));
    } else {
      const client = await call('relay:join', { code });
      pushLog(
        `已进入房间，模式 ${client.mode === 'direct' ? '直连' : '中继'}，本地入口 ${client.localAddress}`,
        'system',
      );
      toast(`已连接（${client.mode === 'direct' ? '直连' : '中继'}），游戏内输入 ${client.localAddress}`, 'ok', 4600);
      applyRelay(await call('relay:status'));
      applyStatus(await call('direct:status'));
    }
  } catch (err) {
    toast(err.message, 'err', 4600);
    pushLog(err.message, 'error');
  } finally {
    btn.classList.remove('disabled');
  }
}

async function saveRelayConfig() {
  try {
    const cfg = await call('relay:config-save', {
      host: $('#dRelayHost', root).value.trim(),
      signalPort: Number($('#dRelaySignal', root).value) || 25580,
      relayPort: Number($('#dRelayPort', root).value) || 25581,
    });
    state.relayCfg = cfg;
    toast(cfg.host ? `已保存中继服务器 ${cfg.host}:${cfg.signalPort}` : '已清空中继服务器地址，只保留直连码', 'ok', 2800);
    applyRelay(await call('relay:status'));
  } catch (err) {
    toast(`保存失败：${err.message}`, 'err');
  }
}

/* --------------------------------- 日志 --------------------------------- */

function pushLog(line, stream) {
  const box = $('#dLog', root);
  state.logs.push({ line, stream });
  if (state.logs.length > 300) state.logs.shift();
  if (!box) return;
  const div = document.createElement('div');
  div.className = stream === 'error' ? 'l-err' : stream === 'system' ? 'l-sys' : '';
  div.textContent = line;
  box.appendChild(div);
  while (box.childElementCount > 300) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}
