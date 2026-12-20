import { call, onEvent } from './api.js';
import { $, icon, esc, openModal, toast, timeAgo } from './ui.js';

const NAV = [
  { id: 'home', label: '首页', icon: 'home' },
  { id: 'versions', label: '游戏版本', icon: 'package' },
  {
    id: 'resources',
    label: '资源管理',
    icon: 'folder',
    children: [
      { id: 'mods', label: '模组', icon: 'puzzle' },
      { id: 'resourcepacks', label: '资源包', icon: 'palette' },
      { id: 'shaderpacks', label: '光影包', icon: 'sparkles' },
      { id: 'saves', label: '存档', icon: 'archive' },
    ],
  },
  { id: 'modpanel', label: 'MOD 面板', icon: 'grid' },
  { id: 'servers', label: '服务器', icon: 'server' },
  {
    id: 'linkup',
    label: '联机',
    icon: 'link',
    children: [
      { id: 'direct', label: '直连星空', icon: 'sparkles' },
      { id: 'linkup', label: '其他联机方式', icon: 'sliders' },
    ],
  },
  { id: 'defaults', label: '默认配置', icon: 'sliders' },
  { id: 'skins', label: '皮肤', icon: 'user' },
  { id: 'settings', label: '设置', icon: 'gear' },
];

const PAGE_MODULES = {
  home: './pages/home.js',
  versions: './pages/versions.js',
  mods: './pages/resource.js',
  resourcepacks: './pages/resource.js',
  shaderpacks: './pages/resource.js',
  saves: './pages/resource.js',
  modpanel: './pages/modpanel.js',
  servers: './pages/servers.js',
  linkup: './pages/linkup.js',
  direct: './pages/direct.js',
  defaults: './pages/defaults.js',
  skins: './pages/skins.js',
  settings: './pages/settings.js',};

const state = {
  route: '',
  stack: [],
  params: {},
  appInfo: null,
  page: null,
  groupOpen: { resources: true, linkup: true },
  unread: 0,
};

const viewport = $('#viewport');

function renderNav() {
  const nav = $('#nav');
  nav.innerHTML = NAV.map((item) => {
    if (!item.children) {
      return `<button class="nav-item" data-route="${item.id}">
        ${icon(item.icon)}<span>${esc(item.label)}</span>
      </button>`;
    }
    const childIds = item.children.map((c) => c.id);
    const expanded = state.groupOpen[item.id] || childIds.includes(state.route);
    return `<div class="nav-group ${expanded ? 'open' : ''}" data-group="${item.id}">
      <button class="nav-item" data-toggle="${item.id}">
        ${icon(item.icon)}<span>${esc(item.label)}</span>
        ${icon('chevronDown', 'class="nav-chev"')}
      </button>
      <div class="nav-children"><div>
        ${item.children
          .map(
            (child) => `<button class="nav-item" data-route="${child.id}">
              ${icon(child.icon)}<span>${esc(child.label)}</span>
            </button>`,
          )
          .join('')}
      </div></div>
    </div>`;
  }).join('');

  nav.querySelectorAll('[data-route]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === state.route);
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });
  nav.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggle;
      state.groupOpen[id] = !state.groupOpen[id];
      btn.closest('.nav-group').classList.toggle('open', state.groupOpen[id]);
    });
  });
}

function markActive() {
  const nav = $('#nav');
  nav.querySelectorAll('[data-route]').forEach((btn) => {
    const active = btn.dataset.route === state.route;
    btn.classList.toggle('active', active);
    if (active) {
      const group = btn.closest('.nav-group');
      if (group) group.classList.add('open');
    }
  });
  $('#btnBack').style.opacity = state.stack.length ? '1' : '0.35';
  $('#btnBack').style.pointerEvents = state.stack.length ? 'auto' : 'none';
}

