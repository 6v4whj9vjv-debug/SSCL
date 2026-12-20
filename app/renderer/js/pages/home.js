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
  const running = info.running || [];
  const lastId = settings.lastVersionId || (versions[0] && versions[0].id) || '';
  const last = versions.find((v) => v.id === lastId) || versions[0] || null;
  const skinFile = account.skin && skins.find((s) => s.path === account.skin);
  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 6) return '凌晨好';
    if (h < 12) return '早上好';
    if (h < 14) return '中午好';
    if (h < 19) return '下午好';
    return '晚上好';
  })();
  const memUse = stats.totalMem ? Math.round(((stats.totalMem - stats.freeMem) / stats.totalMem) * 100) : 0;
  const rssPct = Math.min(100, Math.round(((stats.rss || 0) / 8192) * 100));

  container.innerHTML = `
    <div class="home-top">
      <div class="who">
        <p class="eyebrow">SSCL · v${esc(info.version || '')}</p>
        <h1>${esc(greeting)}，${esc(account.name)}</h1>
        <div class="sub">${
          versions.length
            ? `已安装 ${versions.length} 个版本，${stats.modCount} 个模组就绪。`
            : '还没有安装游戏版本，先从一个版本开始。'
        }</div>
      </div>
      <button class="btn" id="homeAccount" title="切换账户 / 正版登录">
        ${icon(account.type === 'msa' ? 'shield' : 'user')}
        ${account.type === 'msa' ? '正版账户' : '登录账户'}
      </button>
    </div>

    <div class="play-card">
      <img class="cube-mark" src="../assets/icon.png" alt="" draggable="false" />
      <div class="label">上次游玩</div>
      <div class="ver-name">
        ${esc(last ? last.id : '还没有版本')}
        <small>${esc(last ? last.loader.label : '选择或安装一个版本')}</small>
      </div>
      <div class="chips">
        <span class="kv-chip">Java <b>${esc(last ? last.javaVersion : '—')}</b></span>
        <span class="kv-chip">内存 <b>${esc(settings.memory.min)} – ${esc(settings.memory.max)} MB</b></span>
        <span class="kv-chip">模组 <b>${stats.modCount} 个</b></span>
        <span class="kv-chip">${esc(last && last.isolated ? '独立 mods' : '模组与存档共用')}</span>
        ${
          running.length
            ? `<span class="runtime-pill"><span class="dot"></span>${esc(running.join('、'))} 运行中</span>`
            : ''
        }
      </div>
      <div class="play-actions">
        <select class="input" id="homeVersion">
          ${versions.length
            ? versions.map((v) => `<option value="${esc(v.id)}" ${v.id === lastId ? 'selected' : ''}>${esc(v.id)}</option>`).join('')
            : '<option value="">没有可用版本</option>'}
        </select>
        <button class="btn primary lg" id="homeLaunch" ${versions.length ? '' : 'disabled'}>
          ${icon('play')}开始游戏
        </button>
        ${
          running.length
            ? `<button class="btn lg danger" data-stop="${esc(running[0])}">${icon('stop')}停止游戏</button>`
            : ''
        }
        <button class="btn ghost" data-go="versions">版本与整合包 ${icon('arrowRight')}</button>
      </div>
    </div>

    <div class="feature-grid">
      <button class="feature" data-go="direct">
        <span class="f-icon">${icon('globe')}</span>
        <h4>联机，不用公网 IP</h4>
        <p>六位房间码 + sscl:// 邀请链接，朋友点开就进房间；进房前自动比对模组，缺哪个一目了然。</p>
        <span class="f-go">去开房 ${icon('arrowRight')}</span>
      </button>
      <button class="feature" data-go="modpanel">
        <span class="f-icon">${icon('package')}</span>
        <h4>整合包一键分发</h4>
        <p>一键安装包把启动器、Java、版本和模组打成一个 exe，对方双击就能玩，不用配环境。</p>
        <span class="f-go">打开资源库 ${icon('arrowRight')}</span>
      </button>
      <button class="feature" data-go="versions">
        <span class="f-icon">${icon('chart')}</span>
        <h4>运行状态看得见</h4>
        <p>启动分五步显示进度，进游戏后显示时长、模组数、内存占用，随时停止进程树。</p>
        <span class="f-go">查看版本 ${icon('arrowRight')}</span>
      </button>
    </div>

    <div class="home-columns">
      <section class="panel">
        <div class="panel-head">
          <h3>最近使用的版本</h3>
          <div class="grow" style="flex:1"></div>
          <button class="btn sm ghost" data-go="versions">全部版本</button>
        </div>
        <div style="padding:10px 14px 14px">
          ${
            versions.length
              ? `<div class="list" style="margin-top:4px">
                  ${versions
                    .slice(0, 6)
                    .map(
                      (v) => `<div class="list-row" style="padding:11px 12px">
                        <div class="badge">${esc(v.loader.key === 'vanilla' ? versionBadge(v) : v.loader.label.slice(0, 2))}</div>
                        <div class="info">
                          <div class="title">${esc(v.id)}<span class="dim" style="color:var(--text-mute);font-size:11px">${esc(v.loader.label)}</span></div>
                          <div class="sub"><span>Java ${esc(v.javaVersion)}</span><span>${fmtDate(v.releaseTime)}</span><span>${fmtBytes(v.size)}</span></div>
                        </div>
                        <div class="actions">
                          ${
                            running.includes(v.id)
                              ? `<button class="btn sm danger" data-stop="${esc(v.id)}">停止</button>`
                              : `<button class="btn sm" data-launch="${esc(v.id)}">启动</button>`
                          }
                        </div>
                      </div>`,
                    )
                    .join('')}
                </div>`
              : `<div class="empty">${icon('cube')}<div>还没有安装游戏版本</div><button class="btn sm" data-download>去下载</button></div>`
          }
        </div>
      </section>

      <div class="col" style="gap:14px;display:flex;flex-direction:column">
        <section class="panel">
          <div class="panel-head"><h3>运行与性能</h3></div>
          <div style="padding:6px 18px 16px">
            <div class="perf-row">
              <div class="p-label">系统内存</div>
              <div class="p-bar"><i style="width:${memUse}%"></i></div>
              <div class="p-val">${(stats.totalMem - stats.freeMem).toFixed(1)} / ${stats.totalMem.toFixed(1)} GB</div>
            </div>
            <div class="perf-row">
              <div class="p-label">启动器占用</div>
              <div class="p-bar"><i style="width:${rssPct}%"></i></div>
              <div class="p-val">${stats.rss} MB</div>
            </div>
            <div class="perf-row">
              <div class="p-label">游戏状态</div>
              <div class="p-bar"><i style="width:${running.length ? 100 : 0}%"></i></div>
              <div class="p-val">${running.length ? esc(running.join('、')) : '未运行'}</div>
            </div>
            <div class="inline-actions" style="margin-top:14px">
              <button class="btn sm ghost" data-go="defaults">${icon('sliders')}内存与 JVM</button>
              <button class="btn sm ghost" data-go="settings">${icon('gear')}设置</button>
            </div>
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><h3>快捷入口</h3></div>
          <div style="padding:12px 14px 16px">
            <div class="quick-grid" style="margin-top:2px">
              <button class="quick" data-go="mods">${icon('puzzle')}<span>模组</span></button>
              <button class="quick" data-go="modpanel">${icon('grid')}<span>资源库</span></button>
              <button class="quick" data-go="skins">${icon('user')}<span>皮肤</span></button>
              <button class="quick" data-go="servers">${icon('server')}<span>服务器</span></button>
            </div>
          </div>
        </section>
      </div>
    </div>

    <details class="panel" style="margin-top:14px">
      <summary class="panel-head" style="cursor:pointer;list-style:none;padding-bottom:14px">
        <h3>启动器日志</h3>
        <div style="flex:1"></div>
        <span class="text-xs muted">展开 / 收起</span>
      </summary>
      <div style="padding:0 14px 14px"><div class="console log-box" id="homeLog">等待启动…</div></div>
    </details>`;

  function versionBadge(v) {
    const num = String(v.id).match(/\d+\.\d+/);
    return num ? num[0] : 'MC';
  }

  const avatarCanvas = $('#homeAvatar', container);
  if (avatarCanvas) {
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
    },
  };
}
