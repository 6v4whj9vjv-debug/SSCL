import { call } from '../api.js';
import { $, icon, esc, fmtBytes, fmtDate, toast, confirmDialog } from '../ui.js';
import { launchWithAnimation } from '../launchfx.js';
import { loadImage, drawHead, drawDefaultHead } from '../skinrender.js';

export async function mount(container, ctx) {
  const [info, versions, stats, skins, dirs] = await Promise.all([
    call('app:info'),
    call('versions:list'),
    call('system:stats'),
    call('skin:list'),
    call('game:dirs').catch(() => null),
  ]);
  const settings = info.store;
  const account = settings.account || { name: 'Steve' };
  const running = info.running || [];
  const external = info.external || [];
  const lastId = settings.lastVersionId || (versions[0] && versions[0].id) || '';
  // 上次玩的版本如果已经损坏（缺 json），不能拿来当首屏主版本，否则一点启动就报错
  const last =
    versions.find((v) => v.id === lastId && !v.corrupted) ||
    versions.find((v) => !v.corrupted) ||
    versions[0] ||
    null;
  const playableVersions = versions.filter((v) => !v.corrupted);
  const brokenCount = versions.length - playableVersions.length;
  const skinFile = account.skin && skins.find((s) => s.path === account.skin);
  // 模组数只认"这个版本实际会加载的 mods 目录"，和版本列表/启动确认框/资源面板同一个来源
  const modCount = last ? last.modCount || 0 : 0;
  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 6) return '凌晨好';
    if (h < 12) return '早上好';
    if (h < 14) return '中午好';
    if (h < 19) return '下午好';
    return '晚上好';
  })();
  // system:stats 给的是 MB，界面统一按 GB 显示（原来直接把 MB 当 GB 显示成 14952.0 GB）
  const usedMemGB = (stats.totalMem - stats.freeMem) / 1024;
  const totalMemGB = stats.totalMem / 1024;
  const memUse = stats.totalMem ? Math.round(((stats.totalMem - stats.freeMem) / stats.totalMem) * 100) : 0;
  const rssPct = Math.min(100, Math.round(((stats.rss || 0) / (stats.totalMem || 8192)) * 100));

  // 后台还有游戏在跑时给一条能直接处理的提示（强退过的玩家最需要这个）
  // 目录对齐提示：默认目录和"最近装/玩的实例"不在一个地方时，首页直接把选择摆出来
  const currentDirInfo = (dirs && dirs.current) || { path: info.gameDir, count: versions.length, newest: 0 };
  const suggestDir = (dirs && dirs.suggest) || null;
  const autoNote = info.store.gameDirAutoNote || '';

  const externalBar = (list) =>    list && list.length
      ? `<div class="external-bar">
          <span class="dot warn"></span>
          <div class="eb-text">
            <b>${esc(list.map((p) => p.versionId || `PID ${p.pid}`).join('、'))} 还在后台运行</b>
            <span>不是当前启动器启动的（多半是上次强退留下的）。现在再启动会双开，存档目录也会被 session.lock 锁住。</span>
          </div>
          <button class="btn sm" data-kill="${esc(list[0].pid)}">结束这个进程</button>
        </div>`
      : '';

  container.innerHTML = `
    <div class="home-top">
      <div class="who">
        <p class="eyebrow">SSCL · v${esc(info.version || '')}</p>
        <h1>${esc(greeting)}，${esc(account.name)}</h1>
        <div class="sub">${
          versions.length
            ? `已安装 ${versions.length} 个版本${brokenCount ? `（其中 ${brokenCount} 个缺 json，列表里标了「损坏」）` : ''}，当前版本 ${modCount} 个模组。`
            : '还没有安装游戏版本，先从一个版本开始。'
        }</div>
        <button class="dir-line" id="homeDir" title="切换 / 恢复游戏目录">
          ${icon('folderOpen')}<span class="dir-path">${esc(info.gameDir || '')}</span>
          <span class="dir-op">切换 / 恢复</span>
        </button>
        ${
          autoNote
            ? `<div class="hint-bar compact" id="homeDirNote" data-note="${esc(autoNote)}">
                <div class="hint-text"><b>${esc(autoNote)}</b></div>
                <button class="btn sm ghost" data-restore>恢复上一次</button>
                <button class="btn sm ghost" data-ack>知道了</button>
              </div>`
            : ''
        }
        ${
          suggestDir
            ? `<div class="hint-bar compact" id="homeDirSuggest">
                <div class="hint-text">
                  <b>${suggestDir.hasLast ? '你最近用的实例在另一个目录里' : '另一个目录里有更新的实例'}：${esc(suggestDir.path)}（${suggestDir.count} 个版本）</b>
                  <div class="text-xs muted">现在读取的是 ${esc(currentDirInfo.path)}（${currentDirInfo.count} 个版本）。切过去只改读取位置，随时可以切回来。</div>
                </div>
                <button class="btn sm primary" data-switch="${esc(suggestDir.path)}">切过去</button>
              </div>`
            : ''
        }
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
        <span class="kv-chip">模组 <b>${modCount} 个</b></span>
        <span class="kv-chip" title="${esc(last && last.modsDir ? last.modsDir : '')}">${
          esc(last && last.isolated ? '独立模组（只给这个版本）' : '共用模组（和所有版本共用）')
        }</span>
        ${
          running.length
            ? `<span class="runtime-pill"><span class="dot"></span>${esc(running.join('、'))} 运行中</span>`
            : ''
        }
      </div>
      <div id="homeExternal">${externalBar(external)}</div>
      <div class="play-actions">
        <select class="input" id="homeVersion">
          ${playableVersions.length
            ? playableVersions.map((v) => `<option value="${esc(v.id)}" ${v.id === (last && last.id) ? 'selected' : ''}>${esc(v.id)}</option>`).join('')
            : '<option value="">没有可用版本</option>'}
        </select>
        <button class="btn primary lg" id="homeLaunch" ${playableVersions.length ? '' : 'disabled'}>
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
            versions.length && playableVersions.length
              ? `<div class="list" style="margin-top:4px">
                  ${playableVersions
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
              <div class="p-val">${usedMemGB.toFixed(1)} / ${totalMemGB.toFixed(1)} GB</div>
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

  // 当前游戏目录直接点开就能切换 / 恢复上一次，不用再回头找设置页
  const dirBtn = $('#homeDir', container);
  if (dirBtn) {
    dirBtn.addEventListener('click', async () => {
      const { openGameDirDialog } = await import('../dirdialog.js');
      openGameDirDialog({ onChanged: () => ctx.navigate('home', {}, { push: false }) });
    });
  }

  const dirNote = $('#homeDirNote', container);
  if (dirNote) {
    dirNote.querySelector('[data-ack]').addEventListener('click', async () => {
      await call('settings:patch', { gameDirAutoNote: '' }).catch(() => {});
      dirNote.remove();
    });
    dirNote.querySelector('[data-restore]').addEventListener('click', async () => {
      try {
        const res = await call('game:restore-dir');
        await call('settings:patch', { gameDirAutoNote: '' }).catch(() => {});
        toast(`已恢复到 ${res.after.path}（${res.after.count} 个版本）`, 'ok', 4200);
        ctx.navigate('home', {}, { push: false });
      } catch (err) {
        toast(`恢复失败：${err.message}`, 'err', 4600);
      }
    });
  }
  const dirSuggest = $('#homeDirSuggest', container);
  if (dirSuggest) {
    dirSuggest.querySelector('[data-switch]').addEventListener('click', async () => {
      const target = dirSuggest.querySelector('[data-switch]').dataset.switch;
      const yes = await confirmDialog({
        title: '切到最近的实例目录',
        message:
          `现在读取：${currentDirInfo.path}（${currentDirInfo.count} 个版本）\n` +
          `切换到：${target}\n\n只改启动器读取的位置，不会移动或删除文件；原来的目录会记着，可以随时恢复。`,
        confirmText: '切换过去',
      });
      if (!yes) return;
      try {
        const res = await call('game:switch-dir', { dir: target });
        toast(`已切换到 ${res.after.path}（${res.after.count} 个版本）`, 'ok', 4200);
        ctx.navigate('home', {}, { push: false });
      } catch (err) {
        toast(`切换失败：${err.message}`, 'err', 5000);
      }
    });
  }
  const bindKill = (scope) => {
    scope.querySelectorAll('[data-kill]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const yes = await confirmDialog({
          title: '结束后台游戏进程',
          message:
            '这个游戏不是现在这个启动器启动的（多半是上次强退留下的）。结束后等 5–10 秒再启动，存档不会坏；如果那个游戏窗口还能打开，直接关掉窗口更稳妥。',
          confirmText: '结束进程',
          danger: true,
        });
        if (!yes) return;
        const res = await call('processes:kill', { pid: Number(btn.dataset.kill) }).catch(() => null);
        toast(res && res.killed ? '已结束后台游戏进程' : '进程可能已经退出', res && res.killed ? 'ok' : 'info');
        ctx.navigate('home', {}, { push: false });
      });
    });
  };
  bindKill(container);
  // app:info 用的是缓存，这里补一次最新的后台进程状态
  call('processes:list')
    .then((res) => {
      const box = $('#homeExternal', container);
      if (!box) return;
      const list = (res && res.external) || [];
      box.innerHTML = externalBar(list);
      bindKill(box);
    })
    .catch(() => {});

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
