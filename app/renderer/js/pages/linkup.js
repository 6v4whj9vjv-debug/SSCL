import { call } from '../api.js';
import { $, icon, esc, toast, copyText, fmtBytes } from '../ui.js';

const METHOD_META = {
  frp: {
    title: 'FRP 内网穿透',
    subtitle: '把本机的世界通过公网隧道映射出去，好友用公网地址即可加入。',
    icon: 'chart',
  },
  voxlink: {
    title: 'VoxLink 联机',
    subtitle: '创建房间拿到 6 位房间码，好友输入房间码即可开始连接。',
    icon: 'gamepad',
  },
  terracotta: {
    title: '陶瓦联机',
    subtitle: '使用官方开源工具创建或加入房间，连接效果取决于双方网络。',
    icon: 'cube',
  },
};

const cards = [
  {
    id: 'frp',
    icon: 'chart',
    title: 'FRP 内网穿透',
    tags: ['公网隧道'],
    desc: '注册樱花穿透（natfrp.com）并创建隧道，用官方 frpc 把本地世界映射到公网。填写访问密钥后选择或创建隧道；可用性取决于节点、账号权限和网络。',
    note: '适合希望配置隧道的玩家',
  },
  {
    id: 'voxlink',
    icon: 'gamepad',
    title: 'VoxLink 联机',
    tags: ['6 位房间码', '免公网 IP'],
    desc: '创建房间，把 6 位房间码发给好友即可开始连接。直连尝试 20 秒后，可由玩家主动选择 TURN 中继；连接成功后，按页面指引在游戏内输入地址。',
    note: '适合所有普通玩家的连接方式',
  },
  {
    id: 'terracotta',
    icon: 'cube',
    title: '陶瓦联机',
    tags: ['独立开源', '开箱即用'],
    desc: '独立开源联机项目（GitHub burningtnt/Terracotta，基于 EasyTier，AGPL-3.0）：手动下载官方工具并校验，创建/加入房间开始联机，连接效果取决于双方网络。',
    note: '适合使用官方工具和房间码联机的玩家',
  },
];

let viewportEl = null;
let navCtx = null;
let state = {
  config: null,
  status: null,
  view: 'grid',
  frpLogs: [],
  tcLogs: [],
  voxlink: { tab: 'create', joinTimer: null, room: null, joined: null },
};

export async function mount(container, ctx) {
  viewportEl = container;
  navCtx = ctx;
  state.config = (await call('settings:get')).linkup;
  state.status = await call('linkup:status');
  renderGrid();
  return {
    onEvent(event) {
      handleEvent(event);
    },
    destroy() {
      if (state.voxlink.joinTimer) clearInterval(state.voxlink.joinTimer);
      state.voxlink.joinTimer = null;
    },
  };
}

function handleEvent(event) {
  if (state.view !== 'frp' && state.view !== 'terracotta') {
    if (event.type === 'frp-log' || event.type === 'tc-log') return;
  }
  switch (event.type) {
    case 'frp-log':
      state.frpLogs.push(event);
      appendLog('frpConsole', event.line, event.stream);
      break;
    case 'frp-status':
      state.status.frp = event;
      updateFrpPill();
      break;
    case 'frp-progress':
      setProgress('frpProgress', event.received, event.total);
      break;
    case 'frp-ready':
      toast(`隧道已就绪：${event.remote}`, 'ok');
      break;
    case 'voxlink-host':
      state.voxlink.room = event.room;
      break;
    case 'voxlink-discovered':
      toast(`发现房间，正在尝试直连 ${event.host}`, 'info');
      break;
    case 'voxlink-error':
      toast(event.message, 'err');
      break;
    case 'tc-log':
      state.tcLogs.push(event);
      appendLog('tcConsole', event.line, event.stream);
      break;
    case 'tc-status':
      updateTcPill();
      break;
    case 'tc-progress':
      setProgress('tcProgress', event.received, event.total);
      break;
    default:
      break;
  }
}

/* ---------------------------------- grid --------------------------------- */

