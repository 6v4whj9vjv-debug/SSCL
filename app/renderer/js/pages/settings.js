import { call } from '../api.js';
import { $, icon, esc, toast, confirmDialog } from '../ui.js';

export async function mount(container, ctx) {
  let settings = await call('settings:get');
  let stats = await call('system:stats');
  // 下载完成后仍会收到几条滞后的进度事件，用这个标记避免把结果区覆盖回"正在下载"
  let downloadActive = false;

  function applyBackground(value) {
    const aurora = document.querySelector('.aurora');
    if (aurora) aurora.style.opacity = String(value);
  }

  function render() {
    container.innerHTML = `
      <div class="page-head">
        <h1>设置</h1>
        <p class="page-sub">启动器运行环境与界面偏好。</p>
      </div>

      <div class="cfg-grid" style="margin-top:18px">
        <div class="panel">
          <div class="panel-head"><h3>游戏目录</h3></div>
          <div class="pad">
            <div class="gd-now">
              <div class="gd-label">当前读取的游戏目录（${stats.versionCount} 个版本）</div>
              <div class="gd-path mono selectable">${esc(settings.gameDir)}</div>
            </div>
            <div class="inline-actions mt-14">
              <button class="btn" id="stDirSwitch">${icon('folderOpen')}切换 / 恢复目录</button>
              <button class="btn ghost" id="stOpen">打开目录</button>
            </div>
            <span class="hint" style="display:block;margin-top:10px">版本、模组、资源包、存档都从这里读取。切换只改读取位置，不会移动或删除文件，随时能恢复上一次。</span>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>界面</h3></div>
          <div class="pad">
            <div class="field"><label>背景强度 <span class="accent" id="stBgLabel">${Math.round((settings.bgIntensity || 1) * 100)}%</span></label>
              <input type="range" class="range" id="stBg" min="20" max="140" step="5" value="${Math.round((settings.bgIntensity || 1) * 100)}" style="width:100%">
              <span class="hint">调整启动器背景光晕的浓淡</span>
            </div>
            <div class="cfg-row mt-14">
              <div>
                <div class="cfg-label">启动动画</div>
                <div class="cfg-desc">启动器打开时播放启动画面与进度动画（下次启动生效）</div>
              </div>
              <button class="switch ${settings.splash === false ? '' : 'on'}" id="stSplash"></button>
            </div>
            <div class="cfg-row">
              <div>
                <div class="cfg-label">启动游戏过渡动画</div>
                <div class="cfg-desc">点击开始游戏时显示版本校验与参数构建动画</div>
              </div>
              <button class="switch ${settings.launchAnimation === false ? '' : 'on'}" id="stLaunchFx"></button>
            </div>
            <div class="cfg-row">
              <div>
                <div class="cfg-label">切到后台时游戏不暂停（默认开启）</div>
                <div class="cfg-desc">会改写该版本真正生效的那个 <span class="mono">options.txt</span> 里的 <span class="mono">pauseOnLostFocus</span>（隔离实例在 <span class="mono">versions/&lt;版本&gt;</span>，共用版本在游戏根目录；首次修改前备份为 <span class="mono">options.txt.sscl-backup</span>）。关掉后完全不动你的设置，拍图/挂机时游戏会按原版行为暂停。</div>
              </div>
              <button class="switch ${settings.pauseOnLostFocus === false ? '' : 'on'}" id="stPause"></button>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>通知</h3></div>
          <div class="pad">
            <div class="kv"><span>通知数量</span><span id="stNotifCount">读取中…</span></div>
            <div class="inline-actions mt-14">
              <button class="btn" id="stNotifView">查看通知</button>
              <button class="btn danger" id="stNotifClear">清空通知</button>
            </div>
            <div class="text-xs muted mt-14">游戏启动、版本下载、联机状态变化都会记录到通知中心。</div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>检查更新</h3><div class="grow"></div><span class="pill" id="stUpdPill">未检查</span></div>
          <div class="pad">
            <div class="field"><label>更新源</label>
              <input class="input" id="stUpdSource" placeholder="https://github.com/owner/repo 或 https://你的域名/sscl-latest.json" value="${esc((settings.update && settings.update.source) || '')}">
              <span class="hint">支持 GitHub Releases 仓库地址，或静态 JSON：{"version":"0.1.2","url":"安装包直链","notes":"更新说明"}</span>
            </div>
            <div class="inline-actions mt-14">
              <button class="btn primary" id="stUpdCheck">${icon('refresh')}检查更新</button>
              <button class="btn ghost" id="stUpdSave">${icon('save')}保存更新源</button>
              <button class="btn sm ghost" id="stUpdOpen">打开下载目录</button>
            </div>
            <div class="progress hidden" id="stUpdBar" style="margin-top:12px"><i id="stUpdProgress"></i></div>
            <div id="stUpdResult" style="margin-top:12px;font-size:11.5px;line-height:1.8;color:var(--text-mute)">还没有检查过。更新源留空时不会联网。</div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h3>关于</h3></div>
          <div class="pad">
            <div class="about-brand">
              <img src="../assets/icon.png" alt="SSCL" draggable="false" />
              <div>
                <div class="about-name">SSCL</div>
                <div class="about-note">干净、无广告的 Minecraft 启动器</div>
              </div>
            </div>
            <div class="kv"><span>启动器</span><span>SSCL ${esc(settings.version || '')}</span></div>
            <div class="kv"><span>运行环境</span><span>Electron · Windows</span></div>
            <div class="kv"><span>配置目录</span><span class="selectable" style="max-width:260px">${esc(ctx.appInfo ? ctx.appInfo.userData : '')}</span></div>
            <div class="kv"><span>已安装版本</span><span>${stats.versionCount} 个</span></div>
            <div class="kv"><span>当前版本模组</span><span>${stats.lastModCount || 0} 个</span></div>
            <div class="inline-actions mt-14">
              <button class="btn" id="stConfigDir">打开配置目录</button>
              <button class="btn ghost" id="stGameDir">打开游戏目录</button>
            </div>
          </div>
        </div>
      </div>`;

    const bg = $('#stBg', container);
    bg.addEventListener('input', () => {
      const value = Number(bg.value) / 100;
      $('#stBgLabel', container).textContent = `${bg.value}%`;
      applyBackground(value);
    });
    bg.addEventListener('change', async () => {
      settings = await call('settings:patch', { bgIntensity: Number(bg.value) / 100 });
      toast('背景强度已保存', 'ok', 1600);
    });

    $('#stSplash', container).addEventListener('click', async (e) => {
      const on = !e.currentTarget.classList.contains('on');
      e.currentTarget.classList.toggle('on', on);
      settings = await call('settings:patch', { splash: on });
      toast(on ? '启动动画已开启（下次启动生效）' : '启动动画已关闭（下次启动生效）', 'ok', 2600);
    });
    $('#stLaunchFx', container).addEventListener('click', async (e) => {
      const on = !e.currentTarget.classList.contains('on');
      e.currentTarget.classList.toggle('on', on);
      settings = await call('settings:patch', { launchAnimation: on });
      toast(on ? '启动过渡动画已开启' : '启动过渡动画已关闭', 'ok', 2000);
    });
    $('#stPause', container).addEventListener('click', async (e) => {
      const on = !e.currentTarget.classList.contains('on');
      if (on) {
        const yes = await confirmDialog({
          title: '改写 options.txt',
          message:
            '开启后，启动游戏时会把该版本的 options.txt 里 pauseOnLostFocus 改成 false，这样切到后台（拍图、挂机）游戏不会自动暂停。\n\n' +
            '首次修改前会备份成 options.txt.sscl-backup，关掉这个开关也不会自动还原。\n\n' +
            '默认就是开启的；如果你更希望保留原版行为（失焦就暂停），点取消并把这个开关关掉。',
          confirmText: '保持开启',
        });
        if (!yes) return;
      }
      e.currentTarget.classList.toggle('on', on);
      settings = await call('settings:patch', { pauseOnLostFocus: on });
      toast(on ? '已开启：启动时把 pauseOnLostFocus 改成 false' : '已关闭：不再改动 options.txt', 'ok', 3200);
    });

    $('#stDirSwitch', container).addEventListener('click', async () => {
      const { openGameDirDialog } = await import('../dirdialog.js');
      openGameDirDialog({
        onChanged: async () => {
          settings = await call('settings:get');
          stats = await call('system:stats');
          render();
        },
      });
    });
    $('#stOpen', container).addEventListener('click', () => call('app:open-path', { target: settings.gameDir }));
    $('#stGameDir', container).addEventListener('click', () => call('app:open-path', { target: settings.gameDir }));
    $('#stConfigDir', container).addEventListener('click', () => {
      if (ctx.appInfo) call('app:open-path', { target: ctx.appInfo.userData });
    });

    /* ------------------------------ 检查更新 ------------------------------ */
    const updPillEl = $('#stUpdPill', container);
    const updResultEl = $('#stUpdResult', container);
    const updBar = $('#stUpdBar', container);
    const updFill = $('#stUpdProgress', container);
    let pendingUpdate = null;

    const setPill = (text, kind = '') => {
      if (!updPillEl) return;
      updPillEl.className = `pill ${kind}`;
      updPillEl.textContent = text;
    };
    const showResult = (html) => {
      if (updResultEl) updResultEl.innerHTML = html;
    };
    const saveSource = async () => {
      const source = $('#stUpdSource', container).value.trim();
      settings = await call('settings:patch', { update: { ...(settings.update || {}), source } });
      return source;
    };

    $('#stUpdSave', container).addEventListener('click', async () => {
      const source = await saveSource();
      toast(source ? '更新源已保存' : '已清空更新源', 'ok', 2200);
    });
    $('#stUpdOpen', container).addEventListener('click', () => call('update:reveal', {}));

    async function runDownload(info) {
      updBar.classList.remove('hidden');
      updFill.style.width = '0%';
      showResult(`正在下载 ${esc(info.downloadName || '安装包')}…`);
      downloadActive = true;
      try {
        const file = await call('update:download', { url: info.downloadUrl, name: info.downloadName });
        downloadActive = false;
        updFill.style.width = '100%';
        setPill('已下载', 'on');
        showResult(`<div>安装包已下载：<span class="mono selectable">${esc(file.path)}</span></div>
          <div class="inline-actions" style="margin-top:10px">
            <button class="btn primary sm" id="stUpdRun">立即运行安装包</button>
            <button class="btn ghost sm" id="stUpdReveal">打开所在文件夹</button>
          </div>
          <div class="text-xs muted" style="margin-top:8px">运行安装包后按提示完成安装即可；安装前建议先关掉启动器，避免文件被占用。</div>`);
        $('#stUpdRun', container).addEventListener('click', async () => {
          try {
            await call('update:run', { filePath: file.path });
            toast('安装程序已启动，按提示完成安装即可', 'ok', 4000);
          } catch (err) {
            toast(`运行失败：${err.message}`, 'err');
          }
        });
        $('#stUpdReveal', container).addEventListener('click', () => call('update:reveal', { filePath: file.path }));
      } catch (err) {
        downloadActive = false;
        updBar.classList.add('hidden');
        setPill('下载失败', 'err');
        showResult(`<span style="color:#ff9d9d">下载失败：${esc(err.message)}</span>`);
      }
    }

    function showUpdate(info) {
      pendingUpdate = info;
      const notes = (info.notes || '').trim();
      showResult(`
        <div style="color:#e6dfe6">发现新版本 <b>v${esc(info.version)}</b>（当前 v${esc(info.current)}）</div>
        ${info.publishedAt ? `<div class="text-xs muted">发布时间：${esc(info.publishedAt)}</div>` : ''}
        ${notes ? `<div class="text-xs muted" style="margin-top:6px;white-space:pre-wrap;max-height:150px;overflow:auto">${esc(notes.slice(0, 1200))}</div>` : ''}
        <div class="inline-actions" style="margin-top:10px">
          <button class="btn primary sm" id="stUpdDownload" ${info.downloadUrl ? '' : 'disabled'}>${icon('download')}${info.downloadUrl ? '下载安装包' : '这个更新源没有安装包地址'}</button>
          ${info.pageUrl ? '<button class="btn ghost sm" id="stUpdPage">打开发布页</button>' : ''}
        </div>`);
      const dl = $('#stUpdDownload', container);
      if (dl && info.downloadUrl) dl.addEventListener('click', () => runDownload(info));
      const page = $('#stUpdPage', container);
      if (page) page.addEventListener('click', () => call('app:open-external', { url: info.pageUrl }));
    }

    $('#stUpdCheck', container).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.classList.add('disabled');
      const source = await saveSource();
      if (!source) {
        setPill('未配置', '');
        showResult('<span style="color:#ffc38a">还没有填更新源。可以填 GitHub 仓库地址（如 https://github.com/you/sscl），或自己托管的 JSON 地址。</span>');
        btn.classList.remove('disabled');
        return;
      }
      setPill('检查中', 'warn');
      showResult('正在请求更新源…');
      try {
        const info = await call('update:check');
        if (info.hasUpdate) {
          setPill(`v${info.version} 可用`, 'warn');
          showUpdate(info);
        } else if (info.isNewerLocal) {
          setPill('本地更新', '');
          showResult(`当前 v${esc(info.current)} 比更新源里的 v${esc(info.version)} 还新，这是一份开发版或私有构建。`);
        } else {
          setPill('已是最新', 'on');
          showResult(`当前已是最新版本 v${esc(info.current)}（更新源：${esc(info.sourceUrl)}）`);
        }
        settings = await call('settings:get');
      } catch (err) {
        setPill('检查失败', 'err');
        showResult(`<span style="color:#ff9d9d">检查失败：${esc(err.message)}</span>
          <div class="text-xs muted" style="margin-top:6px">常见原因：地址写错、还没有发布 Release、被网络拦截。直接点更新源地址在浏览器里能打开再试。</div>`);
      } finally {
        btn.classList.remove('disabled');
      }
    });

    (async () => {
      const list = await call('notifications:list');
      const el = $('#stNotifCount', container);
      if (el) el.textContent = `${list.length} 条`;
    })();

    $('#stNotifView', container).addEventListener('click', () => ctx.openNotifications());
    $('#stNotifClear', container).addEventListener('click', async () => {
      const yes = await confirmDialog({ title: '清空通知', message: '确定清空全部通知吗？', confirmText: '清空', danger: true });
      if (!yes) return;
      await call('notifications:clear');
      toast('通知已清空', 'ok');
      render();
    });
  }

  applyBackground(settings.bgIntensity || 1);
  render();
  return {
    onEvent(event) {
      if (!event || event.type !== 'update-progress' || !downloadActive) return;
      const bar = $('#stUpdBar', container);
      const fill = $('#stUpdProgress', container);
      const label = $('#stUpdResult', container);
      if (!bar || !fill) return;
      bar.classList.remove('hidden');
      const pct = event.total ? Math.min(100, Math.round((event.received / event.total) * 100)) : 0;
      fill.style.width = `${pct}%`;
      if (label) {
        const mb = (event.received / 1024 / 1024).toFixed(1);
        const all = event.total ? (event.total / 1024 / 1024).toFixed(1) : '?';
        label.textContent = `正在下载安装包：${mb} MB / ${all} MB（${pct}%）`;
      }
    },
  };
}