async function navigate(id, params = {}, options = {}) {
  if (!PAGE_MODULES[id]) return;
  if (state.page && typeof state.page.destroy === 'function') {
    try {
      state.page.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  if (options.push !== false && state.route && state.route !== id) {
    state.stack.push({ id: state.route, params: state.params });
    if (state.stack.length > 20) state.stack.shift();
  }
  state.route = id;
  state.params = params;
  markActive();
  viewport.innerHTML = '<div class="page-loading" style="padding:40px 0;color:rgba(255,255,255,.3);font-size:12px">加载中…</div>';
  try {
    const mod = await import(PAGE_MODULES[id]);
    const pageState = await mod.mount(viewport, {
      id,
      params,
      navigate,
      goBack,
      appInfo: state.appInfo,
      refreshNav: renderNav,
      openNotifications,
    });
    state.page = pageState || {};
  } catch (err) {
    console.error(err);
    viewport.innerHTML = `<div class="empty">${icon('alert')}<div>页面加载失败：${esc(err.message)}</div></div>`;
    state.page = {};
  }
  viewport.scrollTop = 0;
}

function goBack() {
  const prev = state.stack.pop();
  if (!prev) return;
  state.route = '';
  navigate(prev.id, prev.params, { push: false });
}

/* ------------------------------ topbar ------------------------------ */

function initTopbar() {
  $('#btnBack').addEventListener('click', goBack);

  document.querySelectorAll('[data-win]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.win;
      if (action === 'min') call('app:minimize');
      else if (action === 'max') call('app:toggle-maximize');
      else call('app:close');
    });
  });

  $('#btnDownload').addEventListener('click', async () => {
    const mod = await import('./pages/downloads.js');
    mod.openDownloadCenter({ onInstalled: () => navigate('versions') });
  });

  $('#btnImport').addEventListener('click', async () => {
    try {
      const res = await call('versions:import');
      if (res && res.canceled) return;
      toast(`已导入 ${res.imported.length} 个版本`, 'ok');
      if (state.route === 'versions') navigate('versions', {}, { push: false });
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('#btnBell').addEventListener('click', openNotifications);
  $('#statusBar').addEventListener('click', showSystemStatus);
}

async function openNotifications() {
  const list = await call('notifications:list');
  const body = list.length
    ? `<div class="list" style="margin-top:0">${list
        .map(
          (n) => `<div class="list-row" style="padding:10px 12px">
            <div class="badge" style="color:${n.kind === 'warn' ? 'var(--accent)' : n.kind === 'error' ? 'var(--red)' : 'var(--green)'}">
              ${icon(n.kind === 'warn' ? 'alert' : n.kind === 'error' ? 'alert' : 'check')}
            </div>
            <div class="info">
              <div class="title">${esc(n.title || '通知')}</div>
              <div class="sub">${esc(n.body || '')}</div>
            </div>
            <div class="sub" style="flex:0 0 auto">${timeAgo(n.time)}</div>
          </div>`,
        )
        .join('')}</div>`
    : `<div class="empty">${icon('bell')}<div>暂时没有新的通知</div></div>`;
  openModal({
    title: '通知中心',
    body,
    footer: `<button class="btn ghost" data-close>关闭</button><button class="btn" data-clear>清空全部</button>`,
    onMount(el, close) {
      el.querySelector('[data-clear]').addEventListener('click', async () => {
        await call('notifications:clear');
        updateBell();
        close();
        toast('通知已清空', 'ok');
      });
    },
  });
  await call('notifications:read-all');
  updateBell();
}

async function updateBell() {
  const list = await call('notifications:list');
  state.unread = list.filter((n) => !n.read).length;
  $('#btnBell').classList.toggle('has-badge', state.unread > 0);
}

async function showSystemStatus() {
  const info = await call('app:info');
  const stats = await call('system:stats');
  const rows = [
    ['启动器版本', info.version],
    ['游戏目录', info.gameDir],
    ['Java 运行环境', '已就绪'],
    ['已安装版本', `${stats.versionCount} 个`],
    ['模组数量', `${stats.modCount} 个`],
    ['可用内存', `${(stats.freeMem / 1024).toFixed(1)} GB / ${(stats.totalMem / 1024).toFixed(1)} GB`],
    ['本机局域网 IP', (info.ips || []).map((i) => i.address).join('、') || '未连接网络'],
  ];
  openModal({
    title: '系统状态',
    body: `<div style="display:flex;flex-direction:column;gap:2px">
      ${rows
        .map(
          ([k, v]) => `<div class="kv"><span>${esc(k)}</span><span class="selectable">${esc(v)}</span></div>`,
        )
        .join('')}
    </div>`,
    footer: `<button class="btn ghost" data-close>关闭</button>`,
  });
}

/* ------------------------------ events ------------------------------ */

function initEvents() {
  onEvent(async (event) => {
    if (!event || !event.type) return;
    if (event.type === 'window-state') {
      return;
    }
    if (event.type === 'notifications-changed') {
      updateBell();
      return;
    }
    if (event.type === 'auth:auto') {
      toast(event.refreshed ? `已自动登录：${event.name}` : `正版账号已就绪：${event.name}`, 'ok', 2800);
      return;
    }
    if (event.type === 'deeplink-join') {
      // 好友点邀请链接：直接进直连星空页并预填房间码
      navigate('direct', { code: event.code });
      toast(`已从邀请链接带入房间码 ${event.code}`, 'ok', 3600);
      return;
    }
    if (event.type === 'launch-exit') {
      if (event.stopped) {
        toast(`已停止 ${event.versionId}`, 'info', 2600);
      } else if (event.code !== 0) {
        // 崩溃/异常退出：不再只丢一个退出码，直接告诉玩家原因和崩溃报告在哪
        openModal({
          title: '游戏异常退出',
          body: `<div class="col" style="gap:8px">
            <div class="kv"><span>版本</span><span>${esc(event.versionId)}</span></div>
            <div class="kv"><span>结束状态</span><span>${event.code === -1 ? '被强制结束或进程被系统关闭' : `异常退出（${esc(String(event.code))}）`}</span></div>
            ${
              event.crashHeadline
                ? `<div class="kv"><span>崩溃原因</span><span>${esc(event.crashHeadline)}</span></div>`
                : '<p class="text-xs muted" style="margin:0;line-height:1.8">这次没有生成崩溃报告，常见原因是内存给得太大、Java 版本不匹配，或者模组之间冲突。可以点下面的「打开日志目录」看最后几行。</p>'
            }
            ${event.crashReport ? `<div class="kv"><span>崩溃报告</span><span class="mono selectable">${esc(event.crashReport)}</span></div>` : ''}
            ${event.logFile ? `<div class="kv"><span>启动日志</span><span class="mono selectable">${esc(event.logFile)}</span></div>` : ''}
          </div>`,
          footer: `${event.crashReport ? '<button class="btn primary" data-crash>打开崩溃报告</button>' : ''}
                   <button class="btn" data-log>打开日志目录</button>
                   <button class="btn ghost" data-close>关闭</button>`,
          onMount(el) {
            const crashBtn = el.querySelector('[data-crash]');
            if (crashBtn) crashBtn.addEventListener('click', () => call('app:open-path', { target: event.crashReport }));
            el.querySelector('[data-log]').addEventListener('click', () => call('logs:open'));
          },
        });
      } else {
        toast(`游戏已退出（${event.versionId}）`, 'info', 3200);
      }
      if (state.page && state.page.onEvent) state.page.onEvent(event);
      return;
    }
    if (state.page && typeof state.page.onEvent === 'function') {
      state.page.onEvent(event);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const layer = $('#modalLayer');
      if (layer.classList.contains('show')) {
        layer.classList.remove('show');
        layer.innerHTML = '';
      } else if (state.stack.length) {
        goBack();
      }
    }
    if (e.key === 'F5') e.preventDefault();
  });
}

async function boot() {
  renderNav();
  initTopbar();
  initEvents();
  try {
    state.appInfo = await call('app:info');
    const ver = state.appInfo.version;
    const brandVer = document.querySelector('.brand-ver');
    if (brandVer) brandVer.textContent = `v${ver}`;
    const bootVer = document.getElementById('bootVer');
    if (bootVer) bootVer.textContent = `v${ver}`;
  } catch (err) {
    toast(err.message, 'err');
  }
  await navigate('home', {}, { push: false });
  await updateBell();
  // 离线安装包第一次启动：先走"昵称 + 补资源"向导
  try {
    const st = await call('setup:status');
    if (st && st.needed) {
      const { openSetupWizard } = await import('./setupwizard.js');
      openSetupWizard({ onDone: () => navigate('home', {}, { push: false }) });
    }
  } catch (_) {
    /* 普通安装没有这个流程 */
  }
  // 启动器重开 / 切页回来时，游戏可能还在跑：恢复右下角的"运行中"卡片
  try {
    const fx = await import('./launchfx.js');
    fx.restoreRunningCard();
  } catch (_) {
    /* ignore */
  }
  const overlay = $('#bootOverlay');
  setTimeout(() => {
    overlay.classList.add('hide');
    setTimeout(() => overlay.remove(), 500);
  }, 260);
  setInterval(updateBell, 60000);
}

boot();
