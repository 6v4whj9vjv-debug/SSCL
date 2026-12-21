import { call, onEvent } from './api.js';
import { $, icon, esc, openModal, toast, timeAgo } from './ui.js';
import { updateRunningCard } from './launchfx.js';

// 左侧窄栏只放 4 个常用入口，其余全部收进「更多」抽屉
const RAIL = [
  { id: 'home', label: '首页', icon: 'home' },
  { id: 'versions', label: '游戏', icon: 'gamepad' },
  { id: 'modpanel', label: '资源', icon: 'grid' },
  { id: 'direct', label: '联机', icon: 'globe' },
];

const SHEET_GROUPS = [
  {
    title: '游戏',
    items: [
      { id: 'versions', label: '游戏版本', icon: 'package' },
      { id: 'downloads', label: '下载中心', icon: 'download', action: 'downloads' },
      { id: 'servers', label: '服务器列表', icon: 'server' },
      { id: 'logs', label: '启动日志', icon: 'archive' },
    ],
  },
  {
    title: '资源管理',
    items: [
      { id: 'mods', label: '模组', icon: 'puzzle' },
      { id: 'resourcepacks', label: '资源包', icon: 'palette' },
      { id: 'shaderpacks', label: '光影包', icon: 'sparkles' },
      { id: 'saves', label: '存档', icon: 'archive' },
      { id: 'modpanel', label: '资源库（在线下载）', icon: 'grid' },
    ],
  },
  {
    title: '联机',
    items: [{ id: 'direct', label: '联机（房间码 / 邀请链接）', icon: 'globe' }],
  },
  {
    title: '个性化',
    items: [
      { id: 'skins', label: '皮肤', icon: 'user' },
      { id: 'defaults', label: '默认配置', icon: 'sliders' },
      { id: 'settings', label: '设置', icon: 'gear' },
    ],
  },
];

const LABELS = (() => {
  const map = { home: '首页', versions: '游戏版本', modpanel: '资源库', direct: '联机', logs: '启动日志' };
  for (const group of SHEET_GROUPS) for (const item of group.items) map[item.id] = item.label;
  map.linkup = '联机 · 其他方式';
  return map;
})();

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
  logs: './pages/logs.js',
  defaults: './pages/defaults.js',
  skins: './pages/skins.js',
  settings: './pages/settings.js',
};

const state = {
  route: '',
  stack: [],
  params: {},
  appInfo: null,
  page: null,
  unread: 0,
};

const viewport = $('#viewport');

function renderNav() {
  const rail = $('#railNav');
  rail.innerHTML = RAIL.map(
    (item) => `<button class="rail-item" data-route="${item.id}" title="${esc(item.label)}">
      ${icon(item.icon)}<span>${esc(item.label)}</span>
    </button>`,
  ).join('');
  rail.querySelectorAll('[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  const body = $('#sheetBody');
  body.innerHTML = SHEET_GROUPS.map(
    (group) => `<div class="sheet-group">
      <div class="g-title">${esc(group.title)}</div>
      ${group.items
        .map(
          (item) => `<button class="sheet-item" data-route="${item.id}" data-action="${item.action || ''}">
            ${icon(item.icon)}<span>${esc(item.label)}</span>
          </button>`,
        )
        .join('')}
    </div>`,
  ).join('');
  body.querySelectorAll('[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeSheet();
      if (btn.dataset.action === 'downloads') {
        openDownloads();
        return;
      }
      navigate(btn.dataset.route);
    });
  });
  markActive();
}

function markActive() {
  const inSheet = !RAIL.some((item) => item.id === state.route);
  document.querySelectorAll('#railNav [data-route]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === state.route);
  });
  document.querySelectorAll('#sheetBody [data-route]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === state.route);
  });
  const more = $('#btnMore');
  if (more) more.classList.toggle('has-active', inSheet);
  const crumb = $('#crumb');
  if (crumb) crumb.textContent = LABELS[state.route] || 'SSCL';
  const back = $('#btnBack');
  if (back) back.classList.toggle('show', state.stack.length > 0);
}

function openSheet() {
  const sheet = $('#moreSheet');
  const mask = $('#sheetMask');
  mask.hidden = false;
  requestAnimationFrame(() => {
    sheet.classList.add('show');
    mask.classList.add('show');
  });
  sheet.setAttribute('aria-hidden', 'false');
}

function closeSheet() {
  const sheet = $('#moreSheet');
  const mask = $('#sheetMask');
  sheet.classList.remove('show');
  mask.classList.remove('show');
  sheet.setAttribute('aria-hidden', 'true');
  setTimeout(() => {
    if (!mask.classList.contains('show')) mask.hidden = true;
  }, 220);
}

function sheetOpen() {
  return $('#moreSheet').classList.contains('show');
}

