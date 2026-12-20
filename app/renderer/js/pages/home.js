import { call } from '../api.js';
import { $, icon, esc, fmtBytes, fmtDate, toast } from '../ui.js';
import { launchWithAnimation } from '../launchfx.js';
import { loadImage, drawHead, drawDefaultHead } from '../skinrender.js';

export async function mount(container, ctx) {
  const [info, versions, stats, skins] = await Promise.all([
    call('app:info'),
    call('versions:list'),
    call('system:stats'),
    call('skin:list'),
  ]);
  const settings = info.store;
  const account = settings.account || { name: 'Steve' };
  const lastId = settings.lastVersionId || (versions[0] && versions[0].id) || '';
  const skinFile = account.skin && skins.find((s) => s.path === account.skin);
  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 6) return '凌晨好';
    if (h < 12) return '早上好';
    if (h < 14) return '中午好';
    if (h < 19) return '下午好';
    return '晚上好';
  })();

  container.innerHTML = `
    <div class="page-head">
      <h1>${esc(greeting)}，${esc(account.name)}</h1>
      <p class="page-sub">${versions.length ? `已安装 ${versions.length} 个版本，随时可以开始游戏。` : '还没有安装任何游戏版本，先去下载一个吧。'}</p>
    </div>

    ${
      (info.running || []).length
        ? `<div class="hint-bar">
            <div class="hint-text">
              <b>${esc(info.running.join('、'))} 正在运行</b>
              <div class="text-xs muted">游戏窗口已经打开了（右下角也能看到运行时长）。关掉游戏后这里会自动变回「开始游戏」。</div>
            </div>
            <button class="btn sm danger" data-stop="${esc(info.running[0])}">停止游戏</button>
          </div>`
        : ''
    }

    <div class="hero">
      <div class="avatar"><canvas id="homeAvatar" width="62" height="62"></canvas></div>
      <div class="who">
        <div class="name">${esc(account.name)}<span class="tag">${account.type === 'msa' ? '正版账户' : '离线账户'}</span></div>
        <div class="meta">
          <span>上次游玩：${esc(lastId || '无')}</span>
          <span>内存：${esc(settings.memory.min)} – ${esc(settings.memory.max)} MB</span>
          <span>Java：${settings.javaPath ? esc(settings.javaPath.split('\\').pop()) : '自动检测'}</span>
        </div>
      </div>
      <div class="launch-side">
        <button class="btn ghost" id="homeAccount" title="切换账户 / 正版登录">${icon(account.type === 'msa' ? 'shield' : 'user')}${account.type === 'msa' ? '正版账户' : '登录'}</button>
        <select class="input" id="homeVersion" style="width:190px">
          ${versions.length
            ? versions.map((v) => `<option value="${esc(v.id)}" ${v.id === lastId ? 'selected' : ''}>${esc(v.id)}</option>`).join('')
            : '<option value="">没有可用版本</option>'}
        </select>
        <button class="btn primary lg" id="homeLaunch" ${versions.length ? '' : 'disabled'}>
          ${icon('play')}开始游戏
        </button>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat-card"><div class="label">已安装版本</div><div class="value">${stats.versionCount}<small>个</small></div></div>
      <div class="stat-card"><div class="label">模组数量</div><div class="value">${stats.modCount}<small>个</small></div></div>
      <div class="stat-card"><div class="label">可用内存</div><div class="value">${(stats.freeMem / 1024).toFixed(1)}<small>GB</small></div></div>
      <div class="stat-card"><div class="label">启动器占用</div><div class="value">${stats.rss}<small>MB</small></div></div>
    </div>

    <div class="home-grid">
      <div class="panel">
        <div class="panel-head"><h3>最近使用的版本</h3><div class="grow"></div>
          <button class="btn sm ghost" data-go="versions">全部版本</button>
        </div>
        <div class="pad" style="padding:10px 14px 14px">
          ${
            versions.length
              ? `<div class="list" style="margin-top:4px">
                  ${versions
                    .slice(0, 5)
                    .map(
                      (v) => `<div class="list-row" style="padding:10px 12px">
                        <div class="badge">${esc(v.loader.key === 'vanilla' ? versionBadge(v) : v.loader.label.slice(0, 2))}</div>
                        <div class="info">
                          <div class="title">${esc(v.id)}<span class="dim">${esc(v.loader.label)}</span></div>
                          <div class="sub"><span>Java ${esc(v.javaVersion)}</span><span>${fmtDate(v.releaseTime)}</span><span>${fmtBytes(v.size)}</span></div>
                        </div>
                        <div class="actions">
                          ${
                            (info.running || []).includes(v.id)
                              ? `<button class="btn sm danger" data-stop="${esc(v.id)}">停止</button>`
                              : `<button class="btn sm primary" data-launch="${esc(v.id)}">启动</button>`
                          }
                        </div>
                      </div>`,
                    )
                    .join('')}
                </div>`
              : `<div class="empty">${icon('package')}<div>还没有安装游戏版本</div><button class="btn sm" data-download>去下载</button></div>`
          }
        </div>
      </div>

      <div class="col" style="gap:14px">
        <div class="panel">
          <div class="panel-head"><h3>快捷操作</h3></div>
          <div class="pad" style="padding:12px">
            <div class="quick-grid" style="margin-top:2px">
              <button class="quick" data-go="mods">${icon('puzzle')}<span>模组管理</span></button>
              <button class="quick" data-go="linkup">${icon('link')}<span>联机</span></button>
              <button class="quick" data-go="skins">${icon('user')}<span>皮肤</span></button>
              <button class="quick" data-go="settings">${icon('gear')}<span>设置</span></button>
            </div>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><h3>启动器日志</h3><div class="grow"></div><button class="btn sm ghost" data-clear-log>清空</button></div>
          <div class="pad" style="padding:12px"><div class="console log-box" id="homeLog">等待启动…</div></div>
        </div>
      </div>
    </div>`;

  function versionBadge(v) {
    const num = String(v.id).match(/\d+\.\d+/);
    return num ? num[0] : 'MC';
  }

  const avatarCanvas = $('#homeAvatar', container);
  if (account.type === 'msa' && account.skinUrl) {
    try {
      const img = await loadImage(String(account.skinUrl).replace(/^http:\/\//i, 'https://'));
      drawHead(avatarCanvas, img, 8);
    } catch (_) {
      drawDefaultHead(avatarCanvas, 8);
    }
  } else if (skinFile) {
    try {
      const img = await loadImage((await call('skin:load', { filePath: skinFile.path })).dataUrl);
      drawHead(avatarCanvas, img, 8);
    } catch (_) {
      drawDefaultHead(avatarCanvas, 8);
    }
  } else {
    drawDefaultHead(avatarCanvas, 8);
  }

  const launch = async (id) => {
    const version = versions.find((v) => v.id === id);
    if (!version) return toast('找不到该版本', 'err');
    const res = await launchWithAnimation(version, { accountName: account.name });
    if (res.ok) {
      await call('settings:patch', { lastVersionId: id });
      const select = $('#homeVersion');
      if (select) select.value = id;
    }
  };

  $('#homeLaunch', container).addEventListener('click', () => {
    const id = $('#homeVersion', container).value;
    if (id) launch(id);
  });
  container.querySelectorAll('[data-launch]').forEach((btn) => {
    btn.addEventListener('click', () => launch(btn.dataset.launch));
  });
  container.querySelectorAll('[data-stop]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const stopped = await call('versions:stop', { id: btn.dataset.stop });
      toast(stopped ? '已发送停止指令' : '该版本当前没有运行中的进程', stopped ? 'ok' : 'info');
      ctx.navigate('home', {}, { push: false });
    });
  });
  container.querySelectorAll('[data-go]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.navigate(btn.dataset.go));
  });
  const dl = container.querySelector('[data-download]');
  if (dl) {
    dl.addEventListener('click', async () => {
      const mod = await import('./downloads.js');
      mod.openDownloadCenter({ onInstalled: () => ctx.navigate('versions', {}, { push: false }) });
    });
  }
  container.querySelector('[data-clear-log]').addEventListener('click', () => {
    $('#homeLog', container).textContent = '';
  });

  $('#homeAccount', container).addEventListener('click', async () => {
    const { openAccountDialog } = await import('../account.js');
    openAccountDialog({ onChanged: () => ctx.navigate('home', {}, { push: false }) });
  });

  return {
    onEvent(event) {
      if (event.type === 'account-changed') {
        ctx.navigate('home', {}, { push: false });
        return;
      }
      if (event.type === 'launch-started' || event.type === 'launch-exit') {
        // 游戏起来 / 退出后首页跟着变（按钮从"开始游戏"变成"运行中"，反之亦然）
        ctx.navigate('home', {}, { push: false });
        return;
      }
      if (event.type === 'launch-log') {
        const box = $('#homeLog', container);
        if (!box) return;
        const line = document.createElement('div');
        line.textContent = event.line.trim();
        if (event.stream === 'stderr') line.className = 'l-err';
        box.appendChild(line);
        box.scrollTop = box.scrollHeight;
        while (box.childElementCount > 200) box.removeChild(box.firstChild);
      }
      if (event.type === 'launch-exit') {
        const box = $('#homeLog', container);
        if (box) {
          const line = document.createElement('div');
          line.className = event.code === 0 ? 'l-ok' : 'l-sys';
          line.textContent = `—— 游戏退出（code ${event.code}）——`;
          box.appendChild(line);
        }
      }
    },
  };
}