function renderGrid() {
  state.view = 'grid';
  viewportEl.innerHTML = `
    <div class="page-head">
      <div class="mode-tabs">
        <button data-goto="direct">直连星空（自研）</button>
        <button class="active">其他联机方式</button>
      </div>
      <h1 style="margin-top:12px">联机 · 其他方式</h1>
      <p class="page-sub">直连星空（自研）在「联机」页；这里是需要第三方节点或工具的备选方案。</p>
    </div>
    <div class="linkup-grid">
      ${cards
        .map(
          (card) => `
        <article class="link-card" data-method="${card.id}">
          <div class="card-icon">${icon(card.icon)}</div>
          <h3>${esc(card.title)}</h3>
          <div class="tag-row">${card.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
          <p class="card-desc">${esc(card.desc)}</p>
          <p class="card-note">${esc(card.note)}</p>
          <span class="card-arrow">${icon('arrowRight')}</span>
        </article>`,
        )
        .join('')}
    </div>`;
  viewportEl.querySelectorAll('[data-method]').forEach((card) => {
    card.addEventListener('click', () => {
      const method = card.dataset.method;
      if (method === 'frp') openFrp();
      if (method === 'voxlink') openVoxlink();
      if (method === 'terracotta') openTerracotta();
    });
  });
  const toDirect = viewportEl.querySelector('[data-goto="direct"]');
  if (toDirect) toDirect.addEventListener('click', () => navCtx && navCtx.navigate('direct'));
}

function detailHead(key) {
  return `<div class="detail-head">
    <div class="grow">
      <button class="back-link" data-back>${icon('chevronLeft', 'style="width:13px;height:13px;display:inline-block;vertical-align:-2px"')} 返回方式列表</button>
      <h1 style="margin-top:10px">${esc(METHOD_META[key].title)}</h1>
      <p class="page-sub">${esc(METHOD_META[key].subtitle)}</p>
    </div>
  </div>`;
}

function bindBack() {
  const btn = viewportEl.querySelector('[data-back]');
  if (btn) btn.addEventListener('click', () => renderGrid());
}

function appendLog(id, line, stream) {
  const box = document.getElementById(id);
  if (!box) return;
  const cls = stream === 'stderr' || stream === 'error' ? 'l-err' : stream === 'system' ? 'l-sys' : '';
  const div = document.createElement('div');
  div.className = cls;
  div.textContent = line;
  box.appendChild(div);
  while (box.childElementCount > 500) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

function setProgress(id, received, total) {
  const bar = document.getElementById(id);
  if (!bar) return;
  const pct = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
  bar.style.width = `${pct}%`;
  const label = document.getElementById(`${id}Label`);
  if (label) label.textContent = total ? `${fmtBytes(received)} / ${fmtBytes(total)}` : fmtBytes(received);
}

async function saveLinkup(patch) {
  state.config = (await call('settings:patch', { linkup: patch })).linkup;
}

function field(label, html, hint = '') {
  return `<div class="field"><label>${esc(label)}</label>${html}${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</div>`;
}

/* ---------------------------------- FRP ---------------------------------- */

function openFrp() {
  state.view = 'frp';
  const cfg = state.config.frp;
  const st = state.status.frp || { running: false, lines: [] };
  state.frpLogs = [];
  viewportEl.innerHTML = `
    ${detailHead('frp')}
    <div class="detail-layout">
      <div class="panel">
        <div class="panel-head">
          <h3>隧道配置</h3><div class="grow"></div>
          <span class="pill" id="frpPill">${st.running ? '隧道运行中' : '未运行'}</span>
        </div>
        <div class="pad" style="display:flex;flex-direction:column;gap:13px">
          <div class="form-grid">
            ${field('服务器地址', `<input class="input" id="frpServer" placeholder="例如 frp.example.com" value="${esc(cfg.serverAddr)}">`)}
            ${field('服务器端口', `<input class="input" id="frpServerPort" type="number" value="${esc(cfg.serverPort)}">`)}
            <div class="full">${field('访问密钥（Token）', `<input class="input" id="frpToken" placeholder="樱花穿透 / 自建 frps 的 token" value="${esc(cfg.token)}">`, '留空表示服务端未开启鉴权')}</div>
            ${field('远程端口（公网）', `<input class="input" id="frpRemotePort" type="number" value="${esc(cfg.remotePort)}">`)}
            ${field('本地端口（游戏）', `<input class="input" id="frpLocalPort" type="number" value="${esc(cfg.localPort)}">`, '单人游戏开局域网后使用 25565 或游戏随机端口')}
          </div>
          <div class="inline-actions">
            <button class="btn" id="frpTest">${icon('wifi')}测试连通性</button>
            <button class="btn" id="frpSave">${icon('save')}保存配置</button>
            <button class="btn primary" id="frpStart">${icon('play')}启动隧道</button>
            <button class="btn danger hidden" id="frpStop">${icon('stop')}停止隧道</button>
          </div>
          <div style="border-top:1px solid var(--line);padding-top:13px;display:flex;flex-direction:column;gap:10px">
            <div class="row" style="font-size:11.5px;color:var(--text-mute)">
              <span>frpc 客户端</span><div class="grow"></div>
              <span class="mono nowrap" id="frpcPath" style="max-width:260px">${esc(cfg.frpcPath || '未检测到')}</span>
            </div>
            <div class="inline-actions">
              <button class="btn sm" id="frpCheck">${icon('refresh')}重新检测</button>
              <button class="btn sm" id="frpDownload">${icon('download')}下载 frpc</button>
              <button class="btn sm ghost" id="frpPick">${icon('folderOpen')}手动指定</button>
            </div>
            <div class="progress"><i id="frpProgress"></i></div>
            <div class="text-xs muted" id="frpProgressLabel"></div>
          </div>
        </div>
      </div>

      <div class="col" style="gap:14px">
        <div class="panel">
          <div class="panel-head"><h3>运行状态</h3></div>
          <div class="pad" style="display:flex;flex-direction:column;gap:12px">
            <div class="endpoint">
              <span class="value" id="frpEndpoint">${st.remote ? esc(st.remote) : '尚未启动隧道'}</span>
              <button class="btn sm" id="frpCopy">${icon('copy')}复制</button>
            </div>
            <div>
              <div class="kv"><span>进程状态</span><span id="frpProcState">${st.running ? `运行中 (PID ${st.pid})` : '未启动'}</span></div>
              <div class="kv"><span>本地映射</span><span>127.0.0.1:${esc(cfg.localPort)}</span></div>
              <div class="kv"><span>服务器</span><span>${esc(cfg.serverAddr || '未填写')}:${esc(cfg.serverPort)}</span></div>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>隧道日志</h3><div class="grow"></div><button class="btn sm ghost" id="frpClear">清空</button></div>
          <div class="pad" style="padding:12px"><div class="console" id="frpConsole" style="height:186px"></div></div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>使用步骤</h3></div>
          <div class="pad">
            <div class="step-list">
              <div class="step-item"><span class="idx">1</span><div>在 <b>樱花穿透（natfrp.com）</b> 注册账号并创建一条 <b>TCP 隧道</b>，记下节点地址、端口与访问密钥。</div></div>
              <div class="step-item"><span class="idx">2</span><div>把节点地址、端口、访问密钥与隧道远程端口填入左侧配置并保存。</div></div>
              <div class="step-item"><span class="idx">3</span><div>游戏内 <b>对局域网开放</b>（或开服），确认本地端口与配置一致。</div></div>
              <div class="step-item"><span class="idx">4</span><div>点击 <b>启动隧道</b>，把上方公网地址发给好友，在多人游戏里 <b>直接连接</b> 即可。</div></div>
            </div>
            <div class="inline-actions mt-14">
              <button class="btn sm" id="frpSite">${icon('external')}打开樱花穿透官网</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;

  bindBack();
  updateFrpPill();
  if (st.lines && st.lines.length) {
    st.lines.slice(-60).forEach((line) => appendLog('frpConsole', line));
  }

  const val = (id) => document.getElementById(id).value.trim();
  const collect = () => ({
    serverAddr: val('frpServer'),
    serverPort: Number(val('frpServerPort')) || 7000,
    token: val('frpToken'),
    remotePort: Number(val('frpRemotePort')) || 25565,
    localPort: Number(val('frpLocalPort')) || 25565,
    frpcPath: state.config.frp.frpcPath || '',
  });

  const refreshButtons = () => {
    const running = !!(state.status.frp && state.status.frp.running);
    document.getElementById('frpStart').classList.toggle('hidden', running);
    document.getElementById('frpStop').classList.toggle('hidden', !running);
    const procState = document.getElementById('frpProcState');
    if (procState) {
      procState.textContent = running ? `运行中 (PID ${state.status.frp.pid})` : '未启动';
    }
  };
  refreshButtons();

  document.getElementById('frpTest').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.classList.add('disabled');
    appendLog('frpConsole', `正在测试 ${val('frpServer')}:${val('frpServerPort')} …`, 'system');
    try {
      const res = await call('linkup:frp-test', { host: val('frpServer'), port: Number(val('frpServerPort')) });
      appendLog('frpConsole', res.ok ? `连接成功（${res.ms} ms）` : `连接失败：${res.error}`, res.ok ? 'stdout' : 'stderr');
      toast(res.ok ? '服务器可达' : `无法连接：${res.error}`, res.ok ? 'ok' : 'err');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.classList.remove('disabled');
    }
  });

  document.getElementById('frpSave').addEventListener('click', async () => {
    await saveLinkup({ frp: collect() });
    toast('配置已保存', 'ok');
  });

  document.getElementById('frpStart').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.classList.add('disabled');
    try {
      const cfg = collect();
      if (!cfg.serverAddr) throw new Error('请先填写服务器地址');
      const res = await call('linkup:frp-start', cfg);
      await saveLinkup({ frp: cfg });
      state.status.frp = { running: true, pid: res.pid, remote: res.remote };
      document.getElementById('frpEndpoint').textContent = res.remote;
      updateFrpPill();
      refreshButtons();
      toast(`隧道已启动：${res.remote}`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
      appendLog('frpConsole', err.message, 'stderr');
    } finally {
      btn.classList.remove('disabled');
    }
  });

  document.getElementById('frpStop').addEventListener('click', async () => {
    await call('linkup:frp-stop');
    state.status.frp = { running: false };
    updateFrpPill();
    refreshButtons();
    toast('隧道已停止', 'info');
  });

  document.getElementById('frpCopy').addEventListener('click', () => {
    const text = document.getElementById('frpEndpoint').textContent;
    if (!text || text.includes('尚未')) return toast('暂无可复制的地址', 'warn');
    copyText(text);
  });

  document.getElementById('frpClear').addEventListener('click', () => {
    document.getElementById('frpConsole').innerHTML = '';
    state.frpLogs = [];
  });

  document.getElementById('frpCheck').addEventListener('click', async () => {
    const res = await call('linkup:frp-detect', { frpcPath: state.config.frp.frpcPath });
    document.getElementById('frpcPath').textContent = res.found ? res.path : '未检测到';
    toast(res.found ? '已找到 frpc.exe' : '未找到 frpc.exe，请点击下载或手动指定', res.found ? 'ok' : 'warn');
  });

  document.getElementById('frpDownload').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.classList.add('disabled');
    try {
      appendLog('frpConsole', '开始从 GitHub 获取 frp 最新版本…', 'system');
      const res = await call('linkup:frp-download');
      state.config.frp.frpcPath = res.path;
      document.getElementById('frpcPath').textContent = res.path;
      await saveLinkup({ frp: { ...collect(), frpcPath: res.path } });
      document.getElementById('frpProgress').style.width = '100%';
      toast(`frpc 已下载（${res.version || 'latest'}）`, 'ok');
    } catch (err) {
      toast(`下载失败：${err.message}`, 'err');
      appendLog('frpConsole', `下载失败：${err.message}`, 'stderr');
    } finally {
      btn.classList.remove('disabled');
    }
  });

  document.getElementById('frpPick').addEventListener('click', async () => {
    const res = await call('settings:choose-file', {
      filters: [{ name: 'frpc', extensions: ['exe'] }],
      title: '选择 frpc.exe',
    });
    if (res.canceled) return;
    state.config.frp.frpcPath = res.path;
    document.getElementById('frpcPath').textContent = res.path;
    await saveLinkup({ frp: { ...collect(), frpcPath: res.path } });
    toast('已指定 frpc 路径', 'ok');
  });

  document.getElementById('frpSite').addEventListener('click', () => call('app:open-external', { url: 'https://www.natfrp.com/' }));
}

function updateFrpPill() {
  const pill = document.getElementById('frpPill');
  if (!pill) return;
  const running = !!(state.status.frp && state.status.frp.running);
  pill.className = `pill ${running ? 'on' : ''}`;
  pill.textContent = running ? '隧道运行中' : '未运行';
  const endpoint = document.getElementById('frpEndpoint');
  if (endpoint && state.status.frp && state.status.frp.remote && running) {
    endpoint.textContent = state.status.frp.remote;
  }
}

/* -------------------------------- VoxLink -------------------------------- */

function openVoxlink() {
  state.view = 'voxlink';
  const cfg = state.config.voxlink;
  const room = state.voxlink.room || (state.status.voxlink && state.status.voxlink.room);
  const ips = (state.status.ips || []).map((i) => i.address);
  viewportEl.innerHTML = `
    ${detailHead('voxlink')}
    <div class="detail-layout">
      <div class="panel">
        <div class="panel-head">
          <h3>房间</h3><div class="grow"></div>
          <div class="tabs" id="vlTabs">
            <button data-tab="create" class="${state.voxlink.tab === 'create' ? 'active' : ''}">创建房间</button>
            <button data-tab="join" class="${state.voxlink.tab === 'join' ? 'active' : ''}">加入房间</button>
          </div>
        </div>
        <div class="pad" id="vlBody"></div>
      </div>

      <div class="col" style="gap:14px">
        <div class="panel">
          <div class="panel-head"><h3>连接状态</h3><div class="grow"></div><span class="pill" id="vlPill">空闲</span></div>
          <div class="pad" id="vlStatus" style="display:flex;flex-direction:column;gap:12px">
            <div class="text-xs muted">创建或加入房间后，这里会显示直连地址与连接进度。</div>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>使用步骤</h3></div>
          <div class="pad">
            <div class="step-list">
              <div class="step-item"><span class="idx">1</span><div>房主在游戏内 <b>对局域网开放</b>，并在左侧创建房间，得到 6 位房间码。</div></div>
              <div class="step-item"><span class="idx">2</span><div>把房间码发给好友，好友在 <b>加入房间</b> 中输入房间码。</div></div>
              <div class="step-item"><span class="idx">3</span><div>启动器会在局域网内 <b>直连尝试 20 秒</b>；成功后会在右侧显示可输入游戏的地址。</div></div>
              <div class="step-item"><span class="idx">4</span><div>若直连失败，可主动选择 <b>TURN 中继</b>（需要中继服务），再按提示在游戏内输入地址。</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>`;

  bindBack();
  document.querySelectorAll('#vlTabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.voxlink.tab = btn.dataset.tab;
      document.querySelectorAll('#vlTabs button').forEach((b) => b.classList.toggle('active', b === btn));
      renderVoxlinkBody();
    });
  });
  renderVoxlinkBody();
  if (room) renderRoomCode(room);
  void ips;

  function renderVoxlinkBody() {
    const body = document.getElementById('vlBody');
    if (state.voxlink.tab === 'create') {
      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:13px">
          <div class="form-grid">
            ${field('房间昵称', `<input class="input" id="vlName" placeholder="例如 小明的生存服" value="${esc(cfg.nickname || '')}">`)}
            ${field('游戏端口', `<input class="input" id="vlPort" type="number" value="${esc(cfg.hostPort)}">`, '对局域网开放后聊天栏显示的端口')}
          </div>
          <div class="inline-actions">
            <button class="btn primary" id="vlCreate">${icon('plus')}创建房间</button>
            <button class="btn ghost" id="vlStopHost">${icon('stop')}停止房间</button>
          </div>
          <div class="endpoint" style="border-style:dashed;background:rgba(255,255,255,.03);border-color:rgba(255,255,255,.1)">
            <span class="value" style="color:var(--text-mute);font-size:11.5px">房间开启后，启动器会向局域网广播房间码，好友无需公网 IP 即可发现房间。</span>
          </div>
          <div class="text-xs muted">本机局域网地址：${esc((state.status.ips || []).map((i) => `${i.address} (${i.iface})`).join('、') || '未连接网络')}</div>
        </div>`;
      document.getElementById('vlCreate').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.classList.add('disabled');
        try {
          const payload = {
            nickname: document.getElementById('vlName').value.trim() || 'SSCL 房间',
            hostPort: Number(document.getElementById('vlPort').value) || 25565,
          };
          const roomInfo = await call('linkup:voxlink-create', payload);
          state.voxlink.room = roomInfo;
          await saveLinkup({ voxlink: { ...cfg, ...payload } });
          renderRoomCode(roomInfo);
          setVoxlinkPill('on', '房间运行中');
        } catch (err) {
          toast(err.message, 'err');
        } finally {
          btn.classList.remove('disabled');
        }
      });
      document.getElementById('vlStopHost').addEventListener('click', async () => {
        await call('linkup:voxlink-stop');
        state.voxlink.room = null;
        setVoxlinkPill('', '空闲');
        document.getElementById('vlStatus').innerHTML = '<div class="text-xs muted">房间已停止。</div>';
        toast('房间已停止', 'info');
      });
    } else {
      body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="field">
            <label>6 位房间码</label>
            <div class="code-inputs" id="vlCodeBox">
              ${Array.from({ length: 6 }, () => '<input maxlength="1" inputmode="numeric" />').join('')}
            </div>
          </div>
          <div class="inline-actions">
            <button class="btn primary" id="vlJoin">${icon('link')}加入房间</button>
            <button class="btn ghost" id="vlRetry" disabled>${icon('refresh')}重新搜索</button>
          </div>
          <div class="text-xs muted">房间码来自房主的启动器。加入后先在局域网内直连，20 秒未成功会提示是否使用中继。</div>
        </div>`;
      const inputs = document.querySelectorAll('#vlCodeBox input');
      inputs.forEach((input, index) => {
        input.addEventListener('input', () => {
          input.value = input.value.replace(/\D/g, '').slice(0, 1);
          if (input.value && index < inputs.length - 1) inputs[index + 1].focus();
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Backspace' && !input.value && index > 0) inputs[index - 1].focus();
        });
        input.addEventListener('paste', (e) => {
          const text = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6);
          if (!text) return;
          e.preventDefault();
          text.split('').forEach((ch, i) => {
            if (inputs[i]) inputs[i].value = ch;
          });
          inputs[Math.min(text.length, 5)].focus();
        });
      });
      document.getElementById('vlJoin').addEventListener('click', async (e) => {
        const code = Array.from(inputs).map((i) => i.value).join('');
        if (code.length !== 6) return toast('请输入完整的 6 位房间码', 'warn');
        await startJoin(code, e.currentTarget);
      });
      document.getElementById('vlRetry').addEventListener('click', async (e) => {
        const code = state.voxlink.lastCode;
        if (code) await startJoin(code, e.currentTarget);
      });
    }
  }

  function renderRoomCode(roomInfo) {
    const body = document.getElementById('vlStatus');
    body.innerHTML = `
      <div class="room-code small selectable" id="vlRoomCode">${esc(roomInfo.code)}</div>
      <div class="row">
        <span class="text-xs muted">房主：${esc(roomInfo.name || '')} · 端口 ${esc(roomInfo.mcPort)}</span>
        <div class="grow"></div>
        <button class="btn sm" id="vlCopyCode">${icon('copy')}复制房间码</button>
      </div>
      <div>
        <div class="kv"><span>广播方式</span><span>局域网 UDP 发现（无需公网 IP）</span></div>
        <div class="kv"><span>房主地址</span><span class="selectable">${esc(roomInfo.hostIp)}:${esc(roomInfo.mcPort)}</span></div>
      </div>
      <div class="text-xs muted">保持启动器运行以维持房间广播。好友加入成功后可把地址填入多人游戏。</div>`;
    document.getElementById('vlCopyCode').addEventListener('click', () => copyText(roomInfo.code));
    setVoxlinkPill('on', '房间运行中');
  }

  function setVoxlinkPill(kind, text) {
    const pill = document.getElementById('vlPill');
    if (!pill) return;
    pill.className = `pill ${kind}`;
    pill.textContent = text;
  }

  async function startJoin(code, btn) {
    state.voxlink.lastCode = code;
    btn.classList.add('disabled');
    const body = document.getElementById('vlStatus');
    let remain = 20;
    body.innerHTML = `
      <div class="row" style="gap:16px">
        <div class="countdown-ring">
          <svg viewBox="0 0 100 100">
            <circle cx="50" cy="50" r="42" stroke="rgba(255,255,255,.09)" stroke-width="5" fill="none"/>
            <circle id="vlRing" cx="50" cy="50" r="42" stroke="#f0a259" stroke-width="5" fill="none"
              stroke-linecap="round" stroke-dasharray="263.9" stroke-dashoffset="0"/>
          </svg>
          <div class="num" id="vlRemain">20</div>
          <div class="cap">秒</div>
        </div>
        <div class="grow">
          <div style="font-size:12.5px;color:#e6dfe6">正在局域网内搜索房间码 ${esc(code)}…</div>
          <div class="text-xs muted" style="margin-top:8px;line-height:1.7">发现房主后会立即尝试直连。若 20 秒内没有发现房间，请确认双方处在同一网络。</div>
        </div>
      </div>`;
    setVoxlinkPill('warn', '直连尝试中');
    const start = Date.now();
    if (state.voxlink.joinTimer) clearInterval(state.voxlink.joinTimer);
    state.voxlink.joinTimer = setInterval(() => {
      remain = Math.max(0, 20 - Math.floor((Date.now() - start) / 1000));
      const num = document.getElementById('vlRemain');
      const ring = document.getElementById('vlRing');
      if (!num || !ring) return;
      num.textContent = String(remain);
      ring.style.strokeDashoffset = String(263.9 * (1 - remain / 20));
    }, 200);

    try {
      const res = await call('linkup:voxlink-join', { code });
      clearInterval(state.voxlink.joinTimer);
      state.voxlink.joinTimer = null;
      if (!res.ok) throw new Error(res.error || '未能发现房间');
      state.voxlink.joined = res;
      if (res.reachable) {
        setVoxlinkPill('on', '直连成功');
        body.innerHTML = `
          <div class="endpoint">
            <span class="value" id="vlAddr">${esc(res.address)}</span>
            <button class="btn sm" id="vlCopyAddr">${icon('copy')}复制</button>
          </div>
          <div>
            <div class="kv"><span>房间名称</span><span>${esc(res.name || '')}</span></div>
            <div class="kv"><span>直连耗时</span><span>${Math.round(res.elapsed / 100) / 10} 秒</span></div>
            <div class="kv"><span>连接方式</span><span>局域网直连</span></div>
          </div>
          <div class="inline-actions">
            <button class="btn primary" id="vlAddServer">${icon('server')}写入游戏服务器列表</button>
            <button class="btn ghost" id="vlRetry2">${icon('refresh')}重新搜索</button>
          </div>
          <div class="text-xs muted">打开游戏 → 多人游戏 → 直接连接，输入上面的地址即可进入房主的世界。</div>`;
        document.getElementById('vlCopyAddr').addEventListener('click', () => copyText(res.address));
        document.getElementById('vlAddServer').addEventListener('click', async () => {
          const servers = await call('servers:list');
          servers.push({ name: `VoxLink · ${res.name || res.address}`, ip: res.address, icon: '', acceptTextures: true });
          await call('servers:save', { servers });
          toast('已写入服务器列表，进入游戏后可在多人游戏中看到', 'ok', 3400);
        });
        document.getElementById('vlRetry2').addEventListener('click', () => startJoin(code, document.getElementById('vlRetry2')));
        toast('直连成功，游戏内输入该地址即可加入', 'ok', 3200);
      } else {
        setVoxlinkPill('warn', '直连未建立');
        body.innerHTML = `
          <div style="font-size:12.5px;color:#e6dfe6">已发现房主 <span class="mono">${esc(res.address)}</span>，但直连未建立。</div>
          <div class="text-xs muted" style="line-height:1.7">可能是房主尚未开放局域网、端口不一致，或双方不在同一网络。可以重试直连，或选择 TURN 中继。</div>
          <div class="inline-actions">
            <button class="btn" id="vlRetry3">${icon('refresh')}重试直连</button>
            <button class="btn" id="vlRelayToggle">${icon('wifi')}选择 TURN 中继</button>
          </div>
          <div id="vlRelayBox" class="hidden" style="display:flex;flex-direction:column;gap:10px;border-top:1px solid var(--line);padding-top:12px">
            ${field('中继服务地址', `<input class="input" id="vlRelay" placeholder="host:port" value="${esc(cfg.relay || '')}">`, '填写你自己部署的 TURN/中继服务地址')}
            <div class="inline-actions">
              <button class="btn sm" id="vlRelayUse">使用中继</button>
              <span class="text-xs muted" id="vlRelayState"></span>
            </div>
          </div>`;
        document.getElementById('vlRetry3').addEventListener('click', (ev) => startJoin(code, ev.currentTarget));
        document.getElementById('vlRelayToggle').addEventListener('click', () => {
          document.getElementById('vlRelayBox').classList.remove('hidden');
        });
        document.getElementById('vlRelayUse').addEventListener('click', async () => {
          const addr = document.getElementById('vlRelay').value.trim();
          const label = document.getElementById('vlRelayState');
          if (!addr) return toast('请填写中继服务地址', 'warn');
          const parts = addr.split(':');
          label.textContent = '正在连接中继…';
          const probe = await call('linkup:frp-test', { host: parts[0], port: Number(parts[1]) || 7000 });
          if (!probe.ok) {
            label.textContent = `中继不可达：${probe.error}`;
            setVoxlinkPill('err', '中继失败');
            return;
          }
          await saveLinkup({ voxlink: { ...cfg, relay: addr } });
          label.textContent = `中继可用，游戏内请使用 ${addr}`;
          setVoxlinkPill('warn', '中继模式');
          toast(`中继可用：${addr}`, 'ok');
        });
      }
    } catch (err) {
      clearInterval(state.voxlink.joinTimer);
      state.voxlink.joinTimer = null;
      setVoxlinkPill('err', '未发现房间');
      body.innerHTML = `
        <div style="font-size:12.5px;color:#ffb0b0">${esc(err.message)}</div>
        <div class="text-xs muted" style="line-height:1.7">请确认房主已创建房间、双方在同一局域网，或房主开放了端口。也可以改用 TURN 中继 / 陶瓦联机。</div>
        <div class="inline-actions">
          <button class="btn" id="vlRetry3">${icon('refresh')}再次尝试</button>
        </div>`;
      document.getElementById('vlRetry3').addEventListener('click', (ev) => startJoin(code, ev.currentTarget));
    } finally {
      btn.classList.remove('disabled');
    }
  }
}

/* ------------------------------- Terracotta ------------------------------- */

function openTerracotta() {
  state.view = 'terracotta';
  const cfg = state.config.terracotta;
  const st = state.status.terracotta || { running: false, lines: [] };
  state.tcLogs = [];
  viewportEl.innerHTML = `
    ${detailHead('terracotta')}
    <div class="detail-layout">
      <div class="panel">
        <div class="panel-head"><h3>官方工具</h3><div class="grow"></div><span class="pill ${cfg.verified ? 'on' : ''}" id="tcPill">${cfg.verified ? '已校验' : '未校验'}</span></div>
        <div class="pad" style="display:flex;flex-direction:column;gap:13px">
          <div class="field">
            <label>工具路径</label>
            <div class="row">
              <input class="input" id="tcPath" value="${esc(cfg.toolPath || '')}" placeholder="尚未下载 terracotta.exe">
              <button class="btn sm ghost nowrap" id="tcPick">指定</button>
            </div>
          </div>
          <div class="inline-actions">
            <button class="btn" id="tcDownload">${icon('download')}下载并校验</button>
            <button class="btn" id="tcVerify">${icon('shield')}校验文件</button>
            <button class="btn primary" id="tcStart">${icon('play')}启动官方工具</button>
            <button class="btn danger hidden" id="tcStop">${icon('stop')}停止</button>
          </div>
          <div class="progress"><i id="tcProgress"></i></div>
          <div class="text-xs muted" id="tcProgressLabel"></div>
          <div>
            <div class="kv"><span>版本</span><span>${esc(cfg.version || '未知')}</span></div>
            <div class="kv"><span>SHA-256</span><span class="selectable mono" style="max-width:220px">${esc(cfg.sha256 || '尚未计算')}</span></div>
            <div class="kv"><span>校验结果</span><span>${cfg.verified ? '与官方发布摘要一致' : '未通过校验或未校验'}</span></div>
          </div>
          <div class="inline-actions">
            <button class="btn sm" id="tcSite">${icon('external')}打开项目主页</button>
          </div>
        </div>
      </div>

      <div class="col" style="gap:14px">
        <div class="panel">
          <div class="panel-head"><h3>官方工具输出</h3><div class="grow"></div><span class="pill" id="tcRunPill">未运行</span></div>
          <div class="pad" style="padding:12px;display:flex;flex-direction:column;gap:9px">
            <div class="console" id="tcConsole" style="height:212px"></div>
            <div class="row">
              <input class="input" id="tcInput" placeholder="向官方工具发送指令（例如 join 房间码）">
              <button class="btn sm" id="tcSend">发送</button>
            </div>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>使用步骤</h3></div>
          <div class="pad">
            <div class="step-list">
              <div class="step-item"><span class="idx">1</span><div>点击 <b>下载并校验</b>，启动器会从 GitHub 官方发布下载 Windows 构建并比对 SHA-256。</div></div>
              <div class="step-item"><span class="idx">2</span><div>启动官方工具，按工具内提示 <b>创建房间</b> 或 <b>加入房间</b>，把房间码发给好友。</div></div>
              <div class="step-item"><span class="idx">3</span><div>工具建立虚拟网络后，在游戏内使用工具给出的地址加入世界。</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>`;

  bindBack();
  updateTcPill();
  (st.lines || []).slice(-80).forEach((line) => appendLog('tcConsole', line));

  document.getElementById('tcDownload').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.classList.add('disabled');
    try {
      const res = await call('linkup:tc-download');
      document.getElementById('tcPath').value = res.path;
      const pill = document.getElementById('tcPill');
      pill.className = `pill ${res.verified ? 'on' : 'err'}`;
      pill.textContent = res.verified ? '已校验' : '校验失败';
      document.getElementById('tcProgress').style.width = '100%';
      toast(res.verified ? '官方工具已下载并通过校验' : '下载完成但校验失败，请谨慎使用', res.verified ? 'ok' : 'err');
      state.config.terracotta = { ...cfg, toolPath: res.path, sha256: res.sha256, verified: res.verified, version: res.version };
    } catch (err) {
      toast(`下载失败：${err.message}`, 'err');
      appendLog('tcConsole', `下载失败：${err.message}`, 'stderr');
    } finally {
      btn.classList.remove('disabled');
    }
  });

  document.getElementById('tcPick').addEventListener('click', async () => {
    const res = await call('settings:choose-file', { filters: [{ name: '可执行文件', extensions: ['exe'] }], title: '选择 terracotta.exe' });
    if (res.canceled) return;
    document.getElementById('tcPath').value = res.path;
    await saveLinkup({ terracotta: { ...state.config.terracotta, toolPath: res.path } });
    state.config.terracotta.toolPath = res.path;
  });

  document.getElementById('tcVerify').addEventListener('click', async () => {
    const filePath = document.getElementById('tcPath').value.trim();
    if (!filePath) return toast('请先指定工具路径', 'warn');
    try {
      const res = await call('linkup:tc-verify', { filePath });
      toast(`SHA-256: ${res.sha256.slice(0, 16)}…`, 'ok', 3600);
      appendLog('tcConsole', `SHA-256 ${res.sha256} (${fmtBytes(res.size)})`, 'system');
      const same = state.config.terracotta.sha256 && state.config.terracotta.sha256.toLowerCase() === res.sha256.toLowerCase();
      const pill = document.getElementById('tcPill');
      pill.className = `pill ${same ? 'on' : 'warn'}`;
      pill.textContent = same ? '已校验' : '摘要不一致';
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  document.getElementById('tcStart').addEventListener('click', async () => {
    try {
      const toolPath = document.getElementById('tcPath').value.trim();
      await call('linkup:tc-start', { toolPath });
      await saveLinkup({ terracotta: { ...state.config.terracotta, toolPath } });
      state.config.terracotta.toolPath = toolPath;
      document.getElementById('tcStart').classList.add('hidden');
      document.getElementById('tcStop').classList.remove('hidden');
      updateTcPill();
      toast('官方工具已启动', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  document.getElementById('tcStop').addEventListener('click', async () => {
    await call('linkup:tc-stop');
    document.getElementById('tcStop').classList.add('hidden');
    document.getElementById('tcStart').classList.remove('hidden');
    updateTcPill();
  });

  document.getElementById('tcSend').addEventListener('click', async () => {
    const input = document.getElementById('tcInput');
    if (!input.value.trim()) return;
    const ok = await call('linkup:tc-input', { text: input.value });
    if (ok) {
      appendLog('tcConsole', `> ${input.value}`, 'system');
      input.value = '';
    } else {
      toast('官方工具未运行', 'warn');
    }
  });
  document.getElementById('tcInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('tcSend').click();
  });

  document.getElementById('tcSite').addEventListener('click', () => call('app:open-external', { url: 'https://github.com/burningtnt/Terracotta' }));
}

function updateTcPill() {
  const pill = document.getElementById('tcRunPill');
  if (!pill) return;
  const running = !!(state.status.terracotta && state.status.terracotta.running);
  pill.className = `pill ${running ? 'on' : ''}`;
  pill.textContent = running ? '运行中' : '未运行';
  const start = document.getElementById('tcStart');
  const stop = document.getElementById('tcStop');
  if (start && stop) {
    start.classList.toggle('hidden', running);
    stop.classList.toggle('hidden', !running);
  }
}