async function openDownloads() {
  const mod = await import('./pages/downloads.js');
  mod.openDownloadCenter({ onInstalled: () => navigate('versions') });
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
  // 换页时先铺骨架，别让玩家对着空白等一两秒（原来的"加载中…"一行小字看起来就像白屏）
  viewport.innerHTML = `<div class="page-skeleton">
    <div class="sk-block sk-title"></div>
    <div class="sk-block sk-sub"></div>
    <div class="sk-block sk-card"></div>
    <div class="sk-block sk-card short"></div>
    <div class="sk-block sk-card"></div>
  </div>`;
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
  // 焦点策略：换页后不要把焦点留在输入框/下拉里，否则输入法会被抢成中文，
  // 玩家在别处打字时光标会被吸回启动器。
  const active = document.activeElement;
  if (active && active !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
    active.blur();
  }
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

  $('#btnDownload').addEventListener('click', openDownloads);

  $('#btnMore').addEventListener('click', () => (sheetOpen() ? closeSheet() : openSheet()));
  $('#btnSheetClose').addEventListener('click', closeSheet);
  $('#sheetMask').addEventListener('click', closeSheet);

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
  const external = info.external || [];
  const rows = [
    ['启动器版本', info.version],
    ['当前游戏目录', info.gameDir],
    ['上一次的目录', info.gameDirPrev || '（还没有切换过）'],
    ['Java 运行环境', '已就绪'],
    ['已安装版本', `${stats.versionCount} 个`],
    ['当前版本模组', `${stats.lastModCount || 0} 个`],
    ['本机内存', `可用 ${(stats.freeMem / 1024).toFixed(1)} GB / 共 ${(stats.totalMem / 1024).toFixed(1)} GB`],
    ['本机局域网 IP', (info.ips || []).map((i) => i.address).join('、') || '未连接网络'],
  ];
  if (external.length) {
    rows.push(['后台游戏进程', external.map((p) => `${p.versionId || '未知'} (PID ${p.pid})`).join('、')]);
  }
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
    if (event.type === 'launch-stage' && event.stage === 'world') {
      updateRunningCard({ text: event.text, progress: typeof event.progress === 'number' ? event.progress : undefined });
      return;
    }
    if (event.type === 'launch-log') {
      // 把游戏输出的关键行变成运行卡片上会变的进度文案，黑屏期间也有东西可看
      const line = String(event.line || '');
      const step = (() => {
        if (/Loading \d+ mods/i.test(line)) return line.match(/Loading \d+ mods/i)[0].replace('Loading', '正在加载');
        if (/Backend library: LWJGL/i.test(line)) return '正在初始化图形库（LWJGL）';
        if (/Sound engine started/i.test(line)) return '声音引擎已就绪，正在加载材质';
        if (/Created: .*atlas/i.test(line)) return '正在加载材质与界面';
        if (/Preparing spawn area: (\d+)%/i.test(line)) return `正在进入存档 · 生成地形 ${line.match(/Preparing spawn area: (\d+)%/i)[1]}%`;
        return '';
      })();
      if (step) updateRunningCard({ text: step });
    }
    if (event.type === 'launch-world') {
      updateRunningCard({
        text: event.phase === 'ready' ? '已进入存档，可以开始玩了' : event.text || '正在进入存档',
        progress: event.phase === 'ready' ? 100 : undefined,
      });
      return;
    }
    if (event.type === 'launch-ready') {
      updateRunningCard({
        text: event.quickPlay
          ? `已进入游戏，正在进入存档「${event.quickPlay}」`
          : '已进入主界面，选一个存档就能开始（进档进度会显示在这里）',
      });
      return;
    }
    if (event.type === 'launch-exit') {
      if (event.stopped) {
        toast(`已停止 ${event.versionId}`, 'info', 2600);
      } else if (event.code !== 0) {
        // 崩溃/异常退出：不只要退出码，给出原因、最后几行输出和日志位置
        const tail = String(event.tail || '').trim();
        openModal({
          title: '游戏异常退出',
          body: `<div class="col" style="gap:8px">
            <div class="kv"><span>版本</span><span>${esc(event.versionId)}</span></div>
            <div class="kv"><span>结束状态</span><span>${esc(event.reason || (event.code === -1 ? '进程被强制结束或异常终止' : `异常退出（${event.code}）`))}</span></div>
            ${
              event.crashHeadline
                ? `<div class="kv"><span>崩溃原因</span><span>${esc(event.crashHeadline)}</span></div>`
                : '<p class="text-xs muted" style="margin:0;line-height:1.8">这次没有生成崩溃报告。常见原因是内存太大、Java 版本不匹配或模组冲突；下面是游戏退出前的最后几行输出。</p>'
            }
            ${event.crashReport ? `<div class="kv"><span>崩溃报告</span><span class="mono selectable">${esc(event.crashReport)}</span></div>` : ''}
            ${event.logFile ? `<div class="kv"><span>启动日志</span><span class="mono selectable">${esc(event.logFile)}</span></div>` : ''}
            ${tail ? `<div class="log-viewer mono" style="max-height:180px;overflow:auto;margin-top:4px;font-size:11px;line-height:1.7">${esc(tail)}</div>` : ''}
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
      if (sheetOpen()) {
        closeSheet();
      } else if (layer.classList.contains('show')) {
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
    const sheetVer = document.getElementById('sheetVer');
    if (sheetVer) sheetVer.textContent = `v${ver} · 全部功能`;
    const bootVer = document.getElementById('bootVer');
    if (bootVer) bootVer.textContent = `v${ver}`;
  } catch (err) {
    toast(err.message, 'err');
  }
  await navigate('home', {}, { push: false });
  await updateBell();
  // 首次启动（还没选过目录）：把扫描到的游戏目录列出来让玩家选一次，选中后固定使用
  try {
    if (state.appInfo && state.appInfo.store && !state.appInfo.store.gameDirPickedAt) {
      const { openFirstRunDirDialog } = await import('./dirdialog.js');
      openFirstRunDirDialog({ onDone: () => navigate('home', {}, { push: false }) });
    }
  } catch (_) {
    /* 目录选择失败不影响启动器启动 */
  }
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
